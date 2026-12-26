'use strict';

const { normalizeLocalOptions } = require('./catalog');

function trimBase(baseUrl) {
  return String(baseUrl || '').trim().replace(/\/+$/, '');
}

function chatEndpoint(baseUrl) {
  const base = trimBase(baseUrl);
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

function modelsEndpoint(baseUrl) {
  let base = trimBase(baseUrl).replace(/\/chat\/completions$/i, '');
  if (/\/models$/i.test(base)) return base;
  return `${base}/models`;
}

function hostOf(url) {
  try { return new URL(url).host; } catch (_) { return '服务地址'; }
}

function makeAbortError() {
  const err = new Error('任务已取消');
  err.name = 'AbortError';
  err.code = 'ABORTED';
  return err;
}

function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || err.code === 'ABORTED' || err.code === 'ABORT_ERR'));
}

function normalizeContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        if (part && typeof part.content === 'string') return part.content;
        return '';
      })
      .join('');
  }
  if (content == null) return '';
  return String(content);
}

function stringifyToolArgs(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); } catch (_) { return String(value); }
}

function normalizeToolCalls(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i];
    if (!raw || typeof raw !== 'object') continue;
    const fn = raw.function && typeof raw.function === 'object' ? raw.function : {};
    const name = String(fn.name || raw.name || '').trim();
    if (!name) continue;
    const args = stringifyToolArgs(fn.arguments != null ? fn.arguments : raw.arguments);
    out.push({
      id: String(raw.id || `call_${Date.now().toString(36)}_${i}`),
      type: 'function',
      function: { name, arguments: args },
    });
  }
  return out;
}

function mergeStreamToolCalls(target, incoming) {
  if (!Array.isArray(incoming)) return;
  for (const part of incoming) {
    if (!part || typeof part !== 'object') continue;
    let idx = Number.isInteger(part.index) ? part.index : -1;
    if (idx < 0) idx = target.length > 0 && !part.id ? target.length - 1 : target.length;
    while (target.length <= idx) {
      target.push({ id: '', type: 'function', function: { name: '', arguments: '' } });
    }
    const cur = target[idx];
    if (part.id) cur.id = String(part.id);
    if (part.type) cur.type = part.type;
    const fn = part.function && typeof part.function === 'object' ? part.function : null;
    if (fn) {
      if (typeof fn.name === 'string' && fn.name) {
        if (!cur.function.name) cur.function.name = fn.name;
        else if (fn.name.startsWith(cur.function.name)) cur.function.name = fn.name;
        else if (!cur.function.name.endsWith(fn.name)) cur.function.name += fn.name;
      }
      if (fn.arguments != null) {
        if (typeof fn.arguments === 'string') cur.function.arguments += fn.arguments;
        else cur.function.arguments += stringifyToolArgs(fn.arguments);
      }
    }
    if (part.name && !cur.function.name) cur.function.name = String(part.name);
  }
}

function extractApiError(bodyText) {
  if (!bodyText) return '';
  try {
    const data = JSON.parse(bodyText);
    if (data && data.error) {
      if (typeof data.error === 'string') return data.error;
      if (typeof data.error.message === 'string') return data.error.message;
    }
    if (typeof data.message === 'string') return data.message;
  } catch (_) { /* ignore */ }
  return String(bodyText).replace(/\s+/g, ' ').slice(0, 400);
}

function friendlyHttpError(status, bodyText, url, providerId = '') {
  const detail = extractApiError(bodyText);
  const isWebQuota = String(providerId || '') === 'web';
  let lead;
  if (status === 401 || status === 403) {
    lead = isWebQuota ? '网页账号未登录或登录已失效，请在设置中重新登录' : 'API Key 无效，或当前账号没有调用权限';
  }
  else if (status === 404) lead = '接口地址或模型名称不存在，请检查 Base URL 和模型';
  else if (status === 429) lead = '请求过于频繁或额度不足，请稍后再试';
  else if (status === 400) lead = '请求参数被服务拒绝，请检查模型名称是否受支持';
  else if (status >= 500) lead = '服务端暂时不可用，请稍后再试';
  else lead = `服务返回了 HTTP ${status}`;
  let message = `${lead}${detail ? `（${detail}）` : ''}`;
  if (isWebQuota && detail && (status === 401 || status === 403) && /登录|login|token/i.test(detail)) message = detail;
  const err = new Error(message);
  err.code = `HTTP_${status}`;
  if (detail && /model.*(not found|does not exist|unknown)|no such model/i.test(detail)) {
    err.message = `模型不可用，请检查模型名称（${detail}）`;
  }
  return err;
}

function buildHeaders(apiKey, extra = {}) {
  const headers = { Accept: 'application/json', ...extra };
  if (apiKey && String(apiKey).trim()) headers.Authorization = `Bearer ${String(apiKey).trim()}`;
  return headers;
}

function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  const cjk = (s.match(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  return Math.ceil(cjk + (s.length - cjk) / 4);
}

function prepareMessages(history, systemPrompt, options = {}) {
  const clean = [];
  for (const item of history || []) {
    if (!item || (item.role !== 'user' && item.role !== 'assistant')) continue;
    const text = typeof item.text === 'string' ? item.text.trim() : '';
    if (!text) continue;
    clean.push({ role: item.role, content: text });
  }
  const maxMessages = Number(options.maxMessages) > 0 ? Math.floor(Number(options.maxMessages)) : 20;
  const maxChars = Number(options.maxChars) > 0 ? Math.floor(Number(options.maxChars)) : 28000;
  const contextLimit = Number(options.contextLength) > 0 ? Math.floor(Number(options.contextLength)) : 0;
  let maxHistoryTokens = 0;
  if (contextLimit) {
    const systemTokens = estimateTokens(systemPrompt) + 16;
    const outputReserve = Math.max(0, Math.min(Number(options.maxTokens) || 0, Math.floor(contextLimit * 0.5)));
    maxHistoryTokens = Math.max(512, contextLimit - systemTokens - outputReserve - 32);
  }
  const selected = [];
  let total = 0;
  let totalTokens = 0;
  for (let i = clean.length - 1; i >= 0; i -= 1) {
    const msg = clean[i];
    if (selected.length >= maxMessages) break;
    const msgTokens = estimateTokens(msg.content) + 4;
    if (selected.length && (total + msg.content.length > maxChars || (maxHistoryTokens && totalTokens + msgTokens > maxHistoryTokens))) break;
    selected.unshift(msg);
    total += msg.content.length;
    totalTokens += msgTokens;
  }
  while (selected.length && selected[0].role !== 'user') selected.shift();
  const messages = [];
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  messages.push(...selected);
  return messages;
}

async function fetchWithConnectTimeout(url, options, signal, connectTimeoutMs = 45000) {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) throw makeAbortError();
    signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, connectTimeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timer);
    return { res, controller, cleanup: () => { if (signal) signal.removeEventListener('abort', onAbort); } };
  } catch (err) {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
    if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
      if (timedOut) {
        const e = new Error(`连接 ${hostOf(url)} 超时，请检查网络或服务是否已启动`);
        e.code = 'TIMEOUT';
        throw e;
      }
      throw makeAbortError();
    }
    const reason = err && err.cause && err.cause.code ? err.cause.code : (err && err.message) || '网络错误';
    const e = new Error(`无法连接 ${hostOf(url)}（${reason}）。请检查接口地址、网络，或确认本地 AI 服务已启动。`);
    e.code = 'NETWORK';
    throw e;
  }
}

/**
 * Builds provider-friendly request fields for the selected thinking effort.
 * - DeepSeek: thinking toggle + reasoning_effort low/high/max
 * - 智谱 GLM: thinking.type enabled/disabled
 * - Kimi: K3 系列使用 reasoning_effort（始终思考）；K2.6/K2.7 使用 thinking.type
 * - GPT (OpenAI): 仅 o 系列 / gpt-5 推理模型传 reasoning_effort，普通模型不传
 * - Gemini: reasoning_effort low/medium/high，关闭用 none
 * - Claude: thinking.type + budget_tokens
 * - 通义千问 Qwen: enable_thinking + thinking_budget
 * - MiniMax: 不传通用思考参数（M 系列自带思考行为）
 * - llama.cpp: reasoning_effort + chat_template_kwargs
 */
function buildThinkingPayload(providerId, thinking, model = '', localOptions = null) {
  const rawId = String(providerId || '');
  const id = rawId === 'llamacpp' ? 'local' : rawId;
  const level = String(thinking || '');
  if (!level || level === 'auto') return {};
  const payload = {};
  const budget = { low: 2048, medium: 4096, high: 8192 }[level];
  const isLevel = Boolean(budget);

  if (id === 'deepseek') {
    if (level === 'off') {
      payload.thinking = { type: 'disabled' };
      payload.reasoning_effort = 'none';
    } else {
      const effort = { low: 'low', medium: 'high', high: 'max' }[level];
      if (effort) {
        payload.thinking = { type: 'enabled' };
        payload.reasoning_effort = effort;
      }
    }
    return payload;
  }

  if (id === 'local') {
    if (localOptions && localOptions.sendThinking === false) return {};
    if (level === 'off') {
      payload.reasoning_effort = 'none';
      payload.chat_template_kwargs = { enable_thinking: false };
    } else if (isLevel) {
      payload.reasoning_effort = level;
      payload.chat_template_kwargs = { enable_thinking: true, thinking_budget: budget };
    }
    return payload;
  }

  if (id === 'zhipu') {
    if (level === 'off') payload.thinking = { type: 'disabled' };
    else if (isLevel) payload.thinking = { type: 'enabled' };
    return payload;
  }

  if (id === 'qwen') {
    if (level === 'off') {
      payload.enable_thinking = false;
    } else if (isLevel) {
      payload.enable_thinking = true;
      payload.thinking_budget = budget;
    }
    return payload;
  }

  if (id === 'gemini') {
    if (level === 'off') payload.reasoning_effort = 'none';
    else if (isLevel) payload.reasoning_effort = level;
    return payload;
  }

  if (id === 'claude') {
    if (level === 'off') payload.thinking = { type: 'disabled' };
    else if (isLevel) payload.thinking = { type: 'enabled', budget_tokens: budget };
    return payload;
  }

  if (id === 'kimi') {
    const m = String(model || '').trim().toLowerCase();
    if (/^kimi-k3/.test(m)) {
      // K3 系列始终思考，只调整思考强度；关闭时退到最低档 low。
      const effort = { off: 'low', low: 'low', medium: 'high', high: 'max' }[level];
      if (effort) payload.reasoning_effort = effort;
    } else if (/^kimi-k2\.(6|7)/.test(m)) {
      // K2.7 仅支持开启思考；K2.6 支持开关。
      if (level === 'off' && !/^kimi-k2\.7/.test(m)) payload.thinking = { type: 'disabled' };
      else if (isLevel || level === 'off') payload.thinking = { type: 'enabled' };
    }
    // moonshot-v1 等旧模型不支持思考参数，直接不传。
    return payload;
  }

  if (id === 'openai') {
    const m = String(model || '').trim().toLowerCase();
    // 普通 GPT 模型不接受 reasoning_effort；仅推理模型传参。
    if (/^(o1|o3|o4|gpt-5)/.test(m) && isLevel) {
      payload.reasoning_effort = level;
    }
    return payload;
  }

  if (id === 'minimax' || id === 'custom') {
    return payload;
  }

  if (level === 'off') payload.reasoning_effort = 'none';
  else if (isLevel) payload.reasoning_effort = level;
  return payload;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function mergePlainObjects(target, source) {
  for (const key of Object.keys(source || {})) {
    const value = source[key];
    if (isPlainObject(value) && isPlainObject(target[key])) mergePlainObjects(target[key], value);
    else target[key] = value;
  }
  return target;
}

function buildLocalPayload(localOptions) {
  const opts = normalizeLocalOptions(localOptions);
  const payload = {};
  if (opts.temperature != null) payload.temperature = opts.temperature;
  if (opts.topP != null) payload.top_p = opts.topP;
  if (opts.maxTokens > 0) payload.max_tokens = opts.maxTokens;
  if (opts.engine === 'ollama' && opts.contextLength > 0) {
    payload.options = { num_ctx: opts.contextLength };
  }
  if (opts.extraBody) {
    try {
      const parsed = JSON.parse(opts.extraBody);
      if (isPlainObject(parsed)) mergePlainObjects(payload, parsed);
    } catch (_) { /* validated on save; ignore malformed legacy values */ }
  }
  return payload;
}

/**
 * Calls an OpenAI-compatible /chat/completions endpoint.
 * Supports both SSE streaming and one-shot JSON responses.
 */
async function streamChat({
  baseUrl,
  model,
  apiKey = '',
  messages,
  signal,
  onDelta,
  onUsage,
  thinking = '',
  providerId = '',
  localOptions = null,
  tools = null,
  toolChoice = 'auto',
  idleTimeoutMs = 120000,
  extraBody = null,
}) {
  if (!baseUrl) throw new Error('尚未填写接口地址，请先打开设置。');
  if (!model) throw new Error('尚未填写模型名称，请先打开设置。');
  const url = chatEndpoint(baseUrl);
  const hasTools = Array.isArray(tools) && tools.length > 0;
  const body = {
    model,
    messages,
    stream: true,
    ...buildThinkingPayload(providerId, thinking, model, localOptions),
  };
  if (extraBody && isPlainObject(extraBody)) mergePlainObjects(body, extraBody);
  if (String(providerId || '') === 'local' || String(providerId || '') === 'llamacpp') {
    mergePlainObjects(body, buildLocalPayload(localOptions));
  }
  if (hasTools) {
    body.tools = tools;
    if (toolChoice) body.tool_choice = toolChoice;
  }
  const { res, controller, cleanup } = await fetchWithConnectTimeout(url, {
    method: 'POST',
    headers: buildHeaders(apiKey, {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
    }),
    body: JSON.stringify(body),
  }, signal);

  const idleMs = Number(idleTimeoutMs) > 0 ? Number(idleTimeoutMs) : 120000;
  const idleLabel = idleMs >= 1000 ? `${Math.round(idleMs / 1000)} 秒` : `${idleMs} 毫秒`;
  let idleTimedOut = false;
  const runWithIdleTimeout = (task) => {
    let timer = null;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        idleTimedOut = true;
        const e = new Error(`模型响应超时：超过 ${idleLabel}未收到数据，已结束本次生成。`);
        e.code = 'TIMEOUT';
        reject(e);
        try { controller.abort(); } catch (_) { /* ignore */ }
      }, idleMs);
    });
    return Promise.race([task(), timeoutPromise]).finally(() => clearTimeout(timer));
  };

  let reader = null;
  try {
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      throw friendlyHttpError(res.status, bodyText, url, providerId);
    }
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    let fullText = '';
    let reasoning = '';
    let usage = null;
    let finishReason = '';
    const streamToolCalls = [];

    const pushText = (delta) => {
      if (!delta) return;
      fullText += delta;
      if (typeof onDelta === 'function') onDelta({ delta, text: fullText, reasoning });
    };

    if (contentType.includes('text/event-stream') && res.body) {
      reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let doneStream = false;

      const handleSseLine = (rawLine) => {
        if (doneStream) return;
        const line = rawLine.replace(/\r$/, '').trim();
        if (!line || line.startsWith(':') || !line.startsWith('data:')) return;
        const payload = line.slice(5).trim();
        if (!payload) return;
        if (payload === '[DONE]') { doneStream = true; return; }
        let data;
        try { data = JSON.parse(payload); } catch (_) { return; }
        if (data && data.error) {
          const message = typeof data.error === 'string' ? data.error : (data.error.message || JSON.stringify(data.error));
          const err = new Error(`模型服务返回错误：${message}`);
          err.code = 'STREAM_ERROR';
          throw err;
        }
        if (data && data.usage) {
          usage = data.usage;
          if (typeof onUsage === 'function') onUsage(usage);
        }
        const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
        if (!choice) return;
        const delta = choice.delta || choice.message || {};
        if (choice.finish_reason) finishReason = String(choice.finish_reason);
        const reasoningDelta = normalizeContent(delta.reasoning_content || delta.reasoning);
        if (reasoningDelta) reasoning += reasoningDelta;
        if (Array.isArray(delta.tool_calls)) mergeStreamToolCalls(streamToolCalls, delta.tool_calls);
        const textDelta = normalizeContent(delta.content);
        pushText(textDelta);
      };

      while (!doneStream) {
        const { value, done } = await runWithIdleTimeout(() => reader.read());
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while (!doneStream && (idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 1);
          handleSseLine(line);
        }
        if (buffer.length > 2 * 1024 * 1024) buffer = buffer.slice(-256 * 1024);
      }
      buffer += decoder.decode();
      if (!doneStream && buffer.trim()) {
        for (const line of buffer.split('\n')) handleSseLine(line);
      }
    } else {
      const raw = await runWithIdleTimeout(() => res.text());
      let data = null;
      try { data = JSON.parse(raw); } catch (_) { /* ignore */ }
      if (data && data.error) {
        const message = typeof data.error === 'string' ? data.error : (data.error.message || JSON.stringify(data.error));
        throw new Error(`模型服务返回错误：${message}`);
      }
      const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
      const message = choice ? (choice.message || choice.delta || {}) : {};
      if (choice && choice.finish_reason) finishReason = String(choice.finish_reason);
      const content = normalizeContent(message.content);
      const rawToolCalls = (message && message.tool_calls) || (data && data.tool_calls) || [];
      for (const tc of normalizeToolCalls(rawToolCalls)) {
        mergeStreamToolCalls(streamToolCalls, [{ index: streamToolCalls.length, id: tc.id, type: tc.type, function: { name: tc.function.name, arguments: tc.function.arguments } }]);
      }
      const msgReasoning = normalizeContent(message.reasoning_content || message.reasoning);
      if (msgReasoning) reasoning += msgReasoning;
      if (data && data.usage) usage = data.usage;
      if (!content && !streamToolCalls.some((tc) => tc.function && tc.function.name)) {
        if (Buffer.byteLength(raw || '') > 50000 && contentType.includes('json')) {
          throw new Error('模型返回了空内容，请检查模型名称或接口兼容性。');
        }
        throw new Error('模型返回了空内容或非预期格式，请检查接口地址与模型是否兼容。');
      }
      pushText(content);
    }

    const toolCalls = normalizeToolCalls(streamToolCalls);
    if (!fullText.trim()) {
      if (!toolCalls.length) {
        if (reasoning.trim()) {
          // Some reasoning models only emit reasoning_content under incompatible parameter sets.
          pushText(reasoning.trim());
        } else {
          throw new Error('模型返回了空内容，请稍后重试或更换模型。');
        }
      }
    }
    return { text: fullText, usage, model, toolCalls, finishReason };
  } catch (err) {
    if (idleTimedOut) {
      const e = new Error(`模型响应超时：超过 ${idleLabel}未收到数据，已结束本次生成。`);
      e.code = 'TIMEOUT';
      throw e;
    }
    if (signal && signal.aborted) throw makeAbortError();
    if (isAbortError(err) && !(signal && signal.aborted)) {
      const e = new Error('生成已中断');
      e.name = 'AbortError';
      e.code = 'ABORTED';
      throw e;
    }
    throw err;
  } finally {
    cleanup();
    if (reader) {
      try { await reader.cancel(); } catch (_) { /* ignore */ }
    }
  }
}

async function listModels({ baseUrl, apiKey = '', signal, providerId = '' }) {
  if (!baseUrl) throw new Error('请先填写接口地址。');
  const url = modelsEndpoint(baseUrl);
  const { res, cleanup } = await fetchWithConnectTimeout(url, {
    method: 'GET',
    headers: buildHeaders(apiKey),
  }, signal, 20000);
  try {
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      throw friendlyHttpError(res.status, bodyText, url, providerId);
    }
    const data = await res.json();
    const list = [];
    const source = Array.isArray(data && data.data) ? data.data : (Array.isArray(data && data.models) ? data.models : []);
    for (const item of source) {
      const id = typeof item === 'string' ? item : (item && (item.id || item.name || item.model));
      if (id) list.push(String(id));
    }
    return Array.from(new Set(list)).sort((a, b) => a.localeCompare(b));
  } finally {
    cleanup();
  }
}

async function testChat({ baseUrl, model, apiKey = '', signal, providerId = '', localOptions = null, webStateless = false }) {
  const messages = [{ role: 'user', content: '这是连接测试，请只回复：连接成功' }];
  const result = await streamChat({
    baseUrl,
    model,
    apiKey,
    messages,
    signal,
    providerId,
    localOptions,
    extraBody: webStateless ? { web_stateless: true } : null,
  });
  return { text: result.text.trim(), model: result.model };
}

module.exports = {
  streamChat,
  listModels,
  testChat,
  chatEndpoint,
  modelsEndpoint,
  prepareMessages,
  estimateTokens,
  buildThinkingPayload,
  buildLocalPayload,
  hostOf,
  isAbortError,
  makeAbortError,
  friendlyHttpError,
};
