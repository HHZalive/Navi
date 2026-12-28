'use strict';

/**
 * 本地结果核验：比较动作前后的窗口状态、控件状态与截图画面采样。
 * 这里的结论只作为给模型的观察提示，不替代截图，也不判断任务是否成功。
 */

const crypto = require('crypto');

const SAMPLE_WIDTH = 64;
const SAMPLE_HEIGHT = 36;
const PIXEL_CHANGE_THRESHOLD = 12;
const IMAGE_CHANGE_RATIO = 0.002;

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

function normalizeElement(el, index, seen) {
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
    .map((el) => normalizeElement(el, 0, seen))
    .filter(Boolean);
  const imageSize = normalizeSize(input.imageSize);
  const imageSample = Buffer.isBuffer(input.imageSample) ? input.imageSample : null;
  const signaturePayload = {
    scope,
    window: {
      id: windowState.id,
      title: windowState.title,
      isDialog: windowState.isDialog,
    },
    foreground: scope === 'full' ? foreground : null,
    imageSize: imageSize ? [imageSize.width, imageSize.height] : null,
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
    meanAbsDiff: 0,
    sampleCount: 0,
    previousSize: prevSize,
    nextSize,
  };
  if (!prev.imageSample || !next.imageSample || prev.imageSample.length !== next.imageSample.length) {
    return base;
  }
  const total = prev.imageSample.length;
  if (!total) return base;
  let changedCount = 0;
  let diffSum = 0;
  for (let i = 0; i < total; i += 1) {
    const diff = Math.abs(prev.imageSample[i] - next.imageSample[i]);
    diffSum += diff;
    if (diff > PIXEL_CHANGE_THRESHOLD) changedCount += 1;
  }
  const ratio = changedCount / total;
  return {
    ...base,
    available: true,
    changed: ratio >= IMAGE_CHANGE_RATIO,
    changedRatio: ratio,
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
    signals.push(`截图画面发生变化（约 ${(image.changedRatio * 100).toFixed(1)}% 采样像素）`);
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
      return '\n[本地变化核验：观察范围在窗口与全屏之间切换，无法直接比较动作前后的画面；请以当前截图和控件状态为准。]';
    }
    return '\n[本地变化核验：缺少上一帧观察，无法比较本次动作前后的变化；请直接以当前截图和控件状态为准。]';
  }
  if (diff.changed) {
    const parts = diff.signals.slice(0, 4);
    const extra = diff.inconclusive ? '（截图像素核验不可用，仅有上述状态变化）' : '';
    return `\n[本地变化核验：检测到${parts.join('；')}${extra}。这只能说明界面发生了变化，不能证明目标操作已经成功；请结合当前截图和控件状态核对。若确认符合预期，直接继续下一步或汇报，不要仅为复查重复调用 desktop_observe；若不符合预期，按新画面调整策略。]`;
  }
  if (diff.inconclusive) {
    return '\n[本地变化核验：未检测到窗口标题/焦点或控件状态变化，但截图像素核验不可用，无法确认画面是否变化；请直接以当前截图和控件状态核对，不要重复盲点同一动作。]';
  }
  return '\n[本地变化核验：与上一次观察相比，未检测到窗口标题/焦点、控件状态或截图画面变化。刚执行的动作可能未生效、点偏、被遮挡，或界面尚未完成刷新/结果本来没有可见变化；不要立刻重复同一动作，请先核对当前截图，必要时重新 desktop_observe 后再换策略（换目标/控件/快捷键/坐标）。]';
}

module.exports = {
  SAMPLE_WIDTH,
  SAMPLE_HEIGHT,
  PIXEL_CHANGE_THRESHOLD,
  IMAGE_CHANGE_RATIO,
  sampleLumaFromBitmap,
  buildObservationState,
  diffObservationStates,
  buildLocalResultHint,
};