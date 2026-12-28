[中文](README.md) | [English](README.en.md)

# Navi — Desktop Assistant

A desktop assistant modeled after Navi from *Lain*. It can mostly operate your computer. If you find it useful, a star would be appreciated.

![Navi main window](docs/01-pill.png)

The interface uses a retro terminal style. Two themes can be switched at the top of the settings page and apply to the main window immediately: **CMD Monochrome (default)** and **DOS Blue**. Preview: [CMD Monochrome](docs/themes/cmd-main.png) · [DOS Blue](docs/themes/dos-main.png). The icon is an N+A ligature monogram sharing one main diagonal stroke; API and web-proxy sources use the official logos of each AI company.

## Key Features

- **Three kinds of AI sources**: cloud APIs, local models, and web-account quota, all used from one input box.
- **On-demand screen reading by default**: normal chat does not take screenshots; asking to "look at the current screen / the window from just now / this app" reads and captures the full virtual desktop across all monitors.
- **Images and files**: drag in, pick, or name a file to read images, text, code, Markdown, and office documents.
- **GPT image generation**: with a ChatGPT web account you can generate images directly and see them in the conversation (same for Gemini web).
- **Desktop automation**: with "Full access" and "Allow computer control" enabled, direct Navi to operate Notepad, browsers, installers, and other windows.
- **Tray and global hotkeys**: when a tray is available, closing hides to the tray; `Ctrl + Alt + J` or `Ctrl + Alt + Space` shows / hides Navi at any time.
- **Android app**: reuses the same UI in a WebView and supports API sources only, on-demand screen reading, attachments with local OCR, and experimental accessibility UI automation; collapsing shows a screen-edge floating ball that opens a transparent floating input at the bottom of the screen.

## Download and Launch

Download the package for your platform from [GitHub Releases](https://github.com/HHZalive/Navi/releases).

### Windows

Download `Navi-1.3.21-win32-x64.zip` and extract it:

1. Double-click `Navi.exe` in the root folder to launch (it hands off to the installed copy under `%LOCALAPPDATA%\Navi\` automatically).
2. On first use, click the gear on the right to open settings, choose an AI source and fill in its configuration, then click "Test connection" and "Save and apply".
3. To uninstall, run `Uninstall.exe`; for silent uninstall use `Uninstall.exe --silent`.

This version is not code-signed. If Windows SmartScreen appears on first launch, click "More info → Run anyway". The release package contains no API keys, local configuration, cookies, or conversation history.

### Linux

Download `Navi-1.3.21-linux-x64.deb` (x86_64, X11 / XWayland):

```bash
sudo apt install ./Navi-1.3.21-linux-x64.deb
```

Install all optional dependencies with `sudo apt install tesseract-ocr tesseract-ocr-chi-sim tesseract-ocr-jpn xdotool xclip x11-utils imagemagick`. See [docs/PLATFORM.md](docs/PLATFORM.md) for platform differences, dependency details, and uninstall instructions.

### Android

Download `Navi-1.3.15-android.apk` (Android 8.0+, about 46 MB), copy it to the phone, allow "install unknown apps", and tap to install. See [docs/PLATFORM.md](docs/PLATFORM.md) for supported features, requirements, and known limitations.

## AI Sources

| Category | Includes | Notes |
| --- | --- | --- |
| **API** | DeepSeek, Zhipu GLM, Kimi, GPT, Gemini, Claude, Qwen, MiniMax, Custom API | Enter your own Base URL, model, and API key; Custom API can connect to any OpenAI-compatible endpoint and the key is optional; keys are encrypted by the system and stored only on this machine |
| **Local models** | llama.cpp, Ollama, LM Studio, vLLM, SGLang, KoboldCpp, LocalAI, Text Generation WebUI, Jan, custom OpenAI-compatible services | Configurable context length, max output, temperature, Top P, whether to send a thinking parameter, and custom request JSON |
| **Web** | DeepSeek, ChatGPT, Claude, Gemini web accounts | Log in with your own web account and use web quota through a local loopback proxy; no API key needed and no tool definitions are sent; supports text and OCR of image text, and when the account allows it, ChatGPT / Gemini web can generate images directly inside Navi |

"Thinking effort" is offered uniformly as **Off / Low / Medium / High** and maps automatically to the corresponding parameter for each source and model. The model field can fetch the model list from the current source, or you can type a model name manually.

## Permissions and Security

| Permission | Can do | Cannot do |
| --- | --- | --- |
| **Full access (default)** | Access the whole computer; read the screen on demand; use desktop automation after enabling "Allow computer control" | — |
| **Restricted area** | Only read files inside the specified folder and its subfolders | No screen reading, no computer control; files outside are refused |
| **Chat only** | Text conversation only | No local files, no screen reading, no desktop tools |

- **Screen reading is off by default**: it only triggers when a message explicitly asks to look at the screen, the current page, the desktop, or a specific window; screenshots and page text are sent only with that request and are not written to conversation history.
- **Automatic file-name lookup**: a full file name, a name with extension, or a full path resolves directly; a bare file name without extension requires clear nearby intent such as "read / look at / analyze / open". Auto-matching excludes shortcuts and program files such as `.lnk`, `.exe`, `.bat`, `.cmd` by default; these can be dragged in manually.
- **No stale-permission contamination**: after switching permissions, the next request carries a client declaration telling the model that earlier conclusions under the old permission are void and the current permission applies.
- **Credentials stay local**: API keys are encrypted with Electron `safeStorage` / Windows DPAPI and stored in `%APPDATA%\Navi\config.json`; the settings page never echoes them in plain text. On Linux the system keyring (GNOME Keyring / KWallet) is used; when only `basic_text` is available, settings warns that key protection is degraded, and the data directory / config files use `0700` / `0600` permissions.

## Usage

| Action | Effect |
| --- | --- |
| `Enter` / `Shift + Enter` | Send / new line |
| Round arrow on the right of the input box | Send; turns into Stop while generating |
| Paperclip or drag in a file | Add images/files, up to 8, 24MB per file |
| Slider icon | Open the quick panel for model, thinking effort, and permissions |
| Gear icon | Open the full settings window |
| `+` | Start a new conversation (clears the current one) |
| `Esc` / `↓` | Hide to tray; closes the options panel first if it is open |
| `Ctrl + Alt + J` / `Ctrl + Alt + Space` | Global show / hide for Navi |

### Desktop Automation

With "Allow computer control" enabled, you can say things like "Open Notepad, type ... and save it" or "Fill in the form in the current window".

- Observes per window: Windows UI Automation reads the control list and current values with a window screenshot; prefers semantic controls and falls back to screenshot-coordinate clicks only when no accessibility controls exist.
- Up to 8 desktop actions from one reply run in order as a batch, followed by one fresh observation; observe, screenshot, list windows, launch, and focus calls end the current batch, and a failed action skips the remaining actions in that batch.
- The input/output overlay stays visible and click-through while controlling the computer; on Windows, move, click, drag, and scroll first glide the cursor smoothly to the target.
- Re-observes automatically after every batch; up to 60 steps / 240 tool calls per task, and you can stop at any time. Before irreversible actions such as deleting, overwriting, submitting forms, or paying, the default prompt requires confirmation first.

### Files and Images

- Images are compressed to a longest side of 1600px before sending; if the model does not support images, it retries as text only.
- **Send images**: when "Allow computer control" is enabled and the model supports tool calls, the model can use `navi_send_image` to show local images directly in the conversation, up to 4 per reply; images generated by ChatGPT / Gemini web itself are captured automatically by the client and attached to the reply.
- Text files are decoded as UTF-8 / UTF-16 / GBK; up to 18,000 characters per file and 36,000 per turn, truncated beyond that.
- Documents are text-extracted for Word (`.docx` / `.docm`), Excel (`.xlsx` / `.xlsm`), PowerPoint (`.pptx` / `.pptm`), OpenDocument (`.odt` / `.ods` / `.odp`), `.rtf`, and text-based `.pdf`, with the same character limits; legacy `.doc` / `.xls` / `.ppt` must be saved in a newer format first. Other binary files only expose name, path, type, and size; convert scanned PDFs to images or text first.

## Settings and Data

- **Settings page**: connection configuration for AI sources, model and conversation (thinking effort / permissions), system prompt, and desktop behavior (always on top, allow computer control, read the screen on every message, launch at startup).
- **Data directory**: defaults to `%APPDATA%\Navi` on Windows and `~/.config/Navi` on Linux (follows `$XDG_CONFIG_HOME`), overridable with `DESKTOP_ASSISTANT_DATA_DIR`; contains config, conversation, separate web-account partitions, and temporary screenshots/logs. On Linux, `NAVI_PORTABLE=1` uses a portable `data/` directory next to the executable when writable. On Android, data lives in the app-private `files/navi/` directory, and API keys are encrypted with Android Keystore and removed on uninstall.
- **Quit and uninstall**: right-click the tray icon and choose "Quit Navi", or click "Quit Navi" at the bottom of settings; without a tray, closing the window quits. On Windows, `Uninstall.exe` removes startup entries, shortcuts, data directories, and temporary files; see [docs/PLATFORM.md](docs/PLATFORM.md) for Linux uninstall instructions.

## Known Limitations

- Single conversation only, no multi-session list; clicking `+` clears the current conversation.
- Web quota depends on the official web structure and login state; DeepSeek / GPT / Claude / Gemini require logging in with local Chrome / Edge / Chromium. It does not operate the computer and, apart from image generation by ChatGPT / Gemini web itself, supports only text and OCR of image text; official API or page changes may require adapter updates.
- Self-drawn or game interfaces without accessibility controls fall back to screenshot-coordinate clicks, which may still miss if the screen changes quickly or elements are small.
- Platform differences, verification scope, and limitations for Windows, Linux, and Android are documented in [docs/PLATFORM.md](docs/PLATFORM.md).

## Development and Docs

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for requirements, build and packaging commands, tests, and project layout. For contributing, see [CONTRIBUTING.md](CONTRIBUTING.md); for security issues, report privately as described in [SECURITY.md](SECURITY.md). Feedback is also welcome via [Issues](https://github.com/HHZalive/Navi/issues).

## License and Credits

- The project's own code is under the [MIT License](LICENSE).
- Uses the open-source **Electron 45.8.2** as the Windows and Linux runtime, and the Linux AppImage embeds the AppImage runtime (type2-runtime, MIT); the Android build uses AndroidX, Kotlin, kotlinx-coroutines, and OkHttp (Apache-2.0) plus the proprietary Google ML Kit Text Recognition v2 (local OCR only, subject to Google APIs Terms of Service). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party components and license texts; the Android notices and license texts are also bundled inside the APK under `assets/licenses/`. Navi is not affiliated with, partnered with, or endorsed by Electron, Chromium, Node.js, or Google.