'use strict';

/**
 * 助手图片发送辅助：
 * - 解析助手回复中的本地 / data URL Markdown 图片并转成可直接显示的图片消息
 * - 提供 navi_send_image 工具定义与本地图片读取
 * - 从隐藏的网页会话（ChatGPT / Gemini）中抓取本次新出现的生成图片
 * 说明：这里不修改网页反代的协议与登录逻辑，只处理最终展示给用户的图片。
 */

const fs = require('fs');
const path = require('path');
const { imageToDataUrl } = require('./attachments');

const MAX_SENT_IMAGES = 4;
const MAX_SENT_IMAGE_BYTES = 24 * 1024 * 1024;
const MAX_DATA_URL_CHARS = 12 * 1024 * 1024;
const MAX_IMAGE_EDGE = 1600;

const SEND_IMAGE_TOOL = {
  type: 'function',
  function: {
    name: 'navi_send_image',
    description: '把一张本机图片文件直接发送给用户，在 Navi 聊天界面里显示出来。需要先把图片保存到本机磁盘，再传入图片的绝对路径；不要只在正文里写图片路径。',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '图片文件的绝对路径，例如 C:\\Users\\Administrator\\Desktop\\cat.png',
        },
        caption: {
          type: 'string',
          description: '可选，随图片一起显示的一句简短说明。',
        },
      },
      required: ['path'],
    },
  },
};

function fileUrlToPath(fileUrl) {
  try {
    const parsed = new URL(String(fileUrl));
    if (parsed.protocol !== 'file:') return '';
    let pathname = decodeURIComponent(parsed.pathname || '');
    if (/^\/[A-Za-z]:/.test(pathname)) pathname = pathname.slice(1);
    return pathname;
  } catch (_) {
    return '';
  }
}

function decodeDataUrlImage(dataUrl, alt) {
  const raw = String(dataUrl || '').trim();
  const match = /^data:image\/(png|jpe?g|webp|gif|bmp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw);
  if (!match) return null;
  const base64 = match[2].replace(/\s+/g, '');
  if (!base64 || base64.length > MAX_DATA_URL_CHARS || base64.length % 4 !== 0) return null;
  const mime = match[1].toLowerCase() === 'jpg' ? 'jpeg' : match[1].toLowerCase();
  return {
    name: String(alt || '图片').trim().slice(0, 80) || '图片',
    dataUrl: `data:image/${mime};base64,${base64}`,
  };
}

function loadImagePayload(rawPath, options = {}) {
  const { nativeImage, permission, isPathWithinDir, caption = '', maxEdge = MAX_IMAGE_EDGE } = options;
  let target = String(rawPath == null ? '' : rawPath).trim().replace(/^"+|"+$/g, '');
  if (!target) return { ok: false, error: '缺少图片路径。请传入图片文件的绝对路径。' };
  if (/^file:\/\//i.test(target)) target = fileUrlToPath(target);
  if (!target || !path.isAbsolute(target)) {
    return { ok: false, error: '请提供图片的绝对路径（例如 C:\\Users\\Administrator\\Desktop\\pic.png）。' };
  }
  if (permission && permission.mode === 'chat') {
    return { ok: false, error: '当前权限为“仅限聊天”，不能读取或发送本地图片。' };
  }
  if (permission && permission.mode === 'restricted' && typeof isPathWithinDir === 'function') {
    if (!permission.allowedDirectory || !isPathWithinDir(target, permission.allowedDirectory)) {
      return { ok: false, error: `当前权限为“限制区域”，只能发送 ${permission.allowedDirectory || '限制文件夹'} 内的图片。` };
    }
  }
  let stat;
  try { stat = fs.statSync(target); } catch (_) { return { ok: false, error: `找不到图片文件：${path.basename(target)}` }; }
  if (!stat.isFile()) return { ok: false, error: `不是图片文件：${path.basename(target)}` };
  if (stat.size > MAX_SENT_IMAGE_BYTES) return { ok: false, error: `图片超过 ${Math.round(MAX_SENT_IMAGE_BYTES / 1024 / 1024)} MB 上限：${path.basename(target)}` };
  const image = imageToDataUrl(target, nativeImage, { maxEdge });
  if (!image || !image.dataUrl) {
    return { ok: false, error: `无法读取图片：${path.basename(target)}（支持 PNG、JPG、WebP、GIF、BMP）` };
  }
  return {
    ok: true,
    image: {
      name: path.basename(target),
      dataUrl: image.dataUrl,
      width: image.width,
      height: image.height,
      caption: String(caption || '').trim().slice(0, 200),
    },
  };
}

/**
 * 把正文里能读到的 Markdown 图片（本地路径或 data URL）转成图片消息，
 * 其余内容原样保留；代码块内的示例不会被处理。
 */
function collectMarkdownImages(text, options = {}) {
  const source = String(text == null ? '' : text);
  const images = [];
  if (!source || !options || !options.nativeImage) return { text: source, images };
  const maxImages = Math.max(0, Number.isInteger(options.maxImages) ? options.maxImages : MAX_SENT_IMAGES);
  if (!maxImages) return { text: source, images };

  const parts = source.split(/(```[\s\S]*?```|`[^`\n]*`)/g);
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part || part.startsWith('```') || (part.startsWith('`') && part.endsWith('`') && part.length >= 2)) continue;
    parts[i] = part.replace(/!\[([^\]\n]*)\]\(([^)\n]+)\)/g, (match, rawAlt, rawTarget) => {
      if (images.length >= maxImages) return match;
      const alt = String(rawAlt || '').trim();
      let target = String(rawTarget || '').trim();
      if (/^<.*>$/.test(target)) target = target.slice(1, -1).trim();
      const titleMatch = target.match(/^(.+?)\s+["'][^"']*["']$/);
      if (titleMatch) target = titleMatch[1].trim();

      if (/^data:image\//i.test(target)) {
        const payload = decodeDataUrlImage(target, alt);
        if (!payload) return match;
        if (!images.some((img) => img.dataUrl === payload.dataUrl)) images.push(payload);
        return alt || '';
      }
      const looksLocal = /^(?:file:\/\/|[A-Za-z]:[\\/]|\/)/i.test(target);
      if (!looksLocal) return match;
      const loaded = loadImagePayload(target, {
        nativeImage: options.nativeImage,
        permission: options.permission,
        isPathWithinDir: options.isPathWithinDir,
      });
      if (!loaded.ok) return match;
      if (!images.some((img) => img.dataUrl === loaded.image.dataUrl)) images.push(loaded.image);
      return alt || path.basename(loaded.image.name);
    });
  }
  return { text: parts.join(''), images };
}

/* --------------------- 隐藏网页会话里的生成图片抓取 --------------------- */

const PAGE_IMAGE_LIST_SCRIPT = `(() => {
  const abs = (u) => { try { return new URL(u, location.href).href; } catch (_) { return String(u || ''); } };
  const visible = (el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  const out = [];
  const seen = new Set();
  for (const el of document.querySelectorAll('main img, [data-message-author-role="assistant"] img, .markdown img')) {
    if (!visible(el)) continue;
    const rect = el.getBoundingClientRect();
    const nw = Number(el.naturalWidth || 0);
    const nh = Number(el.naturalHeight || 0);
    const w = Math.max(nw, rect.width || 0);
    const h = Math.max(nh, rect.height || 0);
    if (w < 96 || h < 96) continue;
    const raw = String(el.currentSrc || el.src || '');
    if (!raw || /^data:image\\/svg/i.test(raw)) continue;
    const alt = String(el.alt || el.getAttribute('aria-label') || '').trim().slice(0, 120);
    if (/avatar|profile|emoji|icon|qrcode/i.test(alt + ' ' + String(el.className || ''))) continue;
    const src = abs(raw);
    if (!src || seen.has(src)) continue;
    seen.add(src);
    out.push({ src, raw, alt, width: Math.round(w), height: Math.round(h), complete: Boolean(el.complete), naturalWidth: nw, naturalHeight: nh });
  }
  return out;
})()`;

function blobToDataUrlScript(src) {
  return `(async () => {
    const src = ${JSON.stringify(String(src || ''))};
    try {
      const res = await fetch(src);
      const blob = await res.blob();
      return await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result || ''));
        fr.onerror = () => reject(new Error('read blob failed'));
        fr.readAsDataURL(blob);
      });
    } catch (_) {}
    try {
      const img = Array.from(document.images || []).find((el) => String(el.currentSrc || el.src || '') === src);
      if (!img || !img.naturalWidth || !img.naturalHeight) return '';
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0);
      return canvas.toDataURL('image/png');
    } catch (_) {
      return '';
    }
  })()`;
}

function nativeImageToDataUrl(img, options = {}) {
  try {
    if (!img || img.isEmpty()) return null;
    const size = img.getSize();
    const maxEdge = Number(options.maxEdge) || MAX_IMAGE_EDGE;
    let out = img;
    if (size.width > maxEdge || size.height > maxEdge) {
      const scale = Math.min(maxEdge / size.width, maxEdge / size.height);
      out = img.resize({
        width: Math.max(1, Math.round(size.width * scale)),
        height: Math.max(1, Math.round(size.height * scale)),
        quality: 'good',
      });
    }
    const png = out.toPNG();
    let data = png;
    let mime = 'image/png';
    if (png.length > 1900 * 1024) {
      const jpeg = out.toJPEG(85);
      if (jpeg && jpeg.length && jpeg.length < png.length) {
        data = jpeg;
        mime = 'image/jpeg';
      }
    }
    if (!data || !data.length) return null;
    return {
      dataUrl: `data:${mime};base64,${data.toString('base64')}`,
      width: size.width,
      height: size.height,
    };
  } catch (_) {
    return null;
  }
}

async function listPageImages(worker) {
  if (!worker || worker.isDestroyed()) return [];
  try {
    const list = await worker.webContents.executeJavaScript(PAGE_IMAGE_LIST_SCRIPT, true);
    return Array.isArray(list) ? list : [];
  } catch (_) {
    return [];
  }
}

function promptLooksImageRelated(prompt) {
  const text = String(prompt || '');
  return /(生图|画一|画个|画张|绘制|绘图|插画|海报|logo|标志|表情包|生成.{0,12}(图|图片|图像|插画|海报)|做.{0,10}(图|图片|插画|海报)|draw\b|generate.{0,24}(image|picture|illustration|art)|image of|picture of|create.{0,20}(image|illustration))/i.test(text);
}

async function imageSrcToPayload(item, options = {}) {
  const { worker, session, nativeImage } = options;
  const src = String(item && item.src || '');
  const alt = String(item && item.alt || '').trim();
  if (!src) return null;
  if (/^data:image\//i.test(src)) {
    const payload = decodeDataUrlImage(src, alt || '生成的图片');
    if (!payload) return null;
    payload.width = item.width || 0;
    payload.height = item.height || 0;
    return payload;
  }
  if (/^blob:/i.test(src)) {
    if (!worker || worker.isDestroyed()) return null;
    try {
      const dataUrl = await worker.webContents.executeJavaScript(blobToDataUrlScript(src), true);
      const payload = decodeDataUrlImage(dataUrl, alt || '生成的图片');
      if (payload) {
        payload.width = item.width || 0;
        payload.height = item.height || 0;
      }
      return payload;
    } catch (_) {
      return null;
    }
  }
  if (/^https?:\/\//i.test(src)) {
    if (!session || !nativeImage) return null;
    try {
      const res = await session.fetch(src, { redirect: 'follow' });
      if (!res || !res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length || buf.length > MAX_SENT_IMAGE_BYTES) return null;
      const img = nativeImage.createFromBuffer(buf);
      const converted = nativeImageToDataUrl(img, { maxEdge: MAX_IMAGE_EDGE });
      if (!converted) return null;
      return {
        name: alt || '生成的图片',
        dataUrl: converted.dataUrl,
        width: converted.width || item.width || 0,
        height: converted.height || item.height || 0,
      };
    } catch (_) {
      return null;
    }
  }
  return null;
}

/**
 * 在隐藏网页会话完成一次回复后，抓取本次新出现的图片（例如 ChatGPT / Gemini 生成的图）。
 * options: { worker, partition, session, nativeImage, beforeSrcs:Set, prompt, maxImages }
 */
async function collectNewPageImages(options = {}) {
  const { worker, partition, session, nativeImage, beforeSrcs, prompt } = options;
  if (!worker || worker.isDestroyed()) return [];
  const before = beforeSrcs instanceof Set ? beforeSrcs : new Set(Array.isArray(beforeSrcs) ? beforeSrcs : []);
  const maxImages = Math.max(0, Number.isInteger(options.maxImages) ? options.maxImages : MAX_SENT_IMAGES);
  if (!maxImages) return [];
  const wantsImages = promptLooksImageRelated(prompt);
  const deadline = Date.now() + (wantsImages ? 5000 : 900);
  let candidates = [];
  while (true) {
    const list = await listPageImages(worker);
    candidates = list.filter((item) => item && item.src && !before.has(item.src));
    if (candidates.length && candidates.some((item) => item.complete && item.naturalWidth > 0)) break;
    if (!wantsImages && !candidates.length) break;
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!candidates.length) return [];
  const ses = session && partition ? session.fromPartition(partition) : null;
  const out = [];
  for (const item of candidates) {
    if (out.length >= maxImages) break;
    const payload = await imageSrcToPayload(item, { worker, session: ses, nativeImage });
    if (!payload || !payload.dataUrl) continue;
    if (out.some((img) => img.dataUrl === payload.dataUrl)) continue;
    out.push(payload);
  }
  return out;
}

module.exports = {
  SEND_IMAGE_TOOL,
  MAX_SENT_IMAGES,
  MAX_IMAGE_EDGE,
  loadImagePayload,
  decodeDataUrlImage,
  collectMarkdownImages,
  listPageImages,
  collectNewPageImages,
  nativeImageToDataUrl,
  promptLooksImageRelated,
  PAGE_IMAGE_LIST_SCRIPT,
};