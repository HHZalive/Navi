'use strict';

// 纯 JS 的 PDF 文本提取（无第三方依赖）：解析对象、FlateDecode 内容流与 ToUnicode CMap。
// 目标是让 Navi 能读取常见文字版 PDF；扫描件或缺少字体映射的 PDF 会返回明确错误，
// 而不是把原始二进制交给模型。

const zlib = require('zlib');

const MAX_STREAM_OUTPUT = 16 * 1024 * 1024;
const MAX_TOTAL_OUTPUT = 64 * 1024 * 1024;
const MAX_PDF_TEXT = 200000;

function inflateStream(raw) {
  const attempts = [
    () => zlib.inflateSync(raw, { maxOutputLength: MAX_STREAM_OUTPUT }),
    () => zlib.inflateRawSync(raw, { maxOutputLength: MAX_STREAM_OUTPUT }),
  ];
  for (const attempt of attempts) {
    try { return attempt(); } catch (_) { /* try next */ }
  }
  return null;
}

function decodeHexToUnicode(hex) {
  let clean = String(hex || '').replace(/[^0-9a-fA-F]/g, '');
  if (!clean) return '';
  if (clean.length % 2) clean += '0';
  const buf = Buffer.from(clean, 'hex');
  if (buf.length === 1) return String.fromCharCode(buf[0]);
  const evenLen = buf.length - (buf.length % 2);
  const swapped = Buffer.from(buf.subarray(0, evenLen));
  for (let i = 0; i + 1 < swapped.length; i += 2) {
    const tmp = swapped[i];
    swapped[i] = swapped[i + 1];
    swapped[i + 1] = tmp;
  }
  return swapped.toString('utf16le');
}

function incrementUnicode(hex, delta) {
  const base = decodeHexToUnicode(hex);
  if (!base) return '';
  const cps = Array.from(base);
  if (cps.length === 1) {
    const cp = base.codePointAt(0) + delta;
    if (cp < 0 || cp > 0x10ffff) return '';
    return String.fromCodePoint(cp);
  }
  return base;
}

function unicodeToPdfHex(text) {
  const le = Buffer.from(String(text || ''), 'utf16le');
  const be = Buffer.alloc(le.length);
  for (let i = 0; i + 1 < le.length; i += 2) {
    be[i] = le[i + 1];
    be[i + 1] = le[i];
  }
  return be.toString('hex').toUpperCase();
}

function parseToUnicodeCMap(text) {
  const map = new Map();
  const lengthSet = new Set();

  function add(srcHex, dstHex) {
    const src = String(srcHex || '').toUpperCase();
    if (!src) return;
    lengthSet.add(src.length / 2);
    map.set(src, decodeHexToUnicode(dstHex));
  }

  for (const block of String(text).matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      add(m[1], m[2]);
    }
  }

  for (const block of String(text).matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const rangeRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([\s\S]*?)\])/g;
    let m;
    while ((m = rangeRe.exec(block[1]))) {
      const start = parseInt(m[1], 16);
      const end = parseInt(m[2], 16);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
      const count = Math.min(end - start + 1, 4096);
      const srcWidth = m[1].length;
      if (m[3] != null) {
        for (let k = 0; k < count; k += 1) {
          const src = (start + k).toString(16).toUpperCase().padStart(srcWidth, '0');
          add(src, unicodeToPdfHex(incrementUnicode(m[3], k)));
        }
      } else if (m[4]) {
        const values = Array.from(m[4].matchAll(/<([0-9A-Fa-f]+)>/g)).map((x) => x[1]);
        for (let k = 0; k < Math.min(count, values.length); k += 1) {
          const src = (start + k).toString(16).toUpperCase().padStart(srcWidth, '0');
          add(src, values[k]);
        }
      }
    }
  }

  return { map, lengths: Array.from(lengthSet).filter((n) => n >= 1 && n <= 4).sort((a, b) => b - a) };
}

function decodePdfBytes(bytesLatin1, cmap) {
  const buf = Buffer.from(String(bytesLatin1 || ''), 'latin1');
  if (!buf.length) return '';
  if (!cmap || !cmap.map || !cmap.map.size) {
    let out = '';
    for (const b of buf) {
      if (b === 9 || b === 10 || b === 13) out += ' ';
      else if (b >= 32 && b !== 127 && !(b >= 0x7f && b <= 0x9f)) out += String.fromCharCode(b);
    }
    return out;
  }
  let out = '';
  let i = 0;
  const lengths = cmap.lengths && cmap.lengths.length ? cmap.lengths : [1];
  while (i < buf.length) {
    let matched = null;
    for (const len of lengths) {
      if (i + len > buf.length) continue;
      const key = buf.subarray(i, i + len).toString('hex').toUpperCase();
      if (cmap.map.has(key)) { matched = { len, value: cmap.map.get(key) }; break; }
    }
    if (matched) {
      out += matched.value;
      i += matched.len;
    } else {
      i += Math.max(1, Math.min(...lengths));
    }
  }
  return out;
}

function readLiteralString(source, index) {
  let i = index;
  let depth = 1;
  let out = '';
  while (i < source.length) {
    const ch = source[i];
    i += 1;
    if (ch === '\\') {
      if (i >= source.length) break;
      const next = source[i];
      i += 1;
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else if (next === 'b') out += '\b';
      else if (next === 'f') out += '\f';
      else if (next === '(' || next === ')' || next === '\\') out += next;
      else if (next === '\r' || next === '\n') {
        if (next === '\r' && source[i] === '\n') i += 1;
      } else if (/[0-7]/.test(next)) {
        let oct = next;
        while (oct.length < 3 && i < source.length && /[0-7]/.test(source[i])) {
          oct += source[i];
          i += 1;
        }
        out += String.fromCharCode(parseInt(oct, 8) & 0xff);
      } else {
        out += next;
      }
    } else if (ch === '(') {
      depth += 1;
      out += ch;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) break;
      out += ch;
    } else {
      out += ch;
    }
  }
  return { value: out, next: i };
}

function readHexString(source, index) {
  let i = index;
  let hex = '';
  while (i < source.length) {
    const ch = source[i++];
    if (ch === '>') break;
    if (/[0-9a-fA-F]/.test(ch)) hex += ch;
  }
  if (hex.length % 2) hex += '0';
  let out = '';
  for (let p = 0; p < hex.length; p += 2) {
    out += String.fromCharCode(parseInt(hex.slice(p, p + 2), 16));
  }
  return { value: out, next: i };
}

function isWhitespace(ch) {
  return ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t' || ch === '\f' || ch === '\0';
}

function isDelimiter(ch) {
  return ch === '(' || ch === ')' || ch === '<' || ch === '>' || ch === '[' || ch === ']'
    || ch === '{' || ch === '}' || ch === '/' || ch === '%';
}

function decodeContentStream(content, fontMaps, fallbackCmap) {
  let out = '';
  let currentCmap = fallbackCmap || null;
  let stack = [];
  let arrayStack = [];
  let currentArray = null;
  let i = 0;
  const source = String(content || '');

  function pushToken(token) {
    if (currentArray) currentArray.push(token);
    else stack.push(token);
  }
  function append(text) {
    if (text) out += text;
  }
  function ensureNewline() {
    if (out && !out.endsWith('\n')) out += '\n';
  }
  function ensureSpace() {
    if (out && !/\s$/.test(out)) out += ' ';
  }
  function lastString() {
    for (let k = stack.length - 1; k >= 0; k -= 1) {
      if (stack[k].kind === 'string') return stack[k].value;
    }
    return null;
  }
  function lastArray() {
    for (let k = stack.length - 1; k >= 0; k -= 1) {
      if (stack[k].kind === 'array') return stack[k].value;
    }
    return null;
  }
  function lastNumbers(count) {
    const nums = [];
    for (let k = stack.length - 1; k >= 0 && nums.length < count; k -= 1) {
      if (stack[k].kind === 'number') nums.unshift(stack[k].value);
    }
    return nums;
  }

  while (i < source.length) {
    const ch = source[i];
    if (isWhitespace(ch)) { i += 1; continue; }
    if (ch === '%') {
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') i += 1;
      continue;
    }
    if (ch === '(') {
      const res = readLiteralString(source, i + 1);
      pushToken({ kind: 'string', value: res.value });
      i = res.next;
      continue;
    }
    if (ch === '<' && source[i + 1] !== '<') {
      const res = readHexString(source, i + 1);
      pushToken({ kind: 'string', value: res.value });
      i = res.next;
      continue;
    }
    if (ch === '<' && source[i + 1] === '<') { i += 2; continue; }
    if (ch === '>' && source[i + 1] === '>') { i += 2; continue; }
    if (ch === '[') {
      arrayStack.push(currentArray);
      currentArray = [];
      i += 1;
      continue;
    }
    if (ch === ']') {
      const completed = currentArray || [];
      currentArray = arrayStack.pop() || null;
      pushToken({ kind: 'array', value: completed });
      i += 1;
      continue;
    }
    if (ch === '/') {
      let j = i + 1;
      while (j < source.length && !isWhitespace(source[j]) && !isDelimiter(source[j])) j += 1;
      pushToken({ kind: 'name', value: source.slice(i + 1, j) });
      i = j;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '.' || (ch >= '0' && ch <= '9')) {
      let j = i;
      while (j < source.length && /[0-9+\-.]/.test(source[j])) j += 1;
      const value = Number(source.slice(i, j));
      pushToken({ kind: 'number', value: Number.isFinite(value) ? value : 0 });
      i = j;
      continue;
    }
    if (isDelimiter(ch)) { i += 1; continue; }

    let j = i;
    while (j < source.length && !isWhitespace(source[j]) && !isDelimiter(source[j])) j += 1;
    const op = source.slice(i, j);
    i = j;

    if (op === 'Tf') {
      const nameObj = [...stack].reverse().find((x) => x.kind === 'name');
      if (nameObj) currentCmap = (fontMaps && fontMaps.get(nameObj.value)) || fallbackCmap || null;
    } else if (op === 'Tj' || op === "'" || op === '"') {
      const value = lastString();
      if (op === "'" || op === '"') ensureNewline();
      if (value != null) append(decodePdfBytes(value, currentCmap));
    } else if (op === 'TJ') {
      const arr = lastArray() || [];
      let piece = '';
      for (const item of arr) {
        if (item.kind === 'string') piece += decodePdfBytes(item.value, currentCmap);
        else if (item.kind === 'number' && item.value <= -150) {
          if (piece && !/\s$/.test(piece)) piece += ' ';
        }
      }
      append(piece);
    } else if (op === 'Td' || op === 'TD') {
      const nums = lastNumbers(2);
      const ty = nums.length >= 2 ? nums[nums.length - 1] : 0;
      const tx = nums.length >= 2 ? nums[nums.length - 2] : 0;
      if (ty !== 0) ensureNewline();
      else if (tx > 0) ensureSpace();
    } else if (op === 'Tm' || op === 'T*') {
      ensureNewline();
    } else if (op === 'ET') {
      ensureNewline();
    }
    stack = [];
    currentArray = null;
    arrayStack = [];
  }
  return out;
}

function readBalancedDict(text, start) {
  let depth = 0;
  let i = start;
  while (i < text.length) {
    if (text.startsWith('<<', i)) { depth += 1; i += 2; }
    else if (text.startsWith('>>', i)) {
      depth -= 1;
      i += 2;
      if (depth <= 0) return text.slice(start, i);
    } else {
      i += 1;
    }
  }
  return '';
}

function unbracket(text) {
  const s = String(text || '').trim();
  return s.startsWith('<<') && s.endsWith('>>') ? s.slice(2, -2) : s;
}

function parsePdfObjects(buf) {
  const source = buf.toString('latin1');
  const headers = [];
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(source))) {
    headers.push({ num: Number(m[1]), start: m.index, bodyStart: re.lastIndex });
  }
  const objects = new Map();
  const streams = new Map();
  for (let h = 0; h < headers.length; h += 1) {
    const header = headers[h];
    const end = h + 1 < headers.length ? headers[h + 1].start : source.length;
    const rawBody = source.slice(header.bodyStart, end);
    const streamKeyword = /\bstream\r?\n/.exec(rawBody);
    if (!streamKeyword) {
      objects.set(header.num, { body: rawBody });
      continue;
    }
    const dictBody = rawBody.slice(0, streamKeyword.index);
    const dataStart = header.bodyStart + streamKeyword.index + streamKeyword[0].length;
    let dataEnd = -1;
    const lengthMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R)\b/.exec(dictBody);
    if (lengthMatch) {
      const len = Number(lengthMatch[1]);
      if (Number.isFinite(len) && len >= 0 && dataStart + len <= buf.length) dataEnd = dataStart + len;
    }
    if (dataEnd < 0) {
      const endStreamPos = source.indexOf('endstream', dataStart);
      if (endStreamPos < 0) continue;
      dataEnd = endStreamPos;
      while (dataEnd > dataStart && (source[dataEnd - 1] === '\n' || source[dataEnd - 1] === '\r')) dataEnd -= 1;
    }
    objects.set(header.num, { body: dictBody });
    streams.set(header.num, { dict: dictBody, raw: buf.subarray(dataStart, dataEnd) });
  }
  return { source, objects, streams };
}

function decodeObjectStreams(objects, streams) {
  let total = 0;
  const decompressed = new Map();
  for (const [num, stream] of streams) {
    if (/\/Subtype\s*\/Image\b/.test(stream.dict)) continue;
    let data = null;
    if (/\/Filter\s*(?:\[\s*)?\/FlateDecode\b/.test(stream.dict)) {
      data = inflateStream(stream.raw);
    } else if (!/\/Filter\b/.test(stream.dict)) {
      data = stream.raw;
    }
    if (!data) continue;
    total += data.length;
    if (total > MAX_TOTAL_OUTPUT) break;
    decompressed.set(num, data);
  }
  // 解压对象流（PDF 1.5+ 常见的 ObjStm）。
  for (const [num, data] of decompressed) {
    const stream = streams.get(num);
    if (!stream || !/\/Type\s*\/ObjStm\b/.test(stream.dict)) continue;
    const firstMatch = /\/First\s+(\d+)\b/.exec(stream.dict);
    const countMatch = /\/N\s+(\d+)\b/.exec(stream.dict);
    if (!firstMatch || !countMatch) continue;
    const first = Number(firstMatch[1]);
    const count = Math.min(Number(countMatch[1]) || 0, 20000);
    if (first < 0 || first > data.length) continue;
    const header = data.subarray(0, first).toString('latin1').trim().split(/\s+/).map(Number);
    for (let k = 0; k < count && k * 2 + 1 < header.length; k += 1) {
      const objNum = header[k * 2];
      const offset = header[k * 2 + 1];
      const nextOffset = k + 1 < count && k * 2 + 3 < header.length ? header[k * 2 + 3] : data.length - first;
      if (!Number.isFinite(objNum) || !Number.isFinite(offset) || offset < 0 || offset >= data.length) continue;
      const start = first + offset;
      const end = Math.min(data.length, first + (Number.isFinite(nextOffset) ? nextOffset : data.length - first));
      if (start >= data.length) continue;
      objects.set(objNum, { body: data.subarray(start, Math.max(start, end)).toString('latin1') });
    }
  }
  return decompressed;
}

function parseFontMapFromResources(resText, objects, cmaps) {
  const result = new Map();
  const fontMatch = /\/Font\s*/.exec(resText || '');
  if (!fontMatch) return result;
  let idx = fontMatch.index + fontMatch[0].length;
  while (/\s/.test(resText[idx])) idx += 1;
  let fontDict = '';
  if (resText.startsWith('<<', idx)) {
    fontDict = unbracket(readBalancedDict(resText, idx));
  } else {
    const ref = /^(\d+)\s+0\s+R/.exec(resText.slice(idx));
    if (ref) {
      const target = objects.get(Number(ref[1]));
      if (target) fontDict = unbracket(target.body);
    }
  }
  if (!fontDict) return result;
  for (const m of fontDict.matchAll(/\/([^\s/<>\[\]()]+)\s+(\d+)\s+0\s+R/g)) {
    const fontName = m[1];
    const fontObj = objects.get(Number(m[2]));
    if (!fontObj) continue;
    const tu = /\/ToUnicode\s+(\d+)\s+0\s+R/.exec(fontObj.body);
    if (!tu) continue;
    const cmap = cmaps.get(Number(tu[1]));
    if (cmap) result.set(fontName, cmap);
  }
  return result;
}

function extractPdfText(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 5) throw new Error('不是有效的 PDF 文件');
  if (!buf.toString('latin1', 0, 1024).includes('%PDF-')) throw new Error('不是有效的 PDF 文件（缺少 %PDF 头）');
  const { objects, streams } = parsePdfObjects(buf);
  const decompressed = decodeObjectStreams(objects, streams);

  const cmaps = new Map();
  for (const [num, data] of decompressed) {
    const stream = streams.get(num);
    if (!stream) continue;
    if (/\/Subtype\s*\/Image\b/.test(stream.dict)) continue;
    const text = data.toString('latin1');
    if (text.includes('beginbfchar') || text.includes('beginbfrange')) {
      const cmap = parseToUnicodeCMap(text);
      if (cmap.map.size) cmaps.set(num, cmap);
    }
  }
  const cmapList = Array.from(cmaps.entries());
  const globalFontMaps = new Map();
  const pages = [];
  for (const [num, obj] of objects) {
    const resMatch = /\/Resources\s*/.exec(obj.body);
    if (resMatch) {
      let idx = resMatch.index + resMatch[0].length;
      while (/\s/.test(obj.body[idx])) idx += 1;
      let resText = '';
      if (obj.body.startsWith('<<', idx)) resText = readBalancedDict(obj.body, idx);
      else {
        const ref = /^(\d+)\s+0\s+R/.exec(obj.body.slice(idx));
        if (ref) {
          const target = objects.get(Number(ref[1]));
          if (target) resText = target.body;
        }
      }
      const fontMap = parseFontMapFromResources(resText, objects, cmaps);
      for (const [k, v] of fontMap) globalFontMaps.set(k, v);
    }
    if (/\/Type\s*\/Page\b(?!s)/.test(obj.body)) {
      let resText = '';
      let idx = resMatch ? resMatch.index + resMatch[0].length : -1;
      if (idx >= 0) {
        while (/\s/.test(obj.body[idx])) idx += 1;
        if (obj.body.startsWith('<<', idx)) resText = readBalancedDict(obj.body, idx);
        else {
          const ref = /^(\d+)\s+0\s+R/.exec(obj.body.slice(idx));
          if (ref) {
            const target = objects.get(Number(ref[1]));
            if (target) resText = target.body;
          }
        }
      }
      const fontMap = parseFontMapFromResources(resText, objects, cmaps);
      const contentIds = [];
      const contentsMatch = /\/Contents\s*/.exec(obj.body);
      if (contentsMatch) {
        let rest = obj.body.slice(contentsMatch.index + contentsMatch[0].length).trimStart();
        if (rest[0] === '[') {
          const end = rest.indexOf(']');
          const part = end >= 0 ? rest.slice(0, end) : rest;
          for (const r of part.matchAll(/(\d+)\s+0\s+R/g)) contentIds.push(Number(r[1]));
        } else {
          const r = /^(\d+)\s+0\s+R/.exec(rest);
          if (r) contentIds.push(Number(r[1]));
        }
      }
      pages.push({ num, fontMap, contentIds });
    }
  }

  const fallbackCmap = cmapList.length === 1 ? cmapList[0][1] : null;
  const ordered = [];
  const used = new Set();
  for (const page of pages) {
    for (const id of page.contentIds) {
      if (used.has(id)) continue;
      used.add(id);
      ordered.push({ id, fontMap: page.fontMap });
    }
  }
  if (!ordered.length) {
    for (const [num, data] of decompressed) {
      if (cmaps.has(num)) continue;
      const stream = streams.get(num);
      if (!stream || /\/Subtype\s*\/Image\b/.test(stream.dict)) continue;
      const text = data.toString('latin1');
      if (text.includes('BT') && (text.includes('Tj') || text.includes('TJ'))) {
        ordered.push({ id: num, fontMap: globalFontMaps });
      }
    }
  }

  let out = '';
  for (const item of ordered) {
    if (out.length >= MAX_PDF_TEXT) break;
    const data = decompressed.get(item.id);
    if (!data) continue;
    const content = data.toString('latin1');
    if (!content.includes('BT')) continue;
    const fontMaps = item.fontMap && item.fontMap.size ? item.fontMap : globalFontMaps;
    const text = decodeContentStream(content, fontMaps, fallbackCmap);
    if (text) out += `${text}\n`;
  }

  const cleaned = out
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!cleaned || cleaned.length > MAX_PDF_TEXT) {
    if (cleaned.length > MAX_PDF_TEXT) return { text: cleaned.slice(0, MAX_PDF_TEXT), truncated: true };
  }
  let bad = 0;
  let good = 0;
  for (const ch of cleaned) {
    const code = ch.codePointAt(0);
    if (ch === '\n' || ch === '\t' || ch === ' ') good += 1;
    else if (code < 32 || code === 0xfffd || (code >= 0x7f && code <= 0x9f)) bad += 1;
    else good += 1;
  }
  if (!cleaned || good < 1 || bad > good * 0.2) {
    throw new Error('未能从 PDF 中提取到可读文字（可能是扫描件或使用了不支持的字体编码）');
  }
  return { text: cleaned, truncated: false };
}

module.exports = {
  extractPdfText,
  parseToUnicodeCMap,
  decodeContentStream,
};