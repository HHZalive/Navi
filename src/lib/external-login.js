'use strict';

/**
 * 外部受支持浏览器登录（用于全部网页账号服务的登录/切换账号）。
 *
 * 内置 Chromium 容易触发官网“环境不安全”提示，GPT / Claude / Gemini 的 Google
 * 登录也会被内嵌 Chromium 拦截。这里统一启动本机安装的真实 Chrome / Edge /
 * Chromium，使用 Navi 专用 profile 和临时回环调试端口让用户手工登录；登录完成
 * 后通过 CDP 读取 Cookie（DeepSeek 另读取 localStorage 的 userToken），再导入
 * Electron 的 persist:navi-web-<vendor> 分区，后续网页反代继续复用原逻辑。
 */

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { normalizeWebToken } = require('./deepseek-web');

const START_TIMEOUT_MS = 20000;
const CONNECT_TIMEOUT_MS = 8000;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

function browserCandidates(env = process.env) {
  if (process.platform === 'linux') {
    // Linux：常见安装位置 + NAVI_EXTERNAL_BROWSER 指定任意可执行文件。
    return require('../platform/linux/browser').candidates(env);
  }
  const pf = env.ProgramFiles || 'C:\\Program Files';
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const list = [];
  if (env.NAVI_EXTERNAL_BROWSER) {
    list.push({ path: String(env.NAVI_EXTERNAL_BROWSER), name: '指定浏览器' });
  }
  list.push(
    { path: path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Google Chrome' },
    { path: path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Google Chrome' },
    { path: path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Google Chrome' },
    { path: path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), name: 'Microsoft Edge' },
    { path: path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), name: 'Microsoft Edge' },
    { path: path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), name: 'Microsoft Edge' },
  );
  return list;
}

function findSupportedBrowser(env = process.env, candidates = browserCandidates(env)) {
  const isExecutable = (p) => {
    try {
      if (!p) return false;
      const st = fs.statSync(p);
      if (!st.isFile()) return false;
      if (process.platform !== 'win32') fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch (_) {
      return false;
    }
  };
  for (const item of candidates) {
    try {
      if (isExecutable(item.path)) return { path: item.path, name: item.name };
    } catch (_) { /* ignore */ }
  }
  return null;
}

function domainMatches(domain, suffix) {
  const d = String(domain || '').replace(/^\./, '').toLowerCase();
  const s = String(suffix || '').replace(/^\./, '').toLowerCase();
  return Boolean(d && s && (d === s || d.endsWith('.' + s)));
}

function filterCookiesForVendor(cookies, vendor) {
  const domains = vendor && Array.isArray(vendor.cookieDomains) ? vendor.cookieDomains : [];
  if (!domains.length) return [];
  return (Array.isArray(cookies) ? cookies : []).filter((cookie) => {
    if (!cookie || !cookie.name || typeof cookie.value !== 'string' || !cookie.value) return false;
    return domains.some((suffix) => domainMatches(cookie.domain, suffix));
  });
}

function hasLoginCookie(cookies, vendor) {
  if (!vendor) return false;
  const names = Array.isArray(vendor.cookieNames) ? vendor.cookieNames : [];
  return (Array.isArray(cookies) ? cookies : []).some((cookie) => {
    if (!cookie || !cookie.name || !cookie.value) return false;
    const name = String(cookie.name);
    if (names.includes(name)) return true;
    return vendor.id === 'gpt'
      && /session-token(?:\.\d+)?$/i.test(name)
      && domainMatches(cookie.domain, 'chatgpt.com');
  });
}

function mapSameSite(value) {
  const v = String(value || '').toLowerCase();
  if (v === 'strict') return 'strict';
  if (v === 'lax') return 'lax';
  if (v === 'none' || v === 'no_restriction') return 'no_restriction';
  return 'unspecified';
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return '';
  const target = String(name || '').toLowerCase();
  for (const key of Object.keys(headers)) {
    if (String(key).toLowerCase() !== target) continue;
    const raw = headers[key];
    return Array.isArray(raw) ? String(raw[0] || '') : String(raw || '');
  }
  return '';
}

function toElectronCookie(cookie) {
  if (!cookie || !cookie.name || typeof cookie.value !== 'string') return null;
  const name = String(cookie.name);
  const rawDomain = String(cookie.domain || '');
  const host = rawDomain.replace(/^\./, '').toLowerCase();
  if (!host) return null;
  const cookiePath = typeof cookie.path === 'string' && cookie.path.startsWith('/') ? cookie.path : '/';
  const details = {
    url: `https://${host}${cookiePath}`,
    name,
    value: cookie.value,
    path: cookiePath,
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly),
  };
  if (!/^__Host-/i.test(name) && rawDomain) details.domain = rawDomain;
  const expires = Number(cookie.expires);
  if (!cookie.session && Number.isFinite(expires) && expires > 0) details.expirationDate = expires;
  details.sameSite = mapSameSite(cookie.sameSite);
  return details;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      server.close(() => {
        if (port) resolve(port);
        else reject(new Error('无法分配本机调试端口'));
      });
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 0;
    this.pending = new Map();
    this.closed = false;
  }

  connect(timeoutMs = CONNECT_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let ws;
      try {
        ws = new WebSocket(this.wsUrl);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      this.ws = ws;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch (_) { /* ignore */ }
        reject(new Error('连接系统浏览器调试端口超时'));
      }, timeoutMs);
      unrefTimer(timer);
      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error('无法连接系统浏览器调试端口'));
      });
      ws.addEventListener('message', (event) => {
        let message;
        try {
          const raw = typeof event.data === 'string'
            ? event.data
            : Buffer.from(event.data).toString('utf8');
          message = JSON.parse(raw);
        } catch (_) {
          return;
        }
        if (!message || typeof message !== 'object') return;
        if (typeof message.id !== 'number') {
          if (typeof message.method === 'string' && typeof this.onEvent === 'function') {
            try { this.onEvent(message); } catch (_) { /* ignore */ }
          }
          return;
        }
        const waiter = this.pending.get(message.id);
        if (!waiter) return;
        this.pending.delete(message.id);
        clearTimeout(waiter.timer);
        if (message.error) waiter.reject(new Error(message.error.message || 'CDP 调用失败'));
        else waiter.resolve(message.result || {});
      });
      ws.addEventListener('close', () => {
        this.closed = true;
        for (const waiter of this.pending.values()) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error('系统浏览器已关闭'));
        }
        this.pending.clear();
      });
    });
  }

  send(method, params = {}, timeoutMs = CONNECT_TIMEOUT_MS, sessionId = '') {
    if (this.closed || !this.ws || this.ws.readyState !== 1) {
      return Promise.reject(new Error('系统浏览器调试连接已关闭'));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('系统浏览器响应超时：' + method));
      }, timeoutMs);
      unrefTimer(timer);
      this.pending.set(id, { resolve, reject, timer });
      try {
        const message = { id, method, params };
        if (sessionId) message.sessionId = sessionId;
        this.ws.send(JSON.stringify(message));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  close() {
    this.closed = true;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('调试连接已关闭'));
    }
    this.pending.clear();
    try { if (this.ws) this.ws.close(); } catch (_) { /* ignore */ }
    this.ws = null;
  }
}

async function waitForDevtools(port, child, timeoutMs = START_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) {
      throw new Error('系统浏览器启动后立即退出，请确认本机 Chrome / Edge 可以正常打开');
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1500);
      unrefTimer(timer);
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: controller.signal });
        if (res.ok) {
          const info = await res.json();
          if (info && info.webSocketDebuggerUrl) return String(info.webSocketDebuggerUrl);
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
    }
    await delay(200);
  }
  throw new Error('等待系统浏览器启动超时' + (lastError ? '：' + lastError : ''));
}

function externalProfileDir(dataDir, vendorId) {
  return path.join(String(dataDir || ''), 'web-login-browser', String(vendorId || 'gpt'));
}

function clearExternalProfile(dataDir, vendorId) {
  if (!dataDir) return;
  try {
    fs.rmSync(externalProfileDir(dataDir, vendorId), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (_) { /* browser may still be releasing files; next login clears stale profile if needed */ }
}

class ExternalLoginSession {
  constructor(options = {}) {
    this.vendor = options.vendor;
    this.vendorId = String(this.vendor && this.vendor.id ? this.vendor.id : 'gpt');
    this.loginUrl = String(options.loginUrl || (this.vendor && this.vendor.loginUrl) || '');
    this.dataDir = String(options.dataDir || '');
    this.browserPath = String(options.browserPath || '');
    this.browserName = String(options.browserName || '系统浏览器');
    this.proxyUrl = String(options.proxyUrl || '').trim();
    this.pollInterval = Number.isInteger(options.pollInterval) && options.pollInterval >= 200 ? options.pollInterval : 1000;
    this.storageKey = String(options.storageKey || (this.vendor && this.vendor.storageKey) || '');
    this.stableMs = Number.isFinite(options.stableMs) && options.stableMs >= 0 ? options.stableMs : 2200;
    this.onCookies = typeof options.onCookies === 'function' ? options.onCookies : async () => false;
    this.onError = typeof options.onError === 'function' ? options.onError : () => {};
    this.onClose = typeof options.onClose === 'function' ? options.onClose : null;
    this.child = null;
    this.cdp = null;
    this.timer = null;
    this.running = false;
    this.polling = false;
    this.closing = false;
    this.finalized = false;
    this.closedNotified = false;
    this.pollErrorReported = false;
    this.closePromise = null;
    this.closeResolve = null;
    this.port = 0;
    this.profileDir = '';
    this.pageTargetId = '';
    this.pageSessionId = '';
    this.lastToken = '';
    this.tokenStableSince = 0;
    this.clientVersion = '';
  }

  async start() {
    if (!this.browserPath) throw new Error('没有可用的系统浏览器路径');
    if (!this.dataDir) throw new Error('Navi 数据目录不可用');
    this.profileDir = externalProfileDir(this.dataDir, this.vendorId);
    // 外部浏览器登录 profile 含 Cookie 与登录态：Linux 上按 0700 私有目录创建。
    fs.mkdirSync(this.profileDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') { try { fs.chmodSync(this.profileDir, 0o700); } catch (_) { /* ignore */ } }
    this.port = await getFreePort();
    const args = [
      `--user-data-dir=${this.profileDir}`,
      `--remote-debugging-port=${this.port}`,
      '--remote-allow-origins=*',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-mode',
      '--window-size=1180,820',
      '--new-window',
    ];
    // 外部 Chrome / Edge 是独立进程，不会继承 Navi 的 Node 代理或隐藏窗口代理；
    // VPN 开启系统代理时它原本可用，但 iKuuuVPN 这类只开本地端口的场景必须显式指定。
    if (this.proxyUrl) args.push(`--proxy-server=${this.proxyUrl}`);
    args.push(this.loginUrl);
    this.child = spawn(this.browserPath, args, { stdio: 'ignore', windowsHide: false });
    this.child.once('error', (err) => {
      if (!this.finalized) this._safeError(err);
    });
    this.child.once('exit', () => {
      this.running = false;
      this._stopPolling();
      this._finalize();
    });

    let wsUrl;
    try {
      wsUrl = await waitForDevtools(this.port, this.child, START_TIMEOUT_MS);
    } catch (err) {
      await this.close();
      throw err;
    }
    if (this.closing || this.finalized) throw new Error('系统浏览器登录会话已关闭');
    this.cdp = new CdpClient(wsUrl);
    this.cdp.onEvent = (message) => this._handleCdpEvent(message);
    await this.cdp.connect();
    this.running = true;
    this.timer = setInterval(() => { this._poll().catch(() => {}); }, this.pollInterval);
    unrefTimer(this.timer);
    const initial = setTimeout(() => { this._poll().catch(() => {}); }, 500);
    unrefTimer(initial);
  }

  _stopPolling() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  _safeError(err) {
    try { this.onError(err); } catch (_) { /* ignore */ }
  }

  async _poll() {
    if (!this.running || this.polling || this.closing || this.finalized || !this.cdp) return;
    this.polling = true;
    try {
      if (this.vendor && this.vendor.authKind === 'localStorage' && this.storageKey) {
        await this._pollLocalStorage();
      } else {
        await this._pollCookies();
      }
    } catch (err) {
      if (this.running && !this.closing && !this.pollErrorReported) {
        this.pollErrorReported = true;
        this._safeError(err);
      }
    } finally {
      this.polling = false;
    }
  }

  async _pollCookies() {
    const result = await this.cdp.send('Storage.getCookies');
    const all = result && Array.isArray(result.cookies) ? result.cookies : [];
    const relevant = filterCookiesForVendor(all, this.vendor);
    if (!hasLoginCookie(relevant, this.vendor)) return;
    await this._acceptCredential(relevant, {});
  }

  async _pollLocalStorage() {
    const page = await this._readLocalStorageCredential();
    if (!page || !page.token) {
      this.lastToken = '';
      this.tokenStableSince = 0;
      return;
    }
    if (page.readyState && page.readyState !== 'complete') {
      this.lastToken = '';
      this.tokenStableSince = 0;
      return;
    }
    const now = Date.now();
    if (page.token !== this.lastToken) {
      this.lastToken = page.token;
      this.tokenStableSince = now;
      return;
    }
    if (now - this.tokenStableSince < this.stableMs) return;
    let relevant = [];
    try {
      const result = await this.cdp.send('Storage.getCookies');
      const all = result && Array.isArray(result.cookies) ? result.cookies : [];
      relevant = filterCookiesForVendor(all, this.vendor);
    } catch (_) {
      // DeepSeek 以 localStorage 中的 userToken 为主要凭据，Cookie 读取失败不阻塞登录保存。
      relevant = [];
    }
    await this._acceptCredential(relevant, {
      token: page.token,
      href: page.href || '',
      clientVersion: this.clientVersion,
    });
  }

  _handleCdpEvent(message) {
    if (!message || typeof message.method !== 'string') return;
    if (!this.vendor || this.vendor.authKind !== 'localStorage') return;
    if (message.method !== 'Network.requestWillBeSent' && message.method !== 'Network.requestWillBeSentExtraInfo') return;
    const params = message.params || {};
    const headers = (params.request && params.request.headers) || params.headers || {};
    const value = headerValue(headers, 'x-client-version').trim();
    if (!value || !/^[0-9A-Za-z._-]{1,32}$/.test(value)) return;
    const url = String((params.request && params.request.url) || '');
    if (message.method === 'Network.requestWillBeSent') {
      let origin = '';
      try { origin = new URL(this.loginUrl).origin; } catch (_) { origin = ''; }
      if (origin && !url.startsWith(origin + '/api/')) return;
    }
    this.clientVersion = value;
  }

  async _acceptCredential(cookies, info) {
    let accepted = false;
    try {
      accepted = Boolean(await this.onCookies(cookies, info || {}));
    } catch (err) {
      this._safeError(err);
      return;
    }
    if (accepted && this.running && !this.closing) {
      this.running = false;
      this._stopPolling();
      await this.close();
    }
  }

  async _findPageTarget() {
    const targets = await this.cdp.send('Target.getTargets');
    const pages = (targets && Array.isArray(targets.targetInfos) ? targets.targetInfos : [])
      .filter((item) => item && item.type === 'page');
    let loginOrigin = '';
    try { loginOrigin = new URL(this.loginUrl).origin; } catch (_) { loginOrigin = ''; }
    const sameOrigin = loginOrigin
      ? pages.find((item) => {
        try { return new URL(item.url).origin === loginOrigin; } catch (_) { return false; }
      })
      : null;
    return sameOrigin || pages.find((item) => item.url && item.url !== 'about:blank') || pages[0] || null;
  }

  async _ensurePageSession() {
    const target = await this._findPageTarget();
    if (!target || !target.targetId) return null;
    if (this.pageTargetId === target.targetId && this.pageSessionId) {
      return { targetId: target.targetId, sessionId: this.pageSessionId };
    }
    this.pageTargetId = '';
    this.pageSessionId = '';
    const attached = await this.cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    const sessionId = attached && attached.sessionId ? String(attached.sessionId) : '';
    if (!sessionId) return null;
    this.pageTargetId = target.targetId;
    this.pageSessionId = sessionId;
    try {
      await this.cdp.send('Network.enable', {}, CONNECT_TIMEOUT_MS, sessionId);
    } catch (_) { /* 无法捕获请求头时继续使用适配器默认版本号 */ }
    return { targetId: target.targetId, sessionId };
  }

  async _readLocalStorageCredential() {
    if (!this.cdp || !this.storageKey) return null;
    const page = await this._ensurePageSession();
    if (!page) return null;
    const key = JSON.stringify(this.storageKey);
    const expression = `(() => {
      let raw = '';
      try { raw = localStorage.getItem(${key}) || ''; } catch (err) {
        return { token: '', readyState: document.readyState || '', href: location.href || '', error: String((err && err.message) || err) };
      }
      return { token: raw, readyState: document.readyState || '', href: location.href || '' };
    })()`;
    let result;
    try {
      result = await this.cdp.send('Runtime.evaluate', { expression, returnByValue: true }, CONNECT_TIMEOUT_MS, page.sessionId);
    } catch (_) {
      // 登录跳转期间执行上下文会重建，下一轮重新附着页面目标再读。
      if (this.pageTargetId === page.targetId) {
        this.pageTargetId = '';
        this.pageSessionId = '';
      }
      return null;
    }
    const value = result && result.result && result.result.value;
    if (!value || typeof value !== 'object') return null;
    return {
      token: normalizeWebToken(String(value.token || '')),
      readyState: String(value.readyState || ''),
      href: String(value.href || ''),
    };
  }

  async focus() {
    if (!this.running || !this.cdp) return;
    try {
      const targets = await this.cdp.send('Target.getTargets');
      const page = (targets.targetInfos || []).find((item) => item.type === 'page');
      if (page) await this.cdp.send('Target.activateTarget', { targetId: page.targetId });
    } catch (_) { /* ignore */ }
  }

  _finalize() {
    if (this.finalized) return;
    this.finalized = true;
    this.running = false;
    this._stopPolling();
    if (this.cdp) {
      try { this.cdp.close(); } catch (_) { /* ignore */ }
      this.cdp = null;
    }
    if (this.closeResolve) {
      const resolve = this.closeResolve;
      this.closeResolve = null;
      resolve();
    }
    if (!this.closedNotified) {
      this.closedNotified = true;
      if (typeof this.onClose === 'function') {
        try { this.onClose(); } catch (_) { /* ignore */ }
      }
    }
  }

  close() {
    if (this.closePromise) return this.closePromise;
    if (this.finalized) {
      this.closePromise = Promise.resolve();
      return this.closePromise;
    }
    this.closing = true;
    this.running = false;
    this._stopPolling();
    this.closePromise = new Promise((resolve) => {
      this.closeResolve = resolve;
      const child = this.child;
      if (!child || child.exitCode !== null) {
        const timer = setTimeout(() => this._finalize(), 0);
        unrefTimer(timer);
        return;
      }
      if (this.cdp) {
        this.cdp.send('Browser.close', {}, 1000).catch(() => {});
      }
      const killTimer = setTimeout(() => {
        if (child.exitCode === null) {
          try { child.kill(); } catch (_) { /* ignore */ }
        }
        const finalTimer = setTimeout(() => this._finalize(), 600);
        unrefTimer(finalTimer);
      }, 1500);
      unrefTimer(killTimer);
    });
    return this.closePromise;
  }
}

module.exports = {
  ExternalLoginSession,
  CdpClient,
  browserCandidates,
  findSupportedBrowser,
  filterCookiesForVendor,
  hasLoginCookie,
  toElectronCookie,
  mapSameSite,
  externalProfileDir,
  clearExternalProfile,
};
