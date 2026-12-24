# 参与贡献 Navi

感谢你愿意改进 Navi。提交 Issue 或 Pull Request 前，请先阅读以下约定。

## 开发环境

- Windows 10/11
- Node.js 22+
- npm

```powershell
npm install
npm start
```

首次启动前不需要准备真实 API Key 也可以查看界面；运行测试使用本地模拟接口，不会接触真实账号。

## 推荐流程

1. 先搜索现有 Issue，确认问题或功能建议没有被重复提出。
2. Fork 仓库并从 `main` 创建分支，例如 `fix/gpt-web-image` 或 `feat/settings-search`。
3. 修改后尽量补充或更新测试，再提交 Pull Request。
4. Pull Request 中说明改动目的、影响范围和你实际运行过的检查。

## 本地检查

```powershell
npm test              # 图片辅助与本地协议/存储测试（纯 Node）
npm run test:images   # 图片发送与网页图片抓取
npm run test:web      # 网页额度与 Electron 网页链路测试
npm run test:e2e      # 完整桌面端到端测试
```

- `npm run test:e2e` 和 `npm run test:web` 会启动 Electron 并使用隔离数据目录 `.tmp-test-data`；运行测试前请先从托盘退出正在运行的 Navi，避免全局快捷键和命名管道冲突。
- `npm run pack` 生成的 `release/` 只在本地使用，不要把打包产物、压缩包或测试临时目录提交到仓库；`.gitignore` 已默认忽略它们。

## 提交内容注意事项

- **不要提交密钥和私人数据**：`config.json`、`conversation.json`、`config.json` 中的加密 API Key、网页账号 Cookie、截图、自动化日志、`%APPDATA%\Navi` 下的任何文件都不要上传到 Issue、PR 或仓库。
- 提交日志或截图前先打码邮箱、API Key、Cookie、本机用户名和敏感页面内容。
- 本项目使用原生 CommonJS JavaScript（`src/` 下无需前端打包器）和中文界面文案；请保持现有代码风格与界面语言一致。
- 涉及网页额度适配（`src/lib/web-quota.js`、`deepseek-web.js`、`claude-web.js`、`gemini-web.js`、`gemini-web-page.js`、`chatgpt-web.js`、`web-account.js`、`external-login.js`、`web-catalog.js`、`network-proxy.js`）的改动请谨慎，并尽量通过本地模拟测试覆盖；不要提交任何真实账号凭据。
- 涉及 Electron 许可、第三方组件清单或打包脚本的改动，请同步检查 `THIRD_PARTY_NOTICES.md` 与发布包中的 `LICENSE`、`LICENSES.chromium.html` 是否仍然完整。

## 许可

向本项目提交贡献即表示你同意你的贡献按本仓库的 [MIT License](LICENSE) 授权。你确认提交的内容由你有权贡献，并保留其原有第三方版权声明。

## 交流方式

- Bug 与功能建议：使用 GitHub Issues 模板提交。
- 安全问题：不要公开提交含利用细节的 Issue，请按 [SECURITY.md](SECURITY.md) 私下报告。
- 参与讨论请遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。