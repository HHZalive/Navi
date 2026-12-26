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
  }

  console.log('\n结果：' + passed + ' 通过，0 失败');
} catch (err) {
  console.error('\n✗ 失败：' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
} finally {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) { /* ignore */ }
}