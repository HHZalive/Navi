# Navi 1.1.4 更新报告

版本号升至 **1.1.4**。本次为文档交付：新增跨平台适配交接文档，并在其中补充 Kotlin 与 Android 依赖的开源说明。应用代码未改动。

## 一、新增跨平台适配交接文档

- 新增 `CROSS_PLATFORM_HANDOFF.md`，交给负责 Linux 与 Android 适配的其他 AI 或开发者使用。
- 文档以当前代码为基准，整理：项目结构、Electron 版本与依赖、Windows 专属实现的具体位置（托盘、自启动、注册表、命名管道、PowerShell/C# 自动化、截图与 OCR、外部浏览器登录、系统代理、打包与安装脚本）、可复用模块。
- 给出两条适配路线：Linux 继续沿用 Electron 外壳并替换系统能力后端；Android 因 Electron 不支持该平台，改用原生 Kotlin 宿主 + 复用现有渲染层 + `window.desktopAPI` 桥接。
- 列出 1.0.4 已修复、跨平台不得回退的行为：默认不读屏、整屏多显示器截图与窗口放大图、桌面操作每轮一个动作且语义控件优先、权限三档实际生效、输入框不溢出、三类来源设置互不干扰、网页渠道不发工具、提示词冷淡简短、发布包不含密钥。
- 附分阶段实施顺序、Linux 与 Android 各自验收清单、风险项，以及需要先与用户确认的 9 项决策（会话基线、打包格式、OCR 依赖方式、界面路线、最低系统版本、分发渠道、首版是否含网页额度、OCR 模型分发方式、版本号策略）。

## 二、交接文档补充 Kotlin 与 Android 依赖的开源说明

- 新增 6.11 节，说明 Kotlin 语言与编译器为标准库采用 Apache License 2.0，属宽松许可、无 copyleft 义务，用 Kotlin 编写的程序不需要因此改变许可；Navi 的 Kotlin 源码按仓库现有 MIT 许可发布。
- 列出开源依赖：Kotlin 标准库、kotlinx.coroutines、kotlinx.serialization、AndroidX/Jetpack、OkHttp、Material Components、Gradle 与 AGP、Ktor、NanoHTTPD、JUnit、OpenJDK；仅构建期使用的组件不随 APK 分发。
- 标明非开源组件：Google ML Kit、Google Play services 为闭源专有，需按条款署名，且部分无 GMS 设备不可用；Android 系统 WebView 由设备提供，不随 APK 打包。
- 明确交付口径：可写“Kotlin 与 AndroidX/OkHttp 等基础库开源”，不能笼统写成整个 Android 版全部开源；`THIRD_PARTY_NOTICES.md` 需按组件补齐许可与版权行。

## 三、版本与打包状态

- 版本号：`1.0.4` → `1.1.4`，已同步 `package.json`、`package-lock.json`。
- 1.0.4 更新报告归档到 `docs/UPDATE_REPORT-1.0.4.md`。
- 本次无应用代码改动，未重新生成安装包；Windows 发布资产仍为 `release/Navi-1.0.4-win32-x64.zip`，README 中的下载文件名保持与该资产一致，未改为 1.1.4，避免指向不存在的文件。后续产生代码改动并重新打包时再同步 README 下载名。