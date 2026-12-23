# Jimi 桌面助手

常驻 Windows 桌面的悬浮 AI 助手：一条 440px 宽的简洁胶囊形输入框，对话和结果从它上方展开；关闭窗口只会隐藏到系统托盘继续后台运行。设置页把模型来源收纳为 **API / 本地 / 网页** 三个类别：API 类别包含 DeepSeek 官方、智谱 GLM、Kimi、GPT（OpenAI）、Gemini、Claude、通义千问 Qwen、MiniMax 八个云端来源；本地类别为“本地模型”；网页类别包含 GPT（ChatGPT 网页）、Claude、Gemini、DeepSeek 四个网页账号服务。网页账号可通过登录自己的网页账号使用网页额度，由 Jimi 内置的仅本机回环反代转成 OpenAI 兼容调用，无需开放平台 API Key；网页来源只做文字对话、总结、写作、读图 OCR 文字等不操作电脑的工作。“本地模型”内置 llama.cpp、Ollama、LM Studio、vLLM、SGLang、KoboldCpp、LocalAI、Text Generation WebUI、Jan、自定义 OpenAI 兼容服务等部署渠道，并可调整上下文长度、最大输出、温度、Top P、思考参数与自定义请求 JSON。支持三档**访问权限**：**完全开放**（整台电脑，可按需读屏和操作电脑）、**限制区域**（只读取指定文件夹内的文件，不读屏、不操作电脑）、**仅限聊天**（纯文字对话，不读文件或屏幕，不操作电脑）。**屏幕读取默认关闭**：普通聊天不会截屏，只有你在消息里明确要求看屏幕、当前页面或桌面时才按需读取；读取时截图覆盖所有显示器的完整虚拟桌面（多屏按实际桌面布局拼合成一张全屏图），同时尽量附带当前/最近窗口的标题、网址和文字。在“完全开放”下也可以把图片、文件拖进窗口，或在消息里写文件名让 Jimi 读取。当前版本还支持**桌面自动化**：你可以直接说“点那个安装按钮”“在表单里填好这些内容”“帮我操作记事本”，Jimi 会按窗口观察，优先通过可访问性控件调用按钮、填写表单、输入文字，没有控件时再用窗口截图坐标点击，并支持按键、滚动、拖拽、切换窗口和启动本机应用。

![主界面](docs/01-pill.png)

## 直接使用

从 [GitHub Releases](https://github.com/HHZalive/Jimi/releases) 下载 `Jimi-<版本>-win32-x64.zip` 并解压，或在仓库中安装依赖后运行 `npm start`。

- 双击解压目录根部的 **`Jimi.exe`** 启动；从发布包根目录的 `Jimi.exe` 启动时会自动转交给 `%LOCALAPPDATA%\Jimi\` 下的安装副本，以保证托盘图标正常注册。解压目录中的 `LICENSE`、`THIRD_PARTY_NOTICES.md` 以及 `Jimi-win32-x64\` 下的 `LICENSE`、`LICENSES.chromium.html` 是开源与第三方许可文件，请随程序一起保留。
- 从源码运行：安装 Node.js 22+ 后执行 `npm install`、`npm start`，详见下方“开发与打包”。

- 程序已安装到 `%LOCALAPPDATA%\Jimi\`，桌面快捷方式 `Jimi.lnk` 指向安装副本；`release\Jimi.exe` 从其他目录双击时也会自动转交给安装副本，以保证托盘图标能正常注册。
- 首次打开若出现 Windows SmartScreen 提示（未做代码签名），点“更多信息 → 仍要运行”即可。
- **首次使用先配置 AI**：点胶囊右侧的齿轮图标，先在“API / 本地 / 网页”三个类别中选一个，再选择具体来源、填写 API Key 和模型，点“测试连接”后“保存并应用”。默认是 API → DeepSeek 官方，Key 需要自行填入；想用网页额度时切到“网页”类别，在 DeepSeek / GPT / Claude / Gemini 卡片里选一个并登录自己的网页账号。

### 托盘图标与后台运行

- 托盘图标是蓝底白色 **J**。左键单击显示 / 隐藏主窗口；右键菜单包含“显示/隐藏 Jimi”“新建对话”“允许操作电脑”“设置…”“始终置顶”“开机自动启动”“退出 Jimi”。
- 关闭窗口（`Esc`、`↓` 按钮或 `Alt+F4`）只是最小化到托盘后台运行；要彻底退出，请右键托盘图标选“退出 Jimi”，也可以打开设置页点击底部的“退出 Jimi”。
- 全局快捷键 `Ctrl + Alt + J`（新增，推荐）或 `Ctrl + Alt + Space`（原快捷键）可随时唤醒 / 收起；窗口隐藏到托盘或其他程序获得焦点时会直接呼出并聚焦。
- **找不到托盘图标时**：Windows 10 默认会把新出现的图标收进任务栏 `^` 折叠区。打开“设置 → 个性化 → 任务栏 → 选择哪些图标显示在任务栏上”，把 `Jimi.exe` 改为“显示图标和通知”即可。本机已设为直接显示，蓝色 J 图标会固定在任务栏通知区域。
- 托盘由 Electron 主进程统一通过原生 `Tray` API 创建（启动器不再注册第二个 WinForms `NotifyIcon`，避免外部图标未显示或出现双图标）；主窗口与启动器需从 `C:\Users\...\AppData\Local\Jimi\` 运行；如果把程序放在带低完整性标签的目录（例如部分 `E:\` 工作目录）运行，Windows 可能阻止注册托盘图标，此时仍可在设置页底部退出。

## 操作方式

| 操作 | 说明 |
| --- | --- |
| 回形针图标（发送按钮左侧） | 选择图片或文件作为附件；也可以把图片、文件直接拖进窗口，松手后显示附件条 |
| 回形针 / 拖动文件到窗口 | 最多添加 8 个附件；图片会预览缩略图并随消息一起发送，文本/代码文件自动读取内容；点附件右侧 `×` 可移除 |
| 在消息里写文件名 | 例如“帮我读桌面上的 某文件.txt”：完全开放时自动在桌面、文档、下载查找并读取；限制区域时只在该区域内查找，不需要先拖入 |
| `Enter` | 发送；`Shift+Enter` 换行 |
| 输入框右侧圆形箭头按钮 | 发送；回答生成中会变成“停止” |
| 滑杆图标（选项面板） | 在胶囊下方展开：切换当前模型、思考强度（关闭/低/中/高）、权限（完全开放 / 限制区域 / 仅限聊天）；展开与收起时输入胶囊保持在屏幕原位，不会向上被顶高（下方空间不足时才自动上移避让）；点“获取”可从当前来源拉取模型列表 |
| `+` | 开始新对话（清空当前记录） |
| 设置图标 | 打开完整设置窗口（AI 来源、Key、模型、思考强度、系统提示词、权限、桌面行为） |
| `↓` / `Esc` | 隐藏到系统托盘，后台继续；选项面板打开时 `Esc` 先收起面板 |
| 拖动胶囊空白处 / 左侧 J 图标 / 底部状态行 | 自由移动窗口（输入框与按钮不触发拖动），水平位置和底边锚点自动记住 |
| 托盘图标单击 | 显示 / 隐藏主窗口；右键打开托盘菜单 |
| `Ctrl + Alt + J` / `Ctrl + Alt + Space` | 全局唤醒 / 收起（任何时候都可用） |
| 胶囊底部状态行 | 位于黑底胶囊内部、输入行下方，显示当前来源、模型、思考强度、权限与连接状态 |

![快捷选项面板](docs/02-options-panel.png)

### 桌面自动化（点击、输入与操作其他软件）

开启“允许操作电脑”（默认开启）后，你可以用自然语言直接指挥 Jimi 操作本机界面：

- **工作方式**：按 DeepSeek-V4.1-Flash 强化后的 Computer Use 方法，使用 OpenAI 兼容的 `tools / tool_calls` 多步循环，**以目标窗口为单位**观察和操作：每次工具批次后，Jimi 只截取当前目标窗口，并用 Windows UI Automation 读取该窗口的可交互控件列表（`element_id`、类型、名称、当前值、可用操作），把窗口截图 + 控件列表一起发回模型；最多 24 步 / 60 次工具调用，可随时点停止。
- **语义控件优先**：模型优先用 `desktop_invoke` 调用“保存”“确定”“取消”等按钮和菜单/链接，用 `desktop_set_value` 填写输入框/文件名并读回校验，用 `desktop_type(element_id)` 向记事本编辑区等控件输入中/日/英文。每次观察的 `element_id` 只对当次有效；界面变化或弹出“另存为”等对话框后，客户端会自动观察新窗口并把旧编号作废，避免拿旧坐标乱点。
- **内置 14 个工具**：`desktop_windows`（列出可见窗口）、`desktop_screenshot`（截取覆盖所有显示器的完整虚拟桌面截图）、`desktop_launch`（启动应用或文件）、`desktop_observe`（窗口截图 + 控件列表）、`desktop_invoke`（调用控件）、`desktop_set_value`（填写控件并读回）、`desktop_click`（按 `element_id` 或截图坐标点击）、`desktop_move`、`desktop_type`、`desktop_key`（Enter、Tab、Esc、方向键、F1–F24 及 Ctrl/Alt/Shift/Win 组合键）、`desktop_scroll`、`desktop_drag`、`desktop_focus`、`desktop_wait`。
- **多屏与坐标**：用户问当前屏幕/桌面/多屏内容时，模型可调用 `desktop_screenshot` 获取所有显示器的完整虚拟桌面截图（按虚拟桌面坐标布局拼接）；`desktop_observe` 仍返回目标窗口截图与语义控件，保证按钮/输入框操作稳定。坐标兜底使用最新一次观察返回的截图坐标：窗口观察对应窗口截图，全屏观察对应整张虚拟桌面截图，客户端自动换算为实际屏幕坐标。没有先观察就点击会被拦截，防止盲点。发送给模型的窗口截图按最长边 1600px、全屏截图按最长边 2400px 压缩。
- **执行时界面反馈**：胶囊里会实时显示当前步骤，例如“观察窗口”“填写控件”“调用控件”“输入文字”及完成 / 出错 / 已停止状态。执行工具和截屏的瞬间，Jimi 窗口会临时透明并允许鼠标穿透；任务结束后自动恢复置顶与显示。
- **典型例子（已实测）**：“打开记事本，输入「おじんじんは美味しいです」，改名叫哦金金，并把文件后缀改为 .md 文件”。Jimi 会 `desktop_launch notepad` → 读取记事本控件 → 向编辑区输入日文 → `Ctrl+Shift+S` → 自动观察“另存为”对话框 → `desktop_set_value` 给文件名填完整路径 → `desktop_invoke` 保存(S) → 核对窗口标题变成“哦金金.md - 记事本”。
- **开关**：设置 → 桌面行为 → “允许操作电脑”，或右键托盘菜单里的“允许操作电脑”。关闭后会立即中止正在运行的桌面任务，只保留对话与读取能力。
- **不可逆操作**：默认系统提示词要求模型在执行删除、提交表单、付款、覆盖文件等不可逆操作前先用文字向你确认；涉及重要数据时请留意它的操作过程。
- **依赖与限制**：桌面自动化通过随包内置的 Windows PowerShell 5.1 脚本 `automation-helper.ps1`（Win32 窗口枚举/PrintWindow/SendInput、UIA 控件树与语义 Pattern）执行，不需要额外安装 Python 或 Node 模块。需要管理员权限的窗口（UAC 提权界面）可能无法被普通权限进程点击或输入；Windows 锁屏界面也无法操作；`desktop_launch` 只启动程序/打开文件，不提供直接执行命令行脚本的工具。

### 当前窗口与网页感知

- **默认按需读取，不会每条消息都截屏**：普通聊天不读取窗口、不截屏，也不会弹出“已读取当前屏幕”的提示。
- 只有当你在这条消息里明确要求查看屏幕/当前页面/桌面时才读取，例如“帮我总结当前页面”“看看我的屏幕”“桌面上有什么”“翻译这个界面”“识别当前页面”；模型在需要屏幕信息时也可以主动调用 `desktop_screenshot` 读取所有显示器。
- 读取顺序：先用 Windows UI Automation（DPI 感知，保证 125% 等缩放下截图完整不被裁切）读取**窗口标题、当前标签页网址、页面正文文字**，并截取所有显示器的完整虚拟桌面；文字层不足时还会用本机 Windows OCR 识别中/日/英文字作为兜底。
- 如果窗口没有可读文字层（老式安装程序、游戏界面、自绘控件、图片界面等），Jimi 会在本轮请求中把**覆盖所有显示器的整屏截图**作为多模态图片（`image_url`）发给 AI 模型；用户如果是在桌面发问、没有合适的窗口可读，也会直接发送所有屏幕拼合的完整桌面截图，而不是把某个后台窗口当成当前画面。本机已实测 `deepseek-flash` 可识别图片文字。
- 双屏/多屏：按需读取时使用 Windows 虚拟桌面坐标完整截取所有显示器并按实际相对位置拼成一张图；`desktop_screenshot` 工具同样返回整块虚拟桌面截图。`desktop_observe` 仍以目标窗口为单位读取 UIA 控件和窗口截图，避免控件坐标被多屏缩放干扰。
- 如果当前模型不支持图片输入（接口返回明确的“不支持图片/多模态”错误），Jimi 会自动去掉图片并用纯文字上下文重试一次，同时提示模型图片已被忽略；也可在设置里换 GPT / Gemini / Claude 等支持视觉的模型。
- 如果只有一个浏览器标签页文字很少但仍有网址，会按文字上下文处理；只有截图、没有任何可读文字时，仍然保留窗口标题并把截图发给模型。
- 读取当前/最近使用窗口的标题、网址和文字时会跳过 DWM 隐藏/挂起（cloaked）的窗口；找不到可用窗口时按“桌面”处理并截取所有显示器。临时截图保存在数据目录的 `context\current-screen.png`。
- 页面/窗口内容只随**当次请求**发送给当前 AI 服务，不写进对话记录；只有按需读取时才会短暂提示“已读取当前屏幕：…”（附带截图时会标注“含截图”）。
- 可在“设置 → 桌面行为 → 每条消息自动读取屏幕”切换为每条消息都自动读取（默认关闭）；关闭状态下就是按需读取，只有你要求看屏幕、当前页面或桌面时才读取。
- 如果希望 Jimi 不光“看”当前页面，还能自动点击按钮、填写表单或操作其他软件，直接说出目标即可，例如“打开记事本，输入两行测试文字”“帮我把当前窗口里的表单填好并提交”。详见下面的“桌面自动化”一节。

### 图片、文件与桌面文件读取

- **拖入或选择文件**：把图片、文本、代码、Markdown、JSON、CSV、日志等拖到 Jimi 窗口任意位置，会出现“松开即可读取图片 / 文件”的覆盖层；也可以点胶囊里的回形针按钮选文件。最多一次 8 个，单文件上限 24MB；附件条出现在输入框上方，支持移除，可以只发附件不发文字。
- **图片**：显示缩略图并压缩到最长边 1600px，随消息以 `image_url` data URL 发给支持视觉的模型；若模型不支持图片会自动降级重试。本地 Windows OCR 识别出的文字也会作为辅助信息一并提供（OCR 不保证准确，以视觉模型读图为主）。
- **文本类文件**：自动按 UTF-8 / UTF-16 / GBK 解码，内容放在 `[本地文件：文件名]` 块中注入当次请求；单文件最多 18000 字、整轮最多 36000 字，超出部分会截断。对话记录只保留文件名/类型等元数据，不保存正文。
- **二进制文件**（如 exe、zip、mp3、pptx）：当前只把文件名、路径、类型和大小告诉模型，不会解析其中内容；需要读取这类文件请先转成图片/文本，或使用支持该格式的工具。
- **文件名自动定位**：完全开放时，在消息里写出完整文件名、带扩展名的文件名或完整路径（例如“读取 桌面便签.txt”），Jimi 会在“桌面、文档、下载”里匹配并读取内容；只写不带扩展名的文件名主体时，需要附近有明确“读取 / 看看 / 分析 / 打开”等意图才会匹配，普通聊天里提到“Jimi”等词不会误附加文件。自动匹配默认排除 `.lnk`、`.exe`、`.bat`、`.cmd` 等快捷方式和程序文件（这类文件可以手动拖入）。如果只说“看看桌面上有什么文件”，会附带桌面顶层文件列表帮助模型选择。限制区域时只在该区域内查找。找不到时会直接说明，不再编造假工具调用。
- 系统提示词会明确告知模型可以直接使用随消息附带的屏幕上下文、本地文件和图片，并禁止输出 `<|DSML|>`、`tool_calls`、`glob` 等伪工具调用标记。

![附件与文件读取](docs/10-attachments.png)

## AI 来源

打开设置页后，AI 来源收纳为 **API / 本地 / 网页** 三个类别标签，共 10 个具体来源：API 类别 8 个云端来源、本地类别 1 个“本地模型”、网页类别 4 个网页账号服务。API 与本地模型继续使用各自独立的 `Base URL`、模型名和 API Key；API Key 用 Windows 系统加密（Electron `safeStorage` / DPAPI）保存在本机，界面不回显明文，也不会发给所填地址之外的服务器。网页类别在 Jimi 内启动仅监听 `127.0.0.1` 的 OpenAI 兼容反代，选择服务卡片并登录自己的官方网页账号后调用对应网页额度；四个服务分别保存登录态，不占用原来的 8 个 API 配置，也不需要把网页凭据填进 API Key 输入框。

| 来源 | 默认 Base URL | 默认模型 | API Key |
| --- | --- | --- | --- |
| DeepSeek 官方 | `https://api.deepseek.com/v1` | `deepseek-flash`（V4.1 Flash） | 需要，自行填写 |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `glm-5.2` | 需要，自行填写 |
| Kimi | `https://api.moonshot.cn/v1` | `kimi-k3` | 需要，自行填写 |
| GPT（OpenAI） | `https://api.openai.com/v1` | `gpt-4.1-mini` | 需要，自行填写 |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-3.8-flash` | 需要，自行填写 |
| Claude | `https://api.anthropic.com/v1` | `claude-sonnet-4-6` | 需要，自行填写 |
| 通义千问 Qwen | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` | 需要，自行填写 |
| MiniMax | `https://api.minimax.cn/v1` | `MiniMax-M3` | 需要，自行填写 |
| 本地模型（llama.cpp 默认） | `http://127.0.0.1:8080/v1` | `local-model` | 不需要 |
| 网页账号额度（GPT / Claude / Gemini / DeepSeek） | Jimi 启动时自动分配 `http://127.0.0.1:<随机端口>/v1` | 见下方各网页模型 | 不需要；在独立登录窗口登录自己对应的网页账号 |

- DeepSeek 官方内置候选为当前 API 模型名 `deepseek-flash`（对应 DeepSeek-V4.1-Flash）与 `deepseek-v4-pro`（对应 DeepSeek-V4-Pro）；思考模式改由“思考强度”（关闭/低/中/高）控制，不再切换旧模型名。
- 点模型输入框右侧的“获取模型”可从当前来源的 `/models` 拉取列表，并与内置常用模型合并排序；获取后会自动展开模型列表，点击任意一项即可选中（也可随时点输入框右侧箭头展开，或直接手动输入模型名）。列表较长时右侧有可见滚动条，可上下滚动；超长模型名会自动换行，不会裁切右侧内容。各来源的默认模型只是起点，服务商更新型号后直接在模型框里改即可。
- **网页类别（4 个网页账号服务）**：切到“网页”类别后，用四张服务卡片切换 DeepSeek / ChatGPT / Claude / Gemini；选中服务后登录自己的账号并选择模型，不需要填写 Base URL 或 API Key。DeepSeek 在 Jimi 内置登录窗口登录；GPT / Claude / Gemini 因为 Google 不允许在内嵌 Chromium 中登录，改用本机受支持的 Google Chrome / Microsoft Edge 打开官方登录页（自动优先使用 Chrome，其次 Edge），在外部浏览器登录完成后回到 Jimi 会自动读取该服务的 Cookie 并导入独立分区 `Partitions\jimi-web-<服务>`，随后关闭这个专用登录窗口。登录凭据以系统加密保存登录标记，真实 Cookie 留在独立 Chromium 分区，不写入对话、不回传设置页。再次点“重新登录 / 切换账号”可重新打开外部浏览器或官方页面换号，“退出网页账号”会清除当前服务的内置会话、登录标记和专用外部浏览器 profile，不影响其他网页服务和原 API 配置。
  - **GPT（`gpt-web-default`）**：用系统 Chrome / Edge 打开 `chatgpt.com` 登录（可正常使用 Google 登录），登录 Cookie 导入 Jimi 后，在独立隐藏的 Chromium 会话窗口中驱动官方网页输入框、发送按钮并读取助手正文，由官方页面自身完成 Sentinel / Turnstile 校验，不伪造私有会话接口；同时兼容旧版 `data-message-author-role` 与新版 `markdown-prose-text` 消息结构。
  - **Claude**：用系统 Chrome / Edge 打开 `claude.ai` 登录（也可使用 Google 登录），Cookie 导入独立分区后使用；模型为 `claude-web-haiku-5-5`（默认）、`claude-web-sonnet-5-5`、`claude-web-sonnet-5`、`claude-web-opus-3`（需付费套餐），经官方网页 completion SSE 读取正文与 thinking。若当前账号套餐不支持所选模型，会直接提示换用 Haiku / Sonnet，而不再误报为 Cloudflare 拦截。
  - **Gemini**：用系统 Chrome / Edge 打开 `gemini.google.com` 登录，登录 Cookie 导入独立分区后使用；在独立隐藏的 Chromium 会话窗口中操作官方网页的输入框、发送/停止按钮并读取 `model-response-text` 正文，避免直接调用 StreamGenerate 被 Google 异常流量校验返回 429。列表保留 `gemini-web-3-8-flash`（默认）、`gemini-web-3-5-flash-lite`、`gemini-web-3-1-pro` 三个网页档位，实际使用该账号当前可用的网页模式（通常为“自动”）。
  - **DeepSeek**：打开 `chat.deepseek.com` 登录；模型为 `deepseek-web-default`（默认）与 `deepseek-web-expert`，自动完成会话创建、DeepSeekHashV1 工作量证明与网页流式正文/思考解析。
  - 反代每次启动使用随机端口和随机桥接密钥，只接受 Jimi 主进程携带桥接密钥的回环请求；按请求模型 ID 自动路由到对应服务及该服务的登录凭据。网页额度由各官方网页端的实际规则、人机验证和账号状态决定。网页来源只做文字与读图 OCR 文字类工作：Jimi 不会向网页端发送 `tools` 工具定义，也不会启用桌面自动化；系统提示词会明确说明不能点击、输入、打开或控制软件，用户要求操作电脑时建议切换到 API 或本地模型。图片附件和屏幕截图不会以原始 `image_url` 发送，而是先在本地用 Windows OCR 提取文字后交给网页模型阅读（纯画面且无文字时无法识别，需要视觉模型请切换到 API 或本地模型）。
  - **网页通道网络与代理**：GPT / Gemini / Claude 通常需要可用的国际网络出口。Jimi 会自动探测 `JIMI_WEB_PROXY` / `HTTPS_PROXY` 等环境变量、已启用的 Windows 系统代理，以及常见本机 HTTP 代理端口（iKuuuVPN 的 12000–12010 动态端口、Clash 7890/7897、v2rayN 10809/10808、1080、8080），并通过 HTTPS CONNECT 验证可用性；探测成功后，Node 请求、隐藏 Chromium 会话和系统 Chrome / Edge 登录窗口统一走该代理，DeepSeek 仍保持直连。每次网页请求前会重新确认当前代理，因此 **iKuuuVPN 重连后端口从 12002 变成 12003（或 12000–12010 内其他值）时无需重启 Jimi**，下一次发送会自动切换；如果 VPN 短暂断线，等待恢复后重试即可。若本机存在带认证或 SOCKS5 的自定义代理，可先设置受支持的环境变量 `JIMI_WEB_PROXY=http://主机:端口`（不含认证）后再启动。
- **本地模型**：在连接配置顶部选择“部署渠道”，会自动填入对应默认地址和启动提示：
  - **llama.cpp（llama-server）**：`http://127.0.0.1:8080/v1`，示例 `llama-server -m 模型.gguf --port 8080 -c 8192`
  - **Ollama**：`http://127.0.0.1:11434/v1`，`ollama serve` 后用 `ollama pull 模型名`，模型名如 `qwen3:8b`
  - **LM Studio**：`http://127.0.0.1:1234/v1`，在 Developer / Local Server 页面启动服务
  - **vLLM**：`http://127.0.0.1:8000/v1`；**SGLang**：`http://127.0.0.1:30000/v1`
  - **KoboldCpp**：`http://127.0.0.1:5001/v1`；**LocalAI**：`http://127.0.0.1:8080/v1`
  - **Text Generation WebUI**：`http://127.0.0.1:5000/v1`（启动加 `--api`）；**Jan**：`http://127.0.0.1:1337/v1`
  - **自定义（OpenAI 兼容）**：任意兼容 `/v1/chat/completions` 与 `/v1/models` 的地址，适合 Xinference、LiteLLM 等其他方案
- 本地推理参数（选中“本地模型”时显示，位于连接配置下方）：
  - **上下文长度（tokens）**：默认 8192，`0` 表示不限制；用于限制客户端保留并发送的历史上下文长度，Ollama 还会作为 `options.num_ctx` 发送。服务端实际上下文窗口仍由启动参数/加载设置决定（如 llama.cpp `-c`、vLLM `--max-model-len`、LM Studio 的 Context Length），建议二者保持一致。
  - **最大输出 tokens**：`> 0` 时作为 `max_tokens` 发送，`0` 使用服务端默认。
  - **温度 / Top P**：留空不发送，由服务端默认值决定；填写后作为 `temperature` / `top_p` 发送。
  - **发送思考强度参数**：默认开启，会把“思考强度”映射为 `reasoning_effort` 与 `chat_template_kwargs`；某些不支持这些字段的部署方案可取消勾选。
  - **自定义请求参数（JSON 对象）**：会合并进 `/chat/completions` 请求体（如 `{"seed": 42, "repeat_penalty": 1.05}`），优先级高于自动生成的同名参数。
- 旧配置迁移：若旧配置中选中的是非“完全开放”的工作区目录，会迁移为“限制区域”并保留该目录；其他旧配置迁移为“完全开放”，旧的工作区/常用文件夹字段会被移除。
- 旧版本（流光桌面助手 / DeepSeek Harness / 硅基流动 / Ollama / LM Studio 版本）的配置会自动迁移：`dsh` 来源归为 DeepSeek 官方直连；旧 `llamacpp` 来源并入“本地模型”，部署渠道默认 llama.cpp，原有地址、模型与 Key 保留；已下线的硅基流动、Ollama、LM Studio 旧独立配置会被忽略；仍在列表中的 DeepSeek、智谱 GLM、Kimi、GPT、通义千问已保存的地址、模型与 Key 继续沿用，Gemini、Claude、MiniMax 自动补齐默认配置。DeepSeek Harness 相关代码与配置项已全部移除。
- DeepSeek 已停止使用的旧模型别名 `deepseek-chat`、`deepseek-reasoner` 以及旧 V4-Flash 名称会在加载配置时自动改为 `deepseek-flash`，已保存的 API Key 不受影响；是否思考改由“思考强度”决定。

### 思考强度

同一套“关闭 / 低 / 中 / 高”会按来源和所选模型映射为各自支持的参数：

| 来源 | 关闭 | 低 / 中 / 高 |
| --- | --- | --- |
| DeepSeek 官方 | `thinking: {type: "disabled"}`，`reasoning_effort: "none"` | `reasoning_effort` 分别为 `low` / `high` / `max`，并开启 `thinking` |
| 智谱 GLM | `thinking: {type: "disabled"}` | `thinking: {type: "enabled"}` |
| Kimi | K3 系列无法真正关闭，退到 `reasoning_effort: "low"`；K2.6 用 `thinking: {type: "disabled"}`；K2.7 保持开启 | K3 系列 `reasoning_effort` 分别为 `low` / `high` / `max`；K2.6 / K2.7 用 `thinking: {type: "enabled"}`；旧 moonshot-v1 不传思考参数 |
| GPT（OpenAI） | 不发送思考参数（普通 GPT 模型本身不支持关闭） | 仅 `o1` / `o3` / `o4` / `gpt-5` 等推理模型发送 `reasoning_effort: low/medium/high`；普通 GPT 模型不传该参数 |
| Gemini | `reasoning_effort: "none"`（仅 2.5 系列支持关闭，2.5 Pro 与 Gemini 3 会忽略） | `reasoning_effort` 分别为 `low` / `medium` / `high` |
| Claude | `thinking: {type: "disabled"}` | `thinking: {type: "enabled", budget_tokens: 2048/4096/8192}` |
| 通义千问 Qwen | `enable_thinking: false` | `enable_thinking: true`，`thinking_budget` 分别为 2048 / 4096 / 8192 |
| MiniMax | 不发送通用思考参数（M 系列自带思考行为，强度由模型自身决定） | 同左 |
| 本地模型（各部署渠道） | 默认发送 `reasoning_effort: "none"`，`chat_template_kwargs.enable_thinking: false` | 默认发送 `reasoning_effort` 对应强度，`chat_template_kwargs` 开启思考并带预算；可在本地参数中取消“发送思考强度参数” |
| 网页账号额度（GPT / Claude / Gemini / DeepSeek） | DeepSeek 发送 `thinking_enabled: false`；Claude 普通模型 `thinking_mode: off`；Gemini 标准思考；GPT 由网页默认模型自行决定 | DeepSeek 发送 `thinking_enabled: true`；Claude 映射 `effort` / `thinking_mode: auto`；Gemini 映射扩展思考；GPT 由网页默认模型自行决定 |

实际是否输出思考过程还取决于所选模型本身是否支持；部分模型或旧模型会忽略上述参数。

### 提示词与权限

- 默认系统提示词完全开放：不设话题、篇幅或表达方式限制，直接、主动、完整地解决问题；旧版默认提示词在升级时自动迁移，用户自定义过的提示词保持不变。
- 权限分三档，既写入系统提示词，也在程序侧实际限制：
  - **完全开放（默认）**：可访问整台电脑。文件自动查找覆盖桌面、文档、下载及任意用户指定路径；可按需触发或自动读取屏幕；开启“允许操作电脑”后可使用桌面自动化工具。
  - **限制区域**：必须在设置中选择一个存在的文件夹。只能读取、拖入或自动匹配这个文件夹及其子文件夹内的文件，区域外附件会在添加或发送时被拒绝；不读取屏幕、不提供桌面自动化工具，系统提示词会附带该文件夹路径与顶层条目名称。
  - **仅限聊天**：不发送任何本地文件、屏幕上下文或桌面工具；附件按钮禁用，拖入文件会提示切换权限；系统提示词会明确告知模型当前只能纯文字对话。
- “允许操作电脑”和“每条消息自动读取屏幕”只在“完全开放”权限下生效，其他权限下设置页与托盘中的对应开关会禁用/置灰。
- 在设置页切换权限并保存、或在胶囊选项面板切换权限时，如果当前有任务在执行，会中止旧任务，避免旧权限下的操作继续执行。

![API 对话效果](docs/04-chat.png)

## 设置界面

![设置界面](docs/03-settings.png)

- **AI 来源**：三标签收纳（API / 本地 / 网页）；API 类别显示 8 个云端来源卡片，本地类别显示“本地模型”，网页类别显示 DeepSeek / GPT / Claude / Gemini 四张网页账号卡片；连接配置（Base URL、模型、API Key、显隐切换、清除 Key、测试连接）；选中“本地模型”时额外显示部署渠道与本地推理参数（上下文长度、最大输出、温度、Top P、是否发送思考参数、自定义请求 JSON）；选中网页服务时显示对应登录状态与登录/切换/退出按钮以及该服务的模型列表，并隐藏不需要手工填写的 Base URL 和 API Key。设置页底部始终有“退出 Jimi”按钮。
- **模型与对话**：思考强度、权限（完全开放 / 限制区域 / 仅限聊天）；选择“限制区域”时显示文件夹路径输入与“选择文件夹”按钮，并校验目录必须存在。
- **系统提示词**：可查看当前生效的开放默认提示词、直接编辑或点“恢复默认”；保存后下一轮对话立即使用自定义提示词，留空保存也会恢复默认。选择权限时，权限范围说明会自动追加在提示词之后。
- **桌面行为**：始终置顶（默认开启）、每条消息自动读取屏幕（默认关闭；关闭时只在消息要求看屏幕/当前页面/桌面时才按需读取；仅完全开放权限下生效）、允许操作电脑（默认开启，允许 Jimi 截屏、点击、输入、拖拽和操作其他软件；关闭会中止正在执行的任务；仅完全开放权限下生效）、开机自动启动（默认关闭，通过 Windows 登录启动项以后台隐藏方式启动）。
- 设置窗口按 `Esc` 或点右上角 × 只关闭设置窗口，Jimi 仍常驻托盘。
- 胶囊选项面板里的改动（模型、思考强度、权限）会立即写入配置并同步到设置页；设置页保存后也会立即刷新胶囊上的来源、模型和标签。

![系统提示词设置](docs/06-prompt-settings.png)

![快捷切换模型与思考强度](docs/05-quick-options.png)

## 数据与日志

数据目录按以下顺序选择第一个可写的：

1. 环境变量 `DESKTOP_ASSISTANT_DATA_DIR=<绝对路径>`
2. `%APPDATA%\Jimi`
3. `%LOCALAPPDATA%\Jimi\data`
4. 打包模式下的 `Jimi-win32-x64\data`（便携目录）

- `config.json`：版本 5 配置，包含 AI 来源、各来源设置（本地模型含部署渠道与推理参数，网页账号来源含回环反代地址、模型、当前网页服务 `webProvider` 与四个服务各自的加密登录记录 `webAccounts.<服务>.authEnc`，并兼容旧 `webAuthEnc`）、思考强度、系统提示词、权限模式与限制区域目录、窗口锚点、置顶 / 屏幕感知 / 自启开关和加密后的 API Key。
- `Partitions\jimi-web-deepseek\`、`jimi-web-gpt\`、`jimi-web-claude\`、`jimi-web-gemini\`：各网页服务独立的 Chromium 持久化分区（Cookie、站点本地存储等）；退出某个网页账号时只清除该服务分区并清理缓存，不进入对话记录或发布包。回环反代的随机桥接密钥只存在内存中，不写入配置。
- `conversation.json`：当前对话记录（重启后自动恢复）。
- `context\current-screen.png` / `context\current-screen.json`：最近一次屏幕感知的临时全屏截图与读取结果（覆盖所有显示器；每轮覆盖，文字不足时会随当次请求发送给模型，但截图、页面正文和文件正文不会写入对话记录）。
- `helpers\context-helper.ps1` / `helpers\ocr-helper.ps1`：本地窗口读取与图片 OCR 脚本（随包内置的副本，用于 UI Automation + Windows OCR 兜底）。
- `helpers\automation-helper.ps1` / `helpers\JimiNative.dll`：桌面自动化常驻 PowerShell 助手脚本及其预编译的 .NET Win32 原生助手（窗口枚举、UIA 控件树与语义动作、窗口截图 PrintWindow、鼠标键盘、拖拽、启动应用、切换窗口；DLL 用于避开 Electron 子进程无法运行时 `Add-Type` 编译的问题）。
- `automation\screen-<guid>.png`：桌面自动化期间每次观察目标窗口生成的窗口截图（每次使用唯一文件名，只保留最新一张，作为工具结果发回模型，不写入对话记录）。
- `app.log`：出错时的诊断日志。

## 卸载

发布包根目录和安装目录中都带有 **`Uninstall.exe`**（托盘菜单不常驻，单独运行即可）：

1. 双击 `Uninstall.exe`，在确认框中点“是”（会先结束正在运行的 Jimi）；
2. 自动清除：开机自启注册表项、桌面/开始菜单快捷方式、`%APPDATA%\Jimi`（加密 API Key、对话记录、屏幕/自动化截图、缓存、日志）、`%LOCALAPPDATA%\Jimi`（安装副本）、`%TEMP%\JimiAutomation`；
3. 随后自动删除解压目录中的 Jimi 程序文件与卸载器自身；若解压到了“下载”等公共目录，只删除 Jimi 相关项，不会删除整个目录。

静默卸载（不弹确认框，适合脚本）：`Uninstall.exe --silent`。

> 若只删除解压文件夹而不运行卸载器，`%APPDATA%\Jimi` 中的 API Key、对话与截图仍会保留，需要手动删除。

## 开发与打包

环境要求：Windows 10/11、Node.js 22+、npm。

```powershell
npm install          # 安装开发依赖（Electron 45.8.2 等）
npm start            # 开发模式启动
npm test             # 图片辅助 + 网页协议/存储纯 Node 测试
npm run test:images  # 图片发送与网页图片抓取测试
npm run test:e2e     # 端到端测试（含模拟 API、10 个来源、快捷选项、屏幕感知、桌面自动化工具循环与取消/降级）
npm run test:web     # 网页额度专项：四服务协议/路由/存储 + Electron 登录、GPT 网页会话、多服务切换、流式对话与退出全链路（全本地模拟，不接触真实账号）
npm run pack         # 重新打包到 release\、生成发布压缩包，并自动安装到 %LOCALAPPDATA%\Jimi
npm run pack:release # 只生成 GitHub 发布包 release\Jimi-<版本>-win32-x64.zip，不覆盖本机安装
npm run install:app  # 仅重新安装已有 release 产物
```

- 发布包不会包含任何用户配置、会话记录或 API Key：API Key 只保存在 `%APPDATA%\Jimi\config.json`，打包时脚本会清理并校验 `data/`、`config*.json`、`conversation.json` 与日志文件。
- 发布给其他用户时上传 `release\Jimi-<版本>-win32-x64.zip`（例如 `Jimi-1.0.1-win32-x64.zip`）即可；对方解压后双击 `Jimi.exe` 启动，卸载时双击同目录的 `Uninstall.exe`。

- 测试会独占命名管道 `\\.\pipe\Jimi-Tray-v1` 和系统全局快捷键；运行 `npm run test:e2e` 前请先从托盘退出正在运行的 Jimi，否则快捷键断言可能被真实实例占用而失败。
- `npm run test:e2e` 与 `npm run test:web` 均使用 `.tmp-test-data` 下的隔离数据目录；需要保留测试截图时加 `E2E_KEEP=1`（截图分别输出到 `.tmp-test-data/e2e/shots` 与 `.tmp-test-data/web-e2e/shots`）。
- `npm run pack` 时若安装副本正在运行会提示无法覆盖，请先从托盘退出 Jimi 再打包。

打包脚本 `scripts/pack.js`：

- 复用本机 Electron 缓存（无需联网下载），调用 `@electron/packager` 生成 `release\Jimi-win32-x64`，并清除打包产物中的用户配置、会话、日志；
- 校验 Electron 随包的 `Jimi-win32-x64\LICENSE`（Electron MIT 许可）与 `Jimi-win32-x64\LICENSES.chromium.html`（Chromium/V8/Node.js 等第三方许可），并把本项目的 `LICENSE`、`THIRD_PARTY_NOTICES.md` 放入发布目录根部和 `Jimi-win32-x64\resources\`；缺少任一许可文件时打包会直接失败；
- 用系统自带的 `csc.exe` 编译 WinForms 启动器 `release\Jimi.exe`（`scripts\launcher\Launcher.cs`），启动器会附加 `--no-sandbox --launcher-tray` 并转发 `--autostart` 等参数；启动器只负责启动与命名管道，托盘图标、右键菜单与退出都由 Electron 主进程原生 `Tray` 提供；
- 编译卸载器 `release\Uninstall.exe`（`scripts\uninstaller\Uninstaller.cs`），随发布包一起分发；
- 生成并校验 `release\Jimi-<版本>-win32-x64.zip` 发布压缩包（含 `Jimi.exe` 启动器与 `Jimi-win32-x64\`，以及上述许可文件；不含 `data\config.json`）；ZIP 校验会明确检查 Electron 许可、项目 `LICENSE` 与 `THIRD_PARTY_NOTICES.md` 是否齐全；
- 默认调用 `scripts/install.js` 把产物复制到 `%LOCALAPPDATA%\Jimi\`，并把 `LICENSE`、`THIRD_PARTY_NOTICES.md` 复制到安装目录，随后在桌面创建 `Jimi.lnk`；加 `--no-install`（即 `npm run pack:release`）则只生成发布包。

### 开源许可与第三方组件

- 本项目自有代码采用 **MIT License**，完整条款见 [`LICENSE`](LICENSE)。
- 本项目使用开源应用 **Electron 45.8.2** 作为 Windows 桌面运行时（MIT License，Copyright (c) Electron contributors / Copyright (c) 2013-2020 GitHub Inc.）。Electron 的原始 `LICENSE` 与 `LICENSES.chromium.html` 会随 `Jimi-win32-x64\` 分发；本项目 `LICENSE` 与 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) 同时放入发布包根部及 `Jimi-win32-x64\resources\`。
- 运行时依赖 `undici 7.30.5`（MIT）；开发/测试工具 `@electron/packager`、`playwright-core` 不随发布包分发。完整第三方版权与许可文本见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
- Jimi 与 Electron、Chromium、Node.js 项目不存在隶属、合作或背书关系；Electron 名称仅用于说明运行时与开源许可归属。

### 上传到 GitHub 前

仓库已经按 GitHub 开源项目常用格式准备好以下文件：

- `LICENSE`：MIT 开源许可证
- `README.md`：项目介绍、使用说明、AI 来源、权限、开发与打包说明
- `THIRD_PARTY_NOTICES.md`：Electron、Chromium/V8/Node.js、undici 等第三方组件声明
- `CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、`SECURITY.md`：贡献指南、行为准则与安全披露方式
- `.gitignore`：已忽略 `node_modules/`、`release/`、`.tmp-*`、`config.json`、`conversation.json`、日志与环境变量文件
- `.github/ISSUE_TEMPLATE/` 与 `.github/PULL_REQUEST_TEMPLATE.md`：Issue 和 Pull Request 模板

发布版本时运行 `npm run pack:release`（或 `npm run pack`），把 `release\Jimi-<版本>-win32-x64.zip` 上传到 GitHub Releases 即可。请勿把 `%APPDATA%\Jimi`、任何 `config.json`、API Key、网页 Cookie 或测试截图提交到仓库。

### 项目结构

```
LICENSE                   项目 MIT 开源许可证
THIRD_PARTY_NOTICES.md    Electron / Chromium / Node.js / undici 等第三方组件声明
CONTRIBUTING.md           贡献指南与本地测试说明
CODE_OF_CONDUCT.md        社区行为准则
SECURITY.md               安全漏洞披露方式
.github/                  GitHub Issue / Pull Request 模板
src/
  main.js                 主进程：窗口 / 托盘 / 命名管道 / 全局热键 / 数据目录回退 / IPC
  preload.js              contextBridge 暴露 window.desktopAPI
  lib/
    catalog.js            10 个 AI 来源、思考强度选项、权限选项与默认系统提示词
    store.js              config.json（v5）/ conversation.json 读写、迁移与 Key 加密
    openai.js             OpenAI 兼容 SSE、思考参数映射、模型列表、测试连接
    web-catalog.js        四个网页服务及模型目录（模型 ID → 各网页真实模型/哈希映射）
    deepseek-web.js       DeepSeek 网页协议适配：内置纯 JS SHA3-256、DeepSeekHashV1 PoW、会话/挑战、SSE 增量解析
    claude-web.js         Claude 网页协议适配：组织选择、构建戳、gzip completion SSE、思考增量
    gemini-web.js         Gemini 网页协议适配：页面参数、StreamGenerate 表单、模型/思考头、候选正文与 thoughts 解析
    gemini-web-page.js    Gemini 隐藏 Chromium 网页传输：官方输入框、发送/停止按钮、模型回复读取与取消
    chatgpt-web.js        ChatGPT 隐藏 Chromium 网页传输：官方输入框、发送/停止按钮、正文增量读取与取消
    network-proxy.js      网页通道代理自动发现、CONNECT 探测与 undici 代理 fetch 工厂
    web-quota.js          仅本机回环的 OpenAI 兼容额度反代（随机端口、桥接密钥、按模型路由四服务、流式输出、取消与降级提示）
    web-account.js        四服务独立 sandbox 官方登录窗口、持久化会话分区、token/Cookie 登录检测与退出清理
    screen-context.js     当前窗口/网页读取调度与上下文拼装（含纯截图上下文）
    context-helper.ps1   DPI 感知全屏（所有显示器虚拟桌面）截图、窗口文字/网址提取与 OCR 兜底
    attachments.js        附件检查、文本解码、图片转 dataURL、桌面文件名自动定位
    automation.js         桌面自动化工具定义与执行器（真实 / 测试 mock）
    automation-helper.ps1 桌面自动化本地脚本（窗口裁剪截图、UIA 控件树与语义操作、SendInput 键鼠、启动应用与对话框跟随）
    JimiNative.cs / JimiNative.dll  自动化脚本使用的 C# Win32/UIA 原生助手源码与预编译 DLL
    ocr.js / ocr-helper.ps1   图片附件与截图的多语言 Windows OCR 辅助
  renderer/
    index.html / styles.css / app.js / markdown.js     主悬浮胶囊界面与选项面板
    settings.html / settings.css / settings.js          设置窗口
assets/                   应用图标与托盘图标（tray.ico / tray.png，蓝底白 J）
scripts/
  make-icons.ps1          图标生成脚本（PowerShell 7 下运行）
  pack.js                 打包脚本
  install.js              安装到 %LOCALAPPDATA%\Jimi 并创建桌面快捷方式
  launcher/Launcher.cs    启动器与命名管道宿主源码（托盘统一交给 Electron 主进程原生 Tray API）
  uninstaller/Uninstaller.cs 卸载器源码（结束进程 + 清除数据/Key/截图/自启/快捷方式 + 自删）
tests/e2e.js              321 项原有端到端回归检查
tests/web-quota.test.js   网页额度纯 Node 单元与反代联调
tests/e2e-web.js          网页额度 Electron 端到端（本地模拟登录页与模拟网页接口）
tests/e2e-web-multi.js    多服务选择、GPT 网页登录/隐藏页面流式传输与设置页退出端到端
tests/web-mock.js         网页专项测试共用的模拟登录页、DeepSeek / Claude / Gemini 模拟上游与模拟 ChatGPT 页面
release/                  打包产物（Jimi.exe + Uninstall.exe + Jimi-win32-x64\ + 发布压缩包）
docs/                     README 预览图
```

## 已知限制

- 目前只有单一对话，没有多会话列表；点 `+` 会清空当前对话。
- 网页账号额度依赖各官方网页接口、页面结构与登录态，且只支持文字与读图 OCR 文字类工作（不向网页端发送工具、桌面操作或原始图片）；GPT / Claude / Gemini 登录会启动本机受支持的 Chrome / Edge，并创建位于 Jimi 数据目录 `web-login-browser\<服务>` 的专用 profile，通过仅监听 `127.0.0.1` 的临时调试端口读取该服务 Cookie，登录成功后自动关闭浏览器并把 Cookie 导入 `Partitions\jimi-web-<服务>`。如果本机没有 Chrome 或 Edge，这三个服务会提示先安装受支持浏览器；DeepSeek 仍使用 Jimi 内置登录窗口。GPT 与 Gemini 通过真实 Chromium 页面完成官方校验并读取页面正文，Claude / DeepSeek 走各自网页协议；若官方接口、PoW、页面选择器或模型哈希变更，需要更新对应适配器。网页端可能要求人机验证或触发限流，此时请在对应登录页面按提示验证，或改用 API / 本地模型。没有可用代理时，国内网络可能无法连接 GPT / Gemini；Claude 的套餐不支持错误会明确提示换用可用模型。
- 桌面自动化优先采用窗口级观察 + UIA 语义控件；遇到没有可访问性控件的自绘/游戏/远程界面会退回窗口截图坐标，仍可能因画面变化快或元素太小而点偏，可随时点停止或关闭“允许操作电脑”。
- 若从被沙箱或安全软件打上低完整性标签的目录直接启动 Electron（例如某些受控工作目录），Windows 会降低进程完整性，导致它拉起的记事本等程序无法写入桌面/文档目录；日常请使用桌面快捷方式或 `release\Jimi.exe` 启动器（会自动转交到 `%LOCALAPPDATA%\Jimi` 的普通完整性副本）。
- 需要管理员权限的窗口（UAC 提权界面）和 Windows 锁屏界面无法被普通权限的 Jimi 点击或输入。
- 没有先观察窗口（`desktop_observe` / `desktop_launch` 自动观察）就直接用坐标点击、移动或滚动会被拦截并提示重试；`element_id` 只在最新一次窗口观察中有效。
- 二进制文件（exe、zip、pptx 等）只读取文件名与大小，不解析内部内容；PDF/Office 文档需要先转成文本或截图再交给 Jimi。
- 当前窗口感知在读取标题、网址、页面文字失败时会发送截图给模型：支持视觉的模型可识别自绘/俄文等界面，不支持视觉的模型会自动降级为纯文字并提示；本机 OCR 仅覆盖已安装的语言包（本机为中文与日文），不能识别俄文等未安装语言，这类界面主要依赖模型视觉。
- 本机部分自动化/受限会话中 Chromium 沙箱无法启动，因此启动器固定附加 `--no-sandbox`；程序只加载随包内置的本地页面。
- 未做代码签名，首次运行可能被 SmartScreen 或安全软件提示。
- 托盘图标默认可能被 Windows 收进 `^` 折叠区，按上文在任务栏设置中改为“显示图标和通知”即可。
