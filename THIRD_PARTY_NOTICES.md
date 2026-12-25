# 第三方组件与开源许可声明

Navi 桌面助手（以下简称“本项目”）的自有代码采用 **MIT License**，完整条款见仓库根目录的 [`LICENSE`](LICENSE) 以及发布包根目录的 `LICENSE`。

发布包还包含下列第三方组件。本文件随发布包（Windows：`release/THIRD_PARTY_NOTICES.md`、`Navi-win32-x64/resources/THIRD_PARTY_NOTICES.md`；Linux：`Navi-linux-x64/resources/THIRD_PARTY_NOTICES.md`、deb 的 `/usr/share/doc/navi/THIRD_PARTY_NOTICES.md` 与 AppImage 内 `resources/THIRD_PARTY_NOTICES.md`）和源码仓库一起分发，用于保留原有版权与许可声明。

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

## 开发与测试工具（不随发布包分发）

下列组件仅用于开发、打包或自动化测试，不会随应用包分发：

- `@electron/packager` `19.1.1` — BSD-2-Clause — https://github.com/electron/packager
- `playwright-core` `1.66.1` — Apache-2.0 — https://github.com/microsoft/playwright
- `appimagetool`（continuous build，仅 Linux 打包脚本下载使用，不随产物分发）— MIT — https://github.com/AppImage/appimagetool

Linux 发布包运行时可选调用的系统工具（不随包分发，由用户在系统中自行安装）：Tesseract OCR、xdotool、xprop、xclip、ImageMagick `import`、xdg-open / gtk-launch。

## 说明

- 本项目的图标与界面图形由项目自身维护；未使用 Electron、Chromium 或 Node.js 的官方商标作为项目标识。
- “Electron”名称仅用于说明本项目使用的运行时及其开源许可归属；本项目与 Electron 项目、GitHub Inc. 不存在隶属、合作或背书关系。
- 如果你重新分发本项目或其修改版本，请保留本文件、`LICENSE` 以及 Electron 随包的 `LICENSE` 和 `LICENSES.chromium.html`。