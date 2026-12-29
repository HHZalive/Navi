[中文](README.md) | [English](README.en.md)

# Navi — 桌面助手

仿了《Lain》里 Navi 的风格做了一个桌面助手，基本能进行对电脑的操作；如果觉得不错，欢迎留一个星。

![Navi 主界面](docs/01-pill.png)

界面采用复古终端风格，设置页顶部可切换 **CMD 黑白（默认）** 与 **DOS 蓝** 两种主题，保存后主窗口同步生效。预览：[CMD 黑白](docs/themes/cmd-main.png) · [DOS 蓝](docs/themes/dos-main.png)。图标是 N 与 A 共用主斜边的极细线条连体字标；API 与网页反代使用各 AI 公司的官方标志。

## 主要功能

- **三类 AI 来源**：API 云端、本地模型、网页账号额度，统一在一个输入框里使用。
- **默认按需读屏**：普通聊天不截屏；要求“看看当前屏幕 / 刚才的窗口 / 这个软件”时读取并截取所有显示器的完整虚拟桌面。
- **图片与文件**：拖入、选择或直接说出文件名，即可读取图片、文本、代码、Markdown 及多种办公文档。
- **GPT 生图**：使用 ChatGPT 网页账号时可直接生图并显示在对话中（Gemini 网页同理）。
- **桌面自动化**：在“完全开放”权限下开启“允许操作电脑”，可指挥 Navi 操作记事本、浏览器、安装程序等窗口。
- **托盘与全局快捷键**：有托盘时关闭仅隐藏到托盘；`Ctrl + Alt + J` 或 `Ctrl + Alt + Space` 随时呼出 / 收起。
- **Android 手机版**：WebView 复用同一套界面，仅支持 API 来源、按需读屏、附件与本地 OCR、实验版无障碍界面操作；收起为桌面边缘悬浮球，点击后在屏幕下方弹出透明悬浮输入框。

## 下载与启动

从 [GitHub Releases](https://github.com/HHZalive/Navi/releases) 下载对应平台的发布包。

### Windows

下载 `Navi-1.3.23-win32-x64.zip` 并解压：

1. 双击根目录的 `Navi.exe` 启动（会自动转交给 `%LOCALAPPDATA%\Navi\` 下的安装副本）。
2. 首次使用点右侧齿轮打开设置，选择 AI 来源并填写配置，点“测试连接”后“保存并应用”。
3. 卸载运行 `Uninstall.exe`，静默卸载使用 `Uninstall.exe --silent`。

本版本未做代码签名，首次运行若出现 Windows SmartScreen 提示，点“更多信息 → 仍要运行”即可。发布包不包含 API Key、本机配置、Cookie 或对话记录。

### Linux

下载 `Navi-1.3.23-linux-x64.deb`（x86_64，X11 / XWayland）：

```bash
sudo apt install ./Navi-1.3.23-linux-x64.deb
```

可选依赖可用 `sudo apt install tesseract-ocr tesseract-ocr-chi-sim tesseract-ocr-jpn xdotool xclip x11-utils imagemagick` 一次装齐。平台差异、依赖说明与卸载方式见 [docs/PLATFORM.md](docs/PLATFORM.md)。

### Android

下载 `Navi-1.3.15-android.apk`（Android 8.0 及以上，约 46 MB）传到手机，允许“安装未知应用”后点击安装。支持范围、权限前提与已知限制见 [docs/PLATFORM.md](docs/PLATFORM.md)。

## AI 来源

| 类别 | 包含内容 | 说明 |
| --- | --- | --- |
| **API** | DeepSeek、智谱 GLM、Kimi、GPT、Gemini、Claude、通义千问 Qwen、MiniMax、自定义 API | 填自己的 Base URL、模型和 API Key；自定义 API 可连接任意 OpenAI 兼容地址，Key 可选；Key 用系统密钥加密后只保存在本机 |
| **本地模型** | llama.cpp、Ollama、LM Studio、vLLM、SGLang、KoboldCpp、LocalAI、Text Generation WebUI、Jan、自定义 OpenAI 兼容服务 | 可调上下文长度、最大输出、温度、Top P、是否发送思考参数和自定义请求 JSON |
| **网页** | DeepSeek、ChatGPT、Claude、Gemini 网页账号 | 登录自己的网页账号，由本机回环反代使用网页额度；不需要 API Key，不发送工具定义；支持文字、读图 OCR 文字，账号支持时 ChatGPT / Gemini 网页可在 Navi 内直接生图 |

“思考强度”统一提供 **关闭 / 低 / 中 / 高**，按不同来源和模型自动映射成对应参数。模型输入框支持从当前来源拉取模型列表，也可以手动填写模型名。

## 权限与安全

| 权限 | 能做什么 | 不能做什么 |
| --- | --- | --- |
| **完全开放（默认）** | 访问整台电脑；按需读屏；开启“允许操作电脑”后使用桌面自动化 | — |
| **限制区域** | 只读取指定文件夹及其子文件夹内的文件 | 不读屏、不操作电脑，区域外文件会被拒绝 |
| **仅限聊天** | 纯文字对话 | 不读本地文件、不读屏、不调用桌面工具 |

- **屏幕读取默认关闭**：只有消息明确要求看屏幕、当前页面、桌面或某个窗口时才触发；截图和页面正文只随当次请求发送，不写入对话记录。
- **文件名自动定位**：完整文件名、带扩展名或完整路径可直接定位；只写不带扩展名的文件名主体时，需要附近有明确“读取 / 看看 / 分析 / 打开”等意图。自动匹配默认排除 `.lnk`、`.exe`、`.bat`、`.cmd` 等快捷方式和程序文件，这类文件可手动拖入。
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

- 以窗口为单位观察：Windows UI Automation 读取控件列表与当前值并附带窗口截图；优先调用语义控件，没有可访问性控件时才按截图坐标点击。
- 同一轮回复最多连续执行 8 个桌面动作，整批结束后统一截图观察；观察、截图、列窗口、启动或切换窗口会结束当前批次，失败后本批剩余动作跳过。
- 操控期间输入/输出框保持显示且鼠标穿透；Windows 下移动、点击、拖拽和滚动会先平滑移动光标到目标位置再执行。
- 每批操作后自动重新观察；最多 60 步 / 240 次工具调用，可随时点停止。删除、覆盖、提交表单、付款等不可逆操作前，默认提示词要求先确认。

### 文件与图片

- 图片压缩到最长边 1600px 后随消息发送；模型不支持图片时自动降级为纯文字重试。
- **发送图片**：开启“允许操作电脑”且模型支持工具调用时，模型可用 `navi_send_image` 把本机图片直接显示在对话中，单条回复最多 4 张；ChatGPT / Gemini 网页自身生成的图片由客户端自动抓取附在回复里。
- 文本类文件按 UTF-8 / UTF-16 / GBK 自动解码；单文件最多 18000 字、整轮最多 36000 字，超出会截断。
- 支持直接提取文字的格式：Word（`.docx` / `.docm`）、Excel（`.xlsx` / `.xlsm`）、PowerPoint（`.pptx` / `.pptm`）、OpenDocument（`.odt` / `.ods` / `.odp`）、`.rtf` 与文字版 `.pdf`，同样受字数上限约束；旧版 `.doc` / `.xls` / `.ppt` 需另存为新格式。其他二进制文件只读取名称、路径、类型和大小；扫描版 PDF 需先转为图片或文本。

## 设置与数据

- **设置页**：AI 来源连接配置、模型与对话（思考强度 / 权限）、系统提示词、桌面行为（始终置顶、允许操作电脑、每条消息自动读取屏幕、开机自启动）。
- **数据目录**：Windows 默认 `%APPDATA%\Navi`，Linux 默认 `~/.config/Navi`（遵循 `$XDG_CONFIG_HOME`），均可用 `DESKTOP_ASSISTANT_DATA_DIR` 覆盖；包含配置、对话、网页账号独立分区和临时截图/日志。Linux 发布包设置 `NAVI_PORTABLE=1` 且可执行文件旁的 `data/` 可写时使用便携目录。Android 数据保存在应用私有目录 `files/navi/`，API Key 用 Android Keystore 加密，卸载即清除。
- **退出与卸载**：右键托盘图标选“退出 Navi”或设置页底部点“退出 Navi”；没有托盘时关闭窗口即退出。Windows 卸载由 `Uninstall.exe` 清理自启项、快捷方式、数据目录及临时目录；Linux 卸载方式见 [docs/PLATFORM.md](docs/PLATFORM.md)。

## 已知限制

- 目前是单一对话，没有多会话列表；点 `+` 会清空当前对话。
- 网页额度依赖官方网页结构与登录态，DeepSeek / GPT / Claude / Gemini 都需要用本机 Chrome / Edge / Chromium 登录；不操作电脑，除 ChatGPT / Gemini 网页自身生图外仅支持文字与读图 OCR 文字，官方接口或页面结构变化时可能需要更新适配器。
- 没有可访问性控件的自绘/游戏界面会退回截图坐标点击，仍可能因画面变化快或元素太小而点偏。
- Windows、Linux、Android 各平台的实现差异、验证范围与限制见 [docs/PLATFORM.md](docs/PLATFORM.md)。

## 开发与文档

环境要求、构建打包命令、测试说明与项目结构见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。参与贡献请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)，安全问题请按 [SECURITY.md](SECURITY.md) 私下报告；也欢迎通过 [Issues](https://github.com/HHZalive/Navi/issues) 反馈问题。

## 开源与致谢

- 本项目自有代码采用 [MIT License](LICENSE)。
- 使用开源应用 **Electron 45.8.2** 作为 Windows 与 Linux 运行时，Linux AppImage 内嵌 AppImage runtime（type2-runtime，MIT）；Android 版使用 AndroidX、Kotlin、kotlinx-coroutines、OkHttp（Apache-2.0）与闭源专有的 Google ML Kit Text Recognition v2（仅本地 OCR，受 Google APIs 条款约束）。第三方组件与许可文本见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，Android 组件与许可全文同时随 APK 打包在 `assets/licenses/`。Navi 与 Electron、Chromium、Node.js、Google 项目不存在隶属、合作或背书关系。