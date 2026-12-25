# 第三方组件与开源许可声明

Navi 桌面助手（以下简称“本项目”）的自有代码采用 **MIT License**，完整条款见仓库根目录的 [`LICENSE`](LICENSE) 以及发布包根目录的 `LICENSE`。

发布包还包含下列第三方组件。本文件随发布包（Windows：`release/windows/THIRD_PARTY_NOTICES.md`、`Navi-win32-x64/resources/THIRD_PARTY_NOTICES.md`；Linux：`Navi-linux-x64/resources/THIRD_PARTY_NOTICES.md`、deb 的 `/usr/share/doc/navi/THIRD_PARTY_NOTICES.md` 与 AppImage 内 `resources/THIRD_PARTY_NOTICES.md`；Android APK：`assets/licenses/NOTICE.md`、`assets/licenses/Apache-2.0.txt`、`assets/licenses/MLKit-NOTICE.txt`）和源码仓库一起分发，用于保留原有版权与许可声明。

## 运行时组件

### Electron

- 名称：Electron
- 版本：`45.8.2`
- 许可：MIT
- 项目地址：https://github.com/electron/electron
- 版权声明：
  - Copyright (c) Electron contributors
  - Copyright (c) 2013-2020 GitHub Inc.

本项目使用 Electron 作为 Windows 与 Linux 桌面运行时。Electron 的原始 `LICENSE` 文件随应用目录分发于 `Navi-win32-x64/LICENSE`、`Navi-linux-x64/LICENSE`（deb 安装后为 `/usr/lib/navi/LICENSE`），项目自身许可证随资源目录分发于 `resources/LICENSE`（deb 为 `/usr/lib/navi/resources/LICENSE`）。

```text
Copyright (c) Electron contributors
Copyright (c) 2013-2020 GitHub Inc.

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### Chromium、V8 与 Node.js

Electron 运行时内含 Chromium、V8、Node.js 及其他第三方开源组件。其完整许可文本由 Electron 官方随包提供，位于：

- Windows：`Navi-win32-x64/LICENSES.chromium.html`（安装后为 `%LOCALAPPDATA%\Navi\Navi-win32-x64\LICENSES.chromium.html`）
- Linux：`Navi-linux-x64/LICENSES.chromium.html`、deb 的 `/usr/lib/navi/LICENSES.chromium.html`、AppImage 内 `LICENSES.chromium.html`

相关项目：

- Chromium：https://www.chromium.org/Home
- V8：https://v8.dev/
- Node.js：https://nodejs.org/

### undici

- 名称：undici
- 版本：`7.30.5`
- 许可：MIT
- 项目地址：https://github.com/nodejs/undici
- 版权声明：Copyright (c) Matteo Collina and Undici contributors

```text
MIT License

Copyright (c) Matteo Collina and Undici contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### AppImage runtime（type2-runtime）

- 名称：AppImage runtime（type2-runtime）
- 许可：MIT
- 项目地址：https://github.com/AppImage/type2-runtime
- 用途：仅内嵌于 Linux 发布包 `Navi-<版本>-linux-x64.AppImage`（由 appimagetool 打包时嵌入的运行时）
- 版权声明：Copyright (c) 2004-23 probonopd

```text
MIT License

Copyright (c) 2004-23 probonopd

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### @lobehub/icons-static-svg

- 名称：@lobehub/icons-static-svg
- 版本：`1.107.0`
- 许可：MIT
- 项目地址：https://github.com/lobehub/lobe-icons
- 用途：设置页中 DeepSeek、智谱 GLM、Kimi、OpenAI、Gemini、Claude、通义千问、MiniMax 等 AI 服务商标志的 SVG 源文件（位于 `resources/app.asar` 内的 `renderer/logos/`）
- 版权声明：Copyright (c) LobeHub

```text
MIT License

Copyright (c) LobeHub

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Android 版组件（APK 内）

Android 构建（`android/`）使用 WebView 复用界面，原生宿主为 Kotlin；APK 内随包分发以下组件：

- **AndroidX Core KTX** `1.15.0` — Apache-2.0 — https://developer.android.com/jetpack/androidx — 系统兼容与 WindowInsets 辅助。
- **AndroidX WebKit** `1.12.1` — Apache-2.0 — https://developer.android.com/jetpack/androidx/releases/webkit — `WebViewAssetLoader` 与 `WebViewCompat` 消息桥。
- **Kotlin 标准库** `2.0.21` — Apache-2.0 — https://kotlinlang.org/ — Copyright JetBrains s.r.o. and Kotlin Programming Language contributors。
- **kotlinx-coroutines-android** `1.9.0` — Apache-2.0 — https://github.com/Kotlin/kotlinx.coroutines — Copyright JetBrains s.r.o.。
- **OkHttp / okhttp-sse** `4.12.0` — Apache-2.0 — https://square.github.io/okhttp/ — Copyright Square, Inc.。
- **ML Kit Text Recognition v2（text-recognition、text-recognition-chinese、text-recognition-japanese）** `16.0.1` — **闭源专有**，不是开源软件 — https://developers.google.com/ml-kit/vision/text-recognition/v2 — Copyright Google LLC。受 Google APIs Terms of Service 与 ML Kit 条款约束；APK 内嵌 OCR 原生库（`libmlkit_google_ocr_pipeline.so`）及中文、日文、拉丁识别模型，仅用于设备本地文字识别。

Apache-2.0 许可全文见 APK 内 `assets/licenses/Apache-2.0.txt`（与本文件同仓库的 `android/app/src/main/assets/licenses/Apache-2.0.txt`）；ML Kit 声明见 `assets/licenses/MLKit-NOTICE.txt`，组件汇总见 `assets/licenses/NOTICE.md`。

以下组件仅用于 Android JVM 单元测试，不随 APK 分发：

- **JUnit** `4.13.2` — Eclipse Public License 1.0 — https://junit.org/junit4/
- **org.json** `20231013` — JSON License（"The Software shall be used for Good, not Evil"）— https://github.com/stleary/JSON-java — 仅在 JVM 测试中提供真实的 `org.json` 实现。
- **kotlinx-coroutines-test** `1.9.0` — Apache-2.0 — https://github.com/Kotlin/kotlinx.coroutines

## 开发与测试工具（不随发布包分发）

下列组件仅用于开发、打包或自动化测试，不会随应用包分发：

- `@electron/packager` `19.1.1` — BSD-2-Clause — https://github.com/electron/packager
- `playwright-core` `1.66.1` — Apache-2.0 — https://github.com/microsoft/playwright
- `appimagetool`（continuous build，仅 Linux 打包脚本下载使用，不随产物分发）— MIT — https://github.com/AppImage/appimagetool

Linux 发布包运行时可选调用的系统工具（不随包分发，由用户在系统中自行安装）：Tesseract OCR、xdotool、xprop、xclip、ImageMagick `import`、xdg-open / gtk-launch。

## 说明

- 本项目的图标与界面图形由项目自身维护；未使用 Electron、Chromium 或 Node.js 的官方商标作为项目标识。
- “Electron”名称仅用于说明本项目使用的运行时及其开源许可归属；本项目与 Electron 项目、GitHub Inc. 不存在隶属、合作或背书关系。
- Android APK 内嵌 Google ML Kit Text Recognition v2（闭源专有 SDK），它不是开源软件，不适用本项目 MIT License；APK 内的 `assets/licenses/` 已附带相应声明与 Apache-2.0 许可文本。本项目与 Google LLC 不存在隶属、合作或背书关系。
- 如果你重新分发本项目或其修改版本，请保留本文件、`LICENSE` 以及 Electron 随包的 `LICENSE` 和 `LICENSES.chromium.html`（Android 版另保留 APK 内 `assets/licenses/`）。