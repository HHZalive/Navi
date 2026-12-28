# Navi 桌面端更新报告

本文件按版本号累积记录 Windows / Linux 桌面端更新，新版本写在上方，不覆盖已有版本内容。

## 1.3.20

版本号升至 **1.3.20**。本次修复 Linux 桌面自动化在终端中输入中文无法正确粘贴的问题，并移除底部权限标签右侧闪烁的装饰光标。

### 一、Linux 终端文字输入

- `src/platform/linux/automation.js` 的 `type()` 根据目标窗口的进程名与 WM_CLASS 选择粘贴快捷键：普通应用使用 `Ctrl+V`，GNOME Terminal、Konsole、Xfce Terminal 等终端使用 `Ctrl+Shift+V`，xterm、urxvt 等使用 `Shift+Insert`；修复终端把 `Ctrl+V` 当作 quoted-insert、导致文字未输入或吞掉后续按键的问题。
- 缺少 `xclip` 或写入剪贴板失败时，中文等非 ASCII 文本不再退回 `xdotool type` 逐键输入，改为返回明确的安装或剪贴板错误，避免按键经过 IBus 预编辑造成丢字、重复或截断；仅 ASCII 文本保留逐键兜底。
- 剪贴板粘贴后的等待时间由 250ms 调整为 450ms，并完整恢复原有剪贴板内容（包括原本为空的剪贴板）。

### 二、界面

- `src/renderer/styles.css` 移除底部权限标签 `.provider-permission` 右侧的 `::after` 闪烁装饰光标及其 `cursor-blink` 动画。

### 三、测试

- `tests/platform-linux.test.js` 增加终端窗口识别、粘贴快捷键选择与非 ASCII 文本兜底判断测试；`npm test` 全部通过；Linux 端已完成实测；已重新生成 `release/windows/Navi-1.3.20-win32-x64.zip` 并覆盖安装本机 Navi。

---

## 1.3.19

版本号升至 **1.3.19**。本次优化桌面操控的响应速度与批量执行，修复高 DPI 窗口截图偏移，并修复 Windows / Linux 桌面自动化审查中的控件编号、窗口焦点、坐标体系、截图、输入注入、结果校验与打包重编问题。响应速度与防重复盲点的控制链思路参考 QwenDive（https://github.com/SSS-Sunshine/QwenDive）。

### 一、桌面操控响应速度优化

- `src/lib/NaviNative.cs` 重编 `NaviNative.dll`：平滑移动改为 34–110ms、5–12 步缓出曲线，点击、双击、拖拽、滚动和组合键的按压力度与间隔缩短；拖拽默认时长由 520ms 降到 360ms。
- `src/lib/automation-helper.ps1` 的 `Focus-TargetWindow` 在目标窗口已处于前台时直接返回，不再重复聚焦等待；最小化窗口恢复等待由 250ms 降到 150ms。
- `src/lib/automation.js` 同步拖拽时长默认值。
- `src/main.js` 桌面动作批次结束后的固定等待由 520ms 降到 220ms，启动动作等待由 1100ms 降到 900ms；本批已包含 `desktop_observe` 或 `desktop_screenshot` 结果时不再额外等待。
- `src/lib/automation-helper.ps1` 的 `Get-UiaWindowElement` 优先用 `AutomationElement.FromHandle` 直接获取目标窗口控件树，失败再回退原有查找。
- `src/main.js` 记录最近一次桌面改写动作签名和观察指纹（窗口、控件列表与截图哈希）；连续执行相同动作且界面无变化时，在观察消息中提示模型改用 `element_id` 语义控件、快捷键或重新观察，避免重复盲点。
- 系统提示词补充多步任务的内部阶段核对、禁止在批内插入 `desktop_move`、重复无效时立即换策略以及完成后直接汇报，减少多余往返。

### 二、`desktop_batch` 批量工具与操作约束

- `src/lib/automation.js` 新增 `desktop_batch` 工具定义：一次调用可携带 1–8 个按顺序执行的低层动作（调用控件、填写、点击、移动、输入、按键、滚动、拖拽、等待）；新增 `normalizeDesktopBatchActions` 校验动作数量、工具名与参数，禁止嵌套观察、截图、启动、聚焦、列窗口或再次批量。
- `src/main.js` 的 `executeAutomationTool` 支持递归执行 `desktop_batch` 内动作：整批连续执行，失败立即中止并回报已完成与失败项；整批结束后只做一次统一观察，不再每个动作单独截图等待。
- 批量动作纳入重复动作检测签名，并将 `desktop_batch` 设为当前批次边界工具。
- `src/main.js` 系统提示词与每次观察消息补充约束：每次行动前先在内部规划 2–4 步，把不依赖中途新画面的连续动作一次性放进 `desktop_batch`（推荐 2–8 个），只有需要查看新窗口、菜单或操作结果时才单独观察。
- 提示模型优先使用 `desktop_batch`，不要每个 `desktop_click` / `desktop_type` / `desktop_key` 都停下来等待新截图；任务完成后直接汇报，减少多余反问。

### 三、高 DPI 窗口截图与坐标校准

- `src/lib/automation-helper.ps1` 的 `Capture-WindowShot` 在 `PrintWindow` 截图后检测实际绘制区域；当绘制区域明显小于窗口物理尺寸且占比不少于一半时，将实际绘制区域缩放到窗口物理尺寸，保证窗口截图与屏幕点击使用同一坐标比例，修复非 100% 系统缩放下窗口截图只绘制左上角、导致窗口截图坐标映射到屏幕后整体偏移的问题。

### 四、Windows 桌面自动化

- `src/lib/automation-helper.ps1` 的 `element_id` 改为跨观察单调递增，每次 observe / focus / launch / screenshot 清空旧缓存，避免新列表复用旧编号；`src/main.js` 在调用控件前校验编号必须存在于最新窗口观察，launch / focus 成功后清空旧观察。
- 显式 `window_id` / `title` 未命中时直接返回 `window_not_found`，不再回退到其他窗口；显式 `window_id` 命中后不再被 owned 对话框替换；owned 对话框只认真正模态的弹窗。
- 坐标类动作执行前按坐标查找根窗口并激活目标；`NaviNative.FocusWindow` 改为返回最终前台校验结果，helper 多次重试并检查前台是否为目标或其 owned 对话框；全屏截图后记录非 Navi 最上方窗口作为当前目标。
- UIA 元素过滤离屏控件，记录可用状态、支持模式与只读属性；点击中心优先使用 `GetClickablePoint`，回退前重新聚焦并重算中心；增加 `WindowFromPoint` 遮挡检查与 `point_obstructed` 错误。
- 带 `element_id` 的文字输入先尝试 `SetFocus`，未获得键盘焦点时点击控件中心并复查，仍失败返回 `focus_failed`；无 `element_id` 时要求前台窗口与目标同进程且焦点控件为可编辑的 Edit / Document，否则不盲打。
- `NaviNative.cs` 鼠标注入改用 `SendInput` 并校验返回事件数，平移 / 拖拽校验最终光标位置，拖拽抬键放入 finally；新增目标进程提权检测 `NeedsElevation`，命中时返回 `elevation_required`，注入被拦截返回 `input_blocked`。
- `set_value` 在 ValuePattern 写入失败后回退到键盘输入并读回比较，不一致返回 `set_value_unverified`（`verified: false`）；只读控件返回 `element_readonly`；`src/main.js` 与 `desktop_batch` 将该结果按失败处理并中止后续动作。
- 坐标点击自动语义化时只选择支持语义动作的控件，避免选中按钮内的 Text 子节点。
- observe 改为先读取 UIA 再截图，期间窗口移动或缩放时重建元素快照并重截；截图回退到 CopyFromScreen 时在观察消息中标注可能包含遮挡窗口或 Navi 悬浮框。
- DPI 初始化改为 Per-Monitor V2（失败回退系统 DPI），初始化失败返回 `dpi_init_failed`；`Capture-WindowShot` 改用 `LockBits` 读取像素并由 `NaviNative.OpaqueBounds` 计算非透明包围盒，移除 0.5 比例下限，覆盖 200% / 300% 缩放，全透明时回退 `CopyFromScreen`。
- `src/lib/automation.js` 为新错误码补充中文说明。

### 五、Linux 桌面自动化

- `src/platform/linux/screen.js` 重写坐标与截图流程：通过 `xrandr --listmonitors` 或 DIP 排列推算每屏 `nativeBounds`，坐标统一使用 X11 原生物理像素；`nativeRectToDip` / `dipPointToNative` 按实际原生原点与混合缩放换算。
- `captureWithDesktopCapturer` 按显示器原生尺寸合成虚拟桌面；`captureWithImport` 用 PNG 实际物理尺寸并在元数据中标记根窗口原点 `(0,0)`；观察裁剪元数据保持物理像素并支持展示图缩小后的映射。
- 窗口枚举排除 Navi 自身进程与名为 Navi 的窗口，取活动窗口时跳过自身并按堆叠顺序回退到最上方非 Navi 窗口；导航浮层启用穿透时使主窗口失焦。
- `src/platform/linux/automation.js` 观察前激活目标并记录绑定窗口，后续点击、滚动、拖拽、按键、输入前核对 / 恢复焦点；全屏坐标动作按指针下窗口激活；`type` 收到 `element_id` 时明确提示改用坐标点击后输入。
- Linux 执行器拒绝不存在的语义操作并返回可执行提示，文本输入保留剪贴板粘贴回退并恢复原剪贴板。

### 六、构建与测试

- `scripts/pack.js` 打包前使用 `csc.exe` 从 `src/lib/NaviNative.cs` 重新编译 `src/lib/NaviNative.dll`，避免发布包携带旧原生组件。
- 新增 `tests/desktop-helper.test.js`：验证 `OpaqueBounds` 的 200% / 300% 包围盒与全透明处理，以及真实 helper 的显式窗口未找到、元素编号代次失效、focus 清缓存、`set_value` 读回确认、密码框不返回假成功、键盘输入焦点校验。
- `tests/platform-linux.test.js` 增加混合缩放、负原点、`xrandr` 解析、import 2x 元数据、裁剪回算与自身窗口过滤测试；`tests/desktop-hardening.test.js` 增加 `desktop_batch` 工具定义、动作校验与新错误码映射测试；`tests/e2e.js` 增加批量操作与 `verified=false` 中止 batch 的场景。
- 使用 `mouse_test.py` 临时修正副本（仅修正原脚本单击绿色圆靶命中后未计数的问题，原文件未改）实测 125% 缩放：窗口截图尺寸为 995×804，截图靶心坐标映射到屏幕与实际位置一致；综合测试 11 个目标全部命中（单击 5、双击 2、拖拽 2、右键 2），失误 0 次，命中率 100.0%，用时 35.51s。
- `npm test` 全部通过；`E2E_ONLY=automation node tests/e2e.js` 55 项通过；Windows 自动化 helper 已实际运行 `ping` / `windows` / `observe` 冒烟验证，`NaviNative.dll` 已重新编译并验证可加载；已生成 `release/windows/Navi-1.3.19-win32-x64.zip` 并覆盖安装本机 Navi。

---

## 1.3.14

版本号升至 **1.3.14**。本次修复网页反代改为系统浏览器登录后失效的 DeepSeek 客户端版本捕获，并同步残留的旧登录文案与说明。

### 一、恢复 DeepSeek x-client-version 捕获

- `src/lib/external-login.js` 在外部浏览器登录时通过 CDP 附着 DeepSeek 页面并启用 `Network` 监听，从 `chat.deepseek.com/api/*` 请求头捕获有效的 `x-client-version`，随登录凭据回调返回；无法捕获或值不合法时继续使用适配器默认版本号。
- `src/lib/web-account.js` 在 DeepSeek 外部登录保存凭据时写入捕获到的客户端版本，供 `src/lib/web-quota.js` 创建适配器时使用，避免 1.3.11 的版本捕获逻辑在生产环境停用。

### 二、同步旧登录文案与文档

- `src/main.js`、`src/lib/web-quota.js`、`src/lib/deepseek-web.js` 中提示用户点击“登录网页账号”的残留文案改为“系统浏览器登录”，与设置页按钮一致。
- `README.md` 与 `README.en.md` 的已知限制改为 DeepSeek / GPT / Claude / Gemini 均需使用系统浏览器登录，并同步更新下载包名为 `Navi-1.3.14-win32-x64.zip`。

### 三、测试

- `tests/web-quota.test.js` 增加外部浏览器 CDP 捕获 DeepSeek `x-client-version` 的断言，覆盖 API 请求头、非 API 请求过滤与非法值过滤；`npm test` 全部通过。

---

## 1.3.13

版本号升至 **1.3.13**。本次将网页反代的登录统一改为外部浏览器，并移除生产环境 DeepSeek 的内置浏览器隐藏刷新。

### 一、全部网页服务统一使用外部浏览器登录

- `src/lib/web-account.js` 不再只对 GPT / Claude / Gemini 使用外部浏览器，DeepSeek 也改为启动本机 Chrome / Edge / Chromium 登录，避免内置 Chromium 访问官网时出现“环境不安全”等提示；登录完成后再把凭据导入对应独立分区。
- `src/lib/external-login.js` 增加 `localStorage` 凭据读取：通过 CDP 附着系统浏览器页面目标，读取 DeepSeek 的 `userToken`，等待页面加载完成且令牌稳定 2.2 秒后再保存，同时导入 `deepseek.com` 域的 Cookie；GPT / Claude / Gemini 仍按各自登录 Cookie 判定。
- `src/lib/web-catalog.js` 为 DeepSeek 标注 `storageKey: 'userToken'`；`src/lib/web-account.js` 的 Cookie 导入对 DeepSeek 允许只保存 `userToken`（Cookie 可选）。
- `src/renderer/settings.js` 与 `settings.html` 将网页反代登录按钮和状态文案统一为“系统浏览器登录 / 正在打开系统浏览器”，同步更新相关登录失效提示文案。

### 二、移除生产环境内置浏览器刷新

- `src/lib/web-account.js` 在外部浏览器登录模式下不再启动隐藏的 DeepSeek 定时刷新窗口；遇到登录失效时清除本地失效登录态，由设置页重新通过系统浏览器登录。测试模式仍保留原有的内置登录与刷新路径。

### 三、测试与文档

- `tests/web-quota.test.js` 增加 DeepSeek 外部浏览器登录的 localStorage 读取、页面跳转/令牌轮换稳定等待与 Cookie 过滤断言；全部单元测试通过，`node tests/e2e-web.js`（41 项）与 `node tests/e2e-web-multi.js`（28 项）通过。
- 更新 `README.md` 与 `README.en.md` 的 Windows 下载包名为 `Navi-1.3.13-win32-x64.zip`；版本号同步至 1.3.13。

---

## 1.3.12

版本号升至 **1.3.12**。本次修复 DeepSeek 网页对话每轮都新建网页会话并重发全部历史记录的问题。

### 一、DeepSeek 网页会话复用

- `src/lib/deepseek-web.js` 的 `DeepSeekWebAdapter.chat()` 支持传入已有 `sessionId` 与 `parentMessageId`；已有会话续聊时不再调用 `/api/v0/chat_session/create`，并在 `chat/completion` 请求中把 `parent_message_id` 指向上一条 assistant 消息。
- 解析 DeepSeek SSE 首帧 `event: ready` 的 `response_message_id`、`request_message_id`（并在缺少 ready 帧时从响应快照的 `message_id` 兜底），随回复返回给反代记录下一轮父消息。
- `src/lib/web-quota.js` 判断当前请求是否与已保存的 DeepSeek 网页会话连续：新对话首条消息创建网页会话并发送完整 prompt；同一对话的后续消息复用同一个 `chat_session_id`、携带上一条 assistant 消息 ID，仅发送本轮用户消息，不再把历史对话拼进 prompt。
- 连接测试请求使用独立的临时网页会话，不改写当前对话的会话状态；新建对话、历史不连续或会话失效时清除旧会话记录，其中会话失效会自动新建会话并携带完整历史重试一次。

### 二、会话状态持久化

- `src/lib/store.js` 在 `conversation.json` 中保存 DeepSeek 会话 ID、最后一条 assistant 消息 ID 与已对齐的历史消息数；Navi 重启后同一对话仍可继续复用原网页会话，点击新建对话时清除。

### 三、测试与文档

- 扩展 `tests/web-mock.js`：DeepSeek 模拟接口返回数值型 `response_message_id` / `request_message_id`，并记录 `parent_message_id` 供断言。
- 扩展 `tests/web-quota.test.js`：覆盖新建会话、连续多轮复用同一会话且不重发历史、连接测试隔离、重启后沿用持久化会话、新对话重建会话与会话失效兜底重试；`tests/e2e-web.js` 增加界面链路上第二轮对话复用同一会话的断言。
- 更新 `README.md` 与 `README.en.md` 的 Windows 下载包名为 `Navi-1.3.12-win32-x64.zip`；版本号同步至 1.3.12。

---

## 1.3.11

版本号升至 **1.3.11**。本次修复 DeepSeek 网页账号登录令牌在页面轮换后失效的问题，调整 DeepSeek 网页客户端版本号读取，并修复 Windows 测试数据目录隔离。

### 一、DeepSeek 网页登录状态保持

- DeepSeek 网页在页面启动或重载后会轮换 `localStorage.userToken`，旧令牌随即被服务端判定失效。`src/lib/web-account.js` 的 DeepSeek 登录窗口改为持续轮询令牌，每次变化都保存新值；等待页面加载完成且令牌稳定后再自动关闭，避免保存刚被轮换掉的旧令牌。
- 手动关闭登录窗口前补读一次当前页面的 `userToken`；已登录时打开“切换账号”窗口只同步页面轮换出的新令牌，不自动关闭窗口。
- 新增 DeepSeek 后台会话同步：存在已保存登录态时，每 4 小时用隐藏窗口加载 DeepSeek 登录分区的官方页面，读取并保存页面轮换后的令牌；确认页面跳回登录页且没有令牌时，清除本地失效登录态。主进程启动时也会为已登录的 DeepSeek 安排同步。
- `src/lib/web-quota.js` 在 DeepSeek 请求返回 `WEB_AUTH_REQUIRED`（401 / 40003）时触发一次会话同步，取得新令牌后重建适配器并重试一次；未取得新令牌时返回原有登录失效提示。

### 二、DeepSeek 网页客户端版本号

- `src/lib/web-account.js` 从登录页发往 `chat.deepseek.com/api/*` 的请求头中捕获 `x-client-version`，供 `src/lib/deepseek-web.js` 的适配器使用；默认版本由 `2.0.0` 更新为 `2.10.2`。

### 三、Windows 测试数据目录隔离

- `src/platform/windows/index.js` 的 `resolveDataDir` 支持 `DESKTOP_ASSISTANT_DATA_DIR`，使 Windows 端到端测试与 Linux 一样使用独立数据目录，不读写用户现有的 `%APPDATA%\Navi` 数据。

### 四、测试与文档

- 扩展 `tests/web-mock.js` 与 `tests/e2e-web.js`：模拟登录页在登录后轮换 `userToken`，验证登录窗口等待稳定并保存轮换后的令牌，且后续测试连接与对话可用。
- 扩展 `tests/web-quota.test.js`：覆盖 DeepSeek 令牌失效时同步并重试一次，以及 `x-client-version` 默认值与登录页捕获值透传；`tests/platform-linux.test.js` 增加 Windows 数据目录环境变量隔离检查。
- 更新 `README.md` 与 `README.en.md` 的 Windows 下载包名为 `Navi-1.3.11-win32-x64.zip`；版本号同步至 1.3.11。

---

## 1.3.10

版本号升至 **1.3.10**。本次为桌面端文件附件增加办公文档文字提取，避免 `.docx` 等压缩容器文档被当作二进制内容交给模型。

### 一、办公文档文字提取

- 新增 `src/lib/document-text.js` 与 `src/lib/pdf-text.js`：文档解析使用 Node 内置 `zlib` 与纯 JS 实现，不引入第三方依赖，支持 Word（`.docx` / `.docm`）、Excel（`.xlsx` / `.xlsm`）、PowerPoint（`.pptx` / `.pptm`）、OpenDocument（`.odt` / `.ods` / `.odp`）、`.rtf` 与文字版 `.pdf`。
- Word 提取正文段落与表格单元格；Excel 读取工作表名称、共享字符串与行列表格；PowerPoint 按幻灯片顺序提取文本；OpenDocument 提取文本、表格与演示页面；RTF 跳过字体表等控制目标并还原正文与 Unicode 字符；PDF 解析 FlateDecode 内容流与 ToUnicode 字体映射，支持中文文本。
- 增加 ZIP 体积与解压总量上限、XML 实体解码和文本长度上限，单文档最多提取 200000 字，再沿用附件单文件 18000 字 / 整轮 36000 字的截断规则；扫描版或缺少字体映射的 PDF 返回无法提取可读文字的明确提示。

### 二、附件检查与发送

- `src/lib/attachments.js` 的 `inspectFile` 对上述文档返回文字类型、行数与预览，不再显示为二进制文件。
- `buildAttachmentPayload` 将提取出的正文写入附件内容块；解析失败时写入明确的错误提示与附件提示，不把原始二进制交给模型。
- 旧版 `.doc` / `.xls` / `.ppt` 在附件说明中提示另存为对应新格式；其他二进制文件保持原有元信息说明。

### 三、测试与文档

- 新增 `tests/office-attachments.test.js`，覆盖 DOCX、XLSX、PPTX、ODT、ODS、RTF、PDF 解析、附件检查、附件载荷发送与损坏文档处理，并纳入 `npm test`。
- 更新 `README.md` 与 `README.en.md` 的附件格式说明及 Windows 下载包名 `Navi-1.3.10-win32-x64.zip`；版本号同步至 1.3.10。

---

## 1.3.5

版本号升至 **1.3.5**。本次按桌面端代码审查结果修复 Windows / Linux 共用的附件装载、流式响应超时与启动器管道缓冲问题，并补充测试门禁。

### 一、附件装载上限复核与受限读取

- `src/lib/attachments.js` 的 `buildAttachmentPayload` 在确认普通文件后再次核对 `stat.size` 是否超过 24MB，超限跳过并在附件提示中说明，覆盖预检查后文件体积增长的场景。
- 文本与二进制分支改为最多读取文件前 256KB 再截断到单文件/总长上限，不再把整文件读入内存后才截断；被读取上限截断时提示文件较长已截断。

### 二、流式与非流式响应空闲超时

- `src/lib/openai.js` 的 `streamChat` 新增 `idleTimeoutMs`（默认 120 秒）：收到响应头后，SSE 每次 `reader.read()` 及非流式 `res.text()` 在超过该时长未返回数据时中止内部请求，抛出 `code = 'TIMEOUT'` 的明确超时错误并结束对话任务，不再无限占用 `activeJob`。
- 空闲超时与用户主动取消区分：用户取消仍按“已停止本次回复”处理；每次收到数据会重新计时。

### 三、启动器命名管道缓冲上限

- `src/main.js` 的 `\\.\pipe\Navi-Tray-v1` 增加单行 256 字符与未换行缓冲 64KB 上限，超出即清空缓冲并断开该连接，避免异常客户端持续发送无换行字节导致内存增长。

### 四、测试与 CI

- 新增 `tests/desktop-hardening.test.js`（覆盖 SSE 半开空闲超时、正常 SSE、用户取消归类、非流式响应头后挂起、超限附件复核与长文本截断），并纳入 `npm test`。
- 新增 `.github/workflows/windows.yml`，在 `windows-latest` 上执行 `npm ci` 与 `npm test`。
- 版本号 `1.3.4` → `1.3.5`，更新 README 的 Windows 包名 `Navi-1.3.5-win32-x64.zip`，1.3.4 报告归档至 `docs/UPDATE_REPORT-1.3.4.md`。

---

## 1.3.2

版本号升至 1.3.2。本次提高桌面自动化步数上限，并加强提示词对反问、客套句式的约束。

- 桌面自动化任务上限由 24 步 / 60 次工具调用提高到 60 步 / 240 次工具调用；单批最多 8 个桌面动作及批次截断规则不变，同步更新 README 说明。
- 默认系统提示词补充约束：不得在结尾追加“要我把这些答案填入当前页面吗？”“需要我……吗？”“要我继续吗？”等反问、客套或下一步提议；用户已明确要求的填写、点击、打开或操作直接执行，只有付款、删除重要数据、发送重要消息等不可逆操作才先确认。
- `systemPromptFor` 在每轮系统提示词末尾追加统一的回复约束，覆盖完全开放、限制区域、仅限聊天和网页来源分支；旧默认提示词加入自动迁移列表，已保存的默认提示词在启动时自动更新，`android/app/src/main/assets/generated/catalog.json` 同步重新生成。
- 版本号同步至 1.3.2，更新 README 与 Windows 下载包名，重新打包 `release/Navi-1.3.2-win32-x64.zip`；1.3.1 报告归档至 `docs/UPDATE_REPORT-1.3.1.md`。Linux 与 Android 本次未重打，仍为 1.3.0 发布包。

---

## 1.3.1

版本号升至 1.3.1，改动桌面端「操控电脑」期间的窗口显示、动作执行方式与鼠标移动方式，并首次在 GitHub Release 一并提供 Linux 桌面版与 Android 手机版。

### 桌面操控改进（1.3.1）

- 解决操控期间输入/输出框消失的问题：不再隐藏窗口或降低不透明度，改为保持可见并让鼠标事件穿透到目标窗口。Windows 下临时置顶，避免被最大化的目标窗口遮住；其他平台临时取消置顶，避免遮挡目标窗口的截图与点击。每批动作结束后恢复原置顶设置和鼠标交互。
- 减少每个动作都截图等待带来的顿挫：同一轮回复中的桌面动作改为按顺序批处理，最多执行 8 个 `desktop_*` 调用，整批结束后统一截图观察。`desktop_observe`、`desktop_screenshot`、`desktop_windows`、`desktop_launch`、`desktop_focus` 以及执行失败的动作会结束当前批次，同批后续调用跳过；同步更新桌面自动化提示词与工具说明。
- 让光标移动更连续、落点更准：Windows 与 Linux 的点击、移动、拖动、滚动改为先平滑移动光标到目标位置再执行动作。Windows 重新编译 `NaviNative.dll`，Linux 使用 `xdotool` 分段移动并保留单步回退。
- 版本号同步至 1.3.1，更新 README 与 Windows 下载包名，重新打包 `release/Navi-1.3.1-win32-x64.zip`。

### Linux 桌面适配（1.2.0）

- 新增 X11 / XWayland 平台层：数据目录与旧数据迁移、开机自启、托盘探测、全局快捷键注册状态、密钥保护检测、GNOME 代理读取，以及 Chrome / Chromium / Edge / Brave 外部浏览器登录。
- 读屏用 `desktopCapturer` 逐屏截图并拼合为整块虚拟桌面，活动窗口由 `xdotool` / `xprop` 读取；OCR 调用系统 Tesseract（`chi_sim`、`eng`、`jpn`）；桌面自动化通过 `xdotool` 移动、点击、按键，文字输入优先走剪贴板粘贴。首版不接入 AT-SPI 语义控件，按窗口截图坐标操作。
- 新增 AppImage / deb 打包、Linux 测试与 GitHub Actions CI；发布包为 `Navi-1.3.0-linux-x64.AppImage` 与 `Navi-1.3.0-linux-x64.deb`。

### Android 手机版（1.3.0）

- 新增 Android 8.0 及以上版本的应用：WebView 复用现有界面，Kotlin 原生宿主实现配置与 API Key 加密、API / 本地模型请求、附件读取、按需读屏、ML Kit 本地 OCR、实验版无障碍界面操作与 `web_search`。
- 首版只支持 API 与本地模型，不含网页账号额度；发布包为 `Navi-1.3.0-android.apk`，使用项目自签名证书，只通过 GitHub Releases 侧载。

---

## 1.3.0

版本号升至 **1.3.0**。本次新增 Android 手机版（Android 8.0 及以上）：界面继续复用 `src/renderer`，原生宿主用 Kotlin 实现配置存储、模型请求、附件读取、按需读屏、本地 OCR 与无障碍界面操作；Windows / Linux / Android 共用同一版本号。Android 首版只支持 API 与本地模型，不含网页账号额度。

### 一、Android 应用（新增 `android/`）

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

### 二、Android 网页额度评估

- 新增 `docs/ANDROID_WEB_QUOTA_FEASIBILITY.md`：Google 登录禁止嵌入 WebView，Custom Tabs 与系统浏览器不向应用共享 Cookie，无法在不绕过验证码、不读取其他应用 Cookie 的前提下移植桌面网页额度；Android 首版不包含网页账号额度，只保留 API 与本地模型。

### 三、版本、文档与 CI

- 版本号 `1.2.0` → `1.3.0`，同步 `package.json`、`package-lock.json`、`android/app/build.gradle.kts`；1.2.0 更新报告归档到 `docs/UPDATE_REPORT-1.2.0.md`。
- 新增 `scripts/gen-android-assets.js`：从 `src/lib/catalog.js`、`web-catalog.js`、`web-search.js` 生成 `android/app/src/main/assets/generated/catalog.json`（提供方、本地渠道、思考强度、权限选项、默认与历史提示词、网页厂商、`web_search` 工具定义）；`npm test` 增加 `--check` 校验生成物与源码一致。
- 新增 `.github/workflows/android.yml`：JDK 17、Android SDK 35，执行生成物校验、JVM 单元测试与 Debug APK 构建；提供签名 Secrets 时同时构建签名 Release APK。
- `.gitignore` 增加 Gradle 构建目录、`local.properties`、`*.jks`、`*.keystore` 等忽略项；README 与 README.en.md 增加 Android 下载安装、能力与权限差异、开发构建说明；`THIRD_PARTY_NOTICES.md` 增加 Android 组件声明。
- 桌面打包调整：`scripts/pack.js` 与 `scripts/pack-linux.js` 的忽略列表加入 `android/`，避免把 Android 源码与 Gradle 构建产物打进 Windows / Linux 安装包；Windows 发布压缩包只收录 Windows 分发文件，不再把 `release/` 下的 Linux / Android 产物卷入压缩包。

### 四、构建与验证

- Android JVM 单元测试 25 项全部通过（`ConfigStoreTest` 10 项、`OpenAiClientTest` 8 项、`WebSearchAndTextTest` 7 项），覆盖默认配置与迁移、密钥加密与不泄露、设置校验、会话中断恢复与 40 条裁剪、思考参数与本地模型请求体、消息裁剪、工具调用合并、HTTP 错误文案、天气查询识别、HTML 解码、文本编码识别、附件沙盒与三档权限、读屏意图判断、工具声明子集。
- `node scripts/gen-android-assets.js --check` 通过；`npm test` 通过。
- Gradle 构建：`:app:assembleDebug` 与 `:app:assembleRelease` 成功；release APK 通过 `apksigner verify`（APK Signature Scheme v2，单签名者 CN=Navi），包名 `com.navi.assistant`、versionCode 10300、versionName 1.3.0，产物为 `release/Navi-1.3.0-android.apk`（47,816,639 字节，sha256 `c149fe8a434a2ac5efade69442b3b01902729824c4c3806aa6d3bddbca74cdbf`，内含 `assets/web/` 19 个前端文件、`assets/generated/catalog.json`、`assets/licenses/` 与 ML Kit 中文/日文 OCR 原生库）。
- 三端 1.3.0 产物已放入 `release/`：`Navi-1.3.0-win32-x64.zip`（159,199,474 字节，sha256 `664b9a65d4d909c3be88ad5f354f583f27b975e4f868e8c86136502529680eaf`）、`Navi-1.3.0-linux-x64.AppImage`（116,861,432 字节，sha256 `cd553ed98043dd6e7b85f19a6ad5e9b7c1617896385ca382fefedbe18198913b`）、`Navi-1.3.0-linux-x64.deb`（98,822,638 字节，sha256 `06b68384fb2ef6e55c86c8493af577a9b1fc1674d6e01abd45d50848a1d8220f`）；Windows 与 Linux 打包校验通过，包内 `app.asar` 不含 `android/` 目录。
- 未在真机或模拟器验证：云主机没有 Android 设备，录屏授权弹窗、无障碍节点操作、ML Kit 识别、SAF 文件选择、输入法与系统栏适配仅通过编译、静态检查与 JVM 单测验证。

---

## 1.2.0

版本号升至 **1.2.0**。本次新增 Linux 桌面（X11 / XWayland）适配：把系统相关能力拆分为平台层，补齐 Linux 的数据目录、自启动、托盘、读屏、OCR、桌面自动化、系统代理与外部浏览器登录，并新增 Linux 打包、测试与 CI。Windows 端界面与行为保持不变。

### 一、平台层

- 新增 `src/platform/`：`contracts.js` 定义平台接口，`index.js` 按运行平台分发，`windows/index.js` 保留原 Windows 实现（数据目录候选、开机自启、旧自启项清理、DPAPI 密钥保护检测、桌面自动化执行器）。
- `src/main.js` 及 `src/lib/screen-context.js`、`src/lib/ocr.js`、`src/lib/network-proxy.js`、`src/lib/external-login.js` 改为调用平台层，系统相关分支集中到平台模块。
- `appInfo` 增加 `platform`、`security`（密钥保护后端与是否降级）、`shortcuts`（主/备用唤醒快捷键注册结果）字段；设置页底部在密钥保护降级或快捷键注册失败时给出提示。

### 二、Linux 桌面适配（X11 / XWayland）

- **数据目录**：`$XDG_CONFIG_HOME/Navi`（缺省 `~/.config/Navi`），可用 `DESKTOP_ASSISTANT_DATA_DIR` 覆盖，`NAVI_PORTABLE=1` 时使用便携 `data/`；旧 `Jimi` 配置首次启动复制迁移。数据目录权限收紧为 `0700`，`config.json`、`conversation.json` 为 `0600`。
- **开机自启**：写入 `~/.config/autostart/navi.desktop`；AppImage 运行时通过 `APPIMAGE` 环境变量写入真实镜像路径，开发模式写入 `electron <appPath> --autostart`；内容未变化时不重写，清理旧 `Jimi.desktop`。
- **托盘**：用 `gdbus` / `dbus-send` 探测 `org.kde.StatusNotifierWatcher`，`NAVI_TRAY=0/1` 可强制关闭或开启；没有托盘时窗口不隐藏到托盘，关闭按钮直接退出。
- **唤醒快捷键**：记录主/备用全局快捷键注册结果，被占用等原因失败时在设置页提示。
- **密钥保护**：检测 `gnome_libsecret`、`kwallet`、`kwallet5`、`kwallet6` 等强后端；只有 `basic_text` 或不可用时在设置页提示密钥保护降级。
- **系统代理**：读取 GNOME `gsettings` 手动代理（优先 https，回退 http）。
- **外部浏览器登录**：识别 Linux 常见位置的 Chrome / Chromium / Edge / Brave，支持 `NAVI_EXTERNAL_BROWSER` 指定可执行文件；只接受可执行文件，登录专用 profile 权限 `0700`。
- **字体回退**：界面字体栈追加 Noto Sans CJK SC/JP、WenQuanYi Micro Hei、DejaVu Sans / DejaVu Sans Mono、Liberation Mono，原 Windows 字体仍排在最前。
- **User-Agent**：新增 `src/lib/user-agent.js`，Linux 平台标识为 `X11; Linux x86_64`，Windows 取值与 1.0.4 相同；各网页适配器与网页账号统一引用。

### 三、Linux 读屏、OCR 与桌面自动化

- **读屏**：`desktopCapturer` 逐屏截图并按 DIP 尺寸拼合为整块虚拟桌面（失败回退 ImageMagick `import -window root`）；活动窗口标题、类名、进程与位置由 `xdotool`、`xprop`、`/proc` 读取，输出结构与 Windows 相同；未识别到窗口标题但有截图时仍生成屏幕上下文块。
- **OCR**：调用系统 Tesseract（`NAVI_TESSERACT_PATH` 可指定路径），按 `chi_sim`、`eng`、`jpn` 中已安装的语言包组合识别；缺少语言包或未安装时返回空文本，并给出各发行版安装命令与 `getOcrStatus()` 状态。
- **桌面自动化**：`LinuxAutomationExecutor` 与 Windows 执行器同接口、同工具协议。窗口枚举与聚焦用 `xdotool` + `xprop`，鼠标键盘用 `xdotool`，文字输入优先写入剪贴板后 `Ctrl+V`（支持中文与多行，并尝试恢复原剪贴板内容），无 `xclip` 时回退 `xdotool type`；启动程序用 `xdg-open`、`PATH` 查找或 `gtk-launch`。
- 首版不接入 AT-SPI 语义树：`desktop_observe` 仍返回窗口截图，`elements` 为空数组；`desktop_invoke`、`desktop_set_value` 返回明确的改用截图坐标与键盘的提示，坐标类工具按窗口截图坐标工作。

### 四、Linux 打包、测试与 CI

- 新增 `scripts/pack-linux.js`：生成应用目录后清理并校验不含 `config.json`、`conversation.json`、`data/`、`*.log`，校验并附带 Electron `LICENSE`、`LICENSES.chromium.html`、项目 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`；用 `appimagetool` 生成 AppImage，用 `dpkg-deb` 生成 deb（`Depends` 由 `dpkg-shlibdeps` 按 Electron 二进制实际依赖生成，`Recommends` 列出 Tesseract、xdotool、xclip）。
- 新增 `tests/platform-linux.test.js`（数据目录、迁移、权限收紧、自启、托盘探测、密钥、显示会话、代理、浏览器候选、UA、窗口解析、拼屏、OCR 语言、按键规范化）；新增 `tests/linux-e2e.js` 与 `tests/linux-smoke-main.js`（Xvfb 下启动完整应用与真实窗口，验证截图、读屏、OCR、自动化与坐标输入）。
- 新增 `.github/workflows/linux.yml`：ubuntu-22.04 上运行 `npm test`、Xvfb 烟测、`npm run pack:linux`，上传 AppImage 与 deb。
- `package.json` 新增 `test:platform`、`test:linux:e2e`、`pack:linux` 脚本；`tests/web-quota.test.js` 的浏览器候选用例兼容 Linux 可执行权限与候选名称。
- `THIRD_PARTY_NOTICES.md` 补充 AppImage runtime（type2-runtime，MIT）与 Linux 发布包内的许可文件位置；README 与 README.en.md 增加 Linux 下载、依赖、安装、能力差异与待真实桌面验收说明。

### 五、版本与验证

- 版本号：`1.1.4` → `1.2.0`，同步 `package.json`、`package-lock.json`；1.1.4 更新报告归档到 `docs/UPDATE_REPORT-1.1.4.md`。
- Windows：`npm test` 全部通过（原有用例与平台层用例）；`npm run pack:release` 生成 `release/Navi-1.2.0-win32-x64.zip`。
- Linux（Ubuntu 22.04 云主机，Xvfb 1920×1080 + openbox）：`npm test` 通过；`npm run test:linux:e2e` 26 项通过（完整应用启动、整桌面截图、窗口上下文、Tesseract 识别、窗口枚举、裁剪截图、聚焦、坐标点击与中文剪贴板输入）；`npm run pack:linux` 生成 `Navi-1.2.0-linux-x64.AppImage`（约 111 MB）与 `Navi-1.2.0-linux-x64.deb`（约 94 MB）并通过内容校验；AppImage 与解包后的 deb 二进制在 Xvfb 下均能启动出窗口并生成 `0700` 数据目录。
- 待在真实桌面环境验收：GNOME / KDE 真机的托盘与全局快捷键、libsecret / KWallet 密钥后端、GNOME 代理读取、多显示器混合 DPI、原生 Wayland 降级表现、`jpn` 语言包 OCR 与 AT-SPI 语义树（本版未接入）。Android 端尚未开始。

---

## 1.1.4

版本号升至 **1.1.4**。本次为文档交付：新增跨平台适配交接文档，并在其中补充 Kotlin 与 Android 依赖的开源说明。应用代码未改动。

### 一、新增跨平台适配交接文档

- 新增 `CROSS_PLATFORM_HANDOFF.md`，交给负责 Linux 与 Android 适配的其他 AI 或开发者使用。
- 文档以当前代码为基准，整理：项目结构、Electron 版本与依赖、Windows 专属实现的具体位置（托盘、自启动、注册表、命名管道、PowerShell/C# 自动化、截图与 OCR、外部浏览器登录、系统代理、打包与安装脚本）、可复用模块。
- 给出两条适配路线：Linux 继续沿用 Electron 外壳并替换系统能力后端；Android 因 Electron 不支持该平台，改用原生 Kotlin 宿主 + 复用现有渲染层 + `window.desktopAPI` 桥接。
- 列出 1.0.4 已修复、跨平台不得回退的行为：默认不读屏、整屏多显示器截图与窗口放大图、桌面操作每轮一个动作且语义控件优先、权限三档实际生效、输入框不溢出、三类来源设置互不干扰、网页渠道不发工具、提示词冷淡简短、发布包不含密钥。
- 附分阶段实施顺序、Linux 与 Android 各自验收清单、风险项，以及需要先与用户确认的 9 项决策（会话基线、打包格式、OCR 依赖方式、界面路线、最低系统版本、分发渠道、首版是否含网页额度、OCR 模型分发方式、版本号策略）。

### 二、交接文档补充 Kotlin 与 Android 依赖的开源说明

- 新增 6.11 节，说明 Kotlin 语言与编译器为标准库采用 Apache License 2.0，属宽松许可、无 copyleft 义务，用 Kotlin 编写的程序不需要因此改变许可；Navi 的 Kotlin 源码按仓库现有 MIT 许可发布。
- 列出开源依赖：Kotlin 标准库、kotlinx.coroutines、kotlinx.serialization、AndroidX/Jetpack、OkHttp、Material Components、Gradle 与 AGP、Ktor、NanoHTTPD、JUnit、OpenJDK；仅构建期使用的组件不随 APK 分发。
- 标明非开源组件：Google ML Kit、Google Play services 为闭源专有，需按条款署名，且部分无 GMS 设备不可用；Android 系统 WebView 由设备提供，不随 APK 打包。
- 明确交付口径：可写“Kotlin 与 AndroidX/OkHttp 等基础库开源”，不能笼统写成整个 Android 版全部开源；`THIRD_PARTY_NOTICES.md` 需按组件补齐许可与版权行。

### 三、版本与打包状态

- 版本号：`1.0.4` → `1.1.4`，已同步 `package.json`、`package-lock.json`。
- 1.0.4 更新报告归档到 `docs/UPDATE_REPORT-1.0.4.md`。
- 本次无应用代码改动，未重新生成安装包；Windows 发布资产仍为 `release/Navi-1.0.4-win32-x64.zip`，README 中的下载文件名保持与该资产一致，未改为 1.1.4，避免指向不存在的文件。后续产生代码改动并重新打包时再同步 README 下载名。

---

## 1.0.4

版本号升至 **1.0.4**。本次修复三个问题：输入文字过多时输入框溢出、识图回答不够准确、电脑操作仍倾向截图鼠标坐标且容易乱点。

### 一、输入框溢出

- 输入区网格行由固定 `40px` 改为 `minmax(40px, auto)`，多行输入时输入区真实撑开，不再压到模型信息行或溢出外框。
- 输入框外层补充上下内边距与 `min-height: 0`，文字超过 3 行后在输入框内部滚动并显示细滚动条，最多保持 60px 高度。
- 窗口高度自适应增加底部边界保护：输入框撑高时窗口向上调整并留在工作区内，不会被底边裁掉。

### 二、识图与当前页面读取

- 非网页来源始终附带覆盖所有显示器的全屏截图，与文字层同时发送；不再因文字层超过 30 字而省略截图。
- 新增当前窗口高清放大截图：从全屏截图裁出当前目标窗口并放大到最多 1800px，与全屏图一起发送；页面文字、表格、下拉选项和小字以放大截图为准，多显示器布局仍看全屏图。
- 提示词要求模型以实际图片画面为准，文字层和 OCR 只作辅助，不能因文字层缺失就否认画面内容。
- `desktop_screenshot` 全屏观察同样附带当前前台窗口的放大截图，并返回前台窗口位置。
- 上传或拖入的图片最高边长由 1600px 提升到 2000px，减少小字压缩损失。

### 三、电脑操作语义优先

- 强制串行执行：真实桌面环境中每轮只执行第一个 `desktop_*` 动作，其余同轮桌面调用取消并返回“需要先看新观察”，等新截图后再继续；避免拿同一张旧画面连续执行多个动作造成乱点、点错位置和长时间不成功。
- 坐标点击自动语义化：`desktop_click(x,y)` 命中按钮、菜单、复选框、标签页等支持语义动作的控件时，自动改走 `desktop_invoke(element_id)`，不再发原始鼠标点击。
- `desktop_click(element_id)` 指向支持 Invoke/Toggle/Select/Expand 的控件时，改为 `desktop_invoke`；`desktop_type` 未带 element_id 但焦点明确落在单个编辑控件时，自动补上该控件 element_id。
- 提示词与工具说明收紧：明确“一个桌面动作一次观察”、正常窗口禁用坐标代替语义控件。
- 修复仅调用 `navi_send_image` 也触发桌面观察的问题；只有真正的桌面工具才进入桌面观察流程。

### 四、发布包

- 版本号：`1.0.4`（`package.json`、`package-lock.json`、README 下载文件名同步）。
- `release/Navi-1.0.4-win32-x64.zip`：159,163,540 字节，SHA-256 `748B4632FE7961C50CC8C98BF235375E57DC83F17E6E00A37BA005FA2FA14A92`。
- 本机已覆盖安装到 `%LOCALAPPDATA%\Navi` 并重新启动。
- 核对：相关 JS 与 `automation-helper.ps1` 语法检查通过；`tests/assistant-images.test.js`、`tests/input-matching.test.js`（38 项）、`tests/web-quota.test.js`（91 项）通过；实机取得前台 Chrome 窗口位置并生成全屏图与窗口放大图，记事本语义输入读回一致。
- 本版本改动已提交并推送至 GitHub 仓库 `HHZalive/Navi` 的 `main` 分支，并发布 `v1.0.4` Release。

---

## 1.0.3

上次 GitHub 发布为 `debbbfd`（Jimi 1.0.1）。本次从该版本更新到 **Navi 1.0.3**，包含品牌重构、老式终端美术改版、网页反代交互修复、提示词升级与联网查询能力。

### 一、品牌重构与旧数据迁移

- 产品名、包名、窗口标题、exe、托盘启动器、命名管道、IPC、工具名（`navi_send_image`）、网页账号分区（`navi-web-*`）、原生依赖（`JimiNative` → `NaviNative`）、安装目录 `%LOCALAPPDATA%\Navi`、数据目录 `%APPDATA%\Navi`、卸载器、脚本、文档与测试统一从 Jimi 改为 Navi。
- 首次启动 Navi 时自动迁移旧 Jimi 数据：配置、对话记录、网页账号登录分区（含分区重命名）、根级浏览器状态；旧目录保留不删除。
- 清理旧 Jimi 开机自启项、旧桌面快捷方式及旧名称打包产物，避免误启动旧版本。

### 二、美术与界面更新

- **整体风格**：从现代圆角胶囊风改为老式 DOS/CMD 文本模式——方角、硬边框、像素式立体按钮、无渐变、无圆角过渡；主窗口、对话区和设置页统一成终端界面观感。
- **主题系统**：只保留两套主题——**CMD 黑白**（默认，黑底白字灰阶层次）和 **DOS 蓝**（IBM 蓝底、青黄高亮）；移除黑底绿字主题。设置页只显示两张主题卡片，并去掉卡片解释小字；保存后主窗口同步生效。
- **设置页精简**：
  - AI 来源只保留 **API / 本地 / 网页反代** 三个大类，去掉“云端接口 / 本机推理 / 账号额度”等副标题。
  - API 与网页反代卡片只保留公司标志和短名称，去掉说明小字及“API / 网页”徽标；网页反代名称统一为 DeepSeek、ChatGPT、Claude、Gemini。
  - 本地模型卡片去掉多余说明。
  - 删除“外观主题”“AI 来源”标题右侧小字说明；标题栏更紧凑，去掉副标题。
  - 精简 API 说明、网页反代面板、接口地址、模型、API Key、系统提示词、权限选项、桌面行为和底部提示等说明文字。
  - 连接配置右侧固定显示“当前使用：已保存的 AI 来源”，不随未保存的卡片点选变化。
- **标志与素材**：N+A 细线连体字标（共用一条主斜边）；API 与网页反代使用各 AI 公司单色矢量标志，并随主题高亮色变化；更新应用图标、托盘图标、界面截图与主题预览图。
- 新增主题预览：`docs/themes/cmd-main.png`、`dos-main.png` 等，README 同步更新。

### 三、功能与逻辑更新

- **网页反代设置**：
  - 测试连接只测试当前选中的网页端，不再同时测试其他网页端；状态栏显示对应的“GPT / DeepSeek / Claude / Gemini 网页账号额度”。
  - 选择某个网页端并“保存并应用”后保持该选择，不再跳回 DeepSeek。
  - 切换 API / 本地 / 网页反代页签时，保留当前或上次选中的 API 渠道和网页端，不再默认回到第一个选项。
- **提示词体系**：
  - 默认系统提示词改为冷淡、理性、简短、准确的早期终端机器口吻，去掉“还需要我帮你……”等 AI 客套话。
  - 信息不足时只陈述已知范围与缺失范围，例如“实时查询只返回了 3 天数据（12-24 至 12-26），第 4–7 天的数值无法确认”，不输出“不编造”“不乱说”等自我声明。
  - 旧默认提示词加入自动迁移列表；新版提示词与设计思路、旧版存档见 `docs/prompts/`。
- **联网查询 `web_search`**：
  - 天气查询接入 Open-Meteo，返回当前天气与未来 7 天预报，直接以“我查到 xx 的天气，是……”式结果回答，不打开浏览器。
  - 其他实时信息通过 Bing RSS 搜索。
  - API / 本地模型在“完全开放”且开启“允许操作电脑”时可直接调用；修复联网查询时主窗口消失的问题，只有真正调用桌面工具时才隐藏窗口。
- **兼容与构建**：
  - 版本号升级到 `1.0.3`；更新打包脚本、安装脚本、卸载器、启动器、测试和 README。
  - 发布包清理本机用户配置、日志与 API Key，并校验 Electron / Chromium / 项目许可证文件完整。

### 四、交付产物与验证

- 发布压缩包：`release/Navi-1.0.3-win32-x64.zip`
  - 大小：159,160,336 字节
  - SHA-256：`AB01A79C3423DBC4FAE3DA2DE29EC030F1017D1D9DEF289B2E2790E33B63773D`
- 本机安装版已覆盖安装并验证：配置迁移到 Navi 数据目录，提示词已升级为 564 字新版，当前主题为 `cmd`。
- 修改源码语法检查通过；`tests/web-quota.test.js` 91 项通过；天气查询与 7 天预报、Bing RSS 搜索结果已实际调用验证。
- 桌面快捷方式 `Navi.lnk` 已改为指向最新 `resources/assets/icon.ico` 图标。
- 本版本改动已提交并推送至 GitHub 仓库 `HHZalive/Navi` 的 `main` 分支。

### 五、说明

- 网页反代协议与登录流程本身未改动，只调整了设置页选择逻辑、文案和品牌命名。
- 本版本仍未做 Windows 代码签名；首次运行可能出现 SmartScreen 提示。
- GitHub 仓库已从 `https://github.com/HHZalive/Jimi` 重命名为 `https://github.com/HHZalive/Navi`，仓库内链接已同步。
