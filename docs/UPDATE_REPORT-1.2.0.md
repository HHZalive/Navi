# Navi 1.2.0 更新报告

版本号升至 **1.2.0**。本次新增 Linux 桌面（X11 / XWayland）适配：把系统相关能力拆分为平台层，补齐 Linux 的数据目录、自启动、托盘、读屏、OCR、桌面自动化、系统代理与外部浏览器登录，并新增 Linux 打包、测试与 CI。Windows 端界面与行为保持不变。

## 一、平台层

- 新增 `src/platform/`：`contracts.js` 定义平台接口，`index.js` 按运行平台分发，`windows/index.js` 保留原 Windows 实现（数据目录候选、开机自启、旧自启项清理、DPAPI 密钥保护检测、桌面自动化执行器）。
- `src/main.js` 及 `src/lib/screen-context.js`、`src/lib/ocr.js`、`src/lib/network-proxy.js`、`src/lib/external-login.js` 改为调用平台层，系统相关分支集中到平台模块。
- `appInfo` 增加 `platform`、`security`（密钥保护后端与是否降级）、`shortcuts`（主/备用唤醒快捷键注册结果）字段；设置页底部在密钥保护降级或快捷键注册失败时给出提示。

## 二、Linux 桌面适配（X11 / XWayland）

- **数据目录**：`$XDG_CONFIG_HOME/Navi`（缺省 `~/.config/Navi`），可用 `DESKTOP_ASSISTANT_DATA_DIR` 覆盖，`NAVI_PORTABLE=1` 时使用便携 `data/`；旧 `Jimi` 配置首次启动复制迁移。数据目录权限收紧为 `0700`，`config.json`、`conversation.json` 为 `0600`。
- **开机自启**：写入 `~/.config/autostart/navi.desktop`；AppImage 运行时通过 `APPIMAGE` 环境变量写入真实镜像路径，开发模式写入 `electron <appPath> --autostart`；内容未变化时不重写，清理旧 `Jimi.desktop`。
- **托盘**：用 `gdbus` / `dbus-send` 探测 `org.kde.StatusNotifierWatcher`，`NAVI_TRAY=0/1` 可强制关闭或开启；没有托盘时窗口不隐藏到托盘，关闭按钮直接退出。
- **唤醒快捷键**：记录主/备用全局快捷键注册结果，被占用等原因失败时在设置页提示。
- **密钥保护**：检测 `gnome_libsecret`、`kwallet`、`kwallet5`、`kwallet6` 等强后端；只有 `basic_text` 或不可用时在设置页提示密钥保护降级。
- **系统代理**：读取 GNOME `gsettings` 手动代理（优先 https，回退 http）。
- **外部浏览器登录**：识别 Linux 常见位置的 Chrome / Chromium / Edge / Brave，支持 `NAVI_EXTERNAL_BROWSER` 指定可执行文件；只接受可执行文件，登录专用 profile 权限 `0700`。
- **字体回退**：界面字体栈追加 Noto Sans CJK SC/JP、WenQuanYi Micro Hei、DejaVu Sans / DejaVu Sans Mono、Liberation Mono，原 Windows 字体仍排在最前。
- **User-Agent**：新增 `src/lib/user-agent.js`，Linux 平台标识为 `X11; Linux x86_64`，Windows 取值与 1.0.4 相同；各网页适配器与网页账号统一引用。

## 三、Linux 读屏、OCR 与桌面自动化

- **读屏**：`desktopCapturer` 逐屏截图并按 DIP 尺寸拼合为整块虚拟桌面（失败回退 ImageMagick `import -window root`）；活动窗口标题、类名、进程与位置由 `xdotool`、`xprop`、`/proc` 读取，输出结构与 Windows 相同；未识别到窗口标题但有截图时仍生成屏幕上下文块。
- **OCR**：调用系统 Tesseract（`NAVI_TESSERACT_PATH` 可指定路径），按 `chi_sim`、`eng`、`jpn` 中已安装的语言包组合识别；缺少语言包或未安装时返回空文本，并给出各发行版安装命令与 `getOcrStatus()` 状态。
- **桌面自动化**：`LinuxAutomationExecutor` 与 Windows 执行器同接口、同工具协议。窗口枚举与聚焦用 `xdotool` + `xprop`，鼠标键盘用 `xdotool`，文字输入优先写入剪贴板后 `Ctrl+V`（支持中文与多行，并尝试恢复原剪贴板内容），无 `xclip` 时回退 `xdotool type`；启动程序用 `xdg-open`、`PATH` 查找或 `gtk-launch`。
- 首版不接入 AT-SPI 语义树：`desktop_observe` 仍返回窗口截图，`elements` 为空数组；`desktop_invoke`、`desktop_set_value` 返回明确的改用截图坐标与键盘的提示，坐标类工具按窗口截图坐标工作。

## 四、Linux 打包、测试与 CI

- 新增 `scripts/pack-linux.js`：生成应用目录后清理并校验不含 `config.json`、`conversation.json`、`data/`、`*.log`，校验并附带 Electron `LICENSE`、`LICENSES.chromium.html`、项目 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`；用 `appimagetool` 生成 AppImage，用 `dpkg-deb` 生成 deb（`Depends` 由 `dpkg-shlibdeps` 按 Electron 二进制实际依赖生成，`Recommends` 列出 Tesseract、xdotool、xclip）。
- 新增 `tests/platform-linux.test.js`（数据目录、迁移、权限收紧、自启、托盘探测、密钥、显示会话、代理、浏览器候选、UA、窗口解析、拼屏、OCR 语言、按键规范化）；新增 `tests/linux-e2e.js` 与 `tests/linux-smoke-main.js`（Xvfb 下启动完整应用与真实窗口，验证截图、读屏、OCR、自动化与坐标输入）。
- 新增 `.github/workflows/linux.yml`：ubuntu-22.04 上运行 `npm test`、Xvfb 烟测、`npm run pack:linux`，上传 AppImage 与 deb。
- `package.json` 新增 `test:platform`、`test:linux:e2e`、`pack:linux` 脚本；`tests/web-quota.test.js` 的浏览器候选用例兼容 Linux 可执行权限与候选名称。
- `THIRD_PARTY_NOTICES.md` 补充 AppImage runtime（type2-runtime，MIT）与 Linux 发布包内的许可文件位置；README 与 README.en.md 增加 Linux 下载、依赖、安装、能力差异与待真实桌面验收说明。

## 五、版本与验证

- 版本号：`1.1.4` → `1.2.0`，同步 `package.json`、`package-lock.json`；1.1.4 更新报告归档到 `docs/UPDATE_REPORT-1.1.4.md`。
- Windows：`npm test` 全部通过（原有用例与平台层用例）；`npm run pack:release` 生成 `release/Navi-1.2.0-win32-x64.zip`。
- Linux（Ubuntu 22.04 云主机，Xvfb 1920×1080 + openbox）：`npm test` 通过；`npm run test:linux:e2e` 26 项通过（完整应用启动、整桌面截图、窗口上下文、Tesseract 识别、窗口枚举、裁剪截图、聚焦、坐标点击与中文剪贴板输入）；`npm run pack:linux` 生成 `Navi-1.2.0-linux-x64.AppImage`（约 111 MB）与 `Navi-1.2.0-linux-x64.deb`（约 94 MB）并通过内容校验；AppImage 与解包后的 deb 二进制在 Xvfb 下均能启动出窗口并生成 `0700` 数据目录。
- 待在真实桌面环境验收：GNOME / KDE 真机的托盘与全局快捷键、libsecret / KWallet 密钥后端、GNOME 代理读取、多显示器混合 DPI、原生 Wayland 降级表现、`jpn` 语言包 OCR 与 AT-SPI 语义树（本版未接入）。Android 端尚未开始。