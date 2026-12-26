'use strict';

/**
 * 各网页服务的独立登录状态与持久化分区管理。
 * 生产环境全部通过外部 Chrome / Edge / Chromium 登录，避免内置 Chromium
 * 触发官网“环境不安全”提示或拦截 Google 登录；登录完成后把 Cookie 导入
 * 对应 persistent partition，DeepSeek 另外读取 localStorage 的 userToken。
 * 网页反代按服务读取这些凭据，不向官网页面注入脚本。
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

const CHROME_MAJOR = process.versions.chrome ? String(process.versions.chrome).split('.')[0] : '131';
const BROWSER_USER_AGENT = require('./user-agent').chromeUserAgent(CHROME_MAJOR);
const READ_TOKEN_SCRIPT = '(() => { try { return localStorage.getItem("userToken") || ""; } catch (_) { return ""; } })()';
const AUTO_CLOSE_MS = 650;
// DeepSeek 网页启动后会刷新一次 localStorage.userToken，旧令牌随即失效。
// 登录与后台刷新都必须等令牌稳定后再关闭窗口，避免保存到刚被轮换掉的旧令牌。
const DEEPSEEK_STABLE_MS = 2200;
const DEEPSEEK_REFRESH_STABLE_MS = 2200;
const DEEPSEEK_REFRESH_TIMEOUT_MS = 15000;
const DEEPSEEK_REFRESH_INTERVAL_MS = 4 * 60 * 60 * 1000;
const DEEPSEEK_API_URL_PATTERN = 'https://chat.deepseek.com/api/*';

class WebAccountManager {
  constructor(options = {}) {
    this.onToken = typeof options.onToken === 'function' ? options.onToken : async () => false;
    this.onError = typeof options.onError === 'function' ? options.onError : () => {};
    this.onAuthExpired = typeof options.onAuthExpired === 'function' ? options.onAuthExpired : () => {};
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
    this.closeTimer = null;
    this.closeFinishing = null;
    this.allowCloseWindow = null;
    this.windowLastToken = '';
    this.windowLoginFlowSeen = false;
    this.deepseekRefreshIntervalMs = Number.isFinite(options.deepseekRefreshIntervalMs) && options.deepseekRefreshIntervalMs >= 0
      ? options.deepseekRefreshIntervalMs
      : DEEPSEEK_REFRESH_INTERVAL_MS;
    this.deepSeekRefreshTimer = null;
    this.deepSeekRefreshPromise = null;
    this.deepSeekNeedsLogin = false;
    this.deepSeekClientVersion = '';
    this.headerCapturePartitions = new Set();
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

    // 全部网页服务统一使用系统浏览器登录：内置 Chromium 访问官网登录页容易被判定为
    // 不安全环境，GPT / Claude / Gemini 的 Google 登录也会被内嵌浏览器拦截。
    // 登录完成后把 Cookie（DeepSeek 另含 localStorage userToken）导入独立分区复用。
    if (this.useExternalLogin) {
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
    const hadSavedAuth = Boolean(options.forceFresh);
    if (id === 'deepseek') this._stopDeepSeekRefreshTimer();
    this._closeExternal();
    const partition = this.partition(id);
    const ses = session.fromPartition(partition);
    try { ses.setUserAgent(BROWSER_USER_AGENT); } catch (_) { /* ignore */ }
    if (id === 'deepseek') this._installHeaderCapture(ses, partition);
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
    this.closeFinishing = null;
    this.allowCloseWindow = null;
    this.closeTimer = null;
    this.windowLastToken = '';
    this.windowLoginFlowSeen = !hadSavedAuth;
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
    win.on('close', (event) => {
      if (win.isDestroyed() || this.allowCloseWindow === win) return;
      const vendor = this._vendor(this.vendorId);
      if (!vendor || vendor.authKind !== 'localStorage') return;
      // 用户手动关闭登录窗口前再同步一次页面里的 userToken，避免
      // DeepSeek 刚轮换出的新令牌还没被轮询读到就丢掉。
      event.preventDefault();
      if (this.closeFinishing === win) return;
      this.closeFinishing = win;
      this._clearCloseTimer();
      this._syncAndClose(win).catch(() => {
        if (this.closeFinishing === win) this.closeFinishing = null;
      });
    });
    win.on('closed', () => {
      if (this.window === win) {
        this.window = null;
        this.vendorId = '';
        this.loginOrigin = '';
        this._stopTimer();
        this._clearCloseTimer();
        this.windowLastToken = '';
      }
      if (this.closeFinishing === win) this.closeFinishing = null;
      if (this.allowCloseWindow === win) this.allowCloseWindow = null;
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
        error: '没有在本机找到 Google Chrome、Microsoft Edge 或 Chromium。请先安装受支持的浏览器后再登录网页账号，或改用 API / 本地模型。',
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
      storageKey: vendor.storageKey || '',
      stableMs: vendor.id === 'deepseek' ? DEEPSEEK_STABLE_MS : 0,
      onCookies: async (cookies, info = {}) => {
        const token = String((info && info.token) || '');
        try {
          await this._importExternalCookies(vendor, cookies, { requireCookies: vendor.authKind !== 'localStorage' });
          if (vendor.id === 'deepseek') {
            if (!token) throw new Error('未能从系统浏览器读取 DeepSeek 登录令牌。');
            const clientVersion = String((info && info.clientVersion) || '').trim();
            if (/^[0-9A-Za-z._-]{1,32}$/.test(clientVersion)) this.deepSeekClientVersion = clientVersion;
            this.deepSeekNeedsLogin = false;
            this._stopDeepSeekRefreshTimer();
            await this.onToken(vendor.id, token);
          } else {
            if (vendor.id === 'gpt') this.gptPage.dispose();
            if (vendor.id === 'gemini') this.geminiPage.dispose();
            await this.onToken(vendor.id, 'cookie-session');
          }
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

  async _importExternalCookies(vendor, cookies, options = {}) {
    const requireCookies = options.requireCookies !== false;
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
    if (!imported) {
      if (!requireCookies) return;
      throw new Error(`未能从系统浏览器导入 ${vendor.name} 登录 Cookie。`);
    }
    if (!requireCookies) return;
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

  _installHeaderCapture(ses, partition) {
    if (!ses || !ses.webRequest || this.headerCapturePartitions.has(partition)) return;
    this.headerCapturePartitions.add(partition);
    try {
      ses.webRequest.onBeforeSendHeaders({ urls: [DEEPSEEK_API_URL_PATTERN] }, (details, callback) => {
        const headers = details && details.requestHeaders ? details.requestHeaders : {};
        for (const key of Object.keys(headers)) {
          if (key.toLowerCase() !== 'x-client-version') continue;
          const value = String(headers[key] || '').trim();
          if (value && value.length <= 32) this.deepSeekClientVersion = value;
        }
        callback({ requestHeaders: headers });
      });
    } catch (_) { /* 捕获网页端版本失败时继续使用适配器默认值 */ }
  }

  getDeepSeekClientVersion() {
    return this.deepSeekClientVersion || '';
  }

  async _readCredential(vendor, currentUrl, win = this.window) {
    if (vendor.authKind === 'localStorage') {
      if (!win || win.isDestroyed()) return '';
      const raw = await win.webContents.executeJavaScript(READ_TOKEN_SCRIPT, true);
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

  async _scan(win, options = {}) {
    if (this.scanning || !win || win.isDestroyed() || win !== this.window) return;
    const vendor = this._vendor(this.vendorId);
    if (!vendor) return;
    let current;
    try { current = new URL(win.webContents.getURL()); } catch (_) { return; }
    if (!this._isLoginPage(current)) return;
    if (vendor.authKind === 'localStorage' && /(?:^|\/)(?:sign_in|login)(?:\/|$)/i.test(current.pathname)) {
      this.windowLoginFlowSeen = true;
    }
    this.scanning = true;
    try {
      const token = await this._readCredential(vendor, current, win);
      if (!token || win !== this.window || win.isDestroyed()) {
        if (vendor.authKind === 'localStorage' && !token) {
          this.windowLastToken = '';
          this._clearCloseTimer();
        }
        return;
      }
      const tokenChanged = token !== this.windowLastToken;
      this.windowLastToken = token;
      let changed = false;
      try {
        changed = Boolean(await this.onToken(vendor.id, token));
      } catch (err) {
        this.onError(err);
        return;
      }
      if (vendor.authKind === 'localStorage') {
        if (tokenChanged) this.deepSeekNeedsLogin = false;
        if (changed) this.scheduleDeepSeekRefresh();
        if (!this.windowLoginFlowSeen) return; // 已是当前登录状态：保留窗口以便官网退出或切换账号。
        if (options.scheduleClose === false) return;
        if (tokenChanged) this._clearCloseTimer();
        let loading = false;
        try { loading = win.webContents.isLoading(); } catch (_) { loading = false; }
        if (!loading && !this.closeTimer && this.closeFinishing !== win) this._scheduleDeepSeekClose(win);
        return;
      }
      if (!changed) return; // 已是当前保存的登录状态：保留窗口以便官网退出或切换账号。
      this._stopTimer();
      const target = win;
      const timer = setTimeout(() => {
        if (this.window === target && !target.isDestroyed()) target.close();
      }, AUTO_CLOSE_MS);
      if (typeof timer.unref === 'function') timer.unref();
    } catch (_) {
      // 登录页跳转、CSP 或用户关闭窗口时可能短暂不可读；下一次轮询再试。
    } finally {
      this.scanning = false;
    }
  }

  _scheduleDeepSeekClose(win) {
    if (!win || win.isDestroyed() || this.window !== win || this.closeTimer) return;
    const target = win;
    const timer = setTimeout(() => {
      this.closeTimer = null;
      if (this.window !== target || target.isDestroyed() || this.closeFinishing === target) return;
      this.closeFinishing = target;
      this._syncAndClose(target).catch(() => {
        this.allowCloseWindow = target;
        if (!target.isDestroyed()) {
          try { target.close(); } catch (_) { /* ignore */ }
        }
      });
    }, DEEPSEEK_STABLE_MS);
    if (typeof timer.unref === 'function') timer.unref();
    this.closeTimer = timer;
  }

  _clearCloseTimer() {
    if (this.closeTimer) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
  }

  async _syncAndClose(win) {
    this._clearCloseTimer();
    if (win && !win.isDestroyed() && this.window === win) {
      const vendor = this._vendor(this.vendorId);
      if (vendor && vendor.authKind === 'localStorage') {
        try {
          let current;
          try { current = new URL(win.webContents.getURL()); } catch (_) { current = null; }
          if (current && this._isLoginPage(current)) {
            const token = await this._readCredential(vendor, current, win);
            if (token && win === this.window && !win.isDestroyed()) {
              let changed = false;
              try { changed = Boolean(await this.onToken(vendor.id, token)); } catch (err) { this.onError(err); }
              if (token) this.deepSeekNeedsLogin = false;
              if (changed) this.scheduleDeepSeekRefresh();
            }
          }
        } catch (_) { /* 关闭前补读失败时保留已保存的令牌 */ }
      }
    }
    this.allowCloseWindow = win;
    this.closeFinishing = null;
    if (win && !win.isDestroyed()) {
      try { win.close(); } catch (_) { /* ignore */ }
    }
  }

  _stopTimer() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  _isDeepSeekLoginOpen() {
    const win = this.window;
    return Boolean(win && !win.isDestroyed() && this.vendorId === 'deepseek');
  }

  _stopDeepSeekRefreshTimer() {
    if (this.deepSeekRefreshTimer) {
      clearTimeout(this.deepSeekRefreshTimer);
      this.deepSeekRefreshTimer = null;
    }
  }

  scheduleDeepSeekRefresh(delayMs = this.deepseekRefreshIntervalMs) {
    this._stopDeepSeekRefreshTimer();
    // 使用外部浏览器登录时不再启动内置 Chromium 隐藏刷新，避免官网把内部
    // 浏览器访问判定为异常环境；令牌失效时提示用户重新通过系统浏览器登录。
    if (this.useExternalLogin) return;
    if (!this.deepseekRefreshIntervalMs || !Number.isFinite(delayMs) || delayMs <= 0) return;
    const timer = setTimeout(() => {
      this.deepSeekRefreshTimer = null;
      if (this._isDeepSeekLoginOpen()) {
        this.scheduleDeepSeekRefresh();
        return;
      }
      this.refreshDeepSeekSession().then((result) => {
        if (result && result.loginRequired) return;
        this.scheduleDeepSeekRefresh();
      }).catch(() => {
        this.scheduleDeepSeekRefresh();
      });
    }, Math.max(1000, delayMs));
    if (typeof timer.unref === 'function') timer.unref();
    this.deepSeekRefreshTimer = timer;
  }

  refreshDeepSeekSession(options = {}) {
    if (this.deepSeekRefreshPromise) return this.deepSeekRefreshPromise;
    const task = this._refreshDeepSeekSession(options).finally(() => {
      if (this.deepSeekRefreshPromise === task) this.deepSeekRefreshPromise = null;
    });
    this.deepSeekRefreshPromise = task;
    return task;
  }

  _markDeepSeekLoginRequired() {
    if (this.deepSeekNeedsLogin) return;
    this.deepSeekNeedsLogin = true;
    try { this.onAuthExpired('deepseek'); } catch (err) { this.onError(err); }
  }

  async _refreshDeepSeekSession(options = {}) {
    if (this.useExternalLogin) {
      this._markDeepSeekLoginRequired();
      return { ok: false, loginRequired: true, reason: 'external_login_required' };
    }
    if (this.deepSeekNeedsLogin) return { ok: false, loginRequired: true, reason: 'login_required' };
    if (this._isDeepSeekLoginOpen()) return { ok: false, reason: 'login_window_open' };
    const vendor = this._vendor('deepseek');
    if (!vendor) return { ok: false, reason: 'unknown_vendor' };
    const rawUrl = this._loginUrl(vendor);
    let parsed;
    try { parsed = new URL(rawUrl); } catch (_) { return { ok: false, reason: 'bad_url' }; }
    if (!/^https?:$/i.test(parsed.protocol)) return { ok: false, reason: 'bad_url' };
    const partition = this.partition('deepseek');
    const ses = session.fromPartition(partition);
    try { ses.setUserAgent(BROWSER_USER_AGENT); } catch (_) { /* ignore */ }
    this._installHeaderCapture(ses, partition);
    let win;
    try {
      win = new BrowserWindow({
        width: 520,
        height: 640,
        show: false,
        skipTaskbar: true,
        title: 'Navi DeepSeek 会话同步',
        autoHideMenuBar: true,
        backgroundColor: '#ffffff',
        webPreferences: {
          partition,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          spellcheck: false,
          backgroundThrottling: false,
        },
      });
    } catch (err) {
      this.onError(err);
      return { ok: false, reason: 'window_failed' };
    }
    win.setMenuBarVisibility(false);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
      if (!/^https?:/i.test(url)) event.preventDefault();
    });
    let loaded = false;
    let loadFailed = false;
    let failedAt = 0;
    win.webContents.once('did-finish-load', () => { loaded = true; });
    win.webContents.on('did-fail-load', (_event, code, _desc, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) {
        loadFailed = true;
        failedAt = Date.now();
      }
    });
    win.loadURL(rawUrl).catch((err) => {
      if (!/ERR_ABORTED/.test(String((err && err.message) || ''))) {
        loadFailed = true;
        if (!failedAt) failedAt = Date.now();
      }
    });
    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEEPSEEK_REFRESH_TIMEOUT_MS;
    const stableMs = Number.isFinite(options.stableMs) && options.stableMs >= 0
      ? options.stableMs
      : DEEPSEEK_REFRESH_STABLE_MS;
    const pollMs = Number.isFinite(options.pollMs) && options.pollMs > 0 ? Math.max(50, options.pollMs) : 300;
    const deadline = Date.now() + timeoutMs;
    try {
      let token = '';
      let stableSince = 0;
      let loadedAt = 0;
      let sawLoginUrl = false;
      while (Date.now() < deadline) {
        if (win.isDestroyed()) break;
        if (loadFailed && failedAt && Date.now() - failedAt >= 500) break;
        if (loaded && !loadedAt) loadedAt = Date.now();
        let url = null;
        try { url = new URL(win.webContents.getURL()); } catch (_) { url = null; }
        if (url && url.origin === parsed.origin) {
          if (/(?:^|\/)(?:sign_in|login)(?:\/|$)/i.test(url.pathname)) sawLoginUrl = true;
          let raw = '';
          try { raw = await win.webContents.executeJavaScript(READ_TOKEN_SCRIPT, true); } catch (_) { raw = ''; }
          const current = normalizeWebToken(raw);
          if (current) {
            if (current !== token) {
              token = current;
              stableSince = Date.now();
            }
            sawLoginUrl = false;
            if (loaded && Date.now() - Math.max(stableSince, loadedAt) >= stableMs) break;
          } else {
            if (token) {
              token = '';
              stableSince = 0;
            }
            if (loaded && sawLoginUrl) break;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }
      if (!token) {
        if (sawLoginUrl) {
          this._markDeepSeekLoginRequired();
          return { ok: false, loginRequired: true, reason: 'login_required' };
        }
        if (loadFailed) return { ok: false, reason: 'network' };
        return { ok: false, reason: loaded ? 'no_token' : 'timeout' };
      }
      let changed = false;
      try {
        changed = Boolean(await this.onToken('deepseek', token));
      } catch (err) {
        this.onError(err);
        return { ok: false, reason: 'save_failed' };
      }
      this.deepSeekNeedsLogin = false;
      this.scheduleDeepSeekRefresh();
      return { ok: true, token, changed };
    } finally {
      if (win && !win.isDestroyed()) {
        try { win.destroy(); } catch (_) { /* ignore */ }
      }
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
    this._clearCloseTimer();
    const win = this.window;
    this.window = null;
    this.vendorId = '';
    this.loginOrigin = '';
    this.windowLastToken = '';
    this.closeFinishing = null;
    if (win && !win.isDestroyed()) {
      this.allowCloseWindow = win;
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
    if (id === 'deepseek') {
      this._stopDeepSeekRefreshTimer();
      this.deepSeekNeedsLogin = false;
    }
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
    this._stopDeepSeekRefreshTimer();
    this.closeWindow();
    this.gptPage.dispose();
    this.geminiPage.dispose();
    this.scanning = false;
  }
}

module.exports = { WebAccountManager, WEB_VENDORS, READ_TOKEN_SCRIPT, BROWSER_USER_AGENT };
