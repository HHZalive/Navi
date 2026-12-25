'use strict';

/**
 * Linux 屏幕读取后端（X11 / XWayland）。
 *
 * 截图：优先 Electron desktopCapturer 逐屏取图后在内存里拼合完整虚拟桌面（BGRA → PNG），
 *       不需要额外系统工具；失败时回退 ImageMagick `import -window root`。
 * 窗口信息：xdotool / xprop（X11 标准工具；没有窗口管理器时会退化为“未识别到活动窗口”，
 *       但截图仍会返回，屏幕上下文不再因为标题为空而整块丢弃）。
 * pageText：当前不做可访问性文本提取，保持空字符串，交给截图与模型读图。
 *
 * 坐标：Electron screen.getAllDisplays() 的 bounds 是 DIP，本模块输出的虚拟桌面 / 窗口坐标全部是 DIP；
 * X11 物理像素 = DIP × 该屏 scaleFactor（Xvfb / 常规 1x 屏两者相等）。
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

function electronApi() {
  try {
    const e = require('electron');
    if (e && typeof e === 'object' && e.desktopCapturer && e.screen) return e;
  } catch (_) { /* plain node / tests */ }
  return null;
}

function runCmd(cmd, args, { timeoutMs = 4000, maxBuffer = 2 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, {
        timeout: timeoutMs,
        maxBuffer,
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C' },
      }, (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0),
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: err ? (err.code === 'ENOENT' ? 'ENOENT' : String(err.message || err)) : '',
        });
      });
    } catch (err) {
      resolve({ ok: false, code: 1, stdout: '', stderr: '', error: String(err && err.message ? err.message : err) });
    }
  });
}

function virtualBounds(displays) {
  const list = Array.isArray(displays) ? displays.filter((d) => d && d.bounds) : [];
  if (!list.length) return { x: 0, y: 0, width: 0, height: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const d of list) {
    minX = Math.min(minX, d.bounds.x);
    minY = Math.min(minY, d.bounds.y);
    maxX = Math.max(maxX, d.bounds.x + d.bounds.width);
    maxY = Math.max(maxY, d.bounds.y + d.bounds.height);
  }
  return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

function parseShellAssignments(text) {
  const out = {};
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

function parseXpropStringValue(output, propertyName) {
  // 例：WM_CLASS(STRING) = "navigator", "firefox"
  const text = String(output || '');
  const re = new RegExp(`^${propertyName}\\([^)]*\\)\\s*=\\s*(.+)$`, 'm');
  const m = re.exec(text);
  if (!m) return '';
  return m[1].trim();
}

function parseWmClass(output) {
  const value = parseXpropStringValue(output, 'WM_CLASS');
  const parts = value.match(/"((?:[^"\\]|\\.)*)"/g);
  if (!parts || !parts.length) return '';
  const last = parts[parts.length - 1].replace(/^"|"$/g, '');
  return last.trim();
}

function parseWindowListFromSearch(stdout) {
  return String(stdout || '')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s))
    .map((s) => Number(s));
}

// 把 X11 物理像素矩形换算成 Electron 的 DIP 坐标（按矩形中心所在显示器取 scaleFactor）。
function nativeRectToDip(rect, displays) {
  if (!rect || !Array.isArray(displays) || !displays.length) return rect ? { ...rect } : null;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  let host = null;
  for (const d of displays) {
    const sf = Number(d.scaleFactor) || 1;
    const left = d.bounds.x * sf;
    const top = d.bounds.y * sf;
    if (cx >= left && cx < left + d.bounds.width * sf && cy >= top && cy < top + d.bounds.height * sf) { host = d; break; }
  }
  const sf = Number((host || displays[0]).scaleFactor) || 1;
  return {
    x: Math.round(rect.x / sf),
    y: Math.round(rect.y / sf),
    width: Math.round(rect.width / sf),
    height: Math.round(rect.height / sf),
  };
}

function dipPointToNative(x, y, displays) {
  const px = Number(x);
  const py = Number(y);
  if (!Array.isArray(displays) || !displays.length) return { x: Math.round(px), y: Math.round(py) };
  for (const d of displays) {
    const sf = Number(d.scaleFactor) || 1;
    if (px >= d.bounds.x && px < d.bounds.x + d.bounds.width && py >= d.bounds.y && py < d.bounds.y + d.bounds.height) {
      return { x: Math.round(px * sf), y: Math.round(py * sf) };
    }
  }
  const sf = Number(displays[0].scaleFactor) || 1;
  return { x: Math.round(px * sf), y: Math.round(py * sf) };
}

function getDisplays() {
  const electron = electronApi();
  if (!electron) return [];
  try {
    return electron.screen.getAllDisplays().map((d) => ({
      id: d.id,
      bounds: { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height },
      scaleFactor: Number(d.scaleFactor) || 1,
    }));
  } catch (_) {
    return [];
  }
}

function pickSourceForDisplay(sources, display, index) {
  const list = Array.isArray(sources) ? sources : [];
  if (!list.length) return null;
  const byId = list.find((s) => String(s.display_id || '') === String(display.id));
  if (byId) return byId;
  if (list.length === index + 1 || list.length > index) {
    // 某些环境 display_id 为空：源的数量与屏幕数一致时按顺序对应。
    if (list.length === 1 && index > 0) return null;
    return list[index] || null;
  }
  return null;
}

function blitBitmap(canvas, canvasWidth, canvasHeight, bmp, bmpW, bmpH, offX, offY) {
  if (!bmp || bmp.length < bmpW * bmpH * 4) return false;
  const rowBytes = bmpW * 4;
  for (let row = 0; row < bmpH; row += 1) {
    const dstY = offY + row;
    if (dstY < 0 || dstY >= canvasHeight) continue;
    const dstX = Math.max(0, offX);
    const srcX = Math.max(0, -offX);
    const copyW = Math.min(bmpW - srcX, canvasWidth - dstX);
    if (copyW <= 0) continue;
    const srcStart = row * rowBytes + srcX * 4;
    bmp.copy(canvas, (dstY * canvasWidth + dstX) * 4, srcStart, srcStart + copyW * 4);
  }
  return true;
}

function withTimeout(promise, ms, fallbackValue) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => { if (!settled) { settled = true; resolve(fallbackValue); } }, ms);
    promise.then((v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } })
      .catch(() => { if (!settled) { settled = true; clearTimeout(timer); resolve(fallbackValue); } });
  });
}

async function captureWithDesktopCapturer(outPath, timeoutMs) {
  const electron = electronApi();
  if (!electron) return { ok: false, error: 'electron desktopCapturer 不可用' };
  const displays = getDisplays();
  if (!displays.length) return { ok: false, error: '没有检测到显示器' };
  const vb = virtualBounds(displays);
  if (vb.width < 1 || vb.height < 1) return { ok: false, error: '显示器尺寸无效' };

  const maxNativeW = Math.max(...displays.map((d) => Math.round(d.bounds.width * d.scaleFactor)));
  const maxNativeH = Math.max(...displays.map((d) => Math.round(d.bounds.height * d.scaleFactor)));
  const sources = await withTimeout(
    electron.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: maxNativeW, height: maxNativeH }, fetchWindowIcons: false }),
    Math.max(1500, Math.min(timeoutMs, 6000)),
    null,
  );
  if (!sources || !sources.length) return { ok: false, error: 'desktopCapturer 没有返回屏幕源' };

  const nativeImage = electron.nativeImage;
  // 只有一块源但有多块屏：按整张虚拟桌面处理（等比缩放到虚拟桌面 DIP 尺寸）。
  if (sources.length === 1 && displays.length > 1) {
    let img = sources[0].thumbnail;
    if (!img || img.isEmpty()) return { ok: false, error: '屏幕缩略图为空' };
    const size = img.getSize();
    if (size.width !== vb.width || size.height !== vb.height) {
      img = img.resize({ width: vb.width, height: vb.height, quality: 'best' });
    }
    const composed = nativeImage.createFromBitmap(img.toBitmap(), { width: vb.width, height: vb.height });
    fs.writeFileSync(outPath, composed.toPNG());
    return { ok: true, path: outPath, width: vb.width, height: vb.height, virtualX: vb.x, virtualY: vb.y, screenCount: displays.length, method: 'linux-desktop-capturer' };
  }

  const canvas = Buffer.alloc(vb.width * vb.height * 4);
  let painted = 0;
  for (let i = 0; i < displays.length; i += 1) {
    const d = displays[i];
    const source = pickSourceForDisplay(sources, d, i);
    if (!source || !source.thumbnail || source.thumbnail.isEmpty()) continue;
    const targetW = Math.max(1, Math.round(d.bounds.width));
    const targetH = Math.max(1, Math.round(d.bounds.height));
    let img = source.thumbnail;
    const size = img.getSize();
    if (size.width !== targetW || size.height !== targetH) {
      img = img.resize({ width: targetW, height: targetH, quality: 'best' });
    }
    const finalSize = img.getSize();
    const bmp = img.toBitmap();
    if (finalSize.width !== targetW || finalSize.height !== targetH) continue;
    const ok = blitBitmap(canvas, vb.width, vb.height, bmp, targetW, targetH, Math.round(d.bounds.x - vb.x), Math.round(d.bounds.y - vb.y));
    if (ok) painted += 1;
  }
  if (!painted) return { ok: false, error: '未能合成任何屏幕内容' };
  const composed = nativeImage.createFromBitmap(canvas, { width: vb.width, height: vb.height });
  fs.writeFileSync(outPath, composed.toPNG());
  return { ok: true, path: outPath, width: vb.width, height: vb.height, virtualX: vb.x, virtualY: vb.y, screenCount: displays.length, method: 'linux-desktop-capturer' };
}

async function captureWithImport(outPath, timeoutMs) {
  const res = await runCmd('import', ['-silent', '-window', 'root', outPath], { timeoutMs: Math.min(timeoutMs, 8000) });
  if (!res.ok || !fs.existsSync(outPath) || fs.statSync(outPath).size === 0) return { ok: false, error: res.error || res.stderr || 'import 失败' };
  const displays = getDisplays();
  const vb = virtualBounds(displays);
  let width = vb.width;
  let height = vb.height;
  const electron = electronApi();
  try {
    const size = electron.nativeImage.createFromPath(outPath).getSize();
    if (size.width > 0 && size.height > 0) { width = size.width; height = size.height; }
  } catch (_) { /* ignore */ }
  return {
    ok: true,
    path: outPath,
    width,
    height,
    virtualX: vb.x || 0,
    virtualY: vb.y || 0,
    screenCount: displays.length || 1,
    method: 'linux-import',
  };
}

async function captureDesktopToFile(outPath, { timeoutMs = 8000 } = {}) {
  try { fs.mkdirSync(path.dirname(outPath), { recursive: true }); } catch (_) { /* ignore */ }
  let lastError = '';
  try {
    const primary = await captureWithDesktopCapturer(outPath, timeoutMs);
    if (primary.ok) return primary;
    lastError = primary.error || '';
  } catch (err) {
    lastError = String(err && err.message ? err.message : err);
  }
  try {
    const fb = await captureWithImport(outPath, timeoutMs);
    if (fb.ok) return fb;
    lastError = lastError ? `${lastError}; ${fb.error}` : (fb.error || '');
  } catch (err) {
    lastError = lastError ? `${lastError}; ${err.message}` : String(err && err.message ? err.message : err);
  }
  return { ok: false, error: lastError || '截图失败' };
}

function readProcName(pid) {
  const p = Number(pid);
  if (!Number.isFinite(p) || p <= 0) return '';
  try { return fs.readFileSync(`/proc/${p}/comm`, 'utf8').trim(); } catch (_) { /* fallthrough */ }
  try { return path.basename(fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0')[0] || ''); } catch (_) { return ''; }
}

async function getWindowDetails(id) {
  const winId = String(id);
  const [geoRes, nameRes, pidRes] = await Promise.all([
    runCmd('xdotool', ['getwindowgeometry', '--shell', winId], { timeoutMs: 2500 }),
    runCmd('xdotool', ['getwindowname', winId], { timeoutMs: 2500 }),
    runCmd('xdotool', ['getwindowpid', winId], { timeoutMs: 2500 }),
  ]);
  if (!geoRes.ok) return null;
  const geo = parseShellAssignments(geoRes.stdout);
  const x = Number(geo.X);
  const y = Number(geo.Y);
  const width = Number(geo.WIDTH);
  const height = Number(geo.HEIGHT);
  if (![x, y, width, height].every(Number.isFinite)) return null;
  const pid = pidRes.ok ? Number(String(pidRes.stdout).trim()) : 0;
  let title = nameRes.ok ? String(nameRes.stdout).replace(/\r?\n$/, '') : '';
  const [classRes, typeRes, stateRes] = await Promise.all([
    runCmd('xprop', ['-id', winId, 'WM_CLASS'], { timeoutMs: 2000 }),
    runCmd('xprop', ['-id', winId, '_NET_WM_WINDOW_TYPE'], { timeoutMs: 2000 }),
    runCmd('xprop', ['-id', winId, '_NET_WM_STATE'], { timeoutMs: 2000 }),
  ]);
  if (!title.trim() && classRes.ok) title = parseWmClass(classRes.stdout);
  return {
    id: Number(winId),
    title: title.trim(),
    pid: Number.isFinite(pid) ? pid : 0,
    processName: readProcName(pid),
    className: classRes.ok ? parseWmClass(classRes.stdout) : '',
    nativeRect: { x, y, width, height },
    isDialog: typeRes.ok && /_NET_WM_WINDOW_TYPE_DIALOG/.test(typeRes.stdout),
    minimized: stateRes.ok && /_NET_WM_STATE_HIDDEN/.test(stateRes.stdout),
  };
}

async function getActiveWindowId() {
  const res = await runCmd('xdotool', ['getactivewindow'], { timeoutMs: 2000 });
  if (!res.ok) return 0;
  const id = Number(String(res.stdout).trim());
  return Number.isFinite(id) && id > 0 ? id : 0;
}

async function getActiveWindowInfo() {
  const id = await getActiveWindowId();
  if (!id) return null;
  return getWindowDetails(id);
}

async function listVisibleWindowIds() {
  const ids = new Set();
  // EWMH 窗口列表（有窗口管理器时最可靠）。
  const rootRes = await runCmd('xprop', ['-root', '_NET_CLIENT_LIST'], { timeoutMs: 2000 });
  if (rootRes.ok) {
    const m = /#\s*(.+)$/m.exec(rootRes.stdout);
    if (m) {
      for (const tok of m[1].split(',').map((s) => s.trim())) {
        if (/^\d+$/.test(tok)) ids.add(Number(tok));
      }
    }
  }
  // xdotool 搜索作为补充（无窗口管理器时只有它可用）。
  const sRes = await runCmd('xdotool', ['search', '--onlyvisible', '--name', '.*'], { timeoutMs: 2500 });
  if (sRes.ok) {
    for (const id of parseWindowListFromSearch(sRes.stdout)) ids.add(id);
  }
  return [...ids];
}

async function listX11Windows() {
  const activeId = await getActiveWindowId();
  const ids = await listVisibleWindowIds();
  const displays = getDisplays();
  const windows = [];
  for (const id of ids.slice(0, 60)) {
    const d = await getWindowDetails(id);
    if (!d) continue;
    if (d.nativeRect.width < 40 || d.nativeRect.height < 40) continue;
    if (d.minimized) continue;
    const dip = nativeRectToDip(d.nativeRect, displays);
    windows.push({
      id: d.id,
      title: d.title || d.processName || '未命名窗口',
      process: d.processName || d.className || '',
      pid: d.pid,
      className: d.className,
      isDialog: d.isDialog,
      bounds: dip,
      minimized: false,
      foreground: d.id === activeId,
      ownerTitle: '',
    });
  }
  windows.sort((a, b) => Number(b.foreground) - Number(a.foreground));
  return windows;
}

async function captureScreenContextLinux({ dataDir, timeoutMs = 9000 } = {}) {
  if (!dataDir) return null;
  const ctxDir = path.join(dataDir, 'context');
  try { fs.mkdirSync(ctxDir, { recursive: true }); } catch (_) { return null; }
  const shotPath = path.join(ctxDir, 'current-screen.png');
  try { fs.unlinkSync(shotPath); } catch (_) { /* ignore */ }
  let cap = null;
  try { cap = await captureDesktopToFile(shotPath, { timeoutMs }); } catch (_) { cap = null; }
  if (!cap || !cap.ok) return null;

  const displays = getDisplays();
  let win = null;
  try { win = await getActiveWindowInfo(); } catch (_) { win = null; }
  const dip = win ? nativeRectToDip(win.nativeRect, displays) : null;
  let windowX = 0;
  let windowY = 0;
  let windowWidth = 0;
  let windowHeight = 0;
  if (dip) {
    windowX = dip.x;
    windowY = dip.y;
    windowWidth = dip.width;
    windowHeight = dip.height;
  }
  return {
    ok: true,
    title: win && win.title ? win.title : '',
    processName: win ? (win.processName || win.className || '') : '',
    url: '',
    pageText: '',
    ocrUsed: false,
    screenshotPath: cap.path,
    width: cap.width,
    height: cap.height,
    virtualX: cap.virtualX,
    virtualY: cap.virtualY,
    windowX,
    windowY,
    windowWidth,
    windowHeight,
    screenCount: cap.screenCount,
    screenshotScope: 'all-screens',
    method: cap.method,
  };
}

module.exports = {
  runCmd,
  virtualBounds,
  parseShellAssignments,
  parseWmClass,
  parseWindowListFromSearch,
  nativeRectToDip,
  dipPointToNative,
  getDisplays,
  pickSourceForDisplay,
  blitBitmap,
  captureDesktopToFile,
  getActiveWindowInfo,
  listX11Windows,
  captureScreenContextLinux,
  readProcName,
};