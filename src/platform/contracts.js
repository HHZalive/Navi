'use strict';

/**
 * 平台适配层契约（JSDoc 说明，不参与运行）。
 *
 * 业务层（src/main.js）只通过 src/platform/index.js 暴露的接口获取系统相关能力：
 *
 *   name                    'win32' | 'linux' | 'darwin' ...
 *   isWindows / isLinux     boolean
 *
 *   resolveDataDir(ctx) -> { dir, migrated }
 *       ctx: { appDataRoot, localBase, homedir, execPath, isPackaged, env, migrate(legacyDir, targetDir) -> boolean }
 *       Windows: %APPDATA%\Navi / %LOCALAPPDATA%\Navi\data / 便携 data/（保持 1.0.4 行为）
 *       Linux:   ${XDG_CONFIG_HOME:-~/.config}/Navi，旧 ~/.config/Jimi 只复制迁移；NAVI_PORTABLE=1 才启用便携 data/
 *
 *   hardenDataDir(dataDir) -> void
 *       Linux 收紧为 0700 目录 / 0600 配置与对话；Windows 不改变既有 ACL。
 *
 *   cleanupLegacyAutoStart(ctx) -> void
 *       ctx: { env, logError }；迁移后清理旧名字的开机自启项（Windows 注册表 Run 项 / Linux XDG autostart）。
 *
 *   applyAutoStart(ctx) -> boolean
 *       ctx: { enabled, app, execPath, appPath, isPackaged, env, logError }
 *       Windows: app.setLoginItemSettings；Linux: 写入/删除 ~/.config/autostart/navi.desktop。
 *
 *   isTraySupported(ctx) -> boolean
 *       ctx: { env, logError }；Linux 检测 StatusNotifierWatcher，无托盘宿主时主窗口保留任务栏入口。
 *
 *   inspectSecrets(safeStorage) -> { available, backend, weak, message }
 *       只报告密钥保护强度，不改变密文格式。
 *
 *   getDisplaySession(env) -> { sessionType, nativeWayland }
 *       Linux 判断 X11/XWayland 与原生 Wayland；Windows 恒为 { sessionType: 'windows', nativeWayland: false }。
 *
 *   createAutomationExecutor(ctx) -> AutomationExecutor
 *       ctx: { dataDir, isTestMode, logError }；返回与 desktop_* 工具协议一致的执行器。
 *
 * 平台叶子能力各自所在位置：
 *   - 屏幕上下文：src/lib/screen-context.js（Windows PS1 helper / Linux src/platform/linux/screen.js）
 *   - OCR：src/lib/ocr.js（Windows.Media.Ocr / Linux Tesseract CLI）
 *   - 系统代理：src/lib/network-proxy.js（注册表 / gsettings）
 *   - 外部浏览器：src/lib/external-login.js（Chrome/Edge 路径 / Linux 可执行候选）
 *   - User-Agent：src/lib/user-agent.js（按平台生成 Chrome UA，Windows 取值不变）
 *   - 打包：scripts/pack.js（Windows）/ scripts/pack-linux.js（Linux）
 */

module.exports = {};