'use strict';

/**
 * 多渠道网页额度 Electron 端到端：服务选择、GPT 网页 Cookie 登录、
 * 隐藏 Chromium 官方页面式输入/发送/流式读取，以及设置页“退出 Navi”。
 * 全部使用本地模拟页面，不连接真实账号。
 */

const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const { startGptMock } = require('./web-mock.js');

const ROOT = path.resolve(__dirname, '..');
const TMP_ROOT = path.join(ROOT, '.tmp-test-data', 'web-multi-e2e');
const DATA_DIR = path.join(TMP_ROOT, 'data');
const SHOTS = path.join(TMP_ROOT, 'shots');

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

async function waitText(page, selector, pattern, timeout = 15000) {
  await page.waitForFunction(({ sel, source }) => {
    const el = document.querySelector(sel);
    return Boolean(el && new RegExp(source).test(el.textContent || ''));
  }, { sel: selector, source: pattern }, { timeout });
  return String(await page.locator(selector).innerText()).replace(/\s+/g, ' ').trim();
}

async function shot(page, name) {
  if (process.env.E2E_KEEP !== '1') return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name), omitBackground: true });
}

async function main() {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const gpt = await startGptMock();
  let app = null;
  let stderr = '';
  try {
    console.log('\n■ 启动 Navi：多渠道网页额度 + 模拟 ChatGPT 登录与页面');
    app = await electron.launch({
      executablePath: process.env.NAVI_E2E_EXECUTABLE || require('electron'),
      args: process.env.NAVI_E2E_EXECUTABLE ? ['--no-sandbox'] : ['.', '--no-sandbox'],
      cwd: ROOT,
      env: {
        ...process.env,
        DESKTOP_ASSISTANT_TEST: '1',
        DESKTOP_ASSISTANT_DATA_DIR: DATA_DIR,
        NAVI_E2E_WEB_LOGIN_URLS: JSON.stringify({ gpt: gpt.loginUrl }),
        NAVI_E2E_WEB_APP_URLS: JSON.stringify({ gpt: gpt.appUrl }),
      },
      timeout: 30000,
    });
    app.process().stderr.on('data', (chunk) => { stderr += String(chunk); });
    const page = await app.firstWindow();
    await page.waitForSelector('#composer', { timeout: 20000 });
    await page.waitForTimeout(350);
    const state0 = await app.evaluate(() => global.__daTest.getState());
    check((state0.webVendors || []).map((item) => item.id).join(',') === 'deepseek,gpt,claude,gemini', '网页额度提供 DeepSeek、GPT、Claude、Gemini 四个服务');
    check(state0.webVendors.find((v) => v.id === 'claude').models.length === 4 && state0.webVendors.find((v) => v.id === 'gemini').models.length === 3, '各服务返回自己的模型目录');

    const settingsPromise = app.waitForEvent('window');
    await page.click('#settingsBtn');
    const settings = await settingsPromise;
    await settings.waitForLoadState('domcontentloaded');
    await settings.waitForSelector('.provider-tab[data-category="web"]', { timeout: 15000 });
    await settings.waitForTimeout(300);
    check(await settings.locator('#modelChatSection').isVisible() && await settings.locator('#systemPromptSection').isVisible(), 'API 来源显示“模型与对话”和“系统提示词”');
    await settings.selectOption('#thinkingSelect', 'high');
    await settings.fill('#systemPrompt', 'DeepSeek API 独立提示词');
    await settings.click('.provider-tab[data-category="local"]');
    await settings.waitForTimeout(150);
    check((await settings.locator('#thinkingSelect').inputValue()) !== 'high' && (await settings.locator('#systemPrompt').inputValue()) !== 'DeepSeek API 独立提示词', '本地来源的思考强度与系统提示词和 API 来源互不干扰');
    await settings.click('.provider-tab[data-category="api"]');
    await settings.waitForTimeout(150);
    check((await settings.locator('#thinkingSelect').inputValue()) === 'high' && (await settings.locator('#systemPrompt').inputValue()) === 'DeepSeek API 独立提示词', '切回 API 来源后保留它自己的思考强度与提示词');
    await settings.selectOption('#thinkingSelect', 'medium');
    await settings.click('#resetPromptBtn');
    await settings.click('.provider-tab[data-category="web"]');
    await settings.waitForSelector('.provider-tile[data-web-vendor="deepseek"]');
    await settings.click('.provider-tile[data-provider="web"][data-web-vendor="deepseek"]');
    await settings.waitForSelector('#webPanel:not([hidden])');
    check(await settings.locator('#modelChatSection').isHidden() && await settings.locator('#systemPromptSection').isHidden(), '网页来源隐藏“模型与对话”和“系统提示词”');
    check(await settings.locator('#permissionSection').isVisible(), '网页来源仍保留全局“权限”设置');
    const vendorTiles = await settings.locator('.provider-tile[data-provider="web"]').evaluateAll((list) => list.map((n) => ({ id: n.dataset.webVendor, name: n.querySelector('.tile-name').textContent })));
    check(vendorTiles.map((v) => v.id).join(',') === 'deepseek,gpt,claude,gemini' && vendorTiles.some((v) => v.name.includes('ChatGPT')), '设置页网页类别列出 DeepSeek、GPT、Claude、Gemini 四种网页服务');
    check((await settings.locator('#model').inputValue()) === 'deepseek-web-default' && (await settings.locator('#webStatusText').innerText()).includes('尚未登录'), '默认仍是 DeepSeek 网页服务且未登录');

    await settings.click('.provider-tile[data-web-vendor="claude"]');
    check((await settings.locator('#model').inputValue()) === 'claude-web-haiku-5-5' && (await settings.locator('#webAccountTitle').innerText()).includes('Claude'), '切换到 Claude 后模型默认值、账号标题同步切换');
    await settings.click('.provider-tile[data-web-vendor="gemini"]');
    check((await settings.locator('#model').inputValue()) === 'gemini-web-3-8-flash' && (await settings.locator('#modelHint').innerText()).includes('gemini-web-3-8-flash'), '切换到 Gemini 后模型默认值、提示同步切换');
    await settings.click('.provider-tile[data-web-vendor="gpt"]');
    check((await settings.locator('#model').inputValue()) === 'gpt-web-default' && (await settings.locator('#webAccountTitle').innerText()).includes('GPT'), '切换到 GPT 后使用 ChatGPT 网页模型');
    await shot(settings, '01-multi-vendor-gpt-login.png');

    await settings.click('#saveBtn');
    let status = await waitText(settings, '#statusLine', '登录', 4000);
    check(/登录/.test(status) && readJson(path.join(DATA_DIR, 'config.json')).provider === 'deepseek', 'GPT 未登录时不能保存切换');

    console.log('\n■ GPT 网页 Cookie 登录检测与独立分区');
    const loginPromise = app.waitForEvent('window');
    await settings.click('#webLoginBtn');
    const loginWindow = await loginPromise;
    await loginWindow.waitForLoadState('domcontentloaded').catch(() => {});
    status = await waitText(settings, '#webStatusText', '已登录', 12000);
    check(status.includes('已登录') && (await settings.locator('#webLogoutBtn').isVisible()), '检测到 ChatGPT 登录 Cookie 后自动保存 GPT 登录状态');
    await loginWindow.waitForEvent('close', { timeout: 5000 }).catch(() => {});
    const cfgGpt = readJson(path.join(DATA_DIR, 'config.json'));
    const diskGpt = fs.readFileSync(path.join(DATA_DIR, 'config.json'), 'utf8');
    check(Boolean(cfgGpt.providers.web.webAccounts.gpt.authEnc) && !diskGpt.includes('cookie-session') && !cfgGpt.providers.web.webAccounts.claude.authEnc, 'GPT 登录标记加密保存，且不污染 Claude / Gemini / 原 API 凭据');
    const parts = fs.existsSync(path.join(DATA_DIR, 'Partitions')) ? fs.readdirSync(path.join(DATA_DIR, 'Partitions')) : [];
    check(parts.some((name) => name.toLowerCase().includes('navi-web-gpt')), 'GPT 登录使用独立持久化分区 navi-web-gpt');
    await shot(settings, '02-multi-vendor-gpt-logged-in.png');

    console.log('\n■ 测试连接：隐藏 Chromium 驱动官方页面式输入框');
    await settings.click('#testBtn');
    try {
      status = await waitText(settings, '#statusLine', '连接成功', 25000);
    } catch (err) {
      console.error('[GPT 测试连接诊断] statusLine=', await settings.locator('#statusLine').innerText());
      console.error('[GPT 模拟页面请求]=', JSON.stringify(gpt.state.requests));
      throw err;
    }
    check(status.includes('连接成功') && status.includes('GPT 网页账号额度'), 'GPT 测试连接通过本机反代 + ChatGPT 网页页面完成');
    check(gpt.state.requests.some((item) => item.url === '/chat' && item.cookie.includes('next-auth.session-token=mock-gpt-session')), '隐藏会话窗口复用 GPT 独立分区 Cookie 加载页面');
    await settings.click('#saveBtn');
    await waitText(settings, '#statusLine', '已保存并应用', 6000);
    const saved = readJson(path.join(DATA_DIR, 'config.json'));
    check(saved.provider === 'web' && saved.providers.web.webProvider === 'gpt' && saved.providers.web.model === 'gpt-web-default', '保存后网页来源为 GPT / gpt-web-default');

    console.log('\n■ 主对话、工具降级与可见退出入口');
    await settings.click('#closeBtn');
    await page.waitForFunction(() => document.querySelector('#providerName').textContent === '网页额度', null, { timeout: 5000 });
    check((await page.locator('#providerModel').innerText()) === 'gpt-web-default', '悬浮框显示 GPT 网页模型');
    const chatRequestsBefore = gpt.state.requests.filter((item) => item.url === '/chat').length;
    await page.fill('#input', 'GPT 网页你好');
    await page.press('#input', 'Enter');
    await page.waitForFunction(() => {
      const cards = document.querySelectorAll('.msg.assistant .assistant-card');
      if (!cards.length) return false;
      const card = cards[cards.length - 1];
      return !card.classList.contains('pending') && card.innerText.includes('GPT 网页额度已接通');
    }, null, { timeout: 25000 });
    const cardText = String(await page.locator('.msg.assistant .assistant-card').last().innerText()).replace(/\s+/g, ' ').trim();
    check(cardText.includes('你好，GPT 网页额度已接通。'), '悬浮框收到 GPT 网页流式正文');
    const conv = readJson(path.join(DATA_DIR, 'conversation.json'));
    const last = conv.messages[conv.messages.length - 1];
    check(last.status === 'done' && last.providerId === 'web' && last.model === 'gpt-web-default' && last.text.includes('GPT 网页额度已接通'), 'GPT 网页回复正确写入会话');
    check(Boolean(last.meta && last.meta.computerControl === false && Array.isArray(last.meta.tools) && last.meta.tools.length === 0), 'GPT 网页同样不启用桌面自动化、不发送 tools');
    check(gpt.state.requests.filter((item) => item.url === '/chat').length > chatRequestsBefore, '主对话重新加载 ChatGPT 页面独立完成了一次请求');
    await shot(page, '03-gpt-web-chat.png');

    console.log('\n■ GPT 网页纯图片回复（无正文文字）');
    await page.fill('#input', '帮我生图：一张测试图');
    await page.press('#input', 'Enter');
    let imageReplyOk = true;
    try {
      await page.waitForFunction(() => {
        const cards = document.querySelectorAll('.msg.assistant .assistant-card');
        if (!cards.length) return false;
        const card = cards[cards.length - 1];
        return !card.classList.contains('pending') && card.querySelectorAll('.assistant-images img').length > 0;
      }, null, { timeout: 15000 });
    } catch (_) {
      imageReplyOk = false;
    }
    check(imageReplyOk, 'GPT 网页只返回图片、没有正文时不会等到超时，图片能回到 Navi 对话');
    const convImg = readJson(path.join(DATA_DIR, 'conversation.json'));
    const lastImg = convImg.messages[convImg.messages.length - 1];
    check(lastImg.status === 'done' && lastImg.meta && Array.isArray(lastImg.meta.images) && lastImg.meta.images.length === 1, 'GPT 生成的图片已写入消息附件');
    await shot(page, '04-gpt-web-image.png');

    const settings2Promise = app.waitForEvent('window');
    await page.click('#settingsBtn');
    const settings2 = await settings2Promise;
    await settings2.waitForLoadState('domcontentloaded');
    await settings2.waitForSelector('#quitBtn', { timeout: 15000 });
    await settings2.waitForTimeout(300);
    check(await settings2.locator('#quitBtn').isVisible() && (await settings2.locator('#quitBtn').innerText()).includes('退出 Navi'), '设置页提供始终可见的“退出 Navi”按钮，托盘不可用时也能退出');
    const closed = new Promise((resolve) => app.once('close', () => resolve(true)));
    await settings2.click('#quitBtn');
    const didQuit = await Promise.race([closed, new Promise((resolve) => setTimeout(() => resolve(false), 6000))]);
    check(didQuit === true, '点击“退出 Navi”后应用进程完整退出');
    if (didQuit) app = null;
  } finally {
    if (app) {
      try { await app.close(); } catch (_) { /* ignore */ }
    }
    await gpt.close();
  }
  if (failed > 0) {
    if (stderr) console.error('\nElectron stderr tail:\n' + stderr.slice(-2500));
    process.exitCode = 1;
  }
  console.log(`\n结果：${passed} 通过，${failed} 失败`);
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
