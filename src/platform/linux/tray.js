'use strict';

/**
 * Linux 托盘可用性检测。
 * Electron 在 Linux 通过 StatusNotifierItem 显示托盘图标，需要会话总线上的
 * org.kde.StatusNotifierWatcher（KDE / XFCE / Cinnamon / 带 AppIndicator 扩展的 GNOME 等提供）。
 * 没有宿主时 new Tray() 不会报错但图标永远不显示，因此这里先主动检测：
 *   - 检测到宿主 → 正常创建托盘，窗口可隐藏到托盘；
 *   - 检测不到 → 主窗口保留任务栏入口，关闭窗口直接退出，避免"隐藏后找不回来"。
 * 可用环境变量 NAVI_TRAY=0/1 强制关闭/开启（便于排障和无托盘桌面的显式配置）。
 */

const { execFileSync } = require('child_process');

const SNI_WATCHER = 'org.kde.StatusNotifierWatcher';

function parseNameHasOwnerOutput(output) {
  const text = String(output == null ? '' : output);
  if (/\(true,?\)/.test(text)) return true;
  if (/\(false,?\)/.test(text)) return false;
  if (/boolean\s+true/i.test(text)) return true;
  if (/boolean\s+false/i.test(text)) return false;
  return null;
}

function probeStatusNotifierWatcher(execFileSyncImpl = execFileSync) {
  try {
    const out = execFileSyncImpl('gdbus', [
      'call', '--session',
      '--dest', 'org.freedesktop.DBus',
      '--object-path', '/org/freedesktop/DBus',
      '--method', 'org.freedesktop.DBus.NameHasOwner',
      SNI_WATCHER,
    ], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] });
    const parsed = parseNameHasOwnerOutput(out);
    if (parsed !== null) return parsed;
  } catch (_) { /* gdbus 不可用或无会话总线，尝试 dbus-send */ }
  try {
    const out = execFileSyncImpl('dbus-send', [
      '--session', '--print-reply',
      '--dest=org.freedesktop.DBus', '/org/freedesktop/DBus',
      'org.freedesktop.DBus.NameHasOwner', `string:${SNI_WATCHER}`,
    ], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] });
    const parsed = parseNameHasOwnerOutput(out);
    if (parsed !== null) return parsed;
  } catch (_) { /* ignore */ }
  return null;
}

function isTraySupported({ env = process.env, logError = () => {} } = {}) {
  if (env.NAVI_TRAY === '0') return false;
  if (env.NAVI_TRAY === '1') return true;
  const probed = probeStatusNotifierWatcher();
  if (probed === true) return true;
  if (probed === false) return false;
  // 无法检测（没有 gdbus/dbus-send 或没有会话总线）时交给 new Tray() 的 try/catch 决定。
  logError('tray', '无法检测 StatusNotifierWatcher，交给 Tray 创建结果决定');
  return true;
}

module.exports = { SNI_WATCHER, parseNameHasOwnerOutput, probeStatusNotifierWatcher, isTraySupported };