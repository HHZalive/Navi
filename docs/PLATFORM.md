# 平台说明

Navi 的 Windows、Linux 与 Android 版本共用同一套界面与版本号。本文件记录各平台的实现差异、使用前提与已知限制。

## Windows

### 安装与卸载

1. 下载 `Navi-<版本>-win32-x64.zip` 并解压。
2. 双击根目录的 `Navi.exe` 启动，程序会自动转交给 `%LOCALAPPDATA%\Navi\` 下的安装副本。
3. 首次使用点窗口右侧的齿轮打开设置，选择 AI 来源并填写配置，点“测试连接”后“保存并应用”。
4. 需要卸载时运行同目录的 `Uninstall.exe`；静默卸载使用 `Uninstall.exe --silent`。

- 本版本未做代码签名，首次运行若出现 Windows SmartScreen 提示，点“更多信息 → 仍要运行”即可。
- `Uninstall.exe` 会先结束进程，再清理自启项、快捷方式、`%APPDATA%\Navi`、`%LOCALAPPDATA%\Navi` 及临时目录；只删除解压文件夹不会清除这些数据。
- 发布包不包含 API Key、本机配置、Cookie 或对话记录。
- 管理员权限窗口（UAC 提权界面）和 Windows 锁屏界面无法被普通权限的 Navi 操作。
- 托盘图标可能被 Windows 收进 `^` 折叠区，可在“任务栏设置 → 选择哪些图标显示在任务栏上”中开启。

## Linux

Linux 版与 Windows 版共用界面、AI 来源、权限与对话功能，系统相关能力按 X11 / XWayland 实现。

### 安装与可选依赖

- **deb**（Debian / Ubuntu）：`sudo apt install ./Navi-<版本>-linux-x64.deb`，会按需安装 GTK 3、NSS 等 Electron 运行库；之后在应用菜单里打开 Navi，或在终端运行 `navi`。
- **可选外部依赖**：读屏 OCR 需要 `tesseract-ocr` 与 `tesseract-ocr-chi-sim`、`tesseract-ocr-jpn` 语言包；桌面自动化与活动窗口读取需要 `xdotool`、`xclip`、`x11-utils`；截图回退方案需要 ImageMagick（`import`）。未安装时对应能力不可用，并会提示缺少的软件包。
- Ubuntu / Debian 一条命令装齐可选依赖：`sudo apt install tesseract-ocr tesseract-ocr-chi-sim tesseract-ocr-jpn xdotool xclip x11-utils imagemagick`。
- 卸载 deb 使用 `sudo apt remove navi`，AppImage 直接删除文件即可；这两种方式不会删除 `~/.config/Navi` 与 `~/.config/autostart/navi.desktop`，需要时手动清理。

### Linux 与 Windows 的能力差异

| 能力 | Linux 实现 | 与 Windows 的差异 |
| --- | --- | --- |
| 托盘 | 探测桌面环境的 StatusNotifierWatcher（KDE 等直接可用）；`NAVI_TRAY=0/1` 可强制关闭或开启 | 没有托盘宿主时窗口不隐藏到托盘，关闭按钮直接退出；Windows 始终有系统托盘 |
| 开机自启 | 写入 `~/.config/autostart/navi.desktop`（XDG Autostart），AppImage 写入镜像真实路径 | 不使用注册表 Run 项 |
| 唤醒快捷键 | Electron 全局快捷键，注册结果上报设置页 | 注册失败时设置页底部给出提示 |
| 密钥保护 | 优先 GNOME Keyring / KWallet；只有 `basic_text` 时设置页提示密钥保护降级 | Windows 使用 DPAPI |
| 系统代理 | 读取 GNOME `gsettings` 手动代理（https 优先，回退 http） | Windows 读取系统（IE）代理 |
| 读屏 | `desktopCapturer` 逐屏拼合整桌面截图，`xdotool` + `xprop` 读取活动窗口；不读取网页正文 | Windows 额外提供页面 / 窗口文字层，Linux 只发送截图 |
| OCR | 调用系统 Tesseract，使用 `chi_sim`、`eng`、`jpn` 中已安装的语言包 | Windows 使用系统自带 OCR |
| 桌面自动化 | `xdotool` 鼠标键盘、`xclip` 剪贴板粘贴（支持中文与多行）；无 AT-SPI 语义树，`desktop_observe` 在窗口截图上用粉色 1–48 编号标出本地候选目标，按编号映射真实坐标点击，重新观察后旧编号失效；未编号目标按窗口截图坐标操作 | Windows 用 UI Automation 读取语义控件并优先调用 |
| 网页账号外部登录 | 本机 Chrome / Chromium / Edge / Brave，或 `NAVI_EXTERNAL_BROWSER` 指定可执行文件 | Windows 为 Chrome / Edge |
| 原生 Wayland | 仅降级支持：没有 XWayland 时窗口允许缩放；截图、活动窗口读取、全局快捷键、托盘与自动化可能不可用 | 建议在登录界面选择 X11 / Xorg 会话或 XWayland 运行 |

以上 Linux 能力已在 Ubuntu 22.04 的 Xvfb 虚拟显示上做过自动化烟测；真实 GNOME / KDE 桌面、多显示器混合缩放与原生 Wayland 环境仍待实机验收。

- Linux 版仅支持 X11 / XWayland 会话；原生 Wayland（没有 XWayland）下窗口只做缩放降级，截图、活动窗口读取、全局快捷键、托盘与桌面自动化可能不可用。
- Linux 托盘依赖桌面环境的 StatusNotifierWatcher 支持（如 KDE；GNOME 默认不显示托盘图标），没有托盘时关闭按钮直接退出。
- Linux 桌面自动化不接入 AT-SPI 语义树：每次 `desktop_observe` 会用粉色 1–48 编号在窗口截图上标出本地检测到的候选点击目标，并在观察文字里给出“图上编号 → element_id”对照；模型传入 `element_id` 后由本地换算成真实 X11 坐标，重新观察或切换窗口后旧编号立即失效。未标编号的目标仍按窗口截图坐标与键盘操作；画面文字依赖模型读图或系统 Tesseract（需另装 `jpn` 等语言包）。
- Linux 多显示器混合缩放（各屏 DPI 不同）与真实 GNOME / KDE 桌面环境尚未实机验收。

## Android

Android 版（Android 8.0 及以上）复用同一套 WebView 界面，APK 约 46 MB，包含 arm64-v8a / armeabi-v7a / x86_64 原生库；使用项目自签名证书签名，后续升级需使用同一签名，只通过 GitHub Releases 侧载，不上架应用商店。

### 安装

下载 `Navi-<版本>-android.apk` 并传输到手机点击安装；首次安装需在系统设置中允许当前文件管理器或浏览器“安装未知应用”。

- **支持的能力**：仅 API 来源对话；按需读屏（每次弹系统录屏授权，只捕获主屏，并如实说明设备其余屏幕未捕获）；系统文件选择器选取图片/文本文件（原生层复制到应用沙盒，不访问系统文件目录）；ML Kit 本地 OCR（中文、日文、拉丁随包模型）；实验版无障碍界面操作（观察元素、点击、填写并读回校验、滚动、启动应用、等待）；`web_search` 联网查询；后台完成通知；保存图片到相册；CMD 黑白 / DOS 蓝主题切换；收起为屏幕边缘的 Navi 悬浮球（点收起按钮、按返回键或回到桌面后显示可上下拖动并自动贴边的悬浮球，点击悬浮球在屏幕下方弹出悬浮输入框，上方仍能看到原来的屏幕，操作其他页面不会退出输入框）。
- **不包含**：权限档位与限制区域目录、本地模型、网页账号额度与网页反代（评估见 [ANDROID_WEB_QUOTA_FEASIBILITY.md](ANDROID_WEB_QUOTA_FEASIBILITY.md)）、系统文件访问、窗口置顶、开机自启动、全局快捷键、托盘、`navi_send_image` 以及桌面版的 `desktop_screenshot` / `desktop_key` / `desktop_drag` / `desktop_move` / `desktop_focus` 工具。无障碍界面操作属于实验版，只通过 GitHub Releases 侧载，不上架应用商店。
- **手机操作开关**：Android 端是否能操作手机只看设置中“Android 实验功能”的“允许操作手机（实验功能）”开关；开启后仍需在系统设置中开启“Navi 界面操作（实验）”无障碍服务。
- **使用前提**：收起为悬浮球需要“显示在其他应用的上层”权限，首次启动会弹窗引导开启；读屏每次都要在系统弹窗中允许；无障碍操作需到“系统设置 → 无障碍 → Navi”手动开启（设置页有“打开系统无障碍设置”按钮）；Android 13 及以上后台完成提醒需要通知权限。

### 已知限制

- Android 版已在安卓模拟平台（Android 9 / API 28）验证首次悬浮窗权限引导、启动提示、设置页跳转、点收起按钮/返回键/回到桌面收起为迷你 Navi 悬浮球、拖动贴边、点击悬浮球在屏幕下方弹出悬浮输入框且原屏幕可见、点收起按钮或按返回键收起为悬浮球、从图标进入全屏、从悬浮框进入设置并返回、输入内容变化时窗口高度调整；真机及其他模拟器上的录屏授权、无障碍节点操作、ML Kit 识别、文件选择、输入法与系统栏适配、Android 13+ 通知权限运行弹窗尚未逐一验证（该模拟平台的内置输入法无法弹出可见软键盘，软键盘弹出时的悬浮框位置未实测）；读屏只捕获主屏，多屏设备其余屏幕未捕获范围会在上下文里如实说明。
- Android 版仅支持 API 来源，不含本地模型与网页账号额度；对话窗口以底部悬浮输入框形式显示在屏幕下方，上方其余区域仍可见并保持原屏幕，暂不支持把整个对话窗口拖到屏幕其他位置常驻；不支持开机自启动、全局快捷键与托盘；无障碍界面操作依赖系统无障碍服务，属于实验能力，仅通过 GitHub Releases 侧载。
- Android APK 内嵌 ML Kit Text Recognition v2（闭源专有 SDK，随包中文/日文/拉丁模型），不适用项目 MIT 许可；详见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) 与 APK 内 `assets/licenses/`。