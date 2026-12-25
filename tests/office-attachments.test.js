'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const { extractDocumentText } = require('../src/lib/document-text');
const { inspectFiles, buildAttachmentPayload } = require('../src/lib/attachments');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const names = Object.keys(files);
  for (const name of names) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(files[name]) ? files[name] : Buffer.from(files[name], 'utf8');
    const compressed = zlib.deflateRawSync(raw);
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(names.length, 8);
  eocd.writeUInt16LE(names.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function makePdf(objects) {
  const chunks = [Buffer.from('%PDF-1.4\n', 'latin1')];
  for (const obj of objects) {
    if (obj.stream != null) {
      const raw = Buffer.isBuffer(obj.stream) ? obj.stream : Buffer.from(obj.stream, 'latin1');
      const compressed = zlib.deflateSync(raw);
      chunks.push(Buffer.from(`${obj.num} 0 obj\n<< ${obj.dict || ''} /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'));
      chunks.push(compressed);
      chunks.push(Buffer.from('\nendstream\nendobj\n', 'latin1'));
    } else {
      chunks.push(Buffer.from(`${obj.num} 0 obj\n${obj.dict || ''}\nendobj\n`, 'latin1'));
    }
  }
  chunks.push(Buffer.from('%%EOF\n', 'latin1'));
  return Buffer.concat(chunks);
}

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-office-test-'));
  try {
    // 1. DOCX：段落、表格单元格、XML 实体与中文。
    {
      const docx = path.join(dir, '测试文档.docx');
      fs.writeFileSync(docx, makeZip({
        'word/document.xml': '<?xml version="1.0" encoding="UTF-8"?>'
          + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
          + '<w:p><w:r><w:t>第一段</w:t></w:r></w:p>'
          + '<w:tbl><w:tr>'
          + '<w:tc><w:p><w:r><w:t>姓名</w:t></w:r></w:p></w:tc>'
          + '<w:tc><w:p><w:r><w:t>张三</w:t></w:r></w:p></w:tc>'
          + '</w:tr><w:tr>'
          + '<w:tc><w:p><w:r><w:t>分数</w:t></w:r></w:p></w:tc>'
          + '<w:tc><w:p><w:r><w:t>95</w:t></w:r></w:p></w:tc>'
          + '</w:tr></w:tbl>'
          + '<w:p><w:r><w:t>第二段 &amp; 结束</w:t></w:r></w:p>'
          + '</w:body></w:document>',
      }));
      const parsed = extractDocumentText(docx, '.docx');
      assert.strictEqual(parsed.label, 'Word 文档');
      assert(parsed.text.includes('第一段'));
      assert(parsed.text.includes('姓名\t张三'), `DOCX 表格应保留制表符：${parsed.text}`);
      assert(parsed.text.includes('分数\t95'));
      assert(parsed.text.includes('第二段 & 结束'));

      const inspected = inspectFiles([docx]);
      assert.strictEqual(inspected.attachments.length, 1);
      assert.strictEqual(inspected.attachments[0].kind, 'text');
      assert(inspected.attachments[0].previewText.includes('第一段'));

      const payload = await buildAttachmentPayload([docx]);
      assert.strictEqual(payload.files[0].kind, 'text');
      assert(payload.blocks.join('\n').includes('第一段'));
      assert(!payload.blocks.join('\n').includes('无法直接解析'));
      assert.strictEqual(payload.note, '');
    }

    // 2. XLSX：共享字符串、数字、行列表格与内联字符串。
    {
      const xlsx = path.join(dir, '成绩.xlsx');
      fs.writeFileSync(xlsx, makeZip({
        'xl/workbook.xml': '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
          + '<sheets><sheet name="成绩" sheetId="1" r:id="rId1"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships>'
          + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
          + '</Relationships>',
        'xl/sharedStrings.xml': '<sst><si><t>姓名</t></si><si><t>分数</t></si><si><r><t>张</t></r><r><t>三</t></r></si></sst>',
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData>'
          + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
          + '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>95</v></c></row>'
          + '<row r="3"><c r="A3" t="inlineStr"><is><t>备注 &amp; 说明</t></is></c></row>'
          + '</sheetData></worksheet>',
      }));
      const parsed = extractDocumentText(xlsx, '.xlsx');
      assert.strictEqual(parsed.label, 'Excel 表格');
      assert(parsed.text.includes('[工作表：成绩]'));
      assert(parsed.text.includes('姓名\t分数'));
      assert(parsed.text.includes('张三\t95'));
      assert(parsed.text.includes('备注 & 说明'));
    }

    // 3. PPTX：多张幻灯片与文本框。
    {
      const pptx = path.join(dir, '演示.pptx');
      fs.writeFileSync(pptx, makeZip({
        'ppt/slides/slide1.xml': '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>'
          + '<a:p><a:r><a:t>标题页</a:t></a:r></a:p>'
          + '<a:p><a:r><a:t>第一点</a:t></a:r></a:p>'
          + '</p:spTree></p:cSld></p:sld>',
        'ppt/slides/slide2.xml': '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>'
          + '<a:p><a:r><a:t>第二页内容</a:t></a:r></a:p>'
          + '</p:spTree></p:cSld></p:sld>',
      }));
      const parsed = extractDocumentText(pptx, '.pptx');
      assert(parsed.text.includes('[幻灯片 1]'));
      assert(parsed.text.includes('标题页'));
      assert(parsed.text.includes('第一点'));
      assert(parsed.text.includes('[幻灯片 2]'));
      assert(parsed.text.includes('第二页内容'));
    }

    // 4. ODT / ODS：OpenDocument 文本与表格。
    {
      const odt = path.join(dir, '说明.odt');
      fs.writeFileSync(odt, makeZip({
        'content.xml': '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
          + 'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
          + 'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:text>'
          + '<text:h>标题</text:h><text:p>正文 <text:span>内容</text:span></text:p>'
          + '<table:table><table:table-row>'
          + '<table:table-cell><text:p>单元格A</text:p></table:table-cell>'
          + '<table:table-cell><text:p>单元格B</text:p></table:table-cell>'
          + '</table:table-row></table:table>'
          + '</office:text></office:body></office:document-content>',
      }));
      const parsedOdt = extractDocumentText(odt, '.odt');
      assert(parsedOdt.text.includes('标题'));
      assert(parsedOdt.text.includes('正文 内容'));
      assert(parsedOdt.text.includes('单元格A\t单元格B'), `ODT 表格解析失败：${parsedOdt.text}`);

      const ods = path.join(dir, '库存.ods');
      fs.writeFileSync(ods, makeZip({
        'content.xml': '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
          + 'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
          + 'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:spreadsheet>'
          + '<table:table table:name="库存"><table:table-row>'
          + '<table:table-cell><text:p>物品</text:p></table:table-cell>'
          + '<table:table-cell><text:p>数量</text:p></table:table-cell>'
          + '<table:table-cell table:number-columns-repeated="1024"/>'
          + '</table:table-row><table:table-row>'
          + '<table:table-cell><text:p>苹果</text:p></table:table-cell>'
          + '<table:table-cell><text:p>3</text:p></table:table-cell>'
          + '</table:table-row></table:table>'
          + '</office:spreadsheet></office:body></office:document-content>',
      }));
      const parsedOds = extractDocumentText(ods, '.ods');
      assert(parsedOds.text.includes('[工作表：库存]'));
      assert(parsedOds.text.includes('物品\t数量'));
      assert(parsedOds.text.includes('苹果\t3'));
    }

    // 5. RTF：跳过字体表等控制目标，解码 Unicode 与段落。
    {
      const rtf = path.join(dir, '旧格式.rtf');
      fs.writeFileSync(rtf, '{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\f0 Hello \\u20320?\\u22909?\\par Second\\par}');
      const parsed = extractDocumentText(rtf, '.rtf');
      assert.strictEqual(parsed.text, 'Hello 你好\nSecond');
    }

    // 6. PDF：FlateDecode 内容流 + ToUnicode CMap（中文）与简单字面量字符串。
    {
      const cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'
        + '1 begincodespacerange\n<0001> <FFFF>\nendcodespacerange\n'
        + '4 beginbfchar\n<0001> <7B2C>\n<0002> <4E00>\n<0003> <4E8C>\n<0004> <7AE0>\nendbfchar\n'
        + 'endcmap\nend\nend\n';
      const pdf = path.join(dir, '中文.pdf');
      fs.writeFileSync(pdf, makePdf([
        { num: 1, dict: '<< /Type /Catalog /Pages 2 0 R >>' },
        { num: 2, dict: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
        { num: 3, dict: '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>' },
        { num: 4, dict: '<< /Type /Font /Subtype /Type0 /BaseFont /SimSun /Encoding /Identity-H /ToUnicode 6 0 R >>' },
        { num: 5, dict: '', stream: 'BT /F1 12 Tf 72 720 Td <00010002> Tj 0 -18 Td [<00030004>] TJ ET' },
        { num: 6, dict: '', stream: cmap },
      ]));
      const parsedPdf = extractDocumentText(pdf, '.pdf');
      assert.strictEqual(parsedPdf.label, 'PDF 文档');
      assert(parsedPdf.text.includes('第一'), `PDF 中文提取失败：${parsedPdf.text}`);
      assert(parsedPdf.text.includes('二章'));

      const simplePdf = path.join(dir, 'simple.pdf');
      fs.writeFileSync(simplePdf, makePdf([
        { num: 1, dict: '<< /Type /Catalog /Pages 2 0 R >>' },
        { num: 2, dict: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
        { num: 3, dict: '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>' },
        { num: 4, dict: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>' },
        { num: 5, dict: '', stream: 'BT /F1 12 Tf (Hello \\050PDF\\051) Tj ET' },
      ]));
      const parsedSimple = extractDocumentText(simplePdf, '.pdf');
      assert(parsedSimple.text.includes('Hello (PDF)'));

      const scanned = path.join(dir, '扫描件.pdf');
      fs.writeFileSync(scanned, makePdf([
        { num: 1, dict: '<< /Type /Catalog /Pages 2 0 R >>' },
        { num: 2, dict: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
        { num: 3, dict: '<< /Type /Page /Parent 2 0 R /Resources << >> /Contents 4 0 R >>' },
        { num: 4, dict: '', stream: 'BT ET' },
      ]));
      assert.throws(() => extractDocumentText(scanned, '.pdf'), /未能从 PDF 中提取到可读文字/);
      const scannedPayload = await buildAttachmentPayload([scanned]);
      assert(scannedPayload.note.includes('无法解析 PDF 文档'));
    }

    // 7. 损坏的文档应给出清晰错误，不把原始二进制内容交给模型。
    {
      const bad = path.join(dir, '损坏.docx');
      fs.writeFileSync(bad, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02]));
      const inspected = inspectFiles([bad]);
      assert.strictEqual(inspected.attachments.length, 0);
      assert(inspected.errors[0].includes('无法解析 Word 文档'));
      const payload = await buildAttachmentPayload([bad]);
      assert(payload.note.includes('无法解析 Word 文档'));
      assert(payload.blocks.join('\n').includes('解析失败'));
      assert.strictEqual(payload.files[0].kind, 'binary');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('office attachments ok');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});