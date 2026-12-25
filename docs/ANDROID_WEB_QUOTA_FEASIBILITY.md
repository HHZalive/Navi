# Android 网页账号额度可行性报告（P8）

日期：2026-12-25
结论：**Android 1.3.0 不包含网页账号额度**，仅支持 API 与本地模型；设置页与桥接层如实提示“Android 首版暂不支持网页账号额度，请改用 API 或本地模型”。

## 1. 背景与桌面版现状

桌面版（Windows / Linux）的“网页”来源做法是：在主进程内用独立会话分区打开 AI 官网登录页，用户登录自己的账号后，由本机回环反代把请求转发到官网、复用该会话的 Cookie 与页面能力，从而把网页额度当作对话来源使用。它依赖 Electron 的 `BrowserWindow` / `session` 完整浏览器环境，以及可以任意读取该会话 Cookie、拦截响应与改写流式内容的 Node 主进程。

Android 端要求：界面在 WebView 中运行且 CSP `connect-src 'none'`，网络、文件与密钥都在原生层；不绕过验证码、不读取其他应用的 Cookie、不使用“信任所有证书”。在这些约束下，需要逐家评估网页额度能否移植。

## 2. 关键平台差异

1. **Google 账号禁止内嵌 WebView 登录**：Google OAuth 政策与风控会对 embedded WebView 返回 `403 disallowed_useragent`，并要求使用 Custom Tabs 或系统浏览器。因此 Gemini 网页账号无法在应用内 WebView 完成登录；ChatGPT 的“Continue with Google”同样受影响，只能用邮箱/密码或外部浏览器。
2. **Custom Tabs / 系统浏览器与 App 存储隔离**：Custom Tabs 与 Chrome/Edge 共享已登录状态，但 Cookie 保存在浏览器自己的存储里，应用无权读取（这是 Android 沙盒的基本边界）。不通过 root、Chrome 远程调试端口或读取其他应用私有目录，就拿不到会话 Cookie，无法交给本机回环反代。
3. **应用自己的 WebView Cookie 能拿到，但可用性有限**：
   - `CookieManager` 可以取到本 App WebView 内的 Cookie，但这只覆盖能在 WebView 里成功登录的站点；
   - OpenAI / Claude / Gemini 的登录页普遍有 Cloudflare、Turnstile、hCaptcha 或设备指纹校验，WebView 常被判定为自动化环境；出现验证码时不能绕过，只能让用户手动完成，稳定性无法承诺；
   - 即使登录成功，网页反代还需要移植桌面版的响应流改写、工具调用禁用、会话注入、生图与图片抓取等逻辑；这些逻辑依赖 Node 侧对 Chromium 调试协议或网页内部接口的适配，官网页面结构或风控变化就会失效。
4. **原生网络栈与浏览器指纹不同**：桌面反代由真实 Chromium 携带完整浏览器头与 Cookie，Android 若用 OkHttp 转发会话 Cookie，需自行复制全套头与 UA，且 TLS 指纹与浏览器不一致，更容易触发风控；用 WebView 直接加载网页又无法像 Node 那样从容拦截并改写流式响应。
5. **条款与合规**：网页账号自动化访问在部分服务条款中受限；本项目坚持不绕过验证码、不共享/盗用 Cookie、不模拟登录接口，因此不能把“WebView 里能打开登录页”当作可长期依赖的方案。

## 3. 逐家评估

| 网页来源 | WebView 内登录 | 会话复用可行性 | 结论 |
| --- | --- | --- | --- |
| DeepSeek 网页 | 可能可用，但可能触发验证码/WAF | 若只用 App 内 WebView 登录，技术上可取到本 App 的 Cookie 并移植反代；需重写 SSE 解析、会话注入与页面适配，官网结构变化即失效 | 单家可评估，不宜在首版承诺 |
| ChatGPT 网页 | 邮箱登录可能可用，Google 登录被禁；Cloudflare/验证码拦截概率高 | 桌面端依赖网页内部接口与会话网关，Android 需重写且易被风控；生图抓取依赖页面拦截 | 不可承诺，首版不做 |
| Gemini 网页 | **不可行**：Google 禁止内嵌 WebView 登录 | Custom Tabs 不共享 Cookie；无合法途径拿到会话 | 不可行 |
| Claude 网页 | 可能可用，Cloudflare/hCaptcha 频繁 | 会话风控严格，反代需重写并持续跟进 | 不可承诺，首版不做 |

**总体结论**：四家中有明确不可行（Gemini）与高风险（ChatGPT / Claude），无法做到桌面版“四家网页额度开箱可用”的同等体验；若只做个别单家，需要长期维护且仍受风控与验证码影响。因此 Android 首版不提供网页账号额度，统一引导用户使用 API 或本地模型。

## 4. 首版实现行为

- 设置页“网页”分类在 Android 上显示“Android 首版暂不支持网页账号额度”，禁用登录/退出按钮并附说明；主界面未登录提示改为引导改用 API 或本地模型。
- 桥接层 `webLogin` / `webLogout` 返回明确错误：“Android 首版暂不支持网页账号额度，请到“API”或“本地模型”里选择来源。”
- 配置加载时若 `provider` 指向网页来源，自动回落到 `deepseek`；安全配置中网页来源 `hasKey=false`、`loggedIn=false`、各厂商账号均为未登录，不保存任何网页会话。
- 不向模型声明网页相关工具或网页额度提示；`appInfo.android.webQuotaSupported=false` 供页面判断。
- 设置页保存时选择网页来源会被拒绝并提示改用 API 或本地模型。

## 5. 如未来要做的可选路线（均非承诺）

1. **单家试点**：只选 DeepSeek 等能在 WebView 内稳定登录的一家，用 App 内 WebView 登录 + 原生 OkHttp 复用 App 自身 WebView CookieJar（仅限本应用会话，不读取其他应用 Cookie，不绕过验证码）；需单独实现 SSE 转发、页面适配与失败降级，且明确标注实验性。
2. **纯文本、无工具、无生图**：只复用对话流，关闭文件上传、生图与工具定义，降低与官网页面结构的耦合。
3. **不做反代，保留官方 API**：以 API 来源为主，避免条款、风控与维护成本。

在上述路线经过真机验证并能明确告知失效风险之前，Android 端维持“网页账号额度暂不支持”的现状。