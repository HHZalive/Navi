'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  SEND_IMAGE_TOOL,
  loadImagePayload,
  decodeDataUrlImage,
  collectMarkdownImages,
  collectNewPageImages,
  promptLooksImageRelated,
  PAGE_IMAGE_LIST_SCRIPT,
} = require('../src/lib/assistant-images');

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeMockNativeImage() {
  return {
    createFromPath: (filePath) => {
      if (!fs.existsSync(filePath)) return { isEmpty: () => true };
      return makeMockImage();
    },
    createFromBuffer: (buf) => {
      if (!buf || !buf.length) return { isEmpty: () => true };
      return makeMockImage();
    },
  };
}

function makeMockImage() {
  return {
    isEmpty: () => false,
    getSize: () => ({ width: 320, height: 240 }),
    resize() { return this; },
    toPNG: () => Buffer.from(TINY_PNG_BASE64, 'base64'),
    toJPEG: () => Buffer.from(TINY_PNG_BASE64, 'base64'),
    toDataURL: () => `data:image/png;base64,${TINY_PNG_BASE64}`,
  };
}

(async () => {
  console.log('■ 助手图片发送辅助');

  assert.strictEqual(SEND_IMAGE_TOOL.function.name, 'navi_send_image');
  assert.deepStrictEqual(SEND_IMAGE_TOOL.function.parameters.required, ['path']);
  console.log('  ✓ navi_send_image 工具定义');

  const decoded = decodeDataUrlImage(`data:image/png;base64,${TINY_PNG_BASE64}`, '测试');
  assert(decoded && decoded.dataUrl.startsWith('data:image/png;base64,') && decoded.name === '测试');
  assert.strictEqual(decodeDataUrlImage('data:text/plain;base64,SGVsbG8=', 'x'), null);
  assert.strictEqual(decodeDataUrlImage('data:image/png;base64,not-valid', 'x'), null);
  console.log('  ✓ data URL 图片校验');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-image-test-'));
  try {
    const imgPath = path.join(tmpDir, 'sample.png');
    fs.writeFileSync(imgPath, Buffer.from(TINY_PNG_BASE64, 'base64'));
    const nativeImage = makeMockNativeImage();

    const loaded = loadImagePayload(imgPath, { nativeImage, permission: { mode: 'full' }, caption: '说明' });
    assert(loaded.ok && loaded.image.name === 'sample.png' && loaded.image.caption === '说明');

    const blockedChat = loadImagePayload(imgPath, { nativeImage, permission: { mode: 'chat' } });
    assert(!blockedChat.ok && /仅限聊天/.test(blockedChat.error));

    const blockedRestricted = loadImagePayload(imgPath, {
      nativeImage,
      permission: { mode: 'restricted', allowedDirectory: path.join(tmpDir, 'allowed') },
      isPathWithinDir: () => false,
    });
    assert(!blockedRestricted.ok && /限制区域/.test(blockedRestricted.error));

    const missing = loadImagePayload(path.join(tmpDir, 'missing.png'), { nativeImage, permission: { mode: 'full' } });
    assert(!missing.ok && /找不到图片/.test(missing.error));

    const dataImageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mPgAAAAAgABSK+kcQAAAABJRU5ErkJggg==';
    const markdown = [
      '这是生成的图片：',
      `![一只猫](${imgPath})`,
      '',
      `![数据图](data:image/png;base64,${dataImageBase64})`,
      '',
      '```md',
      `![代码块不处理](${imgPath})`,
      '```',
    ].join('\n');
    const collected = collectMarkdownImages(markdown, { nativeImage, permission: { mode: 'full' } });
    assert.strictEqual(collected.images.length, 2);
    assert(collected.text.includes('一只猫') && collected.text.includes('数据图'));
    assert(collected.text.includes(`![代码块不处理](${imgPath})`), '代码块中的 Markdown 图片不应被转换');

    const restrictedMarkdown = collectMarkdownImages(`![外面](${imgPath})`, {
      nativeImage,
      permission: { mode: 'restricted', allowedDirectory: path.join(tmpDir, 'allowed') },
      isPathWithinDir: () => false,
    });
    assert.strictEqual(restrictedMarkdown.images.length, 0);
    assert(restrictedMarkdown.text.includes('![外面]'), '区域外图片保持原文，不读取文件');

    assert.strictEqual(promptLooksImageRelated('帮我画一只猫'), true);
    assert.strictEqual(promptLooksImageRelated('generate an image of a cat'), true);
    assert.strictEqual(promptLooksImageRelated('总结一下这段话'), false);

    let listCalls = 0;
    const worker = {
      isDestroyed: () => false,
      webContents: {
        executeJavaScript: async (script) => {
          if (script === PAGE_IMAGE_LIST_SCRIPT) {
            listCalls += 1;
            return [
              { src: 'https://chatgpt.com/old-avatar.png', alt: '', width: 200, height: 200, complete: true, naturalWidth: 200 },
              { src: 'blob:https://chatgpt.com/new-image', alt: '生成的猫', width: 512, height: 512, complete: true, naturalWidth: 512 },
            ];
          }
          if (String(script).includes('readAsDataURL')) {
            return `data:image/png;base64,${TINY_PNG_BASE64}`;
          }
          return '';
        },
      },
    };
    const session = { fromPartition: () => ({ fetch: async () => ({ ok: false }) }) };
    const captured = await collectNewPageImages({
      worker,
      session,
      nativeImage,
      beforeSrcs: new Set(['https://chatgpt.com/old-avatar.png']),
      prompt: '帮我生成一张图片',
    });
    assert(listCalls >= 1);
    assert.strictEqual(captured.length, 1);
    assert.strictEqual(captured[0].name, '生成的猫');
    assert(captured[0].dataUrl.startsWith('data:image/png;base64,'));
    console.log('  ✓ 本地图片读取、权限校验、Markdown 图片转换与隐藏网页新图片抓取');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('\n全部助手图片测试通过。');
})().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});