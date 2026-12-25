'use strict';

/**
 * 显示会话判定：
 *  - X11：DISPLAY 存在，全部能力可用；
 *  - XWayland（Wayland 会话里 Electron 默认走 X11 后端）：DISPLAY 存在，按 X11 路径工作；
 *  - 原生 Wayland（只有 WAYLAND_DISPLAY，没有 DISPLAY）：窗口绝对定位、全局快捷键、截图与输入注入
 *    受合成器限制，窗口改为普通可缩放窗口并在 README 注明能力差异。
 */

function getDisplaySession(env = process.env) {
  const sessionType = String(env.XDG_SESSION_TYPE || '').toLowerCase();
  const hasX = Boolean(env.DISPLAY);
  const hasWayland = Boolean(env.WAYLAND_DISPLAY) || sessionType === 'wayland';
  if (!hasWayland) return { sessionType: hasX ? 'x11' : 'headless', nativeWayland: false };
  if (hasX) return { sessionType: 'xwayland', nativeWayland: false };
  return { sessionType: 'wayland', nativeWayland: true };
}

module.exports = { getDisplaySession };