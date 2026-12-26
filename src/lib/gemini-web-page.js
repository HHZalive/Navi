'use strict';

/**
 * Gemini 网页（gemini.google.com）浏览器传输。
 *
 * 官方 StreamGenerate 接口会对数据中心出口或非浏览器请求返回 429 人机验证，
 * 因此这里与 ChatGPT 网页类似：在独立登录分区内驱动官方页面自身的输入框、
 * 发送按钮和停止按钮，再读取官方页面渲染的 model-response-text 正文。
 */

const { BrowserWindow, session } = require('electron');
const { findWebModel } = require('./web-catalog');

const GEMINI_WEB_ORIGIN = 'https://gemini.google.com/app';

const GEMINI_STATE_SCRIPT = `(() => {
  const visible = (el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  const editorSelectors = [
    '.ql-editor[contenteditable="true"]',
    'rich-textarea .ql-editor[contenteditable="true"]',
    '[contenteditable="true"][role="textbox"]',
    'textarea[aria-label*="Gemini"]',
  ];
  let editor = null;
  for (const selector of editorSelectors) {
    for (const el of document.querySelectorAll(selector)) {
      if (visible(el)) { editor = el; break; }
    }
    if (editor) break;
  }
  const buttons = Array.from(document.querySelectorAll('button')).filter(visible);
  const labelOf = (el) => String(el.getAttribute('aria-label') || el.innerText || '').trim();
  const send = buttons.find((el) => /^(发送|提交|Send)$/i.test(labelOf(el)))
    || buttons.find((el) => /发送消息|Send message/i.test(labelOf(el)))
    || null;
  const stop = buttons.find((el) => /停止回答|停止生成|停止|Stop generating|Stop response|^Stop$/i.test(labelOf(el))) || null;
  const responseNodes = Array.from(document.querySelectorAll('structured-content-container.model-response-text, .model-response-text'))
    .filter(visible);
  let assistantCount = responseNodes.length;
  let text = '';
  if (assistantCount) {
    const last = responseNodes[assistantCount - 1];
    text = String(last.innerText || last.textContent || '').trim();
  } else {
    const legacy = Array.from(document.querySelectorAll('.response-container message-content .markdown')).filter(visible);
    assistantCount = legacy.length;
    if (assistantCount) text = String(legacy[assistantCount - 1].innerText || '').trim();
  }
  const main = document.querySelector('main');
  return {
    href: location.href,
    title: document.title || '',
    editor: Boolean(editor),
    editorText: editor ? String(editor.innerText || '').trim() : '',
    send: send ? {
      disabled: Boolean(send.disabled) || send.getAttribute('aria-disabled') === 'true',
      label: labelOf(send).slice(0, 80),
    } : null,
    stop: Boolean(stop),
    assistantCount,
    text,
    bodyTail: String(main && main.innerText || document.body && document.body.innerText || '').slice(-700),
  };
})()`;

const DISMISS_BLOCKERS_SCRIPT = `(() => {
  const visible = (el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  const labels = ['以后再说', '稍后再说', '稍后', '跳过', 'Not now', 'Maybe later', 'Skip'];
  const dialog = document.querySelector('#location-upsell-promo-dialog, mat-dialog-container [role="dialog"]');
  if (dialog) {
    for (const el of dialog.querySelectorAll('button')) {
      if (!visible(el) || el.disabled) continue;
      const text = String(el.innerText || el.getAttribute('aria-label') || '').trim();
      if (['关闭', '以后再说', '稍后再说', 'Not now', 'Close'].includes(text)) {
        el.click();
        return text;
      }
    }
  }
  for (const el of document.querySelectorAll('button, [role="button"]')) {
    if (!visible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
    const text = String(el.innerText || el.getAttribute('aria-label') || '').trim();
    if (labels.includes(text)) {
      el.click();
      return text;
    }
  }
  return '';
})()`;

const FOCUS_EDITOR_SCRIPT = `(() => {
  const visible = (el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  const selectors = [
    '.ql-editor[contenteditable="true"]',
    'rich-textarea .ql-editor[contenteditable="true"]',
    '[contenteditable="true"][role="textbox"]',
    'textarea[aria-label*="Gemini"]',
  ];
  for (const selector of selectors) {
    for (const el of document.querySelectorAll(selector)) {
      if (visible(el)) { el.focus(); return true; }
    }
  }
  return false;
})()`;

const CLICK_SEND_SCRIPT = `(() => {
  const visible = (el) => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  const labelOf = (el) => String(el.getAttribute('aria-label') || el.innerText || '').trim();
  const buttons = Array.from(document.querySelectorAll('button')).filter(visible);
  const send = buttons.find((el) => /^(发送|提交|Send)$/i.test(labelOf(el)))
    || buttons.find((el) => /发送消息|Send message/i.test(labelOf(el)));
  if (!send) return 'missing';
  if (send.disabled || send.getAttribute('aria-disabled') === 'true') return 'disabled';
  send.click();
  return 'clicked';
})()`;

const CLICK_STOP_SCRIPT = `(() => {
  const visible = (el) => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  const labelOf = (el) => String(el.getAttribute('aria-label') || el.innerText || '').trim();
  const stop = Array.from(document.querySelectorAll('button')).filter(visible)
    .find((el) => /停止回答|停止生成|停止|Stop generating|Stop response|^Stop$/i.test(labelOf(el)));
  if (!stop) return false;
  try { stop.click(); return true; } catch (_) { return false; }
})()`;

function abortError() {
  const err = new Error('任务已取消');
  err.name = 'AbortError';
  err.code = 'ABORTED';
  return err;
}

function isAbort(err, signal) {
  return Boolean((signal && signal.aborted) || (err && (err.name === 'AbortError' || err.code === 'ABORTED' || err.code === 'ABORT_ERR')));
}

function geminiPageError(message, status = 502, code = 'WEB_GEMINI_ERROR') {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(abortError()); return; }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function looksLikeLogin(state) {
  const href = String(state && state.href || '');
  const body = String(state && state.bodyTail || '');
  if (/accounts\.google\.com|\/ServiceLogin|\/signin/i.test(href)) return true;
  return /Sign in|Choose an account|选择账号/i.test(`${state && state.title || ''} ${body}`);
}

function looksLikeChallenge(state) {
  const body = String(state && state.bodyTail || '');
  const title = String(state && state.title || '');
  return /unusual traffic|异常流量|人机识别|verify you are human|just a moment|attention required/i.test(`${title} ${body}`);
}

class GeminiWebPage {
  constructor(options = {}) {
    this.partition = String(options.partition || 'persist:navi-web-gemini');
    this.getAppUrl = typeof options.getAppUrl === 'function' ? options.getAppUrl : () => GEMINI_WEB_ORIGIN;
    this.userAgent = String(options.userAgent || '');
    this.onError = typeof options.onError === 'function' ? options.onError : () => {};
    this.worker = null;
    this.busy = false;
  }

  _ensureWorker() {
    if (this.worker && !this.worker.isDestroyed()) return this.worker;
    const ses = session.fromPartition(this.partition);
    if (this.userAgent) {
      try { ses.setUserAgent(this.userAgent); } catch (_) { /* ignore */ }
    }
    const win = new BrowserWindow({
      width: 1280,
      height: 900,
      show: false,
      skipTaskbar: true,
      title: 'Navi · Gemini 网页会话',
      webPreferences: {
        partition: this.partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    try { win.setMenuBarVisibility(false); } catch (_) { /* ignore */ }
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => {
      if (this.worker === win) this.worker = null;
    });
    this.worker = win;
    return win;
  }

  _state() {
    if (!this.worker || this.worker.isDestroyed()) return Promise.resolve(null);
    return this.worker.webContents.executeJavaScript(GEMINI_STATE_SCRIPT, true).catch(() => null);
  }

  async _waitState(predicate, timeoutMs, signal, required = true) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      if (signal && signal.aborted) throw abortError();
      const state = await this._state();
      if (state) {
        last = state;
        if (looksLikeLogin(state)) {
          throw geminiPageError('Gemini 网页账号未登录或登录已失效，请在 Navi 设置中重新登录 Gemini。', 401, 'WEB_AUTH_REQUIRED');
        }
        if (predicate(state)) return state;
      }
      await delay(180, signal);
    }
    if (required) throw geminiPageError('Gemini 网页界面等待超时，请稍后重试；若网页要求登录或验证，请通过系统浏览器重新登录 Gemini 后重试。', 504, 'WEB_GEMINI_TIMEOUT');
    return last;
  }

  async _loadFresh(signal) {
    const win = this._ensureWorker();
    try {
      await win.loadURL(this.getAppUrl());
    } catch (err) {
      if (isAbort(err, signal)) throw abortError();
      const message = String(err && err.message || '');
      if (!/ERR_ABORTED/i.test(message)) {
        throw geminiPageError(`无法打开 Gemini 网页（${message || '网络错误'}），请检查网络或代理后重试。`, 502, 'WEB_GEMINI_NAVIGATE');
      }
    }
    try {
      await this._waitState((state) => state.editor, 45000, signal, true);
    } catch (err) {
      if (signal && signal.aborted) throw abortError();
      const state = await this._state();
      if (looksLikeChallenge(state)) {
        throw geminiPageError('Gemini 网页要求人机验证，请在 Navi 设置中通过系统浏览器重新登录 Gemini 网页账号后重试。', 403, 'WEB_GEMINI_CHALLENGE');
      }
      throw err;
    }
    await delay(500, signal);
    for (let i = 0; i < 3; i += 1) {
      const dismissed = await win.webContents.executeJavaScript(DISMISS_BLOCKERS_SCRIPT, true).catch(() => '');
      if (!dismissed) break;
      await delay(260, signal);
    }
    return this._waitState((state) => state.editor, 10000, signal, true);
  }

  async _interrupt() {
    if (!this.worker || this.worker.isDestroyed()) return;
    try { await this.worker.webContents.executeJavaScript(CLICK_STOP_SCRIPT, true); } catch (_) { /* ignore */ }
  }

  async chat(options = {}) {
    const model = findWebModel(options.model);
    if (!model || model.vendorId !== 'gemini') {
      throw geminiPageError(`不支持 Gemini 网页模型“${String(options.model || '')}”，请重新选择模型。`, 400, 'WEB_MODEL_UNSUPPORTED');
    }
    const prompt = String(options.prompt || '').trim();
    if (!prompt) throw geminiPageError('请求中没有可发送给 Gemini 网页模型的文字内容。', 400, 'WEB_EMPTY_PROMPT');
    if (this.busy) throw geminiPageError('上一条 Gemini 网页请求仍在处理中，请稍后再试。', 429, 'WEB_GEMINI_BUSY');
    this.busy = true;
    const signal = options.signal;
    try {
      const initial = await this._loadFresh(signal);
      if (looksLikeChallenge(initial)) {
        throw geminiPageError('Gemini 网页面显示了人机验证，请在 Navi 设置中通过系统浏览器重新登录 Gemini 网页账号后重试。', 403, 'WEB_GEMINI_CHALLENGE');
      }
      const before = { assistantCount: initial.assistantCount };
      await this.worker.webContents.executeJavaScript(DISMISS_BLOCKERS_SCRIPT, true).catch(() => '');
      const focused = await this.worker.webContents.executeJavaScript(FOCUS_EDITOR_SCRIPT, true).catch(() => false);
      if (!focused) throw geminiPageError('无法聚焦 Gemini 网页输入框，请稍后重试或通过系统浏览器重新登录后检查页面。', 502, 'WEB_GEMINI_COMPOSER');
      await this.worker.webContents.insertText(prompt);
      try {
        await this._waitState((state) => state.editor && state.editorText.length > 0, 12000, signal, true);
      } catch (err) {
        if (isAbort(err, signal)) throw err;
        throw geminiPageError('Gemini 网页输入框没有接收到文字，请稍后重试或通过系统浏览器重新登录后检查页面。', 502, 'WEB_GEMINI_COMPOSER');
      }
      await delay(180, signal);
      const clickResult = await this.worker.webContents.executeJavaScript(CLICK_SEND_SCRIPT, true).catch(() => 'missing');
      let started = await this._waitState(
        (state) => state.stop || state.assistantCount > before.assistantCount || (!state.editorText && state.editor),
        4500,
        signal,
        false,
      );
      if (!started || (!started.stop && started.assistantCount <= before.assistantCount && started.editorText)) {
        // Quill 编辑器在某些语言/IME 状态下不响应合成 click，用 Chromium 级 Enter 兜底。
        try { this.worker.webContents.focus(); } catch (_) { /* ignore */ }
        this.worker.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
        this.worker.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
        started = await this._waitState(
          (state) => state.stop || state.assistantCount > before.assistantCount || (!state.editorText && state.editor),
          8000,
          signal,
          false,
        );
      }
      if (!started || (!started.stop && started.assistantCount <= before.assistantCount && started.editorText)) {
        const state = await this._state();
        if (looksLikeChallenge(state)) throw geminiPageError('Gemini 网页要求人机验证，请在 Navi 设置中通过系统浏览器重新登录 Gemini 网页账号后重试。', 403, 'WEB_GEMINI_CHALLENGE');
        throw geminiPageError(`Gemini 网页没有开始回复（发送按钮：${clickResult}），可能页面结构变化、账号额度受限或需要验证；请通过系统浏览器重新登录后检查 Gemini 页面。`, 502, 'WEB_GEMINI_NOT_STARTED');
      }
      const deadline = Date.now() + 240000;
      let previousText = '';
      let candidateText = '';
      let stableTicks = 0;
      while (Date.now() < deadline) {
        if (signal && signal.aborted) throw abortError();
        await delay(220, signal);
        const state = await this._state();
        if (!state) continue;
        if (looksLikeChallenge(state)) {
          throw geminiPageError('Gemini 网页要求人机验证，请在 Navi 设置中通过系统浏览器重新登录 Gemini 网页账号后重试。', 403, 'WEB_GEMINI_CHALLENGE');
        }
        const text = String(state.text || '').trim();
        if (text && text !== previousText) {
          let delta = '';
          if (text.startsWith(previousText)) delta = text.slice(previousText.length);
          else if (!previousText) delta = text;
          if (delta && typeof options.onTextDelta === 'function') options.onTextDelta(delta);
          previousText = text;
        }
        const likelyFinished = Boolean(text) && !state.stop && state.assistantCount > before.assistantCount;
        if (likelyFinished) {
          if (text === candidateText) stableTicks += 1;
          else { candidateText = text; stableTicks = 0; }
          if (stableTicks >= 3) {
            return { text: previousText, reasoning: '', finishReason: 'stop', model: model.id, usage: null };
          }
        } else {
          candidateText = '';
          stableTicks = 0;
        }
        const tail = String(state.bodyTail || '');
        if (/达到上限|额度已用完|quota exceeded|rate limit|too many requests|已达用量/i.test(tail)) {
          throw geminiPageError('Gemini 网页额度请求受限或已用尽，请稍后再试，并在网页确认账号额度。', 429, 'WEB_RATE_LIMIT');
        }
      }
      throw geminiPageError('Gemini 网页回复超时，请稍后重试；若网页仍在显示停止按钮，可通过系统浏览器重新登录后检查状态。', 504, 'WEB_GEMINI_TIMEOUT');
    } catch (err) {
      if (!isAbort(err, signal)) {
        try { await this._interrupt(); } catch (_) { /* ignore */ }
      } else {
        await this._interrupt();
        throw abortError();
      }
      throw err;
    } finally {
      this.busy = false;
    }
  }

  dispose() {
    const win = this.worker;
    this.worker = null;
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch (_) { /* ignore */ }
    }
  }
}

module.exports = {
  GeminiWebPage,
  GEMINI_WEB_ORIGIN,
  GEMINI_STATE_SCRIPT,
  DISMISS_BLOCKERS_SCRIPT,
  FOCUS_EDITOR_SCRIPT,
  CLICK_SEND_SCRIPT,
  CLICK_STOP_SCRIPT,
};
