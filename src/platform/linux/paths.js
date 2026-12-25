'use strict';

/**
 * Linux 数据目录：
 *  - DESKTOP_ASSISTANT_DATA_DIR 优先级最高；
 *  - 默认 ${XDG_CONFIG_HOME:-~/.config}/Navi（Electron app.getPath('appData') 在 Linux 即 ~/.config）；
 *  - 首次以 Navi 启动且 ~/.config/Jimi 存在时只复制迁移，不删除旧目录；
 *  - AppImage 的 execPath 位于只读临时挂载点，只有显式 NAVI_PORTABLE=1 且目标可写时才用便携 data/；
 *  - 数据目录 0700，config.json / conversation.json 0600。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const APP_NAME = 'Navi';
const LEGACY_APP_NAME = 'Jimi';

function xdgConfigHome(env = process.env) {
  const raw = env.XDG_CONFIG_HOME;
  if (raw && path.isAbsolute(raw)) return raw;
  const home = env.HOME || os.homedir();
  return path.join(home, '.config');
}

function isDirWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const probe = path.join(dir, `.write-probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok', { encoding: 'utf8', mode: 0o600 });
    fs.unlinkSync(probe);
    return true;
  } catch (_) {
    return false;
  }
}

function resolveDataDir({ env = process.env, isPackaged = false, execPath = process.execPath, appDataRoot = '', migrate = () => false } = {}) {
  if (env.DESKTOP_ASSISTANT_DATA_DIR) {
    return { dir: path.resolve(env.DESKTOP_ASSISTANT_DATA_DIR), migrated: false };
  }
  // appDataRoot 来自 Electron app.getPath('appData')（Linux 上为 $XDG_CONFIG_HOME 或 ~/.config）；
  // 显式 XDG_CONFIG_HOME 优先（与 XDG 规范一致）。
  const base = (env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME))
    ? env.XDG_CONFIG_HOME
    : (appDataRoot || xdgConfigHome(env));
  const dir = path.join(base, APP_NAME);
  const legacy = path.join(base, LEGACY_APP_NAME);
  let migrated = false;
  if (!fs.existsSync(path.join(dir, 'config.json')) && fs.existsSync(legacy)) {
    if (migrate(legacy, dir)) migrated = true;
  }
  if (isPackaged && env.NAVI_PORTABLE === '1') {
    const portable = path.join(path.dirname(execPath), 'data');
    if (isDirWritable(portable) && fs.existsSync(path.join(portable, 'config.json'))) {
      return { dir: portable, migrated };
    }
    if (isDirWritable(portable) && !isDirWritable(dir)) return { dir: portable, migrated };
  }
  return { dir, migrated };
}

function hardenDataDir(dataDir) {
  try { fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 }); } catch (_) { /* ignore */ }
  try { fs.chmodSync(dataDir, 0o700); } catch (_) { /* ignore */ }
  for (const name of ['config.json', 'conversation.json']) {
    try { fs.chmodSync(path.join(dataDir, name), 0o600); } catch (_) { /* not created yet */ }
  }
}

function legacyAutoStartEntries(env = process.env) {
  const autostartDir = path.join(xdgConfigHome(env), 'autostart');
  return [
    path.join(autostartDir, 'Jimi.desktop'),
    path.join(autostartDir, 'jimi.desktop'),
    path.join(autostartDir, 'jimi-assistant.desktop'),
  ];
}

function cleanupLegacyAutoStart({ env = process.env, logError = () => {} } = {}) {
  for (const file of legacyAutoStartEntries(env)) {
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch (err) { logError('cleanupLegacyAutoStart', err); }
  }
}

module.exports = {
  APP_NAME,
  LEGACY_APP_NAME,
  xdgConfigHome,
  isDirWritable,
  resolveDataDir,
  hardenDataDir,
  legacyAutoStartEntries,
  cleanupLegacyAutoStart,
};