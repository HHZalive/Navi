'use strict';

/**
 * Gemini 网页版（gemini.google.com）协议适配。
 * 登录 Cookie 由独立分区注入；每次从 /app 页面读取 SNlM0e / cfb2h / FdrFJe 后调用 StreamGenerate。
 */

const { randomUUID } = require('crypto');
const { findWebModel } = require('./web-catalog');

const GEMINI_WEB_ORIGIN = 'https://gemini.google.com';
const CHROME_MAJOR = process.versions.chrome ? String(process.versions.chrome).split('.')[0] : '131';
const USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`;

function abortError() {
  const err = new Error('任务已取消');
  err.name = 'AbortError';
  err.code = 'ABORTED';
  return err;
}

function isAbort(err, signal) {
  return Boolean((signal && signal.aborted) || (err && (err.name === 'AbortError' || err.code === 'ABORTED' || err.code === 'ABORT_ERR')));
}

function geminiError(message, status = 502, code = 'WEB_UPSTREAM') {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function authError() {
  return geminiError('Gemini 网页账号未登录或登录已失效，请在 Jimi 设置中重新登录 Gemini。', 401, 'WEB_AUTH_REQUIRED');
}

function extractFromHtml(name, html) {
  const match = new RegExp(`"${name}":"([^"]+)"`).exec(String(html || ''));
  return match ? match[1] : '';
}

function parseGeminiPage(html) {
  const text = String(html || '');
  const atValue = extractFromHtml('SNlM0e', text);
  const blValue = extractFromHtml('cfb2h', text);
  const fSid = extractFromHtml('FdrFJe', text);
  const locale = /<html[^>]*\slang="([^"]+)"/i.exec(text)?.[1] || 'en-US';
  let authUser = '0';
  const authMatch = /data-index=["'](\d+)["']/.exec(text);
  if (authMatch && Number(authMatch[1]) < 20) authUser = authMatch[1];
  return { atValue, blValue, fSid, locale, authUser };
}

function parseGeminiLine(line) {
  try {
    const clean = String(line || '').replace(/^\)\]\}'/, '').trim();
    if (!clean || !clean.startsWith('[')) return null;
    const root = JSON.parse(clean);
    if (!Array.isArray(root)) return null;
    for (const entry of root) {
      if (!Array.isArray(entry) || entry.length <= 2 || typeof entry[2] !== 'string') continue;
      let payload;
      try { payload = JSON.parse(entry[2]); } catch (_) { continue; }
      if (!Array.isArray(payload) || !Array.isArray(payload[4])) continue;
      const candidate = payload[4][0];
      if (!Array.isArray(candidate)) continue;
      let text = '';
      const textNode = candidate[1];
      if (Array.isArray(textNode) && typeof textNode[0] === 'string') text = textNode[0];
      let thoughts = '';
      const thoughtBucket = candidate[37];
      if (Array.isArray(thoughtBucket) && Array.isArray(thoughtBucket[0]) && typeof thoughtBucket[0][0] === 'string') thoughts = thoughtBucket[0][0];
      // 有些响应把 thoughts 放在候选节点内更深的位置；仅作为无可识别字段时的兜底。
      if (!thoughts && candidate.length > 37) {
        const extra = candidate[37];
        if (Array.isArray(extra) && typeof extra[0] === 'string') thoughts = extra[0];
      }
      return { text, thoughts };
    }
  } catch (_) { /* 非 JSON 行（长度前缀、心跳或 HTML） */ }
  return null;
}

function buildModelHeader(config, requestId, thinkingLevel) {
  const header = [];
  header[0] = 1;
  header[4] = config.modelHash;
  header[7] = true; // 临时对话：每次请求使用完整 prompt，不污染网页历史。
  header[8] = Array.isArray(config.capabilities) ? config.capabilities : [4, 5, 6, 8];
  header[11] = config.legacyMode !== undefined ? config.legacyMode : config.mode;
  header[14] = config.mode;
  header[15] = thinkingLevel;
  header[16] = requestId;
  return JSON.stringify(header);
}

function buildPayload(prompt, temporaryChat = true) {
  const requestPayload = [[prompt], null, ['', '', '']];
  if (temporaryChat) requestPayload[45] = true;
  return JSON.stringify([null, JSON.stringify(requestPayload)]);
}

class GeminiWebAdapter {
  constructor(options = {}) {
    this.origin = String(options.origin || GEMINI_WEB_ORIGIN).replace(/\/+$/, '');
    this.cookie = String(options.cookie || '');
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
  }

  _headers(extra = {}) {
    return {
      Accept: '*/*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'User-Agent': USER_AGENT,
      ...(this.cookie ? { Cookie: this.cookie } : {}),
      ...extra,
    };
  }

  async _fetch(url, options, signal) {
    try {
      return await this.fetchImpl(url, { ...options, signal });
    } catch (err) {
      if (isAbort(err, signal)) throw abortError();
      throw geminiError(`无法连接 Gemini 网页服务（${err && err.message ? err.message : '网络错误'}），请检查网络或代理后重试。`, 502, 'WEB_NETWORK');
    }
  }

  async _pageContext(signal) {
    const res = await this._fetch(`${this.origin}/app`, {
      method: 'GET',
      headers: this._headers({ Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' }),
    }, signal);
    if (res.status === 401 || res.status === 403) throw authError();
    if (!res.ok) throw geminiError(`读取 Gemini 网页参数失败（HTTP ${res.status}），请稍后重试或重新登录。`, 502, 'WEB_GEMINI_PAGE');
    const html = await res.text();
    const parsed = parseGeminiPage(html);
    if (!parsed.atValue || !parsed.blValue || !parsed.fSid) {
      if (/accounts\.google\.com|Sign in|登录以继续|服务条款|before you continue/i.test(html)) throw authError();
      throw geminiError('Gemini 网页没有返回可用的会话参数，请重新登录 Gemini 或稍后重试。', 401, 'WEB_AUTH_REQUIRED');
    }
    return parsed;
  }

  async chat(options = {}) {
    const model = findWebModel(options.model);
    if (!model || model.vendorId !== 'gemini') {
      throw geminiError(`不支持 Gemini 网页模型“${String(options.model || '')}”，请重新选择模型。`, 400, 'WEB_MODEL_UNSUPPORTED');
    }
    const prompt = String(options.prompt || '').trim();
    if (!prompt) throw geminiError('请求中没有可发送给 Gemini 网页模型的文字内容。', 400, 'WEB_EMPTY_PROMPT');
    if (!this.cookie) throw authError();
    const signal = options.signal;
    const context = await this._pageContext(signal);
    const requestId = randomUUID().toUpperCase();
    const effort = String(options.reasoningEffort || '').toLowerCase();
    const nativeThinking = effort === 'medium' || effort === 'high' ? 2 : 1;
    const fReq = buildPayload(prompt, true);
    const query = new URLSearchParams({
      bl: context.blValue,
      'f.sid': context.fSid,
      hl: context.locale || 'en-US',
      _reqid: String(Math.floor(Math.random() * 900000) + 100000),
      rt: 'c',
    });
    const endpoint = `${this.origin}${context.authUser !== '0' ? `/u/${context.authUser}` : ''}/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?${query.toString()}`;
    const headers = this._headers({
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      Origin: this.origin,
      Referer: `${this.origin}/`,
      'X-Same-Domain': '1',
      'x-goog-ext-525001261-jspb': buildModelHeader(model, requestId, nativeThinking),
      'x-goog-ext-525005358-jspb': JSON.stringify([requestId, 1]),
      'x-goog-ext-73010989-jspb': '[0]',
      'x-goog-ext-73010990-jspb': '[0,0,0]',
      ...(context.authUser !== '0' ? { 'X-Goog-AuthUser': context.authUser } : {}),
    });
    const res = await this._fetch(endpoint, {
      method: 'POST',
      headers,
      body: new URLSearchParams({ at: context.atValue, 'f.req': fReq }).toString(),
    }, signal);
    if (res.status === 401 || res.status === 403) throw authError();
    if (res.status === 429) throw geminiError('Gemini 网页额度请求受限或已用尽，请稍后再试，并在网页确认账号额度。', 429, 'WEB_RATE_LIMIT');
    if (!res.ok) throw geminiError(`Gemini 网页接口返回错误（HTTP ${res.status}），请稍后重试。`, 502, 'WEB_GEMINI_HTTP');
    if (!res.body) throw geminiError('Gemini 网页接口没有返回内容，请稍后重试。', 502, 'WEB_GEMINI_EMPTY');

    let previousText = '';
    let previousThoughts = '';
    let finalResult = null;
    let buffer = '';
    let rawSample = '';
    let first = true;
    const decoder = new TextDecoder('utf-8');
    const reader = res.body.getReader();
    const consumeLine = (line) => {
      const parsed = parseGeminiLine(line);
      if (!parsed) return;
      finalResult = parsed;
      const text = String(parsed.text || '');
      const thoughts = String(parsed.thoughts || '');
      if (text !== previousText) {
        let delta = '';
        if (text.startsWith(previousText)) delta = text.slice(previousText.length);
        else if (!previousText) delta = text;
        if (delta && typeof options.onTextDelta === 'function') options.onTextDelta(delta);
        previousText = text;
      }
      if (thoughts && thoughts !== previousThoughts) {
        let delta = '';
        if (thoughts.startsWith(previousThoughts)) delta = thoughts.slice(previousThoughts.length);
        else if (!previousThoughts) delta = thoughts;
        if (delta && typeof options.onReasoningDelta === 'function') options.onReasoningDelta(delta);
        previousThoughts = thoughts;
      }
    };
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        if (first) {
          first = false;
          if (/<!DOCTYPE html>|<html/i.test(chunk)) {
            if (/accounts\.google\.com|Sign in|登录/i.test(chunk)) throw authError();
            throw geminiError('Gemini 网页返回了 HTML 页面而不是对话流，请在登录窗口打开 Gemini 完成验证后重试。', 502, 'WEB_GEMINI_HTML');
          }
        }
        if (rawSample.length < 800) rawSample += chunk.slice(0, 800 - rawSample.length);
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf('\n')) !== -1) {
          consumeLine(buffer.slice(0, idx));
          buffer = buffer.slice(idx + 1);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) consumeLine(buffer);
    } catch (err) {
      if (isAbort(err, signal) || (err && (err.code === 'WEB_AUTH_REQUIRED' || err.code === 'WEB_GEMINI_HTML'))) throw err;
      throw geminiError(`读取 Gemini 网页回复时网络中断（${err && err.message ? err.message : '未知错误'}）。`, 502, 'WEB_GEMINI_STREAM');
    } finally {
      try { await reader.cancel(); } catch (_) { /* ignore */ }
    }
    if (signal && signal.aborted) throw abortError();
    if (!finalResult) {
      if (/rate limit|too many requests|resource_exhausted|429/i.test(rawSample)) {
        throw geminiError('Gemini 网页额度请求受限或已用尽，请稍后再试，并在网页确认账号额度。', 429, 'WEB_RATE_LIMIT');
      }
      if (/accounts\.google\.com|Sign in|登录/i.test(rawSample)) throw authError();
      throw geminiError('Gemini 网页没有返回可解析的对话内容，请稍后重试；若网页要求验证，请重新打开登录窗口。', 502, 'WEB_EMPTY_RESPONSE');
    }
    if (!finalResult.text.trim() && !finalResult.thoughts.trim()) {
      throw geminiError('Gemini 网页账号返回了空回复，请稍后重试。', 502, 'WEB_EMPTY_RESPONSE');
    }
    return {
      text: finalResult.text,
      reasoning: finalResult.thoughts,
      finishReason: 'stop',
      model: model.id,
      usage: null,
    };
  }
}

module.exports = {
  GeminiWebAdapter,
  GEMINI_WEB_ORIGIN,
  parseGeminiPage,
  parseGeminiLine,
  buildModelHeader,
  buildPayload,
};
