'use strict';

const fs = require('fs');
const path = require('path');
const { DOCUMENT_EXTS, documentTypeLabel, extractDocumentText } = require('./document-text');

const MAX_ATTACHMENTS = 8;
const MAX_FILE_BYTES = 24 * 1024 * 1024;
const MAX_TEXT_PER_FILE = 18000;
const MAX_TEXT_TOTAL = 36000;
const MAX_TEXT_READ_BYTES = 256 * 1024;
const MAX_IMAGE_EDGE = 2000;
const MAX_IMAGE_DATA_BYTES = 1900 * 1024;

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const TEXT_EXTS = new Set([
  '.txt', '.md', '.markdown', '.json', '.jsonc', '.csv', '.tsv', '.log', '.xml', '.yml', '.yaml', '.ini', '.cfg', '.conf',
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.java', '.c', '.h', '.cpp', '.hpp', '.cs', '.go', '.rs', '.rb', '.php',
  '.html', '.htm', '.css', '.scss', '.less', '.vue', '.svelte', '.sql', '.sh', '.bash', '.bat', '.cmd', '.ps1', '.toml',
]);

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function looksBinary(buf) {
  if (!buf || !buf.length) return false;
  if (buf[0] === 0xFF && buf[1] === 0xFE) return false;
  if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return false;
  const limit = Math.min(buf.length, 4096);
  let zeros = 0;
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) zeros += 1;
  }
  return zeros > Math.max(2, Math.floor(limit * 0.02));
}

function decodeTextBuffer(buf) {
  if (!buf || !buf.length) return '';
  if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
    return buf.slice(3).toString('utf8');
  }
  if (buf[0] === 0xFF && buf[1] === 0xFE) {
    return buf.slice(2).toString('utf16le');
  }
  if (buf.length > 1 && buf[0] !== 0 && buf[1] === 0) {
    return buf.toString('utf16le');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch (_) {
    try { return new TextDecoder('gbk').decode(buf); } catch (_) { return buf.toString('latin1'); }
  }
}

function normalizePathList(rawList) {
  const out = [];
  const seen = new Set();
  const items = Array.isArray(rawList) ? rawList : [];
  for (const item of items) {
    let p = '';
    if (typeof item === 'string') p = item;
    else if (item && typeof item.path === 'string') p = item.path;
    p = p.trim().replace(/^"+|"+$/g, '');
    if (!p) continue;
    let resolved = p;
    try { resolved = path.resolve(p); } catch (_) { /* keep original */ }
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(resolved);
    if (out.length >= MAX_ATTACHMENTS) break;
  }
  return out;
}

function nativeImageToDataUrl(img, options = {}) {
  try {
    if (!img || img.isEmpty()) return null;
    const size = img.getSize();
    const maxEdge = Number(options.maxEdge) || MAX_IMAGE_EDGE;
    if (size.width > maxEdge || size.height > maxEdge) {
      const scale = Math.min(maxEdge / size.width, maxEdge / size.height);
      img = img.resize({
        width: Math.max(1, Math.round(size.width * scale)),
        height: Math.max(1, Math.round(size.height * scale)),
        quality: 'good',
      });
    }
    const outSize = img.getSize();
    const png = img.toPNG();
    let data = png;
    let mime = 'image/png';
    if (options.preferJpeg || png.length > MAX_IMAGE_DATA_BYTES) {
      const jpeg = img.toJPEG(Number(options.quality) || 84);
      if (jpeg && jpeg.length && (options.preferJpeg || jpeg.length < png.length)) {
        data = jpeg;
        mime = 'image/jpeg';
      }
    }
    if (!data || !data.length) return null;
    return {
      dataUrl: `data:${mime};base64,${data.toString('base64')}`,
      width: size.width,
      height: size.height,
      sentWidth: outSize.width,
      sentHeight: outSize.height,
      bytes: data.length,
    };
  } catch (_) {
    return null;
  }
}

function imageToDataUrl(filePath, nativeImage, options = {}) {
  try {
    if (!nativeImage || !filePath) return null;
    const img = nativeImage.createFromPath(filePath);
    return nativeImageToDataUrl(img, options);
  } catch (_) {
    return null;
  }
}

function cropImageToDataUrl(filePath, rect, nativeImage, options = {}) {
  try {
    if (!nativeImage || !filePath || !rect) return null;
    const img = nativeImage.createFromPath(filePath);
    if (!img || img.isEmpty()) return null;
    const size = img.getSize();
    const rx = Math.round(Number(rect.x));
    const ry = Math.round(Number(rect.y));
    const rw = Math.round(Number(rect.width));
    const rh = Math.round(Number(rect.height));
    if (![rx, ry, rw, rh].every(Number.isFinite) || rw < 2 || rh < 2) return null;
    const x = Math.max(0, Math.min(size.width - 1, rx));
    const y = Math.max(0, Math.min(size.height - 1, ry));
    const width = Math.min(size.width - x, rw);
    const height = Math.min(size.height - y, rh);
    if (width < 2 || height < 2) return null;
    const cropped = img.crop({ x, y, width, height });
    return nativeImageToDataUrl(cropped, options);
  } catch (_) {
    return null;
  }
}

function inspectFile(filePath, nativeImage) {
  let stat;
  try { stat = fs.statSync(filePath); } catch (_) { return { error: `找不到文件：${path.basename(filePath)}` }; }
  const name = path.basename(filePath);
  if (stat.isDirectory()) {
    let count = 0;
    try { count = fs.readdirSync(filePath).length; } catch (_) { /* ignore */ }
    return {
      path: filePath, name, kind: 'directory', size: 0, ext: '', summary: `文件夹 · ${count} 项`,
    };
  }
  if (!stat.isFile()) return { error: `不是普通文件：${name}` };
  if (stat.size > MAX_FILE_BYTES) return { error: `文件超过 ${formatSize(MAX_FILE_BYTES)} 上限：${name}` };
  const ext = path.extname(name).toLowerCase();
  if (IMAGE_EXTS.has(ext)) {
    let img = null;
    try { img = nativeImage ? nativeImage.createFromPath(filePath) : null; } catch (_) { img = null; }
    if (!img || img.isEmpty()) return { error: `无法解析图片：${name}` };
    const dim = img.getSize();
    let thumb = img;
    try {
      if (dim.width > 96 || dim.height > 96) {
        const scale = Math.min(96 / dim.width, 96 / dim.height);
        thumb = img.resize({ width: Math.max(1, Math.round(dim.width * scale)), height: Math.max(1, Math.round(dim.height * scale)), quality: 'good' });
      }
    } catch (_) { thumb = img; }
    return {
      path: filePath, name, kind: 'image', size: stat.size, ext,
      width: dim.width, height: dim.height,
      summary: `${dim.width}×${dim.height} · ${formatSize(stat.size)}`,
      previewDataUrl: thumb.toDataURL(),
    };
  }
  if (DOCUMENT_EXTS.has(ext)) {
    try {
      const parsed = extractDocumentText(filePath, ext);
      const text = parsed.text;
      const lines = text ? text.split('\n').length : 0;
      return {
        path: filePath, name, kind: 'text', size: stat.size, ext,
        chars: text.length, lines,
        summary: `${parsed.label} · ${lines} 行 · ${formatSize(stat.size)}`,
        previewText: text.slice(0, 260),
      };
    } catch (err) {
      return { error: `无法解析 ${documentTypeLabel(ext)}：${name}（${err && err.message ? err.message : '格式不受支持或文件损坏'}）` };
    }
  }
  let buf;
  try { buf = fs.readFileSync(filePath); } catch (_) { return { error: `无法读取文件：${name}` }; }
  const textLike = TEXT_EXTS.has(ext) || !looksBinary(buf);
  if (textLike) {
    const text = decodeTextBuffer(buf).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = text ? text.split('\n').length : 0;
    const snippet = text.trim().slice(0, 260);
    return {
      path: filePath, name, kind: 'text', size: stat.size, ext,
      chars: text.length, lines,
      summary: `${lines} 行 · ${formatSize(stat.size)}`,
      previewText: snippet,
    };
  }
  return {
    path: filePath, name, kind: 'binary', size: stat.size, ext,
    summary: `二进制文件 · ${formatSize(stat.size)}`,
  };
}

function inspectFiles(rawPaths, nativeImage) {
  const paths = normalizePathList(rawPaths);
  const attachments = [];
  const errors = [];
  for (const p of paths) {
    const item = inspectFile(p, nativeImage);
    if (item.error) errors.push(item.error);
    else attachments.push(item);
  }
  return { ok: true, attachments, errors };
}

function readTextPrefix(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, MAX_TEXT_READ_BYTES);
    const buf = Buffer.alloc(length);
    const bytesRead = length > 0 ? fs.readSync(fd, buf, 0, length, 0) : 0;
    return { buf: buf.subarray(0, bytesRead), partialRead: size > bytesRead };
  } finally {
    fs.closeSync(fd);
  }
}

async function buildAttachmentPayload(rawPaths, options = {}) {
  const { nativeImage, ocrImage, maxTotalText = MAX_TEXT_TOTAL, sendImages = true } = options;
  const rawList = Array.isArray(rawPaths) ? rawPaths : [];
  const normalizedAll = normalizePathList(rawList);
  const overflow = rawList.length > MAX_ATTACHMENTS;
  const files = [];
  const blocks = [];
  const images = [];
  let textBudget = maxTotalText;
  let extraNote = overflow ? `一次最多读取 ${MAX_ATTACHMENTS} 个文件，其余已忽略。` : '';

  for (const filePath of normalizedAll) {
    const name = path.basename(filePath);
    let stat;
    try { stat = fs.statSync(filePath); } catch (_) { extraNote = extraNote || `找不到文件：${name}`; continue; }
    const ext = path.extname(name).toLowerCase();

    if (stat.isDirectory()) {
      let entries = [];
      try { entries = fs.readdirSync(filePath, { withFileTypes: true }); } catch (_) { /* ignore */ }
      const lines = entries.slice(0, 200).map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
      if (entries.length > 200) lines.push(`…（共 ${entries.length} 项，仅列出前 200 项）`);
      const content = lines.join('\n');
      blocks.push(`[本地目录：${name}]\n路径：${filePath}\n顶层条目：\n${content || '（空）'}\n[/本地目录]`);
      files.push({ name, path: filePath, kind: 'directory', size: 0, summary: `文件夹 · ${entries.length} 项`, ocrUsed: false });
      continue;
    }
    if (!stat.isFile()) continue;
    if (stat.size > MAX_FILE_BYTES) {
      extraNote = extraNote || `发送时文件已超过 ${formatSize(MAX_FILE_BYTES)} 上限，已跳过：${name}`;
      continue;
    }

    if (IMAGE_EXTS.has(ext)) {
      const img = imageToDataUrl(filePath, nativeImage);
      if (!img) {
        extraNote = extraNote || `无法解析图片：${name}`;
        continue;
      }
      if (sendImages) images.push({ name, path: filePath, dataUrl: img.dataUrl, width: img.width, height: img.height });
      let ocrText = '';
      let ocrUsed = false;
      if (typeof ocrImage === 'function') {
        try { ocrText = String(await ocrImage(filePath) || '').trim(); } catch (_) { ocrText = ''; }
      }
      if (ocrText) ocrUsed = true;
      const lines = [
        `[本地图片：${name}]`,
        `路径：${filePath}`,
        `尺寸：${img.width}×${img.height}，${sendImages
          ? '已随本条消息一并发送图片（支持视觉的模型可直接查看画面；不支持视觉时只能依赖本地 OCR）。'
          : '当前 AI 来源不接收原始图片画面，仅提供下方本地 OCR 识别出的文字。'}`,
      ];
      if (ocrText) {
        const clipped = ocrText.length > 4000 ? `${ocrText.slice(0, 4000)}\n…（OCR 文本过长，已截断）` : ocrText;
        lines.push(`本地 OCR 识别文字（可能不完整）：\n${clipped}`);
      } else {
        lines.push('本地 OCR 未识别出文字。');
      }
      lines.push('[/本地图片]');
      blocks.push(lines.join('\n'));
      files.push({ name, path: filePath, kind: 'image', size: stat.size, width: img.width, height: img.height, summary: `${img.width}×${img.height} · ${formatSize(stat.size)}`, ocrUsed });
      continue;
    }

    if (DOCUMENT_EXTS.has(ext)) {
      let parsed;
      try {
        parsed = extractDocumentText(filePath, ext);
      } catch (err) {
        const reason = err && err.message ? err.message : '格式不受支持或文件损坏';
        extraNote = extraNote || `无法解析 ${documentTypeLabel(ext)}：${name}（${reason}）`;
        blocks.push(`[本地文件：${name}]\n路径：${filePath}\n类型：${documentTypeLabel(ext)}，解析失败：${reason}。未把二进制内容交给模型。\n[/本地文件]`);
        files.push({ name, path: filePath, kind: 'binary', size: stat.size, summary: `解析失败 · ${formatSize(stat.size)}`, ocrUsed: false });
        continue;
      }
      const totalChars = parsed.text.length;
      let text = parsed.text;
      let truncated = Boolean(parsed.truncated);
      if (text.length > MAX_TEXT_PER_FILE) { text = text.slice(0, MAX_TEXT_PER_FILE); truncated = true; }
      if (text.length > textBudget) { text = text.slice(0, Math.max(0, textBudget)); truncated = true; }
      textBudget = Math.max(0, textBudget - text.length);
      const note = truncated
        ? `\n…（${parsed.truncated ? '文档内容较长，' : ''}提取到 ${totalChars} 字，已按长度上限截断）`
        : '';
      blocks.push(`[本地文件：${name}]\n路径：${filePath}\n类型：${parsed.label}（${totalChars} 字）\n内容：\n${text}${note}\n[/本地文件]`);
      files.push({ name, path: filePath, kind: 'text', size: stat.size, ext, chars: totalChars, summary: `${parsed.label} · ${totalChars} 字`, ocrUsed: false });
      continue;
    }

    let buf;
    let partialRead = false;
    try { ({ buf, partialRead } = readTextPrefix(filePath)); } catch (_) { extraNote = extraNote || `无法读取文件：${name}`; continue; }
    const textLike = TEXT_EXTS.has(ext) || !looksBinary(buf);
    if (textLike) {
      let text = decodeTextBuffer(buf).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      const totalChars = text.length;
      let truncated = partialRead;
      if (text.length > MAX_TEXT_PER_FILE) { text = text.slice(0, MAX_TEXT_PER_FILE); truncated = true; }
      if (text.length > textBudget) { text = text.slice(0, Math.max(0, textBudget)); truncated = true; }
      textBudget = Math.max(0, textBudget - text.length);
      const note = truncated
        ? (partialRead ? '\n…（文件较长，已按读取与长度上限截断）' : `\n…（原文件 ${totalChars} 字，已按长度上限截断）`)
        : '';
      blocks.push(`[本地文件：${name}]\n路径：${filePath}\n类型：文本文件（${totalChars} 字）\n内容：\n${text}${note}\n[/本地文件]`);
      files.push({ name, path: filePath, kind: 'text', size: stat.size, chars: totalChars, summary: `${formatSize(stat.size)}`, ocrUsed: false });
      continue;
    }

    const legacyHints = {
      '.doc': '旧版 Word 二进制格式（.doc）暂不支持直接提取，请另存为 .docx 后再发送',
      '.xls': '旧版 Excel 二进制格式（.xls）暂不支持直接提取，请另存为 .xlsx 后再发送',
      '.ppt': '旧版 PowerPoint 二进制格式（.ppt）暂不支持直接提取，请另存为 .pptx 后再发送',
    };
    const legacyHint = legacyHints[ext];
    blocks.push(`[本地文件：${name}]\n路径：${filePath}\n类型：二进制文件（${formatSize(stat.size)}）${legacyHint ? `，${legacyHint}` : '，当前版本无法直接解析其中内容'}。\n[/本地文件]`);
    files.push({ name, path: filePath, kind: 'binary', size: stat.size, summary: `二进制文件 · ${formatSize(stat.size)}`, ocrUsed: false });
  }

  if (extraNote) blocks.push(`[附件提示] ${extraNote}`);
  return { files, blocks, images, note: extraNote || '' };
}

function walkFiles(dir, depth, out, limit) {
  if (!dir || out.length >= limit) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const entry of entries) {
    if (out.length >= limit) return;
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isFile()) out.push(full);
    else if (entry.isDirectory() && depth > 0) {
      if (/^(node_modules|\.git|dist|build|release|AppData)$/i.test(entry.name)) continue;
      walkFiles(full, depth - 1, out, limit);
    }
  }
}

// 自动识别附件时默认排除快捷方式、程序和其他可执行/脚本入口文件；
// 用户显式拖入或通过附件按钮选择的文件不受此限制。
const AUTO_MATCH_EXCLUDED_EXTS = new Set([
  '.lnk', '.url', '.exe', '.com', '.bat', '.cmd', '.msi', '.scr', '.pif', '.cpl',
  '.dll', '.sys', '.vbs', '.vbe', '.wsf', '.wsh', '.ps1', '.hta', '.msc',
]);

// 文件名主体（不带扩展名）只有在附近出现明确的查看/读取类意图时才自动匹配，
// 避免消息里的普通词（如“Navi”）误附加桌面上的同名文件。
const FILE_READ_INTENT_RE = /(读取|读一下|读下|读一读|帮我读|帮忙读|看看|看一下|看下|查看|打开|分析|总结|解释|翻译|整理|提取|审阅|检查|里面(?:写|有)|内容|讲(?:了)?什么|写(?:的)?是什么)/i;

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 在文本中按“独立词”匹配文件名/主体，避免 a.txt 命中 data.txt 这类子串误判。
function containsFileToken(haystack, token) {
  if (!token) return false;
  const pattern = new RegExp(`(?:^|[^a-z0-9_])${escapeRegExp(token)}(?=$|[^a-z0-9_])`, 'i');
  return pattern.test(haystack);
}

function hasFileReadIntentNear(sourceLower, needle) {
  if (!needle) return false;
  let from = 0;
  while (from < sourceLower.length) {
    const idx = sourceLower.indexOf(needle, from);
    if (idx < 0) return false;
    const start = Math.max(0, idx - 30);
    const end = Math.min(sourceLower.length, idx + needle.length + 30);
    if (FILE_READ_INTENT_RE.test(sourceLower.slice(start, end))) return true;
    from = idx + Math.max(1, needle.length);
  }
  return false;
}

function findMentionedFiles(text, options = {}) {
  const source = String(text || '');
  if (!source.trim()) return [];
  const lower = source.toLowerCase();
  const dirs = Array.isArray(options.searchDirs) ? options.searchDirs : [];
  const found = [];
  const seen = new Set();
  const add = (p, score) => {
    if (!p) return;
    let real = p;
    try { real = path.resolve(p); } catch (_) { /* ignore */ }
    if (AUTO_MATCH_EXCLUDED_EXTS.has(path.extname(real).toLowerCase())) return;
    const key = process.platform === 'win32' ? real.toLowerCase() : real;
    if (seen.has(key)) return;
    try { if (!fs.statSync(real).isFile()) return; } catch (_) { return; }
    seen.add(key);
    found.push({ path: real, score });
  };

  // Explicit Windows paths mentioned in the message or quoted strings that look like paths.
  const explicitPattern = /[A-Za-z]:\\[^\r\n"'<>|*?]+/g;
  let m;
  while ((m = explicitPattern.exec(source))) {
    const candidate = m[0].trim().replace(/[，。；、）)】]+$/, '');
    if (candidate) add(candidate, 10000);
  }
  const quoted = source.match(/["“”'‘’]([^"“”'‘’]{2,180})["“”'‘’]/g) || [];
  for (const q of quoted) {
    const inner = q.slice(1, -1).trim();
    if (/[\\/]|\.\w{1,8}$/.test(inner)) add(inner, 9000);
  }

  const candidates = [];
  const seenCandidate = new Set();
  for (const dir of dirs) {
    if (!dir) continue;
    try { if (!fs.statSync(dir).isDirectory()) continue; } catch (_) { continue; }
    const limit = dirs.indexOf(dir) === 0 ? 500 : 200;
    const list = [];
    walkFiles(dir, 1, list, limit);
    for (const full of list) {
      const key = process.platform === 'win32' ? full.toLowerCase() : full;
      if (seenCandidate.has(key)) continue;
      seenCandidate.add(key);
      candidates.push(full);
    }
  }

  for (const full of candidates) {
    const name = path.basename(full);
    const lowerName = name.toLowerCase();
    const ext = path.extname(name).toLowerCase();
    if (AUTO_MATCH_EXCLUDED_EXTS.has(ext)) continue;
    const stem = ext ? name.slice(0, -ext.length) : name;
    const lowerStem = stem.toLowerCase();
    if (lowerName.length >= 3 && containsFileToken(lower, lowerName)) {
      add(full, 100 + lowerName.length);
      continue;
    }
    if (lowerStem.length >= 4 && containsFileToken(lower, lowerStem) && hasFileReadIntentNear(lower, lowerStem)) {
      add(full, 50 + lowerStem.length);
    }
  }

  found.sort((a, b) => b.score - a.score || a.path.length - b.path.length);
  return found.slice(0, 3).map((x) => x.path);
}

function listDirectoryNames(dir, limit = 80) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.'))
      .slice(0, limit)
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
  } catch (_) {
    return [];
  }
}

module.exports = {
  MAX_ATTACHMENTS,
  MAX_FILE_BYTES,
  IMAGE_EXTS,
  TEXT_EXTS,
  normalizePathList,
  inspectFiles,
  buildAttachmentPayload,
  imageToDataUrl,
  nativeImageToDataUrl,
  cropImageToDataUrl,
  findMentionedFiles,
  listDirectoryNames,
  formatSize,
  decodeTextBuffer,
};