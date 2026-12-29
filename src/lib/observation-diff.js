'use strict';

/**
 * 本地结果核验：比较动作前后的窗口状态、控件状态与截图局部画面变化。
 * 这里的结论只作为给模型的观察线索，不替代当前截图，也不判断动作是否成功。
 */

const crypto = require('crypto');

// 采样图最长边上限：尽量保留原始分辨率，避免小复选框/小图标在缩略图里消失。
const MAX_SAMPLE_EDGE = 1280;
// 局部块差分：16×16 块内统计明显变化像素数与最大/平均差异。
const BLOCK_SIZE = 16;
const PIXEL_CHANGE_THRESHOLD = 16;
const LOCAL_BLOCK_MIN_DIFF = 24;
const LOCAL_MIN_CHANGED_PIXELS = 4;

function sampleLumaFromBitmap(bitmap, width, height) {
  const w = Math.round(Number(width));
  const h = Math.round(Number(height));
  if (!bitmap || !(w > 0) || !(h > 0) || bitmap.length !== w * h * 4) return null;
  const out = Buffer.alloc(w * h);
  for (let p = 0, i = 0; p < out.length; p += 1, i += 4) {
    // Electron toBitmap 为 BGRA；按亮度加权后比较，避免单个色道抖动造成误报。
    out[p] = Math.round(bitmap[i] * 0.114 + bitmap[i + 1] * 0.587 + bitmap[i + 2] * 0.299);
  }
  return out;
}

function normalizeBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return null;
  const x = Number(bounds.x);
  const y = Number(bounds.y);
  const width = Number(bounds.width);
  const height = Number(bounds.height);
  if (![x, y, width, height].every(Number.isFinite)) return null;
  return [Math.round(x), Math.round(y), Math.round(width), Math.round(height)];
}

function normalizeElement(el, seen) {
  if (!el || typeof el !== 'object') return null;
  const type = String(el.type || '控件').trim();
  const name = String(el.name || '').trim();
  const automationId = String(el.automationId || '').trim();
  const baseKey = [type, name, automationId].join('\u001f');
  const occurrence = (seen.get(baseKey) || 0) + 1;
  seen.set(baseKey, occurrence);
  return {
    key: `${baseKey}\u001f${occurrence}`,
    type,
    name,
    automationId,
    value: String(el.value == null ? '' : el.value),
    enabled: el.enabled !== false,
    focused: Boolean(el.focused),
    bounds: normalizeBounds(el.bounds),
  };
}

function normalizeSize(size) {
  if (!size || typeof size !== 'object') return null;
  const width = Math.round(Number(size.width));
  const height = Math.round(Number(size.height));
  if (!(width > 0) || !(height > 0)) return null;
  return { width, height };
}

function buildObservationState(input = {}) {
  const scope = input.scope === 'full' ? 'full' : 'window';
  const rawWindow = input.window && typeof input.window === 'object' ? input.window : {};
  const rawFg = input.foreground && typeof input.foreground === 'object' ? input.foreground : {};
  const windowState = {
    id: Number.isFinite(Number(rawWindow.id)) ? Number(rawWindow.id) : 0,
    title: String(rawWindow.title || '').trim(),
    isDialog: Boolean(rawWindow.isDialog),
    process: String(rawWindow.process || '').trim(),
  };
  const foreground = scope === 'full'
    ? {
      title: String(rawFg.title || '').trim(),
      process: String(rawFg.process || rawFg.processName || '').trim(),
    }
    : { title: '', process: '' };
  const seen = new Map();
  const elements = (Array.isArray(input.elements) ? input.elements : [])
    .slice(0, 120)
    .map((el) => normalizeElement(el, seen))
    .filter(Boolean);
  const imageSize = normalizeSize(input.imageSize);
  const rawSample = Buffer.isBuffer(input.imageSample) ? input.imageSample : null;
  let sampleSize = normalizeSize(input.sampleSize || input.imageSampleSize);
  if (!sampleSize && imageSize && rawSample && rawSample.length === imageSize.width * imageSize.height) {
    sampleSize = imageSize;
  }
  const imageSample = rawSample && sampleSize && rawSample.length === sampleSize.width * sampleSize.height
    ? rawSample
    : null;
  const signaturePayload = {
    scope,
    window: {
      id: windowState.id,
      title: windowState.title,
      isDialog: windowState.isDialog,
    },
    foreground: scope === 'full' ? foreground : null,
    imageSize: imageSize ? [imageSize.width, imageSize.height] : null,
    sampleSize: sampleSize ? [sampleSize.width, sampleSize.height] : null,
    elements: elements.map((e) => [e.type, e.name, e.automationId, e.value, e.enabled, e.focused, e.bounds]),
    image: imageSample ? crypto.createHash('sha1').update(imageSample).digest('hex') : '',
  };
  const signature = crypto.createHash('sha1').update(JSON.stringify(signaturePayload)).digest('hex');
  return {
    scope,
    window: windowState,
    foreground,
    elements,
    imageSize,
    sampleSize,
    imageSample,
    signature,
  };
}

function compareImages(prev, next) {
  const prevSize = prev.imageSize || null;
  const nextSize = next.imageSize || null;
  const dimensionChanged = Boolean(prevSize && nextSize
    && (prevSize.width !== nextSize.width || prevSize.height !== nextSize.height));
  const base = {
    available: false,
    changed: false,
    dimensionChanged,
    changedRatio: 0,
    changedPixelCount: 0,
    changedBlocks: 0,
    totalBlocks: 0,
    changedBlockRatio: 0,
    changedBBox: null,
    changedArea: 0,
    maxLocalDiff: 0,
    maxBlockMeanDiff: 0,
    meanAbsDiff: 0,
    sampleCount: 0,
    blockSize: BLOCK_SIZE,
    previousSize: prevSize,
    nextSize,
    previousSampleSize: prev.sampleSize || null,
    nextSampleSize: next.sampleSize || null,
  };
  const prevSample = prev.imageSample;
  const nextSample = next.imageSample;
  const pSize = prev.sampleSize || null;
  const nSize = next.sampleSize || null;
  if (!prevSample || !nextSample || !pSize || !nSize) return base;
  if (pSize.width !== nSize.width || pSize.height !== nSize.height) {
    return { ...base, dimensionChanged: true };
  }
  const w = pSize.width;
  const h = pSize.height;
  const total = w * h;
  if (prevSample.length !== total || nextSample.length !== total) return base;

  const bw = Math.ceil(w / BLOCK_SIZE);
  const bh = Math.ceil(h / BLOCK_SIZE);
  const totalBlocks = bw * bh;
  const blockChangedPixels = new Uint16Array(totalBlocks);
  const blockMax = new Uint16Array(totalBlocks);
  const blockSum = new Uint32Array(totalBlocks);
  const pixelBlock = new Uint16Array(totalBlocks);
  for (let by = 0; by < bh; by += 1) {
    const y0 = by * BLOCK_SIZE;
    const y1 = Math.min(h, y0 + BLOCK_SIZE);
    for (let bx = 0; bx < bw; bx += 1) {
      const x0 = bx * BLOCK_SIZE;
      const x1 = Math.min(w, x0 + BLOCK_SIZE);
      pixelBlock[by * bw + bx] = (x1 - x0) * (y1 - y0);
    }
  }

  let diffSum = 0;
  let changedPixelCount = 0;
  let maxLocalDiff = 0;
  for (let y = 0; y < h; y += 1) {
    const by = Math.floor(y / BLOCK_SIZE);
    const row = y * w;
    for (let x = 0; x < w; x += 1) {
      const i = row + x;
      let diff = prevSample[i] - nextSample[i];
      if (diff < 0) diff = -diff;
      diffSum += diff;
      if (diff <= PIXEL_CHANGE_THRESHOLD) continue;
      changedPixelCount += 1;
      const b = by * bw + Math.floor(x / BLOCK_SIZE);
      blockChangedPixels[b] += 1;
      blockSum[b] += diff;
      if (diff > blockMax[b]) blockMax[b] = diff;
      if (diff > maxLocalDiff) maxLocalDiff = diff;
    }
  }

  let changedBlocks = 0;
  let maxBlockMeanDiff = 0;
  let minBx = bw;
  let minBy = bh;
  let maxBx = -1;
  let maxBy = -1;
  for (let by = 0; by < bh; by += 1) {
    for (let bx = 0; bx < bw; bx += 1) {
      const b = by * bw + bx;
      const count = pixelBlock[b] || 1;
      const mean = blockSum[b] / count;
      if (mean > maxBlockMeanDiff) maxBlockMeanDiff = mean;
      const flagged = blockChangedPixels[b] >= 2 && blockMax[b] >= LOCAL_BLOCK_MIN_DIFF;
      if (!flagged) continue;
      changedBlocks += 1;
      if (bx < minBx) minBx = bx;
      if (bx > maxBx) maxBx = bx;
      if (by < minBy) minBy = by;
      if (by > maxBy) maxBy = by;
    }
  }

  let changedBBox = null;
  let changedArea = 0;
  if (changedBlocks > 0) {
    const x0 = minBx * BLOCK_SIZE;
    const y0 = minBy * BLOCK_SIZE;
    const x1 = Math.min(w, (maxBx + 1) * BLOCK_SIZE);
    const y1 = Math.min(h, (maxBy + 1) * BLOCK_SIZE);
    changedBBox = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    changedArea = changedBBox.width * changedBBox.height;
  }
  const changed = changedBlocks > 0
    && changedPixelCount >= LOCAL_MIN_CHANGED_PIXELS
    && maxLocalDiff >= LOCAL_BLOCK_MIN_DIFF;
  return {
    ...base,
    available: true,
    changed,
    changedRatio: changedPixelCount / total,
    changedPixelCount,
    changedBlocks: changed ? changedBlocks : 0,
    totalBlocks,
    changedBlockRatio: changed ? changedBlocks / totalBlocks : 0,
    changedBBox: changed ? changedBBox : null,
    changedArea: changed ? changedArea : 0,
    maxLocalDiff: changed ? maxLocalDiff : 0,
    maxBlockMeanDiff: changed ? maxBlockMeanDiff : 0,
    meanAbsDiff: diffSum / total,
    sampleCount: total,
  };
}

function sizeLabel(size) {
  return size ? `${size.width}×${size.height}` : '未知尺寸';
}

function windowLabel(win) {
  const title = win && win.title ? win.title : '（无标题）';
  return title;
}

function foregroundLabel(fg) {
  const title = fg && fg.title ? fg.title : '（未识别标题）';
  return fg && fg.process ? `${title}（${fg.process}）` : title;
}

function diffObservationStates(prev, next) {
  const emptyElements = { added: 0, removed: 0, changed: 0, details: [] };
  if (!prev || !next) {
    return {
      compared: false,
      changed: false,
      inconclusive: true,
      scopeChanged: false,
      signals: [],
      image: compareImages(prev || {}, next || {}),
      elementChanges: emptyElements,
    };
  }
  const scopeChanged = prev.scope !== next.scope;
  const image = compareImages(prev, next);
  if (scopeChanged) {
    return {
      compared: false,
      changed: false,
      inconclusive: true,
      scopeChanged: true,
      signals: [],
      image,
      elementChanges: emptyElements,
    };
  }

  const signals = [];
  if (prev.window.id && next.window.id && prev.window.id !== next.window.id) {
    signals.push(`目标窗口已切换（${windowLabel(prev.window)} → ${windowLabel(next.window)}）`);
  } else {
    if (prev.window.title !== next.window.title) {
      signals.push(`窗口标题已变化（${windowLabel(prev.window)} → ${windowLabel(next.window)}）`);
    }
    if (prev.window.isDialog !== next.window.isDialog) {
      signals.push(next.window.isDialog ? '当前窗口已变为对话框' : '对话框已关闭或切回普通窗口');
    }
  }
  if (next.scope === 'full' && (prev.foreground.title !== next.foreground.title
    || prev.foreground.process !== next.foreground.process)) {
    signals.push(`前台窗口已变化（${foregroundLabel(prev.foreground)} → ${foregroundLabel(next.foreground)}）`);
  }

  const prevMap = new Map(prev.elements.map((e) => [e.key, e]));
  const nextMap = new Map(next.elements.map((e) => [e.key, e]));
  let added = 0;
  let removed = 0;
  let changed = 0;
  const details = [];
  for (const [key, nextEl] of nextMap) {
    const prevEl = prevMap.get(key);
    if (!prevEl) {
      added += 1;
      continue;
    }
    const valueChanged = prevEl.value !== nextEl.value;
    const enabledChanged = prevEl.enabled !== nextEl.enabled;
    const focusedChanged = prevEl.focused !== nextEl.focused;
    const boundsChanged = JSON.stringify(prevEl.bounds) !== JSON.stringify(nextEl.bounds);
    if (!valueChanged && !enabledChanged && !focusedChanged && !boundsChanged) continue;
    changed += 1;
    const name = nextEl.name || nextEl.type;
    if (valueChanged) details.push(`控件“${name}”的值已变化`);
    if (focusedChanged) details.push(nextEl.focused ? `焦点移到“${name}”` : `“${name}”失去焦点`);
    if (enabledChanged) details.push(`控件“${name}”${nextEl.enabled ? '恢复可用' : '变为不可用'}`);
  }
  for (const key of prevMap.keys()) {
    if (!nextMap.has(key)) removed += 1;
  }
  const elementChanges = { added, removed, changed, details };
  if (added || removed || changed) {
    const parts = [];
    if (added) parts.push(`新增 ${added} 个`);
    if (removed) parts.push(`消失 ${removed} 个`);
    if (changed) parts.push(`状态变化 ${changed} 个`);
    let signal = `控件状态变化（${parts.join('、')}）`;
    if (details.length) signal += `，${details.slice(0, 2).join('；')}`;
    signals.push(signal);
  }

  if (image.dimensionChanged) {
    signals.push(`目标画面尺寸变化（${sizeLabel(image.previousSize)} → ${sizeLabel(image.nextSize)}）`);
  }
  if (image.available && image.changed) {
    const box = image.changedBBox || { width: 0, height: 0 };
    const areaRatio = image.sampleCount > 0 ? (image.changedArea / image.sampleCount) : 0;
    signals.push(`截图画面发生变化（局部最大差异 ${image.maxLocalDiff}，变化区域约 ${box.width}×${box.height} 像素，占画面约 ${(areaRatio * 100).toFixed(1)}%）`);
  }

  return {
    compared: true,
    changed: signals.length > 0,
    inconclusive: !image.available,
    scopeChanged: false,
    signals,
    image,
    elementChanges,
  };
}

function buildLocalResultHint(diff, options = {}) {
  if (!options.hasMutation) return '';
  if (!diff || !diff.compared) {
    if (diff && diff.scopeChanged) {
      return '\n[本地变化核验：观察范围在窗口与全屏之间切换，本次无法直接比较动作前后的画面；请以当前截图和窗口状态为准。]';
    }
    return '\n[本地变化核验：缺少上一帧观察，无法比较本次动作前后的变化；请直接以当前截图判断。]';
  }
  if (diff.changed) {
    const parts = diff.signals.slice(0, 4);
    const extra = diff.inconclusive ? '（截图像素核验不可用，仅有上述状态变化）' : '';
    return `\n[本地变化核验：检测到${parts.join('；')}${extra}。这只说明界面出现了变化，不能证明目标操作已经成功；请结合当前截图判断下一步。]`;
  }
  if (diff.inconclusive) {
    return '\n[本地变化核验：本次本地核验不完整（截图像素核验不可用），无法确认画面是否变化；请直接根据当前截图判断。]';
  }
  return '\n[本地变化核验：本次本地粗粒度对比未发现明显画面或窗口状态变化。这只说明本地比较没有捕捉到差异，不代表操作一定失败；请直接根据当前截图判断界面是否已按预期变化，再决定下一步。]';
}

module.exports = {
  MAX_SAMPLE_EDGE,
  BLOCK_SIZE,
  PIXEL_CHANGE_THRESHOLD,
  LOCAL_BLOCK_MIN_DIFF,
  LOCAL_MIN_CHANGED_PIXELS,
  sampleLumaFromBitmap,
  buildObservationState,
  diffObservationStates,
  buildLocalResultHint,
};