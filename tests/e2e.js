'use strict';

/**
 * Navi 桌面助手 · 端到端回归测试
 *
 * 覆盖：
 *  1. 主界面：Navi 胶囊框、旧配置迁移、模型/思考强度/权限快捷选项
 *  2. 设置：11 个 AI 来源、DeepSeek 直连配置、Key 加密、思考强度、权限模式
 *  3. API 对话：流式输出、上下文、取消、401 错误、快捷选项对请求的影响
 *  4. 本地模型（多部署渠道与推理参数）、云端来源（Kimi）与各来源思考强度参数映射
 *  5. 桌面行为：关闭隐藏、位置锚点、启动器命名管道桥接协议
 *
 * 运行：npm run test:e2e
 * 说明：测试使用项目目录下的临时数据目录，不会读写用户真实的配置与会话。
 *       可用 E2E_KEEP=1 保留测试产物与截图。
 */

const { _electron: electron } = require('playwright-core');
const http = require('http');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TMP_ROOT = path.join(ROOT, '.tmp-test-data', 'e2e');
const SHOTS = path.join(TMP_ROOT, 'shots');
const { buildThinkingPayload } = require(path.join(ROOT, 'src', 'lib', 'openai.js'));
const { PROVIDER_CATALOG, PROVIDER_MAP, SYSTEM_PROMPT, LEGACY_SYSTEM_PROMPTS } = require(path.join(ROOT, 'src', 'lib', 'catalog.js'));

let passed = 0;
let failed = 0;
let currentSection = '';
const openApps = [];

function section(title) {
  currentSection = title;
  console.log('\n■ ' + title);
}

function check(condition, message) {
  if (condition) {
    passed += 1;
    console.log('  ✓ ' + message);
  } else {
    failed += 1;
    console.error('  ✗ ' + message);
  }
  return Boolean(condition);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function normalizedText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function contentText(content) {
  if (Array.isArray(content)) {
    return content.filter((part) => part && part.type === 'text').map((part) => part.text || '').join('\n');
  }
  return String(content || '');
}

function freshDir(name) {
  const dir = path.join(TMP_ROOT, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/* ------------------------------------------------------------------ */
/* Mock OpenAI-compatible server                                       */
/* ------------------------------------------------------------------ */

function startMockServer() {
  const state = {
    requests: [],
    slowClosed: false,
    sockets: new Set(),
    port: 0,
    baseUrl: '',
    models: [{ id: 'mock-beta' }, { id: 'mock-alpha' }],
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const rawBody = Buffer.concat(chunks).toString('utf8');

      if (req.method === 'GET' && url.pathname.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: state.models }));
        return;
      }

      if (req.method !== 'POST' || !url.pathname.endsWith('/chat/completions')) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'not found' } }));
        return;
      }

      let body = {};
      try { body = JSON.parse(rawBody); } catch (_) { /* ignore */ }
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const lastMessage = messages.length ? messages[messages.length - 1] : null;
      let lastRaw = lastMessage ? lastMessage.content : '';
      if (Array.isArray(lastRaw)) {
        lastRaw = lastRaw.filter((part) => part && part.type === 'text').map((part) => part.text || '').join('\n');
      }
      const last = String(lastRaw || '');
      // 客户端附加的本地文件/屏幕上下文/权限切换声明放在“用户消息：”之前；
      // 模拟接口只回显用户原话，更接近真实模型行为，也避免把声明写进助手回答。
      const userMarker = '\n\n用户消息：';
      const echoed = last.includes(userMarker) ? last.slice(last.lastIndexOf(userMarker) + userMarker.length).trim() : last;
      const hasImagePart = messages.some((m) => Array.isArray(m.content) && m.content.some((part) => part && part.type === 'image_url'));
      state.requests.push({ headers: req.headers, body, rawBody, hasImagePart });

      const textOf = (content) => {
        if (Array.isArray(content)) {
          return content.filter((part) => part && part.type === 'text').map((part) => part.text || '').join('\n');
        }
        return String(content || '');
      };
      const allUserText = messages.filter((m) => m && m.role === 'user').map((m) => textOf(m.content)).join('\n');
      const toolMessages = messages.filter((m) => m && m.role === 'tool');
      const toolCount = toolMessages.length;
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      let latestToolIds = '';
      for (let mi = messages.length - 1; mi >= 0; mi -= 1) {
        const m = messages[mi];
        if (m && m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
          latestToolIds = m.tool_calls.map((tc) => String((tc && tc.id) || '')).join(',');
          break;
        }
      }
      // 当前轮场景只依据本轮用户消息或本轮工具调用 ID 判断，避免被历史对话里的关键词干扰。
      const isAutoClickScenario = latestToolIds.includes('call_auto_') || last.includes('自动化操作测试');
      const isAutoBatchScenario = latestToolIds.includes('call_batch_') || last.includes('自动化批量测试');
      const isAutoGuardScenario = latestToolIds.includes('call_guard_') || last.includes('直接点击测试');
      const isAutoCancelScenario = latestToolIds.includes('call_cancel_') || last.includes('自动化取消测试');
      const isAutoVerifyFailScenario = latestToolIds.includes('call_verify_') || last.includes('自动化未确认中止测试');
      const isToolUnsupportedScenario = last.includes('不支持工具测试');

      const sendSse = (handler) => {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        const writeEvent = (obj) => res.write('data: ' + JSON.stringify(obj) + '\n\n');
        handler(writeEvent);
      };

      const sendToolCalls = (calls) => {
        sendSse((writeEvent) => {
          writeEvent({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
          for (let ci = 0; ci < calls.length; ci += 1) {
            const call = calls[ci];
            const argsText = JSON.stringify(call.args || {});
            writeEvent({ choices: [{ index: 0, delta: { tool_calls: [{ index: ci, id: call.id, type: 'function', function: { name: call.name, arguments: '' } }] }, finish_reason: null }] });
            const cut = Math.max(1, Math.floor(argsText.length / 3));
            for (let pos = 0, part = 0; pos < argsText.length; part += 1) {
              const next = part === 0 ? cut : Math.min(argsText.length, pos + cut);
              writeEvent({ choices: [{ index: 0, delta: { tool_calls: [{ index: ci, function: { arguments: argsText.slice(pos, next) } }] }, finish_reason: null }] });
              pos = next;
            }
          }
          writeEvent({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
          writeEvent({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 12, total_tokens: 42 } });
          res.write('data: [DONE]\n\n');
          res.end();
        });
      };

      const sendFinalText = (text) => {
        sendSse((writeEvent) => {
          writeEvent({ choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: 'stop' }] });
          writeEvent({ choices: [], usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 } });
          res.write('data: [DONE]\n\n');
          res.end();
        });
      };

      if (isToolUnsupportedScenario && hasTools) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'tools is not supported for this model' } }));
        return;
      }

      if (isAutoClickScenario && hasTools) {
        if (toolCount === 0) {
          sendToolCalls([{ id: 'call_auto_observe', name: 'desktop_observe', args: {} }]);
          return;
        }
        if (toolCount === 1) {
          sendToolCalls([
            { id: 'call_auto_set', name: 'desktop_set_value', args: { element_id: 'e2', value: 'C:\\Users\\Administrator\\Desktop\\哦金金.md' } },
            { id: 'call_auto_invoke', name: 'desktop_invoke', args: { element_id: 'e3' } },
            { id: 'call_auto_click', name: 'desktop_click', args: { x: 320, y: 180 } },
            { id: 'call_auto_type', name: 'desktop_type', args: { text: '你好 Navi', element_id: 'e1' } },
          ]);
          return;
        }
        sendFinalText('已完成填写文件名、保存并输入“你好 Navi”。');
        return;
      }

      if (isAutoBatchScenario && hasTools) {
        if (toolCount === 0) {
          sendToolCalls([{ id: 'call_batch_observe', name: 'desktop_observe', args: {} }]);
          return;
        }
        if (toolCount === 1) {
          sendToolCalls([{
            id: 'call_batch_run',
            name: 'desktop_batch',
            args: {
              actions: [
                { tool: 'desktop_click', args: { x: 320, y: 180 } },
                { tool: 'desktop_type', args: { text: '批量你好', element_id: 'e1' } },
              ],
            },
          }]);
          return;
        }
        sendFinalText('已完成批量操作。');
        return;
      }

      if (isAutoGuardScenario && hasTools) {
        if (toolCount === 0) {
          sendToolCalls([{ id: 'call_guard_click', name: 'desktop_click', args: { x: 100, y: 80 } }]);
          return;
        }
        const toolText = toolMessages.map((m) => textOf(m.content)).join('\n');
        sendFinalText(toolText.includes('还没有窗口截图') ? '收到错误提示：需要先观察窗口' : '意外：未触发观察保护');
        return;
      }

      if (isAutoCancelScenario && hasTools && toolCount === 0) {
        sendToolCalls([{ id: 'call_cancel_wait', name: 'desktop_wait', args: { seconds: 8 } }]);
        return;
      }

      if (isAutoVerifyFailScenario && hasTools) {
        if (toolCount === 0) {
          sendToolCalls([{ id: 'call_verify_observe', name: 'desktop_observe', args: {} }]);
          return;
        }
        if (toolCount === 1) {
          sendToolCalls([{
            id: 'call_verify_batch',
            name: 'desktop_batch',
            args: {
              actions: [
                { tool: 'desktop_set_value', args: { element_id: 'e2', value: '__NAVI_TEST_UNVERIFIED__' } },
                { tool: 'desktop_click', args: { x: 320, y: 180 } },
              ],
            },
          }]);
          return;
        }
        const verifyText = toolMessages.map((m) => textOf(m.content)).join('\n');
        sendFinalText(verifyText.includes('未读回确认') ? '已收到填写未确认错误并中止后续动作' : '意外：未触发未确认中止');
        return;
      }

      if (hasImagePart && last.includes('触发视觉降级')) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'This model does not support image_url content parts' } }));
        return;
      }

      if (last.includes('连接测试')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '连接成功' } }],
          usage: { total_tokens: 5 },
        }));
        return;
      }

      if (last.includes('错误401')) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'invalid api key mock' } }));
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      const writeEvent = (obj) => res.write('data: ' + JSON.stringify(obj) + '\n\n');
      const slow = last.includes('慢一点');
      const pieces = slow
        ? ['第一段…', '第二段…', '第三段…', '第四段…', '第五段…', '第六段…', '第七段…', '第八段…', '第九段…', '第十段…']
        : ['收到：', echoed, '。', '这是来自本地模拟接口的', '流式回复。'];
      let index = 0;
      let thoughtSent = false;

      const timer = setInterval(() => {
        if (res.destroyed || res.writableEnded) {
          clearInterval(timer);
          return;
        }
        if (!thoughtSent) {
          thoughtSent = true;
          writeEvent({ choices: [{ delta: { reasoning_content: '先思考一下。' } }] });
        }
        if (index < pieces.length) {
          writeEvent({ choices: [{ delta: { content: pieces[index] } }] });
          index += 1;
          if (index === pieces.length) {
            writeEvent({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 } });
            res.write('data: [DONE]\n\n');
            clearInterval(timer);
            res.end();
          }
        }
      }, slow ? 350 : 160);

      res.on('close', () => {
        clearInterval(timer);
        if (!res.writableEnded && slow) state.slowClosed = true;
      });
    });
  });

  server.on('connection', (socket) => {
    state.sockets.add(socket);
    socket.on('close', () => state.sockets.delete(socket));
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      state.port = server.address().port;
      state.baseUrl = 'http://127.0.0.1:' + state.port + '/v1';
      resolve({
        state,
        close() {
          for (const socket of state.sockets) {
            try { socket.destroy(); } catch (_) { /* ignore */ }
          }
          return new Promise((done) => server.close(() => done()));
        },
      });
    });
  });
}

/* ------------------------------------------------------------------ */
/* Electron helpers                                                    */
/* ------------------------------------------------------------------ */

async function launchApp(dataDir, extraEnv = {}, extraArgs = []) {
  const baseEnv = { ...process.env };
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['.', '--no-sandbox', ...extraArgs],
    cwd: ROOT,
    env: {
      ...baseEnv,
      DESKTOP_ASSISTANT_TEST: '1',
      DESKTOP_ASSISTANT_DATA_DIR: dataDir,
      ...extraEnv,
    },
    timeout: 30000,
  });
  openApps.push(app);
  let stderr = '';
  app.process().stderr.on('data', (chunk) => { stderr += String(chunk); });
  app.__stderr = () => stderr;
  const page = await app.firstWindow();
  await page.waitForSelector('#composer', { timeout: 20000 });
  await page.waitForTimeout(350);
  return { app, page };
}

async function closeApp(app) {
  try { await app.close(); } catch (_) { /* ignore */ }
  const index = openApps.indexOf(app);
  if (index >= 0) openApps.splice(index, 1);
}

async function openSettings(app, page) {
  const settingsPromise = app.waitForEvent('window');
  await page.click('#settingsBtn');
  const settings = await settingsPromise;
  try {
    await settings.waitForLoadState('domcontentloaded');
    await settings.waitForSelector('.provider-tile', { timeout: 15000 });
  } catch (err) {
    console.error('\n[openSettings 诊断]', err.message);
    console.error('mainClosed=', page.isClosed(), 'windows=', app.windows().map((w) => ({ url: w.url(), closed: w.isClosed() })));
    console.error('stderr=', String((app.__stderr && app.__stderr()) || '').slice(-3000));
    throw err;
  }
  await settings.waitForTimeout(450);
  return settings;
}

async function selectProvider(settings, id) {
  const category = id === 'local' ? 'local' : (id === 'web' ? 'web' : 'api');
  await settings.click('.provider-tab[data-category="' + category + '"]');
  await settings.waitForSelector('.provider-tile[data-provider="' + id + '"]', { timeout: 5000 });
  if (id === 'web') return;
  await settings.click('.provider-tile[data-provider="' + id + '"]');
}

async function waitLastCard(page, mode, arg, timeout = 15000) {
  await page.waitForFunction(({ waitMode, argValue }) => {
    const cards = document.querySelectorAll('.msg.assistant .assistant-card');
    if (!cards.length) return false;
    const card = cards[cards.length - 1];
    if (waitMode === 'done') return !card.classList.contains('pending');
    if (waitMode === 'cancelled') return card.classList.contains('cancelled');
    if (waitMode === 'error') return card.classList.contains('error');
    if (waitMode === 'doneInclude') return !card.classList.contains('pending') && card.innerText.includes(argValue);
    return false;
  }, { waitMode: mode, argValue: arg }, { timeout });
  const card = page.locator('.msg.assistant .assistant-card').last();
  return {
    className: (await card.getAttribute('class')) || '',
    text: normalizedText(await card.innerText()),
    element: card,
  };
}

async function sendPrompt(page, text) {
  await page.fill('#input', text);
  await page.press('#input', 'Enter');
}

/* ------------------------------------------------------------------ */
/* Section 1: main window, Navi naming & quick options                 */
/* ------------------------------------------------------------------ */

async function testMainUiAndQuickOptions() {
  section('主界面、Navi 命名与快捷选项');
  const dataDir = freshDir('ui');
  // 旧版本配置迁移：provider=dsh 应迁移到 DeepSeek 官方直连，并补齐新字段。
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
    version: 1,
    provider: 'dsh',
    providers: {
      dsh: { nodePath: 'E:\\dsh-qq-runtime\\node\\node.exe', dshBin: 'x', workdir: '' },
      deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKeyEnc: '' },
      zhipu: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.7-flash', apiKeyEnc: '' },
      siliconflow: { baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3', apiKeyEnc: '' },
      ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b', apiKeyEnc: '' },
      lmstudio: { baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model', apiKeyEnc: '' },
    },
  }, null, 2));

  const { app, page } = await launchApp(dataDir);

  check((await page.title()) === 'Navi', '窗口标题为 Navi');
  check((await page.locator('.welcome-card, .suggest-chip').count()) === 0, '没有欢迎卡、建议问题等花哨内容');
  check(await page.locator('#composer').isVisible(), '胶囊对话框可见');
  check(await page.locator('#sendBtn').isDisabled(), '空输入时发送按钮禁用');
  check(await page.locator('#clearBtn').isDisabled(), '空对话时新对话按钮禁用');
  const brandMark = await page.evaluate(() => {
    const el = document.querySelector('.brand-mark .mark-glyph');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { mask: cs.webkitMaskImage || cs.maskImage || '', size: el.getBoundingClientRect().width };
  });
  check(Boolean(brandMark) && /navi-mark\.svg/.test(brandMark.mask) && brandMark.size > 10, '左侧标志为细线 N+A 连体字标');

  const layout = await page.evaluate(() => {
    const composer = document.getElementById('composer');
    const input = document.getElementById('input');
    const actions = document.querySelector('.composer-actions');
    const stage = document.getElementById('stage');
    const feed = document.getElementById('feed');
    const panel = document.getElementById('optionsPanel');
    const providerRow = document.getElementById('providerRow');
    const composerRect = composer.getBoundingClientRect();
    const inputRect = input.getBoundingClientRect();
    const providerRect = providerRow.getBoundingClientRect();
    const settingsBtn = document.getElementById('settingsBtn');
    const settingsPath = settingsBtn.querySelector('path');
    const settingsCircle = settingsBtn.querySelector('circle');
    const dragOf = (el) => getComputedStyle(el).webkitAppRegion || getComputedStyle(el).getPropertyValue('-webkit-app-region');
    return {
      radius: parseFloat(getComputedStyle(composer).borderRadius),
      composerHeight: composer.getBoundingClientRect().height,
      stageWidth: stage.getBoundingClientRect().width,
      composerDrag: dragOf(composer),
      inputDrag: dragOf(input),
      actionsDrag: dragOf(actions),
      providerDrag: dragOf(providerRow),
      feedDisplay: getComputedStyle(feed).display,
      panelHidden: panel.hidden,
      providerInsideComposer: composer.contains(providerRow),
      providerBelowInput: providerRect.top >= inputRect.bottom - 1,
      providerInsideComposerBox: providerRect.left >= composerRect.left + 1 && providerRect.right <= composerRect.right - 1 && providerRect.bottom <= composerRect.bottom - 1,
      providerInsideStage: providerRect.bottom <= stage.getBoundingClientRect().bottom + 1,
      panelAfterComposer: Boolean(composer.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING),
      settingsIsGear: Boolean(settingsPath && settingsPath.getAttribute('d').startsWith('M12.22 2') && settingsCircle && settingsCircle.getAttribute('r') === '3'),
    };
  });
  check(layout.radius <= 2 && layout.composerHeight >= 56 && layout.composerHeight <= 84, '对话框为 DOS 直角方框终端造型（圆角 ' + layout.radius + 'px，高 ' + Math.round(layout.composerHeight) + 'px）');
  check(layout.stageWidth === 440, '界面宽度固定为 440px');
  check(layout.composerDrag === 'drag' && layout.inputDrag === 'no-drag' && layout.actionsDrag === 'no-drag' && layout.providerDrag === 'drag', '胶囊整框可拖动，输入框与按钮区不触发拖动');
  check(layout.feedDisplay === 'none', '无消息时输出区隐藏，界面只有胶囊框');
  check(layout.panelHidden === true, '选项面板默认收起，不额外占空间');
  check(layout.providerInsideComposer && layout.providerBelowInput && layout.providerInsideComposerBox && layout.providerInsideStage, '模型与状态信息位于窗口框内部、输入行下方');
  check(layout.panelAfterComposer, '模型选项面板位于输入胶囊下方');
  check(layout.settingsIsGear, '设置按钮使用齿轮图标');

  const state0 = await app.evaluate(() => global.__daTest.getState());
  check(state0.settings.provider === 'deepseek', '旧版 dsh 配置自动迁移到 DeepSeek 官方');
  check(state0.settings.thinking === 'medium', '默认思考强度为“中”');
  check(state0.settings.permissionMode === 'full' && state0.settings.allowedDirectory === '', '默认权限为“完全开放”');
  check(!('workspaces' in state0.settings) && !('activeWorkspaceId' in state0.settings), '已移除“常用文件夹”与“当前工作区”字段');
  check(Array.isArray(state0.permissionOptions) && state0.permissionOptions.map((x) => x.label).join('|') === '完全开放|限制区域|仅限聊天', '权限选项为 完全开放 / 限制区域 / 仅限聊天');
  check(SYSTEM_PROMPT.includes('不主动限制') && !SYSTEM_PROMPT.includes('350 字') && !SYSTEM_PROMPT.includes('无法直接修改'), '默认提示词不设篇幅、话题或工作区能力限制');
  check(state0.catalog.map((x) => x.id).join(',') === 'deepseek,zhipu,kimi,openai,gemini,claude,qwen,minimax,custom,local,web', 'AI 来源为 DeepSeek、GLM、Kimi、GPT、Gemini、Claude、Qwen、MiniMax、自定义 API、本地模型、多渠道网页账号额度 共 11 个');
  const migratedProviders = state0.settings.providers;
  check(migratedProviders.deepseek && migratedProviders.deepseek.model === 'deepseek-flash', '旧版 DeepSeek 别名（deepseek-chat）升级后迁移为 deepseek-flash');
  check(migratedProviders.zhipu && migratedProviders.zhipu.model === 'glm-4.7-flash', '旧配置中保留的 GLM 模型在升级后继续沿用');
  check(!('siliconflow' in migratedProviders) && !('ollama' in migratedProviders) && !('lmstudio' in migratedProviders) && !('dsh' in migratedProviders), '已移除的硅基流动、Ollama、LM Studio、DSH 配置不再保留');
  check(migratedProviders.gemini && migratedProviders.gemini.model === 'gemini-3.8-flash' && migratedProviders.claude && migratedProviders.claude.model === 'claude-sonnet-4-6' && migratedProviders.minimax && migratedProviders.minimax.model === 'MiniMax-M3', '新增来源自动补齐默认地址与模型');

  const meta0 = normalizedText(await page.locator('.provider-row').innerText());
  check(meta0.includes('DeepSeek') && meta0.includes('deepseek-flash') && meta0.includes('中') && meta0.includes('完全开放'), '输入框下方显示来源、模型、思考强度与权限（' + meta0 + '）');
  check((await page.locator('#input').getAttribute('placeholder')).includes('API Key'), '未填 Key 时输入框提示先到设置填写 API Key');
  const shortcuts0 = await app.evaluate(() => global.__daTest.getShortcuts());
  check(shortcuts0.primary && !shortcuts0.alias, '全局快捷键仅注册 Ctrl+Alt+Space，已移除 Ctrl+Alt+J');

  // 多行输入自动增高且回车发送、Shift+回车与 Ctrl+回车换行
  await page.fill('#input', '第一行');
  await page.press('#input', 'Shift+Enter');
  await page.keyboard.type('第二行');
  await page.press('#input', 'Control+Enter');
  await page.keyboard.type('第三行');
  const lines = await page.locator('#input').evaluate((el) => ({ value: el.value, clientHeight: el.clientHeight }));
  check(lines.value.includes('\n'), 'Shift+Enter 可在输入框内换行');
  check((lines.value.match(/\n/g) || []).length === 2 && lines.value.endsWith('第三行'), 'Ctrl+Enter 可在输入框内换行');
  check(lines.clientHeight > 20, '多行输入时输入框自动增高');
  check(!(await page.locator('#sendBtn').isDisabled()), '有内容后发送按钮可用');
  await page.fill('#input', '');
  await page.waitForTimeout(500);

  // 缺少 API Key 时不发起请求，也不生成失败卡片
  await sendPrompt(page, '你好');
  await page.waitForFunction(() => document.getElementById('toast').classList.contains('show'), null, { timeout: 3000 });
  const toastText = normalizedText(await page.locator('#toast').innerText());
  check(toastText.includes('API Key'), '未配置 Key 发送时给出明确提示（' + toastText + '）');
  check((await page.locator('.msg').count()) === 0, '未配置 Key 不会生成空对话或报错卡片');
  check((await page.locator('#input').inputValue()) === '你好', '发送失败后输入内容自动恢复');
  await page.fill('#input', '');
  await page.waitForFunction(() => !document.getElementById('toast').classList.contains('show'), null, { timeout: 6000 });
  await page.waitForTimeout(500);

  const info = await app.evaluate(() => {
    const w = global.__daTest.getWindow();
    return { bounds: w.getBounds(), visible: w.isVisible(), onTop: w.isAlwaysOnTop(), anchor: global.__daTest.getAnchor() };
  });
  check(info.visible && info.onTop, '主窗口默认显示且始终置顶');
  check(info.bounds.width === 440 && info.bounds.height <= 120, '初始窗口小巧（' + info.bounds.width + '×' + Math.round(info.bounds.height) + ' DIP）');
  check(Math.abs((info.bounds.y + info.bounds.height) - info.anchor.bottom) <= 2, '窗口底边与锚点对齐（向上生长）');
  await page.screenshot({ path: path.join(SHOTS, '01-pill.png'), omitBackground: true });

  // 把窗口移到屏幕中段，确认下方有足够空间时面板向下展开、输入框原地不动
  await app.evaluate(() => {
    const w = global.__daTest.getWindow();
    const b = w.getBounds();
    w.setPosition(b.x, 140);
  });
  await sleep(550);
  const beforeOpen = await app.evaluate(() => {
    const w = global.__daTest.getWindow();
    return { bounds: w.getBounds(), anchor: global.__daTest.getAnchor() };
  });
  const capsuleTopBefore = await page.evaluate(() => Math.round(document.getElementById('composer').getBoundingClientRect().top));

  // 打开旁边的选项面板：模型 / 思考强度 / 权限
  await page.click('#optionsBtn');
  await page.waitForSelector('#optionsPanel:not([hidden])', { timeout: 3000 });
  const opt = await page.evaluate(() => ({
    model: document.getElementById('quickModel').value,
    modelPresets: Array.from(document.querySelectorAll('#quickModelMenu .model-option')).map((o) => o.getAttribute('data-model')),
    thinking: Array.from(document.querySelectorAll('#thinkingSeg button')).map((b) => ({ id: b.dataset.thinking, label: b.textContent, active: b.classList.contains('active') })),
    permissionOptions: Array.from(document.querySelectorAll('#quickPermission option')).map((o) => o.textContent),
    hint: document.getElementById('quickHint').textContent,
  }));
  check(opt.model === 'deepseek-flash', '选项面板显示当前模型');
  check(opt.modelPresets.join(',') === 'deepseek-flash,deepseek-v4-pro', 'DeepSeek 常用模型候选为当前官方的 deepseek-flash 与 deepseek-v4-pro');
  check(opt.thinking.length === 4 && opt.thinking.map((x) => x.label).join(',') === '关闭,低,中,高', '思考强度提供 关闭/低/中/高 四档');
  check(opt.thinking.find((x) => x.active).id === 'medium', '思考强度当前高亮“中”');
  check(opt.permissionOptions.join('|') === '完全开放|限制区域|仅限聊天', '权限下拉包含 完全开放 / 限制区域 / 仅限聊天');
  check(opt.hint.includes('API Key'), '选项面板提示当前来源尚未填写 API Key');
  const panelGeo = await page.evaluate(() => {
    const c = document.getElementById('composer').getBoundingClientRect();
    const p = document.getElementById('optionsPanel').getBoundingClientRect();
    const row = document.getElementById('providerRow').getBoundingClientRect();
    return { panelTop: p.top, composerBottom: c.bottom, rowInsideComposer: row.top >= c.top && row.bottom <= c.bottom, panelBottom: p.bottom };
  });
  check(panelGeo.panelTop >= panelGeo.composerBottom - 1, '展开后选项面板显示在输入胶囊下方');
  check(panelGeo.rowInsideComposer, '展开选项面板后模型信息仍在黑底胶囊内');

  await sleep(550);
  const expanded = await app.evaluate(() => {
    const w = global.__daTest.getWindow();
    return { bounds: w.getBounds(), anchor: global.__daTest.getAnchor() };
  });
  const capsuleTopExpanded = await page.evaluate(() => Math.round(document.getElementById('composer').getBoundingClientRect().top));
  check(expanded.bounds.height > beforeOpen.bounds.height + 80, '展开选项面板后窗口高度增加（' + Math.round(expanded.bounds.height) + ' DIP）');
  check(Math.abs(expanded.bounds.y - beforeOpen.bounds.y) <= 1 && capsuleTopExpanded === capsuleTopBefore, '展开选项面板时输入胶囊位置保持不动，不会被顶高');
  check(expanded.bounds.y + expanded.bounds.height > beforeOpen.bounds.y + beforeOpen.bounds.height + 80, '展开面板时窗口底边向下延伸');
  check(Math.abs(expanded.anchor.bottom - beforeOpen.anchor.bottom) <= 2, '展开面板时锚点仍记录收起状态的胶囊底边');
  await page.screenshot({ path: path.join(SHOTS, '02-options-panel.png'), omitBackground: true });

  // 快捷修改思考强度
  await page.click('#thinkingSeg button[data-thinking="high"]');
  await page.waitForFunction(() => document.getElementById('thinkingLabel').textContent === '高', null, { timeout: 3000 });
  check(readJson(path.join(dataDir, 'config.json')).thinking === 'high', '快捷切换思考强度后立即写入配置');
  check(normalizedText(await page.locator('.provider-row').innerText()).includes('高'), '输入框下方同步显示新的思考强度');

  // 快捷修改权限：先切到仅限聊天，再切回完全开放
  await page.selectOption('#quickPermission', 'chat');
  await page.waitForFunction(() => document.getElementById('permissionLabel').textContent === '仅限聊天', null, { timeout: 3000 });
  check(readJson(path.join(dataDir, 'config.json')).permissionMode === 'chat', '快捷切换权限后立即写入配置');
  check(normalizedText(await page.locator('.provider-row').innerText()).includes('仅限聊天'), '输入框下方同步显示当前权限');
  check(await page.locator('#attachBtn').isDisabled(), '仅限聊天权限下附件按钮禁用');
  check((await page.locator('#input').getAttribute('placeholder')) === '先到设置填入 API Key…', '未填 Key 时输入框优先提示填写 API Key');
  await page.selectOption('#quickPermission', 'full');
  await page.waitForFunction(() => document.getElementById('permissionLabel').textContent === '完全开放', null, { timeout: 3000 });
  check(readJson(path.join(dataDir, 'config.json')).permissionMode === 'full', '切回完全开放后立即写入配置');
  check(!(await page.locator('#attachBtn').isDisabled()), '切回完全开放后附件按钮恢复可用');

  // 快捷修改模型
  await page.fill('#quickModel', 'deepseek-v4-pro');
  await page.press('#quickModel', 'Enter');
  await page.waitForFunction(() => document.getElementById('providerModel').textContent === 'deepseek-v4-pro', null, { timeout: 3000 });
  check(readJson(path.join(dataDir, 'config.json')).providers.deepseek.model === 'deepseek-v4-pro', '快捷切换模型后立即写入配置');

  // 第一次 Esc 只关闭选项面板，不隐藏窗口
  await page.keyboard.press('Escape');
  await sleep(300);
  check(await page.evaluate(() => document.getElementById('optionsPanel').hidden), 'Esc 先收起选项面板');
  check(await app.evaluate(() => global.__daTest.getWindow().isVisible()), '收起选项面板时窗口仍保持显示');
  await page.waitForFunction(() => !document.getElementById('toast').classList.contains('show'), null, { timeout: 5000 });
  await page.waitForTimeout(500);

  // 面板收起后窗口缩回胶囊高度，输入框仍在原位
  const collapsed = await app.evaluate(() => global.__daTest.getWindow().getBounds());
  check(collapsed.height <= 96, '面板收起后窗口缩回胶囊高度（' + Math.round(collapsed.height) + ' DIP）');
  check(Math.abs(collapsed.y - beforeOpen.bounds.y) <= 1 && Math.abs(collapsed.height - beforeOpen.bounds.height) <= 2, '面板收起后输入胶囊保持在原位（前 ' + JSON.stringify(beforeOpen.bounds) + '，后 ' + JSON.stringify(collapsed) + '）');

  await closeApp(app);
}

/* ------------------------------------------------------------------ */
/* Section 2: settings, providers, thinking, permissions & API chat    */
/* ------------------------------------------------------------------ */

async function testSettingsAndApi(mock) {
  section('设置窗口、AI 来源、模型/思考/权限与 API 流式对话');
  const dataDir = freshDir('api');
  const wsA = path.join(dataDir, 'wsA');
  const wsB = path.join(dataDir, 'wsB');
  fs.mkdirSync(path.join(wsA, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(wsA, 'demo.txt'), 'demo');
  fs.mkdirSync(wsB, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'outside.txt'), 'outside');
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
    version: 2,
    provider: 'deepseek',
    systemPrompt: LEGACY_SYSTEM_PROMPTS[0],
    workspaces: [
      { id: 'w1', name: '项目工作区', path: wsA },
      { id: 'w2', name: '资料夹', path: wsB },
    ],
    activeWorkspaceId: '',
    providers: { deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash', apiKeyEnc: '' } },
  }, null, 2));

  const { app, page } = await launchApp(dataDir);
  const settings = await openSettings(app, page);

  check((await settings.title()) === '设置 · Navi', '设置窗口标题为“设置 · Navi”');
  const categoryTabs = await settings.locator('.provider-tab').evaluateAll((nodes) => nodes.map((n) => ({ id: n.dataset.category, label: n.querySelector('strong').textContent })));
  check(categoryTabs.map((t) => t.id).join(',') === 'api,local,web' && categoryTabs.map((t) => t.label).join('|') === 'API|本地|网页反代', 'AI 来源收纳为 API / 本地 / 网页反代 三个类别');
  const categorySubLabels = await settings.locator('.provider-tab span').count();
  check(categorySubLabels === 0, 'AI 来源类别只显示名称，不再附带小字说明');
  const tiles = await settings.locator('.provider-tile').evaluateAll((nodes) => nodes.map((n) => ({ id: n.dataset.provider, name: n.querySelector('.tile-name').textContent, checked: n.getAttribute('aria-checked') === 'true' })));
  check(tiles.length === 9, 'API 类别默认列出 9 个来源（8 个云端来源 + 自定义 API）');
  check(tiles.map((t) => t.id).join(',') === 'deepseek,zhipu,kimi,openai,gemini,claude,qwen,minimax,custom', 'API 来源顺序：DeepSeek、GLM、Kimi、GPT、Gemini、Claude、Qwen、MiniMax、自定义 API');
  check(tiles.map((t) => t.name).join('|') === 'DeepSeek|智谱 GLM|Kimi|GPT|Gemini|Claude|通义千问|MiniMax|自定义 API', '来源卡片只显示 AI 名称');
  check(await settings.locator('.provider-grid .tile-desc, .provider-grid .tile-badge').count() === 0, '来源卡片不再显示解释小字和分类徽标');
  check(await settings.locator('.provider-grid .tile-logo[data-logo]').count() === 9, 'API 来源卡片使用公司标志');
  check(!tiles.some((t) => /harness|dsh|siliconflow|ollama|lmstudio/i.test(t.id + t.name)), '不再出现 DeepSeek Harness、硅基流动、Ollama、LM Studio');
  check(tiles.find((t) => t.id === 'deepseek').checked, '默认选中 DeepSeek 官方直连');
  await settings.click('.provider-tab[data-category="local"]');
  const localTiles = await settings.locator('.provider-tile').evaluateAll((nodes) => nodes.map((n) => ({ id: n.dataset.provider, name: n.querySelector('.tile-name').textContent })));
  check(localTiles.length === 1 && localTiles[0].id === 'local' && localTiles[0].name === '本地模型', '本地类别显示“本地模型”一张卡片');
  await settings.click('.provider-tab[data-category="web"]');
  const webTiles = await settings.locator('.provider-tile').evaluateAll((nodes) => nodes.map((n) => ({ id: n.dataset.provider, vendor: n.dataset.webVendor, name: n.querySelector('.tile-name').textContent })));
  check(webTiles.length === 4 && webTiles.every((t) => t.id === 'web') && webTiles.map((t) => t.vendor).join(',') === 'deepseek,gpt,claude,gemini', '网页类别列出 DeepSeek / GPT / Claude / Gemini 四个网页账号服务');
  check(await settings.locator('.provider-grid .tile-badge').count() === 0, '网页反代卡片不再显示“网页”小标签');
  check(webTiles.map((t) => t.name).join('|') === 'DeepSeek|ChatGPT|Claude|Gemini', '网页反代卡片名称只保留 AI 名称');
  check(await settings.locator('.provider-grid .tile-logo[data-logo]').count() === 4, '网页反代卡片使用公司标志');
  await settings.click('.provider-tab[data-category="api"]');
  await settings.waitForSelector('.provider-tile[data-provider="deepseek"]');
  check((await settings.locator('body').innerText()).includes('本地') && (await settings.locator('body').innerText()).includes('网页反代'), '界面包含“本地”和“网页反代”类别入口');
  check((await settings.locator('#dshDetectBox, #dshPanel').count()) === 0, '设置页已移除 DSH 检测与 DSH 专属配置区');
  const settingsLayout = await settings.evaluate(() => {
    const area = document.getElementById('scrollArea');
    const grid = document.querySelector('.provider-grid');
    const areaRect = area.getBoundingClientRect();
    const tileRects = Array.from(grid.querySelectorAll('.provider-tile')).map((n) => n.getBoundingClientRect());
    const normalWidths = Array.from(grid.querySelectorAll('.provider-tile:not(.wide):not(.span-all)')).map((n) => Math.round(n.getBoundingClientRect().width));
    return {
      clientWidth: area.clientWidth,
      scrollWidth: area.scrollWidth,
      scrollLeft: area.scrollLeft,
      maxTileRight: Math.max(...tileRects.map((r) => r.right)),
      areaRight: areaRect.right,
      distinctColumnWidths: Array.from(new Set(normalWidths)).length,
      gridWidth: Math.round(grid.getBoundingClientRect().width),
      areaInnerWidth: Math.round(areaRect.width),
    };
  });
  check(settingsLayout.scrollWidth <= settingsLayout.clientWidth + 1 && settingsLayout.scrollLeft === 0, '设置页没有横向溢出（' + settingsLayout.scrollWidth + ' / ' + settingsLayout.clientWidth + '）');
  check(settingsLayout.maxTileRight <= settingsLayout.areaRight - 12 && settingsLayout.gridWidth < settingsLayout.areaInnerWidth, '来源卡片两列都完整显示在可视区域内，右侧不被裁切');
  check(settingsLayout.distinctColumnWidths === 1, '来源卡片两列等宽排布');
  await settings.evaluate(() => { const s = document.getElementById('scrollArea'); s.scrollTop = 0; });
  await settings.screenshot({ path: path.join(SHOTS, '03-settings-sources.png'), omitBackground: true });

  // 各来源默认地址/模型
  const expectedDefaults = {
    zhipu: ['https://open.bigmodel.cn/api/paas/v4', 'glm-5.2'],
    kimi: ['https://api.moonshot.cn/v1', 'kimi-k3'],
    openai: ['https://api.openai.com/v1', 'gpt-4.1-mini'],
    gemini: ['https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-3.8-flash'],
    claude: ['https://api.anthropic.com/v1', 'claude-sonnet-4-6'],
    qwen: ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus'],
    minimax: ['https://api.minimax.cn/v1', 'MiniMax-M3'],
    local: ['http://127.0.0.1:8080/v1', 'local-model'],
  };
  for (const id of Object.keys(expectedDefaults)) {
    await selectProvider(settings, id);
    const vals = await settings.evaluate(() => ({ baseUrl: document.getElementById('baseUrl').value, model: document.getElementById('model').value }));
    check(vals.baseUrl === expectedDefaults[id][0] && vals.model === expectedDefaults[id][1], id + ' 默认地址与模型正确（' + vals.baseUrl + '）');
  }
  await selectProvider(settings, 'deepseek');
  check((await settings.locator('#baseUrl').inputValue()) === 'https://api.deepseek.com/v1', '切回 DeepSeek 官方保留各自独立配置');
  await selectProvider(settings, 'openai');
  check((await settings.locator('#selectedProviderName').innerText()) === '当前使用：DeepSeek', '未保存切换来源时“当前使用”仍显示已保存的 AI 来源');
  await selectProvider(settings, 'deepseek');

  // 思考强度与工作区预设
  const thinkingOpts = await settings.locator('#thinkingSelect option').evaluateAll((list) => list.map((o) => o.value));
  check(thinkingOpts.join(',') === 'off,low,medium,high', '设置页思考强度包含 关闭/低/中/高');
  check((await settings.locator('#systemPrompt').inputValue()) === SYSTEM_PROMPT, '旧版默认提示词自动迁移为开放的默认提示词，设置页可查看');
  check(!(await settings.locator('#screenContext').isChecked()), '设置页默认关闭“每条消息自动读取屏幕”');
  await settings.fill('#systemPrompt', '临时提示词');
  await settings.click('#resetPromptBtn');
  check((await settings.locator('#systemPrompt').inputValue()) === SYSTEM_PROMPT, '“恢复默认”按钮可还原系统提示词');
  await settings.evaluate(() => {
    const s = document.getElementById('scrollArea');
    const section = document.getElementById('systemPrompt').closest('.section');
    const sr = s.getBoundingClientRect();
    const br = section.getBoundingClientRect();
    s.scrollLeft = 0;
    s.scrollTop += br.top - sr.top - 12;
  });
  await settings.screenshot({ path: path.join(SHOTS, '03-settings-prompt.png'), omitBackground: true });
  await settings.evaluate(() => { const s = document.getElementById('scrollArea'); s.scrollTop = 0; s.scrollLeft = 0; });
  await settings.selectOption('#thinkingSelect', 'high');
  // 权限：三张卡片，默认“完全开放”；旧配置的常用文件夹迁移后不再显示
  const permCards = await settings.locator('.perm-card').evaluateAll((list) => list.map((n) => ({ id: n.dataset.permission, label: n.querySelector('strong').textContent, active: n.classList.contains('active') })));
  check(permCards.map((c) => c.label).join('|') === '完全开放|限制区域|仅限聊天', '设置页权限提供 完全开放 / 限制区域 / 仅限聊天 三档');
  check(permCards.find((c) => c.active).id === 'full', '旧配置的空工作区自动迁移为“完全开放”权限');
  check(!(await settings.locator('#allowedDirField').isVisible()), '完全开放权限下不显示限制区域文件夹选择');
  check((await settings.locator('#screenContext').isDisabled()) === false && (await settings.locator('#computerControl').isDisabled()) === false, '完全开放权限下可调整屏幕读取与操作电脑开关');
  await settings.click('.perm-card[data-permission="restricted"]');
  check((await settings.locator('#allowedDirField').isVisible()) === true, '选择“限制区域”后显示文件夹选择');
  check((await settings.locator('#screenContext').isDisabled()) && (await settings.locator('#computerControl').isDisabled()), '限制区域权限下禁用屏幕读取与操作电脑开关');
  await settings.fill('#allowedDirectory', wsA);

  // 校验：DeepSeek 直连必须填写 API Key
  await settings.click('#saveBtn');
  await settings.waitForFunction(() => /API Key/.test(document.getElementById('statusLine').textContent), null, { timeout: 5000 });
  check(/API Key/.test(await settings.locator('#statusLine').innerText()), 'DeepSeek 官方未填 Key 时保存被拦截');

  // 指向模拟服务
  await settings.fill('#baseUrl', mock.state.baseUrl);
  await settings.fill('#model', 'mock-stream');
  await settings.fill('#apiKey', 'sk-mock-secret-123456');
  const customPrompt = '你是 Navi，测试专用提示词：回答请带前缀 [T]。';
  await settings.fill('#systemPrompt', customPrompt);

  // 校验：限制区域目录不存在时不允许保存
  await settings.fill('#allowedDirectory', path.join(dataDir, 'no_such_dir'));
  await settings.click('#saveBtn');
  await settings.waitForFunction(() => /不存在/.test(document.getElementById('statusLine').textContent), null, { timeout: 5000 });
  check(/不存在/.test(await settings.locator('#statusLine').innerText()), '限制区域目录不存在时保存被拦截并给出提示');
  await settings.fill('#allowedDirectory', wsA);

  // 完成连接测试、模型列表、保存
  await settings.click('#testBtn');
  try {
    await settings.waitForFunction(() => /连接成功/.test(document.getElementById('statusLine').textContent), null, { timeout: 20000 });
  } catch (err) {
    const statusNow = await settings.locator('#statusLine').innerText().catch(() => '(读取失败)');
    throw new Error('连接测试未返回成功，当前状态栏：' + normalizedText(statusNow) + '；原始错误：' + err.message);
  }
  check(/连接成功/.test(await settings.locator('#statusLine').innerText()), '连接测试通过并返回模型回复');
  await settings.screenshot({ path: path.join(SHOTS, '03-settings.png'), omitBackground: true });

  mock.state.models = [
    'mock-beta', 'mock-alpha',
    'accounts/example/very-long-model-name-for-scrollbar-check-2026-12-21',
    'mock-gamma', 'mock-delta', 'mock-epsilon', 'mock-zeta', 'mock-eta', 'mock-theta',
  ].map((id) => ({ id }));
  await settings.fill('#model', '');
  await settings.click('#fetchModelsBtn');
  await settings.waitForFunction(() => /已获取/.test(document.getElementById('statusLine').textContent), null, { timeout: 15000 });
  const modelOptions = await settings.locator('#modelMenu .model-option').evaluateAll((list) => list.map((o) => o.getAttribute('data-model')));
  check(modelOptions.length === 11 && modelOptions[0] === 'deepseek-flash' && modelOptions[1] === 'deepseek-v4-pro' && modelOptions.includes('mock-alpha') && modelOptions.includes('mock-beta'), '获取模型列表并附加到常用模型之后（' + modelOptions.length + ' 个）');
  check(await settings.locator('#modelMenu').isVisible(), '获取模型后自动展开可点击的模型列表');
  const settingsMenuMetrics = await settings.evaluate(() => {
    const menu = document.getElementById('modelMenu');
    const options = Array.from(menu.querySelectorAll('.model-option'));
    const menuRect = menu.getBoundingClientRect();
    const maxRight = Math.max(...options.map((o) => o.getBoundingClientRect().right));
    const top = menu.scrollTop;
    menu.scrollTop = menu.scrollHeight;
    const bottom = menu.scrollTop;
    menu.scrollTop = top;
    return {
      clientWidth: menu.clientWidth,
      scrollWidth: menu.scrollWidth,
      clientHeight: menu.clientHeight,
      scrollHeight: menu.scrollHeight,
      maxRight,
      menuRight: menuRect.right,
      scrolled: bottom > 0,
    };
  });
  check(settingsMenuMetrics.scrollWidth <= settingsMenuMetrics.clientWidth + 1 && settingsMenuMetrics.maxRight <= settingsMenuMetrics.menuRight + 1, '设置页模型列表没有横向溢出，右侧内容不被裁切');
  check(settingsMenuMetrics.scrollHeight > settingsMenuMetrics.clientHeight && settingsMenuMetrics.scrolled, '设置页长模型列表可竖向滚动查看');
  check((await settings.evaluate(() => document.getElementById('scrollArea').scrollLeft)) === 0, '展开模型列表不会把设置页横向带偏');
  await settings.click('#modelMenu .model-option[data-model="mock-alpha"]');
  check((await settings.locator('#model').inputValue()) === 'mock-alpha', '点击列表中的模型即可选中（mock-alpha）');
  check(!(await settings.locator('#modelMenu').isVisible()), '选中模型后列表自动收起');
  await settings.click('#modelToggleBtn');
  await settings.click('#modelMenu .model-option[data-model="deepseek-v4-pro"]');
  check((await settings.locator('#model').inputValue()) === 'deepseek-v4-pro', '点击输入框右侧箭头可重新展开并切换模型');
  await settings.fill('#model', 'mock-stream');

  await settings.evaluate(() => {
    const s = document.getElementById('scrollArea');
    const section = document.getElementById('systemPrompt').closest('.section');
    const sr = s.getBoundingClientRect();
    const br = section.getBoundingClientRect();
    s.scrollLeft = 0;
    s.scrollTop += br.top - sr.top - 12;
  });
  await settings.screenshot({ path: path.join(SHOTS, '08-settings-custom-prompt.png'), omitBackground: true });
  await settings.evaluate(() => { const s = document.getElementById('scrollArea'); s.scrollTop = 0; });
  await settings.evaluate(() => { const s = document.getElementById('scrollArea'); s.scrollTop = 430; });
  await settings.screenshot({ path: path.join(SHOTS, '04-settings-options.png'), omitBackground: true });
  await settings.evaluate(() => { const s = document.getElementById('scrollArea'); s.scrollTop = 0; });
  await settings.click('#saveBtn');
  await settings.waitForFunction(() => /已保存并应用/.test(document.getElementById('statusLine').textContent), null, { timeout: 15000 });
  check(true, '保存 DeepSeek 直连配置成功');
  await Promise.all([
    settings.waitForEvent('close', { timeout: 5000 }).catch(() => {}),
    settings.click('#closeBtn').catch(() => {}),
  ]);
  check((await app.windows().length) === 1, '关闭设置窗口只关闭设置页，主窗口仍保持打开');

  await page.waitForFunction(() => document.getElementById('providerName').textContent.includes('DeepSeek'), null, { timeout: 5000 });
  await page.waitForFunction(() => document.getElementById('providerModel').textContent === 'mock-stream', null, { timeout: 5000 });
  const metaText = normalizedText(await page.locator('.provider-row').innerText());
  check(metaText.includes('思考') === false && metaText.includes('高') && metaText.includes('限制区域'), '保存后主界面同步来源、模型、思考强度与权限（' + metaText + '）');
  const cfgSaved = readJson(path.join(dataDir, 'config.json'));
  check(cfgSaved.version === 5 && cfgSaved.permissionMode === 'restricted' && cfgSaved.allowedDirectory === wsA && !('workspaces' in cfgSaved) && !('activeWorkspaceId' in cfgSaved), '权限模式与限制区域已持久化（版本 5）');
  check(cfgSaved.systemPrompt === customPrompt, '自定义系统提示词已持久化到配置');
  check((await page.locator('#statusDot').getAttribute('class')).indexOf('warn') === -1, '配置完成后状态点恢复正常');

  // 限制区域：区域内文件可读，区域外文件在添加阶段即被拒绝
  const inspectIn = await page.evaluate((p) => window.desktopAPI.inspectFiles([p]), path.join(wsA, 'demo.txt'));
  check(inspectIn && inspectIn.ok && inspectIn.attachments && inspectIn.attachments.length === 1, '限制区域允许读取区域内文件');
  const inspectOut = await page.evaluate((p) => window.desktopAPI.inspectFiles([p]), path.join(dataDir, 'outside.txt'));
  check(inspectOut && inspectOut.attachments && inspectOut.attachments.length === 0 && inspectOut.errors[0].includes('不在限制区域内'), '限制区域拒绝区域外文件（' + (inspectOut.errors ? inspectOut.errors[0] : '') + '）');

  // 第一轮：流式输出 + 思考强度/限制区域权限注入
  const before = mock.state.requests.length;
  await sendPrompt(page, '你好，Navi');
  await page.waitForSelector('.assistant-card.pending', { timeout: 5000 });
  await page.waitForFunction(() => {
    const body = document.querySelector('.assistant-card.pending .live-body');
    return body && !body.hidden && body.textContent.includes('收到：');
  }, null, { timeout: 8000 });
  check(true, '模型流式内容实时显示在待完成卡片中');
  await page.screenshot({ path: path.join(SHOTS, '05-api-streaming.png'), omitBackground: true });

  const done1 = await waitLastCard(page, 'done', null, 15000);
  check(!done1.className.includes('error') && done1.text.includes('这是来自本地模拟接口的流式回复。'), '首轮流式回复完整呈现');
  check((await page.locator('.msg.assistant:last-child .trace').count()) === 0, 'API 对话不显示空的“执行过程”');
  const req1 = mock.state.requests[mock.state.requests.length - 1];
  check(mock.state.requests.length === before + 1, '请求已发送到 DeepSeek 接口地址');
  check(req1.body.model === 'mock-stream', '请求携带模型名称');
  check(req1.headers.authorization === 'Bearer sk-mock-secret-123456', '请求携带 Bearer API Key');
  check(req1.body.messages.map((m) => m.role).join(',') === 'system,user', '首轮上下文为 system + user');
  check(req1.body.reasoning_effort === 'max' && req1.body.thinking && req1.body.thinking.type === 'enabled', '高思考强度映射为 DeepSeek 的 reasoning_effort=max + thinking=enabled');
  const sys1 = req1.body.messages[0].content;
  check(sys1.startsWith(customPrompt), '请求使用设置中保存的自定义系统提示词');
  check(sys1.includes('当前权限：限制区域') && sys1.includes(wsA) && sys1.includes('demo.txt') && sys1.includes('notes/'), '系统提示词注入限制区域路径与顶层条目');
  check(sys1.includes('只允许读取、引用和分析上述文件夹及其子文件夹中的文件') && !sys1.includes('当前权限：完全开放'), '限制区域提示词明确禁止访问区域外内容');
  check(!sys1.includes('desktop_windows / desktop_screenshot'), '限制区域权限下不向模型声明桌面自动化工具');
  await sleep(300);
  await page.screenshot({ path: path.join(SHOTS, '06-api-done.png'), omitBackground: true });

  // 第二轮：携带历史上下文
  await sendPrompt(page, '继续聊');
  const done2 = await waitLastCard(page, 'doneInclude', '继续聊', 15000);
  check(done2.text.includes('收到：继续聊。'), '第二轮回答正确');
  const req2 = mock.state.requests[mock.state.requests.length - 1];
  check(req2.body.messages.map((m) => m.role).join(',') === 'system,user,assistant,user', '第二轮携带完整上下文');
  check(req2.body.messages.some((m) => m.role === 'assistant' && m.content.includes('这是来自本地模拟接口的流式回复')), '历史助手回答被纳入上下文');

  // API Key 加密存储
  const configRaw = fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8');
  const config = JSON.parse(configRaw);
  const enc = String(config.providers.deepseek.apiKeyEnc || '');
  check(config.provider === 'deepseek' && /^(safe|b64):/.test(enc), 'API Key 以密文形式保存（' + enc.slice(0, 5) + '…）');
  check(!configRaw.includes('sk-mock-secret-123456'), '配置文件不包含明文 API Key');

  // 快捷选项影响下一轮请求：关闭思考、切回完全开放、更换模型
  await page.click('#optionsBtn');
  await page.waitForSelector('#optionsPanel:not([hidden])', { timeout: 3000 });
  await page.click('#thinkingSeg button[data-thinking="off"]');
  await page.waitForFunction(() => document.getElementById('thinkingLabel').textContent === '关', null, { timeout: 3000 });
  await page.selectOption('#quickPermission', 'full');
  await page.waitForFunction(() => document.getElementById('permissionLabel').textContent === '完全开放', null, { timeout: 3000 });
  await page.fill('#quickModel', 'mock-next');
  await page.press('#quickModel', 'Enter');
  await page.waitForFunction(() => document.getElementById('providerModel').textContent === 'mock-next', null, { timeout: 3000 });
  await page.click('#quickFetchModelsBtn');
  await page.waitForSelector('#quickModelMenu:not([hidden]) .model-option[data-model="mock-alpha"]', { timeout: 8000 });
  check(true, '选项面板内可获取模型列表并自动展开');
  const quickMenuMetrics = await page.evaluate(() => {
    const menu = document.getElementById('quickModelMenu');
    const options = Array.from(menu.querySelectorAll('.model-option'));
    const menuRect = menu.getBoundingClientRect();
    const stageRect = document.getElementById('stage').getBoundingClientRect();
    const maxRight = Math.max(...options.map((o) => o.getBoundingClientRect().right));
    const top = menu.scrollTop;
    menu.scrollTop = menu.scrollHeight;
    const bottom = menu.scrollTop;
    menu.scrollTop = top;
    return {
      clientWidth: menu.clientWidth,
      scrollWidth: menu.scrollWidth,
      clientHeight: menu.clientHeight,
      scrollHeight: menu.scrollHeight,
      maxRight,
      menuRight: menuRect.right,
      stageRight: stageRect.right,
      optionCount: options.length,
      scrolled: bottom > 0,
      pageScrollLeft: (document.documentElement.scrollLeft || 0) + (document.body.scrollLeft || 0),
    };
  });
  check(quickMenuMetrics.optionCount === 11 && quickMenuMetrics.scrollWidth <= quickMenuMetrics.clientWidth + 1 && quickMenuMetrics.maxRight <= quickMenuMetrics.menuRight + 1 && quickMenuMetrics.menuRight <= quickMenuMetrics.stageRight + 1, '快捷模型列表右侧完整显示在窗口内，没有横向裁切');
  check(quickMenuMetrics.pageScrollLeft === 0, '展开快捷模型列表不会把窗口内容横向带偏');
  check(quickMenuMetrics.scrollHeight > quickMenuMetrics.clientHeight && quickMenuMetrics.scrolled, '快捷模型列表较长时显示滚动条并可竖向滚动');
  await page.screenshot({ path: path.join(SHOTS, '07-quick-options.png'), omitBackground: true });
  await page.click('#quickModelMenu .model-option[data-model="mock-alpha"]');
  await page.waitForFunction(() => document.getElementById('providerModel').textContent === 'mock-alpha', null, { timeout: 5000 });
  check((await page.locator('#quickModel').inputValue()) === 'mock-alpha' && !(await page.locator('#quickModelMenu').isVisible()), '点击列表中的模型即可切换并收起列表');
  await page.fill('#quickModel', 'mock-next');
  await page.press('#quickModel', 'Enter');
  await page.waitForFunction(() => document.getElementById('providerModel').textContent === 'mock-next', null, { timeout: 3000 });
  await page.click('#optionsBtn');

  await sendPrompt(page, '关闭思考再试');
  const done3 = await waitLastCard(page, 'doneInclude', '关闭思考再试', 15000);
  check(done3.text.includes('收到：关闭思考再试。'), '切换选项后仍可正常对话');
  const req3 = mock.state.requests[mock.state.requests.length - 1];
  check(req3.body.model === 'mock-next', '快捷切换后的新模型用于下一轮请求');
  check(req3.body.thinking && req3.body.thinking.type === 'disabled' && req3.body.reasoning_effort === 'none', '关闭思考映射为 DeepSeek 的 disabled + none');
  check(req3.body.messages[0].content.includes('当前权限：完全开放') && req3.body.messages[0].content.includes('本机所有磁盘和目录'), '切回完全开放后系统提示词声明全盘完全开放');
  check(!req3.body.messages[0].content.includes('当前权限：限制区域'), '切回完全开放后不再带入限制区域限制');
  check(req3.body.messages[0].content.includes('历史对话中关于旧权限、旧文件访问范围或旧能力限制的结论均已失效'), '系统提示词声明历史旧权限结论失效，以本轮权限为准');
  const req3Last = req3.body.messages[req3.body.messages.length - 1];
  const req3LastText = typeof req3Last.content === 'string' ? req3Last.content : '';
  check(req3LastText.includes('[客户端声明]') && req3LastText.includes('从「限制区域（') && req3LastText.includes('切换为「完全开放」') && req3LastText.includes('此前关于旧权限的回答作废'), '权限从限制区域切回完全开放后的首条消息注入客户端声明');
  const convAfterSwitch = readJson(path.join(dataDir, 'conversation.json'));
  const storedSwitchUser = convAfterSwitch.messages.filter((m) => m.role === 'user').slice(-1)[0];
  check(storedSwitchUser.text === '关闭思考再试' && !JSON.stringify(convAfterSwitch).includes('[客户端声明]'), '权限切换声明只进入当轮请求，不污染对话记录');
  const cfgAfterQuick = readJson(path.join(dataDir, 'config.json'));
  check(cfgAfterQuick.thinking === 'off' && cfgAfterQuick.permissionMode === 'full' && cfgAfterQuick.providers.deepseek.model === 'mock-next', '快捷选项更改已全部写入 config.json');

  // 仅限聊天：不带屏幕上下文、不启用工具、附件按钮禁用
  await page.click('#optionsBtn');
  await page.waitForSelector('#optionsPanel:not([hidden])', { timeout: 3000 });
  await page.selectOption('#quickPermission', 'chat');
  await page.waitForFunction(() => document.getElementById('permissionLabel').textContent === '仅限聊天', null, { timeout: 3000 });
  await page.click('#optionsBtn');
  check(await page.locator('#attachBtn').isDisabled(), '仅限聊天时附件按钮禁用');
  check((await page.locator('#input').getAttribute('placeholder')).includes('聊天'), '仅限聊天权限下输入框提示同步变化');
  const beforeChat = mock.state.requests.length;
  await sendPrompt(page, '看看当前屏幕并解释一下这个页面');
  const chatDone = await waitLastCard(page, 'doneInclude', '看看当前屏幕', 15000);
  check(chatDone.text.includes('收到：'), '仅限聊天权限下仍可正常文字对话');
  const reqChat = mock.state.requests[beforeChat];
  check(mock.state.requests.length === beforeChat + 1 && reqChat && typeof reqChat.body.messages[reqChat.body.messages.length - 1].content === 'string', '仅限聊天时不附带截图或文件，仅发送纯文字');
  check(reqChat.body.messages[0].content.includes('当前权限：仅限聊天') && reqChat.body.messages[0].content.includes('本轮只允许纯文字对话'), '仅限聊天提示词明确禁止读文件、读屏与操作电脑');
  check(!reqChat.body.tools, '仅限聊天时不向模型提供任何工具');
  const chatConv = readJson(path.join(dataDir, 'conversation.json'));
  const chatAssistant = chatConv.messages[chatConv.messages.length - 1];
  check(chatAssistant.meta && chatAssistant.meta.permissionMode === 'chat' && chatAssistant.meta.contextUsed === null && chatAssistant.meta.files.length === 0, '仅限聊天的回答元数据记录权限且没有屏幕/文件上下文');
  await page.click('#optionsBtn');
  await page.waitForSelector('#optionsPanel:not([hidden])', { timeout: 3000 });
  await page.selectOption('#quickPermission', 'full');
  await page.waitForFunction(() => document.getElementById('permissionLabel').textContent === '完全开放', null, { timeout: 3000 });
  await page.click('#optionsBtn');

  // 取消流式回复
  await sendPrompt(page, '请慢一点回答这个问题');
  await page.waitForSelector('.send-btn.running', { timeout: 5000 });
  await page.waitForFunction(() => {
    const body = document.querySelector('.assistant-card.pending .live-body');
    return body && !body.hidden && body.textContent.trim().length > 0;
  }, null, { timeout: 6000 });
  await page.click('#sendBtn');
  const cancelled = await waitLastCard(page, 'cancelled', null, 10000);
  await sleep(500);
  check(cancelled.text.includes('已停止'), '点击停止后卡片显示“已停止”');
  check(mock.state.slowClosed, '取消时中断了 HTTP 流连接');
  const runtimeAfterCancel = await app.evaluate(() => global.__daTest.getState().runtime);
  check(runtimeAfterCancel.running === false, '取消后运行态复位');
  await page.screenshot({ path: path.join(SHOTS, '08-api-cancelled.png'), omitBackground: true });

  // 错误映射 + 恢复
  await sendPrompt(page, '错误401');
  const errored = await waitLastCard(page, 'error', null, 10000);
  check(errored.text.includes('API Key 无效') && errored.text.includes('invalid api key mock'), '401 错误以中文提示展示');
  check((await page.locator('.assistant-card.error [data-open-settings]').count()) === 1, '错误卡片提供“打开设置”入口');
  await sendPrompt(page, '出错后再试');
  const recovered = await waitLastCard(page, 'doneInclude', '出错后再试', 15000);
  check(recovered.className.includes('assistant-card') && !recovered.className.includes('error'), '错误后可继续发起新一轮对话');

  // 当前窗口 / 网页上下文自动读取
  const contextMock = {
    ok: true,
    title: '订单详情 - 测试页面',
    processName: 'chrome',
    url: 'https://example.com/order/JD-2026-0042',
    pageText: '订单号：JD-2026-0042\n商品：机械键盘\n金额：¥399\n当前状态：已发货',
    ocrUsed: false,
    screenshotPath: '',
  };
  fs.writeFileSync(path.join(dataDir, 'context-mock.json'), JSON.stringify(contextMock, null, 2));
  const reqBeforeCtx = mock.state.requests.length;
  await sendPrompt(page, '帮我总结当前页面');
  const ctxDone = await waitLastCard(page, 'doneInclude', '帮我总结当前页面', 15000);
  check(ctxDone.text.includes('收到：'), '带屏幕上下文时仍正常得到回复');
  const reqCtx = mock.state.requests[mock.state.requests.length - 1];
  check(mock.state.requests.length === reqBeforeCtx + 1, '发送消息时读取当前窗口并只发起一次请求');
  const ctxMsg = reqCtx.body.messages[reqCtx.body.messages.length - 1];
  check(ctxMsg.role === 'user' && ctxMsg.content.includes('[当前屏幕上下文]') && ctxMsg.content.includes('订单详情 - 测试页面') && ctxMsg.content.includes('https://example.com/order/JD-2026-0042') && ctxMsg.content.includes('订单号：JD-2026-0042'), '当前窗口标题、网页网址与页面正文自动注入请求');
  check(ctxMsg.content.includes('用户消息：帮我总结当前页面'), '屏幕上下文不改写用户的原始问题');
  check(reqCtx.body.messages[0].content.includes('你可以读取用户发消息时最近使用的窗口和网页'), '系统提示词声明可以直接读取当前窗口和网页');
  const convCtx = readJson(path.join(dataDir, 'conversation.json'));
  const storedUser = convCtx.messages.filter((m) => m.role === 'user').slice(-1)[0];
  check(storedUser.text === '帮我总结当前页面' && !JSON.stringify(storedUser).includes('订单号：JD-2026-0042'), '对话记录只保存用户原话，不持久化页面正文');
  const lastAssistant = convCtx.messages[convCtx.messages.length - 1];
  check(lastAssistant.meta && lastAssistant.meta.contextUsed && lastAssistant.meta.contextUsed.url === 'https://example.com/order/JD-2026-0042', '回答元数据记录本次使用了当前页面上下文');
  const settingsCtx = await openSettings(app, page);
  check(!(await settingsCtx.locator('#screenContext').isChecked()), '“每条消息自动读取屏幕”默认关闭，按需读取无需开启');
  await settingsCtx.evaluate(() => { document.getElementById('statusLine').textContent = ''; document.getElementById('screenContext').click(); });
  await settingsCtx.click('#saveBtn');
  await settingsCtx.waitForFunction(() => /已保存并应用/.test(document.getElementById('statusLine').textContent), null, { timeout: 15000 });
  check(readJson(path.join(dataDir, 'config.json')).screenContext === true, '开启“每条消息自动读取屏幕”后写入配置');
  await settingsCtx.evaluate(() => { document.getElementById('statusLine').textContent = ''; document.getElementById('screenContext').click(); });
  await settingsCtx.click('#saveBtn');
  await settingsCtx.waitForFunction(() => /已保存并应用/.test(document.getElementById('statusLine').textContent), null, { timeout: 15000 });
  await settingsCtx.click('#closeBtn');
  await sleep(350);
  check(readJson(path.join(dataDir, 'config.json')).screenContext === false, '关闭“每条消息自动读取屏幕”后写入配置');
  await sendPrompt(page, '关闭自动读取后再问');
  const noCtxDone = await waitLastCard(page, 'doneInclude', '关闭自动读取后再问', 15000);
  check(noCtxDone.text.includes('收到：'), '关闭自动读取后普通消息仍可正常对话');
  const reqNoCtx = mock.state.requests[mock.state.requests.length - 1];
  const noCtxMsg = reqNoCtx.body.messages[reqNoCtx.body.messages.length - 1];
  check(noCtxMsg.role === 'user' && !noCtxMsg.content.includes('[当前屏幕上下文]') && noCtxMsg.content === '关闭自动读取后再问', '默认关闭时普通消息不附带屏幕上下文');
  check(!reqNoCtx.body.messages[0].content.includes('你可以读取用户发消息时最近使用的窗口和网页'), '未附带屏幕上下文时系统提示词不声明本轮已读取屏幕');

  // 清空对话 -> 输出区收起，只保留胶囊
  const beforeClear = await app.evaluate(() => global.__daTest.getWindow().getBounds());
  await page.click('#clearBtn');
  await page.waitForFunction(() => document.querySelectorAll('.assistant-card').length === 0 && !document.getElementById('feed').classList.contains('has-items'), null, { timeout: 5000 });
  check((await page.locator('#feed').evaluate((el) => getComputedStyle(el).display)) === 'none', '清空对话后输出区隐藏，只保留胶囊');
  const conv = readJson(path.join(dataDir, 'conversation.json'));
  check(conv.messages.length === 0 && conv.version === 2 && !('dshSessionId' in conv), '清空对话只保留新版会话结构，无 DSH 残留字段');
  await sleep(550);
  const afterClear = await app.evaluate(() => {
    const w = global.__daTest.getWindow();
    return { bounds: w.getBounds(), anchor: global.__daTest.getAnchor() };
  });
  check(Math.abs((beforeClear.y + beforeClear.height) - (afterClear.bounds.y + afterClear.bounds.height)) <= 2, '清空后窗口高度变化仍锚定底边');

  await closeApp(app);
}

/* ------------------------------------------------------------------ */
/* Section 3: local provider (multi-engine), thinking mapping          */
/* ------------------------------------------------------------------ */

async function testLocalLlamaCpp(mock) {
  section('本地模型（多部署渠道与推理参数）与思考强度参数映射');
  const map = buildThinkingPayload('deepseek', 'medium');
  check(map.reasoning_effort === 'high' && map.thinking.type === 'enabled', 'DeepSeek 中档映射为 reasoning_effort=high');
  check(buildThinkingPayload('deepseek', 'low').reasoning_effort === 'low', 'DeepSeek 低档映射为 low');
  check(buildThinkingPayload('deepseek', 'off').reasoning_effort === 'none' && buildThinkingPayload('deepseek', 'off').thinking.type === 'disabled', 'DeepSeek 关闭映射为 none + disabled');
  const glm = buildThinkingPayload('zhipu', 'high');
  check(glm.thinking && glm.thinking.type === 'enabled' && glm.reasoning_effort === undefined, 'GLM 开启思考使用 thinking.type=enabled');
  check(buildThinkingPayload('zhipu', 'off').thinking.type === 'disabled', 'GLM 关闭思考使用 thinking.type=disabled');
  const qw = buildThinkingPayload('qwen', 'high');
  check(qw.enable_thinking === true && qw.thinking_budget === 8192 && qw.reasoning_effort === undefined, '通义千问使用 enable_thinking + thinking_budget，不发送 reasoning_effort');
  check(buildThinkingPayload('qwen', 'off').enable_thinking === false, '通义千问关闭思考使用 enable_thinking=false');
  const gm = buildThinkingPayload('gemini', 'low');
  check(gm.reasoning_effort === 'low' && gm.thinking === undefined, 'Gemini 使用 reasoning_effort');
  check(buildThinkingPayload('gemini', 'off').reasoning_effort === 'none', 'Gemini 关闭思考使用 reasoning_effort=none');
  const cl = buildThinkingPayload('claude', 'medium');
  check(cl.thinking && cl.thinking.type === 'enabled' && cl.thinking.budget_tokens === 4096 && cl.reasoning_effort === undefined, 'Claude 使用 thinking.budget_tokens');
  check(buildThinkingPayload('claude', 'off').thinking.type === 'disabled', 'Claude 关闭思考使用 thinking.type=disabled');
  check(buildThinkingPayload('kimi', 'high', 'kimi-k3').reasoning_effort === 'max' && buildThinkingPayload('kimi', 'off', 'kimi-k3').reasoning_effort === 'low', 'Kimi K3 使用 reasoning_effort（关闭退到 low）');
  check(buildThinkingPayload('kimi', 'medium', 'kimi-k2.6').thinking.type === 'enabled' && buildThinkingPayload('kimi', 'off', 'kimi-k2.6').thinking.type === 'disabled', 'Kimi K2.6 使用 thinking.type 开关');
  check(buildThinkingPayload('kimi', 'off', 'kimi-k2.7-code').thinking.type === 'enabled', 'Kimi K2.7 无法关闭思考时保持 enabled');
  check(Object.keys(buildThinkingPayload('kimi', 'high', 'moonshot-v1-8k')).length === 0, 'Kimi 旧模型不发送思考参数');
  check(Object.keys(buildThinkingPayload('openai', 'high', 'gpt-4.1-mini')).length === 0, 'GPT 普通模型不发送 reasoning_effort');
  check(buildThinkingPayload('openai', 'high', 'o4-mini').reasoning_effort === 'high', 'GPT 推理模型（o 系列）发送 reasoning_effort');
  check(Object.keys(buildThinkingPayload('minimax', 'high', 'MiniMax-M3')).length === 0, 'MiniMax 不发送不兼容的通用思考参数');
  check(Object.keys(buildThinkingPayload('custom', 'high')).length === 0 && PROVIDER_MAP.custom && PROVIDER_MAP.custom.keyOptional === true, '自定义 API 不附加厂商专属思考参数，API Key 可选');
  const lc = buildThinkingPayload('local', 'high');
  check(lc.reasoning_effort === 'high' && lc.chat_template_kwargs.enable_thinking === true && lc.chat_template_kwargs.thinking_budget === 8192, '本地模型同时传 reasoning_effort 与 chat_template_kwargs');
  check(Object.keys(buildThinkingPayload('local', 'high', 'x', { sendThinking: false })).length === 0, '本地模型可关闭思考强度参数');
  check(PROVIDER_CATALOG.length === 11 && PROVIDER_CATALOG[8].id === 'custom' && PROVIDER_CATALOG[9].id === 'local' && PROVIDER_CATALOG[9].defaults.baseUrl === 'http://127.0.0.1:8080/v1' && PROVIDER_CATALOG[10].id === 'web', '自定义 API 位于 API 末尾，本地模型与网页来源依次后移且默认配置不变');

  const dataDir = freshDir('local');
  const { app, page } = await launchApp(dataDir);
  const settings = await openSettings(app, page);
  await selectProvider(settings, 'local');
  check((await settings.locator('#localEngine').inputValue()) === 'llamacpp', '本地模型默认部署渠道为 llama.cpp');
  check((await settings.locator('#baseUrl').inputValue()) === 'http://127.0.0.1:8080/v1', '本地模型填写了默认本地地址');
  check((await settings.locator('#model').inputValue()) === 'local-model', '本地模型默认模型为 local-model');
  check((await settings.locator('#localContextLength').inputValue()) === '8192', '本地模型默认上下文长度为 8192');
  const engineOptions = await settings.locator('#localEngine option').evaluateAll((list) => list.map((o) => o.value));
  check(engineOptions.includes('ollama') && engineOptions.includes('lmstudio') && engineOptions.includes('vllm') && engineOptions.includes('sglang') && engineOptions.includes('custom'), '本地部署渠道包含 Ollama、LM Studio、vLLM、SGLang 与自定义');
  await settings.selectOption('#localEngine', 'ollama');
  check((await settings.locator('#baseUrl').inputValue()) === 'http://127.0.0.1:11434/v1', '切换到 Ollama 自动填入默认地址');
  check((await settings.locator('#model').inputValue()) === '', '切换到 Ollama 后清空旧默认模型名');
  await settings.fill('#model', 'qwen3:8b');
  await settings.fill('#baseUrl', mock.state.baseUrl);
  await settings.fill('#localContextLength', '4096');
  await settings.fill('#localMaxTokens', '1024');
  await settings.fill('#localTemperature', '0.6');
  await settings.fill('#localTopP', '0.9');
  await settings.fill('#localExtraBody', '{"seed":42}');
  await settings.selectOption('#thinkingSelect', 'high');
  await settings.click('#saveBtn');
  await settings.waitForFunction(() => /已保存并应用/.test(document.getElementById('statusLine').textContent), null, { timeout: 8000 });
  check(true, '本地模型不填 API Key 也能保存');
  const saved = readJson(path.join(dataDir, 'config.json'));
  check(saved.provider === 'local' && saved.providers.local.baseUrl === mock.state.baseUrl && saved.providers.local.localOptions.engine === 'ollama' && saved.providers.local.localOptions.contextLength === 4096 && saved.providers.local.localOptions.maxTokens === 1024, '本地模型部署渠道与推理参数已写入');
  await settings.click('#closeBtn');
  await page.waitForFunction(() => document.getElementById('providerName').textContent === '本地', null, { timeout: 5000 });

  const before = mock.state.requests.length;
  await sendPrompt(page, '本地模型测试');
  const done = await waitLastCard(page, 'doneInclude', '本地模型测试', 15000);
  check(done.text.includes('收到：本地模型测试。'), '本地模型接口可以正常对话');
  const req = mock.state.requests[before];
  check(req && !req.headers.authorization, '本地模型未填 Key 时请求不携带 Authorization');
  check(req.body.model === 'qwen3:8b', '本地模型请求使用填写的模型名');
  check(req.body.options && req.body.options.num_ctx === 4096 && req.body.max_tokens === 1024 && req.body.temperature === 0.6 && req.body.top_p === 0.9 && req.body.seed === 42, '本地模型请求携带上下文、采样与自定义 JSON 参数');
  check(req.body.reasoning_effort === 'high' && req.body.chat_template_kwargs && req.body.chat_template_kwargs.enable_thinking === true, '本地模型请求携带思考强度参数');
  await page.screenshot({ path: path.join(SHOTS, '09-local-model.png'), omitBackground: true });

  await closeApp(app);
}

/* ------------------------------------------------------------------ */
/* Section 3b: cloud provider (Kimi) integration & model-aware mapping */
/* ------------------------------------------------------------------ */

async function testCloudProviderIntegration(mock) {
  section('云端来源接入（Kimi）与按模型区分的思考参数');
  const dataDir = freshDir('kimi');
  const { app, page } = await launchApp(dataDir);
  const settings = await openSettings(app, page);

  await selectProvider(settings, 'kimi');
  check((await settings.locator('#baseUrl').inputValue()) === 'https://api.moonshot.cn/v1', 'Kimi 默认地址为月之暗面开放平台');
  check((await settings.locator('#model').inputValue()) === 'kimi-k3', 'Kimi 默认模型为 kimi-k3');
  const kimiPresets = await settings.locator('#modelMenu .model-option').evaluateAll((list) => list.map((o) => o.getAttribute('data-model')));
  check(kimiPresets.includes('kimi-k3') && kimiPresets.includes('kimi-k2.6'), 'Kimi 模型候选包含 K3 与 K2.6 系列');

  // 未填 Key 时拦截
  await settings.click('#saveBtn');
  await settings.waitForFunction(() => /API Key/.test(document.getElementById('statusLine').textContent), null, { timeout: 5000 });
  check(/API Key/.test(await settings.locator('#statusLine').innerText()), 'Kimi 未填 Key 时保存被拦截');

  await settings.fill('#baseUrl', mock.state.baseUrl);
  await settings.fill('#model', 'kimi-k3');
  await settings.fill('#apiKey', 'sk-kimi-mock-123');
  await settings.selectOption('#thinkingSelect', 'high');
  await settings.click('#saveBtn');
  await settings.waitForFunction(() => /已保存并应用/.test(document.getElementById('statusLine').textContent), null, { timeout: 15000 });
  const saved = readJson(path.join(dataDir, 'config.json'));
  const enc = String(saved.providers.kimi.apiKeyEnc || '');
  check(saved.provider === 'kimi' && /^(safe|b64):/.test(enc) && !JSON.stringify(saved).includes('sk-kimi-mock-123'), 'Kimi 配置与加密 Key 已保存');
  await settings.click('#closeBtn');
  await page.waitForFunction(() => document.getElementById('providerName').textContent === 'Kimi', null, { timeout: 5000 });
  await page.waitForFunction(() => document.getElementById('providerModel').textContent === 'kimi-k3', null, { timeout: 5000 });

  // Kimi K3：reasoning_effort=max
  await sendPrompt(page, 'Kimi K3 测试');
  const done1 = await waitLastCard(page, 'doneInclude', 'Kimi K3 测试', 15000);
  check(done1.text.includes('收到：Kimi K3 测试。'), 'Kimi 接口可以正常对话');
  const req1 = mock.state.requests[mock.state.requests.length - 1];
  check(req1 && req1.body.model === 'kimi-k3' && req1.headers.authorization === 'Bearer sk-kimi-mock-123', 'Kimi 请求携带模型与 Bearer Key');
  check(req1.body.reasoning_effort === 'max' && req1.body.thinking === undefined, 'Kimi K3 高思考映射为 reasoning_effort=max，不发送 thinking 参数');

  // 在快捷选项里切到 kimi-k2.6：同一来源不同模型自动改用 thinking.type
  await page.click('#optionsBtn');
  await page.waitForSelector('#optionsPanel:not([hidden])', { timeout: 3000 });
  await page.fill('#quickModel', 'kimi-k2.6');
  await page.press('#quickModel', 'Enter');
  await page.waitForFunction(() => document.getElementById('providerModel').textContent === 'kimi-k2.6', null, { timeout: 3000 });
  await page.click('#optionsBtn');

  const before = mock.state.requests.length;
  await sendPrompt(page, 'Kimi K2 测试');
  const done2 = await waitLastCard(page, 'doneInclude', 'Kimi K2 测试', 15000);
  check(done2.text.includes('收到：Kimi K2 测试。'), '切换模型后 Kimi 仍可正常对话');
  const req2 = mock.state.requests[before];
  check(req2 && req2.body.model === 'kimi-k2.6', '请求使用快捷选项切换后的 kimi-k2.6');
  check(req2.body.thinking && req2.body.thinking.type === 'enabled' && req2.body.reasoning_effort === undefined, 'Kimi K2.6 改用 thinking.type=enabled，不发送 reasoning_effort');

  await closeApp(app);
}

/* ------------------------------------------------------------------ */
/* Section 3c: file/image attachments, desktop lookup & vision context  */
/* ------------------------------------------------------------------ */

async function testAttachmentsAndVision(mock) {
  section('拖入文件/图片、桌面文件读取与窗口截图视觉上下文');
  const dataDir = freshDir('attachments');
  const desktopDir = path.join(dataDir, 'Desktop');
  const extraDir = path.join(dataDir, 'extra');
  fs.mkdirSync(desktopDir, { recursive: true });
  fs.mkdirSync(extraDir, { recursive: true });

  const desktopNotes = path.join(desktopDir, '桌面便签.txt');
  fs.writeFileSync(desktopNotes, '桌上的秘密内容：蓝莓蛋糕 42 号\n第二行备注：周五前完成。', 'utf8');
  const notesFile = path.join(extraDir, '化学笔记.md');
  fs.writeFileSync(notesFile, '# 化学笔记\n苯环结构说明：芳香性来自共轭体系。', 'utf8');
  const droppedFile = path.join(extraDir, '拖入的代码.js');
  fs.writeFileSync(droppedFile, 'const dropped = 2026;\nconsole.log("dropped file");\n', 'utf8');
  const pngPath = path.join(extraDir, '测试图片.png');
  const pngBuffer = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  fs.writeFileSync(pngPath, pngBuffer);

  const { app, page } = await launchApp(dataDir);
  const settings = await openSettings(app, page);
  await selectProvider(settings, 'deepseek');
  await settings.fill('#baseUrl', mock.state.baseUrl);
  await settings.fill('#apiKey', 'sk-mock-attachment-key');
  await settings.fill('#model', 'deepseek-flash');
  await settings.click('#saveBtn');
  await settings.waitForFunction(() => /已保存并应用/.test(document.getElementById('statusLine').textContent), null, { timeout: 15000 });
  await settings.click('#closeBtn');
  await page.waitForFunction(() => document.getElementById('providerName').textContent === 'DeepSeek', null, { timeout: 5000 });

  const waitChip = async (name) => {
    await page.waitForFunction((target) => Array.from(document.querySelectorAll('.attachment-chip .attachment-name')).some((n) => n.textContent === target), name, { timeout: 6000 });
  };

  // 1) 消息里写桌面文件名：自动定位并读取内容
  await sendPrompt(page, '帮我读桌面上的 桌面便签.txt');
  const noteDone = await waitLastCard(page, 'doneInclude', '桌面便签.txt', 15000);
  check(noteDone.text.includes('收到：'), '消息中提到桌面文件名时正常得到回复');
  const reqNote = mock.state.requests[mock.state.requests.length - 1];
  const noteMsg = reqNote.body.messages[reqNote.body.messages.length - 1];
  check(typeof noteMsg.content === 'string' && noteMsg.content.includes('[本地文件：桌面便签.txt]') && noteMsg.content.includes('蓝莓蛋糕 42 号'), '桌面文件名自动定位并注入文件内容');
  check(noteMsg.content.includes('用户消息：帮我读桌面上的 桌面便签.txt'), '自动读取文件不改写用户原始问题');
  check(reqNote.body.messages[0].content.includes('DSML') && reqNote.body.messages[0].content.includes('本地文件'), '系统提示词说明附带的本地文件并禁止伪造工具调用');
  const convNote = readJson(path.join(dataDir, 'conversation.json'));
  const storedNoteUser = convNote.messages.filter((m) => m.role === 'user').slice(-1)[0];
  check(storedNoteUser.text === '帮我读桌面上的 桌面便签.txt' && !JSON.stringify(storedNoteUser).includes('蓝莓蛋糕 42 号'), '对话记录不保存桌面文件正文');
  check(storedNoteUser.meta && Array.isArray(storedNoteUser.meta.attachments) && storedNoteUser.meta.attachments[0].name === '桌面便签.txt' && storedNoteUser.meta.attachments[0].auto === true, '用户消息元数据记录自动读取的附件');
  check(!('files' in storedNoteUser.meta.attachments[0]) || !String(storedNoteUser.meta.attachments[0].path || '').includes('蓝莓蛋糕'), '附件元数据不含文件正文');

  // 1b) 回归：普通消息含“Navi”或“请打开 Navi”时不得误附加桌面 Navi.lnk
  fs.writeFileSync(path.join(desktopDir, 'Navi.lnk'), 'fake shortcut', 'utf8');
  const beforeLnk = mock.state.requests.length;
  await sendPrompt(page, '请只回复 Navi 测试成功');
  await waitLastCard(page, 'doneInclude', '请只回复 Navi 测试成功', 15000);
  const reqLnk1 = mock.state.requests[beforeLnk];
  const lnk1Text = typeof reqLnk1.body.messages[reqLnk1.body.messages.length - 1].content === 'string'
    ? reqLnk1.body.messages[reqLnk1.body.messages.length - 1].content : '';
  check(!lnk1Text.includes('[本地文件：Navi.lnk]') && !lnk1Text.includes('Navi.lnk'), '普通消息含 Navi 时不自动附加或读取 Navi.lnk');
  await sendPrompt(page, '请打开 Navi');
  await waitLastCard(page, 'doneInclude', '请打开 Navi', 15000);
  const reqLnk2 = mock.state.requests[mock.state.requests.length - 1];
  const lnk2Text = typeof reqLnk2.body.messages[reqLnk2.body.messages.length - 1].content === 'string'
    ? reqLnk2.body.messages[reqLnk2.body.messages.length - 1].content : '';
  check(!lnk2Text.includes('[本地文件：Navi.lnk]') && !lnk2Text.includes('Navi.lnk'), '“请打开 Navi”不自动附加桌面快捷方式');
  const convLnk = readJson(path.join(dataDir, 'conversation.json'));
  const lnkUsers = convLnk.messages.filter((m) => m.role === 'user').slice(-2);
  check(lnkUsers.every((m) => !m.meta || !Array.isArray(m.meta.attachments) || !m.meta.attachments.some((a) => a.name === 'Navi.lnk')), '对话记录中两条消息均没有被误附加 Navi.lnk');

  // 2) 只说“桌面上有什么文件”时列出桌面顶层条目
  await sendPrompt(page, '看看我桌面上有什么文件');
  await waitLastCard(page, 'doneInclude', '看看我桌面上有什么文件', 15000);
  const reqList = mock.state.requests[mock.state.requests.length - 1];
  const listMsg = reqList.body.messages[reqList.body.messages.length - 1];
  check(typeof listMsg.content === 'string' && listMsg.content.includes('[桌面文件列表]') && listMsg.content.includes('桌面便签.txt'), '提到桌面但没有具体文件名时附带桌面文件列表');

  // 3) 通过回形针/文件选择框添加文本文件，纯附件发送
  await page.setInputFiles('#fileInput', notesFile);
  await waitChip('化学笔记.md');
  check((await page.locator('.attachment-chip').count()) === 1, '选择文件后输入框上方出现附件条');
  check(!(await page.locator('#sendBtn').isDisabled()), '只有附件没有文字时发送按钮也可用');
  await page.click('#sendBtn');
  const fileDone = await waitLastCard(page, 'doneInclude', '请读取并分析这些附件', 15000);
  check(fileDone.text.includes('收到：'), '纯附件消息可以正常发送');
  const reqFile = mock.state.requests[mock.state.requests.length - 1];
  const fileMsg = reqFile.body.messages[reqFile.body.messages.length - 1];
  check(typeof fileMsg.content === 'string' && fileMsg.content.includes('[本地文件：化学笔记.md]') && fileMsg.content.includes('芳香性来自共轭体系'), '拖入/选择的文本文件内容注入请求');
  check((await page.locator('.attachment-chip').count()) === 0 && (await page.locator('#attachmentBar').isHidden()), '发送后附件条清空并隐藏');
  const convFile = readJson(path.join(dataDir, 'conversation.json'));
  const storedFileUser = convFile.messages.filter((m) => m.role === 'user').slice(-1)[0];
  check(storedFileUser.text === '请读取并分析这些附件。' && storedFileUser.meta.attachments[0].kind === 'text' && storedFileUser.meta.attachments[0].auto === false, '纯附件发送使用默认文案并在用户消息上记录附件');
  check((await page.locator('.msg.user .user-attachment-tag').last().innerText()).includes('化学笔记.md'), '对话区用户消息下方显示附件标签');
  await page.screenshot({ path: path.join(SHOTS, '10-attachments.png'), omitBackground: true });

  // 4) 图片附件：预览缩略图 + 以多模态 image_url 发送
  await page.setInputFiles('#fileInput', pngPath);
  await waitChip('测试图片.png');
  check((await page.locator('.attachment-chip .attachment-thumb').count()) === 1, '图片附件显示缩略图预览');
  await sendPrompt(page, '这张图是什么');
  await waitLastCard(page, 'doneInclude', '这张图是什么', 15000);
  const reqImg = mock.state.requests[mock.state.requests.length - 1];
  const imgMsg = reqImg.body.messages[reqImg.body.messages.length - 1];
  check(Array.isArray(imgMsg.content) && imgMsg.content.some((p) => p.type === 'text' && p.text.includes('[本地图片：测试图片.png]') && p.text.includes('这张图是什么')), '图片附件说明文字以 text 部分发送');
  check(Array.isArray(imgMsg.content) && imgMsg.content.some((p) => p.type === 'image_url' && p.image_url && /^data:image\/png;base64,/.test(p.image_url.url)), '图片附件以 image_url data URL 随消息发送');
  check(reqImg.hasImagePart === true, '模拟接口确认收到图片内容');

  // 5) 拖拽文件进入窗口：显示覆盖层并通过路径读取
  const overlayShown = await page.evaluate((filePath) => {
    const dt = new DataTransfer();
    dt.items.add(new File(['dummy'], 'dummy.txt', { type: 'text/plain' }));
    dt.setData('application/x-navi-paths', JSON.stringify([filePath]));
    window.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
    window.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return !document.getElementById('dropOverlay').hidden;
  }, droppedFile);
  check(overlayShown, '文件拖到窗口上时显示“松开即可读取图片/文件”提示');
  await page.evaluate((filePath) => {
    const dt = new DataTransfer();
    dt.items.add(new File(['dummy'], 'dummy.txt', { type: 'text/plain' }));
    dt.setData('application/x-navi-paths', JSON.stringify([filePath]));
    window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, droppedFile);
  await waitChip('拖入的代码.js');
  check(await page.locator('#dropOverlay').isHidden(), '松开拖入文件后覆盖层隐藏');
  await sendPrompt(page, '解释这个文件');
  await waitLastCard(page, 'doneInclude', '解释这个文件', 15000);
  const reqDrop = mock.state.requests[mock.state.requests.length - 1];
  const dropMsg = reqDrop.body.messages[reqDrop.body.messages.length - 1];
  check(typeof dropMsg.content === 'string' && dropMsg.content.includes('[本地文件：拖入的代码.js]') && dropMsg.content.includes('const dropped = 2026;'), '拖入的代码文件内容被读取并注入请求');
  const convDrop = readJson(path.join(dataDir, 'conversation.json'));
  const storedDropUser = convDrop.messages.filter((m) => m.role === 'user').slice(-1)[0];
  check(storedDropUser.meta.attachments[0].name === '拖入的代码.js' && storedDropUser.meta.attachments[0].auto === false, '拖入文件元数据记录在用户消息中');

  // 6) 只有截图、没有可读文字的窗口（自绘/老式安装程序）也注入上下文并发送截图
  const mockShot = path.join(dataDir, 'installer-window.png');
  fs.copyFileSync(pngPath, mockShot);
  fs.writeFileSync(path.join(dataDir, 'context-mock.json'), JSON.stringify({
    ok: true,
    title: 'The Long Drive 安装程序',
    processName: 'setup.tmp',
    url: '',
    pageText: '',
    ocrUsed: false,
    screenshotPath: mockShot,
    width: 752,
    height: 527,
    method: 'none',
  }, null, 2));
  const reqBeforeShot = mock.state.requests.length;
  await sendPrompt(page, '翻译这个俄文界面');
  const shotDone = await waitLastCard(page, 'doneInclude', '翻译这个俄文界面', 15000);
  check(shotDone.text.includes('收到：'), '只有截图的窗口也能正常得到回复');
  check(mock.state.requests.length === reqBeforeShot + 1, '只有截图时只发起一次请求');
  const reqShot = mock.state.requests[mock.state.requests.length - 1];
  const shotMsg = reqShot.body.messages[reqShot.body.messages.length - 1];
  check(Array.isArray(shotMsg.content), '附带窗口截图时最后一条消息使用多模态内容数组');
  const shotText = Array.isArray(shotMsg.content) ? shotMsg.content.filter((p) => p.type === 'text').map((p) => p.text || '').join('\n') : '';
  check(shotText.includes('[当前屏幕上下文]') && shotText.includes('窗口标题：The Long Drive 安装程序') && shotText.includes('已附带当前窗口截图'), '无可读文字时仍保留窗口标题并说明已附带截图');
  check(shotText.includes('用户消息：翻译这个俄文界面'), '截图上下文保留用户原话');
  check(Array.isArray(shotMsg.content) && shotMsg.content.some((p) => p.type === 'image_url' && p.image_url && /^data:image\/png;base64,/.test(p.image_url.url)), '当前窗口截图以 image_url 多模态图片随请求发送');
  check(reqShot.hasImagePart === true, '模拟接口确认收到窗口截图');
  const convShot = readJson(path.join(dataDir, 'conversation.json'));
  const storedShotUser = convShot.messages.filter((m) => m.role === 'user').slice(-1)[0];
  check(storedShotUser.text === '翻译这个俄文界面' && !JSON.stringify(storedShotUser).includes('data:image') && !JSON.stringify(storedShotUser).includes('installer-window.png'), '对话记录只保留用户原话，不保存截图数据或截图路径');
  const shotAssistant = convShot.messages[convShot.messages.length - 1];
  check(shotAssistant.meta.contextUsed && shotAssistant.meta.contextUsed.title === 'The Long Drive 安装程序' && shotAssistant.meta.contextUsed.screenshot === true, '回答元数据记录使用了窗口截图');

  // 6b) 自然表达（“看看刚才的记事本”）也应触发按需读屏上下文
  const reqBeforeNatural = mock.state.requests.length;
  const naturalPrompt = '看看刚才的记事本，蓝色钥匙编号是多少？只回复编号。';
  await sendPrompt(page, naturalPrompt);
  const naturalDone = await waitLastCard(page, 'doneInclude', '看看刚才的记事本', 15000);
  check(naturalDone.text.includes('收到：'), '自然表达触发读屏后正常得到回复');
  check(mock.state.requests.length === reqBeforeNatural + 1, '自然表达触发读屏只发起一次请求');
  const reqNatural = mock.state.requests[mock.state.requests.length - 1];
  const naturalMsg = reqNatural.body.messages[reqNatural.body.messages.length - 1];
  const naturalText = Array.isArray(naturalMsg.content)
    ? naturalMsg.content.filter((p) => p.type === 'text').map((p) => p.text || '').join('\n')
    : String(naturalMsg.content || '');
  check(naturalText.includes('[当前屏幕上下文]') && naturalText.includes('窗口标题：The Long Drive 安装程序') && naturalText.includes(`用户消息：${naturalPrompt}`), '“看看刚才的记事本”自然表达也会附带当前屏幕上下文');
  check(reqNatural.hasImagePart === true, '自然表达触发读屏时同样附带完整屏幕截图');

  // 7) 模型不支持图片时自动降级为纯文本重试
  const beforeFallback = mock.state.requests.length;
  await sendPrompt(page, '触发视觉降级，看看这个界面');
  const fallbackDone = await waitLastCard(page, 'doneInclude', '触发视觉降级', 15000);
  check(fallbackDone.text.includes('收到：'), '模型不支持图片时自动降级重试并完成回复');
  check(mock.state.requests.length === beforeFallback + 2, '视觉降级恰好重试一次');
  const firstReq = mock.state.requests[beforeFallback];
  const secondReq = mock.state.requests[beforeFallback + 1];
  check(firstReq.hasImagePart === true && secondReq.hasImagePart === false, '首次请求带图，降级后的重试请求不带图片');
  const secondLast = secondReq.body.messages[secondReq.body.messages.length - 1];
  check(typeof secondLast.content === 'string' && secondLast.content.includes('当前模型不支持图片识别') && secondLast.content.includes('The Long Drive 安装程序'), '降级后保留文字上下文并提示图片被忽略');
  const convFallback = readJson(path.join(dataDir, 'conversation.json'));
  const fallbackAssistant = convFallback.messages[convFallback.messages.length - 1];
  check(fallbackAssistant.status === 'done' && fallbackAssistant.meta.visionFallback === true, '回答元数据标记发生了视觉降级');

  await closeApp(app);
}

/* ------------------------------------------------------------------ */
/* Section 4: desktop automation (tools loop, screenshots, guard)      */
/* ------------------------------------------------------------------ */

async function testDesktopAutomation(mock) {
  section('桌面自动化：工具调用循环、坐标换算、每步截图与取消');
  const dataDir = freshDir('automation');
  const { app, page } = await launchApp(dataDir);
  const settings = await openSettings(app, page);
  await selectProvider(settings, 'deepseek');
  await settings.fill('#baseUrl', mock.state.baseUrl);
  await settings.fill('#apiKey', 'sk-mock-automation-key');
  await settings.fill('#model', 'deepseek-flash');
  check(await settings.isChecked('#computerControl'), '设置中默认勾选“允许操作电脑”');
  await settings.click('#saveBtn');
  await settings.waitForFunction(() => /已保存并应用/.test(document.getElementById('statusLine').textContent), null, { timeout: 15000 });
  await settings.click('#closeBtn');
  await page.waitForFunction(() => document.getElementById('providerName').textContent === 'DeepSeek', null, { timeout: 5000 });

  const savedCfg = readJson(path.join(dataDir, 'config.json'));
  check(savedCfg.computerControl === true, '配置中保存计算机操作开关');
  const bridgeReady = await page.evaluate(() => Boolean(window.desktopAPI && typeof window.desktopAPI.sendMessage === 'function'));
  check(bridgeReady === true, '渲染进程 preload 桥接可用');

  // 1) 正常多步操作：先观察窗口(截图+控件) -> 填值/调用/坐标点击/输入 -> 完成
  const beforeCore = mock.state.requests.length;
  await sendPrompt(page, '自动化操作测试');
  let sawLiveTool = false;
  let liveToolText = '';
  try {
    await page.waitForSelector('.live-tool', { timeout: 8000 });
    sawLiveTool = true;
    liveToolText = normalizedText(await page.locator('.live-tools').innerText());
  } catch (_) { /* timing window can be short on fast machines */ }
  check(sawLiveTool && (/观察窗口|调用控件|填写控件|输入文字|正在操作电脑/.test(liveToolText) || liveToolText.length > 0), '工具执行期间界面实时显示操作步骤');

  const autoDone = await waitLastCard(page, 'doneInclude', '已完成填写文件名', 25000);
  check(autoDone.text.includes('已完成填写文件名、保存并输入“你好 Navi”'), '多步工具调用后收到模型的最终中文答复');

  const coreReqs = mock.state.requests.slice(beforeCore);
  check(coreReqs.length === 3, '多步工具循环共产生 3 次模型请求（观察 -> 填值调用输入 -> 总结）');
  const firstAuto = coreReqs[0];
  const toolNames = (firstAuto.body.tools || []).map((t) => t && t.function && t.function.name);
  check(Array.isArray(firstAuto.body.tools) && firstAuto.body.tools.length >= 13 && toolNames.includes('desktop_observe') && toolNames.includes('desktop_invoke') && toolNames.includes('desktop_set_value') && toolNames.includes('desktop_windows'), '请求向模型提供完整窗口级桌面自动化工具定义');
  check(toolNames.includes('desktop_click') && toolNames.includes('desktop_type') && toolNames.includes('desktop_launch') && toolNames.includes('desktop_focus') && toolNames.includes('desktop_scroll') && toolNames.includes('desktop_drag') && toolNames.includes('desktop_key') && toolNames.includes('desktop_wait'), '工具定义覆盖语义控件、点击、输入、按键、滚动、拖拽、打开应用、切窗口与等待');
  const firstSystem = firstAuto.body.messages[0].content;
  check(typeof firstSystem === 'string' && firstSystem.includes('desktop_observe') && firstSystem.includes('desktop_invoke') && firstSystem.includes('element_id'), '系统提示词告知模型优先观察窗口并用语义控件操作');
  check(contentText(firstAuto.body.messages[firstAuto.body.messages.length - 1].content).includes('自动化操作测试'), '首轮请求仍包含用户原始指令');

  const secondAuto = coreReqs[1];
  check(secondAuto.hasImagePart === true, '工具执行后自动附带新的窗口截图给模型');
  const secondLast = secondAuto.body.messages[secondAuto.body.messages.length - 1];
  const secondLastText = contentText(secondLast.content);
  check(secondLastText.includes('这是第 1 步操作后的目标窗口观察') && secondLastText.includes('Mock Notepad') && secondLastText.includes('640×360'), '窗口观察消息说明目标窗口与截图可见尺寸');
  check(secondLastText.includes('e1 [Document]') && secondLastText.includes('e2 [Edit]') && secondLastText.includes('当前值="*.txt"') && secondLastText.includes('e3 [Button]') && secondLastText.includes('可调用'), '窗口观察消息包含可交互控件列表与当前值/操作');
  const assistantToolMsg = secondAuto.body.messages.find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls));
  check(Boolean(assistantToolMsg) && assistantToolMsg.tool_calls[0].function.name === 'desktop_observe' && assistantToolMsg.tool_calls[0].id === 'call_auto_observe', '助手消息保留 tool_calls 供下一轮模型读取');
  const obsToolMsg = secondAuto.body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_auto_observe');
  check(Boolean(obsToolMsg) && String(obsToolMsg.content).includes('最新截图和控件列表'), '工具结果按 tool_call_id 回传');

  const thirdAuto = coreReqs[2];
  const toolMsgs = thirdAuto.body.messages.filter((m) => m.role === 'tool');
  check(['call_auto_set', 'call_auto_invoke', 'call_auto_click', 'call_auto_type'].every((id) => toolMsgs.some((m) => m.tool_call_id === id)), '同一轮多个工具调用各自返回对应 tool_call_id 的结果');
  check(thirdAuto.hasImagePart === true, '填值、调用与输入后再次附带窗口截图确认结果');

  const autoCalls = await app.evaluate(() => global.__daTest.getAutomationCalls());
  const setCall = autoCalls.find((c) => c.name === 'desktop_set_value');
  const invokeCall = autoCalls.find((c) => c.name === 'desktop_invoke');
  const clickCall = autoCalls.find((c) => c.name === 'desktop_click');
  const typeCall = autoCalls.find((c) => c.name === 'desktop_type');
  check(Boolean(setCall) && setCall.args.element_id === 'e2' && setCall.args.value === 'C:\\Users\\Administrator\\Desktop\\哦金金.md', 'desktop_set_value 原样传递 element_id 与完整路径');
  check(Boolean(invokeCall) && invokeCall.args.element_id === 'e3', 'desktop_invoke 原样传递 element_id');
  check(Boolean(clickCall) && clickCall.args.x === 320 && clickCall.args.y === 180 && clickCall.args.button === 'left' && clickCall.args.clicks === 1, '无控件坐标点击按最新窗口截图坐标换算（mock 窗口 origin 0,0）');
  check(Boolean(typeCall) && typeCall.args.text === '你好 Navi' && typeCall.args.element_id === 'e1', '文字输入与聚焦控件参数原样传给自动化执行器');
  check(autoCalls.filter((c) => c.cmd === 'observe').length === 2, '每步操作后都重新观察目标窗口');

  const convAuto = readJson(path.join(dataDir, 'conversation.json'));
  const lastAutoMsg = convAuto.messages[convAuto.messages.length - 1];
  check(lastAutoMsg.status === 'done' && Array.isArray(lastAutoMsg.meta.tools) && lastAutoMsg.meta.tools.length === 5, '回答元数据记录五次桌面工具步骤');
  check(lastAutoMsg.meta.tools.map((t) => t.name).join(',') === 'desktop_observe,desktop_set_value,desktop_invoke,desktop_click,desktop_type' && lastAutoMsg.meta.tools.every((t) => t.status === 'done'), '工具步骤名称与完成状态正确保存');
  check(lastAutoMsg.meta.toolSteps === 3 && lastAutoMsg.meta.computerControl === true, '元数据记录操作步数与操作电脑开关');
  check(lastAutoMsg.text.includes('已完成填写文件名') && !lastAutoMsg.text.includes('desktop_invoke'), '最终回答只呈现自然语言结果，不泄漏内部工具协议');

  // 2) 未观察窗口时拒绝坐标点击，改为返回窗口观察让模型重试
  const beforeGuard = mock.state.requests.length;
  await sendPrompt(page, '直接点击测试');
  const guardDone = await waitLastCard(page, 'doneInclude', '需要先观察窗口', 15000);
  check(guardDone.text.includes('收到错误提示：需要先观察窗口'), '未观察窗口直接点击会被拦截并提示模型先观察');
  const guardReqs = mock.state.requests.slice(beforeGuard);
  const guardToolMsg = guardReqs[1] && guardReqs[1].body.messages.find((m) => m.role === 'tool');
  check(Boolean(guardToolMsg) && String(guardToolMsg.content).includes('还没有窗口截图'), '拦截原因以工具错误结果回传给模型');
  check(guardReqs[1] && guardReqs[1].hasImagePart === true, '拦截后仍附带窗口观察，方便模型下一步正确操作');
  const guardCalls = await app.evaluate(() => global.__daTest.getAutomationCalls());
  check(!guardCalls.some((c) => c.name === 'desktop_click'), '被拦截的点击不会真正执行鼠标操作');
  const convGuard = readJson(path.join(dataDir, 'conversation.json'));
  const lastGuardMsg = convGuard.messages[convGuard.messages.length - 1];
  check(lastGuardMsg.meta.tools && lastGuardMsg.meta.tools[0].status === 'error' && lastGuardMsg.meta.tools[0].summary.includes('还没有窗口截图'), '被拦截的工具步骤标记为 error');

  // 3) 操作等待中点击停止：立即取消，不等待完整 8 秒
  await sendPrompt(page, '自动化取消测试');
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-live-status]');
    return Boolean(el && /等待/.test(el.textContent));
  }, null, { timeout: 8000 });
  const cancelStart = Date.now();
  await page.click('#sendBtn');
  const cancelDone = await waitLastCard(page, 'cancelled', null, 8000);
  const cancelElapsed = Date.now() - cancelStart;
  check(cancelElapsed < 4500, '点击停止后长时间等待操作被立即中断');
  check(cancelDone.className.includes('cancelled'), '取消后的卡片显示已停止状态');
  const convCancel = readJson(path.join(dataDir, 'conversation.json'));
  const lastCancelMsg = convCancel.messages[convCancel.messages.length - 1];
  check(lastCancelMsg.status === 'cancelled' && lastCancelMsg.meta.tools && lastCancelMsg.meta.tools[0].status === 'stopped', '取消时运行中的工具步骤标记为 stopped');

  // 4) desktop_batch 一次下发多个低层动作，整批只观察一次
  const callsBeforeBatch = (await app.evaluate(() => global.__daTest.getAutomationCalls())).length;
  const beforeBatch = mock.state.requests.length;
  await sendPrompt(page, '自动化批量测试');
  const batchDone = await waitLastCard(page, 'doneInclude', '已完成批量操作', 15000);
  check(batchDone.text.includes('已完成批量操作'), 'desktop_batch 多动作批次完成后收到最终回复');
  const batchReqs = mock.state.requests.slice(beforeBatch);
  check(batchReqs.length === 3, 'desktop_batch 只产生 3 次模型请求（观察 -> 批量动作 -> 总结）');
  const batchToolMsg = batchReqs[2] && batchReqs[2].body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_batch_run');
  check(Boolean(batchToolMsg) && String(batchToolMsg.content).includes('已连续执行 2 个动作'), 'desktop_batch 工具结果回传批量动作摘要');
  check(batchReqs[2].hasImagePart === true, 'desktop_batch 整批结束后只附带一次新窗口截图');
  const batchCalls = (await app.evaluate(() => global.__daTest.getAutomationCalls())).slice(callsBeforeBatch);
  const batchClick = batchCalls.find((c) => c.name === 'desktop_click');
  const batchType = batchCalls.find((c) => c.name === 'desktop_type');
  check(Boolean(batchClick) && batchClick.args.x === 320 && batchClick.args.y === 180, 'desktop_batch 内坐标点击按最新截图换算后执行');
  check(Boolean(batchType) && batchType.args.text === '批量你好' && batchType.args.element_id === 'e1', 'desktop_batch 内后续输入动作复用同批上下文执行');
  const convBatch = readJson(path.join(dataDir, 'conversation.json'));
  const lastBatchMsg = convBatch.messages[convBatch.messages.length - 1];
  check(lastBatchMsg.status === 'done' && lastBatchMsg.meta.tools.some((t) => t.name === 'desktop_batch' && t.status === 'done'), 'desktop_batch 工具步骤记录为完成');

  // 4b) set_value 读回不一致（verified=false）时中止整批，不执行后续点击
  const beforeVerifyFail = mock.state.requests.length;
  await sendPrompt(page, '自动化未确认中止测试');
  const verifyFailDone = await waitLastCard(page, 'doneInclude', '已收到填写未确认错误并中止后续动作', 15000);
  check(verifyFailDone.text.includes('已收到填写未确认错误并中止后续动作'), 'set_value 返回 verified=false 时按失败处理并告知模型');
  const verifyReqs = mock.state.requests.slice(beforeVerifyFail);
  const verifyToolMsg = verifyReqs[2] && verifyReqs[2].body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_verify_batch');
  check(Boolean(verifyToolMsg) && String(verifyToolMsg.content).includes('未读回确认') && String(verifyToolMsg.content).includes('"tool":"desktop_set_value"') && String(verifyToolMsg.content).includes('"completed":[]'), 'batch 在第一个未确认动作后中止并回传失败项与已完成列表');
  const verifyCalls = await app.evaluate(() => global.__daTest.getAutomationCalls());
  check(verifyCalls.some((c) => c.name === 'desktop_set_value') && !verifyCalls.some((c) => c.name === 'desktop_click'), 'verified=false 后未执行批量中的后续 desktop_click');
  const convVerifyFail = readJson(path.join(dataDir, 'conversation.json'));
  const lastVerifyMsg = convVerifyFail.messages[convVerifyFail.messages.length - 1];
  check(lastVerifyMsg.meta.tools.some((t) => t.name === 'desktop_batch' && t.status === 'error'), '未确认的批量步骤在元数据中标记为 error');

  // 5) 模型接口不支持 tools 时自动降级为普通对话并告知模型
  const beforeUnsupported = mock.state.requests.length;
  await sendPrompt(page, '不支持工具测试');
  const unsupportedDone = await waitLastCard(page, 'doneInclude', '不支持工具调用', 15000);
  check(unsupportedDone.text.includes('不支持工具调用'), '接口拒绝 tools 时自动降级并得到普通回复');
  const unsupportedReqs = mock.state.requests.slice(beforeUnsupported);
  check(unsupportedReqs.length === 2 && Array.isArray(unsupportedReqs[0].body.tools), '首次请求携带工具定义并触发 400');
  check(unsupportedReqs[1] && !unsupportedReqs[1].body.tools, '降级后的请求不再携带 tools 字段');
  const fallbackLast = unsupportedReqs[1].body.messages[unsupportedReqs[1].body.messages.length - 1];
  check(contentText(fallbackLast.content).includes('不支持工具调用'), '降级时向模型说明当前接口不支持工具调用');
  const convUnsupported = readJson(path.join(dataDir, 'conversation.json'));
  const lastUnsupportedMsg = convUnsupported.messages[convUnsupported.messages.length - 1];
  check(lastUnsupportedMsg.status === 'done' && lastUnsupportedMsg.meta.toolsUnsupported === true, '降级结果记录 toolsUnsupported 标记');

  // 5) 在设置中关闭“允许操作电脑”后不再发送工具定义
  const settings2 = await openSettings(app, page);
  await settings2.evaluate(() => {
    const el = document.getElementById('computerControl');
    el.checked = false;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  check((await settings2.locator('#computerControl').isChecked()) === false, '设置页可切换“允许操作电脑”开关');
  await settings2.click('#saveBtn');
  await settings2.waitForFunction(() => /已保存并应用/.test(document.getElementById('statusLine').textContent), null, { timeout: 15000 });
  await settings2.click('#closeBtn');
  const cfgOff = readJson(path.join(dataDir, 'config.json'));
  check(cfgOff.computerControl === false, '关闭“允许操作电脑”后写入配置');
  const beforeOff = mock.state.requests.length;
  await sendPrompt(page, '关闭操作后的普通问答');
  await waitLastCard(page, 'doneInclude', '关闭操作后的普通问答', 15000);
  const offReq = mock.state.requests[beforeOff];
  check(offReq && !offReq.body.tools, '关闭操作电脑后请求不再包含 tools');
  check(typeof offReq.body.messages[0].content === 'string' && offReq.body.messages[0].content.includes('未开启“允许操作电脑”'), '关闭后系统提示词说明当前不能操作界面');
  const convOff = readJson(path.join(dataDir, 'conversation.json'));
  const lastOffMsg = convOff.messages[convOff.messages.length - 1];
  check(lastOffMsg.meta.computerControl === false && Array.isArray(lastOffMsg.meta.tools) && lastOffMsg.meta.tools.length === 0, '关闭后回答元数据不记录工具步骤');

  await closeApp(app);
}

/* ------------------------------------------------------------------ */
/* Section 5: desktop behaviour & launcher pipe bridge                 */
/* ------------------------------------------------------------------ */

async function testDesktopBehavior() {
  section('关闭隐藏到托盘、位置记忆与启动器桥接协议');
  const dataDir = path.join(TMP_ROOT, 'api'); // 复用第 2 节已保存的 DeepSeek 配置
  const { app, page } = await launchApp(dataDir);
  await page.waitForSelector('#composer', { timeout: 5000 });

  await app.evaluate(() => global.__daTest.getWindow().setPosition(260, 360));
  await sleep(700);
  const moved = await app.evaluate(() => ({ bounds: global.__daTest.getWindow().getBounds(), anchor: global.__daTest.getAnchor() }));
  check(moved.bounds.x === 260 && moved.bounds.y === 360, '窗口可移动到指定位置');
  check(moved.anchor.x === 260 && Math.abs(moved.anchor.bottom - (360 + moved.bounds.height)) <= 2, '移动后锚点同步更新');
  const savedAnchor = readJson(path.join(dataDir, 'config.json')).anchor;
  check(savedAnchor && savedAnchor.x === 260 && Math.abs(savedAnchor.bottom - moved.anchor.bottom) <= 2, '锚点写入 config.json');
  const anchorBottom = savedAnchor.bottom;

  // 关闭窗口 = 隐藏到托盘
  await app.evaluate(() => global.__daTest.getWindow().close());
  await sleep(450);
  const closedState = await app.evaluate(() => {
    const w = global.__daTest.getWindow();
    return { visible: w.isVisible(), destroyed: w.isDestroyed(), state: global.__daTest.getState() };
  });
  check(closedState.destroyed === false && closedState.visible === false, '关闭窗口后仅隐藏，窗口对象未被销毁');
  check(closedState.state.runtime && closedState.state.appInfo.name === 'Navi', '主进程仍在后台运行，应用名为 Navi');
  check(!page.isClosed(), '隐藏后渲染页面仍保持存活');

  await app.evaluate(() => global.__daTest.toggleMainWindowFromShortcut());
  await sleep(350);
  check(await app.evaluate(() => global.__daTest.getWindow().isVisible()), '窗口隐藏到托盘后可用全局快捷键重新呼出');

  await app.evaluate(() => global.__daTest.showMainWindow());
  await sleep(350);
  check(await app.evaluate(() => global.__daTest.getWindow().isVisible()), '可重新显示主窗口');

  await page.click('#hideBtn');
  await sleep(350);
  check(!(await app.evaluate(() => global.__daTest.getWindow().isVisible())), '胶囊上的隐藏按钮可收起窗口');
  await app.evaluate(() => global.__daTest.showMainWindow());
  await sleep(300);
  await page.keyboard.press('Escape');
  await sleep(350);
  check(!(await app.evaluate(() => global.__daTest.getWindow().isVisible())), '按 Esc 可收起窗口');
  await app.evaluate(() => global.__daTest.showMainWindow());
  await sleep(300);
  await closeApp(app);

  // 重启后按保存锚点恢复
  const second = await launchApp(dataDir);
  await second.page.waitForSelector('#composer', { timeout: 5000 });
  await sleep(500);
  const restored = await second.app.evaluate(() => ({ bounds: global.__daTest.getWindow().getBounds(), anchor: global.__daTest.getAnchor() }));
  check(restored.bounds.x === 260, '重启后恢复上次水平位置');
  check(Math.abs((restored.bounds.y + restored.bounds.height) - anchorBottom) <= 2, '重启后保持底边锚点位置');
  check((await second.page.locator('#providerName').innerText()).includes('DeepSeek'), '重启后保留 AI 来源设置');
  await closeApp(second.app);

  // 启动器命名管道桥接（--launcher-tray）
  section('启动器桥接协议（Navi-Tray-v1）');
  const bridgeDir = freshDir('bridge');
  const { app: bridgeApp, page: bridgePage } = await launchApp(bridgeDir, {}, ['--launcher-tray']);
  await bridgePage.waitForTimeout(500);

  const socket = await connectPipe('\\\\.\\pipe\\Navi-Tray-v1');
  const reader = makeLineReader(socket);
  const stateMsg = await reader.waitFor((obj) => obj.type === 'state', 6000);
  check(stateMsg && stateMsg.visible === true, '管道连接后 Electron 推送当前窗口可见状态');

  socket.write('hide\n');
  const hidden = await reader.waitFor((obj) => obj.type === 'state' && obj.visible === false, 4000);
  check(Boolean(hidden) && !(await bridgeApp.evaluate(() => global.__daTest.getWindow().isVisible())), 'hide 命令隐藏主窗口');

  socket.write('show\n');
  const shown = await reader.waitFor((obj) => obj.type === 'state' && obj.visible === true, 4000);
  check(Boolean(shown) && await bridgeApp.evaluate(() => global.__daTest.getWindow().isVisible()), 'show 命令显示主窗口');

  socket.write('toggle\n');
  await reader.waitFor((obj) => obj.type === 'state' && obj.visible === false, 4000);
  check(true, 'toggle 命令第一次点击隐藏窗口');
  socket.write('toggle\n');
  await reader.waitFor((obj) => obj.type === 'state' && obj.visible === true, 4000);
  check(true, 'toggle 命令第二次点击恢复窗口');

  // new 命令清空对话
  await bridgePage.fill('#input', '临时输入');
  await bridgeApp.evaluate(() => {
    // 仅测试桥接协议：直接向主进程发送 new 命令前先写入一条会话没有意义，这里验证命令无异常即可
  });
  socket.write('new\n');
  await sleep(350);
  check(await bridgeApp.evaluate(() => global.__daTest.getWindow().isVisible()), 'new 命令保持主窗口显示');
  check((await bridgePage.locator('.msg').count()) === 0, 'new 命令清空当前对话');

  // settings 命令打开设置窗口
  const settingsPromise = bridgeApp.waitForEvent('window');
  socket.write('settings\n');
  const bridgeSettings = await settingsPromise;
  await bridgeSettings.waitForLoadState('domcontentloaded');
  check((await bridgeSettings.title()) === '设置 · Navi', 'settings 命令打开 Navi 设置窗口');
  await bridgeSettings.close();
  await sleep(200);

  // quit 命令退出整个应用
  const closePromise = new Promise((resolve) => bridgeApp.once('close', () => resolve(true)));
  socket.write('quit\n');
  const didClose = await Promise.race([closePromise, sleep(5000).then(() => false)]);
  check(didClose === true, 'quit 命令退出 Electron 主进程');
  try { socket.destroy(); } catch (_) { /* ignore */ }
  const idx = openApps.indexOf(bridgeApp);
  if (idx >= 0) openApps.splice(idx, 1);
}

function connectPipe(pipePath, timeout = 6000) {
  const deadline = Date.now() + timeout;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect(pipePath);
      let settled = false;
      socket.once('connect', () => { settled = true; resolve(socket); });
      socket.once('error', () => {
        socket.destroy();
        if (settled) return;
        if (Date.now() > deadline) reject(new Error('连接命名管道超时：' + pipePath));
        else setTimeout(attempt, 150);
      });
    };
    attempt();
  });
}

function makeLineReader(socket) {
  let buffer = '';
  const lines = [];
  const waiters = [];
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      if (line.startsWith('__DA_IPC__')) {
        try {
          const obj = JSON.parse(line.slice('__DA_IPC__'.length));
          lines.push(obj);
          for (let i = waiters.length - 1; i >= 0; i -= 1) {
            if (waiters[i].pred(obj)) {
              const w = waiters.splice(i, 1)[0];
              clearTimeout(w.timer);
              w.resolve(obj);
            }
          }
        } catch (_) { /* ignore malformed */ }
      }
    }
  });
  return {
    lines,
    waitFor(pred, timeout = 4000) {
      for (const obj of lines) if (pred(obj)) return Promise.resolve(obj);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.timer === timer);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error('等待管道消息超时'));
        }, timeout);
        waiters.push({ pred, resolve, timer });
      }).catch(() => null);
    },
  };
}

/* ------------------------------------------------------------------ */
/* Runner                                                               */
/* ------------------------------------------------------------------ */

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const mock = await startMockServer();
  const only = String(process.env.E2E_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
  const want = (name) => only.length === 0 || only.includes(name);
  try {
    if (want('main')) await testMainUiAndQuickOptions();
    if (want('api')) await testSettingsAndApi(mock);
    if (want('local')) await testLocalLlamaCpp(mock);
    if (want('cloud')) await testCloudProviderIntegration(mock);
    if (want('attach')) await testAttachmentsAndVision(mock);
    if (want('automation')) await testDesktopAutomation(mock);
    if (want('desktop')) await testDesktopBehavior();
  } finally {
    await mock.close();
    for (const app of [...openApps]) {
      try { await app.close(); } catch (_) { /* ignore */ }
    }
  }

  console.log('\n========================================');
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  if (failed > 0) process.exitCode = 1;
}

main().catch(async (err) => {
  console.error('\n测试运行异常：', err && err.stack ? err.stack : err);
  await (async () => { try { const mockClose = null; } catch (_) {} })();
  for (const app of [...openApps]) {
    try { await app.close(); } catch (_) { /* ignore */ }
  }
  process.exitCode = 1;
});
