# Navi Android 1.3.9 更新报告

版本号升至 **1.3.9**（Android `versionCode` 10309）。本次恢复 Android 悬浮输入框的透明背景，并修复从全屏模式切换到悬浮输入框后上下滑动时输出卡片重复渲染的问题。

## 修复内容

- 恢复悬浮输入框窗口、页面容器和 WebView 的透明背景，使底部面板的间隙与边缘继续透出背后的原屏幕。
- 在全屏与底部悬浮模式之间切换时重建 Activity 和窗口，并按目标模式先设置窗口位置、尺寸和透明背景再挂载 WebView，避免透明窗口沿用全屏阶段遗留的绘制内容；消息区与舞台保持独立合成层，滚动回看时不再出现重复卡片。
- Android 下载文件名说明更新为 `Navi-1.3.9-android.apk`。

## 报告归档

- 自 1.3.9 起，Android 更新报告独立保存为根目录 `ANDROID_UPDATE_REPORT.md` 与 `docs/ANDROID_UPDATE_REPORT-1.3.9.md`，不再写入桌面端共用的 `UPDATE_REPORT.md`。