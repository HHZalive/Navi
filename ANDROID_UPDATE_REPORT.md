# Navi Android 更新报告

本文件按版本号累积记录 Android 端更新，新版本写在上方，不覆盖已有版本内容。

## 1.3.15

版本号升至 **1.3.15**（Android `versionCode` 10315）。本次清理 Android 端因来源与权限精简遗留的失效组件，并补齐通知权限申请。

### 修复内容

- 修正主界面选项面板权限行的隐藏逻辑：调整 `quickPermission` 初始化顺序并直接隐藏整行，避免残留空权限下拉框与“设置”按钮。
- Android 13 及以上在首次启动的悬浮窗权限引导结束后申请通知权限，使后台回复完成通知可用。
- 清理读屏截图遗留的 `cacheDir/navi-screen/current-screen.jpg` 写入、`screenshotPath` 字段以及 `file_paths.xml` 中无人使用的 `screen` FileProvider 路径。
- 移除未使用的状态字段 `screenCaptureSupported`、`NaviNotifications.showBackground` / `BACKGROUND_NOTIFICATION_ID` / `cancelBackground` 及对应字符串，清理 `AutomationEngine` 与 `NaviAccessibilityService` 中只写不读的字段。

### 文案与文档

- 更新网络配置注释，改为说明自定义 API 的局域网明文地址放行规则。
- 修正 README、README.en 与 Android CI 触发路径中仍提到本地模型、权限选项及 `web-catalog.js` 的旧说明，并将 Android 下载文件名改为 `Navi-1.3.15-android.apk`。

## 1.3.9

版本号升至 **1.3.9**（Android `versionCode` 10309）。本次恢复 Android 悬浮输入框的透明背景，并修复从全屏模式切换到悬浮输入框后上下滑动时输出卡片重复渲染的问题。

### 修复内容

- 恢复悬浮输入框窗口、页面容器和 WebView 的透明背景，使底部面板的间隙与边缘继续透出背后的原屏幕。
- 在全屏与底部悬浮模式之间切换时重建 Activity 和窗口，并按目标模式先设置窗口位置、尺寸和透明背景再挂载 WebView，避免透明窗口沿用全屏阶段遗留的绘制内容；消息区与舞台保持独立合成层，滚动回看时不再出现重复卡片。
- Android 下载文件名说明更新为 `Navi-1.3.9-android.apk`。

## 1.3.8

版本号升至 **1.3.8**（Android `versionCode` 10308）。本次仅修复 Android 端悬浮输入框上下滑动时输出卡片重复渲染的问题。

### 修复内容

- 悬浮输入框窗口改用不透明黑底，并通过窗口高度只覆盖屏幕下方，上方原屏幕继续可见；移除透明 WebView 与软件绘制层，避免滚动回看时旧像素残留导致卡片标题重复出现。
- 同步调整悬浮输入框模式的页面背景样式，保持不透明底色并恢复默认 WebView 硬件绘制。

## 1.3.7

版本号升至 **1.3.7**（Android `versionCode` 10307）。本次为 Android 端交互与范围精简改动。

### 一、悬浮输入框与渲染

- 透明悬浮输入框模式的 WebView 改用软件绘制（`LAYER_TYPE_SOFTWARE`），并在 Android 样式隐藏权限标签的光标伪元素，修复上下滚动时输出卡片重复绘制与状态栏右侧光标闪烁。
- 底部悬浮输入框不再监听/处理 `ACTION_OUTSIDE`，点击或滑动窗口外的页面不会收起为悬浮球；仍通过收起按钮或返回键收起。
- 悬浮球直径改为基础尺寸的 50%（54dp → 27dp），触摸热区保留 40dp。

### 二、来源与权限精简（仅 Android）

- Android 目录资源改为只包含 API 提供方，移除本地模型、网页反代、权限档位等数据；配置默认版本升至 6，`ConfigStore` 拒绝非 API 来源并忽略旧权限字段，旧配置中的本地/网页来源回退到 DeepSeek。
- 移除访问权限设置区块与主界面快捷权限项；能否操作手机只由“允许操作手机（实验功能）”开关（`computerControl`）与无障碍服务连接状态决定，`web_search` 仍不受该开关限制。
- 移除限制区域文件夹选择与 SAF 目录树授权逻辑；附件只接受通过系统文件选择器导入应用沙盒的文件，原生层不再读取系统文件目录。
- 删除 Android 端的本地模型推理参数、`LocalOptions`、本地请求载荷与网页账号错误分支；Android 默认系统提示词改为 Android 版本，桌面版默认提示词按旧值迁移。

### 三、文案与测试

- 设置页、主界面欢迎卡、无障碍服务说明与 README 中原本面向桌面端的权限、本地模型、托盘、快捷键、拖拽等措辞改为 Android 端对应说明。
- 更新 `ConfigStoreTest`、`OpenAiClientTest`、`WebSearchAndTextTest`、`AndroidBridgeGuardsTest`，覆盖仅 API 来源、旧权限字段丢弃、沙盒附件校验与操作开关矩阵。

## 1.3.6

版本号升至 **1.3.6**（Android `versionCode` 10306）。本次按 Android 端代码审查结果修复 WebView 桥接通信与工具权限耦合等问题，补充桥接与权限矩阵测试。

### 一、WebView 消息桥修复

- `src/renderer/navi-bridge.js` 绑定 `NaviHost.onmessage` 接收 `JavaScriptReplyProxy.postMessage` 回包（此前只定义了全局回调函数而未被触发，导致 `getState()`、`getSettings()` 等异步请求一直挂起）；原生 `replyProxy.postMessage` 失败改为记录 `Log.w` 日志。
- 异步调用增加 60 秒超时清理，超时或 `postMessage` 抛错后从 `pending` 移除并拒绝 Promise。
- `closeSettings` 按 `settings.html` 匹配并关闭所属 `SettingsActivity`，不再因页名不匹配失效且误报成功。
- 同名附件改为按文件名存路径队列，`getPathForFile` 依序消费并在取完后清空，原生选择回传改为 `[{name, path}]` 数组，避免同批同名覆盖与跨轮残留。

### 二、联网搜索与操作电脑权限解耦

- `AndroidTools` 拆分为 `desktopAllowed(permission, computerControl)` 与三参 `build(webSearchTool, desktopAllowed, automationAvailable)`：非“完全开放”或关闭“操作电脑”时仍声明 `web_search` 工具，仅在有权限且开启“操作电脑”时下发 `desktop_*` 工具；系统提示词中的工具列表同步调整。
- 对话工具执行循环新增 `allowDesktopTools` 守卫：模型凭历史输出 `desktop_*` 调用但当前权限不允许时直接拒绝执行。

### 三、权限、超时与稳定性修复

- SAF 目录包含判断抽出 `isDocumentIdUnderTree`：卷根目录（如 `primary:`）按前缀匹配，普通目录按 `treeId + "/"` 边界匹配，避免限制区域选根目录时误拒合法文件。
- 切到 `restricted` 且 `allowedDirectory` 为 `content://` 时，`saveSettings` / `updateOptions` 在原生侧核对 `persistedUriPermissions` 持久读取授权，失效则提示重新选择。
- 流式请求读超时从无限等待改为 90 秒读空闲超时，避免上游响应头后永久挂起；用户取消仍由 `call.cancel()` 处理。
- 无障碍界面观察在最多 900 节点之外增加 150ms 扫描时间预算，减少主线程卡顿。

### 四、测试与 CI

- 新增 `tests/android-bridge.test.js`（mock `NaviHost` 按 `onmessage({data})` 契约回包，覆盖正常解析、错误拒绝、未知 id 与脏数据、超时清理、同名文件队列、桌面无 `NaviHost` 时不生效），加入 `npm test` 与 `android.yml` CI 步骤。
- JVM 测试新增 `AndroidBridgeGuardsTest`，并在 `WebSearchAndTextTest` 中补充权限 ×“操作电脑”开关的工具矩阵断言。

## 1.3.4

版本号升至 **1.3.4**。本次只改 Android 版：缩小悬浮球并改用 Navi 图标；点悬浮球不再进入全屏黑底页面，改为在屏幕下方弹出悬浮输入框，上方保留原来的屏幕。

### 一、悬浮球缩小与图标替换

- 悬浮球直径缩小 75%（54dp → 13.5dp，约 40px），保留 28dp 透明触摸热区、左右贴边与上下拖动并记住位置。
- 悬浮球图标由 `>_` 改为 Navi 的 N+A 字标（新增矢量 `ic_navi_mark.xml`，与 `src/renderer/logos/navi-mark.svg` 同路径），黑底白描边白字标。

### 二、点悬浮球改为底部悬浮输入框

- 从悬浮球进入时 `MainActivity` 使用透明窗口并缩到屏幕下方，背景透明、允许触摸穿透到上方区域；WebView 加载 `index.html?overlay=1`，只显示底部输入框和消息区，上方原屏幕保持可见。
- 悬浮窗口高度按页面内容高度动态调整：输入框增高、消息区出现或设置面板展开时向上扩展。
- 点悬浮框外区域、按返回键或回到桌面时收起为悬浮球；从应用图标进入仍为全屏对话页；从底部悬浮框打开设置并返回后保持底部悬浮输入框。
- 新增 Android overlay 样式与 `navi-bridge.js` 的 overlay 模式切换，原生 `resizeWindow` 改为同步调整悬浮窗口高度。

### 三、版本、文档与构建

- 版本号 `1.3.3` → `1.3.4`，同步 `package.json`、`package-lock.json`、`android/app/build.gradle.kts`（versionCode 10304）；1.3.3 报告归档至 `docs/UPDATE_REPORT-1.3.3.md`。
- 更新 README、README.en 的 Android 说明与新 APK 文件名 `Navi-1.3.4-android.apk`。
- 在雷电模拟器 9（Android 9 / API 28）验证：全屏启动、返回键/Home 收起为迷你 Navi 悬浮球、点球显示底部悬浮输入框且上方原屏幕可见、点框外或返回键收起为悬浮球、从图标重新进入全屏、从悬浮输入框打开设置并返回、输入内容变化时窗口高度调整。雷电模拟器 9 的内置输入法无法弹出可见软键盘，软键盘与系统栏适配未实测；真机及其他模拟器的输入法、系统栏、录屏授权、无障碍、文件选择等仍未逐一验证。

## 1.3.3

版本号升至 **1.3.3**。本次只改 Android 版：收起 Navi 后显示桌面悬浮球，并补充首次打开时的就绪提示。

### 一、收起为悬浮球

- 新增 `FloatingBallService` 前台服务：点底部收起按钮、按返回键或回到桌面时，在屏幕边缘显示圆形悬浮球；悬浮球可上下拖动，松手后自动贴到左侧或右侧边缘并记住上次高度。
- 点击悬浮球把 `MainActivity` 带回前台并恢复原 WebView 对话，同时移除悬浮球。
- 新增 `SYSTEM_ALERT_WINDOW` 权限：首次启动弹窗引导开启“显示在其他应用的上层”，拒绝后再次收起时也会提示；授权返回后自动完成收起。
- 从应用内打开设置页或系统文件选择器时不触发悬浮球；设置页“退出 Navi”会一并停止悬浮球服务。

### 二、Android 启动提示

- Android 端无消息时在输入框上方显示“已就绪”提示卡，说明如何开始对话与收起为悬浮球，避免全屏黑底只显示输入框时像未加载。

### 三、版本、文档与构建

- 版本号 `1.3.2` → `1.3.3`，同步 `package.json`、`package-lock.json`、`android/app/build.gradle.kts`（versionCode 10303）；1.3.2 报告归档至 `docs/UPDATE_REPORT-1.3.2.md`。
- 更新 README、README.en 的 Android 说明、悬浮窗权限前提与已知限制；新增 `Navi-1.3.3-android.apk` 下载文件名。
- `npm test` 与 Android JVM 单元测试通过；在雷电模拟器 9（Android 9 / API 28）验证首次悬浮窗权限引导、启动提示、设置页跳转、点收起按钮/返回键/回到桌面收起为悬浮球、拖动贴边与点击悬浮球回到原对话。


## 1.3.0

版本号升至 **1.3.0**。本次新增 Android 手机版（Android 8.0 及以上）：界面继续复用 `src/renderer`，原生宿主用 Kotlin 实现配置存储、模型请求、附件读取、按需读屏、本地 OCR 与无障碍界面操作；Windows / Linux / Android 共用同一版本号。Android 首版只支持 API 与本地模型，不含网页账号额度。

### 一、Android 应用（新增 `android/`）

- **工程与构建**：Gradle 8.11.1 Wrapper、AGP 8.7.3、Kotlin 2.0.21；`applicationId` 为 `com.navi.assistant`，minSdk 26、targetSdk 35、versionCode 10300、versionName 1.3.0。`android/app/build.gradle.kts` 的 `syncRendererAssets` 在构建时把 `src/renderer` 同步进 APK 的 `assets/web/`，仓库里不保留第二份前端副本；release 签名只在设置 `NAVI_KEYSTORE_PATH` 等环境变量时启用，密钥文件不入库。
- **界面复用与桥接**：新增 `src/renderer/navi-bridge.js`，在 WebView 内提供与桌面 `window.desktopAPI` 同名的 29 个方法，经 `WebViewCompat` 的 `NaviHost` 消息桥往返，并增加打开系统无障碍设置的 Android 专用方法；`app.js`、`settings.js` 用 `window.__NAVI_ANDROID__` 门控 Android 行为，桌面版行为不变。页面由 `WebViewAssetLoader` 以 `https://appassets.androidplatform.net` 从 APK 资产提供，CSP `connect-src 'none'` 保持不变，网络、文件与密钥都留在原生层。
- **配置与密钥**：`ConfigStore` 对齐桌面配置结构（version 5；`config.json`、`conversation.json` 原子写入；保留最近 40 条消息；上次退出时的 `pending` 消息标记为中断并保留已生成内容）。API Key 使用 Android Keystore AES-256-GCM 加密保存（`ks1:` 前缀），不返回给页面，只接受本机 Keystore 密文；来源为网页账号时回落到 DeepSeek，Android 设置页明确提示首版不支持网页账号额度。
- **模型请求**：`OpenAiClient` 移植桌面 `src/lib/openai.js` 的请求体与错误文案（各来源思考参数、本地模型参数与自定义请求 JSON、上下文裁剪、流式 SSE 与工具调用增量合并、HTTP 错误中文提示）；`Net` 拦截器只允许本机或局域网地址使用明文 `http://`；流式请求同步阻塞读取并通过 `Call.cancel()` 立即中断。
- **对话与工具**：`ChatEngine` 负责权限校验、按需读屏、附件注入、系统提示词附加 Android 运行说明、流式实时更新与周期落盘、工具循环（最多 12 步 / 24 次调用）、模型不支持工具或图片时自动降级重试。Android 首版只向模型声明实际实现的工具：`web_search` 与无障碍界面操作子集（`desktop_observe`、`desktop_windows`、`desktop_invoke`、`desktop_set_value`、`desktop_type`、`desktop_click`、`desktop_scroll`、`desktop_launch`、`desktop_wait`），不声明 `desktop_screenshot` 等未实现工具。
- **附件与 OCR**：系统文件选择器（SAF）选中文件后由原生层复制到应用私有沙盒并登记索引（7 天过期）。`AttachmentHandler` 在原生层强制执行权限三档：仅限聊天禁止附件；限制区域只接受从已授权目录树中选中的文件；完全开放接受选择器选中的文件。文本按 BOM / UTF-8 / UTF-16 / GB18030 解码，单文件 18000 字、整轮 36000 字；图片压缩后随消息发送，同时用 ML Kit 本地 OCR（中文、日文、拉丁三个随包模型并行识别并取最全结果）生成文字块，供不支持图片的模型使用。
- **按需读屏**：MediaProjection 前台服务每次读取都弹系统录屏授权，只捕获主屏，并如实记录设备检测到的屏幕数与未捕获范围；截图与本地 OCR 文本组成 `[当前屏幕上下文]`。显式读屏请求被拒绝时本条消息不发送；自动读取被拒绝或失败时不带屏幕继续。
- **无障碍界面操作（实验版）**：`NaviAccessibilityService` 与 `AutomationEngine` 读取活动窗口节点（上限 160 个元素、扫描 900 个节点、深度 40），隐藏密码框内容，支持语义点击、填写后读回校验、追加输入、坐标点击、滚动、启动应用与等待，动作后自动重新观察。无障碍未开启时设置页显示状态与“打开系统无障碍设置”按钮，且不向模型声明 `desktop_*` 工具。该实验能力只通过 GitHub Releases 侧载，不上架应用商店。
- **系统集成**：`MainActivity`、`SettingsActivity` 全屏 WebView，处理 edge-to-edge 系统栏与输入法 Insets，返回键将应用移到后台；后台完成或失败时发通知提醒（Android 13+ 需通知权限）；支持保存图片到相册、复制文本、外部浏览器打开链接、选择文件夹（`ACTION_OPEN_DOCUMENT_TREE` 并持久化读权限）；“退出 Navi”停止服务并结束进程。
- **第三方许可**：APK 的 `assets/licenses/` 内置 `NOTICE.md`、`Apache-2.0.txt`、`MLKit-NOTICE.txt`；`THIRD_PARTY_NOTICES.md` 新增 Android 组件章节，说明 ML Kit 为闭源专有 SDK。

### 二、Android 网页额度评估

- 新增 `docs/ANDROID_WEB_QUOTA_FEASIBILITY.md`：Google 登录禁止嵌入 WebView，Custom Tabs 与系统浏览器不向应用共享 Cookie，无法在不绕过验证码、不读取其他应用 Cookie 的前提下移植桌面网页额度；Android 首版不包含网页账号额度，只保留 API 与本地模型。

### 三、版本与构建

- 版本号 `1.2.0` → `1.3.0`，同步 `package.json`、`package-lock.json`、`android/app/build.gradle.kts`；1.2.0 更新报告归档到 `docs/UPDATE_REPORT-1.2.0.md`。
- 新增 `scripts/gen-android-assets.js`：从 `src/lib/catalog.js`、`src/lib/web-catalog.js`、`src/lib/web-search.js` 生成 `android/app/src/main/assets/generated/catalog.json`；`npm test` 增加 `--check` 校验生成物与源码一致。
- 新增 `.github/workflows/android.yml`：JDK 17、Android SDK 35，执行生成物校验、JVM 单元测试与 Debug APK 构建；提供签名 Secrets 时同时构建签名 Release APK。
- `node scripts/gen-android-assets.js --check` 通过；`npm test` 通过；Android JVM 单元测试 25 项全部通过。
- Gradle 构建：`:app:assembleDebug` 与 `:app:assembleRelease` 成功；release APK 通过 `apksigner verify`（APK Signature Scheme v2，单签名者 CN=Navi），包名 `com.navi.assistant`、versionCode 10300、versionName 1.3.0，产物为 `Navi-1.3.0-android.apk`（47,816,639 字节，sha256 `c149fe8a434a2ac5efade69442b3b01902729824c4c3806aa6d3bddbca74cdbf`）。
- 未在真机或模拟器验证：录屏授权弹窗、无障碍节点操作、ML Kit 识别、SAF 文件选择、输入法与系统栏适配仅通过编译、静态检查与 JVM 单测验证。
