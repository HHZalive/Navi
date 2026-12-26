'use strict';

/**
 * 网页账号额度反代：仅监听 127.0.0.1 的 OpenAI 兼容端点。
 *
 * - /v1/models       返回当前网页适配器可用模型
 * - /v1/chat/completions  转成对应网页协议并以 OpenAI SSE 流返回
 *
 * 鉴权使用每次启动随机生成的桥接密钥，网页账号令牌只从主进程注入的 getToken 获取。
 */

const crypto = require('crypto');
const http = require('http');
const { DeepSeekWebAdapter } = require('./deepseek-web');
const { ClaudeWebAdapter } = require('./claude-web');
const { GeminiWebAdapter } = require('./gemini-web');
const { WEB_MODEL_ENTRIES, WEB_VENDOR_MAP, findWebModel } = require('./web-catalog');

const MAX_BODY_BYTES = 16 * 1024 * 1024;

function localHttpError(message, status = 400, code = 'WEB_PROXY_BAD_REQUEST') {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function secureEqual(a, b) {
  const left = Buffer.from(String(a || ''), 'utf8');
  const right = Buffer.from(String(b || ''), 'utf8');
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function contentToText(content) {
  if (typeof content === 'string') return content;
  if (content == null) return '';
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && part.type === 'text' && typeof part.text === 'string') return part.text;
        if (part && typeof part.text === 'string') return part.text;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return String(content);
}

function messagesContainImage(messages) {
  for (const msg of messages || []) {
    if (!msg || !Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (!part || typeof part !== 'object') continue;
      if (part.type === 'image_url' || part.type === 'input_image' || part.type === 'image') return true;
    }
  }
  return false;
}

function messagesUseTools(messages, body) {
  if (Array.isArray(body && body.tools) && body.tools.length > 0) return true;
  if (body && body.tool_choice && body.tool_choice !== 'none') return true;
  for (const msg of messages || []) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role === 'tool') return true;
    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) return true;
  }
  return false;
}

/** 把 OpenAI 的 system/user/assistant 消息转成网页对话框的一条 prompt。 */
function buildWebPrompt(messages) {
  const systemParts = [];
  const turns = [];
  for (const msg of messages || []) {
    if (!msg || typeof msg !== 'object') continue;
    const role = String(msg.role || 'user');
    if (role !== 'system' && role !== 'developer' && role !== 'user' && role !== 'assistant') continue;
    const text = contentToText(msg.content).trim();
    if (!text) continue;
    if (role === 'system' || role === 'developer') systemParts.push(text);
    else turns.push({ role, text });
  }
  if (!turns.length) return '';
  const last = turns[turns.length - 1];
  if (!systemParts.length && turns.length === 1 && last.role === 'user') return last.text;
  const sections = [];
  if (systemParts.length) sections.push(`[系统指令]\n${systemParts.join('\n\n')}`);
  const transcript = turns.map((turn) => `${turn.role === 'assistant' ? '助手' : '用户'}：\n${turn.text}`).join('\n\n');
  sections.push(`[对话记录]\n${transcript}`);
  sections.push('请以助手身份直接回复最后一条用户消息，不要复述记录中的角色标签。');
  return sections.join('\n\n');
}

function lastUserMessageIndex(messages) {
  for (let i = (messages || []).length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || msg.role !== 'user') continue;
    if (contentToText(msg.content).trim()) return i;
  }
  return -1;
}

function countHistoryBefore(messages, lastUserIndex) {
  let count = 0;
  for (let i = 0; i < lastUserIndex; i += 1) {
    const msg = messages[i];
    if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
    if (!contentToText(msg.content).trim()) continue;
    count += 1;
  }
  return count;
}

function latestUserPrompt(messages, lastUserIndex) {
  if (lastUserIndex < 0) return '';
  return contentToText(messages[lastUserIndex].content).trim();
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(localHttpError('请求体过大，网页额度反代最多接收 16 MB 数据。', 413, 'WEB_PROXY_TOO_LARGE'));
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        reject(localHttpError('请求体为空，需要 JSON 对象。', 400, 'WEB_PROXY_BAD_JSON'));
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(localHttpError('请求体需要是 JSON 对象。', 400, 'WEB_PROXY_BAD_JSON'));
          return;
        }
        resolve(parsed);
      } catch (_) {
        reject(localHttpError('请求体不是合法的 JSON。', 400, 'WEB_PROXY_BAD_JSON'));
      }
    });
    req.on('aborted', () => reject(localHttpError('客户端已取消请求。', 499, 'WEB_PROXY_ABORTED')));
    req.on('error', (err) => reject(err));
  });
}

function statusOf(err) {
  const status = Number(err && err.status);
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
}

function safeErrorText(err, secret) {
  let msg = String((err && err.message) || err || '网页额度反代发生未知错误。').replace(/\s+/g, ' ').trim();
  if (secret) msg = msg.split(secret).join('[已隐藏]');
  msg = msg.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [已隐藏]');
  return msg.slice(0, 700);
}

function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return;
  if (res.headersSent) {
    res.end();
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function errorJson(err, secret) {
  return {
    error: {
      message: safeErrorText(err, secret),
      type: 'web_quota_error',
      code: (err && err.code) || 'WEB_PROXY_ERROR',
    },
  };
}

class WebQuotaService {
  constructor(options = {}) {
    this.getToken = typeof options.getToken === 'function' ? options.getToken : (() => '');
    this.getCookie = typeof options.getCookie === 'function' ? options.getCookie : null;
    this.getVendor = typeof options.getVendor === 'function' ? options.getVendor : (() => 'deepseek');
    this.upstreamBase = options.upstreamBase || '';
    this.upstreamBases = options.upstreamBases && typeof options.upstreamBases === 'object' ? options.upstreamBases : {};
    this.gptChat = typeof options.gptChat === 'function' ? options.gptChat : null;
    this.geminiChat = typeof options.geminiChat === 'function' ? options.geminiChat : null;
    this.refreshSession = typeof options.refreshSession === 'function' ? options.refreshSession : null;
    this.getDeepSeekClientVersion = typeof options.getDeepSeekClientVersion === 'function' ? options.getDeepSeekClientVersion : (() => '');
    this.getDeepSeekSession = typeof options.getDeepSeekSession === 'function' ? options.getDeepSeekSession : null;
    this.setDeepSeekSession = typeof options.setDeepSeekSession === 'function' ? options.setDeepSeekSession : null;
    this.deepseekSessionFallback = null;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.fetchImpls = options.fetchImpls && typeof options.fetchImpls === 'object' ? options.fetchImpls : {};
    this.server = null;
    this.port = 0;
    this.baseUrl = '';
    this.clientKey = '';
    this.sockets = new Set();
  }

  async start() {
    if (this.server) return this;
    this.clientKey = crypto.randomBytes(32).toString('hex');
    const server = http.createServer((req, res) => {
      this._handle(req, res).catch((err) => {
        if (!res.headersSent) sendJson(res, statusOf(err), errorJson(err, ''));
        else if (!res.writableEnded) res.end();
      });
    });
    server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    await new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      server.once('error', onError);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', onError);
        resolve();
      });
    });
    this.server = server;
    this.port = server.address().port;
    this.baseUrl = `http://127.0.0.1:${this.port}/v1`;
    return this;
  }

  async stop() {
    const server = this.server;
    this.server = null;
    this.port = 0;
    this.baseUrl = '';
    this.clientKey = '';
    if (!server) return;
    for (const socket of this.sockets) {
      try { socket.destroy(); } catch (_) { /* ignore */ }
    }
    this.sockets.clear();
    await new Promise((resolve) => {
      try { server.close(() => resolve()); } catch (_) { resolve(); }
      if (typeof server.closeAllConnections === 'function') {
        try { server.closeAllConnections(); } catch (_) { /* ignore */ }
      }
    });
  }

  _authorized(req) {
    const header = String(req.headers.authorization || '');
    const match = /^Bearer\s+(.+)$/i.exec(header);
    return Boolean(match && secureEqual(match[1].trim(), this.clientKey));
  }

  _getDeepSeekSession() {
    if (this.getDeepSeekSession) {
      try {
        const saved = this.getDeepSeekSession();
        return saved && typeof saved === 'object' ? saved : null;
      } catch (_) {
        return null;
      }
    }
    return this.deepseekSessionFallback;
  }

  _setDeepSeekSession(session) {
    if (this.getDeepSeekSession || this.setDeepSeekSession) {
      this.deepseekSessionFallback = null;
      if (this.setDeepSeekSession) {
        try { this.setDeepSeekSession(session || null); } catch (_) { /* ignore */ }
      }
      return;
    }
    this.deepseekSessionFallback = session || null;
  }

  async _handle(req, res) {
    const remote = String(req.socket.remoteAddress || '');
    if (remote !== '127.0.0.1' && remote !== '::1' && remote !== '::ffff:127.0.0.1') {
      sendJson(res, 403, { error: { message: '网页额度反代只接受本机回环连接。', type: 'web_quota_error', code: 'WEB_PROXY_FORBIDDEN' } });
      return;
    }
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) {
      sendJson(res, 403, { error: { message: '网页额度反代拒绝了非本机 Host 请求。', type: 'web_quota_error', code: 'WEB_PROXY_FORBIDDEN' } });
      return;
    }
    if (!this._authorized(req)) {
      sendJson(res, 401, { error: { message: '网页额度反代鉴权失败，请从 Navi 内调用该地址。', type: 'web_quota_error', code: 'WEB_PROXY_UNAUTHORIZED' } });
      return;
    }
    let pathname = '';
    try { pathname = new URL(req.url, 'http://127.0.0.1').pathname.replace(/\/+$/, '') || '/'; } catch (_) {
      sendJson(res, 400, { error: { message: '请求地址无效。', type: 'web_quota_error', code: 'WEB_PROXY_BAD_REQUEST' } });
      return;
    }
    if (req.method === 'GET' && pathname === '/v1/models') {
      sendJson(res, 200, {
        object: 'list',
        data: WEB_MODEL_ENTRIES.map((model) => ({
          id: model.id,
          object: 'model',
          created: 0,
          owned_by: `${model.vendorId}-web-account`,
        })),
      });
      return;
    }
    if (req.method === 'POST' && pathname === '/v1/chat/completions') {
      await this._handleChat(req, res);
      return;
    }
    sendJson(res, 404, { error: { message: '未找到网页额度反代接口。', type: 'web_quota_error', code: 'WEB_PROXY_NOT_FOUND' } });
  }

  async _handleChat(req, res) {
    const body = await readJsonBody(req);
    const messages = Array.isArray(body.messages) ? body.messages : null;
    if (!messages || !messages.length) throw localHttpError('messages 不能为空。', 400, 'WEB_PROXY_BAD_MESSAGES');
    const modelId = String(body.model || '').trim();
    const modelInfo = findWebModel(modelId);
    if (!modelInfo) {
      throw localHttpError(`不支持网页模型“${modelId || '未指定'}”，请重新选择模型。`, 400, 'WEB_MODEL_UNSUPPORTED');
    }
    if (messagesUseTools(messages, body)) {
      throw localHttpError('当前网页额度不支持工具调用（tools are not supported by this web quota adapter），请切换到 API 或本地模型执行桌面自动化。', 422, 'WEB_TOOLS_UNSUPPORTED');
    }
    if (messagesContainImage(messages)) {
      throw localHttpError('当前网页额度不支持图片输入（image input is not supported by this web quota adapter），请切换到支持视觉的模型。', 400, 'WEB_IMAGE_UNSUPPORTED');
    }
    const prompt = buildWebPrompt(messages);
    if (!prompt) throw localHttpError('消息中没有可发送的文字内容。', 400, 'WEB_PROXY_EMPTY_PROMPT');

    const vendor = modelInfo.vendorId;
    const vendorInfo = WEB_VENDOR_MAP[vendor];
    let token = '';
    try { token = String(this.getToken(vendor) || ''); } catch (_) { token = ''; }
    if (!token) {
      throw localHttpError(`尚未登录 ${vendorInfo.name} 网页账号，请在 Navi 设置中选择该服务并点击“系统浏览器登录”。`, 401, 'WEB_AUTH_REQUIRED');
    }
    let cookie = '';
    if (this.getCookie) {
      try { cookie = String((await this.getCookie(vendor)) || ''); } catch (_) { cookie = ''; }
    }
    const upstreamBase = this.upstreamBases[vendor] || (vendor === 'deepseek' ? this.upstreamBase : '') || undefined;
    const statelessDeepSeek = vendor === 'deepseek' && body.web_stateless === true;
    const lastUserIdx = lastUserMessageIndex(messages);
    const priorHistoryCount = countHistoryBefore(messages, lastUserIdx);
    const latestPrompt = latestUserPrompt(messages, lastUserIdx);
    let sessionId = null;
    let parentMessageId = null;
    let outgoingPrompt = prompt;
    if (vendor === 'deepseek' && !statelessDeepSeek) {
      const saved = this._getDeepSeekSession();
      if (saved
        && typeof saved.sessionId === 'string' && saved.sessionId
        && saved.parentMessageId !== undefined && saved.parentMessageId !== null
        && saved.nextHistoryCount === priorHistoryCount
        && priorHistoryCount > 0
        && latestPrompt) {
        sessionId = saved.sessionId;
        parentMessageId = saved.parentMessageId;
        outgoingPrompt = latestPrompt;
      } else {
        // 新对话或历史与当前网页会话不连续时，丢弃旧会话记录，下一轮重新建会话。
        this._setDeepSeekSession(null);
      }
    }
    let adapter;
    const buildAdapter = () => {
      if (vendor === 'deepseek') {
        return new DeepSeekWebAdapter({
          origin: upstreamBase,
          token,
          cookie,
          clientVersion: this.getDeepSeekClientVersion(),
          fetchImpl: this.fetchImpls.deepseek || this.fetchImpl,
        });
      }
      if (vendor === 'claude') {
        return new ClaudeWebAdapter({ origin: upstreamBase, cookie, fetchImpl: this.fetchImpls.claude || this.fetchImpl });
      }
      if (vendor === 'gemini') {
        if (this.geminiChat) return { chat: this.geminiChat };
        return new GeminiWebAdapter({ origin: upstreamBase, cookie, fetchImpl: this.fetchImpls.gemini || this.fetchImpl });
      }
      if (vendor === 'gpt') {
        if (!this.gptChat) throw localHttpError('ChatGPT 网页会话管理器尚未就绪，请重新启动 Navi 后再试。', 503, 'WEB_GPT_UNAVAILABLE');
        return { chat: this.gptChat };
      }
      throw localHttpError(`暂不支持网页服务“${vendor}”。`, 400, 'WEB_VENDOR_UNSUPPORTED');
    };
    adapter = buildAdapter();
    const controller = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    req.on('aborted', onClientClose);
    res.on('close', onClientClose);

    const stream = body.stream === true;
    const thinkingLevel = String(body.reasoning_effort || '').toLowerCase();
    const thinkingEnabled = thinkingLevel !== 'none' && thinkingLevel !== 'off';
    const id = `chatcmpl-web-${crypto.randomBytes(8).toString('hex')}`;
    const created = Math.floor(Date.now() / 1000);
    const chunk = (delta, finishReason = null) => ({
      id,
      object: 'chat.completion.chunk',
      created,
      model: modelId,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    });
    let headersSent = false;
    let started = false;
    let emitted = false;
    const sendStreamHeaders = () => {
      if (headersSent || res.writableEnded || res.destroyed) return;
      headersSent = true;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
    };
    const startStream = () => {
      if (started || res.writableEnded || res.destroyed) return;
      sendStreamHeaders();
      started = true;
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: '' }))}\n\n`);
    };
    const writeChunk = (payload) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };
    let heartbeat = null;
    try {
      // 流式请求立即发送 SSE 响应头，避免 ChatGPT / Gemini 隐藏浏览器还在加载或
      // 生成首段正文时，客户端 fetch 因等不到响应头而误报“连接本机端口超时”。
      if (stream) {
        sendStreamHeaders();
        heartbeat = setInterval(() => {
          if (res.writableEnded || res.destroyed) return;
          try { res.write(': keep-alive\n\n'); } catch (_) { /* ignore */ }
        }, 15000);
        if (typeof heartbeat.unref === 'function') heartbeat.unref();
      }
      const chatRequest = {
        model: modelId,
        prompt: outgoingPrompt,
        thinkingEnabled,
        reasoningEffort: thinkingLevel,
        signal: controller.signal,
        onReasoningDelta: (delta) => {
          if (!delta) return;
          if (!stream) return;
          emitted = true;
          startStream();
          if (started) writeChunk(chunk({ reasoning_content: delta }));
        },
        onTextDelta: (delta) => {
          if (!delta) return;
          if (!stream) return;
          emitted = true;
          startStream();
          if (started) writeChunk(chunk({ content: delta }));
        },
      };
      let result;
      let refreshedAuth = false;
      let retriedSession = false;
      while (true) {
        try {
          result = await adapter.chat({
            ...chatRequest,
            prompt: outgoingPrompt,
            sessionId: sessionId || undefined,
            parentMessageId: sessionId ? parentMessageId : null,
          });
          break;
        } catch (err) {
          if (!emitted && !refreshedAuth && vendor === 'deepseek' && err && err.code === 'WEB_AUTH_REQUIRED'
            && this.refreshSession && !controller.signal.aborted) {
            refreshedAuth = true;
            let refreshed = null;
            try { refreshed = await this.refreshSession('deepseek'); } catch (_) { refreshed = null; }
            const nextToken = typeof refreshed === 'string'
              ? refreshed
              : String((refreshed && refreshed.token) || '');
            if (nextToken && nextToken !== token) {
              token = nextToken;
              if (this.getCookie) {
                try { cookie = String((await this.getCookie(vendor)) || ''); } catch (_) { cookie = ''; }
              }
              adapter = buildAdapter();
              continue;
            }
          }
          if (!emitted && !retriedSession && vendor === 'deepseek' && !statelessDeepSeek
            && err && err.code === 'WEB_SESSION_EXPIRED' && !controller.signal.aborted) {
            retriedSession = true;
            this._setDeepSeekSession(null);
            sessionId = null;
            parentMessageId = null;
            outgoingPrompt = prompt;
            continue;
          }
          throw err;
        }
      }
      const rememberDeepSeekTurn = () => {
        if (vendor !== 'deepseek' || statelessDeepSeek) return;
        const resultSessionId = result && typeof result.sessionId === 'string' ? result.sessionId : sessionId;
        const responseMessageId = result ? result.responseMessageId : null;
        if (resultSessionId && responseMessageId !== null && responseMessageId !== undefined) {
          this._setDeepSeekSession({
            sessionId: resultSessionId,
            parentMessageId: responseMessageId,
            nextHistoryCount: priorHistoryCount + 2,
          });
        } else {
          this._setDeepSeekSession(null);
        }
      };
      if (stream) {
        if (controller.signal.aborted || res.destroyed) return;
        rememberDeepSeekTurn();
        startStream();
        if (!started) return;
        writeChunk(chunk({}, result.finishReason || 'stop'));
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      if (controller.signal.aborted || res.destroyed) return;
      rememberDeepSeekTurn();
      const message = { role: 'assistant', content: result.text.trim() ? result.text : result.reasoning };
      if (result.reasoning) message.reasoning_content = result.reasoning;
      sendJson(res, 200, {
        id,
        object: 'chat.completion',
        created,
        model: modelId,
        choices: [{ index: 0, message, finish_reason: result.finishReason || 'stop' }],
        usage: result.usage || null,
      });
    } catch (err) {
      if (controller.signal.aborted || (err && (err.name === 'AbortError' || err.code === 'ABORTED'))) {
        if (headersSent && !res.writableEnded) {
          try { res.write('data: [DONE]\n\n'); res.end(); } catch (_) { /* ignore */ }
        }
        return;
      }
      if (headersSent) {
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify(errorJson(err, token))}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        }
        return;
      }
      sendJson(res, statusOf(err), errorJson(err, token));
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      req.removeListener('aborted', onClientClose);
      res.removeListener('close', onClientClose);
    }
  }
}

module.exports = {
  WebQuotaService,
  buildWebPrompt,
  contentToText,
  messagesContainImage,
  messagesUseTools,
  readJsonBody,
  secureEqual,
  safeErrorText,
  MAX_BODY_BYTES,
};
