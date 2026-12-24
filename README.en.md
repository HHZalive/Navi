[中文](README.md) | [English](README.md)

# Navi — Desktop Assistant

A desktop assistant modeled after Navi from *Lain*. It can mostly operate your computer. If you find it useful, a star would be appreciated.

![Navi main window](docs/01-pill.png)

The interface uses a retro terminal style. Two themes can be switched at the top of the settings page (saved theme applies to the main window immediately):

- **CMD Monochrome (default)**: white on black with grayscale depth, in the style of the Windows Command Prompt.
- **DOS Blue**: IBM blue background with cyan and yellow highlights.

Preview: [CMD Monochrome](docs/themes/cmd-main.png) · [DOS Blue](docs/themes/dos-main.png). The icon is an ultra-thin N+A ligature monogram sharing a single main diagonal stroke; API and web-proxy sources use the official logos of each AI company.

## Key Features

- **Three kinds of AI sources**: cloud APIs, local models, and web-account quota, all used from one input box.
- **On-demand screen reading by default**: normal chat does not take screenshots; the screen is only read when you ask to "look at the current screen / the window from just now / this app", and it captures the full virtual desktop across all monitors.
- **Images and files**: drag in, pick, or simply name a file to read images, text, code, Markdown, and more.
- **GPT image generation**: with a ChatGPT web account you can ask it to generate images directly, and generated images appear in the Navi conversation automatically (same for Gemini web).
- **Desktop automation**: with "Full access" permission and "Allow computer control" enabled, you can direct Navi to operate Notepad, browsers, installers, and other windows.
- **Tray and global hotkeys**: closing only hides to the tray and keeps running in the background; `Ctrl + Alt + J` or `Ctrl + Alt + Space` shows / hides it at any time.

## Download and Launch

Download `Navi-1.0.3-win32-x64.zip` from [GitHub Releases](https://github.com/HHZalive/Navi/releases) and extract it:

1. Double-click `Navi.exe` in the root folder to launch (it hands off to the installed copy under `%LOCALAPPDATA%\Navi\` automatically).
2. On first use, click the gear on the right side of the window to open settings, choose an AI source and fill in its configuration, then click "Test connection" and "Save and apply".
3. To uninstall, run `Uninstall.exe` in the same folder; for silent uninstall use `Uninstall.exe --silent`.

> This version is not code-signed. If Windows SmartScreen appears on first launch, click "More info → Run anyway". The release package contains no API keys, local configuration, cookies, or conversation history.

## AI Sources

| Category | Includes | Notes |
| --- | --- | --- |
| **API** | DeepSeek, Zhipu GLM, Kimi, GPT, Gemini, Claude, Qwen, MiniMax, Custom API | Enter your own Base URL, model, and API key; Custom API can connect to any OpenAI-compatible endpoint and the key is optional; keys are encrypted by Windows and stored only on this machine |
| **Local models** | llama.cpp, Ollama, LM Studio, vLLM, SGLang, KoboldCpp, LocalAI, Text Generation WebUI, Jan, custom OpenAI-compatible services | Configurable context length, max output, temperature, Top P, whether to send a thinking parameter, and custom request JSON |
| **Web** | DeepSeek, ChatGPT, Claude, Gemini web accounts | Log in with your own web account and use web quota through a local loopback proxy; no API key needed and no tool definitions are sent; supports text and OCR of image text, and when the account allows it, ChatGPT / Gemini web can generate images directly inside Navi |

"Thinking effort" is offered uniformly as **Off / Low / Medium / High** and maps automatically to the corresponding parameter for each source and model. The model field can fetch the model list from the current source, or you can type a model name manually.

## Permissions and Security

| Permission | Can do | Cannot do |
| --- | --- | --- |
| **Full access (default)** | Access the whole computer; read the screen on demand; use desktop automation after enabling "Allow computer control" | — |
| **Restricted area** | Only read files inside the specified folder and its subfolders | No screen reading, no computer control; files outside the area are refused |
| **Chat only** | Text conversation only | No local files, no screen reading, no desktop tools |

- **Screen reading is off by default**: it only triggers when a message explicitly asks to look at the screen, the current page, the desktop, or a specific window; screenshots and page text are sent only with that request and are not written to conversation history.
- **Automatic file-name lookup**: a full file name, a name with extension, or a full path resolves directly; a bare file name without extension requires clear nearby intent such as "read / look at / analyze / open". Auto-matching excludes shortcuts and program files such as `.lnk`, `.exe`, `.bat`, `.cmd` by default; these can be dragged in manually.
- **No stale-permission contamination**: after switching permissions, the next request carries a client declaration telling the model that earlier conclusions under the old permission are void and the current permission applies.
- **Credentials stay local**: API keys are encrypted with Electron `safeStorage` / Windows DPAPI and stored in `%APPDATA%\Navi\config.json`; the settings page never echoes them in plain text.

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

With "Allow computer control" enabled, you can simply say things like "Open Notepad, type ... and save it" or "Fill in the form in the current window".

- Observes per window: Windows UI Automation reads the control list and current values, together with a window screenshot.
- Prefers semantic controls (buttons, input boxes, menus, etc.); falls back to screenshot-coordinate clicks only when no accessibility controls exist; supports click, type, key press, scroll, drag, switch window, and wait.
- Re-observes automatically after every step; up to 24 steps / 60 tool calls per task, and you can stop at any time.
- Before irreversible actions such as deleting, overwriting, submitting forms, or paying, the default prompt requires the model to confirm with you first.

### Files and Images

- Images are compressed to a longest side of 1600px before sending; if the model does not support images, it automatically retries as text only.
- **Send images**: when "Allow computer control" is enabled and the model supports tool calls, the model can use `navi_send_image` to show local images directly in the conversation, up to 4 per reply; images generated by ChatGPT / Gemini web themselves are captured automatically by the client and attached to the reply without relying on tools.
- Text files are auto-decoded as UTF-8 / UTF-16 / GBK; up to 18,000 characters per file and 36,000 per turn, truncated beyond that.
- Binary files (exe, zip, pptx, etc.) only expose name, path, type, and size; for PDF / Office documents, convert to text or screenshots first.

## Settings and Data

- **Settings page**: connection configuration for AI sources, model and conversation (thinking effort / permissions), system prompt, and desktop behavior (always on top, allow computer control, read the screen on every message, launch at startup).
- **Data directory**: defaults to `%APPDATA%\Navi`, overridable with the `DESKTOP_ASSISTANT_DATA_DIR` environment variable; contains `config.json`, `conversation.json`, separate partitions for web accounts, and temporary screenshots/logs.
- **Quit completely**: right-click the tray icon and choose "Quit Navi", or open the settings page and click "Quit Navi" at the bottom.
- **Uninstall**: `Uninstall.exe` first terminates the process, then removes startup entries, shortcuts, `%APPDATA%\Navi`, `%LOCALAPPDATA%\Navi`, and temporary directories. Deleting only the extracted folder will not remove these data.

## Development and Packaging

Requirements: Windows 10/11, Node.js 22+, npm.

```powershell
npm install          # Install dev dependencies (Electron 45.8.2, etc.)
npm start            # Start in development mode
npm test             # Pure Node unit tests (image helpers, input matching, web protocol/storage)
npm run test:images  # Image sending and web image capture tests
npm run test:e2e     # Electron end-to-end regression
npm run test:web     # Web quota tests (fully local simulation)
npm run pack         # Package into release\ and install to %LOCALAPPDATA%\Navi
npm run pack:release # Only build the GitHub release zip, without overwriting the local installation
npm run install:app  # Reinstall the existing release artifact only
```

- The packaging script cleans and verifies the output to ensure it contains no `config.json`, `conversation.json`, logs, or API keys, and checks that the project `LICENSE`, `THIRD_PARTY_NOTICES.md`, and the Electron and Chromium license files are all present.
- Before running `npm run test:e2e`, quit the running Navi from the tray to avoid conflicts over global hotkeys and the named pipe; test data is written to `.tmp-test-data/`.
- Project layout: `src/main.js` main process, `src/renderer/` UI, `src/lib/` protocol/attachment/screen-reading/automation modules, `scripts/` packaging and install scripts, `tests/` tests. For more module details, read the Chinese comments in the source.

## Known Limitations

- Single conversation only, no multi-session list; clicking `+` clears the current conversation.
- Web quota depends on the official web structure and login state; GPT / Claude / Gemini require logging in with local Chrome or Edge. It does not operate the computer and, apart from image generation by ChatGPT / Gemini web itself, supports only text and OCR of image text. If official APIs or page structures change, the corresponding adapter may need updating.
- Self-drawn or game interfaces without accessibility controls fall back to screenshot-coordinate clicks, which may still miss if the screen changes quickly or elements are small.
- Elevated windows (UAC prompts) and the Windows lock screen cannot be controlled by Navi running with normal privileges.
- Not code-signed; some restricted environments may show SmartScreen or antivirus warnings.
- The tray icon may be folded into the `^` overflow area by Windows; enable it in "Taskbar settings → Select which icons appear on the taskbar".

## License and Credits

- The project's own code is under the [MIT License](LICENSE).
- Uses the open-source **Electron 45.8.2** as the Windows runtime; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party components and license texts. Navi is not affiliated with, partnered with, or endorsed by Electron, Chromium, or Node.js.
- For contributing, see [CONTRIBUTING.md](CONTRIBUTING.md); for security issues, report privately as described in [SECURITY.md](SECURITY.md). Feedback is also welcome via [Issues](https://github.com/HHZalive/Navi/issues).