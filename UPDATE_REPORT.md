# Navi 1.3.6 更新报告

版本号升至 **1.3.6**（Android `versionCode` 10306）。本次按 Android 端代码审查结果修复 WebView 桥接通信与工具权限耦合等问题，补充桥接与权限矩阵测试。

## 一、WebView 消息桥修复

- `src/renderer/navi-bridge.js` 绑定 `NaviHost.onmessage` 接收 `JavaScriptReplyProxy.postMessage` 回包（此前只定义了全局回调函数而未被触发，导致 `getState()`、`getSettings()` 等异步请求一直挂起）；原生 `replyProxy.postMessage` 失败改为记录 `Log.w` 日志。
- 异步调用增加 60 秒超时清理，超时或 `postMessage` 抛错后从 `pending` 移除并拒绝 Promise。
- `closeSettings` 按 `settings.html` 匹配并关闭所属 `SettingsActivity`，不再因页名不匹配失效且误报成功。
- 同名附件改为按文件名存路径队列，`getPathForFile` 依序消费并在取完后清空，原生选择回传改为 `[{name, path}]` 数组，避免同批同名覆盖与跨轮残留。

## 二、联网搜索与操作电脑权限解耦

- `AndroidTools` 拆分为 `desktopAllowed(permission, computerControl)` 与三参 `build(webSearchTool, desktopAllowed, automationAvailable)`：非“完全开放”或关闭“操作电脑”时仍声明 `web_search` 工具，仅在有权限且开启“操作电脑”时下发 `desktop_*` 工具；系统提示词中的工具列表同步调整。
- 对话工具执行循环新增 `allowDesktopTools` 守卫：模型凭历史输出 `desktop_*` 调用但当前权限不允许时直接拒绝执行。

## 三、权限、超时与稳定性修复

- SAF 目录包含判断抽出 `isDocumentIdUnderTree`：卷根目录（如 `primary:`）按前缀匹配，普通目录按 `treeId + "/"` 边界匹配，避免限制区域选根目录时误拒合法文件。
- 切到 `restricted` 且 `allowedDirectory` 为 `content://` 时，`saveSettings` / `updateOptions` 在原生侧核对 `persistedUriPermissions` 持久读取授权，失效则提示重新选择。
- 流式请求读超时从无限等待改为 90 秒读空闲超时，避免上游响应头后永久挂起；用户取消仍由 `call.cancel()` 处理。
- 无障碍界面观察在最多 900 节点之外增加 150ms 扫描时间预算，减少主线程卡顿。

## 四、测试与 CI

- 新增 `tests/android-bridge.test.js`（mock `NaviHost` 按 `onmessage({data})` 契约回包，覆盖正常解析、错误拒绝、未知 id 与脏数据、超时清理、同名文件队列、桌面无 `NaviHost` 时不生效），加入 `npm test` 与 `android.yml` CI 步骤。
- JVM 测试新增 `AndroidBridgeGuardsTest`，并在 `WebSearchAndTextTest` 中补充权限 ×“操作电脑”开关的工具矩阵断言。
