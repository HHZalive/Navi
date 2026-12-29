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

// 连通域边缘 -> 封闭矩形候选：从颜色边界连通域的外接框识别实心按钮、图标按钮、带边框/阴影按钮、输入框等。
function edgePixel(pixels, width, height, x, y) {
  // 已废弃占位，保留函数名避免外部误用；实际边缘图在 detectRegions 内联构建。
  return false;
}

function detectRegions(pixels, width, height, options = {}) {
  if (!validPixels(pixels, width, height)) return [];
  const w = Math.round(Number(width));
  const h = Math.round(Number(height));
  const scale = clamp(Number(options.scaleFactor) || 1, 0.5, 4);
  const total = w * h;
  // 相邻像素颜色差超过阈值即标记为边缘。阈值兼顾浅色实心按钮/细阴影与纯色背景噪声。
  const edge = new Uint8Array(total);
  const isDiff = (i, j) => {
    const db = Math.abs(pixels[i] - pixels[j]);
    const dg = Math.abs(pixels[i + 1] - pixels[j + 1]);
    const dr = Math.abs(pixels[i + 2] - pixels[j + 2]);
    return Math.max(db, dg, dr) >= 12 || (db + dg + dr) >= 30;
  };
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    for (let x = 0; x < w; x += 1) {
      const p = row + x;
      const i = p * 4;
      if (x > 0 && isDiff(i, i - 4)) {
        edge[p] = 1;
        edge[p - 1] = 1;
      }
      if (y > 0 && isDiff(i, i - w * 4)) {
        edge[p] = 1;
        edge[p - w] = 1;
      }
    }
  }

  // 8 连通域统计外接框（边缘是 2px 轮廓，8 连通可跨过圆角斜向连接）。
  const visited = new Uint8Array(total);
  const comps = [];
  const stack = [];
  const maxComps = 6000;
  for (let start = 0; start < total; start += 1) {
    if (!edge[start] || visited[start]) continue;
    let minX = w;
    let maxX = -1;
    let minY = h;
    let maxY = -1;
    let count = 0;
    visited[start] = 1;
    stack.length = 0;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop();
      const py = Math.floor(p / w);
      const px = p - py * w;
      count += 1;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      const x0 = px > 0 ? px - 1 : 0;
      const x1 = px < w - 1 ? px + 1 : w - 1;
      const y0 = py > 0 ? py - 1 : 0;
      const y1 = py < h - 1 ? py + 1 : h - 1;
      for (let ny = y0; ny <= y1; ny += 1) {
        const nrow = ny * w;
        for (let nx = x0; nx <= x1; nx += 1) {
          const q = nrow + nx;
          if (!edge[q] || visited[q]) continue;
          visited[q] = 1;
          stack.push(q);
        }
      }
    }
    if (count >= 4 && comps.length < maxComps) {
      comps.push({ minX, maxX, minY, maxY, count });
    }
  }

  const maxW = Math.round(720 * scale);
  const maxH = Math.round(140 * scale);
  const minW = Math.round(14 * scale);
  const minH = Math.round(12 * scale);
  const band = Math.max(2, Math.round(2 * scale));

  // 计算四条边对边缘的覆盖率：真实矩形轮廓四边覆盖高；文字笔画、圆形图标和不规则图形覆盖低。
  const metrics = new Array(comps.length);
  for (let ci = 0; ci < comps.length; ci += 1) {
    const c = comps[ci];
    const bw = c.maxX - c.minX + 1;
    const bh = c.maxY - c.minY + 1;
    if (bw > maxW + 4 || bh > maxH + 4) continue;
    let topHit = 0;
    let bottomHit = 0;
    let leftHit = 0;
    let rightHit = 0;
    const yTopEnd = Math.min(c.maxY, c.minY + band - 1);
    const yBotStart = Math.max(c.minY, c.maxY - band + 1);
    for (let x = c.minX; x <= c.maxX; x += 1) {
      let t = 0;
      let b = 0;
      for (let y = c.minY; y <= yTopEnd; y += 1) {
        if (edge[y * w + x]) { t = 1; break; }
      }
      for (let y = yBotStart; y <= c.maxY; y += 1) {
        if (edge[y * w + x]) { b = 1; break; }
      }
      topHit += t;
      bottomHit += b;
    }
    const xLeftEnd = Math.min(c.maxX, c.minX + band - 1);
    const xRightStart = Math.max(c.minX, c.maxX - band + 1);
    for (let y = c.minY; y <= c.maxY; y += 1) {
      let l = 0;
      let r = 0;
      for (let x = c.minX; x <= xLeftEnd; x += 1) {
        if (edge[y * w + x]) { l = 1; break; }
      }
      for (let x = xRightStart; x <= c.maxX; x += 1) {
        if (edge[y * w + x]) { r = 1; break; }
      }
      leftHit += l;
      rightHit += r;
    }
    const topCov = topHit / bw;
    const bottomCov = bottomHit / bw;
    const leftCov = leftHit / bh;
    const rightCov = rightHit / bh;
    const minCov = Math.min(topCov, bottomCov, leftCov, rightCov);
    const avgCov = (topCov + bottomCov + leftCov + rightCov) / 4;
    metrics[ci] = { bw, bh, minCov, avgCov };
  }

  // 文本行降权：低矩形度、同高且水平相邻的多个小连通域（文字笔画）成簇时剔除，避免占满 48 个名额。
  const glyphIdx = [];
  for (let ci = 0; ci < comps.length; ci += 1) {
    const m = metrics[ci];
    if (!m) continue;
    const c = comps[ci];
    if (m.bw <= Math.round(72 * scale) && m.bh <= Math.round(72 * scale)
      && m.bh >= Math.round(4 * scale) && m.bw >= Math.round(2 * scale)
      && m.minCov < 0.58) {
      glyphIdx.push(ci);
    }
  }
  const isText = new Uint8Array(comps.length);
  const seenGlyph = new Uint8Array(glyphIdx.length);
  for (let gi = 0; gi < glyphIdx.length; gi += 1) {
    if (seenGlyph[gi]) continue;
    const queue = [gi];
    seenGlyph[gi] = 1;
    const members = [];
    while (queue.length) {
      const cur = queue.pop();
      members.push(glyphIdx[cur]);
      const a = comps[glyphIdx[cur]];
      const ah = a.maxY - a.minY + 1;
      for (let gj = 0; gj < glyphIdx.length; gj += 1) {
        if (seenGlyph[gj]) continue;
        const b = comps[glyphIdx[gj]];
        const bh = b.maxY - b.minY + 1;
        const ratio = Math.min(ah, bh) / Math.max(ah, bh);
        if (ratio < 0.5) continue;
        const overlap = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY) + 1;
        if (overlap < Math.min(ah, bh) * 0.45) continue;
        const gap = b.minX > a.maxX ? b.minX - a.maxX : (a.minX > b.maxX ? a.minX - b.maxX : 0);
        if (gap > Math.max(6 * scale, 1.8 * Math.max(ah, bh))) continue;
        seenGlyph[gj] = 1;
        queue.push(gj);
      }
    }
    if (members.length >= 3) {
      let minX = w;
      let maxX = -1;
      const heights = [];
      for (const idx of members) {
        const c = comps[idx];
        if (c.minX < minX) minX = c.minX;
        if (c.maxX > maxX) maxX = c.maxX;
        heights.push(c.maxY - c.minY + 1);
      }
      heights.sort((x, y) => x - y);
      const medianH = heights[Math.floor(heights.length / 2)] || 1;
      if (maxX - minX + 1 >= medianH * 2.2) {
        for (const idx of members) isText[idx] = 1;
      }
    }
  }

  const boxes = [];
  for (let ci = 0; ci < comps.length; ci += 1) {
    if (isText[ci]) continue;
    const c = comps[ci];
    const m = metrics[ci];
    if (!m) continue;
    if (m.bw < minW || m.bh < minH || m.bw > maxW || m.bh > maxH) continue;
    const aspect = m.bw / m.bh;
    if (aspect < 0.25 || aspect > 24) continue;
    // 四边都要有足够覆盖；圆角图标按钮的顶/底直边较短，阈值放宽到 0.42 再结合平均覆盖过滤不规则图形。
    if (m.minCov < 0.42 || m.avgCov < 0.56) continue;
    boxes.push({
      left: c.minX,
      right: c.maxX,
      top: c.minY,
      bottom: c.maxY,
      edges: c.count,
      pixelCount: c.count,
      coverage: Number(m.avgCov.toFixed(3)),
      minCoverage: Number(m.minCov.toFixed(3)),
    });
  }

  // 去重合并：阴影/边框/焦点环会产生几乎重合的内外轮廓，合并成外接框；相邻按钮不会合并。
  boxes.sort((a, b) => ((b.right - b.left + 1) * (b.bottom - b.top + 1)) - ((a.right - a.left + 1) * (a.bottom - a.top + 1)));
  const merged = [];
  for (const box of boxes) {
    let mergedInto = null;
    for (const kept of merged) {
      const kh = kept.bottom - kept.top + 1;
      const bh = box.bottom - box.top + 1;
      const tol = Math.max(6 * scale, 0.25 * Math.min(kh, bh));
      const near = Math.max(
        Math.abs(kept.left - box.left),
        Math.abs(kept.right - box.right),
        Math.abs(kept.top - box.top),
        Math.abs(kept.bottom - box.bottom),
      ) <= tol;
      const ix0 = Math.max(kept.left, box.left);
      const ix1 = Math.min(kept.right, box.right);
      const iy0 = Math.max(kept.top, box.top);
      const iy1 = Math.min(kept.bottom, box.bottom);
      const inter = (ix1 >= ix0 && iy1 >= iy0) ? (ix1 - ix0 + 1) * (iy1 - iy0 + 1) : 0;
      const areaA = (kept.right - kept.left + 1) * kh;
      const areaB = (box.right - box.left + 1) * bh;
      const iou = inter / Math.max(1, areaA + areaB - inter);
      if (near || iou >= 0.55) { mergedInto = kept; break; }
    }
    if (mergedInto) {
      mergedInto.left = Math.min(mergedInto.left, box.left);
      mergedInto.right = Math.max(mergedInto.right, box.right);
      mergedInto.top = Math.min(mergedInto.top, box.top);
      mergedInto.bottom = Math.max(mergedInto.bottom, box.bottom);
      mergedInto.coverage = Math.max(mergedInto.coverage, box.coverage);
      mergedInto.edges += box.edges;
    } else {
      merged.push({ ...box });
    }
  }
  return merged;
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

function labelConflictsBox(labelRect, box) {
  return labelRect.left <= box.right && labelRect.right >= box.left
    && labelRect.top <= box.bottom && labelRect.bottom >= box.top;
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
  const scaleFactor = clamp(Number(options.scaleFactor) || 1, 0.5, 4);
  const drawBoxes = options.outline !== false;
  const boxes = detectRegions(pixels, w, h, { scaleFactor })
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
    if (w < labelW) continue;
    const cx = Math.floor((box.left + box.right) / 2);
    const cy = Math.floor((box.top + box.bottom) / 2);
    const leftDefault = clamp(Math.round(cx - labelW / 2), 0, Math.max(0, w - labelW));
    const placements = [];
    if (box.top - labelH - gap >= 0) {
      placements.push({ left: leftDefault, top: box.top - labelH - gap, inside: false });
    }
    if (box.bottom + gap + labelH < h) {
      placements.push({ left: leftDefault, top: box.bottom + gap, inside: false });
    }
    // 顶部/底部都没有空间时，放在目标框内部左上角，尽量不遮住中央可点击区域。
    placements.push({
      left: clamp(box.left + gap, 0, Math.max(0, w - labelW)),
      top: clamp(box.top + gap, 0, Math.max(0, h - labelH)),
      inside: true,
    });
    let picked = null;
    for (const place of placements) {
      const rect = { left: place.left, top: place.top, right: place.left + labelW, bottom: place.top + labelH };
      const conflicts = boxes.some((p) => {
        if (p === box) return place.inside ? false : labelConflictsBox(rect, p);
        return labelConflictsBox(rect, p);
      });
      if (conflicts) continue;
      if (targets.some((t) => intersects(t.labelRect, rect))) continue;
      picked = { rect, inside: place.inside };
      break;
    }
    if (!picked) continue;
    if (drawBoxes) drawOutline(pixels, w, h, box, scale);
    drawLabel(pixels, w, h, picked.rect.left, picked.rect.top, text, scale);
    targets.push({
      label,
      cx,
      cy,
      box: { x: box.left, y: box.top, width: box.right - box.left + 1, height: box.bottom - box.top + 1 },
      labelRect: picked.rect,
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