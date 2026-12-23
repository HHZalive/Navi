'use strict';

/**
 * ChatGPT 网页（chatgpt.com）浏览器传输。
 *
 * ChatGPT 的 /f/conversation 需要由官方页面自身的 Sentinel / Turnstile /
 * 设备校验流程签发请求，因此这里不伪造私有协议，而是在独立登录分区内驱动
 * 官方网页的第一方输入框与发送按钮，再读取官方页面渲染的助手正文。
 */

const { BrowserWindow, session } = require('electron');
const { findWebModel } = require('./web-catalog');

const GPT_WEB_ORIGIN = 'https://chatgpt.com/';

const COMPOSER_STATE_SCRIPT = `(() => {
  const visible = (el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  const editorSelectors = ['#prompt-textarea', 'div.ProseMirror[contenteditable="true"]', '[contenteditable="true"][data-lexical-editor="true"]', 'textarea[placeholder*="Message"]', 'textarea[placeholder*="消息"]'];
  let editor = null;
  for (const selector of editorSelectors) {
    for (const el of document.querySelectorAll(selector)) {
      if (visible(el)) { editor = el; break; }
    }
    if (editor) break;
  }
  const findVisible = (selectors) => {
    for (const selector of selectors) {
      for (const el of document.querySelectorAll(selector)) {
        if (visible(el)) return el;
      }
    }
    return null;
  };
  const send = findVisible(['#composer-submit-button', 'button[data-testid="send-button"]', 'button[aria-label="Send prompt"]', 'button[aria-label="Send message"]', 'button[aria-label*="发送"]']);
  const stop = findVisible(['button[data-testid="stop-button"]', 'button[aria-label*="Stop"]', 'button[aria-label*="停止"]', '#composer-submit-button[aria-label*="Stop"]']);
  const assistants = Array.from(document.querySelectorAll('[data-message-author-role="assistant"]'));
  const users = Array.from(document.querySelectorAll('[data-message-author-role="user"]'));
  let assistantCount = assistants.length;
  let last = assistants.length ? assistants[assistants.length - 1] : null;
  let text = '';
  if (last) {
    const markdown = last.querySelector('.markdown');
    text = String((markdown || last).innerText || '');
  }
  if (!assistantCount) {
    // 新版 ChatGPT 网页（2026-12 起）不再输出 data-message-author-role，
    // 助手正文变成一或多个 markdown-prose-text 段落，统一放在其父容器内。
    const proseNodes = Array.from(document.querySelectorAll('main [class*="markdown-prose-text"], [class*="markdown-prose-text"]'));
    const roots = [];
    for (const node of proseNodes) {
      const root = node.parentElement || node;
      if (visible(root) && !roots.includes(root)) roots.push(root);
    }
    if (!roots.length) {
      for (const node of document.querySelectorAll('main .markdown, main [class~="markdown"]')) {
        if (visible(node) && !roots.includes(node)) roots.push(node);
      }
    }
    assistantCount = roots.length;
    if (roots.length) {
      last = roots[roots.length - 1];
      text = String(last.innerText || '');
    }
  }
  return {
    href: location.href,
    title: document.title || '',
    editor: Boolean(editor),
    send: send ? { disabled: Boolean(send.disabled) || send.getAttribute('aria-disabled') === 'true', label: String(send.getAttribute('aria-label') || send.innerText || '').slice(0, 80) } : null,
    stop: Boolean(stop),
    assistantCount,
    userCount: users.length,
    text,
    bodyTail: String(document.body && document.body.innerText || '').slice(-600)
  };
})()`;

const FOCUS_EDITOR_SCRIPT = `(() => {
  const selectors = ['#prompt-textarea', 'div.ProseMirror[contenteditable="true"]', '[contenteditable="true"][data-lexical-editor="true"]', 'textarea[placeholder*="Message"]', 'textarea[placeholder*="消息"]'];
  for (const selector of selectors) {
    for (const el of document.querySelectorAll(selector)) {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0) {
        el.focus();
        return true;
      }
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
  const selectors = ['#composer-submit-button', 'button[data-testid="send-button"]', 'button[aria-label="Send prompt"]', 'button[aria-label="Send message"]', 'button[aria-label*="发送"]'];
  for (const selector of selectors) {
    for (const el of document.querySelectorAll(selector)) {
      if (!visible(el)) continue;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return 'disabled';
      el.click();
      return 'clicked';
    }
  }
  return 'missing';
})()`;

const CLICK_STOP_SCRIPT = `(() => {
  const selectors = ['button[data-testid="stop-button"]', 'button[aria-label*="Stop"]', 'button[aria-label*="停止"]', '#composer-submit-button[aria-label*="Stop"]'];
  for (const selector of selectors) {
    for (const el of document.querySelectorAll(selector)) {
      const style = getComputedStyle(el);
      if (style.display !== 'none' && style.visibility !== 'hidden') {
        try { el.click(); return true; } catch (_) {}
      }
    }
  }
  return false;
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

function gptError(message, status = 502, code = 'WEB_GPT_ERROR') {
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

class ChatGptWebPage {
  constructor(options = {}) {
    this.partition = String(options.partition || 'persist:jimi-web-gpt');
    this.getAppUrl = typeof options.getAppUrl === 'function' ? options.getAppUrl : () => GPT_WEB_ORIGIN;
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
      title: 'Jimi · ChatGPT 网页会话',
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

  _debug(message) {
    if (process.env.JIMI_E2E_WEB_DEBUG === '1') this.onError(new Error('[gpt-debug] ' + message));
  }

  _state() {
    if (!this.worker || this.worker.isDestroyed()) return Promise.resolve(null);
    return this.worker.webContents.executeJavaScript(COMPOSER_STATE_SCRIPT, true).catch((err) => {
      this._debug('state error: ' + (err && err.message ? err.message : err));
      return null;
    });
  }

  async _waitState(predicate, timeoutMs, signal, required = true) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      if (signal && signal.aborted) throw abortError();
      const state = await this._state();
      if (state) {
        last = state;
        if (predicate(state)) return state;
      }
      await delay(160, signal);
    }
    if (required) throw gptError('ChatGPT 网页界面等待超时，请稍后重试；若网页要求登录或验证，请打开登录窗口处理。', 504, 'WEB_GPT_TIMEOUT');
    return last;
  }

  async _loadFresh(signal) {
    const win = this._ensureWorker();
    const url = this.getAppUrl();
    try {
      await win.loadURL(url);
    } catch (err) {
      if (isAbort(err, signal)) throw abortError();
      const message = String(err && err.message || '');
      if (!/ERR_ABORTED/i.test(message)) {
        throw gptError(`无法打开 ChatGPT 网页（${message || '网络错误'}），请检查网络或代理后重试。`, 502, 'WEB_GPT_NAVIGATE');
      }
    }
    try {
      return await this._waitState((state) => state.editor, 45000, signal, true);
    } catch (err) {
      if (signal && signal.aborted) throw abortError();
      const state = await this._state();
      const href = state && state.href ? state.href : '';
      const title = state && state.title ? state.title : '';
      if (/\/auth\/login|\/login\b/i.test(href)) {
        throw gptError('ChatGPT 网页账号未登录或登录已失效，请在 Jimi 设置中重新登录 GPT（ChatGPT）网页账号。', 401, 'WEB_AUTH_REQUIRED');
      }
      if (/just a moment|attention required|verify you are human/i.test(title)) {
        throw gptError('ChatGPT 网页要求进行人机验证，请在 Jimi 的 GPT 登录窗口打开 chatgpt.com 完成验证后重试。', 403, 'WEB_GPT_CHALLENGE');
      }
      throw err;
    }
  }

  async _interrupt() {
    if (!this.worker || this.worker.isDestroyed()) return;
    try { await this.worker.webContents.executeJavaScript(CLICK_STOP_SCRIPT, true); } catch (_) { /* ignore */ }
    try { this.worker.webContents.stop(); } catch (_) { /* ignore */ }
  }

  async chat(options = {}) {
    const model = findWebModel(options.model);
    if (!model || model.vendorId !== 'gpt') throw gptError('不支持该 ChatGPT 网页模型，请重新选择模型。', 400, 'WEB_MODEL_UNSUPPORTED');
    const prompt = String(options.prompt || '').trim();
    if (!prompt) throw gptError('请求中没有可发送给 ChatGPT 网页模型的文字内容。', 400, 'WEB_EMPTY_PROMPT');
    if (this.busy) throw gptError('上一条 ChatGPT 网页请求仍在处理中，请稍后再试。', 429, 'WEB_GPT_BUSY');
    this.busy = true;
    const signal = options.signal;
    try {
      const initial = await this._loadFresh(signal);
      this._debug('initial ' + JSON.stringify(initial));
      const before = { assistantCount: initial.assistantCount, userCount: initial.userCount };
      const focused = await this.worker.webContents.executeJavaScript(FOCUS_EDITOR_SCRIPT, true).catch(() => false);
      if (!focused) throw gptError('无法聚焦 ChatGPT 网页输入框，请稍后重试或打开登录窗口检查页面。', 502, 'WEB_GPT_COMPOSER');
      this._debug('focused');
      await this.worker.webContents.insertText(prompt);
      await delay(150, signal);
      this._debug('after insert ' + JSON.stringify(await this._state()));
      await this._waitState((state) => state.editor && (!state.send || !state.send.disabled), 10000, signal, false);
      const clickResult = await this.worker.webContents.executeJavaScript(CLICK_SEND_SCRIPT, true).catch(() => 'missing');
      this._debug('click ' + clickResult);
      let started = await this._waitState((state) => state.stop || state.userCount > before.userCount || state.assistantCount > before.assistantCount, 3500, signal, false);
      this._debug('started? ' + JSON.stringify(started));
      if (!started || (!started.stop && started.userCount <= before.userCount && started.assistantCount <= before.assistantCount)) {
        // 某些版本点击后由键盘处理提交，使用 Chromium 级 Enter 兜底。
        try { this.worker.webContents.focus(); } catch (_) { /* ignore */ }
        this.worker.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
        this.worker.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
        started = await this._waitState((state) => state.stop || state.userCount > before.userCount || state.assistantCount > before.assistantCount, 6000, signal, false);
      }
      if (!started) {
        const state = await this._state();
        if (state && /\/auth\/login|\/login\b/i.test(state.href || '')) throw gptError('ChatGPT 网页账号未登录或登录已失效，请在 Jimi 设置中重新登录 GPT（ChatGPT）网页账号。', 401, 'WEB_AUTH_REQUIRED');
        if (state && /just a moment|attention required|verify you are human/i.test(state.title || '')) throw gptError('ChatGPT 网页要求进行人机验证，请在 Jimi 的 GPT 登录窗口打开 chatgpt.com 完成验证后重试。', 403, 'WEB_GPT_CHALLENGE');
        throw gptError(`ChatGPT 网页没有开始回复（发送按钮：${clickResult}），可能页面结构变化、账号额度受限或需要验证；请在登录窗口打开 ChatGPT 检查后重试。`, 502, 'WEB_GPT_NOT_STARTED');
      }
      const deadline = Date.now() + 240000;
      let previousText = '';
      let candidateText = '';
      let stableTicks = 0;
      let lastState = started;
      while (Date.now() < deadline) {
        if (signal && signal.aborted) throw abortError();
        await delay(180, signal);
        const state = await this._state();
        if (!state) continue;
        lastState = state;
        if (/\/auth\/login|\/login\b/i.test(state.href || '')) throw gptError('ChatGPT 网页账号未登录或登录已失效，请在 Jimi 设置中重新登录 GPT（ChatGPT）账号。', 401, 'WEB_AUTH_REQUIRED');
        if (/just a moment|attention required|verify you are human/i.test(state.title || '')) throw gptError('ChatGPT 网页要求进行人机验证，请在 Jimi 的 GPT 登录窗口打开 chatgpt.com 完成验证后重试。', 403, 'WEB_GPT_CHALLENGE');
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
      }
      const body = String(lastState && lastState.bodyTail || '');
      if (/rate limit|usage limit|too many requests|try again later|额度|次数已用完/i.test(body)) {
        throw gptError('ChatGPT 网页额度请求受限或已用尽，请稍后再试，并在网页确认账号额度。', 429, 'WEB_RATE_LIMIT');
      }
      throw gptError('ChatGPT 网页回复超时，请稍后重试；若网页仍在显示停止按钮，可打开 GPT 登录窗口检查状态。', 504, 'WEB_GPT_TIMEOUT');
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

module.exports = { ChatGptWebPage, GPT_WEB_ORIGIN, COMPOSER_STATE_SCRIPT };
