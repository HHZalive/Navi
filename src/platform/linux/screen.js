'use strict';

/**
 * Linux 屏幕读取后端（X11 / XWayland）。
 *
 * 截图：优先 Electron desktopCapturer 逐屏取原生物理像素后在内存里拼合完整虚拟桌面（BGRA → PNG），
 *       不需要额外系统工具；失败时回退 ImageMagick `import -window root`。
 * 窗口信息：xdotool / xprop（X11 标准工具；没有窗口管理器时会退化为“未识别到活动窗口”，
 *       但截图仍会返回，屏幕上下文不再因为标题为空而整块丢弃）。
 * pageText：当前不做可访问性文本提取，保持空字符串，交给截图与模型读图。
 *
 * 坐标：本模块输出的虚拟桌面 / 窗口坐标全部使用 X11 原生物理像素（与 Windows 的物理像素一致）；
 * desktopCapturer 按各显示器 X11 物理矩形拼接，不回缩为 DIP，避免 HiDPI 细节丢失与二次缩放偏移。
 * nativeRectToDip / dipPointToNative 保留给需要 DIP 换算的调用方，基于每屏真实物理原点计算。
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

function runCmd(cmd, args, { timeoutMs = 4000, maxBuffer = 2 * 1024 * 1024, signal = null } = {}) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) {
      resolve({ ok: false, code: 1, stdout: '', stderr: '', error: 'aborted', aborted: true });
      return;
    }
    try {
      const opts = {
        timeout: timeoutMs,
        maxBuffer,
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C' },
      };
      if (signal) opts.signal = signal;
      execFile(cmd, args, opts, (err, stdout, stderr) => {
        if (signal && signal.aborted) {
          resolve({ ok: false, code: 1, stdout: '', stderr: '', error: 'aborted', aborted: true });
          return;
        }
        resolve({
          ok: !err,
          code: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0),
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: err ? (err.code === 'ENOENT' ? 'ENOENT' : String(err.message || err)) : '',
        });
      });
    } catch (err) {
      resolve({ ok: false, code: 1, stdout: '', stderr: '', error: signal && signal.aborted ? 'aborted' : String(err && err.message ? err.message : err), aborted: Boolean(signal && signal.aborted) });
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

function parseXrandrMonitors(stdout) {
  const out = [];
  for (const raw of String(stdout || '').split(/\r?\n/)) {
    // 例： 0: +*eDP-1 2560/344x1440/194+0+0  eDP-1
    const m = /^\s*\d+:\s+\S+\s+(\d+)\/\d+x(\d+)\/\d+\+(-?\d+)\+(-?\d+)/.exec(raw);
    if (!m) continue;
    const width = Number(m[1]);
    const height = Number(m[2]);
    const x = Number(m[3]);
    const y = Number(m[4]);
    if ([width, height, x, y].every(Number.isFinite) && width > 0 && height > 0) {
      out.push({ width, height, x, y });
    }
  }
  return out;
}

function validNativeBounds(b) {
  return b && [b.x, b.y, b.width, b.height].every(Number.isFinite) && b.width > 0 && b.height > 0;
}

// 无 xrandr 信息时的纯计算回退：按 DIP 排列关系推算各屏原生物理原点。
function computeNativeLayout(displays) {
  const list = Array.isArray(displays) ? displays.filter((d) => d && d.bounds && d.bounds.width > 0 && d.bounds.height > 0) : [];
  if (list.length && list.every((d) => validNativeBounds(d.nativeBounds))) {
    return list.map((d) => ({ ...d, nativeBounds: { ...d.nativeBounds } }));
  }
  return list.map((d) => {
    const sf = Number(d.scaleFactor) || 1;
    const width = Math.max(1, Math.round(d.bounds.width * sf));
    const height = Math.max(1, Math.round(d.bounds.height * sf));
    let nx = 0;
    let ny = 0;
    for (const o of list) {
      if (o === d) continue;
      const osf = Number(o.scaleFactor) || 1;
      const ow = Math.max(1, Math.round(o.bounds.width * osf));
      const oh = Math.max(1, Math.round(o.bounds.height * osf));
      const overlapsY = o.bounds.y < d.bounds.y + d.bounds.height && o.bounds.y + o.bounds.height > d.bounds.y;
      const overlapsX = o.bounds.x < d.bounds.x + d.bounds.width && o.bounds.x + o.bounds.width > d.bounds.x;
      if (o.bounds.x < d.bounds.x && overlapsY) nx += ow;
      if (o.bounds.y < d.bounds.y && overlapsX) ny += oh;
    }
    return { ...d, nativeBounds: { x: nx, y: ny, width, height } };
  });
}

async function resolveNativeLayout(displays) {
  const base = Array.isArray(displays) ? displays : [];
  if (!base.length) return [];
  if (base.every((d) => validNativeBounds(d.nativeBounds))) {
    return base.map((d) => ({ ...d, nativeBounds: { ...d.nativeBounds } }));
  }
  try {
    const res = await runCmd('xrandr', ['--listmonitors'], { timeoutMs: 1500 });
    if (res.ok) {
      const monitors = parseXrandrMonitors(res.stdout);
      if (monitors.length) {
        const used = new Set();
        const matched = [];
        let okAll = true;
        for (const d of base) {
          const sf = Number(d.scaleFactor) || 1;
          const ew = Math.max(1, Math.round(d.bounds.width * sf));
          const eh = Math.max(1, Math.round(d.bounds.height * sf));
          let bestIdx = -1;
          let bestScore = Infinity;
          for (let i = 0; i < monitors.length; i += 1) {
            if (used.has(i)) continue;
            const m = monitors[i];
            const score = Math.abs(m.width - ew) + Math.abs(m.height - eh);
            if (score < bestScore) { bestScore = score; bestIdx = i; }
          }
          const tolerance = Math.max(8, Math.round(Math.max(ew, eh) * 0.04));
          if (bestIdx < 0 || bestScore > tolerance) { okAll = false; break; }
          used.add(bestIdx);
          const m = monitors[bestIdx];
          matched.push({ ...d, nativeBounds: { x: m.x, y: m.y, width: m.width, height: m.height } });
        }
        if (okAll && matched.length === base.length) return matched;
      }
    }
  } catch (_) { /* fallback below */ }
  return computeNativeLayout(base);
}

function nativeLayoutDisplays(displays) {
  return computeNativeLayout(displays);
}

// 把 X11 物理像素矩形换算成 Electron 的 DIP 坐标（按矩形中心所在显示器，基于真实物理原点）。
function nativeRectToDip(rect, displays) {
  if (!rect || !Array.isArray(displays) || !displays.length) return rect ? { ...rect } : null;
  const layout = nativeLayoutDisplays(displays);
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  let host = null;
  for (const d of layout) {
    const nb = d.nativeBounds;
    if (cx >= nb.x && cx < nb.x + nb.width && cy >= nb.y && cy < nb.y + nb.height) { host = d; break; }
  }
  if (!host) host = layout[0];
  const sf = Number(host.scaleFactor) || 1;
  const nb = host.nativeBounds;
  return {
    x: Math.round(host.bounds.x + (rect.x - nb.x) / sf),
    y: Math.round(host.bounds.y + (rect.y - nb.y) / sf),
    width: Math.round(rect.width / sf),
    height: Math.round(rect.height / sf),
  };
}

function dipPointToNative(x, y, displays) {
  const px = Number(x);
  const py = Number(y);
  if (!Array.isArray(displays) || !displays.length) return { x: Math.round(px), y: Math.round(py) };
  const layout = nativeLayoutDisplays(displays);
  let host = null;
  for (const d of layout) {
    if (px >= d.bounds.x && px < d.bounds.x + d.bounds.width && py >= d.bounds.y && py < d.bounds.y + d.bounds.height) {
      host = d; break;
    }
  }
  if (!host) host = layout[0];
  const sf = Number(host.scaleFactor) || 1;
  const nb = host.nativeBounds;
  return {
    x: Math.round(nb.x + (px - host.bounds.x) * sf),
    y: Math.round(nb.y + (py - host.bounds.y) * sf),
  };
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
  const layout = await resolveNativeLayout(displays);
  const nvb = virtualBounds(layout.map((d) => ({ bounds: d.nativeBounds })));
  if (nvb.width < 1 || nvb.height < 1) return { ok: false, error: '显示器尺寸无效' };

  const maxNativeW = Math.max(...layout.map((d) => d.nativeBounds.width));
  const maxNativeH = Math.max(...layout.map((d) => d.nativeBounds.height));
  const sources = await withTimeout(
    electron.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: maxNativeW, height: maxNativeH }, fetchWindowIcons: false }),
    Math.max(1500, Math.min(timeoutMs, 6000)),
    null,
  );
  if (!sources || !sources.length) return { ok: false, error: 'desktopCapturer 没有返回屏幕源' };

  const nativeImage = electron.nativeImage;
  // 只有一块源但有多块屏：按整张原生物理虚拟桌面处理。
  if (sources.length === 1 && layout.length > 1) {
    let img = sources[0].thumbnail;
    if (!img || img.isEmpty()) return { ok: false, error: '屏幕缩略图为空' };
    const size = img.getSize();
    if (size.width !== nvb.width || size.height !== nvb.height) {
      img = img.resize({ width: nvb.width, height: nvb.height, quality: 'best' });
    }
    const composed = nativeImage.createFromBitmap(img.toBitmap(), { width: nvb.width, height: nvb.height });
    fs.writeFileSync(outPath, composed.toPNG());
    return { ok: true, path: outPath, width: nvb.width, height: nvb.height, virtualX: nvb.x, virtualY: nvb.y, screenCount: displays.length, method: 'linux-desktop-capturer' };
  }

  const canvas = Buffer.alloc(nvb.width * nvb.height * 4);
  let painted = 0;
  for (let i = 0; i < layout.length; i += 1) {
    const d = layout[i];
    const source = pickSourceForDisplay(sources, d, i);
    if (!source || !source.thumbnail || source.thumbnail.isEmpty()) continue;
    const targetW = Math.max(1, Math.round(d.nativeBounds.width));
    const targetH = Math.max(1, Math.round(d.nativeBounds.height));
    let img = source.thumbnail;
    const size = img.getSize();
    if (size.width !== targetW || size.height !== targetH) {
      img = img.resize({ width: targetW, height: targetH, quality: 'best' });
    }
    const finalSize = img.getSize();
    const bmp = img.toBitmap();
    if (finalSize.width !== targetW || finalSize.height !== targetH) continue;
    const ok = blitBitmap(canvas, nvb.width, nvb.height, bmp, targetW, targetH, Math.round(d.nativeBounds.x - nvb.x), Math.round(d.nativeBounds.y - nvb.y));
    if (ok) painted += 1;
  }
  if (!painted) return { ok: false, error: '未能合成任何屏幕内容' };
  const composed = nativeImage.createFromBitmap(canvas, { width: nvb.width, height: nvb.height });
  fs.writeFileSync(outPath, composed.toPNG());
  return { ok: true, path: outPath, width: nvb.width, height: nvb.height, virtualX: nvb.x, virtualY: nvb.y, screenCount: displays.length, method: 'linux-desktop-capturer' };
}

function parsePngDimensions(buf) {
  try {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
    if (b.length < 24) return null;
    const sig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    for (let i = 0; i < sig.length; i += 1) if (b[i] !== sig[i]) return null;
    const width = b.readUInt32BE(16);
    const height = b.readUInt32BE(20);
    if (!(width > 0 && height > 0)) return null;
    return { width, height };
  } catch (_) { return null; }
}

function makeImportCaptureResult(outPath, pngSize, screenCount = 1) {
  return {
    ok: true,
    path: outPath,
    width: pngSize.width,
    height: pngSize.height,
    virtualX: 0,
    virtualY: 0,
    screenCount: screenCount || 1,
    method: 'linux-import',
  };
}

function computeNativeWindowCrop(cap, targetBounds, imageSize) {
  if (!cap || !targetBounds || !imageSize || !(cap.width > 0) || !(cap.height > 0)) return null;
  const sx = imageSize.width / cap.width;
  const sy = imageSize.height / cap.height;
  const bx = targetBounds.x - cap.virtualX;
  const by = targetBounds.y - cap.virtualY;
  const x0 = Math.max(0, Math.round(bx * sx));
  const y0 = Math.max(0, Math.round(by * sy));
  const x1 = Math.min(imageSize.width, Math.round((bx + targetBounds.width) * sx));
  const y1 = Math.min(imageSize.height, Math.round((by + targetBounds.height) * sy));
  if (x1 - x0 < 4 || y1 - y0 < 4) return null;
  return {
    x0, y0, x1, y1,
    width: x1 - x0,
    height: y1 - y0,
    screenX: cap.virtualX + x0 / sx,
    screenY: cap.virtualY + y0 / sy,
    nativeScaleX: sx > 0 ? 1 / sx : 1,
    nativeScaleY: sy > 0 ? 1 / sy : 1,
    windowX: targetBounds.x,
    windowY: targetBounds.y,
    windowWidth: targetBounds.width,
    windowHeight: targetBounds.height,
    method: cap.method,
  };
}

async function captureWithImport(outPath, timeoutMs, signal = null) {
  const res = await runCmd('import', ['-silent', '-window', 'root', outPath], { timeoutMs: Math.min(timeoutMs, 8000), signal });
  if (!res.ok || !fs.existsSync(outPath) || fs.statSync(outPath).size === 0) return { ok: false, error: res.error || res.stderr || 'import 失败' };
  const displays = getDisplays();
  let width = 0;
  let height = 0;
  try {
    const electron = electronApi();
    if (electron && electron.nativeImage) {
      const size = electron.nativeImage.createFromPath(outPath).getSize();
      if (size.width > 0 && size.height > 0) { width = size.width; height = size.height; }
    }
  } catch (_) { /* ignore */ }
  if (!width || !height) {
    try {
      const png = parsePngDimensions(fs.readFileSync(outPath));
      if (png) { width = png.width; height = png.height; }
    } catch (_) { /* ignore */ }
  }
  if (!width || !height) return { ok: false, error: '无法读取 import 截图尺寸' };
  // import -window root 覆盖整个 X11 根窗口，坐标原点就是原生根坐标 (0,0)，与物理像素一一对应。
  return makeImportCaptureResult(outPath, { width, height }, displays.length || 1);
}

async function captureDesktopToFile(outPath, { timeoutMs = 8000, signal = null } = {}) {
  if (signal && signal.aborted) return { ok: false, error: 'aborted', aborted: true };
  try { fs.mkdirSync(path.dirname(outPath), { recursive: true }); } catch (_) { /* ignore */ }
  let lastError = '';
  try {
    const primary = await captureWithDesktopCapturer(outPath, timeoutMs);
    if (primary.ok) return primary;
    lastError = primary.error || '';
  } catch (err) {
    lastError = String(err && err.message ? err.message : err);
  }
  if (signal && signal.aborted) return { ok: false, error: 'aborted', aborted: true };
  try {
    const fb = await captureWithImport(outPath, timeoutMs, signal);
    if (fb.ok) return fb;
    lastError = lastError ? `${lastError}; ${fb.error}` : (fb.error || '');
    if (fb.aborted) return { ok: false, error: 'aborted', aborted: true };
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

function isOwnWindow(d) {
  if (!d) return false;
  // NAVI_LINUX_SMOKE=1 时烟测窗口本身运行在 Electron 主进程内，需要允许列出作为测试目标。
  if (process.env.NAVI_LINUX_SMOKE === '1') return false;
  const pid = Number(d.pid) || 0;
  if (pid > 0 && pid === process.pid) return true;
  const names = [d.processName, d.className].map((x) => String(x || '').trim().toLowerCase()).filter(Boolean);
  if (names.includes('navi')) return true;
  const proc = String(d.processName || '').trim().toLowerCase();
  if (proc === 'navi-bin' || proc === 'navi-launcher') return true;
  return false;
}

async function getWindowDetails(id, options = {}) {
  const signal = options && options.signal ? options.signal : null;
  const winId = String(id);
  const [geoRes, nameRes, pidRes, propRes] = await Promise.all([
    runCmd('xdotool', ['getwindowgeometry', '--shell', winId], { timeoutMs: 2500, signal }),
    runCmd('xdotool', ['getwindowname', winId], { timeoutMs: 2500, signal }),
    runCmd('xdotool', ['getwindowpid', winId], { timeoutMs: 2500, signal }),
    runCmd('xprop', ['-id', winId, 'WM_CLASS', '_NET_WM_WINDOW_TYPE', '_NET_WM_STATE'], { timeoutMs: 2000, signal }),
  ]);
  if (signal && signal.aborted) return null;
  if (!geoRes.ok) return null;
  const geo = parseShellAssignments(geoRes.stdout);
  const x = Number(geo.X);
  const y = Number(geo.Y);
  const width = Number(geo.WIDTH);
  const height = Number(geo.HEIGHT);
  if (![x, y, width, height].every(Number.isFinite)) return null;
  const pid = pidRes.ok ? Number(String(pidRes.stdout).trim()) : 0;
  let title = nameRes.ok ? String(nameRes.stdout).replace(/\r?\n$/, '') : '';
  const propOut = propRes.ok ? propRes.stdout : '';
  const className = propRes.ok ? parseWmClass(propOut) : '';
  if (!title.trim() && propRes.ok) title = className;
  return {
    id: Number(winId),
    title: title.trim(),
    pid: Number.isFinite(pid) ? pid : 0,
    processName: readProcName(pid),
    className,
    nativeRect: { x, y, width, height },
    isDialog: /(^|\n)_NET_WM_WINDOW_TYPE\([^)]*\)\s*=\s*[^\n]*_NET_WM_WINDOW_TYPE_DIALOG/.test(propOut),
    minimized: /(^|\n)_NET_WM_STATE\([^)]*\)\s*=\s*[^\n]*_NET_WM_STATE_HIDDEN/.test(propOut),
  };
}

async function getActiveWindowId(signal = null) {
  const res = await runCmd('xdotool', ['getactivewindow'], { timeoutMs: 2000, signal });
  if (!res.ok) return 0;
  const id = Number(String(res.stdout).trim());
  return Number.isFinite(id) && id > 0 ? id : 0;
}

async function getFocusedWindowId(signal = null) {
  const res = await runCmd('xdotool', ['getwindowfocus'], { timeoutMs: 2000, signal });
  if (!res.ok) return 0;
  const id = Number(String(res.stdout).trim());
  return Number.isFinite(id) && id > 0 ? id : 0;
}

function parseWindowIdsFromProp(stdout) {
  const ids = [];
  const m = /#\s*(.+)$/m.exec(String(stdout || ''));
  if (!m) return ids;
  for (const tok of m[1].split(',').map((s) => s.trim())) {
    if (/^\d+$/.test(tok)) ids.push(Number(tok));
  }
  return ids;
}

async function getClientWindowIds(options = {}) {
  const signal = options && options.signal ? options.signal : null;
  const [stackRes, rootRes] = await Promise.all([
    runCmd('xprop', ['-root', '_NET_CLIENT_LIST_STACKING'], { timeoutMs: 2000, signal }),
    runCmd('xprop', ['-root', '_NET_CLIENT_LIST'], { timeoutMs: 2000, signal }),
  ]);
  if (signal && signal.aborted) return [];
  const ids = [];
  const seen = new Set();
  const add = (list) => {
    for (const id of list) {
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  };
  if (stackRes.ok) add(parseWindowIdsFromProp(stackRes.stdout));
  if (rootRes.ok) add(parseWindowIdsFromProp(rootRes.stdout));
  if (!ids.length) {
    const sRes = await runCmd('xdotool', ['search', '--onlyvisible', '--name', '.*'], { timeoutMs: 2500, signal });
    if (sRes.ok) add(parseWindowListFromSearch(sRes.stdout));
  }
  return ids;
}

async function listVisibleWindowIds(options = {}) {
  return getClientWindowIds(options);
}

async function listX11Windows(options = {}) {
  const signal = options && options.signal ? options.signal : null;
  const activeId = await getActiveWindowId(signal);
  const ids = await listVisibleWindowIds({ signal });
  if (signal && signal.aborted) return [];
  const candidates = ids.slice(0, 80);
  const results = new Array(candidates.length);
  let cursor = 0;
  const workerCount = Math.min(8, candidates.length);
  const worker = async () => {
    while (true) {
      if (signal && signal.aborted) return;
      const idx = cursor;
      cursor += 1;
      if (idx >= candidates.length) return;
      const d = await getWindowDetails(candidates[idx], { signal });
      if (d) results[idx] = d;
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (signal && signal.aborted) return [];
  const windows = [];
  for (let i = 0; i < results.length; i += 1) {
    const d = results[i];
    if (!d) continue;
    if (isOwnWindow(d)) continue;
    if (d.nativeRect.width < 40 || d.nativeRect.height < 40) continue;
    if (d.minimized) continue;
    windows.push({
      id: d.id,
      title: d.title || d.processName || '未命名窗口',
      process: d.processName || d.className || '',
      pid: d.pid,
      className: d.className,
      isDialog: d.isDialog,
      bounds: { ...d.nativeRect },
      minimized: false,
      foreground: d.id === activeId,
      ownerTitle: '',
      _stack: i,
    });
  }
  windows.sort((a, b) => {
    const fgDiff = Number(b.foreground) - Number(a.foreground);
    if (fgDiff !== 0) return fgDiff;
    return b._stack - a._stack;
  });
  for (const w of windows) delete w._stack;
  return windows.slice(0, 60);
}

async function getActiveWindowInfo(options = {}) {
  const signal = options && options.signal ? options.signal : null;
  const id = await getActiveWindowId(signal);
  if (id) {
    const d = await getWindowDetails(id, { signal });
    if (d && !isOwnWindow(d)) return d;
  }
  if (signal && signal.aborted) return null;
  // 当前前台是 Navi 自身或拿不到活动窗口：退回最上层的非 Navi 可见窗口。
  const ids = await listVisibleWindowIds({ signal });
  for (let i = ids.length - 1; i >= 0; i -= 1) {
    const d = await getWindowDetails(ids[i], { signal });
    if (!d || isOwnWindow(d)) continue;
    if (d.minimized) continue;
    if (d.nativeRect.width < 40 || d.nativeRect.height < 40) continue;
    return d;
  }
  return null;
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

  let win = null;
  try { win = await getActiveWindowInfo(); } catch (_) { win = null; }
  let windowX = 0;
  let windowY = 0;
  let windowWidth = 0;
  let windowHeight = 0;
  if (win && win.nativeRect) {
    windowX = win.nativeRect.x;
    windowY = win.nativeRect.y;
    windowWidth = win.nativeRect.width;
    windowHeight = win.nativeRect.height;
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
  parseXrandrMonitors,
  computeNativeLayout,
  resolveNativeLayout,
  parsePngDimensions,
  makeImportCaptureResult,
  computeNativeWindowCrop,
  nativeRectToDip,
  dipPointToNative,
  getDisplays,
  getActiveWindowId,
  getFocusedWindowId,
  getClientWindowIds,
  getWindowDetails,
  pickSourceForDisplay,
  blitBitmap,
  captureDesktopToFile,
  getActiveWindowInfo,
  listX11Windows,
  isOwnWindow,
  captureScreenContextLinux,
  readProcName,
};