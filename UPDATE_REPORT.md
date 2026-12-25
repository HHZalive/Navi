# Navi 1.3.1 更新报告

版本号升至 **1.3.1**。本次改动桌面端「操控电脑」期间的窗口显示与鼠标操作方式，覆盖 Windows 与 Linux 桌面自动化后端。

## 一、操控期间保持输入/输出框可见

- `src/main.js` 将操控期间的 `setAutomationOverlayHidden`（`setOpacity(0)`，异常时 `hide()`）替换为 `setAutomationOverlayPassThrough`：不再隐藏窗口或降低不透明度，改为保持显示并让鼠标事件穿透到目标窗口。
- Windows 下操控期间临时将 Navi 置顶，避免目标窗口最大化时遮住输入/输出框；每批动作结束后恢复用户原本的置顶设置和鼠标交互。
- Linux 等非 Windows 平台操控期间临时取消置顶，让目标窗口盖在 Navi 上方，避免遮挡目标窗口的截图与点击；异常时也不再退回隐藏窗口，每批及自动化结束后统一恢复置顶和鼠标交互。

## 二、连续动作批处理

- `src/main.js` 移除「每轮回复只执行一个桌面动作」的跳过逻辑，改为按顺序执行同一轮回复中最多 **8 个** `desktop_*` 调用，整批结束后统一截图观察一次。
- `desktop_observe`、`desktop_screenshot`、`desktop_windows`、`desktop_launch`、`desktop_focus` 以及执行失败的桌面动作会结束当前批次，同批后续桌面调用返回跳过结果；仍保留 24 步 / 60 次工具调用上限与语义控件优先、`element_id` 仅来自最新观察的规则。
- 同步更新 `src/main.js` 桌面自动化提示词与 `src/lib/automation.js` 工具说明：允许连续动作同批提交，依赖新窗口/菜单/对话框结果的动作仍需先重新观察；`desktop_click` / `desktop_drag` / `desktop_scroll` 自动移动光标，不再要求先单独 `desktop_move`。

## 三、鼠标平滑移动

- `src/lib/NaviNative.cs` 新增 `GetCursorPos` 与缓出曲线分段移动：`Click`、`Move`、`Scroll` 先将光标平滑移动到目标再执行动作，`Drag` 从当前光标平滑移到起点并沿缓入缓出路径拖拽；最终位置均用 `SetCursorPos` 精确落点。已重新编译 `src/lib/NaviNative.dll`。
- `src/platform/linux/automation.js` 为 `click`、`move`、`scroll`、`drag` 加入 `xdotool` 链式分段移动（`getmouselocation` 读取当前位置），原有单步移动作为回退。

## 四、版本、文档与构建

- `package.json`、`package-lock.json` 版本由 `1.3.0` 升至 `1.3.1`；1.3.0 报告归档至 `docs/UPDATE_REPORT-1.3.0.md`。
- 更新 `README.md`、`README.en.md` 的桌面自动化说明与 Windows 下载包名（`Navi-1.3.1-win32-x64.zip`）；Linux 与 Android 本次未重打，仍保持 1.3.0 发布包。
- 重新打包 `release/Navi-1.3.1-win32-x64.zip` 并覆盖安装到 `%LOCALAPPDATA%\Navi`，校验安装目录 `app.asar` 内的 `src/main.js`、`src/lib/NaviNative.dll`、`src/platform/linux/automation.js` 均为新版。
- 验证：`NaviNative.cs` 经 `csc.exe` 编译通过；`node --check` 通过；`npm test` 通过（含 Linux 平台测试与 Android catalog 生成校验）。