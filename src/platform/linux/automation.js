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
 *   - 鼠标 / 键盘：xdotool；文字输入优先写入剪贴板后 Ctrl+V（支持中文、日文等非 ASCII，多行），
 *     无 xclip 时退回 xdotool type；剪贴板内容尝试恢复；
 *   - 语义控件（element_id / desktop_invoke / desktop_set_value）：当前 Linux 后端不提供 AT-SPI 语义树，
 *     observe 的 elements 为空数组，模型按既有提示改用窗口截图坐标 + 键盘完成操作；
 *     这两个工具会返回明确的可操作提示，而不是静默失败。
 *   - 所有外部命令都以参数数组直接 execFile，不经过 shell，不拼接模型给的字符串。
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const screen = require('./screen');

const RESULT_KEEP = 1;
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
    const dip = win ? screen.nativeRectToDip(win.nativeRect, this._displays()) : null;
    this.lastObservation = null;
    this._pruneOldShots(shotPath);
    return {
      ok: true,
      path: cap.path,
      width: cap.width,
      height: cap.height,
      virtualX: cap.virtualX,
      virtualY: cap.virtualY,
      screenCount: cap.screenCount,
      method: cap.method,
      foreground: win ? {
        title: win.title || '',
        processName: win.processName || win.className || '',
        x: dip ? dip.x : 0,
        y: dip ? dip.y : 0,
        width: dip ? dip.width : 0,
        height: dip ? dip.height : 0,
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
    throw new Error('当前没有可观察的窗口（桌面为空或窗口管理器未运行）。');
  }

  async observe(options = {}) {
    await this._requireXdotool();
    this._ensureResultDir();
    const windows = await screen.listX11Windows();
    const target = this._pickWindow(windows, options);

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
          const sx = size.width / cap.width;
          const sy = size.height / cap.height;
          const bx = target.bounds.x - cap.virtualX;
          const by = target.bounds.y - cap.virtualY;
          const x0 = Math.max(0, Math.round(bx * sx));
          const y0 = Math.max(0, Math.round(by * sy));
          const x1 = Math.min(size.width, Math.round((bx + target.bounds.width) * sx));
          const y1 = Math.min(size.height, Math.round((by + target.bounds.height) * sy));
          if (x1 - x0 >= 4 && y1 - y0 >= 4) {
            const crop = fullImg.crop({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
            fs.writeFileSync(shotPath, crop.toPNG());
            shotMeta = {
              path: shotPath,
              width: x1 - x0,
              height: y1 - y0,
              screenX: cap.virtualX + x0 / sx,
              screenY: cap.virtualY + y0 / sy,
              windowX: target.bounds.x,
              windowY: target.bounds.y,
              windowWidth: target.bounds.width,
              windowHeight: target.bounds.height,
              method: cap.method,
            };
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
        windowX: target.bounds.x,
        windowY: target.bounds.y,
        windowWidth: target.bounds.width,
        windowHeight: target.bounds.height,
        method: cap.method,
      };
    } else {
      try { fs.unlinkSync(fullPath); } catch (_) { /* ignore */ }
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
    const obs = { ok: true, window: win, screenshot: shotMeta, elements: [] };
    this.lastObservation = obs;
    this._pruneOldShots(shotMeta.path);
    return obs;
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
      found = now.find((w) => w.foreground) || null;
    }
    return { ok: true, window: found ? { id: found.id, title: found.title, process: found.process, bounds: found.bounds } : null, action: 'launch' };
  }

  async focus(options = {}) {
    await this._requireXdotool();
    const windows = await screen.listX11Windows();
    const target = this._pickWindow(windows, options);
    await screen.runCmd('xdotool', ['windowactivate', '--sync', String(target.id)], { timeoutMs: 2500 });
    await screen.runCmd('xdotool', ['windowfocus', String(target.id)], { timeoutMs: 2000 });
    await sleep(200);
    const after = await screen.listX11Windows();
    const w = after.find((x) => x.id === target.id) || target;
    return { ok: true, action: 'focus', window: { id: w.id, title: w.title, process: w.process, bounds: w.bounds } };
  }

  _elementError() {
    return '当前 Linux 后端没有可用的语义控件列表（未接入 AT-SPI），无法通过 element_id 操作。请先 desktop_observe 查看窗口截图，再用 desktop_click / desktop_scroll / desktop_drag 的窗口截图坐标操作，文字输入用 desktop_type / desktop_key。';
  }

  _staleElementError(elementId) {
    return `控件编号 ${elementId || '（空）'} 无效：本次窗口观察没有语义控件（Linux 后端不提供 element_id），请改用窗口截图坐标操作。`;
  }

  _pointToNative(args) {
    const x = Number(args && args.x);
    const y = Number(args && args.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return screen.dipPointToNative(x, y, this._displays());
  }

  async click(args = {}) {
    await this._requireXdotool();
    if (args.element_id) return { ok: false, error: this._staleElementError(args.element_id) };
    const pt = this._pointToNative(args);
    if (!pt) return { ok: false, error: '点击坐标无效：x / y 必须是数字。' };
    const button = Object.prototype.hasOwnProperty.call(BUTTON_MAP, args.button) ? BUTTON_MAP[args.button] : 1;
    const clicks = Math.min(3, Math.max(1, Math.round(Number(args.clicks) || 1)));
    const from = await getPointerPosition();
    const mv = await movePointerSmooth(from, pt);
    if (!mv.ok) return { ok: false, error: `移动鼠标失败：${mv.error || mv.stderr}` };
    await sleep(30);
    const ck = await screen.runCmd('xdotool', ['click', '--repeat', String(clicks), '--delay', '120', String(button)], { timeoutMs: 3000 });
    if (!ck.ok) return { ok: false, error: `点击失败：${ck.error || ck.stderr}` };
    return { ok: true, action: 'click' };
  }

  async move(args = {}) {
    await this._requireXdotool();
    if (args.element_id) return { ok: false, error: this._staleElementError(args.element_id) };
    const pt = this._pointToNative(args);
    if (!pt) return { ok: false, error: '移动坐标无效：x / y 必须是数字。' };
    const from = await getPointerPosition();
    const mv = await movePointerSmooth(from, pt);
    if (!mv.ok) return { ok: false, error: `移动鼠标失败：${mv.error || mv.stderr}` };
    return { ok: true, action: 'move' };
  }

  async scroll(args = {}) {
    await this._requireXdotool();
    if (args.element_id) return { ok: false, error: this._staleElementError(args.element_id) };
    const pt = this._pointToNative(args);
    if (!pt) return { ok: false, error: '滚动坐标无效：x / y 必须是数字。' };
    const amount = Math.min(12, Math.max(1, Math.round(Number(args.amount) || 3)));
    const button = args.direction === 'up' ? 4 : 5;
    const from = await getPointerPosition();
    const mv = await movePointerSmooth(from, pt);
    if (!mv.ok) return { ok: false, error: `移动鼠标失败：${mv.error || mv.stderr}` };
    await sleep(30);
    const ck = await screen.runCmd('xdotool', ['click', '--repeat', String(amount), '--delay', '60', String(button)], { timeoutMs: 3000 });
    if (!ck.ok) return { ok: false, error: `滚动失败：${ck.error || ck.stderr}` };
    return { ok: true, action: 'scroll' };
  }

  async drag(args = {}) {
    await this._requireXdotool();
    const from = screen.dipPointToNative(args.from_x, args.from_y, this._displays());
    const to = screen.dipPointToNative(args.to_x, args.to_y, this._displays());
    if (![from.x, from.y, to.x, to.y].every(Number.isFinite)) return { ok: false, error: '拖拽坐标无效。' };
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
      res = await screen.runCmd('xdotool', [
        'mousemove', String(from.x), String(from.y),
        'mousedown', '1',
        'sleep', '0.08',
        'mousemove', '--sync', String(to.x), String(to.y),
        'sleep', '0.08',
        'mouseup', '1',
      ], { timeoutMs: 4000 });
    }
    if (!res.ok) return { ok: false, error: `拖拽失败：${res.error || res.stderr}` };
    return { ok: true, action: 'drag' };
  }

  async key(args = {}) {
    await this._requireXdotool();
    const combo = normalizeKeyCombo(args.keys);
    if (!combo) return { ok: false, error: `无法识别的按键：${args.keys || '（空）'}` };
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
    const deps = await this._requireXdotool();
    const text = args.text == null ? '' : String(args.text);
    if (!text) return { ok: false, error: 'text 不能为空。' };
    if (args.element_id) {
      // Linux 没有语义控件：忽略 element_id，按当前焦点输入（模型应先点击输入框）。
      this.logError('automation:type', new Error(`忽略 element_id=${args.element_id}（Linux 无 AT-SPI），按当前焦点输入`));
    }
    if (deps.hasXclip) {
      const previous = await this._readClipboard();
      const wrote = await this._writeClipboard(Buffer.from(text, 'utf8'));
      if (wrote) {
        await sleep(80);
        const paste = await screen.runCmd('xdotool', ['key', '--clearmodifiers', 'ctrl+v'], { timeoutMs: 3000 });
        await sleep(250);
        if (previous !== null && previous.length) {
          await this._writeClipboard(previous);
        } else if (previous === null) {
          // 原来没有可读文本：写入空串清掉本次粘贴内容。
          await this._writeClipboard(Buffer.from('', 'utf8'));
        }
        if (paste.ok) return { ok: true, action: 'type', method: 'clipboard' };
        return { ok: false, error: `粘贴输入失败：${paste.stderr || paste.error || ''}` };
      }
    }
    const fallback = await screen.runCmd('xdotool', ['type', '--clearmodifiers', '--delay', '12', '--', text], { timeoutMs: 8000 });
    if (!fallback.ok) return { ok: false, error: `输入文字失败：${fallback.error || fallback.stderr}` };
    return { ok: true, action: 'type', method: 'xdotool-type' };
  }

  async invoke(args = {}) {
    await this._requireXdotool();
    if (!args.element_id) return { ok: false, error: 'element_id 不能为空。' };
    return { ok: false, error: this._staleElementError(args.element_id) };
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
  smoothMoveArgs,
};