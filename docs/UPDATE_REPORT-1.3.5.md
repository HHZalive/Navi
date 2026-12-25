# Navi 1.3.5 更新报告

版本号升至 **1.3.5**。本次按桌面端代码审查结果修复 Windows / Linux 共用的附件装载、流式响应超时与启动器管道缓冲问题，并补充测试门禁。

## 一、附件装载上限复核与受限读取

- `src/lib/attachments.js` 的 `buildAttachmentPayload` 在确认普通文件后再次核对 `stat.size` 是否超过 24MB，超限跳过并在附件提示中说明，覆盖预检查后文件体积增长的场景。
- 文本与二进制分支改为最多读取文件前 256KB 再截断到单文件/总长上限，不再把整文件读入内存后才截断；被读取上限截断时提示文件较长已截断。

## 二、流式与非流式响应空闲超时

- `src/lib/openai.js` 的 `streamChat` 新增 `idleTimeoutMs`（默认 120 秒）：收到响应头后，SSE 每次 `reader.read()` 及非流式 `res.text()` 在超过该时长未返回数据时中止内部请求，抛出 `code = 'TIMEOUT'` 的明确超时错误并结束对话任务，不再无限占用 `activeJob`。
- 空闲超时与用户主动取消区分：用户取消仍按“已停止本次回复”处理；每次收到数据会重新计时。

## 三、启动器命名管道缓冲上限

- `src/main.js` 的 `\\.\pipe\Navi-Tray-v1` 增加单行 256 字符与未换行缓冲 64KB 上限，超出即清空缓冲并断开该连接，避免异常客户端持续发送无换行字节导致内存增长。

## 四、测试与 CI

- 新增 `tests/desktop-hardening.test.js`（覆盖 SSE 半开空闲超时、正常 SSE、用户取消归类、非流式响应头后挂起、超限附件复核与长文本截断），并纳入 `npm test`。
- 新增 `.github/workflows/windows.yml`，在 `windows-latest` 上执行 `npm ci` 与 `npm test`。
- 版本号 `1.3.4` → `1.3.5`，更新 README 的 Windows 包名 `Navi-1.3.5-win32-x64.zip`，1.3.4 报告归档至 `docs/UPDATE_REPORT-1.3.4.md`。
