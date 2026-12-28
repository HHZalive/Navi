'use strict';

/**
 * 平台层单元测试（纯 Node，无 Electron）：
 *  Linux 数据目录/自启动/托盘探测/密钥状态/显示会话/代理解析/浏览器候选/UA/屏幕与窗口解析/按键规范化，
 *  并回归 Windows 数据目录逻辑与屏幕上下文块的空标题兜底。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const linuxPaths = require('../src/platform/linux/paths');
const linuxAutostart = require('../src/platform/linux/autostart');
const linuxTray = require('../src/platform/linux/tray');
const linuxSecrets = require('../src/platform/linux/secrets');
const linuxDisplay = require('../src/platform/linux/display');
const linuxProxy = require('../src/platform/linux/proxy');
const linuxBrowser = require('../src/platform/linux/browser');
const linuxScreen = require('../src/platform/linux/screen');
const linuxOcr = require('../src/platform/linux/ocr');
const linuxAutomation = require('../src/platform/linux/automation');
const linuxNumbering = require('../src/platform/linux/numbering');
const windowsPlatform = require('../src/platform/windows');
const { chromeUserAgent, chromePlatformToken } = require('../src/lib/user-agent');
const { buildScreenContextBlock, normalizeContext } = require('../src/lib/screen-context');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'navi-platform-'));

let passed = 0;
function check(ok, label) {
  assert.ok(ok, label);
  passed += 1;
  console.log('  ✓ ' + label);
}

try {
  console.log('■ Linux 数据目录');
  {
    const home = path.join(root, 'home1');
    const xdg = path.join(home, '.config');
    fs.mkdirSync(xdg, { recursive: true });
    const r1 = linuxPaths.resolveDataDir({ env: { HOME: home }, appDataRoot: xdg, isPackaged: false });
    check(r1.dir === path.join(xdg, 'Navi') && r1.migrated === false, '默认落在 $XDG_CONFIG_HOME/Navi，无旧目录时不迁移');
    const r2 = linuxPaths.resolveDataDir({ env: { HOME: home, DESKTOP_ASSISTANT_DATA_DIR: path.join(home, 'custom') }, appDataRoot: xdg });
    check(r2.dir === path.join(home, 'custom'), 'DESKTOP_ASSISTANT_DATA_DIR 优先级最高');
    const r3 = linuxPaths.resolveDataDir({ env: { HOME: home, XDG_CONFIG_HOME: path.join(home, 'xdg2') }, appDataRoot: xdg });
    check(r3.dir === path.join(home, 'xdg2', 'Navi'), 'XDG_CONFIG_HOME 生效时以其为基准');
  }
  {
    const home = path.join(root, 'home2');
    const xdg = path.join(home, '.config');
    const legacy = path.join(xdg, 'Jimi');
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'config.json'), '{"provider":"deepseek"}');
    let migrateCalls = 0;
    const migrate = (from, to) => {
      migrateCalls += 1;
      fs.mkdirSync(to, { recursive: true });
      fs.copyFileSync(path.join(from, 'config.json'), path.join(to, 'config.json'));
      return true;
    };
    const r = linuxPaths.resolveDataDir({ env: { HOME: home }, appDataRoot: xdg, migrate });
    check(r.dir === path.join(xdg, 'Navi') && r.migrated === true && migrateCalls === 1, '存在 ~/.config/Jimi 且无新配置时触发一次复制迁移');
    const again = linuxPaths.resolveDataDir({ env: { HOME: home }, appDataRoot: xdg, migrate });
    check(again.migrated === false && migrateCalls === 1, '新目录已有 config.json 后不再重复迁移');
  }
  {
    const home = path.join(root, 'home3');
    const xdg = path.join(home, '.config');
    fs.mkdirSync(xdg, { recursive: true });
    const legacyDesktop = path.join(xdg, 'autostart');
    fs.mkdirSync(legacyDesktop, { recursive: true });
    const oldEntry = path.join(legacyDesktop, 'Jimi.desktop');
    fs.writeFileSync(oldEntry, '[Desktop Entry]\nName=Jimi\n');
    linuxPaths.cleanupLegacyAutoStart({ env: { HOME: home }, logError: () => {} });
    check(!fs.existsSync(oldEntry), '迁移后清理旧的 Jimi.desktop 自启项');
  }
  if (process.platform !== 'win32') {
    const dir = path.join(root, 'harden');
    fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'config.json'), '{}', { mode: 0o644 });
    linuxPaths.hardenDataDir(dir);
    const dirMode = fs.statSync(dir).mode & 0o777;
    const fileMode = fs.statSync(path.join(dir, 'config.json')).mode & 0o777;
    check(dirMode === 0o700 && fileMode === 0o600, '数据目录收紧为 0700，config.json 收紧为 0600');
  }
  {
    const w = windowsPlatform.resolveDataDir({
      appDataRoot: path.join(root, 'winAppData'),
      localBase: path.join(root, 'winLocal'),
      execPath: path.join(root, 'app', 'Navi.exe'),
      isPackaged: false,
      migrate: () => false,
    });
    check(w.dir === path.join(root, 'winAppData', 'Navi'), 'Windows 数据目录仍优先 %APPDATA%\\Navi');
    const wIsolated = windowsPlatform.resolveDataDir({
      appDataRoot: path.join(root, 'winAppData'),
      localBase: path.join(root, 'winLocal'),
      execPath: path.join(root, 'app', 'Navi.exe'),
      isPackaged: false,
      env: { DESKTOP_ASSISTANT_DATA_DIR: path.join(root, 'winCustom') },
      migrate: () => false,
    });
    check(wIsolated.dir === path.join(root, 'winCustom'), 'Windows 也遵循 DESKTOP_ASSISTANT_DATA_DIR 隔离数据目录');
  }

  console.log('■ Linux 开机自启（XDG autostart）');
  {
    check(linuxAutostart.quoteExecArg('/opt/Navi/Navi') === '/opt/Navi/Navi', '无特殊字符路径不加引号');
    check(linuxAutostart.quoteExecArg('/opt/My Apps/Navi') === '"/opt/My Apps/Navi"', '含空格路径按规范加双引号');
    const env = { XDG_CONFIG_HOME: path.join(root, 'autostart-xdg') };
    const target = linuxAutostart.desktopEntryPath(env);
    check(target === path.join(root, 'autostart-xdg', 'autostart', 'navi.desktop'), '自启条目路径为 $XDG_CONFIG_HOME/autostart/navi.desktop');
    const ok = linuxAutostart.setEnabled({
      enabled: true,
      execPath: '/tmp/.mount_Navi123/navi',
      appPath: '/tmp/.mount_Navi123/resources/app.asar',
      isPackaged: true,
      env: { ...env, APPIMAGE: '/home/u/Apps/Navi-1.2.0.AppImage' },
    });
    const content = fs.readFileSync(target, 'utf8');
    check(ok && /^Exec="?\/home\/u\/Apps\/Navi-1\.2\.0\.AppImage"? --autostart$/m.test(content), 'AppImage 下 Exec 使用 APPIMAGE 真实路径而不是临时挂载点');
    check(content.includes('X-GNOME-Autostart-enabled=true') && content.includes('Type=Application'), 'desktop 条目包含 GNOME 自启启用标志');
    const dev = linuxAutostart.buildDesktopEntry({ execPath: '/usr/bin/electron', appPath: '/home/u/navi', isPackaged: false });
    check(/Exec=\/usr\/bin\/electron \/home\/u\/navi --autostart/.test(dev), '开发模式 Exec 为 electron + 应用目录');
    linuxAutostart.setEnabled({ enabled: false, env });
    check(!fs.existsSync(target), '关闭自启时删除 navi.desktop');
  }

  console.log('■ Linux 托盘探测与密钥状态');
  {
    check(linuxTray.parseNameHasOwnerOutput('(true,)\n') === true, 'gdbus 输出 (true,) 解析为有托盘宿主');
    check(linuxTray.parseNameHasOwnerOutput('(false,)\n') === false, 'gdbus 输出 (false,) 解析为无托盘宿主');
    check(linuxTray.parseNameHasOwnerOutput('boolean true\n') === true, 'dbus-send 输出 boolean true 解析正确');
    check(linuxTray.isTraySupported({ env: { NAVI_TRAY: '0' } }) === false, 'NAVI_TRAY=0 强制视为无托盘');
    check(linuxTray.isTraySupported({ env: { NAVI_TRAY: '1' } }) === true, 'NAVI_TRAY=1 强制视为有托盘');
    const fakeExec = (out) => () => out;
    check(linuxTray.probeStatusNotifierWatcher(fakeExec('(true,)\n')) === true, '探测到 StatusNotifierWatcher 返回 true');
    check(linuxTray.probeStatusNotifierWatcher(fakeExec('(false,)\n')) === false, '未探测到 StatusNotifierWatcher 返回 false');

    const strong = linuxSecrets.inspectSecrets({ isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret' }, { platform: 'linux' });
    check(strong.available && strong.weak === false && strong.message === '', 'gnome_libsecret 视为强保护，无提示');
    const basic = linuxSecrets.inspectSecrets({ isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'basic_text' }, { platform: 'linux' });
    check(basic.weak === true && /basic_text/.test(basic.message), 'basic_text 标记弱保护并给出提示');
    const none = linuxSecrets.inspectSecrets({ isEncryptionAvailable: () => false }, { platform: 'linux' });
    check(none.weak === true && /密钥环不可用/.test(none.message), 'safeStorage 不可用时给出安装密钥环提示');
    const win = linuxSecrets.inspectSecrets({ isEncryptionAvailable: () => true }, { platform: 'win32' });
    check(win.weak === false && win.backend === 'os', 'Windows 平台返回强保护');
  }

  console.log('■ 显示会话、代理与浏览器候选');
  {
    check(linuxDisplay.getDisplaySession({ DISPLAY: ':0' }).sessionType === 'x11', '只有 DISPLAY 判定为 x11');
    const xw = linuxDisplay.getDisplaySession({ DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland' });
    check(xw.sessionType === 'xwayland' && xw.nativeWayland === false, 'Wayland 会话里有 DISPLAY（XWayland）仍走 X11 路径');
    const nw = linuxDisplay.getDisplaySession({ WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland' });
    check(nw.sessionType === 'wayland' && nw.nativeWayland === true, '只有 WAYLAND_DISPLAY 判定为原生 Wayland');

    check(linuxProxy.stripGsettingsString("'127.0.0.1'") === '127.0.0.1', '去掉 gsettings 字符串外层引号');
    check(linuxProxy.parseGsettingsProxy({ mode: "'manual'", httpsHost: "'127.0.0.1'", httpsPort: '7890', httpHost: "''", httpPort: '0' }) === 'http://127.0.0.1:7890', 'manual 模式优先取 https 代理');
    check(linuxProxy.parseGsettingsProxy({ mode: "'none'", httpsHost: "'127.0.0.1'", httpsPort: '7890', httpHost: "''", httpPort: '0' }) === '', 'none/auto 模式返回空字符串');
    const gsettingsFake = (cmd, args) => {
      const key = args[1] + '.' + args[2];
      return ({
        'org.gnome.system.proxy.mode': "'manual'\n",
        'org.gnome.system.proxy.https.host': "''\n",
        'org.gnome.system.proxy.https.port': '0\n',
        'org.gnome.system.proxy.http.host': "'127.0.0.1'\n",
        'org.gnome.system.proxy.http.port': '8080\n',
      })[key] || "''\n";
    };
    check(linuxProxy.readLinuxSystemProxy(gsettingsFake) === 'http://127.0.0.1:8080', 'https 未设置时回退 http 代理');

    const cands = linuxBrowser.candidates({});
    check(cands.some((c) => c.path === '/usr/bin/google-chrome') && cands.some((c) => c.path === '/usr/bin/chromium'), 'Linux 浏览器候选包含 Chrome / Chromium 常见路径');
    const custom = linuxBrowser.candidates({ NAVI_EXTERNAL_BROWSER: '/opt/my/chrome' });
    check(custom[0].path === '/opt/my/chrome' && custom[0].name === '自定义浏览器', 'NAVI_EXTERNAL_BROWSER 排在最前');
  }

  console.log('■ User-Agent 与屏幕上下文兜底');
  {
    check(chromePlatformToken('win32') === 'Windows NT 10.0; Win64; x64', 'Windows UA 平台段保持不变');
    check(chromeUserAgent('131', { platform: 'linux' }).includes('X11; Linux x86_64') && chromeUserAgent('131', { platform: 'linux' }).includes('Chrome/131.0.0.0'), 'Linux UA 使用 X11 Linux 平台段且 Chrome 版本一致');
    check(chromeUserAgent('131', { platform: 'win32' }) === 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Windows UA 与 1.0.4 完全一致');

    const ctx = normalizeContext({ ok: true, title: '', processName: '', screenshotPath: '/tmp/shot.png', width: 1920, height: 1080, screenCount: 1, screenshotScope: 'all-screens', virtualX: 0, virtualY: 0 });
    const block = buildScreenContextBlock(ctx, '屏幕上是什么');
    check(block.includes('窗口标题：（未识别到活动窗口）') && block.includes('所有显示器'), '活动窗口标题为空但已有截图时仍输出屏幕上下文块');
    check(buildScreenContextBlock(normalizeContext({ ok: true }), 'hi') === '', '无标题、无文字、无截图时仍返回空块');
  }

  console.log('■ Linux 屏幕/窗口解析（纯函数）');
  {
    const displays = [
      { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
      { id: 2, bounds: { x: 1920, y: 0, width: 1280, height: 1024 }, scaleFactor: 1 },
    ];
    check(JSON.stringify(linuxScreen.virtualBounds(displays)) === JSON.stringify({ x: 0, y: 0, width: 3200, height: 1080 }), '多屏虚拟桌面取并集（1920+1280 宽）');
    const left = linuxScreen.virtualBounds([{ id: 1, bounds: { x: -1280, y: 0, width: 1280, height: 1024 } }, displays[0]]);
    check(left.x === -1280 && left.width === 3200, '左侧副屏坐标为负时虚拟桌面原点为负');
    const geo = linuxScreen.parseShellAssignments('WINDOW=5\nX=100\nY=200\nWIDTH=800\nHEIGHT=600\nSCREEN=0\n');
    check(geo.X === '100' && geo.WIDTH === '800' && geo.HEIGHT === '600', '解析 xdotool getwindowgeometry --shell 输出');
    check(linuxScreen.parseWmClass('WM_CLASS(STRING) = "navigator", "firefox"\n') === 'firefox', '解析 WM_CLASS 取类名');
    check(JSON.stringify(linuxScreen.parseWindowListFromSearch('1305\n6291556\n')) === '[1305,6291556]', '解析 xdotool search 窗口 id 列表');
    const dip = linuxScreen.nativeRectToDip({ x: 100, y: 200, width: 800, height: 600 }, displays);
    check(dip.x === 100 && dip.width === 800, 'scaleFactor=1 时 DIP 与物理像素相同');
    const hidpi = [{ id: 1, bounds: { x: 0, y: 0, width: 1280, height: 720 }, scaleFactor: 2 }];
    const dip2 = linuxScreen.nativeRectToDip({ x: 100, y: 200, width: 800, height: 600 }, hidpi);
    check(dip2.x === 50 && dip2.y === 100 && dip2.width === 400 && dip2.height === 300, 'scaleFactor=2 时物理像素按 2x 折算为 DIP');
    const nat = linuxScreen.dipPointToNative(50, 100, hidpi);
    check(nat.x === 100 && nat.y === 200, 'DIP 坐标按所在屏 scaleFactor 还原为 X11 物理像素');
    check(linuxScreen.pickSourceForDisplay([{ display_id: '2', id: 'b' }, { display_id: '1', id: 'a' }], displays[0], 0).id === 'a', '优先按 display_id 匹配屏幕源');
    check(linuxScreen.pickSourceForDisplay([{ display_id: '', id: 'x' }, { display_id: '', id: 'y' }], displays[1], 1).id === 'y', 'display_id 为空时按顺序对应');

    // 两个 4x2 屏幕（BGRA，每像素 4 字节）拼成 8x2 画布：验证右屏落在正确位置。
    const bmpA = Buffer.alloc(4 * 2 * 4, 0x11);
    const bmpB = Buffer.alloc(4 * 2 * 4, 0x22);
    const canvas = Buffer.alloc(8 * 2 * 4, 0);
    linuxScreen.blitBitmap(canvas, 8, 2, bmpA, 4, 2, 0, 0);
    linuxScreen.blitBitmap(canvas, 8, 2, bmpB, 4, 2, 4, 0);
    check(canvas[0] === 0x11 && canvas[4 * 4] === 0x22 && canvas[7 * 4] === 0x22, 'blitBitmap 将左屏与右屏像素拼到虚拟桌面画布的正确偏移');

    // 混合缩放：左屏 2x (1920x1080 DIP → 3840x2160 原生)，右屏 1x (1920x1080 原生，原生起点 3840)。
    const mixed = [
      { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 2, nativeBounds: { x: 0, y: 0, width: 3840, height: 2160 } },
      { id: 2, bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, nativeBounds: { x: 3840, y: 0, width: 1920, height: 1080 } },
    ];
    const mixedDip = linuxScreen.nativeRectToDip({ x: 4000, y: 200, width: 800, height: 400 }, mixed);
    check(mixedDip.x === 2080 && mixedDip.y === 200 && mixedDip.width === 800 && mixedDip.height === 400, '混合缩放按 rect 中心所在屏的 nativeBounds 换算，右屏 1x 不被左屏 2x 影响');
    const mixedNat = linuxScreen.dipPointToNative(2880, 500, mixed);
    check(mixedNat.x === 4800 && mixedNat.y === 500, '混合缩放下右屏 DIP 点按右侧原生原点还原物理像素');
    const leftHi = [
      { id: 1, bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 2, nativeBounds: { x: 0, y: 0, width: 3840, height: 2160 } },
      { id: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, nativeBounds: { x: 3840, y: 0, width: 1920, height: 1080 } },
    ];
    const negNat = linuxScreen.dipPointToNative(-100, 50, leftHi);
    check(negNat.x === 3640 && negNat.y === 100, '负原点 DIP 屏叠加原生 xrandr 原点时坐标换算正确');
    const autoLayout = linuxScreen.computeNativeLayout([
      { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 2 },
      { id: 2, bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
    ]);
    check(autoLayout[0].nativeBounds.width === 3840 && autoLayout[1].nativeBounds.x === 3840 && autoLayout[1].nativeBounds.width === 1920, '无 xrandr 时按 DIP 行列重叠推算各屏物理原点与尺寸');

    const xr = linuxScreen.parseXrandrMonitors('Monitors: 2\n 0: +*HDMI-1 3840/600x2160/340+0+0  HDMI-1\n 1: +DP-1 1920/530x1080/300+3840+0  DP-1\n');
    check(xr.length === 2 && xr[0].width === 3840 && xr[0].height === 2160 && xr[0].x === 0 && xr[1].x === 3840 && xr[1].width === 1920, '解析 xrandr --listmonitors 的原生物理矩形');

    // import 2x 截图：PNG 头尺寸 3840x2160 作为物理输出，不接受 Electron DIP 尺寸；窗口裁剪按原生像素 1:1。
    const png = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
    png.writeUInt32BE(3840, 16);
    png.writeUInt32BE(2160, 20);
    const pngSize = linuxScreen.parsePngDimensions(png);
    check(pngSize && pngSize.width === 3840 && pngSize.height === 2160, 'PNG IHDR 解析得到实际物理像素尺寸');
    const importMeta = linuxScreen.makeImportCaptureResult('/tmp/navi-import.png', pngSize, 2);
    check(importMeta.width === 3840 && importMeta.height === 2160 && importMeta.virtualX === 0 && importMeta.virtualY === 0 && importMeta.method === 'linux-import', 'import 回退元数据使用物理像素且原点为 X11 根坐标 (0,0)');
    const crop = linuxScreen.computeNativeWindowCrop(importMeta, { x: 100, y: 200, width: 800, height: 600 }, { width: 3840, height: 2160 });
    check(crop && crop.x0 === 100 && crop.y0 === 200 && crop.width === 800 && crop.height === 600 && crop.screenX === 100 && crop.screenY === 200, '2x 屏幕上观察裁剪元数据保持物理像素 1:1，不会二次缩放');
    const cropScaled = linuxScreen.computeNativeWindowCrop(importMeta, { x: 100, y: 200, width: 800, height: 600 }, { width: 1920, height: 1080 });
    check(cropScaled && cropScaled.x0 === 50 && cropScaled.width === 400 && cropScaled.screenX === 100 && cropScaled.screenY === 200 && cropScaled.windowWidth === 800, '展示图被发送前等比缩小后，裁剪回算仍映射到原生物理坐标');

    const oldSmoke = process.env.NAVI_LINUX_SMOKE;
    delete process.env.NAVI_LINUX_SMOKE;
    check(linuxScreen.isOwnWindow({ pid: process.pid, processName: 'electron' }) === true, '排除 Navi 自身进程窗口（pid 匹配）');
    check(linuxScreen.isOwnWindow({ pid: 999999, processName: 'navi' }) === true && linuxScreen.isOwnWindow({ pid: 999999, className: 'Navi' }) === true, '排除进程名或 WM_CLASS 为 Navi 的窗口');
    check(linuxScreen.isOwnWindow({ pid: 999999, processName: 'firefox' }) === false, '非 Navi 窗口不被误排除');
    process.env.NAVI_LINUX_SMOKE = '1';
    check(linuxScreen.isOwnWindow({ pid: process.pid, processName: 'electron' }) === false, '烟测模式允许同进程测试窗口作为观测目标');
    if (oldSmoke === undefined) delete process.env.NAVI_LINUX_SMOKE; else process.env.NAVI_LINUX_SMOKE = oldSmoke;
  }

  console.log('■ Linux OCR 语言包解析与按键规范化');
  {
    const langs = linuxOcr.parseLangList('List of available languages (3):\nchi_sim\neng\nosd\n');
    check(JSON.stringify(langs) === JSON.stringify(['chi_sim', 'eng']), '解析 tesseract --list-langs 并忽略 osd');
    check(JSON.stringify(linuxOcr.pickLanguages(['eng', 'jpn', 'chi_sim', 'osd'])) === JSON.stringify(['chi_sim', 'eng', 'jpn']), '按 chi_sim / eng / jpn 优先级拼接语言');
    check(linuxOcr.pickLanguages(['eng']).join('+') === 'eng', '只装了英文语言包时只用 eng');
    check(linuxAutomation.normalizeKeyCombo('Ctrl+Shift+S') === 'ctrl+shift+s', 'Ctrl+Shift+S 规范化为 xdotool 组合键');
    check(linuxAutomation.normalizeKeyCombo('Enter') === 'Return', 'Enter 映射为 Return');
    check(linuxAutomation.normalizeKeyCombo('Ctrl+Alt+Delete') === 'ctrl+alt+Delete', 'Delete 保留 keysym 名');
    check(linuxAutomation.normalizeKeyCombo('Super+Up') === 'super+Up', 'Win/Super 映射为 super');
    check(linuxAutomation.normalizeKeyCombo('F5') === 'F5', 'F5 功能键');
    check(linuxAutomation.normalizeKeyCombo('Ctrl+这不是键') === '', '无法识别的按键返回空字符串（调用方报错而不是乱按）');
    check(linuxAutomation.isUrl('https://example.com') && !linuxAutomation.isUrl('gedit'), '区分 URL 与应用名');
    const exec = new linuxAutomation.LinuxAutomationExecutor({ dataDir: root });
    check(exec._pointToNative({ x: 3840, y: 2160 }).x === 3840 && exec._pointToNative({ x: 3840, y: 2160 }).y === 2160, 'Linux 执行器坐标按原生物理像素直通，不做 DIP 换算');
    const pt = linuxAutomation.parsePointerLocation('X=123\nY=456\nSCREEN=0\nWINDOW=789\n');
    check(pt.x === 123 && pt.y === 456 && linuxAutomation.parsePointerWindow('X=123\nY=456\nSCREEN=0\nWINDOW=789\n') === 789, '解析指针位置与指针下窗口 id');
    const sm = linuxAutomation.smoothMoveArgs({ x: 0, y: 0 }, { x: 100, y: 50 });
    check(sm[0] === 'mousemove' && sm[sm.length - 3] === 'mousemove' && sm[sm.length - 2] === '100' && sm[sm.length - 1] === '50', '平滑移动参数以目标坐标结尾');
    check(linuxAutomation.pasteShortcutForWindow({ processName: 'gnome-terminal-', className: 'Gnome-terminal' }) === 'ctrl+shift+v', 'GNOME Terminal 使用 Ctrl+Shift+V 粘贴（兼容 /proc comm 截断）');
    check(linuxAutomation.pasteShortcutForWindow({ className: 'org.gnome.Terminal' }) === 'ctrl+shift+v', 'GNOME Console 使用终端粘贴快捷键');
    check(linuxAutomation.pasteShortcutForWindow({ processName: 'xterm', className: 'XTerm' }) === 'shift+Insert', 'xterm 使用 Shift+Insert 粘贴');
    check(linuxAutomation.pasteShortcutForWindow({ processName: 'firefox', className: 'firefox' }) === 'ctrl+v', '普通应用仍使用 Ctrl+V 粘贴');
    check(linuxAutomation.isTerminalWindow({ processName: 'konsole' }) && !linuxAutomation.isTerminalWindow({ processName: 'gedit', className: 'gedit' }), '区分终端窗口与普通应用窗口');
    check(linuxAutomation.isAsciiOnly('touch ~/a.txt\n') && !linuxAutomation.isAsciiOnly('中文输入'), '非 ASCII 文本不退回 xdotool 逐键输入');
  }

  console.log('■ Linux 截图编号目标（无 UIA/AT-SPI 时的 1–48 编号映射）');
  {
    const w = 420;
    const h = 220;
    function makeSyntheticShot() {
      const pixels = Buffer.alloc(w * h * 4, 235);
      for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
      const fill = (x, y, ww, hh, b, g, r) => {
        for (let yy = y; yy < y + hh; yy += 1) {
          for (let xx = x; xx < x + ww; xx += 1) {
            const i = (yy * w + xx) * 4;
            pixels[i] = b; pixels[i + 1] = g; pixels[i + 2] = r; pixels[i + 3] = 255;
          }
        }
      };
      const textBlock = (x, y, ww, hh) => {
        fill(x, y, ww, hh, 40, 40, 40);
        for (let xx = x + 3; xx < x + ww - 4; xx += 6) fill(xx, y + 3, 2, hh - 6, 245, 245, 245);
      };
      textBlock(60, 60, 90, 24);
      textBlock(200, 60, 80, 24);
      textBlock(80, 140, 100, 26);
      return pixels;
    }
    check(linuxNumbering.MAX_TARGETS === 48, 'Linux 本地编号上限固定为 48');
    const pixels = makeSyntheticShot();
    const original = Buffer.from(pixels);
    const targets = linuxNumbering.tagTargets(pixels, w, h, { labelScale: 1 });
    check(targets.length === 3, '从合成窗口截图中检测出 3 个候选点击目标');
    check(targets.map((t) => t.label).join(',') === '1,2,3', '候选目标按从上到下、从左到右编号 1–3');
    check(targets[0].box.x === 60 && targets[0].box.y === 63 && targets[0].cx === 105 && targets[0].cy === 71, '候选框与中心坐标保持原图像素');
    const labelPx = (targets[0].labelRect.top * w + targets[0].labelRect.left) * 4;
    check(pixels[labelPx] === 176 && pixels[labelPx + 1] === 0 && pixels[labelPx + 2] === 110, '截图上绘制粉色编号标签（BGRA）');
    check(!original.equals(pixels), '编号标注会修改截图像素供模型识别');
    const limited = makeSyntheticShot();
    const twoTargets = linuxNumbering.tagTargets(limited, w, h, { maxTargets: 2 });
    check(twoTargets.length === 2, 'maxTargets 可限制编号数量');
    check(linuxNumbering.tagTargets(Buffer.alloc(10), 10, 10).length === 0, '像素长度不匹配时安全返回空编号');

    const elements = linuxNumbering.buildNumberedElements(targets, {
      generation: 7, screenX: 10, screenY: 20, scaleX: 2, scaleY: 2,
    });
    check(elements.length === 3 && elements[0].id === 'n7-1' && elements[0].numberedLabel === 1, '编号附带观察代次生成唯一 element_id');
    check(elements[0].source === 'linux-numbering' && elements[0].actions.join(',') === 'click', '编号目标带来源标记并只声明点击动作');
    check(elements[0].clickPoint.x === 220 && elements[0].clickPoint.y === 162, '图上编号中心按窗口原点与缩放比例映射回真实坐标');
    check(elements[0].bounds.x === 130 && elements[0].bounds.y === 146 && elements[0].bounds.width === 180, '编号目标框同步映射到真实根窗口坐标');

    const exec = new linuxAutomation.LinuxAutomationExecutor({ dataDir: root });
    exec.lastObservation = { targetMode: 'numbered', elements };
    const hit = exec._resolveNumberedPoint('n7-1');
    check(hit && hit.x === 220 && hit.y === 162 && hit.label === 1, 'Linux 执行器按 element_id 解析编号中心坐标');
    check(exec._resolveNumberedPoint('n6-1') === null, '旧观察代次的编号 element_id 立即失效');
    const newer = linuxNumbering.buildNumberedElements([targets[0]], { generation: 8, screenX: 10, screenY: 20 });
    exec.lastObservation = { targetMode: 'numbered', elements: newer };
    check(exec._resolveNumberedPoint('n7-1') === null && exec._resolveNumberedPoint('n8-1').x === 115, '重新观察后只接受新代次编号，旧编号不可复用');
    check(exec._staleElementError('3').includes('element_id') && exec._staleElementError('3').includes('坐标'), '过期编号错误提示说明截图数字不是 element_id，并保留坐标兜底');
    check(exec._elementError().includes('desktop_type'), 'Linux 设值错误提示改用编号点击加 desktop_type');
  }

  console.log('\n结果：' + passed + ' 通过，0 失败');
} catch (err) {
  console.error('\n✗ 失败：' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
} finally {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) { /* ignore */ }
}