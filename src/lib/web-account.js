'use strict';

/**
 * 各网页服务的独立 Electron 登录会话。
 * 登录页运行在隔离 sandbox 中；DeepSeek 读取 localStorage 的 userToken，
 * GPT / Claude / Gemini 则检测各自官方登录 Cookie。Cookie 与站点存储留在
 * 对应 persistent partition，供主进程反代按服务读取；不注入网页脚本。
 */

const { BrowserWindow, session } = require('electron');
const { normalizeWebToken } = require('./deepseek-web');
const { WEB_VENDORS, WEB_VENDOR_MAP } = require('./web-catalog');
const { ChatGptWebPage, GPT_WEB_ORIGIN } = require('./chatgpt-web');
const { GeminiWebPage } = require('./gemini-web-page');
const {
  ExternalLoginSession,
  findSupportedBrowser,
  hasLoginCookie,
  toElectronCookie,
  clearExternalProfile,
} = require('./external-login');

const EXTERNAL_LOGIN_VENDORS = new Set(['gpt', 'claude', 'gemini']);

const CHROME_MAJOR = process.versions.chrome ? String(process.versions.chrome).split('.')[0] : '131';
const BROWSER_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`;
const READ_TOKEN_SCRIPT = '(() => { try { return localStorage.getItem("userToken") || ""; } catch (_) { return ""; } })()';

class WebAccountManager {
  constructor(options = {}) {
    this.onToken = typeof options.onToken === 'function' ? options.onToken : async () => false;
    this.onError = typeof options.onError === 'function' ? options.onError : () => {};
    this.pollInterval = Number.isInteger(options.pollInterval) && options.pollInterval >= 200 ? options.pollInterval : 800;
    this.testLoginUrl = options.isTestMode && options.testLoginUrl ? String(options.testLoginUrl) : '';
    this.testLoginUrls = options.isTestMode && options.testLoginUrls && typeof options.testLoginUrls === 'object' ? options.testLoginUrls : {};
    this.testAppUrls = options.isTestMode && options.testAppUrls && typeof options.testAppUrls === 'object' ? options.testAppUrls : {};
    this.dataDir = String(options.dataDir || '');
    this.useExternalLogin = options.externalLogin !== undefined ? Boolean(options.externalLogin) : !options.isTestMode;
    this.resolveProxy = typeof options.resolveProxy === 'function' ? options.resolveProxy : null;
    this.proxyUrl = '';
    this.proxyConfigured = false;
    this.window = null;
    this.externalSession = null;
    this.vendorId = '';
    this.loginOrigin = '';
    this.timer = null;
    this.scanning = false;
    this.gptPage = new ChatGptWebPage({
      partition: this.partition('gpt'),
      getAppUrl: () => this._appUrl(WEB_VENDOR_MAP.gpt),
      onError: this.onError,
    });
    this.geminiPage = new GeminiWebPage({
      partition: this.partition('gemini'),
      getAppUrl: () => this._appUrl(WEB_VENDOR_MAP.gemini),
      onError: this.onError,
    });
  }

  partition(vendorId) {
    return `persist:navi-web-${vendorId || 'deepseek'}`;
  }

  /** 隐藏浏览器会话统一走与 Node fetch 相同且已通过探测的出站代理。 */
  async configureProxy(proxyUrl) {
    const rules = String(proxyUrl || '').trim();
    if (this.proxyConfigured && rules === this.proxyUrl) return;
    const config = rules ? { proxyRules: rules, proxyBypassRules: '<local>' } : { mode: 'direct' };
    for (const id of ['gpt', 'gemini']) {
      try {
        await session.fromPartition(this.partition(id)).setProxy(config);
      } catch (err) {
        this.onError(err);
      }
    }
    this.proxyUrl = rules;
    this.proxyConfigured = true;
  }

  async refreshProxy() {
    if (!this.resolveProxy) return;
    try {
      const resolved = await this.resolveProxy();
      const url = typeof resolved === 'string' ? resolved : (resolved && resolved.url) || '';
      await this.configureProxy(url);
    } catch (err) {
      this.onError(err);
    }
  }

  _vendor(vendorId) {
    return WEB_VENDOR_MAP[String(vendorId || 'deepseek')] || null;
  }

  _loginUrl(vendor) {
    if (this.testLoginUrls[vendor.id]) return String(this.testLoginUrls[vendor.id]);
    if (this.testLoginUrl && vendor.id === 'deepseek') return this.testLoginUrl;
    return vendor.loginUrl;
  }

  _appUrl(vendor) {
    if (this.testAppUrls[vendor.id]) return String(this.testAppUrls[vendor.id]);
    return vendor.id === 'gpt' ? GPT_WEB_ORIGIN : vendor.loginUrl;
  }

  async login(vendorId, options = {}) {
    const id = String(vendorId || 'deepseek');
    const vendor = this._vendor(id);
    if (!vendor) return { ok: false, error: '未知的网页账号服务。' };
    if (this.externalSession && this.externalSession.vendorId === id && !this.externalSession.closing) {
      this.externalSession.focus().catch(() => {});
      return { ok: true, external: true, existing: true, browser: this.externalSession.browserName || '' };
    }
    const loginUrl = this._loginUrl(vendor);
    let parsed = null;
    try { parsed = new URL(loginUrl); } catch (_) { return { ok: false, error: '网页登录地址无效。' }; }
    if (!/^https?:$/i.test(parsed.protocol)) return { ok: false, error: '网页登录地址必须使用 http 或 https。' };

    // GPT / Claude / Gemini 的 Google 登录会被内嵌 Chromium 拦截，改用本机
    // 受支持的 Chrome / Edge 登录，登录完成后把 Cookie 导入独立分区复用。
    if (this.useExternalLogin && EXTERNAL_LOGIN_VENDORS.has(id)) {
      if (options.forceFresh) {
        await this.closeWindowAndWait();
        if (this.dataDir) clearExternalProfile(this.dataDir, id);
      } else {
        this.closeWindow();
      }
      return this._loginExternal(vendor, loginUrl);
    }

    if (this.window && !this.window.isDestroyed()) {
      if (this.vendorId === id) {
        this.window.show();
        this.window.focus();
        return { ok: true, existing: true };
      }
      this.closeWindow();
    }
    this._closeExternal();
    const partition = this.partition(id);
    const ses = session.fromPartition(partition);
    try { ses.setUserAgent(BROWSER_USER_AGENT); } catch (_) { /* ignore */ }
    const win = new BrowserWindow({
      width: 1120,
      height: 780,
      minWidth: 760,
      minHeight: 560,
      show: false,
      alwaysOnTop: true,
      title: `登录 ${vendor.name} 网页账号 · Navi`,
      autoHideMenuBar: true,
      backgroundColor: '#ffffff',
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    this.window = win;
    this.vendorId = id;
    this.loginOrigin = parsed.origin;
    this.scanning = false;
    win.setMenuBarVisibility(false);
    win.webContents.setWindowOpenHandler(({ url }) => this._popupOptions(url, partition));
    win.webContents.on('will-navigate', (event, url) => {
      if (!/^https?:/i.test(url)) event.preventDefault();
    });
    const check = () => { this._scan(win).catch(() => {}); };
    win.webContents.on('did-finish-load', check);
    win.webContents.on('did-navigate', check);
    win.webContents.on('did-navigate-in-page', check);
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.show();
      win.focus();
    });
    win.on('closed', () => {
      if (this.window === win) {
        this.window = null;
        this.vendorId = '';
        this.loginOrigin = '';
        this._stopTimer();
      }
    });
    this._stopTimer();
    this.timer = setInterval(check, this.pollInterval);
    win.loadURL(loginUrl).catch((err) => {
      if (win.isDestroyed()) return;
      this.onError(err);
      if (!win.isVisible()) win.show();
    });
    return { ok: true };
  }

  async _loginExternal(vendor, loginUrl) {
    await this.refreshProxy();
    const browser = findSupportedBrowser();
    if (!browser) {
      return {
        ok: false,
        error: '没有在本机找到 Google Chrome 或 Microsoft Edge。请先安装受支持的浏览器后再登录网页账号，或改用 API / 本地模型。',
      };
    }
    if (!this.dataDir) return { ok: false, error: 'Navi 数据目录不可用，无法创建外部浏览器登录会话。' };
    let session = null;
    session = new ExternalLoginSession({
      vendor,
      loginUrl,
      dataDir: this.dataDir,
      browserPath: browser.path,
      browserName: browser.name,
      proxyUrl: this.proxyUrl,
      pollInterval: this.pollInterval,
      onCookies: async (cookies) => {
        try {
          await this._importExternalCookies(vendor, cookies);
          if (vendor.id === 'gpt') this.gptPage.dispose();
          if (vendor.id === 'gemini') this.geminiPage.dispose();
          await this.onToken(vendor.id, 'cookie-session');
          return true;
        } catch (err) {
          this.onError(err);
          return false;
        }
      },
      onError: this.onError,
      onClose: () => {
        if (this.externalSession === session) this.externalSession = null;
      },
    });
    this.externalSession = session;
    try {
      await session.start();
    } catch (err) {
      if (this.externalSession === session) this.externalSession = null;
      try { await session.close(); } catch (_) { /* ignore */ }
      this.onError(err);
      return { ok: false, error: `无法启动系统浏览器登录：${err && err.message ? err.message : err}` };
    }
    return { ok: true, external: true, browser: browser.name };
  }

  async _importExternalCookies(vendor, cookies) {
    const ses = session.fromPartition(this.partition(vendor.id));
    try {
      await ses.clearStorageData({ storages: ['cookies'] });
    } catch (_) { /* ignore */ }
    let imported = 0;
    for (const cookie of cookies) {
      const details = toElectronCookie(cookie);
      if (!details) continue;
      try {
        await ses.cookies.set(details);
        imported += 1;
      } catch (err) {
        this.onError(new Error(`导入 ${vendor.name} Cookie 失败（${cookie.name}）：${err && err.message ? err.message : err}`));
      }
    }
    if (!imported) throw new Error(`未能从系统浏览器导入 ${vendor.name} 登录 Cookie。`);
    const checkUrl = vendor.cookieUrl || vendor.loginUrl;
    const stored = await ses.cookies.get({ url: checkUrl });
    const verified = hasLoginCookie(stored.map((item) => ({
      name: item.name,
      value: item.value,
      domain: item.domain,
    })), vendor);
    if (!verified) throw new Error(`${vendor.name} 登录 Cookie 导入后校验失败，请重新在系统浏览器中登录。`);
  }

  _popupOptions(url, partition) {
    const https = /^https:\/\//i.test(url);
    const testLocal = Boolean(this.testLoginUrl || Object.keys(this.testLoginUrls).length) && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(url);
    if (!https && !testLocal) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 520,
        height: 680,
        autoHideMenuBar: true,
        alwaysOnTop: true,
        parent: this.window && !this.window.isDestroyed() ? this.window : undefined,
        webPreferences: {
          partition,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          spellcheck: false,
        },
      },
    };
  }

  _isLoginPage(url) {
    try {
      return url.origin === this.loginOrigin;
    } catch (_) {
      return false;
    }
  }

  async _readCredential(vendor, currentUrl) {
    if (vendor.authKind === 'localStorage') {
      const raw = await this.window.webContents.executeJavaScript(READ_TOKEN_SCRIPT, true);
      return normalizeWebToken(raw);
    }
    const ses = session.fromPartition(this.partition(vendor.id));
    const cookies = await ses.cookies.get({ url: currentUrl.origin + '/' });
    if (vendor.id === 'gpt') {
      return cookies.some((item) => /session-token(?:\.\d+)?$/i.test(String(item.name || '')) && item.value) ? 'cookie-session' : '';
    }
    const names = Array.isArray(vendor.cookieNames) ? vendor.cookieNames : [];
    return cookies.some((item) => names.includes(item.name) && item.value) ? 'cookie-session' : '';
  }

  async _scan(win) {
    if (this.scanning || !win || win.isDestroyed() || win !== this.window) return;
    const vendor = this._vendor(this.vendorId);
    if (!vendor) return;
    let current;
    try { current = new URL(win.webContents.getURL()); } catch (_) { return; }
    if (!this._isLoginPage(current)) return;
    this.scanning = true;
    try {
      const token = await this._readCredential(vendor, current);
      if (!token || win !== this.window || win.isDestroyed()) return;
      let changed = false;
      try {
        changed = Boolean(await this.onToken(vendor.id, token));
      } catch (err) {
        this.onError(err);
        return;
      }
      if (!changed) return; // 已是当前保存的登录状态：保留窗口以便官网退出或切换账号。
      this._stopTimer();
      const target = win;
      const timer = setTimeout(() => {
        if (this.window === target && !target.isDestroyed()) target.close();
      }, 650);
      if (typeof timer.unref === 'function') timer.unref();
    } catch (_) {
      // 登录页跳转、CSP 或用户关闭窗口时可能短暂不可读；下一次轮询再试。
    } finally {
      this.scanning = false;
    }
  }

  _stopTimer() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  _closeExternal() {
    const session = this.externalSession;
    this.externalSession = null;
    if (session) {
      try { session.close(); } catch (_) { /* ignore */ }
    }
  }

  async closeWindowAndWait(ms = 2500) {
    const session = this.externalSession;
    this.closeWindow();
    if (!session) return;
    try {
      await Promise.race([
        session.closePromise || Promise.resolve(),
        new Promise((resolve) => setTimeout(resolve, ms)),
      ]);
    } catch (_) { /* ignore */ }
  }

  closeWindow() {
    this._stopTimer();
    const win = this.window;
    this.window = null;
    this.vendorId = '';
    this.loginOrigin = '';
    if (win && !win.isDestroyed()) {
      try { win.close(); } catch (_) { /* ignore */ }
    }
    this._closeExternal();
  }

  /** 仅供主进程访问对应官方站点的上游请求复用该服务的登录 Cookie。 */
  async getCookieHeader(vendorId) {
    try {
      const vendor = this._vendor(vendorId);
      if (!vendor) return '';
      const ses = session.fromPartition(this.partition(vendor.id));
      const cookies = await ses.cookies.get({ url: vendor.cookieUrl });
      return cookies.filter((item) => item && item.name && item.value).map((item) => `${item.name}=${item.value}`).join('; ');
    } catch (_) {
      return '';
    }
  }

  async chatWithGptWeb(options) {
    await this.refreshProxy();
    return this.gptPage.chat(options);
  }

  async chatWithGeminiWeb(options) {
    await this.refreshProxy();
    return this.geminiPage.chat(options);
  }

  async logout(vendorId) {
    const vendor = this._vendor(vendorId);
    const id = vendor ? vendor.id : 'deepseek';
    await this.closeWindowAndWait();
    if (id === 'gpt') this.gptPage.dispose();
    if (id === 'gemini') this.geminiPage.dispose();
    const ses = session.fromPartition(this.partition(id));
    await Promise.allSettled([
      ses.clearStorageData(),
      ses.clearCache(),
    ]);
    if (this.dataDir) clearExternalProfile(this.dataDir, id);
    return { ok: true };
  }

  dispose() {
    this.closeWindow();
    this.gptPage.dispose();
    this.geminiPage.dispose();
    this.scanning = false;
  }
}

module.exports = { WebAccountManager, WEB_VENDORS, READ_TOKEN_SCRIPT, BROWSER_USER_AGENT };
