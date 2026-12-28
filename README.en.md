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
- **Tray and global hotkeys**: when a tray is available, closing only hides to the tray and keeps running in the background (on Linux without a tray host, closing the window quits); `Ctrl + Alt + J` or `Ctrl + Alt + Space` shows / hides it at any time.
- **Android app (new in 1.3.0, floating ball added in 1.3.3, bottom floating input in 1.3.4)**: reuses the same UI in a WebView and supports API sources only, on-demand screen reading, attachments with local OCR, and experimental accessibility-based UI automation; collapsing shows a miniature Navi floating ball at the screen edge, and tapping it opens a floating input at the bottom of the screen while the original screen stays visible above; local models and web-account quota are not included on Android.

## Download and Launch

Download the package for your platform from [GitHub Releases](https://github.com/HHZalive/Navi/releases).

### Windows

Download `Navi-1.3.20-win32-x64.zip` and extract it:

1. Double-click `Navi.exe` in the root folder to launch (it hands off to the installed copy under `%LOCALAPPDATA%\Navi\` automatically).
2. On first use, click the gear on the right side of the window to open settings, choose an AI source and fill in its configuration, then click "Test connection" and "Save and apply".
3. To uninstall, run `Uninstall.exe` in the same folder; for silent uninstall use `Uninstall.exe --silent`.

> This version is not code-signed. If Windows SmartScreen appears on first launch, click "More info → Run anyway". The release package contains no API keys, local configuration, cookies, or conversation history.

### Linux

Download `Navi-1.3.0-linux-x64.AppImage` or `Navi-1.3.0-linux-x64.deb` (x86_64, X11 / XWayland session):

- **AppImage**: `chmod +x Navi-1.3.0-linux-x64.AppImage && ./Navi-1.3.0-linux-x64.AppImage`. If FUSE 2 is not installed, run `APPIMAGE_EXTRACT_AND_RUN=1 ./Navi-1.3.0-linux-x64.AppImage` to extract and run directly.
- **deb** (Debian / Ubuntu): `sudo apt install ./Navi-1.3.0-linux-x64.deb` (pulls in GTK 3, NSS and other Electron runtime libraries as needed); then open Navi from the application menu or run `navi` in a terminal.
- **Optional external dependencies**: screen-reading OCR needs `tesseract-ocr` with the `tesseract-ocr-chi-sim` and `tesseract-ocr-jpn` language packs; desktop automation and active-window reading need `xdotool`, `xclip`, `x11-utils`; the screenshot fallback needs ImageMagick (`import`). Missing tools only disable the corresponding capability, and Navi reports which packages are missing.
- Install all optional dependencies on Ubuntu / Debian with one command: `sudo apt install tesseract-ocr tesseract-ocr-chi-sim tesseract-ocr-jpn xdotool xclip x11-utils imagemagick`.

### Linux Notes (New in 1.2.0)

The Linux build shares the UI, AI sources, permissions, and chat features with Windows; system-facing capabilities are implemented for X11 / XWayland:

| Capability | Linux implementation | Difference from Windows |
| --- | --- | --- |
| Tray | Detects the desktop's StatusNotifierWatcher (works on KDE and similar); `NAVI_TRAY=0/1` forces off / on | Without a tray host the window is not hidden to tray and closing it quits; Windows always has a system tray |
| Launch at startup | Writes `~/.config/autostart/navi.desktop` (XDG Autostart); AppImage writes the real image path | Does not use registry Run keys |
| Global hotkeys | Electron global shortcuts; registration results are reported to settings | Settings footer warns when registration fails |
| Key protection | Prefers GNOME Keyring / KWallet; warns in settings when only `basic_text` is available | Windows uses DPAPI |
| System proxy | Reads the GNOME `gsettings` manual proxy (https first, falls back to http) | Windows reads the system (IE) proxy |
| Screen reading | `desktopCapturer` stitches per-display shots into the full desktop; `xdotool` + `xprop` read the active window; page body text is not read | Windows additionally provides page / window text layers; Linux sends screenshots only |
| OCR | Calls system Tesseract with whichever of `chi_sim`, `eng`, `jpn` language packs are installed | Windows uses the built-in system OCR |
| Desktop automation | `xdotool` mouse/keyboard, `xclip` clipboard paste (supports Chinese and multi-line text); no AT-SPI semantic controls in this release, so it works with window-screenshot coordinates | Windows reads semantic controls via UI Automation and prefers them |
| Web-account external login | Local Chrome / Chromium / Edge / Brave, or `NAVI_EXTERNAL_BROWSER` pointing to an executable | Chrome / Edge on Windows |
| Native Wayland | Degraded support only: without XWayland the window is made resizable; screenshots, active-window reading, global hotkeys, tray, and automation may be unavailable | Use an X11 / Xorg session or XWayland at the login screen |

The Linux capabilities above have been smoke-tested automatically on an Ubuntu 22.04 Xvfb virtual display; real GNOME / KDE desktops, multi-monitor mixed scaling, and native Wayland still need on-device verification.

### Android (New in 1.3.0, floating ball added in 1.3.3, bottom floating input in 1.3.4)

Download `Navi-1.3.15-android.apk` (Android 8.0+, about 46 MB, with arm64-v8a / armeabi-v7a / x86_64 native libraries), copy it to the phone, and tap to install. On first install, allow your file manager or browser to "install unknown apps" in system settings. The APK is signed with a project self-signed certificate; future upgrades must use the same signing key.

- **Included**: chat with API sources only; on-demand screen reading (system screen-capture consent every time, primary display only, with the uncaptured displays stated honestly); picking images/text files through the system file picker (copied into the app sandbox, no system file directory access); ML Kit local OCR (bundled Chinese, Japanese, and Latin models); experimental accessibility UI automation (observe elements, click, fill with read-back verification, scroll, launch apps, wait); `web_search`; background completion notifications; saving images to the gallery; CMD / DOS themes; collapsing to a screen-edge Navi floating ball (tapping the collapse button, pressing Back, or leaving for the home screen shows a draggable edge-snapping ball; tapping the ball opens a floating input at the bottom of the screen while the original screen stays visible above; interacting with other pages does not dismiss the input box).
- **Not included**: permission modes and restricted directory, local models, web-account quota and the local reverse proxy (see [docs/ANDROID_WEB_QUOTA_FEASIBILITY.md](docs/ANDROID_WEB_QUOTA_FEASIBILITY.md)), system file access, always-on-top, launch at startup, global hotkeys, tray, `navi_send_image`, and the desktop-only `desktop_screenshot` / `desktop_key` / `desktop_drag` / `desktop_move` / `desktop_focus` tools. Accessibility UI automation is experimental and distributed only through GitHub Releases sideloading, not through app stores.
- **Phone-operation switch**: whether Navi can operate the phone on Android depends only on the "Allow phone operation (experimental)" switch in the Android experimental features settings; enabling it still requires enabling the "Navi UI operation (experimental)" accessibility service in system settings.
- **Requirements**: the floating ball needs the "display over other apps" permission, which the app prompts for on first launch; allow each screen capture in the system dialog; enable Navi under "System settings → Accessibility" for UI automation (the settings page has an "Open system accessibility settings" button); Android 13+ needs notification permission for background completion alerts.

## AI Sources

| Category | Includes | Notes |
| --- | --- | --- |
| **API** | DeepSeek, Zhipu GLM, Kimi, GPT, Gemini, Claude, Qwen, MiniMax, Custom API | Enter your own Base URL, model, and API key; Custom API can connect to any OpenAI-compatible endpoint and the key is optional; keys are encrypted by the system and stored only on this machine (Windows DPAPI / Linux keyring) |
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

With "Allow computer control" enabled, you can simply say things like "Open Notepad, type ... and save it" or "Fill in the form in the current window".

- Observes per window: Windows UI Automation reads the control list and current values, together with a window screenshot.
- Prefers semantic controls (buttons, input boxes, menus, etc.); falls back to screenshot-coordinate clicks only when no accessibility controls exist; supports click, type, key press, scroll, drag, switch window, and wait.
- Up to 8 desktop actions from one model reply run in order as a batch, followed by one fresh observation. Observe, full screenshot, list windows, launch, and focus calls end the current batch; a failed action skips the remaining desktop actions in that batch.
- The input/output overlay stays visible and click-through while Navi controls the computer. On Windows, move, click, drag, and scroll first glide the cursor smoothly to the target position.
- Re-observes automatically after every batch; up to 60 steps / 240 tool calls per task, and you can stop at any time.
- Before irreversible actions such as deleting, overwriting, submitting forms, or paying, the default prompt requires the model to confirm with you first.

### Files and Images

- Images are compressed to a longest side of 1600px before sending; if the model does not support images, it automatically retries as text only.
- **Send images**: when "Allow computer control" is enabled and the model supports tool calls, the model can use `navi_send_image` to show local images directly in the conversation, up to 4 per reply; images generated by ChatGPT / Gemini web themselves are captured automatically by the client and attached to the reply without relying on tools.
- Text files are auto-decoded as UTF-8 / UTF-16 / GBK; up to 18,000 characters per file and 36,000 per turn, truncated beyond that.
- Documents are text-extracted directly for Word (`.docx` / `.docm`), Excel (`.xlsx` / `.xlsm`), PowerPoint (`.pptx` / `.pptm`), OpenDocument (`.odt` / `.ods` / `.odp`), `.rtf`, and text-based `.pdf`; the same per-file / per-turn character limits apply. Legacy `.doc` / `.xls` / `.ppt` must be saved in a newer format first.
- Other binary files (exe, zip, etc.) only expose name, path, type, and size; for scanned PDFs, convert to images or text first.

## Settings and Data

- **Settings page**: connection configuration for AI sources, model and conversation (thinking effort / permissions), system prompt, and desktop behavior (always on top, allow computer control, read the screen on every message, launch at startup).
- **Data directory**: defaults to `%APPDATA%\Navi` on Windows and `~/.config/Navi` on Linux (follows `$XDG_CONFIG_HOME`), overridable with the `DESKTOP_ASSISTANT_DATA_DIR` environment variable; contains `config.json`, `conversation.json`, separate partitions for web accounts, and temporary screenshots/logs. On Linux, setting `NAVI_PORTABLE=1` uses a portable `data/` directory next to the executable when that directory is writable. On Android, data lives in the app-private `files/navi/` directory (config, conversation, attachment sandbox); API keys are encrypted with Android Keystore and removed when the app is uninstalled.
- **Quit completely**: right-click the tray icon and choose "Quit Navi", or open the settings page and click "Quit Navi" at the bottom; without a tray, closing the window quits directly.
- **Uninstall**: on Windows, `Uninstall.exe` first terminates the process, then removes startup entries, shortcuts, `%APPDATA%\Navi`, `%LOCALAPPDATA%\Navi`, and temporary directories; deleting only the extracted folder will not remove these data. On Linux, remove the deb with `sudo apt remove navi` or simply delete the AppImage; neither removes `~/.config/Navi` or `~/.config/autostart/navi.desktop`, which must be cleaned up manually if desired.

## Development and Packaging

Requirements:

- **Windows**: Windows 10/11, Node.js 22+, npm.
- **Linux**: x86_64, Ubuntu 22.04+ or a similar distribution, Node.js 22+, npm. Packaging needs `dpkg-dev` (`dpkg-shlibdeps`, `dpkg-deb`); the smoke test needs X11 or `xvfb`, a window manager (such as `openbox`), `xdotool`, `xclip`, `x11-utils`, ImageMagick, and Tesseract (`tesseract-ocr`, `tesseract-ocr-chi-sim`, `tesseract-ocr-jpn`).
- **Android**: JDK 17, Android SDK Platform 35 and Build-Tools 35.0.0 (installable through Android Studio or command-line tools); the repository includes Gradle Wrapper 8.11.1. Node.js is not required to build the APK, but after changing UI or catalog source files, regenerate `catalog.json` with the Node script (or let Gradle's `syncRendererAssets` copy `src/renderer`).

```powershell
# Windows
npm install          # Install dev dependencies (Electron 45.8.2, etc.)
npm start            # Start in development mode
npm test             # Pure Node unit tests (image helpers, input matching, web protocol/storage, platform layer)
npm run test:images  # Image sending and web image capture tests
npm run test:e2e     # Electron end-to-end regression
npm run test:web     # Web quota tests (fully local simulation)
npm run pack         # Package into release\windows\ and install to %LOCALAPPDATA%\Navi
npm run pack:release # Only build the GitHub release zip, without overwriting the local installation
npm run install:app  # Reinstall the existing release artifact only
```

```bash
# Linux
npm install
npm start
npm test                # Pure Node unit tests (including platform layer tests/platform-linux.test.js)
npm run test:platform   # Platform layer unit tests only (runs on Windows and Linux)
npm run test:linux:e2e  # Linux desktop smoke test (needs X11 or Xvfb)
npm run pack:linux      # Build AppImage and deb into release/linux/
```

```bash
# Android (run inside android/)
node ../scripts/gen-android-assets.js   # Regenerate assets/generated/catalog.json from src/lib and prompts (--check only verifies)
./gradlew :app:testDebugUnitTest        # JVM unit tests (config store, request building, tool declarations, attachment permissions, screen intent)
./gradlew :app:assembleDebug            # Builds android/app/build/outputs/apk/debug/app-debug.apk
# Signed release: export the variables below first; never commit the keystore or passwords
NAVI_KEYSTORE_PATH=/path/navi-release.jks NAVI_KEYSTORE_PASSWORD=... NAVI_KEY_ALIAS=navi ./gradlew :app:assembleRelease
```

- The packaging script cleans and verifies the output to ensure it contains no `config.json`, `conversation.json`, logs, or API keys, and checks that the project `LICENSE`, `THIRD_PARTY_NOTICES.md`, and the Electron and Chromium license files are all present.
- On Android, the `syncRendererAssets` task copies `src/renderer` into the APK's `assets/web/` at build time; `scripts/gen-android-assets.js` generates API providers, thinking options, the Android default prompt, and the `web_search` tool definition from `src/lib/catalog.js` and `web-search.js`, and `npm test` verifies the generated file is in sync. CI is defined in `.github/workflows/android.yml`.
- Headless Linux smoke test: `xvfb-run -a -s "-screen 0 1920x1080x24" npm run test:linux:e2e`; run a window manager (such as `openbox`) alongside it, otherwise active-window detection may come back empty. CI is defined in `.github/workflows/linux.yml`.
- `pack:linux` downloads `appimagetool` into `~/.cache/navi-pack/` (override with `NAVI_PACK_CACHE`, `NAVI_APPIMAGETOOL`) and supports `--deb-only` / `--appimage-only`; the deb `Depends` field is generated from the Electron binary's actual dependencies by `dpkg-shlibdeps`.
- Before running `npm run test:e2e`, quit the running Navi from the tray to avoid conflicts over global hotkeys and the named pipe; test data is written to `.tmp-test-data/`.
- Project layout: `src/main.js` main process, `src/platform/` platform layer (`windows/`, `linux/`), `src/renderer/` UI, `src/lib/` protocol/attachment/screen-reading/automation modules, `android/` Android native host (Kotlin + Gradle), `scripts/` packaging, install, and asset-generation scripts, `tests/` tests. For more module details, read the Chinese comments in the source.

## Known Limitations

- Single conversation only, no multi-session list; clicking `+` clears the current conversation.
- Web quota depends on the official web structure and login state; DeepSeek / GPT / Claude / Gemini require logging in with local Chrome / Edge / Chromium (Linux supports Chrome / Chromium / Edge / Brave, or `NAVI_EXTERNAL_BROWSER`). It does not operate the computer and, apart from image generation by ChatGPT / Gemini web itself, supports only text and OCR of image text. If official APIs or page structures change, the corresponding adapter may need updating.
- Self-drawn or game interfaces without accessibility controls fall back to screenshot-coordinate clicks, which may still miss if the screen changes quickly or elements are small.
- Windows: elevated windows (UAC prompts) and the Windows lock screen cannot be controlled by Navi running with normal privileges.
- Windows: not code-signed; some restricted environments may show SmartScreen or antivirus warnings.
- The tray icon may be folded into the `^` overflow area by Windows; enable it in "Taskbar settings → Select which icons appear on the taskbar".
- The Linux build supports X11 / XWayland sessions only; on native Wayland (without XWayland) the window is only made resizable as a fallback, and screenshots, active-window reading, global hotkeys, tray, and desktop automation may be unavailable.
- The Linux tray depends on the desktop's StatusNotifierWatcher support (e.g. KDE; GNOME does not show tray icons by default); without a tray, the close button quits directly.
- Linux desktop automation does not integrate an AT-SPI semantic tree in this release and works with window-screenshot coordinates and the keyboard; on-screen text relies on model vision or system Tesseract (extra language packs such as `jpn` must be installed).
- Linux multi-monitor mixed scaling (different DPI per display) and real GNOME / KDE desktops have not yet been verified on hardware.
- The Android app has been verified on an Android emulator platform (Android 9 / API 28) for the first-run overlay permission prompt, startup hint, opening Settings, collapsing to the miniature Navi floating ball via the collapse button / Back / Home, dragging with edge snapping, tapping the ball to open the bottom floating input while the original screen stays visible above, collapsing with the collapse button or Back, opening full screen from the app icon, opening Settings from the floating input and returning, and resizing the window when input content changes; screen-capture consent, accessibility node actions, ML Kit recognition, file picker, IME and system-bar insets, and the Android 13+ notification permission runtime prompt have not yet been verified one by one on real devices or other emulators (the emulator platform's built-in IME does not show a visible soft keyboard, so the floating box position with the soft keyboard open has not been tested); screen reading captures only the primary display, and uncaptured displays are stated in the context.
- The Android app supports API sources only and does not include local models or web-account quota; the conversation appears as a bottom floating input at the bottom of the screen while the rest of the original screen stays visible above, and the whole conversation window cannot yet be dragged elsewhere on screen to stay on top; it does not support launch at startup, global hotkeys, or tray; accessibility UI automation depends on the system accessibility service and is experimental, sideloaded via GitHub Releases only.
- The Android APK embeds ML Kit Text Recognition v2 (proprietary closed-source SDK with bundled Chinese/Japanese/Latin models), which is not covered by the project's MIT license; see `THIRD_PARTY_NOTICES.md` and `assets/licenses/` inside the APK.

## License and Credits

- The project's own code is under the [MIT License](LICENSE).
- Uses the open-source **Electron 45.8.2** as the Windows and Linux runtime, and the Linux AppImage embeds the AppImage runtime (type2-runtime, MIT); the Android build uses AndroidX, Kotlin, kotlinx-coroutines, and OkHttp (Apache-2.0) plus the proprietary Google ML Kit Text Recognition v2 (local OCR only, subject to Google APIs Terms of Service). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party components and license texts; the Android notices and license texts are also bundled inside the APK under `assets/licenses/`. Navi is not affiliated with, partnered with, or endorsed by Electron, Chromium, Node.js, or Google.
- For contributing, see [CONTRIBUTING.md](CONTRIBUTING.md); for security issues, report privately as described in [SECURITY.md](SECURITY.md). Feedback is also welcome via [Issues](https://github.com/HHZalive/Navi/issues).