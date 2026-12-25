# Navi 1.3.0 更新报告

版本号升至 **1.3.0**。本次新增 Android 手机版（Android 8.0 及以上）：界面继续复用 `src/renderer`，原生宿主用 Kotlin 实现配置存储、模型请求、附件读取、按需读屏、本地 OCR 与无障碍界面操作；Windows / Linux / Android 共用同一版本号。Android 首版只支持 API 与本地模型，不含网页账号额度。

## 一、Android 应用（新增 `android/`）

- **工程与构建**：Gradle 8.11.1 Wrapper、AGP 8.7.3、Kotlin 2.0.21；`applicationId` 为 `com.navi.assistant`，minSdk 26、targetSdk 35、versionCode 10300、versionName 1.3.0。`android/app/build.gradle.kts` 的 `syncRendererAssets` 在构建时把 `src/renderer` 同步进 APK 的 `assets/web/`，仓库里不保留第二份前端副本；release 签名只在设置 `NAVI_KEYSTORE_PATH` 等环境变量时启用，密钥文件不入库。
- **界面复用与桥接**：新增 `src/renderer/navi-bridge.js`，在 WebView 内提供与桌面 `window.desktopAPI` 同名的 29 个方法，经 `WebViewCompat` 的 `NaviHost` 消息桥往返，并增加打开系统无障碍设置的 Android 专用方法；`app.js`、`settings.js` 用 `window.__NAVI_ANDROID__` 门控 Android 行为（回车换行、隐藏窗口置顶与开机自启选项、网页账号不可用提示、明文 HTTP 警告、限制区域选择文件夹等），桌面版行为不变。页面由 `WebViewAssetLoader` 以 `https://appassets.androidplatform.net` 从 APK 资产提供，CSP `connect-src 'none'` 保持不变，网络、文件与密钥都留在原生层。
- **配置与密钥**：`ConfigStore` 对齐桌面配置结构（version 5；`config.json`、`conversation.json` 原子写入；保留最近 40 条消息；上次退出时的 `pending` 消息标记为中断并保留已生成内容）。API Key 使用 Android Keystore AES-256-GCM 加密保存（`ks1:` 前缀），不返回给页面，只接受本机 Keystore 密文；来源为网页账号时回落到 DeepSeek，Android 设置页明确提示首版不支持网页账号额度。
- **模型请求**：`OpenAiClient` 移植桌面 `src/lib/openai.js` 的请求体与错误文案（各来源思考参数、本地模型参数与自定义请求 JSON、上下文裁剪、流式 SSE 与工具调用增量合并、HTTP 错误中文提示）；`Net` 拦截器只允许本机或局域网地址使用明文 `http://`；流式请求同步阻塞读取并通过 `Call.cancel()` 立即中断。
- **对话与工具**：`ChatEngine` 负责权限校验、按需读屏、附件注入、系统提示词附加 Android 运行说明、流式实时更新与周期落盘、工具循环（最多 12 步 / 24 次调用）、模型不支持工具或图片时自动降级重试。Android 首版只向模型声明实际实现的工具：`web_search` 与无障碍界面操作子集（`desktop_observe`、`desktop_windows`、`desktop_invoke`、`desktop_set_value`、`desktop_type`、`desktop_click`、`desktop_scroll`、`desktop_launch`、`desktop_wait`），不声明 `desktop_screenshot` 等未实现工具。
- **附件与 OCR**：系统文件选择器（SAF）选中文件后由原生层复制到应用私有沙盒并登记索引（7 天过期）。`AttachmentHandler` 在原生层强制执行权限三档：仅限聊天禁止附件；限制区域只接受从已授权目录树中选中的文件；完全开放接受选择器选中的文件。文本按 BOM / UTF-8 / UTF-16 / GB18030 解码，单文件 18000 字、整轮 36000 字；图片压缩后随消息发送，同时用 ML Kit 本地 OCR（中文、日文、拉丁三个随包模型并行识别并取最全结果）生成文字块，供不支持图片的模型使用。
- **按需读屏**：MediaProjection 前台服务每次读取都弹系统录屏授权，只捕获主屏，并如实记录设备检测到的屏幕数与未捕获范围；截图与本地 OCR 文本组成 `[当前屏幕上下文]`。显式读屏请求被拒绝时本条消息不发送；自动读取被拒绝或失败时不带屏幕继续。
- **无障碍界面操作（实验版）**：`NaviAccessibilityService` 与 `AutomationEngine` 读取活动窗口节点（上限 160 个元素、扫描 900 个节点、深度 40），隐藏密码框内容，支持语义点击、填写后读回校验、追加输入、坐标点击、滚动、启动应用与等待，动作后自动重新观察。无障碍未开启时设置页显示状态与“打开系统无障碍设置”按钮，且不向模型声明 `desktop_*` 工具。该实验能力只通过 GitHub Releases 侧载，不上架应用商店。
- **系统集成**：`MainActivity`、`SettingsActivity` 全屏 WebView，处理 edge-to-edge 系统栏与输入法 Insets，返回键将应用移到后台；后台完成或失败时发通知提醒（Android 13+ 需通知权限）；支持保存图片到相册、复制文本、外部浏览器打开链接、选择文件夹（`ACTION_OPEN_DOCUMENT_TREE` 并持久化读权限）；“退出 Navi”停止服务并结束进程。
- **第三方许可**：APK 的 `assets/licenses/` 内置 `NOTICE.md`、`Apache-2.0.txt`、`MLKit-NOTICE.txt`；`THIRD_PARTY_NOTICES.md` 新增 Android 组件章节，说明 ML Kit 为闭源专有 SDK。

## 二、Android 网页额度评估

- 新增 `docs/ANDROID_WEB_QUOTA_FEASIBILITY.md`：Google 登录禁止嵌入 WebView，Custom Tabs 与系统浏览器不向应用共享 Cookie，无法在不绕过验证码、不读取其他应用 Cookie 的前提下移植桌面网页额度；Android 首版不包含网页账号额度，只保留 API 与本地模型。

## 三、版本、文档与 CI

- 版本号 `1.2.0` → `1.3.0`，同步 `package.json`、`package-lock.json`、`android/app/build.gradle.kts`；1.2.0 更新报告归档到 `docs/UPDATE_REPORT-1.2.0.md`。
- 新增 `scripts/gen-android-assets.js`：从 `src/lib/catalog.js`、`web-catalog.js`、`web-search.js` 生成 `android/app/src/main/assets/generated/catalog.json`（提供方、本地渠道、思考强度、权限选项、默认与历史提示词、网页厂商、`web_search` 工具定义）；`npm test` 增加 `--check` 校验生成物与源码一致。
- 新增 `.github/workflows/android.yml`：JDK 17、Android SDK 35，执行生成物校验、JVM 单元测试与 Debug APK 构建；提供签名 Secrets 时同时构建签名 Release APK。
- `.gitignore` 增加 Gradle 构建目录、`local.properties`、`*.jks`、`*.keystore` 等忽略项；README 与 README.en.md 增加 Android 下载安装、能力与权限差异、开发构建说明；`THIRD_PARTY_NOTICES.md` 增加 Android 组件声明。
- 桌面打包调整：`scripts/pack.js` 与 `scripts/pack-linux.js` 的忽略列表加入 `android/`，避免把 Android 源码与 Gradle 构建产物打进 Windows / Linux 安装包；Windows 发布压缩包只收录 Windows 分发文件，不再把 `release/` 下的 Linux / Android 产物卷入压缩包。

## 四、构建与验证

- Android JVM 单元测试 25 项全部通过（`ConfigStoreTest` 10 项、`OpenAiClientTest` 8 项、`WebSearchAndTextTest` 7 项），覆盖默认配置与迁移、密钥加密与不泄露、设置校验、会话中断恢复与 40 条裁剪、思考参数与本地模型请求体、消息裁剪、工具调用合并、HTTP 错误文案、天气查询识别、HTML 解码、文本编码识别、附件沙盒与三档权限、读屏意图判断、工具声明子集。
- `node scripts/gen-android-assets.js --check` 通过；`npm test` 通过。
- Gradle 构建：`:app:assembleDebug` 与 `:app:assembleRelease` 成功；release APK 通过 `apksigner verify`（APK Signature Scheme v2，单签名者 CN=Navi），包名 `com.navi.assistant`、versionCode 10300、versionName 1.3.0，产物为 `release/Navi-1.3.0-android.apk`（47,816,639 字节，sha256 `c149fe8a434a2ac5efade69442b3b01902729824c4c3806aa6d3bddbca74cdbf`，内含 `assets/web/` 19 个前端文件、`assets/generated/catalog.json`、`assets/licenses/` 与 ML Kit 中文/日文 OCR 原生库）。
- 三端 1.3.0 产物已放入 `release/`：`Navi-1.3.0-win32-x64.zip`（159,199,474 字节，sha256 `664b9a65d4d909c3be88ad5f354f583f27b975e4f868e8c86136502529680eaf`）、`Navi-1.3.0-linux-x64.AppImage`（116,861,432 字节，sha256 `cd553ed98043dd6e7b85f19a6ad5e9b7c1617896385ca382fefedbe18198913b`）、`Navi-1.3.0-linux-x64.deb`（98,822,638 字节，sha256 `06b68384fb2ef6e55c86c8493af577a9b1fc1674d6e01abd45d50848a1d8220f`）；Windows 与 Linux 打包校验通过，包内 `app.asar` 不含 `android/` 目录。
- 未在真机或模拟器验证：云主机没有 Android 设备，录屏授权弹窗、无障碍节点操作、ML Kit 识别、SAF 文件选择、输入法与系统栏适配仅通过编译、静态检查与 JVM 单测验证。