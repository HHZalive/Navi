'use strict';

/**
 * 将 release 产物安装到 %LOCALAPPDATA%\Jimi：
 *  - 项目目录（如 E:\ai_work）可能带低完整性标签，从那里启动的进程无法向系统托盘注册图标；
 *  - 安装到普通目录后由桌面快捷方式 Jimi.lnk 启动，托盘图标即可正常显示；
 *  - 应用数据保存在 %APPDATA%\Jimi（首次安装时自动迁移旧配置）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const APP_NAME = 'Jimi';
const APP_DIR_NAME = 'Jimi-win32-x64';
const LAUNCHER_NAME = 'Jimi.exe';
const UNINSTALLER_NAME = 'Uninstall.exe';

function localRoot() {
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Jimi');
}

function roamingDataDir() {
  return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Jimi');
}

function copyDirFresh(src, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
}

function migrateConfig(oldConfigPaths) {
  const roaming = roamingDataDir();
  const target = path.join(roaming, 'config.json');
  if (fs.existsSync(target)) return false;
  let source = '';
  for (const candidate of oldConfigPaths) {
    if (candidate && fs.existsSync(candidate)) { source = candidate; break; }
  }
  if (!source) return false;
  fs.mkdirSync(roaming, { recursive: true });
  fs.copyFileSync(source, target);
  return true;
}

function createDesktopShortcut(installRoot, targetExe) {
  const ps = [
    "$ErrorActionPreference = 'Stop'",
    "$desktop = [Environment]::GetFolderPath('Desktop')",
    "$shell = New-Object -ComObject WScript.Shell",
    "$lnkPath = Join-Path $desktop 'Jimi.lnk'",
    "$lnk = $shell.CreateShortcut($lnkPath)",
    "$lnk.TargetPath = $env:JIMI_TARGET",
    "$lnk.WorkingDirectory = $env:JIMI_WORKDIR",
    "$lnk.IconLocation = ($env:JIMI_ICON + ',0')",
    "$lnk.Description = 'Jimi 桌面助手'",
    "$lnk.Save()",
    "Write-Output $lnkPath",
  ].join('; ');
  const res = spawnSync('powershell', ['-NoProfile', '-Command', ps], {
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      JIMI_TARGET: targetExe,
      JIMI_WORKDIR: installRoot,
      JIMI_ICON: targetExe,
    },
  });
  if (res.status !== 0) {
    throw new Error('创建桌面快捷方式失败：' + (res.stderr || res.error || ('exit ' + res.status)));
  }
  return String(res.stdout || '').trim();
}

function installApp(options = {}) {
  const releaseDir = options.releaseDir || path.join(ROOT, 'release');
  const srcAppDir = path.join(releaseDir, APP_DIR_NAME);
  const srcLauncher = path.join(releaseDir, LAUNCHER_NAME);
  if (!fs.existsSync(path.join(srcAppDir, APP_NAME + '.exe'))) {
    throw new Error('找不到打包后的主程序：' + path.join(srcAppDir, APP_NAME + '.exe'));
  }
  if (!fs.existsSync(srcLauncher)) {
    throw new Error('找不到启动器：' + srcLauncher);
  }

  const installRoot = localRoot();
  const targetAppDir = path.join(installRoot, APP_DIR_NAME);
  const targetLauncher = path.join(installRoot, LAUNCHER_NAME);
  const srcUninstaller = path.join(releaseDir, UNINSTALLER_NAME);
  const targetUninstaller = path.join(installRoot, UNINSTALLER_NAME);

  fs.mkdirSync(installRoot, { recursive: true });
  try {
    copyDirFresh(srcAppDir, targetAppDir);
    fs.copyFileSync(srcLauncher, targetLauncher);
    if (fs.existsSync(srcUninstaller)) fs.copyFileSync(srcUninstaller, targetUninstaller);
    for (const legalName of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
      const legalSrc = path.join(releaseDir, legalName);
      if (fs.existsSync(legalSrc)) fs.copyFileSync(legalSrc, path.join(installRoot, legalName));
    }
  } catch (err) {
    if (err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES')) {
      throw new Error('无法覆盖正在运行的 Jimi。请先从托盘菜单退出 Jimi，再重新运行 npm run pack。');
    }
    throw err;
  }

  // 迁移旧配置：先看旧版本 release 数据目录，再看旧版本 %APPDATA%\DesktopAssistant。
  const migrated = migrateConfig([
    path.join(srcAppDir, 'data', 'config.json'),
    path.join(releaseDir, 'DesktopAssistant-win32-x64', 'data', 'config.json'),
    path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'DesktopAssistant', 'config.json'),
  ]);

  let shortcut = '';
  try {
    shortcut = createDesktopShortcut(installRoot, targetLauncher);
  } catch (err) {
    console.warn('[install] ' + (err && err.message ? err.message : err));
  }

  console.log('[install] 已安装到：' + installRoot);
  if (shortcut) console.log('[install] 桌面快捷方式：' + shortcut);
  if (migrated) console.log('[install] 已迁移旧配置到 ' + roamingDataDir());
  return { installRoot, targetAppDir, targetLauncher, shortcut, migrated };
}

if (require.main === module) {
  try {
    installApp();
  } catch (err) {
    console.error('[install] 安装失败：' + (err && err.message ? err.message : err));
    process.exitCode = 1;
  }
}

module.exports = { installApp, APP_NAME, APP_DIR_NAME, LAUNCHER_NAME, UNINSTALLER_NAME };