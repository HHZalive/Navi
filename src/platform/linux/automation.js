'use strict';

/**
 * Linux 桌面自动化执行器（X11 / XWayland）。
 *
 * 与 Windows 的 AutomationExecutor 提供同一套接口（desktop_* 工具协议）：
 *   listWindows() / fullScreenshot() / observe({window_id,title}) / invokeTool(name,args) / close()
 *
 * 实现方式：
 *   - 窗口枚举 / 几何 / 焦点：xdotool + xprop（X11 标准工具）；
 *   - 截图：复用 src/platform/linux/screen.js（desktopCapturer 拼合整块虚拟桌面，失败回退 ImageMagick import）；
 *   - 坐标：统一使用 X11 原生物理像素（与窗口列表 bounds、截图实际像素一一对应），不再做 DIP 二次换算；
 *   - 观察/操作绑定：observe 会先激活目标窗口并记录目标 window id；之后坐标动作先核对/恢复目标前台；
 *   - 鼠标 / 键盘：xdotool；文字输入写入剪贴板后按目标窗口发送粘贴快捷键（普通应用 Ctrl+V，
 *     终端 Ctrl+Shift+V，xterm / urxvt 等 Shift+Insert），避免终端把 Ctrl+V 当作 quoted-insert，
 *     并绕开 IBus 输入法预编辑；无 xclip 时仅 ASCII 文本退回 xdotool type，非 ASCII 明确报错；剪贴板内容尝试恢复；
 *   - 语义控件（element_id / desktop_invoke / desktop_set_value）：当前 Linux 后端不接入 AT-SPI 语义树；
 *     observe 会在窗口截图上用粉色 1–48 编号标出本地检测到的候选点击目标，并把“图上编号 → element_id”
 *     映射写入 elements；模型用 desktop_click(element_id) 时本地换算为真实 X11 坐标；
 *     每次 observe 递增编号代次，旧观察的编号立即失效；未标编号的目标仍按窗口截图坐标 + 键盘操作。
 *   - 所有外部命令都以参数数组直接 execFile，不经过 shell，不拼接模型给的字符串。
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const screen = require('./screen');
const numbering = require('./numbering');

const RESULT_KEEP = 4;
const XDOTOOL_HINT = 'Linux 桌面自动化需要 xdotool / xprop / xclip。请先安装：sudo apt install xdotool xprop xclip（Fedora：sudo dnf install xdotool xprop xclip；Arch：sudo pacman -S xdotool xorg-xprop xclip）。';

const MODIFIER_ALIASES = {
  ctrl: 'ctrl', control: 'ctrl',
  alt: 'alt', option: 'alt',
  shift: 'shift',
  win: 'super', super: 'super', meta: 'super', cmd: 'super', command: 'super',
};

const KEY_ALIASES = {
  enter: 'Return', return: 'Return',
  esc: 'Escape', escape: 'Escape',
  tab: 'Tab',
  space: 'space', spacebar: 'space',
  backspace: 'BackSpace', bksp: 'BackSpace',
  delete: 'Delete', del: 'Delete',
  insert: 'Insert', ins: 'Insert',
  home: 'Home', end: 'End',
  pageup: 'Prior', pgup: 'Prior',
  pagedown: 'Next', pgdn: 'Next',
  up: 'Up', arrowup: 'Up', down: 'Down', arrowdown: 'Down',
  left: 'Left', arrowleft: 'Left', right: 'Right', arrowright: 'Right',
  printscreen: 'Print', capslock: 'Caps_Lock',
  volumeup: 'XF86AudioRaiseVolume', volumedown: 'XF86AudioLowerVolume', mute: 'XF86AudioMute',
};

const BUTTON_MAP = { left: 1, middle: 2, right: 3 };

const TERMINAL_NAME_TOKENS = [
  'gnome-terminal', 'org.gnome.terminal', 'kgx', 'konsole', 'xfce4-terminal', 'mate-terminal',
  'lxterminal', 'qterminal', 'deepin-terminal', 'terminology', 'terminator', 'tilix', 'kitty',
  'alacritty', 'wezterm', 'foot', 'footclient', 'guake', 'tilda', 'sakura', 'termite', 'ptyxis',
  'cosmic-term', 'hyper', 'tabby', 'warp-terminal', 'xterm', 'uxterm', 'urxvt', 'rxvt', 'st',
];
const SHIFT_INSERT_TERMINAL_TOKENS = ['xterm', 'uxterm', 'urxvt', 'rxvt', 'st'];

function windowInfoNames(info) {
  if (!info) return [];
  return [info.processName, info.process, info.className, info.wmClass, info.class]
    .map((x) => String(x || '').trim().toLowerCase())
    .filter(Boolean);
}

function nameMatchesToken(name, token) {
  return name === token || name.startsWith(token + '-') || name.startsWith(token + '.');
}

function isTerminalWindow(info) {
  const names = windowInfoNames(info);
  return names.some((name) => TERMINAL_NAME_TOKENS.some((token) => nameMatchesToken(name, token)));
}

function pasteShortcutForWindow(info) {
  if (!isTerminalWindow(info)) return 'ctrl+v';
  const names = windowInfoNames(info);
  const shiftInsert = names.some((name) => SHIFT_INSERT_TERMINAL_TOKENS.some((token) => nameMatchesToken(name, token)));
  return shiftInsert ? 'shift+Insert' : 'ctrl+shift+v';
}

function isAsciiOnly(text) {
  for (const ch of String(text == null ? '' : text)) {
    if (ch.codePointAt(0) > 0x7f) return false;
  }
  return true;
}

function normalizeKeyCombo(keys) {
  const raw = String(keys == null ? '' : keys).trim();
  if (!raw) return '';
  const parts = raw.split('+').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return '';
  const out = [];
  for (let i = 0; i < parts.length; i += 1) {
    const token = parts[i];
    const lower = token.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(MODIFIER_ALIASES, lower)) {
      out.push(MODIFIER_ALIASES[lower]);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(KEY_ALIASES, lower)) {
      out.push(KEY_ALIASES[lower]);
    } else if (/^f([1-9]|1[0-2])$/.test(lower)) {
      out.push(lower.toUpperCase());
    } else if (/^[a-z0-9]$/.test(lower)) {
      out.push(lower);
    } else if (/^[A-Za-z0-9_]+$/.test(token)) {
      // 其他 keysym 名称（如 Insert、XF86…）原样保留
      out.push(token);
    } else {
      return '';
    }
  }
  return out.join('+');
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function abortError() {
  const err = new Error('操作已取消。');
  err.code = 'ABORTED';
  return err;
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) throw abortError();
}

function sleepAbort(ms, signal) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) { resolve(false); return; }
    let timer = null;
    const onAbort = () => { if (timer) clearTimeout(timer); timer = null; resolve(false); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      timer = null;
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
  });
}

function parsePointerLocation(stdout) {
  const xm = /^X=(-?\d+)$/m.exec(String(stdout || ''));
  const ym = /^Y=(-?\d+)$/m.exec(String(stdout || ''));
  if (!xm || !ym) return null;
  return { x: Number(xm[1]), y: Number(ym[1]) };
}

function parsePointerWindow(stdout) {
  const m = /^WINDOW=(\d+)$/m.exec(String(stdout || ''));
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

async function getPointerPosition(signal = null) {
  const res = await screen.runCmd('xdotool', ['getmouselocation', '--shell'], { timeoutMs: 1200, signal });
  if (!res.ok) return null;
  return parsePointerLocation(res.stdout);
}

function smoothMoveArgs(from, to, { durationMs = 0, easing = 'out' } = {}) {
  if (!from || !Number.isFinite(from.x) || !Number.isFinite(from.y)) {
    return ['mousemove', String(to.x), String(to.y)];
  }
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 2) return ['mousemove', String(to.x), String(to.y)];
  const dur = durationMs || Math.max(80, Math.min(280, 80 + dist * 0.1));
  const steps = Math.max(5, Math.min(16, Math.round(dur / 16)));
  const sleepSec = Math.max(0.004, dur / steps / 1000);
  const ease = easing === 'inout'
    ? (t) => t * t * (3 - 2 * t)
    : (t) => 1 - Math.pow(1 - t, 3);
  const tokens = [];
  let lastX = from.x;
  let lastY = from.y;
  for (let i = 1; i <= steps; i += 1) {
    const p = ease(i / steps);
    const nx = Math.round(from.x + dx * p);
    const ny = Math.round(from.y + dy * p);
    if (nx === lastX && ny === lastY) continue;
    tokens.push('mousemove', String(nx), String(ny));
    if (i < steps) tokens.push('sleep', sleepSec.toFixed(3));
    lastX = nx;
    lastY = ny;
  }
  // 末点提前取整命中时去掉尾随 sleep，并确保最终落在精确目标坐标。
  if (tokens.length >= 2 && tokens[tokens.length - 2] === 'sleep') tokens.splice(tokens.length - 2, 2);
  if (lastX !== to.x || lastY !== to.y) tokens.push('mousemove', String(to.x), String(to.y));
  return tokens;
}

async function movePointerSmooth(from, to, signal = null) {
  if (from && Math.round(from.x) === to.x && Math.round(from.y) === to.y) return { ok: true, stdout: '', stderr: '' };
  const args = smoothMoveArgs(from, to);
  const res = await screen.runCmd('xdotool', args, { timeoutMs: 3000, signal });
  if (res.ok) return res;
  if (signal && signal.aborted) return res;
  // 某些 xdotool 版本不接受链式平滑参数时退回单次移动；不用 --sync，避免目标与当前坐标相同时卡到超时。
  return screen.runCmd('xdotool', ['mousemove', String(to.x), String(to.y)], { timeoutMs: 2000, signal });
}

function isExecutableFile(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch (_) { return false; }
}

function findInPath(name, envPath = process.env.PATH || '') {
  for (const dir of String(envPath).split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (isExecutableFile(candidate)) return candidate;
  }
  return '';
}

function isUrl(value) { return /^https?:\/\//i.test(String(value || '').trim()); }

function spawnDetached(cmd, args) {
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore', env: process.env });
      let settled = false;
      let exitInfo = null;
      child.on('exit', (code, signal) => { exitInfo = { code, signal }; });
      child.once('error', (err) => {
        if (!settled) { settled = true; resolve({ ok: false, error: String(err && err.message ? err.message : err) }); }
      });
      child.once('spawn', () => {
        if (!settled) {
          settled = true;
          try { child.unref(); } catch (_) { /* ignore */ }
          resolve({ ok: true, child, getExit: () => exitInfo });
        }
      });
    } catch (err) {
      resolve({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });
}

class LinuxAutomationExecutor {
  constructor({ dataDir, isTestMode = false, logError = () => {}, launchTimeoutMs = 4500 } = {}) {
    this.dataDir = dataDir;
    this.isTestMode = Boolean(isTestMode);
    this.logError = logError;
    this.launchTimeoutMs = Number(launchTimeoutMs) > 0 ? Number(launchTimeoutMs) : 4500;
    this.lastObservation = null;
    this.mockCalls = [];
    this._deps = null;
    this.boundWindowId = 0;
    this.lastForegroundId = 0;
    this.numberingGeneration = 0;
    this._activeSignal = null;
    this._spawnDetached = spawnDetached;
  }

  get resultDir() { return path.join(this.dataDir, 'automation'); }

  _ensureResultDir() {
    fs.mkdirSync(this.resultDir, { recursive: true });
  }

  async _checkDeps() {
    if (this._deps) return this._deps;
    const probe = async (cmd, args) => (await screen.runCmd(cmd, args, { timeoutMs: 3000, signal: this._activeSignal || null })).ok;
    const hasXdotool = await probe('xdotool', ['--version']);
    const hasXprop = await probe('xprop', ['-version']);
    const hasXclip = await probe('xclip', ['-version']);
    const hasImport = await probe('import', ['-version']);
    this._deps = { hasXdotool, hasXprop, hasXclip, hasImport };
    return this._deps;
  }

  async _requireXdotool() {
    const deps = await this._checkDeps();
    if (!deps.hasXdotool) throw new Error(XDOTOOL_HINT);
    return deps;
  }

  _displays() { return screen.getDisplays(); }

  async _ensureWindowFocused(id, options = {}) {
    const n = Number(id);
    if (!Number.isFinite(n) || n <= 0) return { ok: true };
    const allowOwnedPopup = options.allowOwnedPopup !== false;
    const signal = options.signal || this._activeSignal || null;
    throwIfAborted(signal);
    let active = await screen.getActiveWindowId(signal);
    if (active === n) return { ok: true, activeId: n };
    if (signal && signal.aborted) throw abortError();

    // 用 EWMH 活动窗口判断绑定；焦点 XID 可能是该应用的弹出菜单/子对话框，不能强行把父窗口拉回前台。
    let targetInfo = null;
    const sameAppPopup = async (wid) => {
      if (!allowOwnedPopup || !wid || Number(wid) === n || !targetInfo || !(targetInfo.pid > 0)) return null;
      const info = await screen.getWindowDetails(Number(wid), { signal });
      if (signal && signal.aborted) throw abortError();
      if (!info || screen.isOwnWindow(info) || Number(info.pid) !== Number(targetInfo.pid)) return null;
      return info;
    };
    targetInfo = await screen.getWindowDetails(n, { signal });
    if (signal && signal.aborted) throw abortError();
    if (allowOwnedPopup && targetInfo && targetInfo.pid > 0) {
      if (active > 0 && active !== n) {
        const activeInfo = await sameAppPopup(active);
        if (activeInfo) return { ok: true, ownedWindow: true, activeId: active };
      }
      const focusedId = await screen.getFocusedWindowId(signal);
      if (focusedId > 0 && focusedId !== n) {
        const focusedInfo = await sameAppPopup(focusedId);
        if (focusedInfo) return { ok: true, ownedPopup: true };
      }
    }

    const act = await screen.runCmd('xdotool', ['windowactivate', '--sync', String(n)], { timeoutMs: 2500, signal });
    if (!(await sleepAbort(110, signal))) throw abortError();
    active = await screen.getActiveWindowId(signal);
    if (active === n) return { ok: true, activeId: n };
    if (allowOwnedPopup && active > 0 && active !== n) {
      const activeInfo = await sameAppPopup(active);
      if (activeInfo) return { ok: true, ownedWindow: true, activeId: active };
    }
    if (!active && !(signal && signal.aborted)) {
      // 某些精简窗口管理器不实现 _NET_ACTIVE_WINDOW：仅在完全拿不到活动窗口时退回输入焦点核对。
      const focused = await screen.getFocusedWindowId(signal);
      if (focused === n) return { ok: true, activeId: n };
    }
    return {
      ok: false,
      error: `无法把窗口 ${n} 切到前台（${act.error || act.stderr || '窗口管理器未确认激活'}），操作已中止；该窗口可能已关闭、被最小化或窗口管理器限制了激活，请先 desktop_windows 查看并重新 desktop_observe。`,
    };
  }

  async _ensureBoundFocus(signal = null) {
    if (!this.boundWindowId) return { ok: true };
    const fr = await this._ensureWindowFocused(this.boundWindowId, { allowOwnedPopup: true, signal });
    if (fr.ok && fr.ownedWindow && fr.activeId) {
      this.boundWindowId = Number(fr.activeId);
      this.lastForegroundId = Number(fr.activeId);
    }
    return fr;
  }

  async _resolveClientUnderPointer(signal = null, ptHint = null) {
    const loc = await screen.runCmd('xdotool', ['getmouselocation', '--shell'], { timeoutMs: 1200, signal });
    if (signal && signal.aborted) throw abortError();
    if (!loc.ok) return { ok: false, error: `无法读取鼠标位置：${loc.error || loc.stderr}` };
    const xy = parsePointerLocation(loc.stdout) || ptHint;
    const wid = parsePointerWindow(loc.stdout);
    if (!wid) return { ok: true, id: 0, info: null };
    let widInfo = await screen.getWindowDetails(wid, { signal });
    if (signal && signal.aborted) throw abortError();
    if (widInfo && screen.isOwnWindow(widInfo)) {
      // Navi 自己的置顶悬浮窗应穿透；不要把它激活成前台。
      return { ok: true, id: Number(widInfo.id), own: true, info: widInfo };
    }
    const clientIds = await screen.getClientWindowIds({ signal });
    if (signal && signal.aborted) throw abortError();
    if (clientIds.includes(Number(wid))) {
      if (!widInfo) widInfo = await screen.getWindowDetails(Number(wid), { signal });
      return { ok: true, id: Number(wid), info: widInfo, own: Boolean(widInfo && screen.isOwnWindow(widInfo)) };
    }
    // 光标下是 WM 框架窗 / 覆盖层 / 子窗口（含 override-redirect 菜单）：先按 PID 找同应用的顶层客户窗口。
    const widPid = widInfo && widInfo.pid > 0 ? Number(widInfo.pid) : 0;
    if (widPid > 0) {
      for (let i = clientIds.length - 1; i >= 0; i -= 1) {
        const cid = Number(clientIds[i]);
        const info = cid === Number(wid) ? widInfo : await screen.getWindowDetails(cid, { signal });
        if (!info || screen.isOwnWindow(info) || info.minimized) continue;
        if (Number(info.pid) === widPid) return { ok: true, id: cid, info, own: false };
      }
    }
    // 再按堆叠顺序（列表末尾在最上层）取包含鼠标坐标的顶层客户窗口。
    if (xy && Number.isFinite(xy.x) && Number.isFinite(xy.y)) {
      for (let i = clientIds.length - 1; i >= 0; i -= 1) {
        const cid = Number(clientIds[i]);
        const info = await screen.getWindowDetails(cid, { signal });
        if (!info || screen.isOwnWindow(info) || info.minimized) continue;
        const r = info.nativeRect;
        if (xy.x >= r.x && xy.x < r.x + r.width && xy.y >= r.y && xy.y < r.y + r.height) {
          return { ok: true, id: cid, info, own: false };
        }
      }
    }
    return { ok: true, id: 0, info: widInfo, unknown: true };
  }

  async _preparePointerAction(pt, signal = null, options = {}) {
    if (options.movePointer !== false) {
      const from = await getPointerPosition(signal);
      if (signal && signal.aborted) throw abortError();
      const mv = await movePointerSmooth(from, pt, signal);
      if (signal && signal.aborted) throw abortError();
      if (!mv.ok) return { ok: false, error: `移动鼠标失败：${mv.error || mv.stderr}` };
      if (!(await sleepAbort(45, signal))) throw abortError();
    }
    const resolved = await this._resolveClientUnderPointer(signal, pt);
    if (!resolved.ok) return resolved;
    if (resolved.own) return { ok: true, id: 0, own: true, focusOk: true };
    const targetId = Number(resolved.id) || 0;
    if (!targetId) return { ok: true, id: 0, focusOk: true, unresolved: true };
    let fr = null;
    if (!this.boundWindowId || targetId !== Number(this.boundWindowId)) {
      fr = await this._ensureWindowFocused(targetId, { allowOwnedPopup: true, signal });
      if (fr.ok) {
        if (fr.ownedWindow && fr.activeId) {
          this.boundWindowId = Number(fr.activeId);
          this.lastForegroundId = Number(fr.activeId);
        } else {
          this.lastForegroundId = targetId;
        }
      }
    } else {
      fr = await this._ensureWindowFocused(this.boundWindowId, { allowOwnedPopup: true, signal });
      if (fr.ok && fr.ownedWindow && fr.activeId) {
        this.boundWindowId = Number(fr.activeId);
        this.lastForegroundId = Number(fr.activeId);
      }
    }
    if (signal && signal.aborted) throw abortError();
    if (!fr.ok) {
      // 光标已经落在目标非 Navi 窗口上：聚焦细节未通过时仍允许物理点击/滚动，由指针位置本身决定目标。
      this.lastForegroundId = targetId;
      return { ok: true, id: targetId, focusOk: false, focusError: fr.error };
    }
    return { ok: true, id: targetId, focusOk: true };
  }

  async _refreshBindingAfterClick(signal = null) {
    try {
      const active = await screen.getActiveWindowId(signal);
      if (!active) return;
      const info = await screen.getWindowDetails(active, { signal });
      if (!info || screen.isOwnWindow(info) || info.minimized) return;
      this.lastForegroundId = Number(active);
      this.boundWindowId = Number(active);
    } catch (_) { /* ignore */ }
  }

  async listWindows(signal = null) {
    await this._requireXdotool();
    const sig = signal || this._activeSignal || null;
    const windows = await screen.listX11Windows({ signal: sig });
    return { ok: true, windows };
  }

  async fullScreenshot(signal = null) {
    const sig = signal || this._activeSignal || null;
    throwIfAborted(sig);
    this._ensureResultDir();
    const shotPath = path.join(this.resultDir, `screen-${Date.now()}.png`);
    const cap = await screen.captureDesktopToFile(shotPath, { timeoutMs: 8000, signal: sig });
    throwIfAborted(sig);
    if (!cap || !cap.ok) throw new Error(`全屏截图失败：${(cap && cap.error) || '未知原因'}`);
    let win = null;
    try { win = await screen.getActiveWindowInfo({ signal: sig }); } catch (_) { win = null; }
    if (sig && sig.aborted) throw abortError();
    this.lastObservation = null;
    this.boundWindowId = 0;
    this.lastForegroundId = win ? Number(win.id) : 0;
    this.numberingGeneration += 1;
    this._pruneOldShots(shotPath);
    const nr = win && win.nativeRect ? win.nativeRect : null;
    return {
      ok: true,
      path: cap.path,
      width: cap.width,
      height: cap.height,
      virtualX: cap.virtualX,
      virtualY: cap.virtualY,
      screenCount: cap.screenCount,
      method: cap.method,
      foreground: win && nr ? {
        title: win.title || '',
        processName: win.processName || win.className || '',
        x: nr.x,
        y: nr.y,
        width: nr.width,
        height: nr.height,
      } : {},
    };
  }

  _pruneOldShots(keepPath) {
    try {
      const keep = path.basename(keepPath || '');
      const files = fs.readdirSync(this.resultDir).filter((n) => /^(screen|observe)-.*\.png$/.test(n));
      const sorted = files.map((n) => ({ n, t: fs.statSync(path.join(this.resultDir, n)).mtimeMs })).sort((a, b) => b.t - a.t);
      for (const f of sorted.slice(RESULT_KEEP)) {
        if (f.n === keep) continue;
        try { fs.unlinkSync(path.join(this.resultDir, f.n)); } catch (_) { /* ignore */ }
      }
    } catch (_) { /* ignore */ }
  }

  _pickWindow(windows, options = {}) {
    const wantedRaw = options.window_id;
    const wantedId = wantedRaw != null && String(wantedRaw).trim() !== '' ? Number(wantedRaw) : 0;
    if (wantedId) {
      const exact = windows.find((w) => Number(w.id) === wantedId);
      if (exact) return exact;
      throw new Error(`没有找到窗口 ${wantedId}，请先用 desktop_windows 查看当前窗口列表。`);
    }
    if (options.title) {
      const q = String(options.title).toLowerCase();
      const hit = windows.find((w) => w.foreground && w.title.toLowerCase().includes(q))
        || windows.find((w) => w.title.toLowerCase().includes(q))
        || windows.find((w) => (w.process || '').toLowerCase().includes(q));
      if (hit) return hit;
      throw new Error(`没有找到标题包含“${options.title}”的窗口，请先用 desktop_windows 查看当前窗口列表。`);
    }
    const fg = windows.find((w) => w.foreground);
    if (fg) return fg;
    if (windows.length) return windows[0];
    throw new Error('当前没有可观察的窗口（桌面为空、窗口管理器未运行，或只有 Navi 自身窗口）。');
  }

  async observe(options = {}, signal = null) {
    const sig = signal || this._activeSignal || null;
    throwIfAborted(sig);
    await this._requireXdotool();
    this._ensureResultDir();
    // 每次观察立即作废上次编号：先清空 lastObservation，再递增代次。
    this.lastObservation = null;
    const generation = this.numberingGeneration + 1;
    this.numberingGeneration = generation;
    // 一次观察只拉一次窗口全量快照；被动截图，不为了截图激活窗口或关闭弹出菜单。
    const windows = await screen.listX11Windows({ signal: sig });
    throwIfAborted(sig);
    let target = this._pickWindow(windows, options);
    // 列表后窗口可能移动：只刷新目标窗口自身的 details/矩形，不再全量扫窗。
    const fresh = await screen.getWindowDetails(target.id, { signal: sig });
    throwIfAborted(sig);
    if (fresh && !screen.isOwnWindow(fresh) && !fresh.minimized
      && fresh.nativeRect.width >= 40 && fresh.nativeRect.height >= 40) {
      target = {
        ...target,
        title: fresh.title || target.title,
        isDialog: fresh.isDialog,
        bounds: { ...fresh.nativeRect },
      };
    }

    const fullPath = path.join(this.resultDir, `screen-${Date.now()}.png`);
    const cap = await screen.captureDesktopToFile(fullPath, { timeoutMs: 8000, signal: sig });
    throwIfAborted(sig);
    if (!cap || !cap.ok) throw new Error(`窗口截图失败：${(cap && cap.error) || '未知原因'}`);

    const shotPath = path.join(this.resultDir, `observe-${Date.now()}.png`);
    let shotMeta = null;
    let electron = null;
    try { electron = require('electron'); } catch (_) { electron = null; }
    let cropped = false;
    if (electron && electron.nativeImage) {
      try {
        const fullImg = electron.nativeImage.createFromPath(fullPath);
        const size = fullImg.getSize();
        if (size.width > 0 && size.height > 0) {
          const cropMeta = screen.computeNativeWindowCrop(cap, target.bounds, size);
          if (cropMeta) {
            const crop = fullImg.crop({ x: cropMeta.x0, y: cropMeta.y0, width: cropMeta.width, height: cropMeta.height });
            fs.writeFileSync(shotPath, crop.toPNG());
            shotMeta = Object.assign({ path: shotPath }, cropMeta);
            cropped = true;
          }
        }
      } catch (err) { this.logError('automation:observe-crop', err); }
    }
    if (!cropped) {
      // 无法裁剪时退回整块桌面截图；坐标仍按整桌面左上角为原点，模型可正常用坐标点击。
      shotMeta = {
        path: fullPath,
        width: cap.width,
        height: cap.height,
        screenX: cap.virtualX,
        screenY: cap.virtualY,
        nativeScaleX: 1,
        nativeScaleY: 1,
        windowX: target.bounds.x,
        windowY: target.bounds.y,
        windowWidth: target.bounds.width,
        windowHeight: target.bounds.height,
        method: cap.method,
      };
    } else {
      try { fs.unlinkSync(fullPath); } catch (_) { /* ignore */ }
    }
    shotMeta.rawPath = shotMeta.path;

    // 在截图上标注本地候选目标编号；失败时退回无编号截图，不阻断观察。
    let elements = [];
    let numberedTargets = false;
    try {
      let uiScale = 1;
      try {
        if (electron && electron.screen) {
          const displays = screen.getDisplays();
          if (displays.length) {
            const layout = screen.computeNativeLayout(displays);
            const cx = target.bounds.x + target.bounds.width / 2;
            const cy = target.bounds.y + target.bounds.height / 2;
            const host = layout.find((d) => d.nativeBounds
              && cx >= d.nativeBounds.x && cx < d.nativeBounds.x + d.nativeBounds.width
              && cy >= d.nativeBounds.y && cy < d.nativeBounds.y + d.nativeBounds.height) || layout[0];
            if (host && Number(host.scaleFactor) > 0) uiScale = Number(host.scaleFactor);
          }
        }
      } catch (_) { uiScale = 1; }
      const annotated = this._numberShot(shotMeta, generation, uiScale);
      if (annotated) {
        shotMeta = annotated.shotMeta;
        elements = annotated.elements;
        numberedTargets = elements.length > 0;
      }
    } catch (err) {
      this.logError('automation:numbering', err);
    }

    const win = {
      id: target.id,
      title: target.title || '',
      process: target.process || '',
      pid: target.pid || 0,
      className: target.className || '',
      isDialog: Boolean(target.isDialog),
      ownerTitle: target.ownerTitle || '',
      bounds: target.bounds,
      minimized: Boolean(target.minimized),
      foreground: Boolean(target.foreground),
    };
    const obs = {
      ok: true,
      window: win,
      screenshot: shotMeta,
      elements,
      targetMode: 'numbered',
      numberedTargets,
      numberingFrame: generation,
    };
    this.lastObservation = obs;
    this.boundWindowId = Number(target.id);
    this.lastForegroundId = Number(target.id);
    this._pruneOldShots(shotMeta.path);
    return obs;
  }

  _numberShot(shotMeta, generation, uiScale = 1) {
    let electron = null;
    try { electron = require('electron'); } catch (_) { electron = null; }
    if (!electron || !electron.nativeImage) return null;
    const srcPath = shotMeta && shotMeta.path;
    if (!srcPath || !fs.existsSync(srcPath)) return null;
    const img = electron.nativeImage.createFromPath(srcPath);
    if (!img || img.isEmpty()) return null;
    const size = img.getSize();
    if (!(size.width > 0) || !(size.height > 0)) return null;
    const pixels = img.toBitmap({ scaleFactor: 1 });
    if (!pixels || pixels.length !== size.width * size.height * 4) return null;
    const scale = Math.max(1, Math.min(3, Number(uiScale) || 1));
    const labelScale = Math.max(size.width > 2400 ? 2 : 1, Math.round(scale));
    const targets = numbering.tagTargets(pixels, size.width, size.height, {
      maxTargets: numbering.MAX_TARGETS,
      labelScale,
      scaleFactor: scale,
    });
    if (!targets.length) return null;
    const annotatedPath = path.join(this.resultDir, `observe-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`);
    const annotated = electron.nativeImage.createFromBitmap(pixels, { width: size.width, height: size.height });
    fs.writeFileSync(annotatedPath, annotated.toPNG());
    const elements = numbering.buildNumberedElements(targets, {
      generation,
      screenX: Number(shotMeta.screenX) || 0,
      screenY: Number(shotMeta.screenY) || 0,
      scaleX: Number(shotMeta.nativeScaleX) > 0 ? Number(shotMeta.nativeScaleX) : 1,
      scaleY: Number(shotMeta.nativeScaleY) > 0 ? Number(shotMeta.nativeScaleY) : 1,
    });
    if (!elements.length) {
      try { fs.unlinkSync(annotatedPath); } catch (_) { /* ignore */ }
      return null;
    }
    return {
      shotMeta: {
        ...shotMeta,
        rawPath: srcPath,
        path: annotatedPath,
        width: size.width,
        height: size.height,
      },
      elements,
    };
  }

  _findNumberedTarget(elementId) {
    const id = String(elementId == null ? '' : elementId).trim();
    if (!id) return null;
    const obs = this.lastObservation;
    const elements = obs && Array.isArray(obs.elements) ? obs.elements : [];
    return elements.find((e) => e && e.id === id && e.source === 'linux-numbering') || null;
  }

  _resolveNumberedPoint(elementId) {
    const hit = this._findNumberedTarget(elementId);
    if (!hit || !hit.clickPoint) return null;
    const x = Number(hit.clickPoint.x);
    const y = Number(hit.clickPoint.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { id: hit.id, label: hit.numberedLabel, x: Math.round(x), y: Math.round(y) };
  }

  async launch(target, signal = null) {
    const sig = signal || this._activeSignal || null;
    throwIfAborted(sig);
    const value = String(target == null ? '' : target).trim();
    if (!value) return { ok: false, error: 'target 不能为空。' };
    const url = isUrl(value);
    const before = new Set(await screen.getClientWindowIds({ signal: sig }));
    throwIfAborted(sig);
    let spawned = null;
    if (url) {
      spawned = await this._spawnDetached('xdg-open', [value]);
    } else if (path.isAbsolute(value) || value.startsWith('~/') || value.startsWith('./')) {
      const filePath = value.startsWith('~/') ? path.join(process.env.HOME || '', value.slice(2)) : value;
      if (!fs.existsSync(filePath)) return { ok: false, error: `路径不存在：${value}` };
      spawned = await this._spawnDetached('xdg-open', [path.resolve(filePath)]);
    } else {
      const exe = findInPath(value);
      if (exe) {
        spawned = await this._spawnDetached(exe, []);
      } else if (findInPath('gtk-launch')) {
        spawned = await this._spawnDetached('gtk-launch', [value]);
      } else {
        return { ok: false, error: `没有找到可执行程序或应用“${value}”。请给出应用名（如 firefox、gedit）、完整路径或网址。` };
      }
    }
    if (spawned && spawned.ok === false) {
      return { ok: false, error: `启动失败：${spawned.error}` };
    }
    // 真实墙钟超时内轮询轻量的 _NET_CLIENT_LIST（仅 xprop 根窗口），只对新增候选 id 查 details。
    const deadline = Date.now() + this.launchTimeoutMs;
    let found = null;
    while (Date.now() < deadline) {
      throwIfAborted(sig);
      const ex = spawned && spawned.getExit ? spawned.getExit() : null;
      if (ex && ex.code !== null && ex.code !== 0) {
        return { ok: false, error: `启动失败：进程提前退出（退出码 ${ex.code}）` };
      }
      const ids = await screen.getClientWindowIds({ signal: sig });
      throwIfAborted(sig);
      let newId = 0;
      for (const id of ids) {
        if (!before.has(Number(id))) { newId = Number(id); break; }
      }
      if (newId) {
        const d = await screen.getWindowDetails(newId, { signal: sig });
        throwIfAborted(sig);
        if (d && !screen.isOwnWindow(d) && !d.minimized
          && d.nativeRect.width >= 40 && d.nativeRect.height >= 40) {
          found = {
            id: Number(d.id),
            title: d.title || d.processName || '未命名窗口',
            process: d.processName || d.className || '',
            pid: d.pid,
            bounds: { ...d.nativeRect },
          };
          break;
        }
      }
      const remain = deadline - Date.now();
      if (remain <= 0) break;
      if (!(await sleepAbort(Math.min(250, remain), sig))) throw abortError();
    }
    throwIfAborted(sig);
    if (found) {
      // 新窗口是明确目标：允许激活它（不做同应用弹窗豁免）。
      await this._ensureWindowFocused(found.id, { allowOwnedPopup: false, signal: sig });
      if (!(await sleepAbort(100, sig))) throw abortError();
      const refreshed = await screen.getWindowDetails(found.id, { signal: sig });
      if (refreshed) {
        found = {
          ...found,
          title: refreshed.title || found.title,
          bounds: { ...refreshed.nativeRect },
        };
      }
      this.lastForegroundId = Number(found.id);
      this.boundWindowId = Number(found.id);
      this.lastObservation = null;
      this.numberingGeneration += 1;
      return { ok: true, window: found, action: 'launch' };
    }
    const ex = spawned && spawned.getExit ? spawned.getExit() : null;
    if (ex && ex.code !== null && ex.code !== 0) {
      return { ok: false, error: `启动失败：进程提前退出（退出码 ${ex.code}）` };
    }
    this.lastObservation = null;
    this.numberingGeneration += 1;
    if (url) {
      // URL 常由已有浏览器窗口新开标签页，不会产生新 window id；明确说明已交给浏览器，绝不冒认旧窗口。
      return {
        ok: true,
        window: null,
        action: 'launch',
        browserHandled: true,
        message: '已交由浏览器处理（可能为已有窗口的新标签），等待期间未检测到新的窗口。',
      };
    }
    return {
      ok: false,
      error: 'no_new_window',
      message: '启动命令已执行，但等待期间没有检测到新窗口；程序可能已在已有窗口中打开，或窗口出现较慢，请用 desktop_windows 查看。',
    };
  }

  async focus(options = {}, signal = null) {
    const sig = signal || this._activeSignal || null;
    throwIfAborted(sig);
    await this._requireXdotool();
    const windows = await screen.listX11Windows({ signal: sig });
    throwIfAborted(sig);
    const target = this._pickWindow(windows, options);
    const fr = await this._ensureWindowFocused(target.id, { allowOwnedPopup: false, signal: sig });
    if (!fr.ok) return { ok: false, error: fr.error };
    if (!(await sleepAbort(130, sig))) throw abortError();
    const fresh = await screen.getWindowDetails(target.id, { signal: sig });
    const w = fresh && !screen.isOwnWindow(fresh) ? {
      ...target,
      title: fresh.title || target.title,
      bounds: { ...fresh.nativeRect },
      isDialog: fresh.isDialog,
    } : target;
    this.boundWindowId = Number(target.id);
    this.lastForegroundId = Number(target.id);
    this.lastObservation = null;
    this.numberingGeneration += 1;
    return { ok: true, action: 'focus', window: { id: w.id, title: w.title, process: w.process, bounds: w.bounds } };
  }

  _elementError() {
    return '当前 Linux 后端没有直接设值的 AT-SPI 语义控件；请用 desktop_click(element_id) 点击最新观察中的编号目标，再调用 desktop_type 输入文字（也可 desktop_type(text, element_id) 先聚焦编号目标再输入），或使用窗口截图坐标操作。';
  }

  _staleElementError(elementId) {
    return `控件编号 ${elementId || '（空）'} 无效或已过期：Linux 的编号只在最近一次 desktop_observe 的结果中有效，画面刷新后请使用最新观察里的 element_id（截图上的数字不是 element_id）；也可以直接用窗口截图坐标操作。`;
  }

  _pointToNative(args) {
    const x = Number(args && args.x);
    const y = Number(args && args.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    // 观察截图元数据与执行器坐标统一为 X11 原生物理像素，这里只做取整。
    return { x: Math.round(x), y: Math.round(y) };
  }

  async _nativePoint(args) {
    const pt = this._pointToNative(args);
    if (!pt) return { error: '坐标无效：x / y 必须是数字。' };
    return { pt };
  }

  async click(args = {}) {
    const sig = this._activeSignal || null;
    throwIfAborted(sig);
    await this._requireXdotool();
    let clickArgs = args || {};
    if (clickArgs.element_id) {
      const target = this._resolveNumberedPoint(clickArgs.element_id);
      if (!target) return { ok: false, error: this._staleElementError(clickArgs.element_id) };
      clickArgs = { ...clickArgs, x: target.x, y: target.y };
      delete clickArgs.element_id;
    }
    const button = Object.prototype.hasOwnProperty.call(BUTTON_MAP, clickArgs.button) ? BUTTON_MAP[clickArgs.button] : 1;
    const clicks = Math.min(3, Math.max(1, Math.round(Number(clickArgs.clicks) || 1)));
    const pt = this._pointToNative(clickArgs);
    if (!pt) return { ok: false, error: '点击坐标无效：x / y 必须是数字。' };
    const prep = await this._preparePointerAction(pt, sig);
    if (!prep.ok) return { ok: false, error: prep.error };
    if (!(await sleepAbort(30, sig))) throw abortError();
    const ck = await screen.runCmd('xdotool', ['click', '--repeat', String(clicks), '--delay', '120', String(button)], { timeoutMs: 3000, signal: sig });
    if (sig && sig.aborted) throw abortError();
    if (!ck.ok) return { ok: false, error: `点击失败：${ck.error || ck.stderr}` };
    await this._refreshBindingAfterClick(sig);
    return { ok: true, action: 'click' };
  }

  async move(args = {}) {
    const sig = this._activeSignal || null;
    throwIfAborted(sig);
    await this._requireXdotool();
    let moveArgs = args || {};
    if (moveArgs.element_id) {
      const target = this._resolveNumberedPoint(moveArgs.element_id);
      if (!target) return { ok: false, error: this._staleElementError(moveArgs.element_id) };
      moveArgs = { ...moveArgs, x: target.x, y: target.y };
      delete moveArgs.element_id;
    }
    const pt = this._pointToNative(moveArgs);
    if (!pt) return { ok: false, error: '移动坐标无效：x / y 必须是数字。' };
    const from = await getPointerPosition(sig);
    const mv = await movePointerSmooth(from, pt, sig);
    throwIfAborted(sig);
    if (!mv.ok) return { ok: false, error: `移动鼠标失败：${mv.error || mv.stderr}` };
    return { ok: true, action: 'move' };
  }

  async scroll(args = {}) {
    const sig = this._activeSignal || null;
    throwIfAborted(sig);
    await this._requireXdotool();
    let scrollArgs = args || {};
    if (scrollArgs.element_id) {
      const target = this._resolveNumberedPoint(scrollArgs.element_id);
      if (!target) return { ok: false, error: this._staleElementError(scrollArgs.element_id) };
      scrollArgs = { ...scrollArgs, x: target.x, y: target.y };
      delete scrollArgs.element_id;
    }
    const pt = this._pointToNative(scrollArgs);
    if (!pt) return { ok: false, error: '滚动坐标无效：x / y 必须是数字。' };
    const amount = Math.min(12, Math.max(1, Math.round(Number(scrollArgs.amount) || 3)));
    const button = scrollArgs.direction === 'up' ? 4 : 5;
    const prep = await this._preparePointerAction(pt, sig);
    if (!prep.ok) return { ok: false, error: prep.error };
    if (!(await sleepAbort(30, sig))) throw abortError();
    const ck = await screen.runCmd('xdotool', ['click', '--repeat', String(amount), '--delay', '60', String(button)], { timeoutMs: 3000, signal: sig });
    if (sig && sig.aborted) throw abortError();
    if (!ck.ok) return { ok: false, error: `滚动失败：${ck.error || ck.stderr}` };
    return { ok: true, action: 'scroll' };
  }

  async drag(args = {}) {
    const sig = this._activeSignal || null;
    throwIfAborted(sig);
    await this._requireXdotool();
    const from = this._pointToNative({ x: args.from_x, y: args.from_y });
    const to = this._pointToNative({ x: args.to_x, y: args.to_y });
    if (!from || !to) return { ok: false, error: '拖拽坐标无效。' };
    const prep = await this._preparePointerAction(from, sig);
    if (!prep.ok) return { ok: false, error: prep.error };
    const pointer = await getPointerPosition(sig);
    if (sig && sig.aborted) throw abortError();
    const argsArr = [
      ...smoothMoveArgs(pointer, from, { durationMs: 140, easing: 'inout' }),
      'sleep', '0.06',
      'mousedown', '1',
      'sleep', '0.07',
      ...smoothMoveArgs(from, to, { durationMs: 420, easing: 'inout' }),
      'sleep', '0.09',
      'mouseup', '1',
    ];
    let res = await screen.runCmd('xdotool', argsArr, { timeoutMs: 5000, signal: sig });
    if (sig && sig.aborted) {
      await screen.runCmd('xdotool', ['mouseup', '1'], { timeoutMs: 1200 });
      throw abortError();
    }
    if (!res.ok) {
      await screen.runCmd('xdotool', ['mouseup', '1'], { timeoutMs: 1200 });
      res = await screen.runCmd('xdotool', [
        'mousemove', String(from.x), String(from.y),
        'mousedown', '1',
        'sleep', '0.08',
        'mousemove', '--sync', String(to.x), String(to.y),
        'sleep', '0.08',
        'mouseup', '1',
      ], { timeoutMs: 4000, signal: sig });
      if (!res.ok) await screen.runCmd('xdotool', ['mouseup', '1'], { timeoutMs: 1200 });
    }
    if (sig && sig.aborted) throw abortError();
    if (!res.ok) return { ok: false, error: `拖拽失败：${res.error || res.stderr}` };
    await this._refreshBindingAfterClick(sig);
    return { ok: true, action: 'drag' };
  }

  async key(args = {}) {
    const sig = this._activeSignal || null;
    throwIfAborted(sig);
    await this._requireXdotool();
    const combo = normalizeKeyCombo(args.keys);
    if (!combo) return { ok: false, error: `无法识别的按键：${args.keys || '（空）'}` };
    const targetId = this.boundWindowId || this.lastForegroundId;
    if (targetId) {
      const fr = await this._ensureWindowFocused(targetId, { allowOwnedPopup: true, signal: sig });
      if (sig && sig.aborted) throw abortError();
      if (!fr.ok) return { ok: false, error: fr.error };
      if (fr.ownedWindow && fr.activeId) {
        this.boundWindowId = Number(fr.activeId);
        this.lastForegroundId = Number(fr.activeId);
      } else {
        this.lastForegroundId = Number(this.boundWindowId || targetId);
      }
    } else {
      const active = await screen.getActiveWindowId(sig);
      if (sig && sig.aborted) throw abortError();
      if (!active) return { ok: false, error: '没有可接收按键的前台窗口，请先 desktop_observe 或 desktop_click。' };
      const info = await screen.getWindowDetails(active, { signal: sig });
      if (info && screen.isOwnWindow(info)) return { ok: false, error: '当前焦点在 Navi 自身窗口，不能向自己发送按键；请先激活或观察目标窗口。' };
      this.lastForegroundId = Number(active);
    }
    const res = await screen.runCmd('xdotool', ['key', '--clearmodifiers', '--delay', '30', combo], { timeoutMs: 4000, signal: sig });
    if (sig && sig.aborted) throw abortError();
    if (!res.ok) return { ok: false, error: `按键失败：${res.error || res.stderr}` };
    return { ok: true, action: 'key' };
  }

  _readClipboard() {
    return new Promise((resolve) => {
      try {
        const child = spawn('xclip', ['-selection', 'clipboard', '-o'], { stdio: ['ignore', 'pipe', 'ignore'] });
        const chunks = [];
        let size = 0;
        const timer = setTimeout(() => { try { child.kill(); } catch (_) { /* ignore */ } resolve(null); }, 700);
        child.stdout.on('data', (c) => { size += c.length; if (size <= 512 * 1024) chunks.push(c); });
        child.on('error', () => { clearTimeout(timer); resolve(null); });
        child.on('close', (code) => { clearTimeout(timer); resolve(code === 0 ? Buffer.concat(chunks) : null); });
      } catch (_) { resolve(null); }
    });
  }

  _writeClipboard(buffer) {
    return new Promise((resolve) => {
      try {
        const child = spawn('xclip', ['-selection', 'clipboard', '-i'], { stdio: ['pipe', 'ignore', 'ignore'] });
        const timer = setTimeout(() => { try { child.kill(); } catch (_) { /* ignore */ } resolve(false); }, 1500);
        child.on('error', () => { clearTimeout(timer); resolve(false); });
        child.on('close', (code) => { clearTimeout(timer); resolve(code === 0); });
        try { child.stdin.end(buffer); } catch (_) { try { child.kill(); } catch (__) { /* ignore */ } resolve(false); }
      } catch (_) { resolve(false); }
    });
  }

  async type(args = {}) {
    const sig = this._activeSignal || null;
    throwIfAborted(sig);
    const text = args.text == null ? '' : String(args.text);
    if (!text) return { ok: false, error: 'text 不能为空。' };
    let typeArgs = args || {};
    if (typeArgs.element_id) {
      const target = this._resolveNumberedPoint(typeArgs.element_id);
      if (!target) return { ok: false, error: this._staleElementError(typeArgs.element_id) };
      const ck = await this.click({ element_id: typeArgs.element_id });
      if (!ck.ok) return ck;
      if (!(await sleepAbort(70, sig))) throw abortError();
      typeArgs = { ...typeArgs };
      delete typeArgs.element_id;
    }
    const deps = await this._requireXdotool();
    throwIfAborted(sig);
    let targetId = this.boundWindowId || this.lastForegroundId;
    let targetInfo = null;
    if (targetId) {
      const fr = await this._ensureWindowFocused(targetId, { allowOwnedPopup: true, signal: sig });
      if (sig && sig.aborted) throw abortError();
      if (!fr.ok) return { ok: false, error: fr.error };
      if (fr.ownedWindow && fr.activeId) {
        this.boundWindowId = Number(fr.activeId);
        this.lastForegroundId = Number(fr.activeId);
      } else {
        this.lastForegroundId = Number(this.boundWindowId || targetId);
      }
      targetId = Number(this.boundWindowId || targetId);
      targetInfo = await screen.getWindowDetails(targetId, { signal: sig });
    } else {
      const active = await screen.getActiveWindowId(sig);
      if (sig && sig.aborted) throw abortError();
      if (!active) return { ok: false, error: '没有可输入文字的前台窗口，请先 desktop_observe 或 desktop_click。' };
      targetId = Number(active);
      this.lastForegroundId = targetId;
      targetInfo = await screen.getWindowDetails(targetId, { signal: sig });
      if (targetInfo && screen.isOwnWindow(targetInfo)) return { ok: false, error: '当前焦点在 Navi 自身窗口，不能向自己输入文字；请先观察或点击目标输入框。' };
    }
    if (deps.hasXclip) {
      const previous = await this._readClipboard();
      const wrote = await this._writeClipboard(Buffer.from(text, 'utf8'));
      if (wrote) {
        if (!(await sleepAbort(80, sig))) {
          if (previous !== null) await this._writeClipboard(previous);
          throw abortError();
        }
        const pasteKey = pasteShortcutForWindow(targetInfo);
        const paste = await screen.runCmd('xdotool', ['key', '--clearmodifiers', pasteKey], { timeoutMs: 3000, signal: sig });
        if (sig && sig.aborted) {
          if (previous !== null) await this._writeClipboard(previous);
          throw abortError();
        }
        // 给终端 / GTK 应用留出读取剪贴板的时间，避免慢环境里提前恢复导致粘入旧内容。
        await sleepAbort(450, sig);
        if (previous !== null) {
          await this._writeClipboard(previous);
        } else {
          // 原来没有可读文本：写入空串清掉本次粘贴内容。
          await this._writeClipboard(Buffer.alloc(0));
        }
        if (sig && sig.aborted) throw abortError();
        if (paste.ok) return { ok: true, action: 'type', method: 'clipboard' };
        return { ok: false, error: `粘贴输入失败：${paste.stderr || paste.error || ''}` };
      }
    }
    if (!isAsciiOnly(text)) {
      return {
        ok: false,
        error: deps.hasXclip
          ? '写入剪贴板失败，无法输入中文等非 ASCII 文本。请确认 xclip 可用且当前处于 X11 / XWayland 会话。'
          : 'Linux 输入中文等非 ASCII 文本需要 xclip。请先安装：sudo apt install xclip',
      };
    }
    const fallback = await screen.runCmd('xdotool', ['type', '--clearmodifiers', '--delay', '12', '--', text], { timeoutMs: 8000, signal: sig });
    if (sig && sig.aborted) throw abortError();
    if (!fallback.ok) return { ok: false, error: `输入文字失败：${fallback.error || fallback.stderr}` };
    return { ok: true, action: 'type', method: 'xdotool-type' };
  }

  async invoke(args = {}) {
    await this._requireXdotool();
    if (!args.element_id) return { ok: false, error: 'element_id 不能为空。' };
    const target = this._resolveNumberedPoint(args.element_id);
    if (!target) return { ok: false, error: this._staleElementError(args.element_id) };
    const res = await this.click({ element_id: args.element_id });
    if (res && res.ok) return { ...res, action: 'click', numbered: true };
    return res || { ok: false, error: this._staleElementError(args.element_id) };
  }

  async setValue() {
    await this._requireXdotool();
    return { ok: false, error: this._elementError() };
  }

  async invokeTool(name, args = {}, signal = null) {
    this._activeSignal = signal || null;
    try {
      const sig = this._activeSignal;
      throwIfAborted(sig);
      switch (name) {
        case 'desktop_windows': return await this.listWindows(sig);
        case 'desktop_screenshot': return await this.fullScreenshot(sig);
        case 'desktop_observe': return await this.observe(args, sig);
        case 'desktop_launch': return await this.launch(args.target, sig);
        case 'desktop_focus': return await this.focus(args, sig);
        case 'desktop_invoke': return await this.invoke(args);
        case 'desktop_set_value': return await this.setValue(args);
        case 'desktop_click': return await this.click(args);
        case 'desktop_move': return await this.move(args);
        case 'desktop_scroll': return await this.scroll(args);
        case 'desktop_drag': return await this.drag(args);
        case 'desktop_key': return await this.key(args);
        case 'desktop_type': return await this.type(args);
        case 'desktop_wait': {
          const seconds = Math.min(10, Math.max(0.2, Number(args.seconds) || 1));
          if (!(await sleepAbort(seconds * 1000, sig))) throw abortError();
          return { ok: true, action: 'wait' };
        }
        default: return { ok: false, error: `未知的桌面工具：${name}` };
      }
    } catch (err) {
      if (err && err.code === 'ABORTED') return { ok: false, error: '操作已取消。', aborted: true };
      const message = err && err.message ? err.message : 'Linux 桌面自动化执行失败。';
      this.logError(`automation:${name}`, err);
      return { ok: false, error: message };
    } finally {
      this._activeSignal = null;
    }
  }

  async close() {
    this.lastObservation = null;
    this.boundWindowId = 0;
    this.lastForegroundId = 0;
  }
}

module.exports = {
  LinuxAutomationExecutor,
  normalizeKeyCombo,
  isExecutableFile,
  findInPath,
  isUrl,
  BUTTON_MAP,
  parsePointerLocation,
  parsePointerWindow,
  smoothMoveArgs,
  isTerminalWindow,
  pasteShortcutForWindow,
  isAsciiOnly,
};