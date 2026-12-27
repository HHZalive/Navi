[中文](README.md) | [English](README.en.md)

# 桌面助手
仿了《Lain》里Navi的风格做了一个桌面助手，基本能进行对电脑的操作，希望大家如果使用后觉得不错可以留一个星。

![Navi 主界面](docs/01-pill.png)

界面采用复古终端风格，设置页顶部可切换两种主题（保存后主窗口同步生效）：

- **CMD 黑白（默认）**：黑底白字、灰阶层次，Windows 命令提示符风格。
- **DOS 蓝**：IBM 蓝底、青黄高亮。

预览：[CMD 黑白](docs/themes/cmd-main.png) · [DOS 蓝](docs/themes/dos-main.png)。图标是极细线条的 N 与 A 连体字标，两者共用同一条主斜边；API 与网页反代使用各 AI 公司的官方标志。

## 主要功能

- **三类 AI 来源**：API 云端、本地模型、网页账号额度，统一在一个输入框里使用。
- **默认按需读屏**：普通聊天不截屏；只有要求“看看当前屏幕 / 刚才的窗口 / 这个软件”时才读取，并截取所有显示器的完整虚拟桌面。
- **图片与文件**：拖入、选择或直接说出文件名，即可读取图片、文本、代码、Markdown 等内容。
- **GPT 生图**：使用 ChatGPT 网页账号时可以直接让它生图，生成的图片会自动显示在 Navi 对话中（Gemini 网页同理）。
- **桌面自动化**：在“完全开放”权限下打开“允许操作电脑”，可以指挥 Navi 操作记事本、浏览器、安装程序等窗口。
- **托盘与全局快捷键**：有托盘时关闭只隐藏到托盘，后台继续运行（Linux 没有托盘宿主时关闭窗口直接退出）；`Ctrl + Alt + J` 或 `Ctrl + Alt + Space` 可随时呼出 / 收起。
- **Android 手机版（1.3.0 新增，1.3.3 加入悬浮球，1.3.4 改为底部悬浮输入框）**：WebView 复用同一套界面，仅支持 API 来源、按需读屏、附件与本地 OCR、实验版无障碍界面操作；收起后变为桌面边缘的迷你 Navi 悬浮球，点击悬浮球在屏幕下方弹出输入框，上方仍能看到原来的屏幕；不含本地模型与网页账号额度。

## 下载与启动

从 [GitHub Releases](https://github.com/HHZalive/Navi/releases) 下载对应平台的发布包。

### Windows

下载 `Navi-1.3.17-win32-x64.zip` 并解压：

1. 双击根目录的 `Navi.exe` 启动（会自动转交给 `%LOCALAPPDATA%\Navi\` 下的安装副本）。
2. 首次使用点窗口右侧的齿轮打开设置，选择 AI 来源并填写配置，点“测试连接”后“保存并应用”。
3. 需要卸载时运行同目录的 `Uninstall.exe`；静默卸载使用 `Uninstall.exe --silent`。

> 本版本未做代码签名，首次运行若出现 Windows SmartScreen 提示，点“更多信息 → 仍要运行”即可。发布包不包含 API Key、本机配置、Cookie 或对话记录。

### Linux

下载 `Navi-1.3.0-linux-x64.AppImage` 或 `Navi-1.3.0-linux-x64.deb`（x86_64，X11 / XWayland 会话）：

- **AppImage**：`chmod +x Navi-1.3.0-linux-x64.AppImage && ./Navi-1.3.0-linux-x64.AppImage`。系统没有安装 FUSE 2 时可用 `APPIMAGE_EXTRACT_AND_RUN=1 ./Navi-1.3.0-linux-x64.AppImage` 直接解包运行。
- **deb**（Debian / Ubuntu）：`sudo apt install ./Navi-1.3.0-linux-x64.deb`，会按需安装 GTK 3、NSS 等 Electron 运行库；之后在应用菜单里打开 Navi，或在终端运行 `navi`。
- **可选外部依赖**：读屏 OCR 需要 `tesseract-ocr` 与 `tesseract-ocr-chi-sim`、`tesseract-ocr-jpn` 语言包；桌面自动化与活动窗口读取需要 `xdotool`、`xclip`、`x11-utils`；截图回退方案需要 ImageMagick（`import`）。未安装时对应能力不可用，并会提示缺少的软件包。
- Ubuntu / Debian 一条命令装齐可选依赖：`sudo apt install tesseract-ocr tesseract-ocr-chi-sim tesseract-ocr-jpn xdotool xclip x11-utils imagemagick`。

### Linux 版说明（1.2.0 新增）

Linux 版与 Windows 版共用界面、AI 来源、权限与对话功能，系统相关能力按 X11 / XWayland 实现：

| 能力 | Linux 实现 | 与 Windows 的差异 |
| --- | --- | --- |
| 托盘 | 探测桌面环境的 StatusNotifierWatcher（KDE 等直接可用）；`NAVI_TRAY=0/1` 可强制关闭或开启 | 没有托盘宿主时窗口不隐藏到托盘，关闭按钮直接退出；Windows 始终有系统托盘 |
| 开机自启 | 写入 `~/.config/autostart/navi.desktop`（XDG Autostart），AppImage 写入镜像真实路径 | 不使用注册表 Run 项 |
| 唤醒快捷键 | Electron 全局快捷键，注册结果上报设置页 | 注册失败时设置页底部给出提示 |
| 密钥保护 | 优先 GNOME Keyring / KWallet；只有 `basic_text` 时设置页提示密钥保护降级 | Windows 使用 DPAPI |
| 系统代理 | 读取 GNOME `gsettings` 手动代理（https 优先，回退 http） | Windows 读取系统（IE）代理 |
| 读屏 | `desktopCapturer` 逐屏拼合整桌面截图，`xdotool` + `xprop` 读取活动窗口；不读取网页正文 | Windows 额外提供页面 / 窗口文字层，Linux 只发送截图 |
| OCR | 调用系统 Tesseract，使用 `chi_sim`、`eng`、`jpn` 中已安装的语言包 | Windows 使用系统自带 OCR |
| 桌面自动化 | `xdotool` 鼠标键盘、`xclip` 剪贴板粘贴（支持中文与多行）；首版无 AT-SPI 语义控件，按窗口截图坐标操作 | Windows 用 UI Automation 读取语义控件并优先调用 |
| 网页账号外部登录 | 本机 Chrome / Chromium / Edge / Brave，或 `NAVI_EXTERNAL_BROWSER` 指定可执行文件 | Windows 为 Chrome / Edge |
| 原生 Wayland | 仅降级支持：没有 XWayland 时窗口允许缩放；截图、活动窗口读取、全局快捷键、托盘与自动化可能不可用 | 建议在登录界面选择 X11 / Xorg 会话或 XWayland 运行 |

以上 Linux 能力已在 Ubuntu 22.04 的 Xvfb 虚拟显示上做过自动化烟测；真实 GNOME / KDE 桌面、多显示器混合缩放与原生 Wayland 环境仍待实机验收。

### Android（1.3.0 新增，1.3.3 加入悬浮球，1.3.4 改为底部悬浮输入框）

下载 `Navi-1.3.15-android.apk`（Android 8.0 及以上，约 46 MB，包含 arm64-v8a / armeabi-v7a / x86_64 原生库）并传输到手机点击安装；首次安装需在系统设置中允许当前文件管理器或浏览器“安装未知应用”。APK 使用项目自签名证书签名，后续升级需使用同一签名。

- **支持的能力**：仅 API 来源对话；按需读屏（每次弹系统录屏授权，只捕获主屏，并如实说明设备其余屏幕未捕获）；系统文件选择器选取图片/文本文件（原生层复制到应用沙盒，不访问系统文件目录）；ML Kit 本地 OCR（中文、日文、拉丁随包模型）；实验版无障碍界面操作（观察元素、点击、填写并读回校验、滚动、启动应用、等待）；`web_search` 联网查询；后台完成通知；保存图片到相册；CMD 黑白 / DOS 蓝主题切换；收起为屏幕边缘的 Navi 悬浮球（点收起按钮、按返回键或回到桌面后显示可上下拖动并自动贴边的悬浮球，点击悬浮球在屏幕下方弹出悬浮输入框，上方仍能看到原来的屏幕，操作其他页面不会退出输入框）。
- **不包含**：权限档位与限制区域目录、本地模型、网页账号额度与网页反代（评估见 [docs/ANDROID_WEB_QUOTA_FEASIBILITY.md](docs/ANDROID_WEB_QUOTA_FEASIBILITY.md)）、系统文件访问、窗口置顶、开机自启动、全局快捷键、托盘、`navi_send_image` 以及桌面版的 `desktop_screenshot` / `desktop_key` / `desktop_drag` / `desktop_move` / `desktop_focus` 工具。无障碍界面操作属于实验版，只通过 GitHub Releases 侧载，不上架应用商店。
- **手机操作开关**：Android 端是否能操作手机只看设置中“Android 实验功能”的“允许操作手机（实验功能）”开关；开启后仍需在系统设置中开启“Navi 界面操作（实验）”无障碍服务。
- **使用前提**：收起为悬浮球需要“显示在其他应用的上层”权限，首次启动会弹窗引导开启；读屏每次都要在系统弹窗中允许；无障碍操作需到“系统设置 → 无障碍 → Navi”手动开启（设置页有“打开系统无障碍设置”按钮）；Android 13 及以上后台完成提醒需要通知权限。

## AI 来源

| 类别 | 包含内容 | 说明 |
| --- | --- | --- |
| **API** | DeepSeek、智谱 GLM、Kimi、GPT、Gemini、Claude、通义千问 Qwen、MiniMax、自定义 API | 填自己的 Base URL、模型和 API Key；自定义 API 可连接任意 OpenAI 兼容地址，Key 可选；Key 用系统密钥加密后只保存在本机（Windows DPAPI / Linux 密钥环） |
| **本地模型** | llama.cpp、Ollama、LM Studio、vLLM、SGLang、KoboldCpp、LocalAI、Text Generation WebUI、Jan、自定义 OpenAI 兼容服务 | 可调上下文长度、最大输出、温度、Top P、是否发送思考参数和自定义请求 JSON |
| **网页** | DeepSeek、ChatGPT、Claude、Gemini 网页账号 | 登录自己的网页账号，由本机回环反代使用网页额度；不需要 API Key，不发送工具定义；支持文字、读图 OCR 文字，账号支持时 ChatGPT / Gemini 网页可在 Navi 内直接生图 |

“思考强度”统一提供 **关闭 / 低 / 中 / 高**，会按不同来源和模型自动映射成对应参数。模型输入框支持从当前来源拉取模型列表，也可以手动填写模型名。

## 权限与安全

| 权限 | 能做什么 | 不能做什么 |
| --- | --- | --- |
| **完全开放（默认）** | 访问整台电脑；按需读屏；开启“允许操作电脑”后使用桌面自动化 | — |
| **限制区域** | 只读取指定文件夹及其子文件夹内的文件 | 不读屏、不操作电脑，区域外文件会被拒绝 |
| **仅限聊天** | 纯文字对话 | 不读本地文件、不读屏、不调用桌面工具 |

- **屏幕读取默认关闭**：只有消息明确要求看屏幕、当前页面、桌面或某个窗口时才触发；截图和页面正文只随当次请求发送，不写入对话记录。
- **文件名自动定位**：完整文件名、带扩展名或完整路径可直接定位；只写不带扩展名的文件名主体时，需要附近有明确“读取 / 看看 / 分析 / 打开”等意图。自动匹配默认排除 `.lnk`、`.exe`、`.bat`、`.cmd` 等快捷方式和程序文件，这类文件可以手动拖入。
- **防止旧权限污染**：切换权限后的下一轮请求会注入客户端声明，告知模型此前关于旧权限的结论作废，以当前权限为准。
- **凭据只存本机**：API Key 使用 Electron `safeStorage` / Windows DPAPI 加密保存在 `%APPDATA%\Navi\config.json`，设置页不回显明文。Linux 使用系统密钥环（GNOME Keyring / KWallet），只提供 `basic_text` 时设置页提示密钥保护降级，数据目录与配置文件权限分别为 `0700`、`0600`。

## 使用方式

| 操作 | 效果 |
| --- | --- |
| `Enter` / `Shift + Enter` | 发送 / 换行 |
| 输入框右侧圆形箭头 | 发送；生成中变为停止 |
| 回形针或拖入文件 | 添加图片/文件，最多 8 个，单文件上限 24MB |
| 滑杆图标 | 展开模型、思考强度、权限快捷面板 |
| 齿轮图标 | 打开完整设置窗口 |
| `+` | 开始新对话（清空当前对话） |
| `Esc` / `↓` | 隐藏到托盘；选项面板打开时先收起面板 |
| `Ctrl + Alt + J` / `Ctrl + Alt + Space` | 全局呼出 / 收起 Navi |

### 桌面自动化

开启“允许操作电脑”后，可以直接说“打开记事本，输入……并保存”“帮我把当前窗口里的表单填好”等。

- 以窗口为单位观察：Windows UI Automation 读取控件列表与当前值，同时附带窗口截图。
- 优先调用语义控件（按钮、输入框、菜单等），没有可访问性控件时才按截图坐标点击；支持点击、输入、按键、滚动、拖拽、切换窗口和等待。
- 同一轮回复可以连续执行最多 8 个桌面动作，整批结束后再统一截图观察；需要新画面时调用观察、全屏截图、列窗口、启动或切换窗口，这些调用会结束当前批次，失败后本批剩余动作也会跳过。
- 操控期间输入/输出框保持显示且鼠标穿透；Windows 下移动、点击、拖拽和滚动会先平滑移动光标到目标位置，再执行动作。
- 每批操作后自动重新观察；最多 60 步 / 240 次工具调用，可随时点停止。
- 删除、覆盖、提交表单、付款等不可逆操作前，默认提示词要求模型先向你确认。

### 文件与图片

- 图片压缩到最长边 1600px 后随消息发送；模型不支持图片时会自动降级为纯文字重试。
- **发送图片**：开启“允许操作电脑”且模型支持工具调用时，模型可以用 `navi_send_image` 把本机图片直接显示在对话中，单条回复最多 4 张；ChatGPT / Gemini 网页自身生成的图片由客户端自动抓取并附在回复里，不依赖工具。
- 文本类文件按 UTF-8 / UTF-16 / GBK 自动解码；单文件最多 18000 字、整轮最多 36000 字，超出会截断。
- 支持直接提取文字的文档格式：Word（`.docx` / `.docm`）、Excel（`.xlsx` / `.xlsm`）、PowerPoint（`.pptx` / `.pptm`）、OpenDocument（`.odt` / `.ods` / `.odp`）、`.rtf` 与文字版 `.pdf`；内容同样受单文件 / 整轮字数上限约束。旧版 `.doc` / `.xls` / `.ppt` 需另存为新格式。
- 其他二进制文件（exe、zip 等）只读取名称、路径、类型和大小；扫描版 PDF 需先转为图片或文本。

## 设置与数据

- **设置页**：AI 来源的连接配置、模型与对话（思考强度 / 权限）、系统提示词、桌面行为（始终置顶、允许操作电脑、每条消息自动读取屏幕、开机自启动）。
- **数据目录**：Windows 默认 `%APPDATA%\Navi`，Linux 默认 `~/.config/Navi`（遵循 `$XDG_CONFIG_HOME`），均可用环境变量 `DESKTOP_ASSISTANT_DATA_DIR` 覆盖；包含 `config.json`、`conversation.json`、网页账号独立分区和临时截图/日志。Linux 发布包设置 `NAVI_PORTABLE=1` 且可执行文件旁的 `data/` 可写时，使用该便携目录。Android 数据保存在应用私有目录 `files/navi/`（配置、对话、附件沙盒），API Key 用 Android Keystore 加密，卸载应用即清除。
- **彻底退出**：右键托盘图标选“退出 Navi”，或打开设置页点底部“退出 Navi”；没有托盘时直接关闭窗口即退出。
- **卸载**：Windows 的 `Uninstall.exe` 会先结束进程，再清理自启项、快捷方式、`%APPDATA%\Navi`、`%LOCALAPPDATA%\Navi` 及临时目录，只删除解压文件夹不会清除这些数据。Linux 的 deb 用 `sudo apt remove navi`，AppImage 直接删除文件即可；这两种方式不会删除 `~/.config/Navi` 与 `~/.config/autostart/navi.desktop`，需要时手动清理。

## 开发与打包

环境要求：

- **Windows**：Windows 10/11、Node.js 22+、npm。
- **Linux**：x86_64，Ubuntu 22.04+ 或同类发行版、Node.js 22+、npm。打包需要 `dpkg-dev`（`dpkg-shlibdeps`、`dpkg-deb`）；烟测需要 X11 或 `xvfb`、窗口管理器（如 `openbox`）、`xdotool`、`xclip`、`x11-utils`、ImageMagick 与 Tesseract（`tesseract-ocr`、`tesseract-ocr-chi-sim`、`tesseract-ocr-jpn`）。
- **Android**：JDK 17、Android SDK Platform 35 与 Build-Tools 35.0.0（可用 Android Studio 或命令行工具安装）；仓库自带 Gradle Wrapper 8.11.1。无需 Node.js 即可构建 APK，但修改界面或目录源码后需运行 Node 脚本重新生成 `catalog.json`（或直接执行 Gradle，`syncRendererAssets` 会同步 `src/renderer`）。

```powershell
# Windows
npm install          # 安装开发依赖（Electron 45.8.2 等）
npm start            # 开发模式启动
npm test             # 纯 Node 单元测试（图片辅助、输入匹配、网页协议/存储、平台层）
npm run test:images  # 图片发送与网页图片抓取测试
npm run test:e2e     # Electron 端到端回归
npm run test:web     # 网页额度专项测试（全本地模拟）
npm run pack         # 打包到 release\windows\ 并安装到 %LOCALAPPDATA%\Navi
npm run pack:release # 只生成 GitHub 发布包，不覆盖本机安装
npm run install:app  # 仅重新安装已有 release 产物
```

```bash
# Linux
npm install
npm start
npm test                # 纯 Node 单元测试（含平台层 tests/platform-linux.test.js）
npm run test:platform   # 仅平台层单元测试（Windows / Linux 均可运行）
npm run test:linux:e2e  # Linux 桌面烟测（需 X11 或 Xvfb）
npm run pack:linux      # 生成 AppImage 与 deb 到 release/linux/
```

```bash
# Android（在 android/ 目录）
node ../scripts/gen-android-assets.js   # 从 src/lib 目录与提示词重新生成 assets/generated/catalog.json（--check 只校验）
./gradlew :app:testDebugUnitTest        # JVM 单元测试（配置存储、请求构造、工具声明、附件权限、读屏意图等）
./gradlew :app:assembleDebug            # 生成 android/app/build/outputs/apk/debug/app-debug.apk
# 签名 Release：设置环境变量后执行，keystore 与密码不入库
NAVI_KEYSTORE_PATH=/path/navi-release.jks NAVI_KEYSTORE_PASSWORD=... NAVI_KEY_ALIAS=navi ./gradlew :app:assembleRelease
```

- 打包脚本会清理并校验产物，确保不含 `config.json`、`conversation.json`、日志或 API Key，并检查项目 `LICENSE`、`THIRD_PARTY_NOTICES.md`、Electron 许可与 Chromium 许可文件齐全。
- Android 的 `syncRendererAssets` 任务在构建时把 `src/renderer` 复制进 APK 的 `assets/web/`；`scripts/gen-android-assets.js` 从 `src/lib/catalog.js`、`web-search.js` 生成 API 提供方、思考强度、Android 默认提示词与 `web_search` 工具定义，`npm test` 会校验生成物是否与源码同步。CI 配置见 `.github/workflows/android.yml`。
- Linux 烟测无图形会话时：`xvfb-run -a -s "-screen 0 1920x1080x24" npm run test:linux:e2e`；建议同时运行窗口管理器（如 `openbox`），否则活动窗口读取可能为空。CI 配置见 `.github/workflows/linux.yml`。
- `pack:linux` 会下载 `appimagetool` 到 `~/.cache/navi-pack/`（可用 `NAVI_PACK_CACHE`、`NAVI_APPIMAGETOOL` 覆盖），支持 `--deb-only`、`--appimage-only`；deb 的 `Depends` 由 `dpkg-shlibdeps` 按 Electron 二进制实际依赖生成。
- 运行 `npm run test:e2e` 前建议先从托盘退出正在运行的 Navi，避免全局快捷键和命名管道被占用；测试数据写在 `.tmp-test-data/`。
- 项目结构：`src/main.js` 主进程、`src/platform/` 平台层（`windows/`、`linux/`）、`src/renderer/` 界面、`src/lib/` 协议/附件/读屏/自动化模块、`android/` Android 原生宿主（Kotlin + Gradle）、`scripts/` 打包、安装与资源生成脚本、`tests/` 测试。更细的模块说明可直接阅读源码中的中文注释。

## 已知限制

- 目前是单一对话，没有多会话列表；点 `+` 会清空当前对话。
- 网页额度依赖官方网页结构与登录态，DeepSeek / GPT / Claude / Gemini 都需要用本机 Chrome / Edge / Chromium 登录（Linux 支持 Chrome / Chromium / Edge / Brave，可用 `NAVI_EXTERNAL_BROWSER` 指定）；不操作电脑，除 ChatGPT / Gemini 网页自身生图外，仅支持文字与读图 OCR 文字。若官方接口或页面结构变化，可能需要更新对应适配器。
- 没有可访问性控件的自绘/游戏界面会退回截图坐标点击，仍可能因画面变化快或元素太小而点偏。
- Windows：管理员权限窗口（UAC 提权界面）和 Windows 锁屏界面无法被普通权限的 Navi 操作。
- Windows：未做代码签名；部分受限环境可能会提示 SmartScreen 或安全软件警告。
- 托盘图标可能被 Windows 收进 `^` 折叠区，可在“任务栏设置 → 选择哪些图标显示在任务栏上”中开启。
- Linux 版仅支持 X11 / XWayland 会话；原生 Wayland（没有 XWayland）下窗口只做缩放降级，截图、活动窗口读取、全局快捷键、托盘与桌面自动化可能不可用。
- Linux 托盘依赖桌面环境的 StatusNotifierWatcher 支持（如 KDE；GNOME 默认不显示托盘图标），没有托盘时关闭按钮直接退出。
- Linux 桌面自动化首版不接入 AT-SPI 语义树，按窗口截图坐标与键盘操作；画面文字依赖模型读图或系统 Tesseract（需另装 `jpn` 等语言包）。
- Linux 多显示器混合缩放（各屏 DPI 不同）与真实 GNOME / KDE 桌面环境尚未实机验收。
- Android 版已在雷电模拟器 9（Android 9 / API 28）验证首次悬浮窗权限引导、启动提示、设置页跳转、点收起按钮/返回键/回到桌面收起为迷你 Navi 悬浮球、拖动贴边、点击悬浮球在屏幕下方弹出悬浮输入框且原屏幕可见、点收起按钮或按返回键收起为悬浮球、从图标进入全屏、从悬浮框进入设置并返回、输入内容变化时窗口高度调整；真机及其他模拟器上的录屏授权、无障碍节点操作、ML Kit 识别、文件选择、输入法与系统栏适配、Android 13+ 通知权限运行弹窗尚未逐一验证（雷电模拟器 9 的内置输入法无法弹出可见软键盘，软键盘弹出时的悬浮框位置未实测）；读屏只捕获主屏，多屏设备其余屏幕未捕获范围会在上下文里如实说明。
- Android 版仅支持 API 来源，不含本地模型与网页账号额度；对话窗口以底部悬浮输入框形式显示在屏幕下方，上方其余区域仍可见并保持原屏幕，暂不支持把整个对话窗口拖到屏幕其他位置常驻；不支持开机自启动、全局快捷键与托盘；无障碍界面操作依赖系统无障碍服务，属于实验能力，仅通过 GitHub Releases 侧载。
- Android APK 内嵌 ML Kit Text Recognition v2（闭源专有 SDK，随包中文/日文/拉丁模型），不适用项目 MIT 许可；详见 `THIRD_PARTY_NOTICES.md` 与 APK 内 `assets/licenses/`。

## 开源与致谢

- 本项目自有代码采用 [MIT License](LICENSE)。
- 使用开源应用 **Electron 45.8.2** 作为 Windows 与 Linux 运行时，Linux AppImage 内嵌 AppImage runtime（type2-runtime，MIT）；Android 版使用 AndroidX、Kotlin、kotlinx-coroutines、OkHttp（Apache-2.0）与闭源专有的 Google ML Kit Text Recognition v2（仅本地 OCR，受 Google APIs 条款约束）。第三方组件与许可文本见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)：Android 组件与许可全文同时随 APK 打包在 `assets/licenses/`。Navi 与 Electron、Chromium、Node.js、Google 项目不存在隶属、合作或背书关系。
- 参与贡献请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)，安全问题请按 [SECURITY.md](SECURITY.md) 私下报告；也欢迎通过 [Issues](https://github.com/HHZalive/Navi/issues) 反馈问题。