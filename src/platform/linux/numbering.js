'use strict';

/**
 * Linux 窗口截图本地编号（1–48）。
 *
 * 思路参考 Open Skydive 的本地小目标标注（desktop/landmarks.mjs）：
 * 只依据截图对比度边缘分组候选点击区域，不做 OCR、不认语义；
 * 在候选区域上方绘制粉色编号，并把编号映射回原图像素坐标。
 * 编号由调用方附加观察代次后生成 element_id，每次 observe 代次都会变化，
 * 旧观察的编号立即失效。
 */

const MAX_TARGETS = 48;
const BASE_LABEL_HEIGHT = 18;

// 5x7 点阵数字；按 2x2 像素块绘制在 18px 高的粉色标签上。
const DIGITS = [
  [14, 17, 17, 17, 17, 17, 14],
  [4, 12, 4, 4, 4, 4, 14],
  [14, 17, 1, 2, 4, 8, 31],
  [30, 1, 1, 14, 1, 1, 30],
  [2, 6, 10, 18, 31, 2, 2],
  [31, 16, 16, 30, 1, 1, 30],
  [14, 16, 16, 30, 17, 17, 14],
  [31, 1, 2, 4, 8, 8, 8],
  [14, 17, 17, 14, 17, 17, 14],
  [14, 17, 17, 15, 1, 1, 14],
];

function validPixels(pixels, width, height) {
  const w = Math.round(Number(width));
  const h = Math.round(Number(height));
  if (!pixels || !(w > 0) || !(h > 0)) return false;
  return pixels.length === w * h * 4;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

// 逐行找强对比水平边缘段，按纵向重叠把相邻行合并成候选框。
function detectRegions(pixels, width, height) {
  if (!validPixels(pixels, width, height)) return [];
  const rows = [];
  let active = [];
  for (let y = 0; y < height; y += 1) {
    const next = [];
    let start = -1;
    let end = -1;
    let edges = 0;
    const flush = () => {
      if (edges < 2) return;
      const prev = active.find((b) => start <= b.right && end >= b.left && !next.includes(b));
      if (prev) {
        prev.left = Math.min(prev.left, start);
        prev.right = Math.max(prev.right, end);
        prev.bottom = y;
        prev.edges += edges;
        next.push(prev);
      } else {
        const box = { left: start, right: end, top: y, bottom: y, edges };
        rows.push(box);
        next.push(box);
      }
    };
    for (let x = 1, i = (y * width + 1) * 4; x < width; x += 1, i += 4) {
      const gDiff = Math.abs(pixels[i + 1] - pixels[i - 3]);
      const rDiff = Math.abs(pixels[i + 2] - pixels[i - 2]);
      const bDiff = Math.abs(pixels[i] - pixels[i - 4]);
      if (gDiff < 45 && rDiff < 65 && bDiff < 55) continue;
      if (x - end > 10 || start < 0) {
        flush();
        start = x;
        edges = 0;
      }
      edges += 1;
      end = x;
    }
    flush();
    active = next;
    if (rows.length > 4000) return [];
  }
  return rows.filter((b) => {
    const w = b.right - b.left;
    const h = b.bottom - b.top;
    return w >= 14 && w <= 240 && h >= 7 && h <= 36 && w > h * 1.25 && b.edges >= w && b.top >= 20;
  });
}

function setPixel(pixels, width, height, x, y, b, g, r) {
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const i = (y * width + x) * 4;
  pixels[i] = b;
  pixels[i + 1] = g;
  pixels[i + 2] = r;
  pixels[i + 3] = 255;
}

function fillRect(pixels, width, height, left, top, w, h, color) {
  const x0 = Math.max(0, left);
  const y0 = Math.max(0, top);
  const x1 = Math.min(width, left + w);
  const y1 = Math.min(height, top + h);
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      setPixel(pixels, width, height, x, y, color[0], color[1], color[2]);
    }
  }
}

// 粉色标签：BGRA 下为 B=176, G=0, R=110；白字。
const LABEL_BG = [176, 0, 110];
const LABEL_FG = [255, 255, 255];

function drawLabel(pixels, width, height, left, top, text, scale) {
  const baseWidth = 4 + text.length * 10 + Math.max(0, text.length - 1) * 2;
  fillRect(pixels, width, height, left, top, baseWidth * scale, BASE_LABEL_HEIGHT * scale, LABEL_BG);
  for (let baseY = 0; baseY < BASE_LABEL_HEIGHT; baseY += 1) {
    for (let baseX = 0; baseX < baseWidth; baseX += 1) {
      let ink = false;
      const y = baseY - 2;
      const x = baseX - 2;
      if (y >= 0 && y < 14 && x >= 0) {
        const digitIndex = Math.floor(x / 12);
        const within = x % 12;
        if (digitIndex >= 0 && digitIndex < text.length && within < 10) {
          const row = Math.floor(y / 2);
          const col = Math.floor(within / 2);
          const digit = Number(text[digitIndex]);
          if (Number.isFinite(digit) && (DIGITS[digit][row] & (16 >> col))) ink = true;
        }
      }
      const color = ink ? LABEL_FG : LABEL_BG;
      fillRect(pixels, width, height, left + baseX * scale, top + baseY * scale, scale, scale, color);
    }
  }
}

function drawOutline(pixels, width, height, box, scale) {
  const thickness = Math.max(1, Math.round(scale));
  const margin = 2 * scale;
  const left = clamp(box.left - margin, 0, width - 1);
  const right = clamp(box.right + margin, 0, width - 1);
  const top = clamp(box.top - margin, 0, height - 1);
  const bottom = clamp(box.bottom + margin, 0, height - 1);
  for (let t = 0; t < thickness; t += 1) {
    for (let x = left; x <= right; x += 1) {
      setPixel(pixels, width, height, x, clamp(top + t, 0, height - 1), LABEL_BG[0], LABEL_BG[1], LABEL_BG[2]);
      setPixel(pixels, width, height, x, clamp(bottom - t, 0, height - 1), LABEL_BG[0], LABEL_BG[1], LABEL_BG[2]);
    }
    for (let y = top; y <= bottom; y += 1) {
      setPixel(pixels, width, height, clamp(left + t, 0, width - 1), y, LABEL_BG[0], LABEL_BG[1], LABEL_BG[2]);
      setPixel(pixels, width, height, clamp(right - t, 0, width - 1), y, LABEL_BG[0], LABEL_BG[1], LABEL_BG[2]);
    }
  }
}

function intersects(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/**
 * 在 BGRA 位图上检测候选点击区域并绘制 1–48 编号；直接修改 pixels。
 * 返回 [{ label, cx, cy, box: {x,y,width,height}, labelRect }]，坐标均为原图像素。
 */
function tagTargets(pixels, width, height, options = {}) {
  if (!validPixels(pixels, width, height)) return [];
  const w = Math.round(Number(width));
  const h = Math.round(Number(height));
  const maxTargets = clamp(Math.round(Number(options.maxTargets) || MAX_TARGETS), 1, MAX_TARGETS);
  const scale = clamp(Math.round(Number(options.labelScale) || 1), 1, 3);
  const drawBoxes = options.outline !== false;
  const boxes = detectRegions(pixels, w, h)
    .slice()
    .sort((a, b) => (a.top - b.top) || (a.left - b.left));
  const targets = [];
  for (const box of boxes) {
    if (targets.length >= maxTargets) break;
    const label = targets.length + 1;
    const text = String(label);
    const baseWidth = 4 + text.length * 10 + Math.max(0, text.length - 1) * 2;
    const labelW = baseWidth * scale;
    const labelH = BASE_LABEL_HEIGHT * scale;
    const gap = 2 * scale;
    if (w < labelW || box.top < labelH + gap) continue;
    const cx = Math.floor((box.left + box.right) / 2);
    const cy = Math.floor((box.top + box.bottom) / 2);
    const left = clamp(Math.round(cx - labelW / 2), 0, Math.max(0, w - labelW));
    const top = box.top - labelH - gap;
    const labelRect = { left, top, right: left + labelW, bottom: top + labelH };
    // 标签不能盖住任何其他候选框的原文区域。
    if (boxes.some((p) => p !== box
      && p.bottom >= labelRect.top && p.top < labelRect.bottom
      && p.left < labelRect.right && p.right >= labelRect.left)) continue;
    if (targets.some((t) => intersects(t.labelRect, labelRect))) continue;
    if (drawBoxes) drawOutline(pixels, w, h, box, scale);
    drawLabel(pixels, w, h, left, top, text, scale);
    targets.push({
      label,
      cx,
      cy,
      box: { x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top },
      labelRect,
    });
  }
  return targets;
}

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * 把图上编号转换为自动化执行器的 element_id 与真实根窗口坐标。
 * element_id 带观察代次，确保旧观察的编号在新观察后立即失效。
 */
function buildNumberedElements(targets, options = {}) {
  if (!Array.isArray(targets) || !targets.length) return [];
  const genRaw = String(options.generation == null ? 0 : options.generation).replace(/[^A-Za-z0-9_-]/g, '');
  const gen = genRaw || '0';
  const screenX = Number.isFinite(Number(options.screenX)) ? Number(options.screenX) : 0;
  const screenY = Number.isFinite(Number(options.screenY)) ? Number(options.screenY) : 0;
  const scaleX = positiveNumber(options.scaleX, 1);
  const scaleY = positiveNumber(options.scaleY, 1);
  const elements = [];
  for (const target of targets) {
    const label = Math.round(Number(target && target.label));
    if (!Number.isFinite(label) || label < 1 || label > MAX_TARGETS) continue;
    const box = target.box || {};
    const bx = Math.round(Number(box.x));
    const by = Math.round(Number(box.y));
    const bw = Math.round(Number(box.width));
    const bh = Math.round(Number(box.height));
    const cx = Number(target.cx);
    const cy = Number(target.cy);
    if (![bx, by, bw, bh, cx, cy].every(Number.isFinite)) continue;
    const pointX = Math.round(screenX + cx * scaleX);
    const pointY = Math.round(screenY + cy * scaleY);
    elements.push({
      id: `n${gen}-${label}`,
      type: 'NumberedTarget',
      name: `截图编号 ${label}`,
      numberedLabel: label,
      value: '',
      actions: ['click'],
      source: 'linux-numbering',
      bounds: {
        x: Math.round(screenX + bx * scaleX),
        y: Math.round(screenY + by * scaleY),
        width: Math.max(1, Math.round(bw * scaleX)),
        height: Math.max(1, Math.round(bh * scaleY)),
      },
      clickPoint: { x: pointX, y: pointY },
      enabled: true,
      focused: false,
    });
  }
  return elements;
}

module.exports = {
  MAX_TARGETS,
  BASE_LABEL_HEIGHT,
  detectRegions,
  tagTargets,
  buildNumberedElements,
};