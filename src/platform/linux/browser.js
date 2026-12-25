'use strict';

/**
 * Linux 外部浏览器候选：与 Windows 的 Chrome/Edge 顺序对应，按常见安装位置列出。
 *  - 环境变量 NAVI_EXTERNAL_BROWSER 可指定任意可执行文件（适配非标准安装、Flatpak 导出的 wrapper 等）；
 *  - 只接受真实可执行文件（X_OK），不通过 shell 启动；
 *  - Snap / Flatpak 浏览器可能限制 --user-data-dir 与本地调试端口，README 已注明。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const LINUX_CANDIDATES = [
  { path: '/usr/bin/google-chrome', name: 'Google Chrome' },
  { path: '/usr/bin/google-chrome-stable', name: 'Google Chrome' },
  { path: '/opt/google/chrome/chrome', name: 'Google Chrome' },
  { path: '/usr/bin/chromium', name: 'Chromium' },
  { path: '/usr/bin/chromium-browser', name: 'Chromium' },
  { path: '/snap/bin/chromium', name: 'Chromium' },
  { path: '/usr/bin/microsoft-edge', name: 'Microsoft Edge' },
  { path: '/usr/bin/microsoft-edge-stable', name: 'Microsoft Edge' },
  { path: '/usr/bin/brave-browser', name: 'Brave' },
  { path: '/usr/bin/brave-browser-stable', name: 'Brave' },
];

function isExecutableFile(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch (_) {
    return false;
  }
}

function candidates(env = process.env) {
  const list = [];
  if (env.NAVI_EXTERNAL_BROWSER) list.push({ path: String(env.NAVI_EXTERNAL_BROWSER), name: '自定义浏览器' });
  for (const item of LINUX_CANDIDATES) list.push(item);
  return list;
}

function defaultProfileBase(env = process.env) {
  const base = env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : path.join(env.HOME || os.homedir(), '.config');
  return path.join(base, 'Navi');
}

module.exports = { LINUX_CANDIDATES, candidates, isExecutableFile, defaultProfileBase };