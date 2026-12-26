'use strict';

/**
 * Navi 网页账号额度反代 · Electron 端到端测试。
 * 使用本地模拟登录页与模拟 DeepSeek 网页接口，不接触真实账号。
 * 运行：node tests/e2e-web.js
 */

const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TMP_ROOT = path.join(ROOT, '.tmp-test-data', 'web-e2e');
const DATA_DIR = path.join(TMP_ROOT, 'data');
const SHOTS = path.join(TMP_ROOT, 'shots');
const { startWebMock, startLoginMock } = require('./web-mock.js');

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
  return Boolean(condition);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function normalized(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

async function shot(page, name) {
  if (process.env.E2E_KEEP !== '1') return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name), omitBackground: true });
}

async function waitText(page, selector, pattern, timeout = 15000) {
  await page.waitForFunction(({ sel, source }) => {
    const el = document.querySelector(sel);
    return Boolean(el && new RegExp(source).test(el.textContent || ''));
  }, { sel: selector, source: pattern }, { timeout });
  return normalized(await page.locator(selector).innerText());
}

async function main() {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const mock = await startWebMock({ difficulty: 3500, token: 'ds-rotated-token' });
  const login = await startLoginMock({
    token: 'ds-first-token',
    rotatedToken: 'ds-rotated-token',
    rotateAfterMs: 700,
  });
  let app = null;
  let stderr = '';
  try {
    console.log('\n■ 启动隔离数据目录的 Navi 与模拟网页登录/接口');
    const packagedExe = process.env.NAVI_E2E_EXECUTABLE || '';
    app = await electron.launch({
      executablePath: packagedExe || require('electron'),
      args: packagedExe ? ['--no-sandbox'] : ['.', '--no-sandbox'],
      cwd: ROOT,
      env: {
        ...process.env,
        DESKTOP_ASSISTANT_TEST: '1',
        DESKTOP_ASSISTANT_DATA_DIR: DATA_DIR,
        NAVI_E2E_WEB_LOGIN_URL: login.url,
        NAVI_E2E_WEB_UPSTREAM_URL: mock.state.origin,
      },
      timeout: 30000,
    });
    app.process().stderr.on('data', (chunk) => { stderr += String(chunk); });
    const page = await app.firstWindow();
    await page.waitForSelector('#composer', { timeout: 20000 });
    await page.waitForTimeout(350);

    const state0 = await app.evaluate(() => global.__daTest.getState());
    const ids = state0.catalog.map((item) => item.id);
    check(state0.catalog.length === 11 && ids[10] === 'web' && ids[9] === 'local' && ids[8] === 'custom', '新增第 11 个来源 web，原有 8 个 API、自定义 API 与 local 的顺序不变');
    check(state0.settings.provider === 'deepseek' && state0.settings.providers.web.web.loggedIn === false, '默认 provider 仍为 DeepSeek，网页账号初始未登录');
    check(/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(state0.settings.providers.web.baseUrl), '启动后为本机反代分配 127.0.0.1 动态端口');

    console.log('\n■ 设置页：网页类别、四个网页服务与独立登录面板');
    const settingsPromise = app.waitForEvent('window');
    await page.click('#settingsBtn');
    const settings = await settingsPromise;
    await settings.waitForLoadState('domcontentloaded');
    await settings.waitForSelector('.provider-tab[data-category="web"]', { timeout: 15000 });
    await settings.waitForTimeout(400);
    check((await settings.locator('.provider-tab').count()) === 3, '设置页把模型收纳为 API / 本地 / 网页反代 三个类别');
    await settings.click('.provider-tab[data-category="web"]');
    await settings.waitForSelector('.provider-tile[data-web-vendor="deepseek"]');
    const webTileCount = await settings.locator('.provider-tile').count();
    check(webTileCount === 4, '网页反代类别列出 DeepSeek / ChatGPT / Claude / Gemini 四个服务');
    const webTile = settings.locator('.provider-tile[data-provider="web"][data-web-vendor="deepseek"]');
    check((await webTile.locator('.tile-name').innerText()).trim() === 'DeepSeek' && (await webTile.locator('.tile-badge').count()) === 0 && (await webTile.locator('.tile-logo').count()) === 1, '网页反代卡片只显示 AI 名称与公司标志');
    await webTile.click();
    await settings.waitForSelector('#webPanel:not([hidden])');
    check(await settings.locator('#baseUrlField').isHidden(), '网页来源隐藏需手工填写的 Base URL');
    check(await settings.locator('#apiKeyField').isHidden(), '网页来源隐藏 API Key 输入框');
    check(await settings.locator('#webLogoutBtn').isHidden(), '未登录时不显示退出按钮');
    check((await settings.locator('#model').inputValue()) === 'deepseek-web-default', '网页来源默认模型为 deepseek-web-default');
    let status = await waitText(settings, '#webStatusText', '尚未登录', 3000);
    check(status === '尚未登录', '面板初始显示尚未登录');
    await shot(settings, '01-web-login-panel.png');

    await settings.click('#saveBtn');
    status = await waitText(settings, '#statusLine', '登录', 4000);
    check(/登录/.test(status) && readJson(path.join(DATA_DIR, 'config.json')).provider === 'deepseek', '未登录时禁止保存切换，原 provider 不受影响');

    console.log('\n■ 打开官方登录窗口（测试用本地模拟登录页）');
    const loginWindowPromise = app.waitForEvent('window');
    await settings.click('#webLoginBtn');
    const loginWindow = await loginWindowPromise;
    check(loginWindow !== settings && loginWindow !== page, '点击登录会打开独立的网页登录窗口');
    await loginWindow.waitForLoadState('domcontentloaded').catch(() => {});
    status = await waitText(settings, '#webStatusText', '已登录', 12000);
    check(status.includes('已登录') && (await settings.locator('#webLogoutBtn').isVisible()), '登录成功后自动回到设置页显示已登录并出现退出按钮');
    await shot(settings, '02-web-logged-in.png');
    check((await settings.locator('#webLoginBtn').innerText()).includes('切换账号'), '再次打开登录窗口可用于切换账号');
    await loginWindow.waitForEvent('close', { timeout: 8000 }).catch(() => {});
    check(loginWindow.isClosed(), '检测到新令牌并等待页面稳定后自动关闭登录窗口');
    const cfgAfterLogin = readJson(path.join(DATA_DIR, 'config.json'));
    const diskAfterLogin = fs.readFileSync(path.join(DATA_DIR, 'config.json'), 'utf8');
    check(cfgAfterLogin.providers.web.webAuthEnc.startsWith('safe:') && !diskAfterLogin.includes('ds-first-token') && !diskAfterLogin.includes('ds-rotated-token') && cfgAfterLogin.providers.web.apiKeyEnc === '', '网页令牌经 safeStorage 加密落盘，原 apiKeyEnc 未放置网页令牌');
    const parts = fs.existsSync(path.join(DATA_DIR, 'Partitions')) ? fs.readdirSync(path.join(DATA_DIR, 'Partitions')) : [];
    check(parts.some((name) => name.toLowerCase().includes('navi-web-deepseek')), '登录页使用独立持久化分区（Partitions/navi-web-deepseek）');
    const safeAfterLogin = await app.evaluate(() => global.__daTest.getState());
    check(!JSON.stringify(safeAfterLogin).includes('ds-rotated-token') && safeAfterLogin.settings.providers.web.web.loggedIn === true, '主进程返回给渲染器的状态只含登录布尔值，不含令牌');

    console.log('\n■ 获取网页模型与测试连接');
    await settings.click('#fetchModelsBtn');
    await settings.waitForFunction(() => document.querySelector('#statusLine').textContent.includes('已获取 2 个模型'), null, { timeout: 10000 });
    const options = await settings.locator('#modelMenu .model-option').evaluateAll((nodes) => nodes.map((n) => n.dataset.model));
    check(options.includes('deepseek-web-default') && options.includes('deepseek-web-expert'), '通过本机反代 /v1/models 获取到两个网页模型');
    await settings.click('#testBtn');
    try {
      status = await waitText(settings, '#statusLine', '连接成功', 20000);
    } catch (err) {
      console.error('[testBtn 超时诊断] statusLine=', await settings.locator('#statusLine').innerText());
      console.error('[testBtn 超时诊断] mock paths=', mock.state.requests.map((item) => item.path).join(', '));
      console.error('[testBtn 超时诊断] completions=', mock.state.completions.length);
      throw err;
    }
    check(status.includes('网页账号额度') && status.includes('连接成功'), '测试连接实际经本机反代与 PoW 调通模拟网页接口');
    check(mock.state.completions.length === 1 && mock.state.completions[0].validPow && mock.state.completions[0].answer.answer === mock.state.challengeAnswer, '模拟上游收到正确求解的 PoW 与登录页轮换后的 Bearer 令牌');

    console.log('\n■ 保存并切换，在悬浮框完成真实调用链');
    await settings.click('#saveBtn');
    await waitText(settings, '#statusLine', '已保存并应用', 6000);
    const savedCfg = readJson(path.join(DATA_DIR, 'config.json'));
    check(savedCfg.provider === 'web' && savedCfg.providers.web.model === 'deepseek-web-default' && savedCfg.providers.web.webAuthEnc === cfgAfterLogin.providers.web.webAuthEnc, '保存后当前来源为 web，登录令牌与模型持久化');
    await settings.click('#closeBtn');
    await page.waitForFunction(() => {
      const el = document.querySelector('#providerName');
      return el && el.textContent === '网页额度';
    }, null, { timeout: 5000 });
    check((await page.locator('#providerModel').innerText()) === 'deepseek-web-default', '悬浮框即时切换为“网页额度 / deepseek-web-default”');
    const quickOptions = async () => {
      await page.click('#optionsBtn');
      await page.waitForSelector('#optionsPanel:not([hidden])');
      const hint = await page.locator('#quickHint').innerText();
      await page.click('#optionsBtn');
      return hint;
    };
    const quickHint = await quickOptions();
    check(!/还没有登录/.test(quickHint) && /不调用工具/.test(quickHint), '快捷选项面板提示网页账号已登录且不调用工具、不操作电脑');

    const completionsBeforeChat = mock.state.completions.length;
    await page.fill('#input', '网页账号你好');
    await page.press('#input', 'Enter');
    await page.waitForFunction(() => {
      const cards = document.querySelectorAll('.msg.assistant .assistant-card');
      if (!cards.length) return false;
      const card = cards[cards.length - 1];
      return !card.classList.contains('pending') && card.innerText.includes('网页额度已接通');
    }, null, { timeout: 20000 });
    const card = page.locator('.msg.assistant .assistant-card').last();
    const cardText = normalized(await card.innerText());
    check(cardText.includes('你好，网页额度已接通。') && !cardText.includes('API Key'), '悬浮框通过网页账号额度收到完整流式回复');
    await shot(page, '03-web-chat.png');
    const conv = readJson(path.join(DATA_DIR, 'conversation.json'));
    const last = conv.messages[conv.messages.length - 1];
    check(last.role === 'assistant' && last.status === 'done' && last.providerId === 'web' && last.text.includes('你好，网页额度已接通。'), '会话正确持久化为网页来源的完成回复');
    check(Boolean(last.meta && last.meta.computerControl === false && Array.isArray(last.meta.tools) && last.meta.tools.length === 0), '网页来源直接关闭桌面自动化，不走 tools 降级');
    const chatCalls = mock.state.completions.slice(completionsBeforeChat);
    check(chatCalls.length === 1 && chatCalls[0].validPow && !chatCalls[0].prompt.includes('你叫 Navi') && chatCalls[0].prompt.includes('网页账号你好'), '主对话通过纯文字请求成功，网页来源关闭系统提示词，只发送用户对话');
    check(!chatCalls[0].prompt.includes('来源限制') && !chatCalls[0].prompt.includes('不能调用工具') && !chatCalls[0].prompt.includes('[系统指令]'), '网页反代不再注入 Navi 系统提示词，保留网页端自身行为');
    check(!chatCalls[0].body.tools && chatCalls[0].thinkingEnabled === true && chatCalls[0].modelType === 'default', '上游请求不携带 tools，思考强度“中”映射为 thinking_enabled');

    console.log('\n■ 网页来源读图：只发送本地 OCR 文字，不发送原始图片');
    const pngPath = path.join(DATA_DIR, 'web-image.png');
    fs.writeFileSync(pngPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
    const cardsBeforeImage = await page.locator('.msg.assistant .assistant-card').count();
    const completionsBeforeImage = mock.state.completions.length;
    const imageSend = await page.evaluate((p) => window.desktopAPI.sendMessage('读一下这个图片', [p]), pngPath);
    check(Boolean(imageSend && imageSend.ok), '网页来源可提交图片附件，不会直接报图片不支持');
    await page.waitForFunction((before) => {
      const cards = document.querySelectorAll('.msg.assistant .assistant-card');
      if (cards.length <= before) return false;
      return !cards[cards.length - 1].classList.contains('pending');
    }, cardsBeforeImage, { timeout: 20000 });
    const imageCalls = mock.state.completions.slice(completionsBeforeImage);
    check(imageCalls.length === 1 && !imageCalls[0].body.tools && imageCalls[0].prompt.includes('[本地图片：web-image.png]') && imageCalls[0].prompt.includes('不接收原始图片画面'), '网页图片附件只注入本地 OCR 文本说明，不发送 image_url 和 tools');
    check(imageCalls.length === 1 && imageCalls[0].chatSessionId === chatCalls[0].chatSessionId && imageCalls[0].parentMessageId === chatCalls[0].responseMessageId, '第二轮对话复用同一 DeepSeek 网页会话并接在上一轮 assistant 消息之后');
    check(imageCalls.length === 1 && !imageCalls[0].prompt.includes('网页账号你好') && !imageCalls[0].prompt.includes('你好，网页额度已接通'), '第二轮对话只发送当前用户消息，不把上一轮记录拼进 prompt');
    const convBeforeLogout = readJson(path.join(DATA_DIR, 'conversation.json'));
    const assistantCount = convBeforeLogout.messages.length;

    console.log('\n■ 退出网页账号与来源隔离');
    const settings2Promise = app.waitForEvent('window');
    await page.click('#settingsBtn');
    const settings2 = await settings2Promise;
    await settings2.waitForLoadState('domcontentloaded');
    await settings2.waitForSelector('#webPanel:not([hidden])', { timeout: 15000 });
    await settings2.waitForTimeout(300);
    check((await settings2.locator('#webStatusText').innerText()).includes('已登录'), '重新打开设置仍从加密令牌恢复登录状态');
    await settings2.click('#webLogoutBtn');
    await waitText(settings2, '#webStatusText', '尚未登录', 8000);
    check((await settings2.locator('#webLogoutBtn').isHidden()) && readJson(path.join(DATA_DIR, 'config.json')).providers.web.webAuthEnc === '', '退出后清除加密令牌并恢复未登录界面');
    await settings2.click('.provider-tab[data-category="api"]');
    await settings2.waitForSelector('.provider-tile[data-provider="deepseek"]');
    await settings2.click('.provider-tile[data-provider="deepseek"]');
    check((await settings2.locator('#webPanel').isHidden()) && (await settings2.locator('#baseUrlField').isVisible()) && (await settings2.locator('#apiKeyField').isVisible()), '切回 DeepSeek API 时原有接口地址与 API Key 表单完整恢复');
    check((await settings2.locator('#baseUrl').inputValue()) === 'https://api.deepseek.com/v1' && (await settings2.locator('#apiKeyField').isVisible()), '原有 DeepSeek API 配置未被网页额度功能改动');
    await settings2.click('#closeBtn');
    const afterLogout = await page.evaluate(() => window.desktopAPI.sendMessage('退出后发送', []));
    check(afterLogout && afterLogout.ok === false && /登录/.test(afterLogout.error || ''), '退出网页账号后发送消息会被明确拦截并提示重新登录');
    const convAfter = readJson(path.join(DATA_DIR, 'conversation.json'));
    check(convAfter.messages.length === assistantCount && mock.state.completions.length === completionsBeforeChat + 2, '未登录拦截不会产生新消息，也不消耗网页额度');
  } finally {
    if (app) {
      try { await app.close(); } catch (_) { /* ignore */ }
    }
    await login.close();
    await mock.close();
  }
  if (failed > 0) {
    if (stderr) console.error('\nElectron stderr tail:\n' + stderr.slice(-3000));
    process.exitCode = 1;
  }
  console.log(`\n结果：${passed} 通过，${failed} 失败`);
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
