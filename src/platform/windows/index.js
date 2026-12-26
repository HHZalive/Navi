'use strict';

/**
 * Windows 平台实现：与 1.0.4 已发布行为保持一致。
 * 数据目录 = %APPDATA%\Navi（便携回退到程序目录旁 data/）；自启 = 注册表 Run 项（setLoginItemSettings）；
 * 托盘、密钥（DPAPI）、屏幕读取、OCR、桌面自动化继续由 src/lib/ 下的 PowerShell/C# 实现提供。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const APP_NAME = 'Navi';
const LEGACY_APP_NAME = 'Jimi';

function isDirWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return true;
  } catch (_) {
    return false;
  }
}

function resolveDataDir({ appDataRoot, localBase, execPath, isPackaged, env = process.env, migrate = () => false } = {}) {
  if (env && env.DESKTOP_ASSISTANT_DATA_DIR) {
    return { dir: path.resolve(env.DESKTOP_ASSISTANT_DATA_DIR), migrated: false };
  }
  const base = localBase || path.join(process.env.LOCALAPPDATA || '', '');
  const roaming = path.join(appDataRoot, APP_NAME);
  const local = path.join(base, APP_NAME, 'data');
  const portable = path.join(path.dirname(execPath || process.execPath), 'data');
  const candidates = [
    { dir: roaming, legacy: path.join(appDataRoot, LEGACY_APP_NAME) },
    { dir: local, legacy: path.join(base, LEGACY_APP_NAME, 'data') },
  ];
  // 便携回退：当系统目录不可写（受限会话、精简系统等）时，数据放在程序目录旁的 data 文件夹。
  if (isPackaged) candidates.push({ dir: portable, legacy: '' });
  let migrated = false;
  for (const { dir, legacy } of candidates) {
    // 首次以 Navi 启动：新目录里还没有 config.json 时，从旧 Jimi 目录复制配置、对话与网页登录分区。
    // 只复制不删除；旧目录原样保留，可随时回退或手动清理。
    if (legacy && !fs.existsSync(path.join(dir, 'config.json')) && fs.existsSync(legacy)) {
      if (migrate(legacy, dir)) migrated = true;
    }
    if (isDirWritable(dir)) return { dir, migrated };
  }
  return { dir: roaming, migrated };
}

function hardenDataDir() {
  // Windows 的 %APPDATA% 目录 ACL 由系统按当前用户隔离，维持原状。
}

// 首次从 Jimi 迁移后，移除旧名字的开机自启项；旧程序路径与数据目录仍原样保留。
function cleanupLegacyAutoStart({ logError = () => {} } = {}) {
  const runKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  const approvedKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
  for (const name of ['Jimi', 'com.jimi.assistant', 'jimi-assistant']) {
    for (const key of [runKey, approvedKey]) {
      try {
        spawnSync('reg', ['delete', key, '/v', name, '/f'], { windowsHide: true, stdio: 'ignore' });
      } catch (err) { logError('cleanupLegacyAutoStart', err); }
    }
  }
}

function applyAutoStart({ enabled, app, execPath, appPath, isPackaged, logError = () => {} } = {}) {
  try {
    const login = { openAtLogin: Boolean(enabled), path: execPath };
    if (isPackaged) login.args = ['--autostart', '--no-sandbox'];
    else login.args = [appPath, '--autostart', '--no-sandbox'];
    app.setLoginItemSettings(login);
    return true;
  } catch (err) {
    logError('applyAutoStart', err);
    return false;
  }
}

function isTraySupported() {
  return true;
}

function inspectSecrets(safeStorage) {
  let available = false;
  try {
    available = Boolean(safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable());
  } catch (_) { /* ignore */ }
  return { available, backend: available ? 'dpapi' : '', weak: !available, message: '' };
}

function getDisplaySession() {
  return { sessionType: 'windows', nativeWayland: false };
}

function createAutomationExecutor(opts) {
  const { AutomationExecutor } = require('../../lib/automation');
  return new AutomationExecutor(opts);
}

module.exports = {
  resolveDataDir,
  hardenDataDir,
  cleanupLegacyAutoStart,
  applyAutoStart,
  isTraySupported,
  inspectSecrets,
  getDisplaySession,
  createAutomationExecutor,
};