'use strict';

/**
 * 网页账号额度反代的纯 Node 自动化测试（不启动 Electron、不使用真实账号）。
 * 运行：node tests/web-quota.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const {
  solvePow, buildPowHeaderValue, normalizeWebToken,
  DeepSeekResponseState, SseParser, readResponse, bizErrorFrom, httpErrorFrom, sha3_256_hex,
  deepseekHashV1_hex,
} = require(path.join(ROOT, 'src', 'lib', 'deepseek-web.js'));
const { WebQuotaService, buildWebPrompt } = require(path.join(ROOT, 'src', 'lib', 'web-quota.js'));
const { Store } = require(path.join(ROOT, 'src', 'lib', 'store.js'));
const {
  filterCookiesForVendor, hasLoginCookie, toElectronCookie, mapSameSite,
  findSupportedBrowser, externalProfileDir, ExternalLoginSession,
} = require(path.join(ROOT, 'src', 'lib', 'external-login.js'));
const { WEB_VENDOR_MAP } = require(path.join(ROOT, 'src', 'lib', 'web-catalog.js'));
const { ClaudeWebAdapter } = require(path.join(ROOT, 'src', 'lib', 'claude-web.js'));
const {
  normalizeProxyUrl, parseProxyServer, resolveWebProxy, createProxyResolver, createDynamicProxyFetch,
} = require(path.join(ROOT, 'src', 'lib', 'network-proxy.js'));
const { startWebMock, sleep } = require('./web-mock.js');

let passed = 0;
let failed = 0;

function check(condition, message) {
  if (condition) {
    passed += 1;
    console.log('  ✓ ' + message);
  } else {
    failed += 1;
    console.error('  ✗ ' + message);
  }
}

function section(title) {
  console.log('\n■ ' + title);
}

async function testPowAndParsing() {
  section('DeepSeekHashV1、令牌与流式解析');
  check(sha3_256_hex('') === 'a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a'
    && sha3_256_hex('abc') === '3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532', '内置纯 JS SHA3-256 符合标准测试向量（适配 Electron 无原生 sha3 摘要）');
  check(deepseekHashV1_hex('mock-salt-1_1798000000_37') === 'cff3f1f84552872b95f11802cd00c7f672379953f32de2a7bfc869ade1400054'
    && deepseekHashV1_hex('abc_123_0') === 'b70b1f4df4e82fdb216891d0da8750b121fdfa545c5d35d4f1e7d59dc9311d09', 'DeepSeekHashV1 使用 SHA3 padding 与最后 23 轮，匹配官方挑战参考向量');
  const salt = 'unit-salt';
  const expireAt = 1798000000;
  const answer = 137;
  const prefix = `${salt}_${expireAt}_`;
  const challenge = {
    algorithm: 'DeepSeekHashV1',
    challenge: deepseekHashV1_hex(`${prefix}${answer}`),
    salt,
    difficulty: 5000,
    expire_at: expireAt,
    signature: 'unit-signature',
  };
  const solved = await solvePow(challenge, { yieldEvery: 17 });
  check(solved === answer, 'PoW 求解得到预期 answer，并按 expire_at 构造前缀');
  const header = JSON.parse(Buffer.from(buildPowHeaderValue(challenge, solved), 'base64').toString('utf8'));
  check(header.algorithm === 'DeepSeekHashV1' && header.answer === answer && header.signature === 'unit-signature' && header.target_path === '/api/v0/chat/completion', 'PoW 请求头字段完整且使用 Base64(JSON)');
  let badAlgorithm = false;
  try { await solvePow({ ...challenge, algorithm: 'UnknownV9' }); } catch (err) { badAlgorithm = err.code === 'WEB_POW_UNSUPPORTED'; }
  check(badAlgorithm, '未知 PoW 算法会明确拒绝');
  check(normalizeWebToken('{"value":"mock-token-123","__version":"1"}') === 'mock-token-123', '解析网页 userToken 的 JSON 包装');
  check(normalizeWebToken('plain-token-456') === 'plain-token-456' && normalizeWebToken('{}') === '', '兼容纯字符串令牌并拒绝空对象');

  const state = new DeepSeekResponseState();
  let diff = state.apply({
    o: 'SET',
    v: { response: { message_id: 'r', fragments: [{ id: 0, type: 'THINK', content: '' }, { id: 1, type: 'RESPONSE', content: '' }] } },
  });
  check(diff.answerDelta === '' && diff.reasoningDelta === '', '整包 SET 初始化不会重复输出空片段');
  diff = state.apply({ p: 'response/fragments/0/content', o: 'APPEND', v: '先思考' });
  check(diff.reasoningDelta === '先思考' && diff.answerDelta === '', 'THINK 片段进入 reasoning');
  diff = state.apply({ p: 'response/fragments/1/content', o: 'APPEND', v: '你好' });
  check(diff.answerDelta === '你好' && diff.reasoningDelta === '', 'RESPONSE 片段进入正文');
  diff = state.apply({ p: 'response/fragments', o: 'BATCH', v: [{ p: '1/content', o: 'APPEND', v: '，世界' }] });
  check(diff.answerDelta === '，世界' && state.answer === '你好，世界', 'BATCH 相对路径增量合并正确');
  check(readResponse({ response: { thinking_content: '旧思考', content: '旧正文' } }).answer === '旧正文', '兼容扁平 response/content 旧格式');

  const state2 = new DeepSeekResponseState();
  state2.apply({ o: 'SET', v: { response: { fragments: [] } } });
  let d2 = state2.apply({ p: 'response/fragments/-1', o: 'SET', v: { type: 'RESPONSE', content: '' } });
  d2 = state2.apply({ p: 'response/fragments/-1/content', o: 'APPEND', v: '负索引回复' });
  check(d2.answerDelta === '负索引回复' && state2.answer === '负索引回复', '支持 fragments/-1 指向最后片段的协议写法');

  const frames = [];
  const parser = new SseParser((event) => frames.push(event));
  const raw = ': keep-alive\r\nevent: ready\r\ndata: {"response_message_id":"r"}\r\n\r\ndata: {"p":"response/fragments/1/content"\r\ndata: ,"o":"APPEND","v":"测试"}\r\n\r\n';
  for (let i = 0; i < raw.length; i += 3) parser.feed(raw.slice(i, i + 3));
  parser.end();
  check(frames.length === 2 && frames[0].event === 'ready' && frames[1].event === '' && JSON.parse(frames[1].data).p === 'response/fragments/1/content', 'SSE 跨 chunk、CRLF、注释与多行 data 均能解析');
  check(bizErrorFrom({ code: 40003, msg: 'Authorization Failed' }).status === 401, '网页登录失效映射为 401');
  check(httpErrorFrom(429, '<html>blocked</html>').code === 'WEB_RATE_LIMIT', '网关 429 映射为额度/频率受限');
  check(buildWebPrompt([{ role: 'system', content: '系统规则' }, { role: 'user', content: '问题' }]).includes('问题'), 'system/user 合并为网页 prompt');
}

async function testProxy() {
  section('本机回环反代与 DeepSeek 网页协议联调');
  const mock = await startWebMock({ difficulty: 3000 });
  let currentToken = 'mock-web-token';
  const service = new WebQuotaService({
    getToken: () => currentToken,
    getCookie: () => 'ds_session_id=unit-session-cookie; HWWAFSESID=unit-waf',
    getVendor: () => 'deepseek',
    upstreamBase: mock.state.origin,
  });
  await service.start();
  const base = service.baseUrl;
  const auth = { Authorization: `Bearer ${service.clientKey}`, 'Content-Type': 'application/json' };
  const postChat = (body, headers = auth, signal = undefined) => fetch(`${base}/chat/completions`, {
    method: 'POST', headers, body: JSON.stringify(body), signal,
  });
  const collectSse = (raw) => {
    let text = '';
    let reasoning = '';
    let done = false;
    for (const block of raw.split('\n\n')) {
      const line = block.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') { done = true; continue; }
      const obj = JSON.parse(payload);
      const delta = obj.choices[0].delta;
      if (delta.content) text += delta.content;
      if (delta.reasoning_content) reasoning += delta.reasoning_content;
    }
    return { text, reasoning, done };
  };
  try {
    check(base.startsWith('http://127.0.0.1:') && service.clientKey.length >= 64, '反代只监听 127.0.0.1 的随机端口并使用高熵桥接密钥');
    const noAuth = await fetch(`${base}/models`);
    check(noAuth.status === 401, '无桥接密钥访问 /v1/models 被拒绝');
    const wrongAuth = await fetch(`${base}/chat/completions`, {
      method: 'POST', headers: { ...auth, Authorization: 'Bearer wrong-key' }, body: '{}',
    });
    check(wrongAuth.status === 401, '错误桥接密钥访问 /v1/chat/completions 被拒绝');
    const modelsRes = await fetch(`${base}/models`, { headers: auth });
    const models = await modelsRes.json();
    const ids = models.data.map((item) => item.id);
    check(modelsRes.status === 200 && ids.includes('deepseek-web-default') && ids.includes('deepseek-web-expert'), '/v1/models 返回网页模型列表');

    const withTools = await postChat({ model: 'deepseek-web-default', messages: [{ role: 'user', content: '点按钮' }], tools: [{ type: 'function', function: { name: 'click' } }] });
    const toolsBody = await withTools.json();
    check(withTools.status === 422 && /tools are not supported/i.test(toolsBody.error.message), '带 tools 的请求返回可触发降级的 422 提示');
    const withImage = await postChat({
      model: 'deepseek-web-default',
      messages: [{ role: 'user', content: [{ type: 'text', text: '看图' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] }],
    });
    const imageBody = await withImage.json();
    check(withImage.status === 400 && /image input is not supported/i.test(imageBody.error.message), '带图片的请求返回可触发纯文字降级的 400 提示');
    check(mock.state.completions.length === 0, '被拒绝的 tools / 图片请求不会消耗网页额度');

    const noTokenSaved = currentToken;
    currentToken = '';
    const noLogin = await postChat({ model: 'deepseek-web-default', messages: [{ role: 'user', content: '你好' }] });
    const noLoginBody = await noLogin.json();
    check(noLogin.status === 401 && /登录/.test(noLoginBody.error.message), '未登录网页账号时明确提示先登录');
    currentToken = noTokenSaved;

    const badModel = await postChat({ model: 'no-such-web-model', messages: [{ role: 'user', content: '你好' }] });
    check(badModel.status === 400, '未知网页模型返回 400');

    const first = await postChat({
      model: 'deepseek-web-default',
      reasoning_effort: 'medium',
      messages: [{ role: 'system', content: '你是 Navi。' }, { role: 'user', content: '网页账号你好' }],
      stream: false,
    });
    const firstBody = await first.json();
    const msg = firstBody.choices && firstBody.choices[0] && firstBody.choices[0].message;
    check(first.status === 200 && msg && msg.content === '你好，网页额度已接通。' && msg.reasoning_content.includes('先确认'), '非流式请求通过本机反代返回正文与思考内容');
    const c1 = mock.state.completions[0];
    check(c1 && c1.validPow && c1.chatSessionId === mock.state.sessions[0], '适配器先创建网页会话，再携带有效 PoW 调 completion');
    check(c1 && c1.modelType === 'default' && c1.thinkingEnabled === true && c1.prompt.includes('你是 Navi。') && c1.prompt.includes('网页账号你好'), '网页请求包含 system、user、模型类型与 thinking_enabled');
    const paths = mock.state.requests.map((item) => item.path);
    check(paths.slice(0, 3).join(',') === '/api/v0/chat_session/create,/api/v0/chat/create_pow_challenge,/api/v0/chat/completion', '请求顺序为 create session → PoW challenge → completion');
    check(mock.state.requests.every((item) => item.path === '/api/v0/chat_session/create' || item.authorization === 'Bearer mock-web-token'), '上游请求仅使用已登录账号的 Bearer 令牌');
    check(mock.state.requests.every((item) => item.cookie === 'ds_session_id=unit-session-cookie; HWWAFSESID=unit-waf'), '上游请求复用登录分区的会话 Cookie（由主进程按需注入）');
    const completionReq = [...mock.state.requests].reverse().find((item) => item.path === '/api/v0/chat/completion');
    check(completionReq && completionReq.headers && completionReq.headers['x-client-version'] === '2.10.2', 'DeepSeek 请求使用当前网页端版本号 x-client-version');

    const streamRes = await postChat({
      model: 'deepseek-web-expert',
      reasoning_effort: 'none',
      messages: [{ role: 'user', content: '流式网页账号你好' }],
      stream: true,
    });
    check(streamRes.status === 200 && String(streamRes.headers.get('content-type')).includes('text/event-stream'), '流式请求返回 OpenAI SSE');
    const rawStream = await streamRes.text();
    const chunks = rawStream.split('\n\n').map((line) => line.trim()).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim());
    const streamed = collectSse(rawStream);
    const textOut = streamed.text;
    const reasoningOut = streamed.reasoning;
    const doneSeen = streamed.done;
    const c2 = mock.state.completions[mock.state.completions.length - 1];
    check(textOut === '你好，网页额度已接通。' && reasoningOut === '' && doneSeen, '流式 SSE 正文可完整重组，关闭思考时不输出 reasoning');
    check(c2.modelType === 'expert' && c2.thinkingEnabled === false, 'expert 模型与 thinking 关闭正确映射到网页字段');

    currentToken = 'expired-token';
    const expired = await postChat({ model: 'deepseek-web-default', messages: [{ role: 'user', content: '你好' }], stream: false });
    const expiredBody = await expired.json();
    check(expired.status === 401 && /登录/.test(expiredBody.error.message) && !expiredBody.error.message.includes('expired-token'), '上游登录失效映射为清晰 401，且不回显令牌');
    currentToken = 'mock-web-token';

    mock.state.forceBizError = { code: 42901, msg: 'usage quota exceeded', httpStatus: 200 };
    const quota = await postChat({ model: 'deepseek-web-default', messages: [{ role: 'user', content: '你好' }], stream: false });
    const quotaBody = await quota.json();
    check(quota.status === 429 && quotaBody.error.code === 'WEB_RATE_LIMIT' && /额度/.test(quotaBody.error.message), '网页额度用尽映射为 429 与额度提示');

    mock.state.delayMs = 80;
    const controller = new AbortController();
    const slow = await postChat({
      model: 'deepseek-web-default', reasoning_effort: 'medium',
      messages: [{ role: 'user', content: '慢速测试' }], stream: true,
    }, auth, controller.signal);
    const reader = slow.body.getReader();
    const firstChunk = await reader.read();
    controller.abort();
    try { await reader.cancel(); } catch (_) { /* ignore */ }
    await sleep(350);
    check(!firstChunk.done && mock.state.aborts >= 1, '客户端取消后同步中止上游网页流请求');
    mock.state.delayMs = 0;
    // 重新发起一次健康流，确保取消不影响后续请求。
    const afterCancel = await postChat({ model: 'deepseek-web-default', messages: [{ role: 'user', content: '网页账号你好' }], stream: true });
    const afterText = await afterCancel.text();
    const afterParsed = collectSse(afterText);
    check(afterCancel.status === 200 && afterParsed.text === '你好，网页额度已接通。' && afterParsed.done, '取消后反代仍可继续处理新的流式请求');

    currentToken = 'ds-stale-token';
    let refreshCalls = 0;
    const retryService = new WebQuotaService({
      getToken: () => currentToken,
      getCookie: () => 'ds_session_id=unit-session-cookie; HWWAFSESID=unit-waf',
      upstreamBase: mock.state.origin,
      getDeepSeekClientVersion: () => '2.99.7',
      refreshSession: async (vendor) => {
        refreshCalls += 1;
        if (vendor !== 'deepseek') return null;
        currentToken = 'mock-web-token';
        return { ok: true, token: currentToken };
      },
    });
    await retryService.start();
    try {
      const retryBase = `http://127.0.0.1:${retryService.port}/v1`;
      const retryAuth = { Authorization: `Bearer ${retryService.clientKey}`, 'Content-Type': 'application/json' };
      const retryRes = await fetch(`${retryBase}/chat/completions`, {
        method: 'POST',
        headers: retryAuth,
        body: JSON.stringify({ model: 'deepseek-web-default', messages: [{ role: 'user', content: '令牌失效重试' }], stream: false }),
      });
      const retryBody = await retryRes.json();
      const retryReq = [...mock.state.requests].reverse().find((item) => item.path === '/api/v0/chat/completion');
      check(
        retryRes.status === 200
          && retryBody.choices && retryBody.choices[0] && retryBody.choices[0].message
          && retryBody.choices[0].message.content === '你好，网页额度已接通。'
          && refreshCalls === 1
          && mock.state.requests.some((item) => item.authorization === 'Bearer ds-stale-token'),
        'DeepSeek 令牌失效时先同步登录分区，更新令牌后重试一次',
      );
      check(retryReq && retryReq.headers['x-client-version'] === '2.99.7', '网页登录页捕获的 x-client-version 可传入 DeepSeek 适配器');
    } finally {
      await retryService.stop();
      currentToken = 'mock-web-token';
    }
  } finally {
    await service.stop();
    await mock.close();
  }
}

async function testMoreProviders() {
  section('GPT / Claude / Gemini 网页额度路由与协议联调');
  const mock = await startWebMock({ difficulty: 1200 });
  const tokens = { deepseek: 'mock-web-token', gpt: 'cookie-session', claude: 'cookie-session', gemini: 'cookie-session' };
  const cookies = {
    deepseek: 'ds_session_id=unit-cookie',
    gpt: '',
    claude: mock.state.claudeCookie,
    gemini: mock.state.geminiCookie,
  };
  let gptSeen = null;
  const service = new WebQuotaService({
    getToken: (vendor) => tokens[vendor],
    getCookie: (vendor) => cookies[vendor],
    upstreamBases: { claude: mock.state.origin, gemini: mock.state.origin },
    gptChat: async (options) => {
      gptSeen = options;
      const text = options.prompt.includes('连接测试') ? '连接成功，GPT 网页额度。' : 'GPT 网页额度已接通。';
      if (options.onReasoningDelta) options.onReasoningDelta('GPT 网页思考');
      if (options.onTextDelta) options.onTextDelta(text);
      return { text, reasoning: 'GPT 网页思考', finishReason: 'stop', model: options.model, usage: null };
    },
  });
  await service.start();
  const base = service.baseUrl;
  const auth = { Authorization: `Bearer ${service.clientKey}`, 'Content-Type': 'application/json' };
  const postChat = (payload) => fetch(`${base}/chat/completions`, { method: 'POST', headers: auth, body: JSON.stringify(payload) });
  const collect = (raw) => {
    let text = '';
    let reasoning = '';
    let done = false;
    for (const block of raw.split('\n\n')) {
      const line = block.trim();
      if (!line.startsWith('data:')) continue;
      const value = line.slice(5).trim();
      if (value === '[DONE]') { done = true; continue; }
      const delta = JSON.parse(value).choices[0].delta;
      if (delta.content) text += delta.content;
      if (delta.reasoning_content) reasoning += delta.reasoning_content;
    }
    return { text, reasoning, done };
  };
  try {
    const models = await (await fetch(`${base}/models`, { headers: auth })).json();
    const ids = models.data.map((item) => item.id);
    check(['gpt-web-default', 'claude-web-haiku-5-5', 'gemini-web-3-8-flash'].every((id) => ids.includes(id)), '模型目录同时列出 GPT、Claude、Gemini 与 DeepSeek 网页模型');

    const claudeRes = await postChat({
      model: 'claude-web-haiku-5-5', reasoning_effort: 'high', stream: false,
      messages: [{ role: 'system', content: '你是 Navi。' }, { role: 'user', content: 'Claude 网页你好' }],
    });
    const claudeBody = await claudeRes.json();
    const claudeMsg = claudeBody.choices && claudeBody.choices[0].message;
    check(claudeRes.status === 200 && claudeMsg.content === '你好，Claude 网页额度已接通。' && claudeMsg.reasoning_content.includes('先理解请求'), 'Claude 网页 SSE 经本机反代转为 OpenAI 非流式回复与思考内容');
    const c = mock.state.claudeCompletions[0];
    check(c && c.path.includes('/organizations/org-chat/chat_conversations/') && c.path.endsWith('/completion'), 'Claude 选择带 chat 能力的组织并新建临时会话 completion');
    check(c.body.model === 'claude-haiku-5-5' && c.body.effort === 'high' && c.body.thinking_mode === 'auto' && c.body.create_conversation_params && c.body.create_conversation_params.is_temporary === true, 'Claude 模型、思考 effort 与临时会话参数正确映射');
    check(c.body.prompt.includes('你是 Navi。') && c.body.prompt.includes('Claude 网页你好') && Array.isArray(c.body.attachments) && c.body.files.length === 0, 'Claude prompt 包含 system 与 user，附件数组保持空结构');
    check(c.headers['anthropic-client-platform'] === 'web_claude_ai' && c.headers['anthropic-client-sha'] === '0123456789abcdef0123456789abcdef01234567' && c.headers.cookie.includes('sessionKey=mock-claude-session') && c.headers['content-encoding'] === 'gzip', 'Claude 请求携带网页客户端头、构建戳、Cookie 与 gzip 编码');

    const claudeStream = await postChat({
      model: 'claude-web-opus-3', reasoning_effort: 'high', stream: true,
      messages: [{ role: 'user', content: 'Claude 流式测试' }],
    });
    const claudeParsed = collect(await claudeStream.text());
    const c2 = mock.state.claudeCompletions[1];
    check(claudeStream.status === 200 && claudeParsed.text === '你好，Claude 网页额度已接通。' && claudeParsed.reasoning === '' && claudeParsed.done, 'Claude 流式增量重组正确，无思考模型不输出思考');
    check(c2.body.model === 'claude-3-opus-20240229' && c2.body.thinking_mode === 'off' && c2.body.create_conversation_params.paprika_mode === null, 'Claude Opus 3 映射为 thinking_mode=off');

    const geminiRes = await postChat({
      model: 'gemini-web-3-8-flash', reasoning_effort: 'medium', stream: false,
      messages: [{ role: 'system', content: '你是 Navi。' }, { role: 'user', content: 'Gemini 网页你好' }],
    });
    const geminiBody = await geminiRes.json();
    const geminiMsg = geminiBody.choices && geminiBody.choices[0].message;
    check(geminiRes.status === 200 && geminiMsg.content === '你好，Gemini 网页额度已接通。' && geminiMsg.reasoning_content.includes('先理解问题'), 'Gemini StreamGenerate 经反代返回正文与 thoughts');
    const g = mock.state.geminiCompletions[0];
    check(g && g.prompt.includes('你是 Navi。') && g.prompt.includes('Gemini 网页你好') && g.form.at === 'mock-at-token', 'Gemini 从页面参数读取 at 并提交 f.req 表单');
    check(Array.isArray(g.modelHeader) && g.modelHeader[4] === '56fdd199312815e2' && g.modelHeader[15] === 2 && typeof g.modelHeader[16] === 'string' && g.modelHeader[7] === true, 'Gemini 模型哈希、思考深度与请求 UUID 头正确映射');
    check(g.inner[45] === true && g.query.bl === 'mock-bl-value' && g.query['f.sid'] === '1798000000' && g.headers['x-same-domain'] === '1' && g.headers.cookie.includes('__Secure-1PSID='), 'Gemini 临时对话标记、页面 token 与同域 Cookie 完整传递');

    const gptRes = await postChat({
      model: 'gpt-web-default', reasoning_effort: 'low', stream: true,
      messages: [{ role: 'system', content: '你是 Navi。' }, { role: 'user', content: 'GPT 网页你好' }],
    });
    const gptParsed = collect(await gptRes.text());
    check(gptRes.status === 200 && gptParsed.text === 'GPT 网页额度已接通。' && gptParsed.reasoning.includes('GPT 网页思考') && gptParsed.done, 'GPT 浏览器传输经反代输出 OpenAI SSE 正文与思考');
    check(gptSeen && gptSeen.model === 'gpt-web-default' && gptSeen.prompt.includes('GPT 网页你好') && gptSeen.reasoningEffort === 'low', 'GPT 网页请求路由到浏览器传输并保留 prompt 与思考档位');

    const noClaudeLogin = tokens.claude;
    tokens.claude = '';
    const denied = await postChat({ model: 'claude-web-haiku-5-5', messages: [{ role: 'user', content: '你好' }], stream: false });
    const deniedBody = await denied.json();
    check(denied.status === 401 && /Claude/.test(deniedBody.error.message) && /登录/.test(deniedBody.error.message), '未登录 Claude 时按模型服务精确提示，不误用其他网页账号');
    tokens.claude = noClaudeLogin;

    const wrongModel = await postChat({ model: 'claude-web-gemini-mixed', messages: [{ role: 'user', content: '你好' }], stream: false });
    check(wrongModel.status === 400, '未知模型 ID 不会误路由到其他网页服务');
  } finally {
    await service.stop();
    await mock.close();
  }
}

async function testWebTransportFixes() {
  section('网页通道稳定性修复：代理自动发现、流式响应头与 Claude 套餐错误');
  check(normalizeProxyUrl('127.0.0.1:12002') === 'http://127.0.0.1:12002' && normalizeProxyUrl('socks5://127.0.0.1:1080') === '', '本机代理地址规范化并忽略暂不支持的 SOCKS 地址');
  check(parseProxyServer('http=127.0.0.1:7890;https=127.0.0.1:12002') === 'http://127.0.0.1:12002', 'Windows 分协议系统代理优先采用 HTTPS 项');
  const seenPorts = [];
  const fromEnv = await resolveWebProxy({
    env: { HTTPS_PROXY: 'http://127.0.0.1:7890' },
    includeSystem: false,
    probe: async (_host, port) => { seenPorts.push(port); return port === 7890; },
  });
  check(fromEnv.source === 'env' && fromEnv.url === 'http://127.0.0.1:7890' && seenPorts.join(',') === '7890', '环境变量代理经 CONNECT 探测后生效');
  const fromLocal = await resolveWebProxy({
    env: {},
    includeSystem: false,
    ports: [1111, 12002, 7890],
    probe: async (_host, port) => port === 12002,
  });
  check(fromLocal.source === 'local' && fromLocal.url === 'http://127.0.0.1:12002', '未配置系统代理时自动发现可用的本机 HTTP 代理端口');
  const direct = await resolveWebProxy({
    env: {},
    includeSystem: false,
    ports: [1111, 2222],
    probe: async () => false,
  });
  check(direct.source === 'direct' && direct.url === '', '没有可用代理时保持直连，不误用其他本地服务');
  const preferred = await resolveWebProxy({
    env: {},
    includeSystem: false,
    preferred: 'http://127.0.0.1:12003',
    ports: [12002, 12004],
    probe: async () => false,
  });
  check(preferred.source === 'direct', '缓存代理失效后会继续重新扫描，不会继续使用旧端口');
  let iKuuuPort = 12003;
  const resolver = createProxyResolver({
    env: {},
    includeSystem: false,
    ports: [12002, 12003, 12004, 12005],
    probe: async (_host, port) => port === iKuuuPort,
  });
  const firstProxy = await resolver.resolve();
  iKuuuPort = 12004;
  const secondProxy = await resolver.resolve();
  const cachedProxy = await resolver.resolve();
  check(firstProxy.url === 'http://127.0.0.1:12003' && secondProxy.url === 'http://127.0.0.1:12004' && cachedProxy.source === 'cached', 'iKuuuVPN 重连换端口后自动发现新 HTTP 代理端口，并在端口稳定时走快速缓存');

  let proxySwitch = 'http://127.0.0.1:12003';
  let forceRefreshSeen = false;
  const fetchCalls = [];
  const dynamicFetch = createDynamicProxyFetch(async ({ force } = {}) => {
    if (force) {
      forceRefreshSeen = true;
      proxySwitch = 'http://127.0.0.1:12004';
    }
    return { url: proxySwitch };
  }, async (_url, options) => {
    fetchCalls.push(Boolean(options.dispatcher));
    if (fetchCalls.length === 1) throw new Error('proxy connection failed');
    return 'ok';
  });
  const retried = await dynamicFetch('https://claude.ai/api/organizations', { method: 'GET' });
  await dynamicFetch.close();
  check(retried === 'ok' && forceRefreshSeen && fetchCalls.length === 2 && fetchCalls[1] === true, '动态代理 fetch 遇连接失败时强制重新探测并自动重试一次');

  const fakeClaudeFetch = async (url) => {
    if (/\/api\/organizations$/.test(String(url))) {
      return new Response(JSON.stringify([{ uuid: 'org-test', capabilities: ['chat'] }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (/\/new$/.test(String(url))) {
      return new Response('<html data-git-hash="0123456789abcdef0123456789abcdef01234567" data-build-timestamp="1798000000"></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }
    return new Response(JSON.stringify({
      type: 'error',
      error: { type: 'permission_error', message: '您当前的套餐无法使用此模型。', details: { error_code: 'model_not_available', action: 'upgrade' } },
    }), { status: 403, headers: { 'Content-Type': 'application/json' } });
  };
  const claude = new ClaudeWebAdapter({ cookie: 'sessionKey=unit-test', fetchImpl: fakeClaudeFetch });
  let modelError = null;
  try {
    await claude.chat({ model: 'claude-web-opus-3', prompt: '你好' });
  } catch (err) {
    modelError = err;
  }
  check(modelError && modelError.code === 'WEB_CLAUDE_MODEL_UNAVAILABLE' && /套餐/.test(modelError.message) && !/Cloudflare/.test(modelError.message), 'Claude 403 套餐不支持明确提示换模型/升级，不再误报 Cloudflare 拦截');

  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const service = new WebQuotaService({
    getToken: () => 'mock-web-token',
    gptChat: async (options) => {
      await gate;
      if (options.onTextDelta) options.onTextDelta('延迟生成的正文');
      return { text: '延迟生成的正文', reasoning: '', finishReason: 'stop', model: options.model, usage: null };
    },
  });
  await service.start();
  try {
    const started = Date.now();
    const responsePromise = fetch(`${service.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${service.clientKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-web-default', stream: true, messages: [{ role: 'user', content: '延迟测试' }] }),
    });
    const res = await Promise.race([
      responsePromise,
      sleep(1200).then(() => { throw new Error('stream headers timeout'); }),
    ]);
    const elapsed = Date.now() - started;
    release();
    const raw = await res.text();
    check(elapsed < 1000 && String(res.headers.get('content-type')).includes('text/event-stream'), '流式请求在浏览器首段正文产出前先返回 SSE 响应头，避免等待正文时误报连接超时');
    check(raw.includes('延迟生成的正文') && raw.includes('[DONE]'), '提前返回响应头后正文仍完整流式输出并正常结束');
  } finally {
    await service.stop();
  }
}

async function testDeepSeekSessionReuse() {
  section('DeepSeek 网页会话复用与链式续聊');
  const mock = await startWebMock({ difficulty: 1200 });
  let persisted = null;
  const sessionCallbacks = {
    getDeepSeekSession: () => persisted,
    setDeepSeekSession: (value) => { persisted = value ? { ...value } : null; },
  };
  let service = new WebQuotaService({
    getToken: () => 'mock-web-token',
    getCookie: () => 'ds_session_id=unit-cookie',
    upstreamBase: mock.state.origin,
    ...sessionCallbacks,
  });
  await service.start();
  const post = (base, key, body) => fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const countCreates = () => mock.state.requests.filter((item) => item.path === '/api/v0/chat_session/create').length;
  try {
    const first = await post(service.baseUrl, service.clientKey, {
      model: 'deepseek-web-default', stream: false,
      messages: [{ role: 'user', content: '第一问' }],
    });
    const firstBody = await first.json();
    const reply1 = firstBody.choices[0].message.content;
    const c1 = mock.state.completions[0];
    check(first.status === 200 && c1.chatSessionId === mock.state.sessions[0] && c1.parentMessageId === null && c1.prompt === '第一问', '新对话第一条消息创建一个网页会话，parent_message_id 为 null');
    check(persisted && persisted.sessionId === c1.chatSessionId && persisted.parentMessageId === c1.responseMessageId && persisted.nextHistoryCount === 2, '首轮成功后记录会话 ID 与 ready 帧返回的 assistant 消息 ID');

    const createsAfterFirst = countCreates();
    const second = await post(service.baseUrl, service.clientKey, {
      model: 'deepseek-web-default', stream: false,
      messages: [
        { role: 'user', content: '第一问' },
        { role: 'assistant', content: reply1 },
        { role: 'user', content: '第二问' },
      ],
    });
    const secondBody = await second.json();
    const c2 = mock.state.completions[1];
    check(second.status === 200 && c2.chatSessionId === c1.chatSessionId && c2.parentMessageId === c1.responseMessageId, '续聊复用同一个 chat_session_id，并把 parent_message_id 指向上一轮 assistant 消息');
    check(countCreates() === createsAfterFirst, '续聊不再调用 chat_session/create');
    check(c2.prompt === '第二问' && !c2.prompt.includes('第一问') && !c2.prompt.includes(reply1), '续聊只发送当前用户消息，不重发之前的对话记录');
    check(persisted.parentMessageId === c2.responseMessageId && persisted.nextHistoryCount === 4, '续聊成功后推进 parent_message_id 与历史计数');

    const stateless = await post(service.baseUrl, service.clientKey, {
      model: 'deepseek-web-default', stream: false, web_stateless: true,
      messages: [{ role: 'user', content: '这是连接测试，请只回复：连接成功' }],
    });
    await stateless.json();
    const cTest = mock.state.completions[2];
    check(cTest.chatSessionId !== c1.chatSessionId && persisted.sessionId === c1.chatSessionId && persisted.parentMessageId === c2.responseMessageId, '连接测试使用独立会话，不改写当前对话的会话状态');

    const third = await post(service.baseUrl, service.clientKey, {
      model: 'deepseek-web-default', stream: false,
      messages: [
        { role: 'user', content: '第一问' },
        { role: 'assistant', content: reply1 },
        { role: 'user', content: '第二问' },
        { role: 'assistant', content: secondBody.choices[0].message.content },
        { role: 'user', content: '第三问' },
      ],
    });
    const thirdBody = await third.json();
    const c3 = mock.state.completions[3];
    check(third.status === 200 && c3.chatSessionId === c1.chatSessionId && c3.parentMessageId === c2.responseMessageId && c3.prompt === '第三问', '第三轮继续复用同一网页会话并推进父消息');
    check(persisted.nextHistoryCount === 6, '第三轮后历史计数更新为 6');

    await service.stop();
    service = new WebQuotaService({
      getToken: () => 'mock-web-token',
      getCookie: () => 'ds_session_id=unit-cookie',
      upstreamBase: mock.state.origin,
      ...sessionCallbacks,
    });
    await service.start();
    const fourth = await post(service.baseUrl, service.clientKey, {
      model: 'deepseek-web-default', stream: false,
      messages: [
        { role: 'user', content: '第一问' },
        { role: 'assistant', content: reply1 },
        { role: 'user', content: '第二问' },
        { role: 'assistant', content: secondBody.choices[0].message.content },
        { role: 'user', content: '第三问' },
        { role: 'assistant', content: thirdBody.choices[0].message.content },
        { role: 'user', content: '第四问' },
      ],
    });
    await fourth.json();
    const c4 = mock.state.completions[4];
    check(fourth.status === 200 && c4.chatSessionId === c1.chatSessionId && c4.parentMessageId === c3.responseMessageId && c4.prompt === '第四问', '重启后沿用持久化的会话 ID 与父消息，继续同一网页会话');

    const createsBeforeNew = countCreates();
    const fresh = await post(service.baseUrl, service.clientKey, {
      model: 'deepseek-web-default', stream: false,
      messages: [{ role: 'user', content: '新的对话' }],
    });
    const freshBody = await fresh.json();
    const cFresh = mock.state.completions[5];
    check(fresh.status === 200 && cFresh.chatSessionId !== c1.chatSessionId && cFresh.parentMessageId === null && cFresh.prompt === '新的对话' && countCreates() === createsBeforeNew + 1, '开始新对话时新建网页会话，parent_message_id 重置为 null');

    mock.state.forceBizError = { code: 40000, msg: 'invalid chat session', httpStatus: 200 };
    const createsBeforeRecover = countCreates();
    const recovered = await post(service.baseUrl, service.clientKey, {
      model: 'deepseek-web-default', stream: false,
      messages: [
        { role: 'user', content: '新的对话' },
        { role: 'assistant', content: freshBody.choices[0].message.content },
        { role: 'user', content: '失效后继续' },
      ],
    });
    const recoveredBody = await recovered.json();
    const failedAttempt = mock.state.completions[6];
    const retried = mock.state.completions[7];
    check(recovered.status === 200 && failedAttempt.chatSessionId === cFresh.chatSessionId && failedAttempt.parentMessageId === cFresh.responseMessageId && failedAttempt.prompt === '失效后继续', '会话失效时先按原会话续聊一次');
    check(retried.chatSessionId !== cFresh.chatSessionId && retried.parentMessageId === null && retried.prompt.includes('新的对话') && retried.prompt.includes('失效后继续') && countCreates() === createsBeforeRecover + 1, '会话失效后新建网页会话并携带完整历史重试一次');
    check(recoveredBody.choices[0].message.content === '你好，网页额度已接通。' && persisted.sessionId === retried.chatSessionId && persisted.parentMessageId === retried.responseMessageId, '兜底重试成功后记录新会话，后续可继续复用');
  } finally {
    await service.stop();
    await mock.close();
  }
}

function testStore() {
  section('配置存储：令牌加密、网页来源校验与原有 API 来源隔离');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-web-store-'));
  try {
    const crypto = {
      encrypt: (plain) => 'testenc:' + Buffer.from(plain, 'utf8').toString('base64'),
      decrypt: (value) => value.startsWith('testenc:') ? Buffer.from(value.slice(8), 'base64').toString('utf8') : '',
    };
    const store = new Store({ dataDir: dir, crypto }).init();
    const cfg = store.getConfig();
    check(cfg.provider === 'deepseek' && cfg.providers.web && cfg.providers.web.model === 'deepseek-web-default' && cfg.version === 5, '新增 web 来源，原有默认 provider 与配置版本保持不变');
    const before = store.updateSettings({ provider: 'web', providers: { web: { model: 'deepseek-web-default', baseUrl: 'http://evil.invalid/v1', apiKey: 'should-not-save' } } });
    check(before.ok === false && /登录/.test(before.error), '未登录时不能保存并切换到网页来源');
    check(store.getConfig().providers.web.baseUrl === '' && store.getConfig().providers.web.apiKeyEnc === '', '渲染器不能覆盖网页反代地址或注入桥接密钥');
    store.setWebProxyBaseUrl('http://127.0.0.1:45678/v1');
    check(store.getConfig().providers.web.baseUrl === 'http://127.0.0.1:45678/v1', '回环反代地址写入 web 来源');
    const token = 'mock-secret-web-token-123';
    check(store.setWebAuthToken(token) === true && store.setWebAuthToken(token) === false, '网页令牌写入会加密且相同令牌不重复写盘');
    const disk = fs.readFileSync(path.join(dir, 'config.json'), 'utf8');
    check(!disk.includes(token) && disk.includes('testenc:'), '磁盘配置不含网页令牌明文');
    const safe = store.getSafeSettings();
    check(safe.providers.web.web.loggedIn === true && !JSON.stringify(safe).includes(token) && safe.providers.web.apiKeyEnc === undefined, '返回设置时只暴露登录状态，不回传令牌');
    const saved = store.updateSettings({
      provider: 'web',
      providers: {
        web: { model: 'deepseek-web-expert', baseUrl: 'http://127.0.0.1:1/evil', apiKey: 'bridge-injected' },
        deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash', apiKey: 'sk-original-style-key' },
      },
    });
    check(saved.ok === true && store.getConfig().provider === 'web' && store.getConfig().providers.web.model === 'deepseek-web-expert', '已登录后可保存并切换到网页来源及所选模型');
    check(store.getConfig().providers.web.baseUrl === 'http://127.0.0.1:45678/v1' && store.getConfig().providers.web.apiKeyEnc === '', '保存网页设置不会改动反代地址或桥接密钥');
    check(store.getApiKey('deepseek') === 'sk-original-style-key' && store.getWebAuthToken() === token, '原有 API Key 加密存储保持正常，网页令牌独立存放');
    store.clearWebAuth();
    check(store.hasWebAuth() === false && store.getWebAuthToken() === '', '退出网页账号会清除加密令牌');
    store.setWebAuthToken('claude', 'cookie-session');
    store.setWebAuthToken('gemini', 'cookie-session');
    store.setWebAuthToken('gpt', 'cookie-session');
    store.setWebAuthToken('deepseek', token);
    const multiSafe = store.getSafeSettings().providers.web.web;
    check(multiSafe.accounts.claude.loggedIn && multiSafe.accounts.gemini.loggedIn && multiSafe.accounts.gpt.loggedIn && multiSafe.accounts.deepseek.loggedIn, '四个网页服务分别保存独立登录状态');
    const switched = store.updateSettings({ provider: 'web', providers: { web: { webProvider: 'claude', model: 'claude-web-sonnet-5-5' } } });
    check(switched.ok && store.getSafeSettings().providers.web.web.provider === 'claude' && store.getSafeSettings().providers.web.web.loggedIn, '可切换到 Claude 网页来源并沿用该服务登录态');
    const wrongVendorModel = store.updateSettings({ provider: 'web', providers: { web: { webProvider: 'gpt', model: 'gemini-web-3-8-flash' } } });
    check(wrongVendorModel.ok === false && /GPT/.test(wrongVendorModel.error), '模型与所选网页服务不匹配时拒绝保存');
    store.clearWebAuth('claude');
    check(!store.hasWebAuth('claude') && store.hasWebAuth('gemini') && store.hasWebAuth('gpt') && store.hasWebAuth('deepseek'), '退出一个网页服务不会清除其他网页账号');
    store.setDeepSeekSession({ sessionId: 'mock-session-9', parentMessageId: 12, nextHistoryCount: 4 });
    const reloaded = new Store({ dataDir: dir, crypto }).init();
    const persistedSession = reloaded.getDeepSeekSession();
    check(persistedSession && persistedSession.sessionId === 'mock-session-9' && persistedSession.parentMessageId === 12 && persistedSession.nextHistoryCount === 4, 'DeepSeek 网页会话状态随对话持久化，重启后可继续复用');
    reloaded.clearConversation();
    check(reloaded.getDeepSeekSession() === null && reloaded.getConversation().messages.length === 0, '新建对话会清除已保存的 DeepSeek 网页会话状态');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function testExternalLoginHelpers() {
  section('外部浏览器登录：Cookie 过滤、登录判定与导入格式');
  const all = [
    { name: '__Secure-next-auth.session-token', value: 'gpt-session', domain: '.chatgpt.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', session: false, expires: 1798000000 },
    { name: '__Secure-next-auth.session-token.0', value: 'gpt-chunk', domain: '.chatgpt.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', session: false, expires: 1798000000 },
    { name: 'oai-did', value: 'device', domain: 'chatgpt.com', path: '/', secure: true, httpOnly: false, sameSite: 'Lax', session: true, expires: -1 },
    { name: 'sessionKey', value: 'claude-session', domain: '.claude.ai', path: '/', secure: true, httpOnly: true, sameSite: 'None', session: false, expires: 1798000000 },
    { name: '__Secure-1PSID', value: 'gemini-session', domain: '.google.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', session: true, expires: -1 },
    { name: '__Host-other', value: 'host-cookie', domain: 'chatgpt.com', path: '/', secure: true, httpOnly: true, sameSite: 'Strict', session: true, expires: -1 },
    { name: 'unrelated', value: 'leave-me', domain: '.example.com', path: '/', secure: true, httpOnly: false, sameSite: 'Lax', session: true, expires: -1 },
  ];
  const gptCookies = filterCookiesForVendor(all, WEB_VENDOR_MAP.gpt);
  check(gptCookies.length === 4 && gptCookies.every((c) => /chatgpt\.com$/i.test(String(c.domain).replace(/^\./, ''))), '只提取所选网页服务域名下的 Cookie（含 openai.com / chatgpt.com）');
  check(hasLoginCookie(gptCookies, WEB_VENDOR_MAP.gpt) && hasLoginCookie(all, WEB_VENDOR_MAP.claude) && hasLoginCookie(all, WEB_VENDOR_MAP.gemini), 'GPT 分块 session-token、Claude sessionKey、Gemini __Secure-1PSID 均能识别为已登录');
  check(!hasLoginCookie(gptCookies.filter((c) => c.name === 'oai-did'), WEB_VENDOR_MAP.gpt), '仅有设备 Cookie 不会被误判为已登录');

  const details = toElectronCookie(all[0]);
  check(details && details.url === 'https://chatgpt.com/' && details.domain === '.chatgpt.com' && details.secure === true && details.httpOnly === true && details.expirationDate === 1798000000 && details.sameSite === 'lax', 'Cookie 转为 Electron cookies.set 格式，保留域名/安全/过期与 SameSite');
  const sessionDetails = toElectronCookie(all[2]);
  check(sessionDetails && sessionDetails.expirationDate === undefined && sessionDetails.domain === 'chatgpt.com', '会话 Cookie 不写 expirationDate，host-only Cookie 保留原始 domain');
  check(mapSameSite('None') === 'no_restriction' && mapSameSite('Strict') === 'strict' && mapSameSite('') === 'unspecified', 'CDP SameSite 映射为 Electron 枚举');
  check(externalProfileDir('C:\\data\\Navi', 'gpt') === path.join('C:\\data\\Navi', 'web-login-browser', 'gpt'), '外部登录专用 profile 位于 Navi 数据目录的 web-login-browser 下');
  const externalProxy = new ExternalLoginSession({ vendor: WEB_VENDOR_MAP.gpt, proxyUrl: 'http://127.0.0.1:12003' });
  check(externalProxy.proxyUrl === 'http://127.0.0.1:12003', '外部系统浏览器登录会话接收当前 VPN 代理地址，登录窗口不会直连');
  const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-browser-detect-'));
  try {
    const fakeExe = path.join(fakeDir, 'fake-chrome.exe');
    fs.writeFileSync(fakeExe, '');
    if (process.platform !== 'win32') fs.chmodSync(fakeExe, 0o755); // Linux 浏览器候选要求可执行权限
    const detected = findSupportedBrowser({ NAVI_EXTERNAL_BROWSER: fakeExe });
    check(detected && detected.path === fakeExe && (detected.name === '指定浏览器' || detected.name === '自定义浏览器'), '支持通过 NAVI_EXTERNAL_BROWSER 指定受支持浏览器路径');
    const missingBrowserEnv = {
      ProgramFiles: path.join(fakeDir, 'none1'),
      'ProgramFiles(x86)': path.join(fakeDir, 'none2'),
      LOCALAPPDATA: path.join(fakeDir, 'none3'),
    };
    const noBrowser = process.platform === 'linux'
      ? findSupportedBrowser({}, [
        { path: path.join(fakeDir, 'missing-chrome'), name: 'Google Chrome' },
        { path: path.join(fakeDir, 'missing-chromium'), name: 'Chromium' },
      ])
      : findSupportedBrowser(missingBrowserEnv);
    check(noBrowser === null, '找不到 Chrome / Edge 时返回空，主进程会给出明确提示');
  } finally {
    fs.rmSync(fakeDir, { recursive: true, force: true });
  }

  const deepseekCookies = filterCookiesForVendor([
    { name: 'ds_session_id', value: 'ds-cookie', domain: '.deepseek.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', session: true, expires: -1 },
    { name: 'unrelated', value: 'x', domain: '.example.com', path: '/', secure: true, httpOnly: false, sameSite: 'Lax', session: true, expires: -1 },
  ], WEB_VENDOR_MAP.deepseek);
  check(deepseekCookies.length === 1 && deepseekCookies[0].name === 'ds_session_id', 'DeepSeek 外部浏览器登录只导入 deepseek.com 域下的 Cookie');

  let currentToken = JSON.stringify({ value: 'ds-first-token', __version: '1' });
  let currentReady = 'complete';
  const commands = [];
  const captured = [];
  const externalDeepSeek = new ExternalLoginSession({
    vendor: WEB_VENDOR_MAP.deepseek,
    loginUrl: 'https://chat.deepseek.com/',
    dataDir: 'C:\\data\\Navi',
    stableMs: 60,
    onCookies: async (cookies, info) => {
      captured.push({ cookies: cookies.slice(), info: { ...info } });
      return true;
    },
  });
  externalDeepSeek.running = true;
  externalDeepSeek.cdp = {
    async send(method, params = {}, _timeoutMs, sessionId = '') {
      commands.push({ method, params, sessionId });
      if (method === 'Target.getTargets') {
        return {
          targetInfos: [
            { type: 'page', targetId: 'page-1', url: 'https://chat.deepseek.com/sign_in' },
            { type: 'page', targetId: 'page-2', url: 'about:blank' },
          ],
        };
      }
      if (method === 'Target.attachToTarget') return { sessionId: 'cdp-page-session' };
      if (method === 'Runtime.evaluate') {
        return { result: { value: { token: currentToken, readyState: currentReady, href: 'https://chat.deepseek.com/' } } };
      }
      if (method === 'Storage.getCookies') {
        return {
          cookies: [
            { name: 'ds_session_id', value: 'ds-cookie', domain: '.deepseek.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', session: true, expires: -1 },
            { name: 'unrelated', value: 'x', domain: '.example.com', path: '/', secure: true, httpOnly: false, sameSite: 'Lax', session: true, expires: -1 },
          ],
        };
      }
      return {};
    },
  };
  externalDeepSeek.close = async () => {
    externalDeepSeek.running = false;
    externalDeepSeek.closing = true;
    externalDeepSeek._finalize();
  };
  externalDeepSeek._handleCdpEvent({
    method: 'Network.requestWillBeSent',
    params: { request: { url: 'https://chat.deepseek.com/api/v0/users/current', headers: { 'X-Client-Version': '2.11.0' } } },
  });
  externalDeepSeek._handleCdpEvent({
    method: 'Network.requestWillBeSent',
    params: { request: { url: 'https://chat.deepseek.com/static/app.js', headers: { 'x-client-version': '9.9.9' } } },
  });
  externalDeepSeek._handleCdpEvent({
    method: 'Network.requestWillBeSent',
    params: { request: { url: 'https://chat.deepseek.com/api/v0/users/current', headers: { 'x-client-version': 'bad value!' } } },
  });
  check(externalDeepSeek.clientVersion === '2.11.0', '外部浏览器登录时从 DeepSeek API 请求头捕获有效的 x-client-version，忽略非 API 请求与非法值');
  try {
    await externalDeepSeek._poll();
    check(captured.length === 0 && externalDeepSeek.lastToken === 'ds-first-token', '外部浏览器首次读到 DeepSeek userToken 后等待令牌稳定');
    await externalDeepSeek._poll();
    check(captured.length === 0, '令牌稳定前不会保存登录或关闭系统浏览器');
    currentReady = 'loading';
    await externalDeepSeek._poll();
    check(externalDeepSeek.lastToken === '' && captured.length === 0, '登录页跳转加载期间不保存令牌');
    currentReady = 'complete';
    await externalDeepSeek._poll();
    check(externalDeepSeek.lastToken === 'ds-first-token' && captured.length === 0, '页面加载完成后重新开始令牌稳定计时');
    currentToken = JSON.stringify({ value: 'ds-rotated-token', __version: '2' });
    await externalDeepSeek._poll();
    check(externalDeepSeek.lastToken === 'ds-rotated-token' && captured.length === 0, '官网轮换 userToken 后重新计时，避免保存旧令牌');
    await sleep(80);
    await externalDeepSeek._poll();
    check(captured.length === 1 && captured[0].info.token === 'ds-rotated-token' && captured[0].info.clientVersion === '2.11.0' && captured[0].cookies.length === 1 && captured[0].cookies[0].name === 'ds_session_id', '令牌稳定后回调收到 DeepSeek userToken、捕获的初始客户端版本号与导入的 Cookie');
    check(commands.some((item) => item.method === 'Target.attachToTarget' && item.params.flatten === true)
      && commands.some((item) => item.method === 'Network.enable' && item.sessionId === 'cdp-page-session')
      && commands.some((item) => item.method === 'Runtime.evaluate' && item.sessionId === 'cdp-page-session'), '通过系统浏览器页面目标的 CDP 会话启用网络监听并读取 localStorage');
    check(externalDeepSeek.running === false, '外部浏览器登录完成后关闭登录会话');
  } finally {
    externalDeepSeek._finalize();
  }
}

async function main() {
  await testPowAndParsing();
  await testProxy();
  await testDeepSeekSessionReuse();
  await testMoreProviders();
  await testWebTransportFixes();
  testStore();
  await testExternalLoginHelpers();
  console.log(`\n结果：${passed} 通过，${failed} 失败`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
