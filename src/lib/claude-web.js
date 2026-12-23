'use strict';

/**
 * Claude 网页版（claude.ai）协议适配。
 * 使用登录分区中的 sessionKey Cookie，直接走网页端 completion SSE。
 */

const { randomUUID, randomBytes } = require('crypto');
const { gzipSync } = require('zlib');
const { findWebModel } = require('./web-catalog');
const { SseParser } = require('./deepseek-web');

const CLAUDE_WEB_ORIGIN = 'https://claude.ai';
const CLAUDE_CAPABILITIES = 'mfa_sms_v1, mfa_email_v1, plugin_reach_v2, saved_notice_line_v1, greeting_timed_line_v1, tawny_sandpiper_v1';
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

function claudeError(message, status = 502, code = 'WEB_UPSTREAM') {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function authMessage(status = 401) {
  return claudeError(
    status === 403
      ? 'Claude 网页请求被 Cloudflare 或账号策略拦截，请在 Jimi 的 Claude 登录窗口打开网页完成验证后重试。'
      : 'Claude 网页账号未登录或登录已失效，请在 Jimi 设置中重新登录 Claude。',
    status === 403 ? 403 : 401,
    status === 403 ? 'WEB_CLAUDE_CHALLENGE' : 'WEB_AUTH_REQUIRED',
  );
}

function pickOrganization(organizations, cookie) {
  if (!Array.isArray(organizations)) return '';
  const orgs = [];
  for (const raw of organizations) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.uuid ?? raw.id ?? '').trim();
    if (!id) continue;
    const capabilities = Array.isArray(raw.capabilities) ? raw.capabilities : [];
    orgs.push({ id, capabilities });
  }
  if (!orgs.length) return '';
  let lastActive = '';
  for (const item of String(cookie || '').split(';')) {
    const idx = item.indexOf('=');
    if (idx > 0 && item.slice(0, idx).trim() === 'lastActiveOrg') lastActive = item.slice(idx + 1).trim();
  }
  const preferred = lastActive ? orgs.find((org) => org.id === lastActive) : null;
  if (preferred && preferred.capabilities.includes('chat')) return preferred.id;
  const chat = orgs.find((org) => org.capabilities.includes('chat'));
  return (chat || orgs[0]).id;
}

function parseClientBuild(html) {
  const tag = /<html\b[^>]{0,4000}>/i.exec(String(html || ''))?.[0] || '';
  const sha = /\bdata-git-hash="([0-9a-f]{40})"/.exec(tag)?.[1] || 'unknown';
  const build = /\bdata-build-timestamp="(\d{1,13})"/.exec(tag)?.[1] || 'unknown';
  return { sha, build };
}

function parseApiError(raw) {
  try {
    const parsed = JSON.parse(String(raw || ''));
    const error = parsed && parsed.error && typeof parsed.error === 'object' ? parsed.error : null;
    if (!error) return null;
    const details = error.details && typeof error.details === 'object' ? error.details : {};
    return {
      type: String(error.type || ''),
      message: String(error.message || '').trim(),
      code: String(details.error_code || details.code || error.code || ''),
      action: String(details.action || ''),
    };
  } catch (_) {
    return null;
  }
}

class ClaudeWebAdapter {
  constructor(options = {}) {
    this.origin = String(options.origin || CLAUDE_WEB_ORIGIN).replace(/\/+$/, '');
    this.cookie = String(options.cookie || '');
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
  }

  _headers(extra = {}) {
    return {
      Accept: 'text/event-stream',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'Content-Type': 'application/json',
      Origin: this.origin,
      Referer: `${this.origin}/new`,
      'User-Agent': USER_AGENT,
      'anthropic-client-platform': 'web_claude_ai',
      ...(this.cookie ? { Cookie: this.cookie } : {}),
      ...extra,
    };
  }

  async _fetch(url, options, signal) {
    try {
      return await this.fetchImpl(url, { ...options, signal });
    } catch (err) {
      if (isAbort(err, signal)) throw abortError();
      throw claudeError(`无法连接 Claude 网页服务（${err && err.message ? err.message : '网络错误'}），请检查网络或代理后重试。`, 502, 'WEB_NETWORK');
    }
  }

  async _organizationId(signal) {
    const res = await this._fetch(`${this.origin}/api/organizations`, {
      method: 'GET',
      headers: this._headers({ Accept: 'application/json', Referer: `${this.origin}/new` }),
    }, signal);
    if (res.status === 401 || res.status === 403) throw authMessage(res.status);
    if (!res.ok) throw claudeError(`读取 Claude 网页组织信息失败（HTTP ${res.status}），请稍后重试或重新登录。`, 502, 'WEB_CLAUDE_ORG');
    let organizations;
    try { organizations = await res.json(); } catch (_) { organizations = null; }
    const orgId = pickOrganization(organizations, this.cookie);
    if (!orgId) throw claudeError('Claude 网页账号没有可用的对话组织，请重新登录或确认账号可用。', 502, 'WEB_CLAUDE_ORG');
    return orgId;
  }

  async _clientBuild(signal) {
    try {
      const res = await this._fetch(`${this.origin}/new`, {
        method: 'GET',
        headers: this._headers({
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Content-Type': 'text/html; charset=utf-8',
        }),
      }, signal);
      if (!res.ok) return { sha: 'unknown', build: 'unknown' };
      return parseClientBuild(await res.text());
    } catch (err) {
      if (isAbort(err, signal)) throw err;
      return { sha: 'unknown', build: 'unknown' };
    }
  }

  async chat(options = {}) {
    const model = findWebModel(options.model);
    if (!model || model.vendorId !== 'claude') {
      throw claudeError(`不支持 Claude 网页模型“${String(options.model || '')}”，请重新选择模型。`, 400, 'WEB_MODEL_UNSUPPORTED');
    }
    const prompt = String(options.prompt || '').trim();
    if (!prompt) throw claudeError('请求中没有可发送给 Claude 网页模型的文字内容。', 400, 'WEB_EMPTY_PROMPT');
    if (!this.cookie) throw authMessage(401);
    const signal = options.signal;
    const orgId = await this._organizationId(signal);
    const conversationId = randomUUID();
    const humanUuid = randomUUID();
    const assistantUuid = randomUUID();
    const thinkingMode = model.alwaysReasons ? 'auto' : 'off';
    const effortInput = String(options.reasoningEffort || '').toLowerCase();
    let effort = 'low';
    if (model.alwaysReasons) effort = ['medium', 'high', 'xhigh', 'max', 'low'].includes(effortInput) ? effortInput : 'medium';
    else if (model.supportsReasoning && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effortInput)) effort = effortInput;
    const payload = {
      prompt,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      locale: 'en-US',
      model: model.model,
      effort,
      thinking_mode: thinkingMode,
      turn_message_uuids: { human_message_uuid: humanUuid, assistant_message_uuid: assistantUuid },
      attachments: [],
      files: [],
      sync_sources: [],
      completion_request_id: randomUUID(),
      rendering_mode: 'messages',
      create_conversation_params: {
        name: '',
        model: model.model,
        include_conversation_preferences: true,
        paprika_mode: thinkingMode === 'off' ? null : thinkingMode,
        compass_mode: null,
        tool_search_mode: 'auto',
        is_temporary: true,
        enabled_imagine: true,
      },
      tools: [],
    };
    const buildInfo = await this._clientBuild(signal);
    const url = `${this.origin}/api/organizations/${encodeURIComponent(orgId)}/chat_conversations/${conversationId}/completion`;
    const body = gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
    const res = await this._fetch(url, {
      method: 'POST',
      headers: this._headers({
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
        'anthropic-client-sha': buildInfo.sha,
        'anthropic-client-build': buildInfo.build,
        'anthropic-client-capabilities': CLAUDE_CAPABILITIES,
      }),
      body,
    }, signal);
    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      const apiError = parseApiError(raw);
      if (res.status === 401) throw authMessage(401);
      if (res.status === 403) {
        if (apiError && (/model_not_available/i.test(apiError.code) || apiError.action === 'upgrade')) {
          const detail = apiError.message ? `（Claude：${apiError.message}）` : '';
          throw claudeError(
            `Claude 网页当前账号的套餐无法使用所选模型${detail}。请在模型列表改用 Haiku / Sonnet，或升级 Claude 套餐后重试。`,
            403,
            'WEB_CLAUDE_MODEL_UNAVAILABLE',
          );
        }
        if (apiError) {
          const detail = apiError.message || apiError.code || '账号策略或权限限制';
          throw claudeError(
            `Claude 网页拒绝了请求（HTTP 403，${detail}）。请检查账号状态或更换可用模型后重试。`,
            403,
            'WEB_CLAUDE_FORBIDDEN',
          );
        }
        if (/cloudflare|just a moment|challenge|attention required/i.test(raw) || res.headers.get('cf-mitigated')) {
          throw authMessage(403);
        }
        throw claudeError('Claude 网页返回了 HTTP 403（权限或账号策略限制）。请在网页确认账号状态或更换可用模型后重试。', 403, 'WEB_CLAUDE_FORBIDDEN');
      }
      if (res.status === 429) throw claudeError('Claude 网页额度请求受限或已用尽，请稍后再试，并在网页确认账号额度。', 429, 'WEB_RATE_LIMIT');
      throw claudeError(`Claude 网页接口返回错误（HTTP ${res.status}），请稍后重试。`, 502, 'WEB_CLAUDE_HTTP');
    }
    if (!res.body) throw claudeError('Claude 网页接口没有返回内容，请稍后重试。', 502, 'WEB_CLAUDE_EMPTY');

    const state = { text: '', reasoning: '', stopReason: '', done: false, error: '', blocks: new Map() };
    const parser = new SseParser((frame) => {
      if (!frame.data || frame.data === '[DONE]') return;
      let event;
      try { event = JSON.parse(frame.data); } catch (_) { return; }
      if (!event || typeof event !== 'object') return;
      const type = String(event.type || '').toLowerCase();
      if (type === 'error') {
        const message = (event.error && (event.error.message || event.error.type)) || event.message || '上游返回错误';
        state.error = `Claude 网页回复失败：${String(message).slice(0, 400)}`;
      } else if (type === 'content_block_start') {
        const block = event.content_block && typeof event.content_block === 'object' ? event.content_block : {};
        state.blocks.set(event.index, block.type === 'thinking' ? 'thinking' : (block.type === 'text' ? 'text' : 'other'));
      } else if (type === 'content_block_delta') {
        const kind = state.blocks.get(event.index);
        const delta = event.delta && typeof event.delta === 'object' ? event.delta : {};
        if (kind === 'text' && delta.type === 'text_delta' && typeof delta.text === 'string') {
          state.text += delta.text;
          if (delta.text && typeof options.onTextDelta === 'function') options.onTextDelta(delta.text);
        } else if (kind === 'thinking' && (delta.type === 'thinking_delta' || delta.type === 'thinking_summary_delta')) {
          let piece = '';
          if (typeof delta.thinking === 'string') piece = delta.thinking;
          else if (typeof delta.text === 'string') piece = delta.text;
          else if (typeof delta.summary === 'string') piece = delta.summary;
          else if (delta.summary && typeof delta.summary === 'object' && typeof delta.summary.text === 'string') piece = delta.summary.text;
          if (piece) {
            state.reasoning += piece;
            if (typeof options.onReasoningDelta === 'function') options.onReasoningDelta(piece);
          }
        }
      } else if (type === 'message_delta') {
        if (event.delta && typeof event.delta.stop_reason === 'string') state.stopReason = event.delta.stop_reason;
      } else if (type === 'message_stop') {
        state.done = true;
      }
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    try {
      while (!state.done) {
        const { value, done } = await reader.read();
        if (done) break;
        parser.feed(decoder.decode(value, { stream: true }));
      }
      if (!state.done) { parser.feed(decoder.decode()); parser.end(); }
    } catch (err) {
      if (isAbort(err, signal)) throw abortError();
      throw claudeError(`读取 Claude 网页回复时网络中断（${err && err.message ? err.message : '未知错误'}）。`, 502, 'WEB_CLAUDE_STREAM');
    } finally {
      try { await reader.cancel(); } catch (_) { /* ignore */ }
    }
    if (signal && signal.aborted) throw abortError();
    if (state.error && !state.text.trim()) throw claudeError(state.error, 502, 'WEB_STREAM_ERROR');
    if (!state.text.trim() && !state.reasoning.trim()) {
      throw claudeError('Claude 网页账号返回了空回复，请稍后重试；若网页要求验证，请重新打开登录窗口完成验证。', 502, 'WEB_EMPTY_RESPONSE');
    }
    return {
      text: state.text,
      reasoning: state.reasoning,
      finishReason: /max_tokens/.test(state.stopReason) ? 'length' : 'stop',
      model: model.id,
      usage: null,
    };
  }
}

module.exports = { ClaudeWebAdapter, pickOrganization, parseClientBuild, parseApiError, CLAUDE_WEB_ORIGIN };
