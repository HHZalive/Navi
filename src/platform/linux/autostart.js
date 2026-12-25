'use strict';

/**
 * Linux 开机自启：XDG autostart 条目 ${XDG_CONFIG_HOME:-~/.config}/autostart/navi.desktop。
 *  - AppImage 运行时 process.execPath 在只读临时挂载点里，必须用 APPIMAGE 环境变量指向的真实文件路径；
 *  - 每次启动且设置里开启自启时重写一次，AppImage 被移动后不会留下失效的 Exec；
 *  - 不默认附加 --no-sandbox；带空格或特殊字符的路径按 Desktop Entry 规范加双引号并转义。
 */

const fs = require('fs');
const path = require('path');
const { xdgConfigHome } = require('./paths');

const ENTRY_NAME = 'navi.desktop';

function autostartDir(env = process.env) {
  return path.join(xdgConfigHome(env), 'autostart');
}

function desktopEntryPath(env = process.env) {
  return path.join(autostartDir(env), ENTRY_NAME);
}

// Desktop Entry 规范：Exec 里的参数按 shell 风格分词，保留字符只有 [A-Za-z0-9_@%+=:,./-]。
function quoteExecArg(value) {
  const s = String(value == null ? '' : value);
  if (s && /^[A-Za-z0-9_@%+=:,./-]+$/.test(s)) return s;
  return `"${s.replace(/(["`$\\])/g, '\\$1')}"`;
}

function buildExecLine({ execPath, appPath, isPackaged }) {
  if (isPackaged) return `${quoteExecArg(execPath)} --autostart`;
  return `${quoteExecArg(execPath)} ${quoteExecArg(appPath)} --autostart`;
}

function buildDesktopEntry({ execPath, appPath, isPackaged }) {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=Navi',
    'Comment=Navi desktop assistant',
    `Exec=${buildExecLine({ execPath, appPath, isPackaged })}`,
    'Terminal=false',
    'Categories=Utility;',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}

function resolveLaunchExec(execPath, env = process.env) {
  // AppImage 挂载点路径每次启动都变化，必须写 AppImage 文件本身。
  if (env.APPIMAGE) return env.APPIMAGE;
  return execPath;
}

function setEnabled({ enabled, execPath, appPath, isPackaged = false, env = process.env, logError = () => {} } = {}) {
  const target = desktopEntryPath(env);
  try {
    if (!enabled) {
      try { fs.unlinkSync(target); } catch (_) { /* already absent */ }
      return true;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const content = buildDesktopEntry({
      execPath: resolveLaunchExec(execPath, env),
      appPath,
      isPackaged,
    });
    let current = '';
    try { current = fs.readFileSync(target, 'utf8'); } catch (_) { /* first write */ }
    if (current !== content) fs.writeFileSync(target, content, { encoding: 'utf8', mode: 0o644 });
    return true;
  } catch (err) {
    logError('applyAutoStart', err);
    return false;
  }
}

function isEnabled(env = process.env) {
  try { return fs.existsSync(desktopEntryPath(env)); } catch (_) { return false; }
}

module.exports = {
  autostartDir,
  desktopEntryPath,
  quoteExecArg,
  buildExecLine,
  buildDesktopEntry,
  resolveLaunchExec,
  setEnabled,
  isEnabled,
};