# Navi 1.3.1 更新报告

版本号升至 1.3.1，改动桌面端「操控电脑」期间的窗口显示、动作执行方式与鼠标移动方式，并首次在 GitHub Release 一并提供 Linux 桌面版与 Android 手机版。

## 桌面操控改进（1.3.1）

- 解决操控期间输入/输出框消失的问题：不再隐藏窗口或降低不透明度，改为保持可见并让鼠标事件穿透到目标窗口。Windows 下临时置顶，避免被最大化的目标窗口遮住；其他平台临时取消置顶，避免遮挡目标窗口的截图与点击。每批动作结束后恢复原置顶设置和鼠标交互。
- 减少每个动作都截图等待带来的顿挫：同一轮回复中的桌面动作改为按顺序批处理，最多执行 8 个 `desktop_*` 调用，整批结束后统一截图观察。`desktop_observe`、`desktop_screenshot`、`desktop_windows`、`desktop_launch`、`desktop_focus` 以及执行失败的动作会结束当前批次，同批后续调用跳过；同步更新桌面自动化提示词与工具说明。
- 让光标移动更连续、落点更准：Windows 与 Linux 的点击、移动、拖动、滚动改为先平滑移动光标到目标位置再执行动作。Windows 重新编译 `NaviNative.dll`，Linux 使用 `xdotool` 分段移动并保留单步回退。
- 版本号同步至 1.3.1，更新 README 与 Windows 下载包名，重新打包 `release/Navi-1.3.1-win32-x64.zip`。

## Linux 桌面适配（1.2.0）

- 新增 X11 / XWayland 平台层：数据目录与旧数据迁移、开机自启、托盘探测、全局快捷键注册状态、密钥保护检测、GNOME 代理读取，以及 Chrome / Chromium / Edge / Brave 外部浏览器登录。
- 读屏用 `desktopCapturer` 逐屏截图并拼合为整块虚拟桌面，活动窗口由 `xdotool` / `xprop` 读取；OCR 调用系统 Tesseract（`chi_sim`、`eng`、`jpn`）；桌面自动化通过 `xdotool` 移动、点击、按键，文字输入优先走剪贴板粘贴。首版不接入 AT-SPI 语义控件，按窗口截图坐标操作。
- 新增 AppImage / deb 打包、Linux 测试与 GitHub Actions CI；发布包为 `Navi-1.3.0-linux-x64.AppImage` 与 `Navi-1.3.0-linux-x64.deb`。

## Android 手机版（1.3.0）

- 新增 Android 8.0 及以上版本的应用：WebView 复用现有界面，Kotlin 原生宿主实现配置与 API Key 加密、API / 本地模型请求、附件读取、按需读屏、ML Kit 本地 OCR、实验版无障碍界面操作与 `web_search`。
- 首版只支持 API 与本地模型，不含网页账号额度；发布包为 `Navi-1.3.0-android.apk`，使用项目自签名证书，只通过 GitHub Releases 侧载。

Linux 与 Android 仍为 1.3.0 发布包，未在 1.3.1 重打。