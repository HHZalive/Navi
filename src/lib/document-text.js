'use strict';

// 从常见办公文档容器中提取纯文本，避免把 .docx/.xlsx/.pptx 等 ZIP/XML 文档
// 当成二进制文件直接交给模型。解析只依赖 Node 内置模块，不引入第三方库。

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { extractPdfText } = require('./pdf-text');

const MAX_EXTRACT_CHARS = 200000;
const MAX_ZIP_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 96 * 1024 * 1024;

const DOCUMENT_EXTS = new Set([
  '.docx', '.docm',
  '.xlsx', '.xlsm',
  '.pptx', '.pptm',
  '.odt', '.ods', '.odp',
  '.rtf',
  '.pdf',
]);

const DOCUMENT_LABELS = {
  '.docx': 'Word 文档',
  '.docm': 'Word 文档',
  '.xlsx': 'Excel 表格',
  '.xlsm': 'Excel 表格',
  '.pptx': 'PowerPoint 演示文稿',
  '.pptm': 'PowerPoint 演示文稿',
  '.odt': 'OpenDocument 文本文档',
  '.ods': 'OpenDocument 表格',
  '.odp': 'OpenDocument 演示文稿',
  '.rtf': 'RTF 文档',
  '.pdf': 'PDF 文档',
};

function documentTypeLabel(ext) {
  return DOCUMENT_LABELS[String(ext || '').toLowerCase()] || '文档';
}

function decodeXmlEntities(text) {
  return String(text || '').replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (all, entity) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X'
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10FFFF) {
        try { return String.fromCodePoint(code); } catch (_) { return ''; }
      }
      return '';
    }
    switch (entity) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'amp': return '&';
      case 'quot': return '"';
      case 'apos': return "'";
      default: return all;
    }
  });
}

function localName(name) {
  const raw = String(name || '');
  const idx = raw.indexOf(':');
  return idx >= 0 ? raw.slice(idx + 1) : raw;
}

function parseAttrs(attrText) {
  const attrs = {};
  if (!attrText) return attrs;
  const re = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrText))) {
    attrs[m[1]] = decodeXmlEntities(m[2] != null ? m[2] : m[3]);
  }
  return attrs;
}

function getAttr(attrs, name) {
  if (!attrs) return undefined;
  if (Object.prototype.hasOwnProperty.call(attrs, name)) return attrs[name];
  for (const key of Object.keys(attrs)) {
    const idx = key.indexOf(':');
    if (idx >= 0 && key.slice(idx + 1) === name) return attrs[key];
  }
  return undefined;
}

function* xmlTokens(xml) {
  const source = String(xml || '');
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/\s*([^\s>]+)\s*>|<([A-Za-z_][^\s/>]*)((?:"[^"]*"|'[^']*'|[^<>'"])*?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(source))) {
    if (m[1] !== undefined) {
      yield { type: 'text', text: m[1] };
    } else if (m[2]) {
      yield { type: 'close', name: m[2] };
    } else if (m[3]) {
      yield {
        type: 'open',
        name: m[3],
        attrs: parseAttrs(m[4] || ''),
        selfClosing: m[5] === '/',
      };
    } else if (m[6] !== undefined) {
      yield { type: 'text', text: decodeXmlEntities(m[6]) };
    }
  }
}

function normalizeExtractedText(raw) {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]*\u0001/g, '\t')
    .replace(/\u0001/g, '\t')
    .replace(/\u0002/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function capText(raw) {
  const text = normalizeExtractedText(raw);
  if (text.length <= MAX_EXTRACT_CHARS) return { text, truncated: false };
  return { text: text.slice(0, MAX_EXTRACT_CHARS), truncated: true };
}

function openZip(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 22) throw new Error('不是有效的 ZIP 容器');
  const minPos = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) { eocd = i; break; }
    }
  }
  if (eocd < 0) throw new Error('不是有效的 ZIP 容器（找不到目录）');
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (totalEntries === 0xFFFF || cdOffset === 0xFFFFFFFF || cdSize === 0xFFFFFFFF) {
    throw new Error('暂不支持 ZIP64 格式的文档');
  }
  if (cdOffset + cdSize > buf.length || totalEntries > 20000) throw new Error('ZIP 目录损坏或文件数量异常');

  const entries = new Map();
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('ZIP 目录损坏');
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen + extraLen + commentLen > buf.length) throw new Error('ZIP 目录损坏');
    const nameBuf = buf.subarray(pos + 46, pos + 46 + nameLen);
    let name = nameBuf.toString('utf8');
    if (!(flags & 0x800)) {
      try { name = new TextDecoder('utf-8', { fatal: true }).decode(nameBuf); }
      catch (_) { name = nameBuf.toString('latin1'); }
    }
    const normalizedName = name.replace(/\\/g, '/');
    if (normalizedName && !normalizedName.endsWith('/')) {
      entries.set(normalizedName, { flags, method, compSize, uncompSize, localOffset });
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }

  let totalOutput = 0;
  function readBuffer(name) {
    const entry = entries.get(String(name || '').replace(/\\/g, '/'));
    if (!entry) return null;
    if (entry.flags & 0x1) throw new Error('文档已加密，无法读取');
    if (entry.method !== 0 && entry.method !== 8) throw new Error('不支持的 ZIP 压缩方式');
    if (entry.uncompSize > MAX_ZIP_ENTRY_BYTES) throw new Error('文档内部文件过大');
    const lp = entry.localOffset;
    if (lp + 30 > buf.length || buf.readUInt32LE(lp) !== 0x04034b50) throw new Error('ZIP 文件头损坏');
    const nameLen = buf.readUInt16LE(lp + 26);
    const extraLen = buf.readUInt16LE(lp + 28);
    const start = lp + 30 + nameLen + extraLen;
    const end = start + entry.compSize;
    if (end > buf.length) throw new Error('ZIP 数据不完整');
    let data;
    if (entry.method === 0) {
      data = buf.subarray(start, end);
    } else {
      try {
        data = zlib.inflateRawSync(buf.subarray(start, end), { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
      } catch (_) {
        throw new Error('文档内部压缩数据损坏或过大');
      }
    }
    totalOutput += data.length;
    if (totalOutput > MAX_ZIP_TOTAL_BYTES) throw new Error('文档解压内容过大');
    return data;
  }

  return {
    names: () => Array.from(entries.keys()),
    has: (name) => entries.has(String(name || '').replace(/\\/g, '/')),
    readBuffer,
    readText: (name) => {
      const data = readBuffer(name);
      return data ? data.toString('utf8') : null;
    },
  };
}

function resolveZipPath(baseDir, target) {
  const cleaned = String(target || '').replace(/\\/g, '/');
  if (!cleaned) return '';
  if (cleaned.startsWith('/')) return path.posix.normalize(cleaned.slice(1));
  return path.posix.normalize(path.posix.join(baseDir || '', cleaned));
}

function extractDocx(zip) {
  const xml = zip.readText('word/document.xml');
  if (!xml) throw new Error('不是有效的 Word 文档（缺少 word/document.xml）');
  let out = '';
  let inText = false;
  for (const tok of xmlTokens(xml)) {
    if (tok.type === 'open') {
      const loc = localName(tok.name);
      if (loc === 't' && !tok.selfClosing) inText = true;
      else if (loc === 'tab') out += '\t';
      else if (loc === 'br' || loc === 'cr') out += '\n';
    } else if (tok.type === 'close') {
      const loc = localName(tok.name);
      if (loc === 't') inText = false;
      else if (loc === 'p') out += '\n';
      else if (loc === 'tc') out += '\u0001';
      else if (loc === 'tr') out += '\u0002';
    } else if (tok.type === 'text' && inText) {
      out += tok.text;
    }
  }
  return out;
}

function parseSharedStrings(xml) {
  const list = [];
  let current = null;
  let inText = false;
  let phoneticDepth = 0;
  for (const tok of xmlTokens(xml)) {
    if (tok.type === 'open') {
      const loc = localName(tok.name);
      if (loc === 'si') {
        if (tok.selfClosing) list.push('');
        else current = '';
      } else if (loc === 'rPh') {
        phoneticDepth += 1;
      } else if (loc === 't' && current !== null && !tok.selfClosing && phoneticDepth === 0) {
        inText = true;
      }
    } else if (tok.type === 'close') {
      const loc = localName(tok.name);
      if (loc === 't') inText = false;
      else if (loc === 'rPh') phoneticDepth = Math.max(0, phoneticDepth - 1);
      else if (loc === 'si') {
        if (current !== null) list.push(current);
        current = null;
        inText = false;
      }
    } else if (tok.type === 'text' && current !== null && inText && phoneticDepth === 0) {
      current += tok.text;
    }
  }
  return list;
}

function parseWorkbookSheets(zip) {
  const workbook = zip.readText('xl/workbook.xml') || '';
  const relXml = zip.readText('xl/_rels/workbook.xml.rels') || '';
  const rels = new Map();
  for (const m of relXml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const attrs = parseAttrs(m[1]);
    if (attrs.Id && attrs.Target) rels.set(attrs.Id, attrs.Target);
  }
  const sheets = [];
  let idx = 0;
  for (const m of workbook.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    const attrs = parseAttrs(m[1]);
    const rid = attrs['r:id'] || getAttr(attrs, 'id');
    const target = rid ? rels.get(rid) : '';
    idx += 1;
    sheets.push({
      name: attrs.name || `Sheet${idx}`,
      path: target ? resolveZipPath('xl', target) : '',
    });
  }
  const worksheetNames = zip.names()
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n))
    .sort((a, b) => {
      const na = Number((a.match(/sheet(\d+)/i) || [])[1] || 0);
      const nb = Number((b.match(/sheet(\d+)/i) || [])[1] || 0);
      return na - nb;
    });
  if (!sheets.length) {
    worksheetNames.forEach((p, i) => sheets.push({ name: `Sheet${i + 1}`, path: p }));
  } else {
    const used = new Set(sheets.map((s) => s.path).filter((p) => p && zip.has(p)));
    let pos = 0;
    for (const sheet of sheets) {
      if (sheet.path && zip.has(sheet.path)) continue;
      while (pos < worksheetNames.length && used.has(worksheetNames[pos])) pos += 1;
      if (pos < worksheetNames.length) {
        sheet.path = worksheetNames[pos];
        used.add(sheet.path);
        pos += 1;
      } else {
        sheet.path = '';
      }
    }
  }
  return sheets.filter((s) => s.path && zip.has(s.path));
}

function columnIndexFromRef(ref) {
  const letters = (String(ref || '').match(/^[A-Za-z]+/) || [''])[0].toUpperCase();
  let n = 0;
  for (let i = 0; i < letters.length; i += 1) n = n * 26 + (letters.charCodeAt(i) - 64);
  return n > 0 ? n - 1 : -1;
}

function extractSheet(xml, sharedStrings, budget) {
  const lines = [];
  let chars = 0;
  let currentRow = null;
  let currentCell = null;
  let nextCol = 0;
  let inValue = false;
  let inInlineText = false;
  let stop = false;
  const MAX_COLUMNS = 100;

  function finishCell(cell) {
    if (!cell || !currentRow) return;
    const t = cell.type;
    let value = '';
    if (t === 's') {
      const idx = Number(cell.value);
      value = Number.isInteger(idx) && sharedStrings[idx] != null ? sharedStrings[idx] : '';
    } else if (t === 'inlineStr') {
      value = cell.inline;
    } else if (t === 'b') {
      value = cell.value === '1' ? 'TRUE' : (cell.value === '0' ? 'FALSE' : cell.value);
    } else if (t === 'str' || t === 'e') {
      value = cell.value;
    } else {
      value = cell.value || cell.inline;
    }
    if (value && cell.col >= 0 && cell.col < MAX_COLUMNS) currentRow.set(cell.col, String(value));
  }

  function finishRow(row) {
    if (!row || !row.size) return;
    let maxCol = -1;
    for (const col of row.keys()) if (col > maxCol) maxCol = col;
    if (maxCol < 0) return;
    const cells = [];
    for (let c = 0; c <= maxCol && c < MAX_COLUMNS; c += 1) {
      cells.push(String(row.get(c) || '').replace(/\r\n?/g, '\n'));
    }
    let line = cells.join('\t').replace(/[ \t]+$/g, '');
    if (!line) return;
    line += '\n';
    lines.push(line);
    chars += line.length;
    if (chars >= budget) stop = true;
  }

  for (const tok of xmlTokens(xml)) {
    if (stop) break;
    if (tok.type === 'open') {
      const loc = localName(tok.name);
      if (loc === 'row' && !tok.selfClosing) {
        currentRow = new Map();
        nextCol = 0;
      } else if (loc === 'c' && currentRow) {
        const ref = getAttr(tok.attrs, 'r');
        const parsedCol = ref ? columnIndexFromRef(ref) : -1;
        const col = parsedCol >= 0 ? parsedCol : nextCol;
        nextCol = col + 1;
        currentCell = {
          col,
          type: getAttr(tok.attrs, 't') || '',
          value: '',
          inline: '',
        };
        inValue = false;
        inInlineText = false;
        if (tok.selfClosing) {
          finishCell(currentCell);
          currentCell = null;
        }
      } else if (loc === 'v' && currentCell && !tok.selfClosing) {
        inValue = true;
      } else if (loc === 't' && currentCell && !tok.selfClosing) {
        inInlineText = true;
      }
    } else if (tok.type === 'close') {
      const loc = localName(tok.name);
      if (loc === 'v') {
        inValue = false;
      } else if (loc === 't') {
        inInlineText = false;
      } else if (loc === 'c' && currentCell) {
        finishCell(currentCell);
        currentCell = null;
        inValue = false;
        inInlineText = false;
      } else if (loc === 'row' && currentRow) {
        finishRow(currentRow);
        currentRow = null;
      }
    } else if (tok.type === 'text' && currentCell) {
      if (inValue) currentCell.value += tok.text;
      else if (inInlineText) currentCell.inline += tok.text;
    }
  }
  if (currentRow) finishRow(currentRow);
  return { text: lines.join(''), truncated: stop };
}

function extractXlsx(zip) {
  const sharedXml = zip.readText('xl/sharedStrings.xml');
  const shared = sharedXml ? parseSharedStrings(sharedXml) : [];
  const sheets = parseWorkbookSheets(zip);
  if (!sheets.length) throw new Error('不是有效的 Excel 文档（缺少工作表）');
  let out = '';
  let truncated = false;
  for (const sheet of sheets) {
    if (out.length >= MAX_EXTRACT_CHARS) { truncated = true; break; }
    const xml = zip.readText(sheet.path);
    if (!xml) continue;
    const budget = Math.max(1000, MAX_EXTRACT_CHARS - out.length);
    const result = extractSheet(xml, shared, budget);
    if (!result.text) continue;
    out += `\n[工作表：${sheet.name}]\n${result.text}`;
    if (result.truncated) { truncated = true; break; }
  }
  return { text: out, truncated };
}

function extractPptx(zip) {
  const slides = zip.names()
    .map((name) => {
      const m = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(name);
      return m ? { num: Number(m[1]), name } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.num - b.num);
  if (!slides.length) throw new Error('不是有效的 PowerPoint 文档（缺少幻灯片）');
  let out = '';
  for (const slide of slides) {
    if (out.length >= MAX_EXTRACT_CHARS) break;
    const xml = zip.readText(slide.name);
    if (!xml) continue;
    out += `\n[幻灯片 ${slide.num}]\n`;
    let inText = false;
    for (const tok of xmlTokens(xml)) {
      if (out.length >= MAX_EXTRACT_CHARS + 2000) break;
      if (tok.type === 'open') {
        const loc = localName(tok.name);
        if (loc === 't' && !tok.selfClosing) inText = true;
        else if (loc === 'tab') out += '\t';
        else if (loc === 'br') out += '\n';
      } else if (tok.type === 'close') {
        const loc = localName(tok.name);
        if (loc === 't') inText = false;
        else if (loc === 'p') out += '\n';
        else if (loc === 'tc') out += '\u0001';
        else if (loc === 'tr') out += '\u0002';
      } else if (tok.type === 'text' && inText) {
        out += tok.text;
      }
    }
  }
  return out;
}

function extractOdf(zip, ext) {
  const xml = zip.readText('content.xml');
  if (!xml) throw new Error('不是有效的 OpenDocument 文档（缺少 content.xml）');
  let out = '';
  let pageNo = 0;
  let sheetNo = 0;
  let cellRepeat = 1;
  for (const tok of xmlTokens(xml)) {
    if (out.length >= MAX_EXTRACT_CHARS + 50000) break;
    if (tok.type === 'open') {
      const raw = String(tok.name || '').toLowerCase();
      const loc = localName(raw);
      if (raw === 'text:s') {
        const count = Math.max(1, Math.min(50, Number(getAttr(tok.attrs, 'c')) || 1));
        out += ' '.repeat(count);
      } else if (raw === 'text:tab') {
        out += '\t';
      } else if (raw === 'text:line-break') {
        out += '\n';
      } else if (raw === 'draw:page') {
        pageNo += 1;
        const pageName = getAttr(tok.attrs, 'name');
        out += `\n[幻灯片 ${pageNo}${pageName ? `：${pageName}` : ''}]\n`;
      } else if (raw === 'table:table' && ext === '.ods') {
        sheetNo += 1;
        const sheetName = getAttr(tok.attrs, 'name') || `Sheet${sheetNo}`;
        out += `\n[工作表：${sheetName}]\n`;
      } else if (raw === 'table:table-cell' || raw === 'table:covered-table-cell') {
        cellRepeat = Math.max(1, Math.min(50, Number(getAttr(tok.attrs, 'number-columns-repeated')) || 1));
        if (tok.selfClosing) {
          out += '\u0001'.repeat(cellRepeat);
          cellRepeat = 1;
        }
      } else if (loc === 's' && raw.startsWith('text:')) {
        out += ' ';
      }
    } else if (tok.type === 'close') {
      const raw = String(tok.name || '').toLowerCase();
      if (raw === 'text:p' || raw === 'text:h') {
        out += '\n';
      } else if (raw === 'table:table-cell' || raw === 'table:covered-table-cell') {
        out += '\u0001'.repeat(cellRepeat);
        cellRepeat = 1;
      } else if (raw === 'table:table-row') {
        out += '\u0002';
      }
    } else if (tok.type === 'text') {
      out += tok.text;
    }
  }
  return out;
}

const RTF_SKIP_DESTINATIONS = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'objdata', 'themedata',
  'colorschememapping', 'latentstyles', 'datastore', 'filetbl', 'listtable',
  'listoverridetable', 'rsidtbl', 'generator', 'xmlnstbl', 'mmathPr',
  'header', 'headerl', 'headerr', 'headerf',
  'footer', 'footerl', 'footerr', 'footerf',
  'footnote', 'annotation', 'field', 'fldinst',
]);

function extractRtf(buf) {
  const source = buf.toString('latin1');
  let out = '';
  const stack = [];
  let skip = false;
  let uc = 1;
  let pendingSkip = 0;
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '{') {
      stack.push({ skip, uc });
      i += 1;
      if (source[i] === '\\' && source[i + 1] === '*') {
        skip = true;
        i += 2;
      }
      continue;
    }
    if (ch === '}') {
      const state = stack.pop();
      if (state) { skip = state.skip; uc = state.uc; }
      i += 1;
      continue;
    }
    if (ch === '\\') {
      i += 1;
      if (i >= source.length) break;
      const c = source[i];
      if (!/[A-Za-z]/.test(c)) {
        i += 1;
        if (c === "'") {
          const hex = source.slice(i, i + 2);
          if (/^[0-9a-fA-F]{2}$/.test(hex)) {
            i += 2;
            if (pendingSkip > 0) pendingSkip -= 1;
            else if (!skip) out += String.fromCharCode(parseInt(hex, 16));
          }
        } else if (c === '*') {
          skip = true;
        } else if (c === '\\' || c === '{' || c === '}') {
          if (pendingSkip > 0) pendingSkip -= 1;
          else if (!skip) out += c;
        } else if (c === '~') {
          if (!skip) out += '\u00a0';
        } else if (c === '\n' || c === '\r') {
          if (!skip) out += '\n';
        }
        continue;
      }
      let j = i;
      while (j < source.length && /[A-Za-z]/.test(source[j])) j += 1;
      const word = source.slice(i, j).toLowerCase();
      i = j;
      let sign = 1;
      if (source[i] === '-') { sign = -1; i += 1; }
      let numStr = '';
      while (i < source.length && /[0-9]/.test(source[i])) { numStr += source[i]; i += 1; }
      const num = numStr ? sign * parseInt(numStr, 10) : null;
      if (source[i] === ' ') i += 1;
      if (word === 'bin' && num !== null && num > 0) {
        i += num;
        continue;
      }
      if (word === 'uc' && num !== null) {
        uc = Math.max(0, num);
        continue;
      }
      if (RTF_SKIP_DESTINATIONS.has(word)) {
        skip = true;
        continue;
      }
      if (skip) continue;
      if (word === 'par' || word === 'line' || word === 'sect' || word === 'page') out += '\n';
      else if (word === 'tab') out += '\t';
      else if (word === 'emdash') out += '—';
      else if (word === 'endash') out += '–';
      else if (word === 'bullet') out += '•';
      else if (word === 'lquote') out += '‘';
      else if (word === 'rquote') out += '’';
      else if (word === 'ldblquote') out += '“';
      else if (word === 'rdblquote') out += '”';
      else if (word === 'u' && num !== null) {
        const code = num < 0 ? num + 65536 : num;
        if (code >= 0 && code <= 0x10FFFF) {
          try { out += String.fromCodePoint(code); } catch (_) { /* ignore invalid code point */ }
        }
        pendingSkip = uc;
      }
      continue;
    }
    if (ch === '\r' || ch === '\n') { i += 1; continue; }
    if (pendingSkip > 0) { pendingSkip -= 1; i += 1; continue; }
    if (!skip) out += ch;
    i += 1;
  }
  return out;
}

function extractDocumentText(filePath, ext) {
  const normalized = String(ext || path.extname(filePath) || '').toLowerCase();
  const label = documentTypeLabel(normalized);
  if (!DOCUMENT_EXTS.has(normalized)) throw new Error(`不支持的文档格式：${normalized || '未知'}`);
  let raw = '';
  let innerTruncated = false;
  if (normalized === '.rtf') {
    raw = extractRtf(fs.readFileSync(filePath));
  } else if (normalized === '.pdf') {
    const result = extractPdfText(fs.readFileSync(filePath));
    raw = result.text;
    innerTruncated = result.truncated;
  } else {
    const zip = openZip(filePath);
    if (normalized === '.docx' || normalized === '.docm') raw = extractDocx(zip);
    else if (normalized === '.xlsx' || normalized === '.xlsm') {
      const result = extractXlsx(zip);
      raw = result.text;
      innerTruncated = result.truncated;
    } else if (normalized === '.pptx' || normalized === '.pptm') raw = extractPptx(zip);
    else if (normalized === '.odt' || normalized === '.ods' || normalized === '.odp') raw = extractOdf(zip, normalized);
    else throw new Error(`不支持的文档格式：${normalized}`);
  }
  const capped = capText(raw);
  if (!capped.text) throw new Error('文档中没有可提取的文字内容');
  return { label, text: capped.text, truncated: capped.truncated || innerTruncated };
}

module.exports = {
  DOCUMENT_EXTS,
  MAX_EXTRACT_CHARS,
  documentTypeLabel,
  extractDocumentText,
  // 以下导出供测试与后续平台移植复用
  openZip,
  decodeXmlEntities,
  xmlTokens,
  extractDocx,
  extractXlsx,
  extractPptx,
  extractOdf,
  extractRtf,
};