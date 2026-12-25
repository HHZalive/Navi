'use strict';

/**
 * 网页通道的出站代理选择。
 *
 * Electron 隐藏窗口需要使用 Chromium 可识别的 proxyRules，Node fetch 则需要
 * undici 的 Dispatcher。这里统一解析环境变量、Windows 系统代理以及常见的
 * 本机代理端口（例如 iKuuuVPN 的 127.0.0.1:12002），供主进程两条网络栈复用。
 * 只自动采用能成功完成 HTTPS CONNECT 的代理，避免误把本地模型端口当成代理。
 */

const net = require('net');
const { execFileSync } = require('child_process');

// 常见本机 HTTP/混合代理端口：iKuuuVPN 重连后会在 12000-12010 之间变化，
// 因此不能只写死某一个端口；后面依次是 Clash、v2rayN 与通用 1080。
const LOCAL_PROXY_PORTS = [
  12003, 12002, 12004, 12005, 12006, 12007, 12008, 12009, 12010, 12001, 12000,
  7890, 7897, 10809, 10808, 1080, 8080,
];
const PROXY_PROBE_TARGET = 'www.google.com:443';

function normalizeProxyUrl(raw) {
  let value = String(raw || '').trim();
  if (!value) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `http://${value}`;
  if (/^socks/i.test(value)) return '';
  let parsed;
  try {
    parsed = new URL(value);
  } catch (_) {
    return '';
  }
  if (!/^https?:$/i.test(parsed.protocol) || !parsed.hostname || !parsed.port) return '';
  return `${parsed.protocol}//${parsed.hostname}:${parsed.port}`;
}

function parseProxyServer(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (!text.includes('=')) return normalizeProxyUrl(text);
  const entries = {};
  for (const part of text.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) entries[part.slice(0, idx).trim().toLowerCase()] = part.slice(idx + 1).trim();
  }
  return normalizeProxyUrl(entries.https || entries.http || '');
}

function envProxyUrl(env = process.env) {
  for (const name of ['NAVI_WEB_PROXY', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy']) {
    const url = normalizeProxyUrl(env[name]);
    if (url) return url;
  }
  return '';
}

function readSystemProxy(execFileSyncImpl = execFileSync) {
  if (process.platform === 'linux') {
    // Linux：读取 GNOME gsettings 手动代理（未配置 / 非 GNOME 桌面返回空字符串）。
    return require('../platform/linux/proxy').readLinuxSystemProxy(execFileSyncImpl);
  }
  if (process.platform !== 'win32') return '';
  try {
    const out = execFileSyncImpl(
      'reg.exe',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { encoding: 'utf8', windowsHide: true, timeout: 2000 },
    );
    if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(out)) return '';
    const match = /ProxyServer\s+REG_SZ\s+(.+)/i.exec(out);
    return match ? parseProxyServer(match[1].trim()) : '';
  } catch (_) {
    return '';
  }
}

function probeProxyHost(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let settled = false;
    let response = '';
    const socket = net.connect({ host, port });
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch (_) { /* ignore */ }
      resolve(Boolean(ok));
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.on('connect', () => {
      socket.write(`CONNECT ${PROXY_PROBE_TARGET} HTTP/1.1\r\nHost: ${PROXY_PROBE_TARGET}\r\nProxy-Connection: keep-alive\r\n\r\n`);
    });
    socket.on('data', (chunk) => {
      response += chunk.toString('latin1');
      if (/^HTTP\/1\.[01] 200\b/i.test(response)) finish(true);
      else if (response.length >= 12 && !/^HTTP\/1\.[01] /.test(response)) finish(false);
      else if (response.length > 512) finish(false);
    });
    socket.on('error', () => finish(false));
    socket.on('close', () => finish(false));
  });
}

function probeProxyUrl(url, probe = probeProxyHost) {
  try {
    const parsed = new URL(normalizeProxyUrl(url));
    const port = Number(parsed.port);
    if (!parsed.hostname || !port) return Promise.resolve(false);
    return Promise.resolve(probe(parsed.hostname, port));
  } catch (_) {
    return Promise.resolve(false);
  }
}

async function detectLocalProxy({ ports = LOCAL_PROXY_PORTS, probe = probeProxyHost } = {}) {
  for (const port of ports) {
    if (await probe('127.0.0.1', port)) return normalizeProxyUrl(`http://127.0.0.1:${port}`);
  }
  return '';
}

async function resolveWebProxy({
  env = process.env,
  includeSystem = true,
  includeLocal = true,
  probe = probeProxyHost,
  ports = LOCAL_PROXY_PORTS,
  preferred = '',
  forceRefresh = false,
} = {}) {
  const cached = normalizeProxyUrl(preferred);
  if (!forceRefresh && cached && await probeProxyUrl(cached, probe)) return { url: cached, source: 'cached' };
  const fromEnv = envProxyUrl(env);
  if (fromEnv && await probeProxyUrl(fromEnv, probe)) return { url: fromEnv, source: 'env' };
  if (includeSystem) {
    const system = readSystemProxy();
    if (system && await probeProxyUrl(system, probe)) return { url: system, source: 'system' };
  }
  if (includeLocal) {
    const local = await detectLocalProxy({ ports, probe });
    if (local) return { url: local, source: 'local' };
  }
  return { url: '', source: 'direct' };
}

/** 跟踪最近一次可用代理；VPN 重连换端口时下一次解析会自动切到新端口。 */
function createProxyResolver(options = {}) {
  let lastUrl = '';
  return {
    async resolve({ force = false } = {}) {
      const result = await resolveWebProxy({ ...options, preferred: lastUrl, forceRefresh: force });
      lastUrl = result.url || '';
      return result;
    },
    get currentUrl() {
      return lastUrl;
    },
  };
}

function createProxyFetch(proxyUrl, baseFetch = globalThis.fetch) {
  const normalized = normalizeProxyUrl(proxyUrl);
  if (!normalized) return baseFetch;
  // undici 仅作为生产依赖随应用打包；测试或受限环境找不到时直接回退到系统 fetch。
  let ProxyAgent;
  try {
    ({ ProxyAgent } = require('undici'));
  } catch (_) {
    return baseFetch;
  }
  const dispatcher = new ProxyAgent(normalized);
  const proxiedFetch = (url, options = {}) => baseFetch(url, { ...options, dispatcher });
  proxiedFetch.dispatcher = dispatcher;
  proxiedFetch.close = () => dispatcher.close().catch(() => {});
  return proxiedFetch;
}

/**
 * 每次请求都向 resolver 确认当前代理；选路失败时强制重新探测并重试一次。
 * VPN 在 Navi 运行期间重连换端口时不需要重启 Navi，Claude 的 Node 请求会自动恢复。
 */
function createDynamicProxyFetch(resolver, baseFetch = globalThis.fetch) {
  let currentUrl = '';
  let currentAgent = null;
  const retiring = new Set();

  async function refresh(force) {
    let result;
    try {
      result = await resolver({ force });
    } catch (err) {
      if (currentAgent || currentUrl) return { url: currentUrl, agent: currentAgent };
      throw err;
    }
    const url = normalizeProxyUrl(result && result.url ? result.url : '');
    if (url !== currentUrl) {
      let agent = null;
      if (url) {
        let ProxyAgent;
        try {
          ({ ProxyAgent } = require('undici'));
        } catch (_) {
          agent = null;
        }
        if (ProxyAgent) agent = new ProxyAgent(url);
      }
      const old = currentAgent;
      currentUrl = url;
      currentAgent = agent;
      if (old) {
        retiring.add(old);
        const timer = setTimeout(() => {
          retiring.delete(old);
          old.close().catch(() => {});
        }, 15000);
        if (typeof timer.unref === 'function') timer.unref();
      }
    }
    return { url: currentUrl, agent: currentAgent };
  }

  const dynamicFetch = async (url, options = {}) => {
    let applied = await refresh(false);
    try {
      return await baseFetch(url, { ...options, ...(applied.agent ? { dispatcher: applied.agent } : {}) });
    } catch (err) {
      if (options.signal && options.signal.aborted) throw err;
      let retried;
      try {
        retried = await refresh(true);
      } catch (_) {
        throw err;
      }
      return baseFetch(url, { ...options, ...(retried.agent ? { dispatcher: retried.agent } : {}) });
    }
  };
  dynamicFetch.close = async () => {
    const agents = [currentAgent, ...retiring].filter(Boolean);
    currentAgent = null;
    retiring.clear();
    await Promise.allSettled(agents.map((agent) => agent.close()));
  };
  return dynamicFetch;
}

module.exports = {
  LOCAL_PROXY_PORTS,
  envProxyUrl,
  normalizeProxyUrl,
  parseProxyServer,
  readSystemProxy,
  probeProxyHost,
  probeProxyUrl,
  detectLocalProxy,
  resolveWebProxy,
  createProxyResolver,
  createProxyFetch,
  createDynamicProxyFetch,
};
