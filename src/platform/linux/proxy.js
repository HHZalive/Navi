'use strict';

/**
 * Linux 系统代理读取：GNOME gsettings（org.gnome.system.proxy mode=manual 时取 https / http）。
 * KDE 等其他桌面没有统一的命令行读取方式时返回空字符串（不阻塞；用户仍可在设置里手动填代理）。
 */

const { execFileSync } = require('child_process');

function stripGsettingsString(value) {
  let s = String(value == null ? '' : value).trim();
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) s = s.slice(1, -1);
  return s.trim();
}

function parseGsettingsProxy({ mode, httpsHost, httpsPort, httpHost, httpPort }) {
  if (stripGsettingsString(mode) !== 'manual') return '';
  const candidates = [
    { host: stripGsettingsString(httpsHost), port: Number(stripGsettingsString(httpsPort)) },
    { host: stripGsettingsString(httpHost), port: Number(stripGsettingsString(httpPort)) },
  ];
  for (const item of candidates) {
    if (item.host && Number.isFinite(item.port) && item.port > 0) return `http://${item.host}:${item.port}`;
  }
  return '';
}

function readLinuxSystemProxy(execFileSyncImpl = execFileSync) {
  const get = (schema, key) => execFileSyncImpl('gsettings', ['get', schema, key], {
    encoding: 'utf8', timeout: 2000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  });
  try {
    const mode = get('org.gnome.system.proxy', 'mode');
    if (stripGsettingsString(mode) !== 'manual') return '';
    const httpsHost = get('org.gnome.system.proxy.https', 'host');
    const httpsPort = get('org.gnome.system.proxy.https', 'port');
    const httpHost = get('org.gnome.system.proxy.http', 'host');
    const httpPort = get('org.gnome.system.proxy.http', 'port');
    return parseGsettingsProxy({ mode, httpsHost, httpsPort, httpHost, httpPort });
  } catch (_) {
    return '';
  }
}

module.exports = { stripGsettingsString, parseGsettingsProxy, readLinuxSystemProxy };