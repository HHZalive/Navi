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

async function getPointerPosition() {
  const res = await screen.runCmd('xdotool', ['getmouselocation', '--shell'], { timeoutMs: 1200 });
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

async function movePointerSmooth(from, to) {
  if (from && Math.round(from.x) === to.x && Math.round(from.y) === to.y) return { ok: true, stdout: '', stderr: '' };
  const args = smoothMoveArgs(from, to);
  const res = await screen.runCmd('xdotool', args, { timeoutMs: 3000 });
  if (res.ok) return res;
  // 某些 xdotool 版本不接受链式平滑参数时退回单次移动；不用 --sync，避免目标与当前坐标相同时卡到超时。
  return screen.runCmd('xdotool', ['mousemove', String(to.x), String(to.y)], { timeoutMs: 2000 });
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
      child.once('error', (err) => { if (!settled) { settled = true; resolve({ ok: false, error: String(err && err.message ? err.message : err) }); } });
      child.once('spawn', () => { if (!settled) { settled = true; try { child.unref(); } catch (_) { /* ignore */ } resolve({ ok: true }); } });
    } catch (err) {
      resolve({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });
}

class LinuxAutomationExecutor {
  constructor({ dataDir, isTestMode = false, logError = () => {} } = {}) {
    this.dataDir = dataDir;
    this.isTestMode = Boolean(isTestMode);
    this.logError = logError;
    this.lastObservation = null;
    this.mockCalls = [];
    this._deps = null;
    this.boundWindowId = 0;
    this.lastForegroundId = 0;
    this.numberingGeneration = 0;
  }

  get resultDir() { return path.join(this.dataDir, 'automation'); }

  _ensureResultDir() {
    fs.mkdirSync(this.resultDir, { recursive: true });
  }

  async _checkDeps() {
    if (this._deps) return this._deps;
    const probe = async (cmd, args) => (await screen.runCmd(cmd, args, { timeoutMs: 3000 })).ok;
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

  async _ensureWindowFocused(id) {
    const n = Number(id);
    if (!Number.isFinite(n) || n <= 0) return { ok: true };
    let focused = await screen.getFocusedWindowId();
    if (focused === n) return { ok: true };
    await screen.runCmd('xdotool', ['windowactivate', '--sync', String(n)], { timeoutMs: 2500 });
    await sleep(110);
    focused = await screen.getFocusedWindowId();
    if (focused === n) return { ok: true };
    await screen.runCmd('xdotool', ['windowfocus', String(n)], { timeoutMs: 2000 });
    await sleep(90);
    focused = await screen.getFocusedWindowId();
    if (focused === n) return { ok: true };
    return {
      ok: false,
      error: `无法把窗口 ${n} 切到前台并取得输入焦点，操作已中止；该窗口可能已关闭、被最小化或窗口管理器限制了激活，请先 desktop_windows 查看并重新 desktop_observe。`,
    };
  }

  async _ensureBoundFocus() {
    if (!this.boundWindowId) return { ok: true };
    return this._ensureWindowFocused(this.boundWindowId);
  }

  async _activateWindowUnderPoint(pt) {
    const from = await getPointerPosition();
    const mv = await movePointerSmooth(from, pt);
    if (!mv.ok) return { ok: false, error: `移动鼠标失败：${mv.error || mv.stderr}` };
    await sleep(50);
    const loc = await screen.runCmd('xdotool', ['getmouselocation', '--shell'], { timeoutMs: 1200 });
    const wid = loc.ok ? parsePointerWindow(loc.stdout) : 0;
    if (!wid) return { ok: true };
    const info = await screen.getWindowDetails(wid);
    if (!info) return { ok: true };
    if (screen.isOwnWindow(info)) {
      // Navi 自己的置顶悬浮窗应穿透；不要把它激活成前台。
      return { ok: true };
    }
    const focused = await screen.getFocusedWindowId();
    if (focused === Number(info.id)) {
      this.lastForegroundId = Number(info.id);
      return { ok: true };
    }
    const fr = await this._ensureWindowFocused(info.id);
    if (!fr.ok) return fr;
    this.lastForegroundId = Number(info.id);
    return { ok: true };
  }

  async listWindows() {
    await this._requireXdotool();
    const windows = await screen.listX11Windows();
    return { ok: true, windows };
  }

  async fullScreenshot() {
    this._ensureResultDir();
    const shotPath = path.join(this.resultDir, `screen-${Date.now()}.png`);
    const cap = await screen.captureDesktopToFile(shotPath, { timeoutMs: 8000 });
    if (!cap || !cap.ok) throw new Error(`全屏截图失败：${(cap && cap.error) || '未知原因'}`);
    let win = null;
    try { win = await screen.getActiveWindowInfo(); } catch (_) { win = null; }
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

  async observe(options = {}) {
    await this._requireXdotool();
    this._ensureResultDir();
    // 每次观察立即作废上次编号：先清空 lastObservation，再递增代次。
    this.lastObservation = null;
    const generation = this.numberingGeneration + 1;
    this.numberingGeneration = generation;
    let windows = await screen.listX11Windows();
    let target = this._pickWindow(windows, options);

    // 观察前先把目标窗口切到前台并等待布局稳定，避免全屏截图被其他窗口遮挡。
    const fr = await this._ensureWindowFocused(target.id);
    if (!fr.ok) throw new Error(fr.error);
    await sleep(130);
    windows = await screen.listX11Windows();
    const refreshed = windows.find((w) => Number(w.id) === Number(target.id));
    if (refreshed) target = refreshed;

    const fullPath = path.join(this.resultDir, `screen-${Date.now()}.png`);
    const cap = await screen.captureDesktopToFile(fullPath, { timeoutMs: 8000 });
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
      const annotated = this._numberShot(shotMeta, generation);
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

  _numberShot(shotMeta, generation) {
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
    const labelScale = size.width > 2400 ? 2 : 1;
    const targets = numbering.tagTargets(pixels, size.width, size.height, {
      maxTargets: numbering.MAX_TARGETS,
      labelScale,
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

  async launch(target) {
    const value = String(target == null ? '' : target).trim();
    if (!value) return { ok: false, error: 'target 不能为空。' };
    const before = new Set((await screen.listX11Windows()).map((w) => w.id));
    let spawned = null;
    if (isUrl(value)) {
      spawned = await spawnDetached('xdg-open', [value]);
    } else if (path.isAbsolute(value) || value.startsWith('~/') || value.startsWith('./')) {
      const filePath = value.startsWith('~/') ? path.join(process.env.HOME || '', value.slice(2)) : value;
      if (!fs.existsSync(filePath)) return { ok: false, error: `路径不存在：${value}` };
      spawned = await spawnDetached('xdg-open', [path.resolve(filePath)]);
    } else {
      const exe = findInPath(value);
      if (exe) {
        spawned = await spawnDetached(exe, []);
      } else if (findInPath('gtk-launch')) {
        spawned = await spawnDetached('gtk-launch', [value]);
      } else {
        return { ok: false, error: `没有找到可执行程序或应用“${value}”。请给出应用名（如 firefox、gedit）、完整路径或网址。` };
      }
    }
    if (spawned && spawned.ok === false) {
      return { ok: false, error: `启动失败：${spawned.error}` };
    }
    // 给新窗口一点出现时间，最多等约 4 秒。
    let found = null;
    for (let i = 0; i < 10; i += 1) {
      await sleep(400);
      const now = await screen.listX11Windows();
      const fresh = now.find((w) => !before.has(w.id));
      if (fresh) { found = fresh; break; }
    }
    await sleep(300);
    if (!found) {
      const now = await screen.listX11Windows();
      found = now.find((w) => w.foreground) || now[0] || null;
    }
    if (found) {
      await this._ensureWindowFocused(found.id);
      await sleep(100);
      const after = await screen.listX11Windows();
      const refreshed = after.find((w) => Number(w.id) === Number(found.id));
      if (refreshed) found = refreshed;
      this.lastForegroundId = Number(found.id);
      this.boundWindowId = 0;
    }
    this.lastObservation = null;
    this.numberingGeneration += 1;
    return { ok: true, window: found ? { id: found.id, title: found.title, process: found.process, bounds: found.bounds } : null, action: 'launch' };
  }

  async focus(options = {}) {
    await this._requireXdotool();
    const windows = await screen.listX11Windows();
    const target = this._pickWindow(windows, options);
    const fr = await this._ensureWindowFocused(target.id);
    if (!fr.ok) return { ok: false, error: fr.error };
    await sleep(130);
    const after = await screen.listX11Windows();
    const w = after.find((x) => Number(x.id) === Number(target.id)) || target;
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
    if (!this.boundWindowId) return { pt };
    const fr = await this._ensureBoundFocus();
    if (!fr.ok) return { error: fr.error };
    return { pt };
  }

  async click(args = {}) {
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
    if (this.boundWindowId) {
      const fr = await this._ensureBoundFocus();
      if (!fr.ok) return { ok: false, error: fr.error };
      const from = await getPointerPosition();
      const mv = await movePointerSmooth(from, pt);
      if (!mv.ok) return { ok: false, error: `移动鼠标失败：${mv.error || mv.stderr}` };
      await sleep(30);
    } else {
      const act = await this._activateWindowUnderPoint(pt);
      if (!act.ok) return { ok: false, error: act.error };
      await sleep(30);
    }
    const ck = await screen.runCmd('xdotool', ['click', '--repeat', String(clicks), '--delay', '120', String(button)], { timeoutMs: 3000 });
    if (!ck.ok) return { ok: false, error: `点击失败：${ck.error || ck.stderr}` };
    if (!this.boundWindowId) {
      try {
        const aw = await screen.getActiveWindowInfo();
        if (aw) this.lastForegroundId = Number(aw.id);
      } catch (_) { /* ignore */ }
    }
    return { ok: true, action: 'click' };
  }

  async move(args = {}) {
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
    const from = await getPointerPosition();
    const mv = await movePointerSmooth(from, pt);
    if (!mv.ok) return { ok: false, error: `移动鼠标失败：${mv.error || mv.stderr}` };
    return { ok: true, action: 'move' };
  }

  async scroll(args = {}) {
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
    if (this.boundWindowId) {
      const fr = await this._ensureBoundFocus();
      if (!fr.ok) return { ok: false, error: fr.error };
      const from = await getPointerPosition();
      const mv = await movePointerSmooth(from, pt);
      if (!mv.ok) return { ok: false, error: `移动鼠标失败：${mv.error || mv.stderr}` };
    } else {
      const act = await this._activateWindowUnderPoint(pt);
      if (!act.ok) return { ok: false, error: act.error };
    }
    await sleep(30);
    const ck = await screen.runCmd('xdotool', ['click', '--repeat', String(amount), '--delay', '60', String(button)], { timeoutMs: 3000 });
    if (!ck.ok) return { ok: false, error: `滚动失败：${ck.error || ck.stderr}` };
    return { ok: true, action: 'scroll' };
  }

  async drag(args = {}) {
    await this._requireXdotool();
    const from = this._pointToNative({ x: args.from_x, y: args.from_y });
    const to = this._pointToNative({ x: args.to_x, y: args.to_y });
    if (!from || !to) return { ok: false, error: '拖拽坐标无效。' };
    if (this.boundWindowId) {
      const fr = await this._ensureBoundFocus();
      if (!fr.ok) return { ok: false, error: fr.error };
    } else {
      const act = await this._activateWindowUnderPoint(from);
      if (!act.ok) return { ok: false, error: act.error };
    }
    const pointer = await getPointerPosition();
    const argsArr = [
      ...smoothMoveArgs(pointer, from, { durationMs: 140, easing: 'inout' }),
      'sleep', '0.06',
      'mousedown', '1',
      'sleep', '0.07',
      ...smoothMoveArgs(from, to, { durationMs: 420, easing: 'inout' }),
      'sleep', '0.09',
      'mouseup', '1',
    ];
    let res = await screen.runCmd('xdotool', argsArr, { timeoutMs: 5000 });
    if (!res.ok) {
      await screen.runCmd('xdotool', ['mouseup', '1'], { timeoutMs: 1200 });
      res = await screen.runCmd('xdotool', [
        'mousemove', String(from.x), String(from.y),
        'mousedown', '1',
        'sleep', '0.08',
        'mousemove', '--sync', String(to.x), String(to.y),
        'sleep', '0.08',
        'mouseup', '1',
      ], { timeoutMs: 4000 });
      if (!res.ok) await screen.runCmd('xdotool', ['mouseup', '1'], { timeoutMs: 1200 });
    }
    if (!res.ok) return { ok: false, error: `拖拽失败：${res.error || res.stderr}` };
    return { ok: true, action: 'drag' };
  }

  async key(args = {}) {
    await this._requireXdotool();
    const combo = normalizeKeyCombo(args.keys);
    if (!combo) return { ok: false, error: `无法识别的按键：${args.keys || '（空）'}` };
    const targetId = this.boundWindowId || this.lastForegroundId;
    if (targetId) {
      const fr = await this._ensureWindowFocused(targetId);
      if (!fr.ok) return { ok: false, error: fr.error };
    } else {
      const focused = await screen.getFocusedWindowId();
      if (!focused) return { ok: false, error: '没有可接收按键的前台窗口，请先 desktop_observe 或 desktop_click。' };
      const info = await screen.getWindowDetails(focused);
      if (info && screen.isOwnWindow(info)) return { ok: false, error: '当前焦点在 Navi 自身窗口，不能向自己发送按键；请先激活或观察目标窗口。' };
    }
    const res = await screen.runCmd('xdotool', ['key', '--clearmodifiers', '--delay', '30', combo], { timeoutMs: 4000 });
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
    const text = args.text == null ? '' : String(args.text);
    if (!text) return { ok: false, error: 'text 不能为空。' };
    let typeArgs = args || {};
    if (typeArgs.element_id) {
      const target = this._resolveNumberedPoint(typeArgs.element_id);
      if (!target) return { ok: false, error: this._staleElementError(typeArgs.element_id) };
      const ck = await this.click({ element_id: typeArgs.element_id });
      if (!ck.ok) return ck;
      await sleep(70);
      typeArgs = { ...typeArgs };
      delete typeArgs.element_id;
    }
    const deps = await this._requireXdotool();
    const targetId = this.boundWindowId || this.lastForegroundId;
    let targetInfo = null;
    if (targetId) {
      const fr = await this._ensureWindowFocused(targetId);
      if (!fr.ok) return { ok: false, error: fr.error };
      targetInfo = await screen.getWindowDetails(targetId);
    } else {
      const focused = await screen.getFocusedWindowId();
      if (!focused) return { ok: false, error: '没有可输入文字的前台窗口，请先 desktop_observe 或 desktop_click。' };
      targetInfo = await screen.getWindowDetails(focused);
      if (targetInfo && screen.isOwnWindow(targetInfo)) return { ok: false, error: '当前焦点在 Navi 自身窗口，不能向自己输入文字；请先观察或点击目标输入框。' };
    }
    if (deps.hasXclip) {
      const previous = await this._readClipboard();
      const wrote = await this._writeClipboard(Buffer.from(text, 'utf8'));
      if (wrote) {
        await sleep(80);
        const pasteKey = pasteShortcutForWindow(targetInfo);
        const paste = await screen.runCmd('xdotool', ['key', '--clearmodifiers', pasteKey], { timeoutMs: 3000 });
        // 给终端 / GTK 应用留出读取剪贴板的时间，避免慢环境里提前恢复导致粘入旧内容。
        await sleep(450);
        if (previous !== null) {
          await this._writeClipboard(previous);
        } else {
          // 原来没有可读文本：写入空串清掉本次粘贴内容。
          await this._writeClipboard(Buffer.alloc(0));
        }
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
    const fallback = await screen.runCmd('xdotool', ['type', '--clearmodifiers', '--delay', '12', '--', text], { timeoutMs: 8000 });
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

  async invokeTool(name, args = {}) {
    try {
      switch (name) {
        case 'desktop_windows': return await this.listWindows();
        case 'desktop_screenshot': return await this.fullScreenshot();
        case 'desktop_observe': return await this.observe(args);
        case 'desktop_launch': return await this.launch(args.target);
        case 'desktop_focus': return await this.focus(args);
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
          await sleep(seconds * 1000);
          return { ok: true, action: 'wait' };
        }
        default: return { ok: false, error: `未知的桌面工具：${name}` };
      }
    } catch (err) {
      const message = err && err.message ? err.message : 'Linux 桌面自动化执行失败。';
      this.logError(`automation:${name}`, err);
      return { ok: false, error: message };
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