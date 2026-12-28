# 开发与打包

## 环境要求

- **Windows**：Windows 10/11、Node.js 22+、npm。
- **Linux**：x86_64，Ubuntu 22.04+ 或同类发行版、Node.js 22+、npm。打包需要 `dpkg-dev`（`dpkg-shlibdeps`、`dpkg-deb`）；烟测需要 X11 或 `xvfb`、窗口管理器（如 `openbox`）、`xdotool`、`xclip`、`x11-utils`、ImageMagick 与 Tesseract（`tesseract-ocr`、`tesseract-ocr-chi-sim`、`tesseract-ocr-jpn`）。
- **Android**：JDK 17、Android SDK Platform 35 与 Build-Tools 35.0.0（可用 Android Studio 或命令行工具安装）；仓库自带 Gradle Wrapper 8.11.1。无需 Node.js 即可构建 APK，但修改界面或目录源码后需运行 Node 脚本重新生成 `catalog.json`（或直接执行 Gradle，`syncRendererAssets` 会同步 `src/renderer`）。

## 常用命令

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

## 打包与测试说明

- 打包脚本会清理并校验产物，确保不含 `config.json`、`conversation.json`、日志或 API Key，并检查项目 `LICENSE`、`THIRD_PARTY_NOTICES.md`、Electron 许可与 Chromium 许可文件齐全。
- Android 的 `syncRendererAssets` 任务在构建时把 `src/renderer` 复制进 APK 的 `assets/web/`；`scripts/gen-android-assets.js` 从 `src/lib/catalog.js`、`web-search.js` 生成 API 提供方、思考强度、Android 默认提示词与 `web_search` 工具定义，`npm test` 会校验生成物是否与源码同步。CI 配置见 `.github/workflows/android.yml`。
- Linux 烟测无图形会话时：`xvfb-run -a -s "-screen 0 1920x1080x24" npm run test:linux:e2e`；建议同时运行窗口管理器（如 `openbox`），否则活动窗口读取可能为空。CI 配置见 `.github/workflows/linux.yml`。
- `pack:linux` 会下载 `appimagetool` 到 `~/.cache/navi-pack/`（可用 `NAVI_PACK_CACHE`、`NAVI_APPIMAGETOOL` 覆盖），支持 `--deb-only`、`--appimage-only`；deb 的 `Depends` 由 `dpkg-shlibdeps` 按 Electron 二进制实际依赖生成。
- 运行 `npm run test:e2e` 前建议先从托盘退出正在运行的 Navi，避免全局快捷键和命名管道被占用；测试数据写在 `.tmp-test-data/`。

## 项目结构

`src/main.js` 主进程、`src/platform/` 平台层（`windows/`、`linux/`）、`src/renderer/` 界面、`src/lib/` 协议/附件/读屏/自动化模块、`android/` Android 原生宿主（Kotlin + Gradle）、`scripts/` 打包、安装与资源生成脚本、`tests/` 测试。更细的模块说明可直接阅读源码中的中文注释。