'use strict';

/**
 * 只检查 safeStorage 的保护强度并给出提示，不改变任何密文格式。
 * Linux 上 Chromium 的 safeStorage 后端可能是 gnome_libsecret / kwallet5 / kwallet6（真加密），
 * 也可能是 basic_text（仅混淆，等同明文）或不可用——这两种情况要在设置页明确提示用户。
 */

const STRONG_BACKENDS = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']);

function inspectSecrets(safeStorage, { platform = process.platform } = {}) {
  let available = false;
  let backend = '';
  try {
    available = Boolean(safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable());
  } catch (_) { /* ignore */ }
  try {
    if (safeStorage && typeof safeStorage.getSelectedStorageBackend === 'function') {
      backend = String(safeStorage.getSelectedStorageBackend() || '');
    }
  } catch (_) { /* ignore */ }

  if (platform !== 'linux') {
    return { available, backend: backend || (available ? 'os' : ''), weak: !available, message: available ? '' : '系统安全存储不可用，API Key 无法加密保存。' };
  }

  const weak = !available || !STRONG_BACKENDS.has(backend);
  let message = '';
  if (!available) {
    message = '系统密钥环不可用：API Key 只会做 Base64 混淆保存（未加密）。建议安装并登录 gnome-keyring 或 KWallet。';
  } else if (backend === 'basic_text') {
    message = 'safeStorage 当前后端是 basic_text（弱保护）：API Key 只做了固定密钥混淆。登录 gnome-keyring 或 KWallet 后重启可改为真加密。';
  } else if (backend && !STRONG_BACKENDS.has(backend)) {
    message = `safeStorage 当前后端（${backend}）保护强度未知，API Key 可能未加密保存。`;
  }
  return { available, backend: backend || (available ? 'unknown' : ''), weak, message };
}

module.exports = { STRONG_BACKENDS, inspectSecrets };