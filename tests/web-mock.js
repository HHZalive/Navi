'use strict';

/**
 * 仅用于自动化测试的网页接口模拟器（DeepSeek / Claude / Gemini 上游 + GPT 浏览器页面）。
 * 不连接真实账号，也不发起任何外部网络请求。
 */

const http = require('http');
const { gunzipSync } = require('zlib');
const { deepseekHashV1_hex } = require('../src/lib/deepseek-web.js');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function sse(res, event, data) {
  if (res.destroyed || res.writableEnded) return;
  let text = '';
  if (event) text += `event: ${event}\n`;
  text += `data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`;
  res.write(text);
}

function powDigest(prefix, answer) {
  return deepseekHashV1_hex(`${prefix}${answer}`);
}

async function startWebMock(options = {}) {
  const state = {
    token: options.token || 'mock-web-token',
    port: 0,
    origin: '',
    challengeAnswer: options.challengeAnswer || 37,
    difficulty: options.difficulty || 3000,
    exp: options.exp || 1798000000,
    saltSeq: 0,
    sessionSeq: 0,
    messageSeq: 0,
    requests: [],
    sessions: [],
    completions: [],
    aborts: 0,
    sockets: new Set(),
    delayMs: options.delayMs || 0,
    forceBizError: null,
    claudeCookie: options.claudeCookie || 'sessionKey=mock-claude-session',
    claudeCompletions: [],
    geminiCookie: options.geminiCookie || '__Secure-1PSID=mock-gemini-session',
    geminiCompletions: [],
  };

  function json(res, status, payload) {
    if (res.writableEnded || res.destroyed) return;
    const text = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
    });
    res.end(text);
  }

  function authOk(req) {
    return String(req.headers.authorization || '') === `Bearer ${state.token}`;
  }

  function replyFor(prompt) {
    if (prompt.includes('连接测试')) {
      return { text: '连接成功，这是网页账号额度的回复。', reasoning: '' };
    }
    if (prompt.includes('慢速测试')) {
      return { text: '慢速回复第一段。慢速回复第二段。慢速回复第三段。慢速回复结束。', reasoning: '' };
    }
    return {
      text: '你好，网页额度已接通。',
      reasoning: '先确认用户的问题，再给出简洁答复。',
    };
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    await new Promise((resolve) => req.on('end', resolve));
    let rawBuffer = Buffer.concat(chunks);
    if (String(req.headers['content-encoding'] || '').toLowerCase() === 'gzip') {
      try { rawBuffer = gunzipSync(rawBuffer); } catch (_) { /* keep raw */ }
    }
    const raw = rawBuffer.toString('utf8');
    let body = {};
    let form = null;
    try { body = raw ? JSON.parse(raw) : {}; } catch (_) { body = {}; form = new URLSearchParams(raw); }
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname;
    state.requests.push({
      path,
      method: req.method,
      authorization: req.headers.authorization || '',
      cookie: req.headers.cookie || '',
      powHeader: req.headers['x-ds-pow-response'] || '',
      body,
      form: form ? Object.fromEntries(form.entries()) : null,
      headers: req.headers,
    });

    if (req.method === 'GET' && path === '/api/organizations') {
      if (!String(req.headers.cookie || '').includes(state.claudeCookie)) { json(res, 401, { error: 'unauthorized' }); return; }
      json(res, 200, [
        { uuid: 'org-api-only', capabilities: ['api'] },
        { uuid: 'org-chat', capabilities: ['api', 'chat'] },
      ]);
      return;
    }
    if (req.method === 'GET' && path === '/new') {
      const html = '<!doctype html><html data-git-hash="0123456789abcdef0123456789abcdef01234567" data-build-timestamp="1798000000"><body>Claude mock</body></html>';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (req.method === 'GET' && path === '/app') {
      const valid = String(req.headers.cookie || '').includes(state.geminiCookie);
      const html = valid
        ? '<!doctype html><html lang="zh-CN"><body data-index="0">"SNlM0e":"mock-at-token" "cfb2h":"mock-bl-value" "FdrFJe":"1798000000"</body></html>'
        : '<!doctype html><html><body><a href="https://accounts.google.com/ServiceLogin">Sign in</a></body></html>';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (req.method === 'POST' && /^\/api\/organizations\/[^/]+\/chat_conversations\/[^/]+\/completion$/.test(path)) {
      if (!String(req.headers.cookie || '').includes(state.claudeCookie)) { json(res, 401, { error: 'unauthorized' }); return; }
      state.claudeCompletions.push({ path, body, headers: req.headers });
      const prompt = String(body.prompt || '');
      const reply = prompt.includes('连接测试')
        ? { text: '连接成功，这是 Claude 网页账号额度的回复。', reasoning: '' }
        : { text: '你好，Claude 网页额度已接通。', reasoning: '先理解请求，再给出回答。' };
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      const emit = (obj) => res.write('data: ' + JSON.stringify(obj) + '\n\n');
      emit({ type: 'message_start', message: { role: 'assistant' } });
      let index = 0;
      if (body.thinking_mode === 'auto' && reply.reasoning) {
        emit({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '' } });
        for (const part of reply.reasoning.match(/.{1,3}/gu) || [reply.reasoning]) emit({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: part } });
        emit({ type: 'content_block_stop', index });
        index += 1;
      }
      emit({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      for (const part of reply.text.match(/.{1,2}/gu) || [reply.text]) emit({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: part } });
      emit({ type: 'content_block_stop', index });
      emit({ type: 'message_delta', delta: { stop_reason: 'end_turn' } });
      emit({ type: 'message_stop' });
      res.end();
      return;
    }
    if (req.method === 'POST' && path.endsWith('/StreamGenerate')) {
      if (!String(req.headers.cookie || '').includes(state.geminiCookie)) { res.writeHead(401); res.end('Sign in'); return; }
      let fReq = null;
      let inner = null;
      try {
        fReq = JSON.parse(form.get('f.req'));
        inner = JSON.parse(fReq[1]);
      } catch (_) { /* invalid */ }
      const prompt = inner && Array.isArray(inner[0]) ? String(inner[0][0] || '') : '';
      let modelHeader = null;
      try { modelHeader = JSON.parse(req.headers['x-goog-ext-525001261-jspb'] || 'null'); } catch (_) { modelHeader = null; }
      state.geminiCompletions.push({ path, query: Object.fromEntries(url.searchParams.entries()), prompt, form: Object.fromEntries(form.entries()), inner, modelHeader, headers: req.headers });
      const reply = prompt.includes('连接测试')
        ? { text: '连接成功，这是 Gemini 网页账号额度的回复。', thoughts: '' }
        : { text: '你好，Gemini 网页额度已接通。', thoughts: '先理解问题，再组织答复。' };
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      const steps = Array.from(reply.text).length;
      for (let step = 1; step <= steps; step += 1) {
        const candidate = [];
        candidate[0] = 'rc';
        candidate[1] = [Array.from(reply.text).slice(0, step).join('')];
        candidate[37] = [[Array.from(reply.thoughts).slice(0, Math.ceil(step * 0.6)).join('')]];
        const payload = [null, ['mock-conv', 'mock-resp'], null, null, [candidate]];
        res.write(JSON.stringify([[null, null, JSON.stringify(payload)]]) + '\n');
        await sleep(4);
      }
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      json(res, 404, { code: 404, msg: 'not found' });
      return;
    }
    if (!authOk(req)) {
      json(res, 200, {
        code: 40003,
        msg: 'Authorization Failed',
        data: null,
        toast: { content: '登录信息已失效，请重新登录' },
      });
      return;
    }

    if (path === '/api/v0/chat_session/create') {
      state.sessionSeq += 1;
      const id = `mock-session-${state.sessionSeq}`;
      state.sessions.push(id);
      json(res, 200, {
        code: 0,
        msg: '',
        data: { biz_code: 0, biz_msg: '', biz_data: { chat_session: { id, title: '', updated_at: 1798000000 }, ttl_seconds: 3600 } },
      });
      return;
    }

    if (path === '/api/v0/chat/create_pow_challenge') {
      if (body.target_path !== '/api/v0/chat/completion') {
        json(res, 200, { code: 40000, msg: 'bad target_path', data: null });
        return;
      }
      state.saltSeq += 1;
      const salt = `mock-salt-${state.saltSeq}`;
      const prefix = `${salt}_${state.exp}_`;
      json(res, 200, {
        code: 0,
        msg: '',
        data: {
          biz_code: 0,
          biz_msg: '',
          biz_data: {
            challenge: {
              algorithm: 'DeepSeekHashV1',
              challenge: powDigest(prefix, state.challengeAnswer),
              salt,
              difficulty: state.difficulty,
              signature: `mock-signature-${state.saltSeq}`,
              expire_at: state.exp,
              expire_after: 300,
            },
          },
        },
      });
      return;
    }

    if (path === '/api/v0/chat/completion') {
      let answer = null;
      try {
        answer = JSON.parse(Buffer.from(String(req.headers['x-ds-pow-response'] || ''), 'base64').toString('utf8'));
      } catch (_) { /* invalid */ }
      const prefix = `${answer && answer.salt}_${state.exp}_`;
      const validPow = Boolean(
        answer
        && answer.algorithm === 'DeepSeekHashV1'
        && answer.target_path === '/api/v0/chat/completion'
        && Number.isSafeInteger(answer.answer)
        && powDigest(prefix, answer.answer) === answer.challenge,
      );
      const requestMessageId = state.messageSeq + 1;
      const responseMessageId = state.messageSeq + 2;
      state.messageSeq = responseMessageId;
      const record = {
        answer,
        validPow,
        chatSessionId: body.chat_session_id,
        parentMessageId: body.parent_message_id === undefined ? null : body.parent_message_id,
        modelType: body.model_type,
        prompt: body.prompt,
        thinkingEnabled: body.thinking_enabled,
        requestMessageId,
        responseMessageId,
        body,
      };
      state.completions.push(record);
      if (!validPow) {
        json(res, 400, { code: 40001, msg: 'Invalid pow response', data: null });
        return;
      }
      if (state.forceBizError) {
        const info = state.forceBizError;
        state.forceBizError = null;
        json(res, info.httpStatus || 200, {
          code: info.code,
          msg: info.msg || '',
          data: info.data !== undefined ? info.data : null,
        });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      let closed = false;
      res.on('close', () => {
        if (!res.writableEnded) {
          closed = true;
          state.aborts += 1;
        }
      });
      sse(res, 'ready', { response_message_id: responseMessageId, request_message_id: requestMessageId, model_type: body.model_type || 'default' });
      sse(res, '', {
        o: 'SET',
        v: {
          response: {
            message_id: responseMessageId,
            role: 'ASSISTANT',
            thinking_enabled: Boolean(body.thinking_enabled),
            fragments: [
              { id: 0, type: 'THINK', content: '' },
              { id: 1, type: 'RESPONSE', content: '' },
            ],
            status: 'WIP',
          },
        },
      });
      const reply = replyFor(String(body.prompt || ''));
      const slow = state.delayMs > 0 && String(body.prompt || '').includes('慢速测试');
      if (body.thinking_enabled && reply.reasoning) {
        const chunks = reply.reasoning.match(/.{1,3}/gu) || [reply.reasoning];
        for (const part of chunks) {
          if (closed || res.destroyed) return;
          sse(res, '', { p: 'response/fragments/0/content', o: 'APPEND', v: part });
          if (slow) await sleep(state.delayMs);
        }
      }
      const answerChunks = slow
        ? (reply.text.match(/[^。]+。/gu) || [reply.text])
        : (reply.text.match(/.{1,2}/gu) || [reply.text]);
      for (const part of answerChunks) {
        if (closed || res.destroyed) return;
        sse(res, '', { p: 'response/fragments/1/content', o: 'APPEND', v: part });
        if (slow) await sleep(state.delayMs);
      }
      if (closed || res.destroyed) return;
      sse(res, 'finish', {});
      sse(res, 'close', { click_behavior: 'none' });
      res.end();
      return;
    }

    json(res, 404, { code: 404, msg: 'not found' });
  });

  server.on('connection', (socket) => {
    state.sockets.add(socket);
    socket.on('close', () => state.sockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  state.port = server.address().port;
  state.origin = `http://127.0.0.1:${state.port}`;

  return {
    state,
    close: () => new Promise((resolve) => {
      for (const socket of state.sockets) {
        try { socket.destroy(); } catch (_) { /* ignore */ }
      }
      server.close(() => resolve());
    }),
  };
}

function startLoginMock(options = {}) {
  const state = {
    token: options.token || 'mock-web-token',
    rotatedToken: options.rotatedToken || options.token || 'mock-web-token',
    rotateAfterMs: Number(options.rotateAfterMs) > 0 ? Number(options.rotateAfterMs) : 0,
    requests: [],
  };
  const server = http.createServer((req, res) => {
    state.requests.push({ url: req.url, method: req.method });
    if (req.url === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    const html = [
      '<!doctype html><html><head><meta charset="utf-8"><title>模拟 DeepSeek 网页登录</title></head>',
      '<body><h1>模拟网页登录入口</h1><p>自动化测试：不连接真实账号。</p>',
      '<script>localStorage.setItem("userToken", JSON.stringify({ value: ',
      JSON.stringify(state.token),
      ', __version: "1" }));',
      state.rotateAfterMs > 0
        ? `setTimeout(() => { localStorage.setItem("userToken", JSON.stringify({ value: ${JSON.stringify(state.rotatedToken)}, __version: "2" })); }, ${state.rotateAfterMs});`
        : '',
      '</script></body></html>',
    ].join('');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve({
        state,
        url: `http://127.0.0.1:${server.address().port}/login`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function startGptMock(options = {}) {
  const state = { cookieValue: options.cookieValue || 'mock-gpt-session', requests: [], chats: [] };
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Mock ChatGPT</title>
<style>body{font-family:sans-serif;padding:20px}#prompt-textarea{min-height:48px;border:1px solid #888;border-radius:8px;padding:10px}#messages>div{margin:10px 0;white-space:pre-wrap}[data-message-author-role="assistant"]{background:#eef;padding:8px}</style></head>
<body><h1>Mock ChatGPT</h1><div id="messages"></div><div id="prompt-textarea" contenteditable="true" role="textbox"></div>
<button id="composer-submit-button" disabled>Send</button><button data-testid="stop-button" style="display:none">Stop</button>
<script>
const ed=document.getElementById('prompt-textarea');
const send=document.getElementById('composer-submit-button');
const stop=document.querySelector('[data-testid="stop-button"]');
const msgs=document.getElementById('messages');
let busy=false;
ed.addEventListener('input',()=>{send.disabled=!ed.innerText.trim()||busy;});
send.addEventListener('click',()=>{
  if(send.disabled||busy)return;
  const prompt=ed.innerText.trim();
  if(!prompt)return;
  busy=true; send.disabled=true; stop.style.display='inline-block'; ed.innerText='';
  const user=document.createElement('div'); user.dataset.messageAuthorRole='user'; user.innerText=prompt; msgs.appendChild(user);
  if(prompt.includes('生图')||prompt.includes('生成图片')){
    const wrap=document.createElement('div'); wrap.className='markdown';
    const img=document.createElement('img'); img.width=320; img.height=320;
    img.onload=()=>{ setTimeout(()=>{ busy=false; stop.style.display='none'; send.disabled=!ed.innerText.trim(); }, 250); };
    const cv=document.createElement('canvas'); cv.width=320; cv.height=320;
    const ctx=cv.getContext('2d'); ctx.fillStyle='#4dd0e1'; ctx.fillRect(0,0,320,320);
    ctx.fillStyle='#0b3c49'; ctx.beginPath(); ctx.arc(160,160,90,0,Math.PI*2); ctx.fill();
    img.src=cv.toDataURL('image/png');
    wrap.appendChild(img); msgs.appendChild(wrap);
    return;
  }
  const assistant=document.createElement('div'); assistant.dataset.messageAuthorRole='assistant';
  const md=document.createElement('div'); md.className='markdown'; assistant.appendChild(md); msgs.appendChild(assistant);
  const reply=prompt.includes('连接测试')?'连接成功，这是 GPT 网页账号额度的回复。':'你好，GPT 网页额度已接通。';
  let n=0;
  const timer=setInterval(()=>{ n+=1; md.innerText=reply.slice(0,n); if(n>=reply.length){clearInterval(timer);busy=false;stop.style.display='none';send.disabled=!ed.innerText.trim();} },35);
});
</script></body></html>`;
  const loginHtml = `<!doctype html><html><head><meta charset="utf-8"><title>模拟 ChatGPT 登录</title></head><body><h1>模拟 ChatGPT 网页登录</h1><p>自动化测试：不连接真实账号。</p><script>localStorage.setItem("userToken",JSON.stringify({value:"mock-gpt-login"}));document.cookie="next-auth.session-token=${state.cookieValue}; path=/";</script></body></html>`;
  const server = http.createServer((req, res) => {
    state.requests.push({ url: req.url, cookie: req.headers.cookie || '' });
    if (req.url === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    if (req.url === '/login') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(loginHtml);
      return;
    }
    if (req.url === '/chat' || req.url === '/') {
      if (String(req.headers.cookie || '').includes(`next-auth.session-token=${state.cookieValue}`)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
      } else {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><title>ChatGPT login</title></head><body><a href="/login">Log in to ChatGPT</a></body></html>');
      }
      return;
    }
    res.writeHead(404); res.end('not found');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const origin = `http://127.0.0.1:${server.address().port}`;
      resolve({
        state,
        loginUrl: origin + '/login',
        appUrl: origin + '/chat',
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

module.exports = { startWebMock, startLoginMock, startGptMock, powDigest, sleep };
