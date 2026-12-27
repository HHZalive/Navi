'use strict';

/**
 * 一键打包脚本：
 *  1. 用 @electron/packager 生成 release/windows/Navi-win32-x64/Navi.exe
 *  2. 清理打包产物中的用户数据（data/、config.json、conversation.json、日志），确保发布包不含本机 API Key
 *  3. 编译托盘宿主 release/windows/Navi.exe（带 Navi 图标，托盘常驻，负责拉起主程序）
 *  4. 编译卸载器 release/windows/Uninstall.exe（结束进程、清除数据/Key/截图/自启/快捷方式并自删）
 *  5. 生成 release/windows/Navi-<版本>-win32-x64.zip 发布压缩包并校验其中没有配置/密钥文件
 *  6. 默认同步安装到 %LOCALAPPDATA%\Navi 并创建桌面快捷方式（--no-install 可跳过安装，只生成发布包）
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { installApp, APP_NAME } = require('./install');

const ROOT = path.resolve(__dirname, '..');
const RELEASE = path.join(ROOT, 'release', 'windows');
// 临时目录必须与 release 位于同一盘符（Windows 跨盘 rename 会报 EPERM），且不能位于待打包目录内部。
const PACK_TMP = path.join(path.dirname(ROOT), '.desktop_assistant_pack_tmp');
const APP_DIR = path.join(RELEASE, APP_NAME + '-win32-x64');
const LAUNCHER_NAME = 'Navi.exe';
const UNINSTALLER_NAME = 'Uninstall.exe';
const SKIP_INSTALL = process.argv.includes('--no-install');

function findElectronZipDir(version) {
  const zipName = `electron-v${version}-win32-x64.zip`;
  const cacheRoots = [
    process.env.ELECTRON_ZIP_DIR,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'electron', 'Cache') : '',
    path.join(os.homedir(), 'AppData', 'Local', 'electron', 'Cache'),
    path.join(os.homedir(), '.cache', 'electron'),
  ].filter(Boolean);

  for (const root of cacheRoots) {
    if (!root || !fs.existsSync(root)) continue;
    if (fs.existsSync(path.join(root, zipName))) return root;
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(root, entry.name, zipName);
      if (fs.existsSync(candidate)) return path.join(root, entry.name);
    }
  }
  return '';
}

function buildNativeLibrary() {
  const cscCandidates = [
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  const csc = cscCandidates.find((p) => fs.existsSync(p));
  if (!csc) {
    throw new Error('未找到 C# 编译器 csc.exe，无法重新编译 NaviNative.dll。');
  }
  const source = path.join(ROOT, 'src', 'lib', 'NaviNative.cs');
  const outFile = path.join(ROOT, 'src', 'lib', 'NaviNative.dll');
  if (!fs.existsSync(source)) throw new Error('缺少 NaviNative.cs，无法编译桌面自动化原生组件。');
  const args = [
    '/nologo',
    '/target:library',
    '/optimize+',
    '/codepage:65001',
    '/out:' + outFile,
    source,
  ];
  const res = spawnSync(csc, args, { stdio: 'inherit', windowsHide: true });
  if (res.status !== 0 || !fs.existsSync(outFile) || fs.statSync(outFile).size < 1024) {
    throw new Error('NaviNative.dll 编译失败，退出码 ' + res.status);
  }
  console.log('[pack] 已从源码重新编译：' + outFile);
}

function buildLauncher() {
  const cscCandidates = [
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  const csc = cscCandidates.find((p) => fs.existsSync(p));
  if (!csc) {
    throw new Error('未找到 C# 编译器 csc.exe，无法生成托盘宿主。');
  }
  const source = path.join(ROOT, 'scripts', 'launcher', 'Launcher.cs');
  const icon = path.join(ROOT, 'assets', 'icon.ico');
  const outFile = path.join(RELEASE, LAUNCHER_NAME);
  const args = [
    '/nologo',
    '/target:winexe',
    '/optimize+',
    '/codepage:65001',
    '/r:System.Windows.Forms.dll',
    '/r:System.Drawing.dll',
    '/win32icon:' + icon,
    '/out:' + outFile,
    source,
  ];
  const res = spawnSync(csc, args, { stdio: 'inherit', windowsHide: true });
  if (res.status !== 0) {
    throw new Error('托盘宿主编译失败，退出码 ' + res.status);
  }
  console.log('[pack] 已生成托盘宿主：' + outFile);
}

function buildUninstaller() {
  const cscCandidates = [
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  const csc = cscCandidates.find((p) => fs.existsSync(p));
  if (!csc) {
    throw new Error('未找到 C# 编译器 csc.exe，无法生成卸载器。');
  }
  const source = path.join(ROOT, 'scripts', 'uninstaller', 'Uninstaller.cs');
  const icon = path.join(ROOT, 'assets', 'icon.ico');
  const outFile = path.join(RELEASE, UNINSTALLER_NAME);
  const args = [
    '/nologo',
    '/target:winexe',
    '/optimize+',
    '/codepage:65001',
    '/r:System.Windows.Forms.dll',
    '/r:System.Drawing.dll',
    '/win32icon:' + icon,
    '/out:' + outFile,
    source,
  ];
  const res = spawnSync(csc, args, { stdio: 'inherit', windowsHide: true });
  if (res.status !== 0) {
    throw new Error('卸载器编译失败，退出码 ' + res.status);
  }
  console.log('[pack] 已生成卸载器：' + outFile);
}

function sanitizeAppPayload(appDir) {
  // 运行时配置与密钥只保存在用户的 %APPDATA%\Navi，绝不能进入打包产物或 GitHub Release。
  for (const name of ['data', 'config.json', 'conversation.json', 'app.log']) {
    fs.rmSync(path.join(appDir, name), { recursive: true, force: true });
  }
  for (const entry of fs.readdirSync(appDir, { withFileTypes: true })) {
    if (entry.isFile() && /\.log$/i.test(entry.name)) {
      fs.rmSync(path.join(appDir, entry.name), { force: true });
    }
  }
  // 清理 release/windows 目录中的旧压缩包，避免被再次打进新包。
  for (const entry of fs.readdirSync(RELEASE, { withFileTypes: true })) {
    if (entry.isFile() && /\.zip$/i.test(entry.name)) {
      fs.rmSync(path.join(RELEASE, entry.name), { force: true });
    }
  }
  const forbidden = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.toLowerCase() === 'data') forbidden.push(full);
        walk(full);
      } else if (/^(config|conversation)\.json$/i.test(entry.name) || /\.log$/i.test(entry.name)) {
        forbidden.push(full);
      }
    }
  };
  walk(RELEASE);
  if (forbidden.length) {
    throw new Error('发布产物中仍包含用户数据/日志文件：' + forbidden.join(', '));
  }
  console.log('[pack] 已清理产物中的用户配置、会话与日志（不会打包本机 API Key）。');
}

function prepareReleaseLegalFiles(appDir) {
  const rootLicense = path.join(ROOT, 'LICENSE');
  const rootNotices = path.join(ROOT, 'THIRD_PARTY_NOTICES.md');
  for (const file of [rootLicense, rootNotices]) {
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
      throw new Error('缺少开源许可文件：' + file);
    }
  }

  // Electron 官方许可证与 Chromium/Node 第三方许可：packager 通常会随 Electron 运行时复制，
  // 这里再做一次存在性与内容检查，缺失时从本机 Electron 开发包补齐，确保发布包合规。
  const electronLicenseDst = path.join(appDir, 'LICENSE');
  const electronLicenseSrc = path.join(ROOT, 'node_modules', 'electron', 'LICENSE');
  if (!fs.existsSync(electronLicenseDst) || fs.statSync(electronLicenseDst).size === 0) {
    if (!fs.existsSync(electronLicenseSrc)) {
      throw new Error('打包产物缺少 Electron 的 LICENSE 文件，且找不到 node_modules/electron/LICENSE。');
    }
    fs.copyFileSync(electronLicenseSrc, electronLicenseDst);
  }
  const electronLicenseText = fs.readFileSync(electronLicenseDst, 'utf8');
  if (!/Electron contributors/i.test(electronLicenseText) || !/Permission is hereby granted/i.test(electronLicenseText)) {
    throw new Error('打包产物中的 Electron LICENSE 内容校验失败：' + electronLicenseDst);
  }

  const chromiumLicenseDst = path.join(appDir, 'LICENSES.chromium.html');
  const chromiumLicenseSrc = path.join(ROOT, 'node_modules', 'electron', 'dist', 'LICENSES.chromium.html');
  if (!fs.existsSync(chromiumLicenseDst) || fs.statSync(chromiumLicenseDst).size < 100000) {
    if (!fs.existsSync(chromiumLicenseSrc)) {
      throw new Error('打包产物缺少 Electron/Chromium 的 LICENSES.chromium.html，且找不到本机 Electron 开发包中的副本。');
    }
    fs.copyFileSync(chromiumLicenseSrc, chromiumLicenseDst);
  }
  if (fs.statSync(chromiumLicenseDst).size < 100000) {
    throw new Error('打包产物中的 LICENSES.chromium.html 大小异常：' + chromiumLicenseDst);
  }

  // 项目自身 MIT 许可证与第三方组件声明同时放入：
  //  1) release/windows/ 根目录（ZIP 发布包根目录可见）
  //  2) Navi 应用 resources/（安装目录内随包可见，Electron 自身的 LICENSE 保留在应用根目录）
  const resourcesDir = path.join(appDir, 'resources');
  fs.mkdirSync(resourcesDir, { recursive: true });
  fs.copyFileSync(rootLicense, path.join(resourcesDir, 'LICENSE'));
  fs.copyFileSync(rootNotices, path.join(resourcesDir, 'THIRD_PARTY_NOTICES.md'));
  fs.copyFileSync(rootLicense, path.join(RELEASE, 'LICENSE'));
  fs.copyFileSync(rootNotices, path.join(RELEASE, 'THIRD_PARTY_NOTICES.md'));
  console.log('[pack] 已校验并随包附带 Electron LICENSE、Chromium 第三方许可、项目 LICENSE 与 THIRD_PARTY_NOTICES.md。');
}

function buildReleaseZip(version) {
  const zipName = `${APP_NAME}-${version}-win32-x64.zip`;
  const zipPath = path.join(RELEASE, zipName);
  const tmpZip = path.join(ROOT, '.tmp-release.zip');
  const stageDir = path.join(ROOT, '.tmp-zip-stage');
  fs.rmSync(tmpZip, { force: true });
  fs.rmSync(stageDir, { recursive: true, force: true });
  // 仅收录 Windows 分发文件（release/windows 目录已与其他平台产物分开）。
  fs.mkdirSync(stageDir, { recursive: true });
  try {
    for (const rel of [`${APP_NAME}-win32-x64`, `${APP_NAME}.exe`, 'Uninstall.exe', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) {
      const src = path.join(RELEASE, rel);
      if (fs.existsSync(src)) fs.cpSync(src, path.join(stageDir, rel), { recursive: true });
    }
    const ps = [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      "[System.IO.Compression.ZipFile]::CreateFromDirectory($env:NAVI_ZIP_SRC, $env:NAVI_ZIP_DST, [System.IO.Compression.CompressionLevel]::Optimal, $false)",
    ].join('; ');
    const res = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      stdio: 'inherit',
      windowsHide: true,
      env: { ...process.env, NAVI_ZIP_SRC: stageDir, NAVI_ZIP_DST: tmpZip },
    });
    if (res.status !== 0 || !fs.existsSync(tmpZip)) {
      throw new Error('生成发布压缩包失败（退出码 ' + res.status + '）');
    }
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
  fs.renameSync(tmpZip, zipPath);

  const verify = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.IO.Compression.FileSystem",
    "$zip = [System.IO.Compression.ZipFile]::OpenRead($env:NAVI_ZIP_PATH)",
    "try {",
    "  $names = @($zip.Entries | ForEach-Object { $_.FullName -replace '\\\\', '/' })",
    "  $bad = @($names | Where-Object { $_ -match '(^|/)(data|config\\.json|conversation\\.json)(/|$)' -or $_ -match '\\.log$' })",
    "  if ($bad.Count -gt 0) { throw ('Unexpected config/log files in zip: ' + ($bad -join ', ')) }",
    "  $extra = @($names | Where-Object { $_ -notmatch '^Navi-win32-x64/' -and $_ -notin @('Navi.exe','Uninstall.exe','LICENSE','THIRD_PARTY_NOTICES.md') })",
    "  if ($extra.Count -gt 0) { throw ('Unexpected non-Windows files in zip: ' + ($extra -join ', ')) }",
    "  if ($names -notcontains 'Uninstall.exe' -or $names -notcontains 'Navi.exe' -or $names -notcontains 'Navi-win32-x64/Navi.exe' -or $names -notcontains 'Navi-win32-x64/resources/app.asar') { throw ('Missing required files in zip: ' + ($names -join ', ')) }",
    "  $requiredLegal = @('LICENSE','THIRD_PARTY_NOTICES.md','Navi-win32-x64/LICENSE','Navi-win32-x64/LICENSES.chromium.html','Navi-win32-x64/resources/LICENSE','Navi-win32-x64/resources/THIRD_PARTY_NOTICES.md')",
    "  foreach ($legal in $requiredLegal) { if ($names -notcontains $legal) { throw ('Missing license/notice file in zip: ' + $legal) } }",
    "  Write-Output ('ZIP_ENTRIES=' + $names.Count)",
    "} finally { $zip.Dispose() }",
  ].join('\n');
  const check = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', verify], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, NAVI_ZIP_PATH: zipPath },
  });
  if (check.status !== 0) {
    throw new Error('发布包校验失败：' + String(check.stderr || check.stdout || '').trim());
  }
  const sizeMb = (fs.statSync(zipPath).size / 1024 / 1024).toFixed(1);
  console.log('[pack] 已生成发布压缩包：' + zipPath + '（' + sizeMb + ' MB，校验通过，不含配置与 API Key）');
  return zipPath;
}

async function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const electronVersion = String((pkg.devDependencies && pkg.devDependencies.electron) || '').replace(/^[^\d]*/, '');
  const zipDir = findElectronZipDir(electronVersion);
  if (zipDir) console.log('[pack] 使用本机 Electron 缓存：' + zipDir);
  else console.log('[pack] 未找到 Electron ' + electronVersion + ' 的本地缓存，将尝试在线下载。');

  // 清理已移除的旧名称产物（含改名前的 Jimi 目录、启动器、旧 zip 与校验文件），避免继续误点旧程序。
  for (const legacy of [
    path.join(RELEASE, 'DesktopAssistant-win32-x64'),
    path.join(RELEASE, '流光桌面助手.exe'),
  ]) {
    try { fs.rmSync(legacy, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
  try {
    for (const name of fs.readdirSync(RELEASE)) {
      if (/^(Jimi|DesktopAssistant|流光桌面助手)([._-].*)?$/i.test(name)) {
        try { fs.rmSync(path.join(RELEASE, name), { recursive: true, force: true }); } catch (_) { /* ignore */ }
      }
    }
  } catch (_) { /* ignore */ }

  const { packager } = await import('@electron/packager');
  const options = {
    dir: ROOT,
    name: APP_NAME,
    executableName: APP_NAME,
    platform: 'win32',
    arch: 'x64',
    out: RELEASE,
    overwrite: true,
    tmpdir: PACK_TMP,
    asar: true,
    icon: path.join(ROOT, 'assets', 'icon.ico'),
    extraResource: [
      path.join(ROOT, 'assets'),
      path.join(ROOT, 'LICENSE'),
      path.join(ROOT, 'THIRD_PARTY_NOTICES.md'),
    ],
    appVersion: pkg.version,
    appCopyright: 'Copyright © 2026',
    ignore: [
      /^\/release($|\/)/,
      /^\/android($|\/)/,
      /^\/tests($|\/)/,
      /^\/scripts($|\/)/,
      /^\/docs($|\/)/,
      /^\/\.tmp/,
      /^\/\.probe/,
      /^\/\.git($|\/)/,
      /^\/dsh_probe\.txt$/,
      /^\/.*\.md$/,
    ],
  };
  if (zipDir) options.electronZipDir = zipDir;

  const started = Date.now();
  buildNativeLibrary();
  try {
    fs.rmSync(PACK_TMP, { recursive: true, force: true });
    const appPaths = await packager(options);
    console.log('[pack] 已生成应用目录：' + appPaths.join(', ') + '（' + ((Date.now() - started) / 1000).toFixed(1) + 's）');
  } finally {
    try { fs.rmSync(PACK_TMP, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }

  sanitizeAppPayload(APP_DIR);
  prepareReleaseLegalFiles(APP_DIR);
  buildLauncher();
  buildUninstaller();
  const zipPath = buildReleaseZip(pkg.version);

  let installed = null;
  if (!SKIP_INSTALL) {
    installed = installApp({ releaseDir: RELEASE });
  }

  console.log('[pack] 完成（版本 ' + pkg.version + '）。');
  console.log('        发布压缩包：' + zipPath + '                                   ← 可上传到 GitHub Releases');
  console.log('        release\\windows\\' + LAUNCHER_NAME + '                  ← 分发包入口（会自动转交给已安装副本）');
  console.log('        release\\windows\\' + UNINSTALLER_NAME + '              ← 卸载器（结束进程并清除数据、自启、快捷方式和程序文件）');
  if (installed) {
    console.log('        桌面快捷方式 Navi.lnk                      ← 日常直接双击启动（托盘图标可见）');
    console.log('        安装目录：' + installed.installRoot);
  } else {
    console.log('        已跳过本机安装（--no-install）；需要本地更新请运行 npm run pack 或 npm run install:app');
  }
}

main().catch((err) => {
  console.error('[pack] 打包失败：' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
});