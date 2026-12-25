'use strict';

/**
 * Linux 发布打包脚本（只在 Linux 上运行）：
 *   1. 用 @electron/packager 生成 release/linux/Navi-linux-x64/
 *   2. 清理/校验产物：不能包含 data/、config.json、conversation.json、*.log（不含本机 API Key）
 *   3. 校验并附带 Electron LICENSE、LICENSES.chromium.html、项目 LICENSE 与 THIRD_PARTY_NOTICES.md
 *   4. 组装 AppImage（AppDir + appimagetool，工具自动下载到缓存目录，可用 NAVI_APPIMAGETOOL 指定）
 *   5. 组装 deb（dpkg-deb；Depends 由 dpkg-shlibdeps 按 Electron 二进制实际 NEEDED 库生成，不手写依赖）
 *   6. 校验 AppImage / deb 内文件清单
 *
 * 用法：
 *   npm run pack:linux              # AppImage + deb
 *   node scripts/pack-linux.js --deb-only
 *   node scripts/pack-linux.js --appimage-only
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const https = require('https');

const ROOT = path.resolve(__dirname, '..');
const RELEASE = path.join(ROOT, 'release', 'linux');
const APP_NAME = 'Navi';
const APP_DIR = path.join(RELEASE, `${APP_NAME}-linux-x64`);
const PACK_TMP = path.join(os.tmpdir(), `navi-pack-${process.pid}`);
const APPIMAGE_TOOL_URL = 'https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage';

const args = process.argv.slice(2);
const DEB_ONLY = args.includes('--deb-only');
const APPIMAGE_ONLY = args.includes('--appimage-only');

function log(msg) { console.log('[pack-linux] ' + msg); }

function run(cmd, cmdArgs, opts = {}) {
  const res = spawnSync(cmd, cmdArgs, { stdio: 'inherit', ...opts });
  if (res.error) throw new Error(`无法执行 ${cmd}: ${res.error.message}`);
  if (res.status !== 0) throw new Error(`${cmd} 退出码 ${res.status}`);
  return res;
}

function runCapture(cmd, cmdArgs, opts = {}) {
  const res = spawnSync(cmd, cmdArgs, { encoding: 'utf8', ...opts });
  return { ok: !res.error && res.status === 0, stdout: String(res.stdout || ''), stderr: String(res.stderr || ''), error: res.error };
}

function hasCommand(name) {
  return runCapture('sh', ['-c', `command -v ${name}`]).ok;
}

function download(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 6) return reject(new Error('重定向次数过多：' + url));
    const req = https.get(url, { headers: { 'User-Agent': 'navi-pack-linux' }, timeout: 60000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        download(next, dest, redirects + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`下载失败 HTTP ${res.statusCode}: ${url}`)); }
      const tmp = dest + '.part';
      const file = fs.createWriteStream(tmp);
      res.pipe(file);
      file.on('finish', () => { file.close(() => { fs.renameSync(tmp, dest); resolve(dest); }); });
      file.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('下载超时')); });
  });
}

function sanitizeAppPayload(appDir) {
  for (const name of ['data', 'config.json', 'conversation.json', 'app.log']) {
    fs.rmSync(path.join(appDir, name), { recursive: true, force: true });
  }
  for (const entry of fs.readdirSync(appDir, { withFileTypes: true })) {
    if (entry.isFile() && /\.log$/i.test(entry.name)) fs.rmSync(path.join(appDir, entry.name), { force: true });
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
  walk(appDir);
  if (forbidden.length) throw new Error('打包产物中仍包含用户数据/日志文件：' + forbidden.join(', '));
  log('已清理并校验产物不含用户配置、会话与日志（不会打包本机 API Key）。');
}

function prepareLegalFiles(appDir) {
  const rootLicense = path.join(ROOT, 'LICENSE');
  const rootNotices = path.join(ROOT, 'THIRD_PARTY_NOTICES.md');
  for (const file of [rootLicense, rootNotices]) {
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) throw new Error('缺少开源许可文件：' + file);
  }
  const electronLicenseDst = path.join(appDir, 'LICENSE');
  const electronLicenseSrc = path.join(ROOT, 'node_modules', 'electron', 'LICENSE');
  if (!fs.existsSync(electronLicenseDst) || fs.statSync(electronLicenseDst).size === 0) {
    if (!fs.existsSync(electronLicenseSrc)) throw new Error('打包产物缺少 Electron 的 LICENSE，且找不到 node_modules/electron/LICENSE。');
    fs.copyFileSync(electronLicenseSrc, electronLicenseDst);
  }
  if (!/Electron contributors/i.test(fs.readFileSync(electronLicenseDst, 'utf8'))) throw new Error('Electron LICENSE 内容校验失败');
  const chromiumDst = path.join(appDir, 'LICENSES.chromium.html');
  const chromiumSrc = path.join(ROOT, 'node_modules', 'electron', 'dist', 'LICENSES.chromium.html');
  if (!fs.existsSync(chromiumDst) || fs.statSync(chromiumDst).size < 100000) {
    if (!fs.existsSync(chromiumSrc)) throw new Error('打包产物缺少 LICENSES.chromium.html，且找不到本机 Electron 开发包中的副本。');
    fs.copyFileSync(chromiumSrc, chromiumDst);
  }
  if (fs.statSync(chromiumDst).size < 100000) throw new Error('LICENSES.chromium.html 大小异常');
  const resourcesDir = path.join(appDir, 'resources');
  fs.mkdirSync(resourcesDir, { recursive: true });
  fs.copyFileSync(rootLicense, path.join(resourcesDir, 'LICENSE'));
  fs.copyFileSync(rootNotices, path.join(resourcesDir, 'THIRD_PARTY_NOTICES.md'));
  fs.copyFileSync(rootLicense, path.join(RELEASE, 'LICENSE'));
  fs.copyFileSync(rootNotices, path.join(RELEASE, 'THIRD_PARTY_NOTICES.md'));
  log('已校验并随包附带 Electron LICENSE、Chromium 第三方许可、项目 LICENSE 与 THIRD_PARTY_NOTICES.md。');
}

async function packApp() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const { packager } = await import('@electron/packager');
  const options = {
    dir: ROOT,
    name: APP_NAME,
    executableName: APP_NAME,
    platform: 'linux',
    arch: process.arch === 'arm64' ? 'arm64' : 'x64',
    out: RELEASE,
    overwrite: true,
    tmpdir: PACK_TMP,
    asar: true,
    icon: path.join(ROOT, 'assets', 'icon.png'),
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
  const started = Date.now();
  try {
    fs.mkdirSync(PACK_TMP, { recursive: true });
    const appPaths = await packager(options);
    log(`已生成应用目录：${appPaths.join(', ')}（${((Date.now() - started) / 1000).toFixed(1)}s）`);
  } finally {
    try { fs.rmSync(PACK_TMP, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
  sanitizeAppPayload(APP_DIR);
  prepareLegalFiles(APP_DIR);
  return pkg;
}

function buildDesktopEntry(execLine) {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=Navi',
    'Comment=Navi desktop assistant',
    `Exec=${execLine}`,
    'Icon=navi',
    'Terminal=false',
    'Categories=Utility;',
    'StartupNotify=false',
    'StartupWMClass=Navi',
    '',
  ].join('\n');
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(from), to);
    } else if (entry.isDirectory()) {
      copyDir(from, to);
    } else {
      fs.copyFileSync(from, to);
      fs.chmodSync(to, fs.statSync(from).mode & 0o777);
    }
  }
}

async function ensureAppImageTool() {
  const cacheDir = process.env.NAVI_PACK_CACHE || path.join(os.homedir(), '.cache', 'navi-pack');
  const tool = process.env.NAVI_APPIMAGETOOL || path.join(cacheDir, 'appimagetool-x86_64.AppImage');
  if (fs.existsSync(tool)) return tool;
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  log('下载 appimagetool：' + APPIMAGE_TOOL_URL);
  await download(APPIMAGE_TOOL_URL, tool);
  fs.chmodSync(tool, 0o755);
  return tool;
}

async function buildAppImage(pkg) {
  const tool = await ensureAppImageTool();
  const work = path.join(PACK_TMP, 'appimage');
  const appDir = path.join(work, 'Navi.AppDir');
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  copyDir(APP_DIR, appDir);
  fs.symlinkSync('Navi', path.join(appDir, 'AppRun'));
  fs.writeFileSync(path.join(appDir, 'navi.desktop'), buildDesktopEntry('Navi %U'));
  fs.copyFileSync(path.join(ROOT, 'assets', 'icon.png'), path.join(appDir, 'navi.png'));
  fs.symlinkSync('navi.png', path.join(appDir, '.DirIcon'));
  if (fs.existsSync(path.join(appDir, 'navi.desktop'))) {
    // 根目录的 Navi.desktop 也可被部分桌面环境识别：在 AppDir 根保留一份小写 navi.desktop（AppImage 规范要求）。
  }
  const outPath = path.join(RELEASE, `${APP_NAME}-${pkg.version}-linux-x64.AppImage`);
  fs.rmSync(outPath, { force: true });
  run(tool, ['--no-appstream', appDir, outPath], {
    env: { ...process.env, ARCH: 'x64', APPIMAGE_EXTRACT_AND_RUN: '1', NO_CLEANUP: '1' },
  });
  fs.chmodSync(outPath, 0o755);

  // 校验：解包检查 AppImage 内必须包含 app.asar 与许可文件。
  const extractDir = path.join(work, 'extract');
  fs.mkdirSync(extractDir, { recursive: true });
  run(outPath, ['--appimage-extract'], { cwd: extractDir, env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '1' } });
  const sq = path.join(extractDir, 'squashfs-root');
  for (const rel of ['Navi', 'resources/app.asar', 'LICENSE', 'LICENSES.chromium.html', 'resources/LICENSE', 'resources/THIRD_PARTY_NOTICES.md', 'navi.desktop', 'AppRun']) {
    if (!fs.existsSync(path.join(sq, rel))) throw new Error('AppImage 内容校验失败，缺少：' + rel);
  }
  const list = runCapture('find', [sq, '-maxdepth', '4']).stdout;
  if (/(^|\/)(config\.json|conversation\.json)$/.test(list)) throw new Error('AppImage 中出现了配置/会话文件');
  const sizeMb = (fs.statSync(outPath).size / 1024 / 1024).toFixed(1);
  log(`已生成 AppImage：${outPath}（${sizeMb} MB，校验通过）`);
  return outPath;
}

function computeDebDepends(stagingDir, binaryRelPath) {
  if (!hasCommand('dpkg-shlibdeps')) {
    throw new Error('缺少 dpkg-shlibdeps（dpkg-dev 包）：Debian/Ubuntu 请先 sudo apt install dpkg-dev，然后再运行打包。');
  }
  const debianDir = path.join(stagingDir, 'debian');
  fs.mkdirSync(debianDir, { recursive: true });
  fs.writeFileSync(path.join(debianDir, 'control'), [
    'Source: navi',
    'Section: utils',
    'Priority: optional',
    'Maintainer: Navi Maintainers <hhzalive@users.noreply.github.com>',
    'Standards-Version: 4.6.0',
    '',
    'Package: navi',
    'Architecture: amd64',
    '',
  ].join('\n'));
  try {
    const res = runCapture('dpkg-shlibdeps', ['-O', binaryRelPath], { cwd: stagingDir });
    if (!res.ok) throw new Error('dpkg-shlibdeps 失败：' + (res.stderr || res.stdout || (res.error && res.error.message) || '').trim());
    const m = /^shlibs:Depends=(.+)$/m.exec(res.stdout);
    if (!m) throw new Error('dpkg-shlibdeps 没有返回依赖列表：' + res.stdout);
    return m[1].trim().replace(/\s+/g, ' ');
  } finally {
    fs.rmSync(debianDir, { recursive: true, force: true });
  }
}

function dirSizeKb(dir) {
  const res = runCapture('du', ['-sk', dir]);
  return Number(String(res.stdout).split(/\s+/)[0]) || 0;
}

function buildDeb(pkg) {
  if (!hasCommand('dpkg-deb')) throw new Error('缺少 dpkg-deb（dpkg 包），无法生成 .deb。');
  const work = path.join(PACK_TMP, 'deb');
  const staging = path.join(work, `navi_${pkg.version}_amd64`);
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(path.join(staging, 'DEBIAN'), { recursive: true });
  fs.mkdirSync(path.join(staging, 'usr', 'lib'), { recursive: true });
  fs.mkdirSync(path.join(staging, 'usr', 'bin'), { recursive: true });
  fs.mkdirSync(path.join(staging, 'usr', 'share', 'applications'), { recursive: true });
  fs.mkdirSync(path.join(staging, 'usr', 'share', 'doc', 'navi'), { recursive: true });
  copyDir(APP_DIR, path.join(staging, 'usr', 'lib', 'navi'));
  fs.symlinkSync('/usr/lib/navi/Navi', path.join(staging, 'usr', 'bin', 'navi'));
  fs.writeFileSync(path.join(staging, 'usr', 'share', 'applications', 'navi.desktop'), buildDesktopEntry('/usr/bin/navi %U'));
  for (const size of [32, 64, 128, 256]) {
    const src = path.join(ROOT, 'assets', `icon-${size}.png`);
    if (!fs.existsSync(src)) continue;
    const dir = path.join(staging, 'usr', 'share', 'icons', 'hicolor', `${size}x${size}`, 'apps');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(src, path.join(dir, 'navi.png'));
  }
  fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(staging, 'usr', 'share', 'doc', 'navi', 'LICENSE'));
  fs.copyFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), path.join(staging, 'usr', 'share', 'doc', 'navi', 'THIRD_PARTY_NOTICES.md'));
  fs.writeFileSync(path.join(staging, 'usr', 'share', 'doc', 'navi', 'copyright'), [
    'Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/',
    'Upstream-Name: Navi',
    'Source: https://github.com/HHZalive/Navi',
    '',
    'Files: *',
    'Copyright: 2026 Navi Authors',
    'License: MIT',
    ' Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:',
    ' The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.',
    ' THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.',
    ' On Debian systems the full text of the MIT license may also be found in /usr/share/common-licenses/MIT and in /usr/lib/navi/resources/LICENSE.',
    '',
  ].join('\n'));

  const depends = computeDebDepends(staging, 'usr/lib/navi/Navi');
  const installedKb = dirSizeKb(staging);
  const control = [
    'Package: navi',
    `Version: ${pkg.version}`,
    'Section: utils',
    'Priority: optional',
    'Architecture: amd64',
    `Installed-Size: ${installedKb}`,
    'Maintainer: Navi Maintainers <hhzalive@users.noreply.github.com>',
    'Homepage: https://github.com/HHZalive/Navi',
    `Depends: ${depends}`,
    'Recommends: tesseract-ocr, tesseract-ocr-chi-sim, tesseract-ocr-jpn, xdotool, xclip',
    'Description: Navi desktop assistant',
    ' A retro terminal style AI desktop assistant with multi-provider chat,',
    ' screen awareness, and desktop automation.',
    ' OCR and desktop automation need optional system tools: tesseract-ocr',
    ' with chi_sim/jpn language packs, xdotool, xclip, x11-utils.',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(staging, 'DEBIAN', 'control'), control, { mode: 0o644 });
  fs.chmodSync(path.join(staging, 'usr', 'lib', 'navi', 'Navi'), 0o755);

  for (const rel of ['usr/lib/navi/resources/app.asar', 'usr/lib/navi/LICENSE', 'usr/lib/navi/LICENSES.chromium.html', 'usr/lib/navi/resources/LICENSE', 'usr/lib/navi/resources/THIRD_PARTY_NOTICES.md']) {
    if (!fs.existsSync(path.join(staging, rel))) throw new Error('deb 暂存目录缺少：' + rel);
  }

  const outPath = path.join(RELEASE, `${APP_NAME}-${pkg.version}-linux-x64.deb`);
  fs.rmSync(outPath, { force: true });
  run('dpkg-deb', ['--build', '--root-owner-group', staging, outPath]);

  const listRes = runCapture('dpkg-deb', ['-c', outPath]);
  const listing = listRes.stdout;
  for (const needle of ['./usr/lib/navi/Navi', './usr/lib/navi/resources/app.asar', './usr/bin/navi', './usr/share/applications/navi.desktop', './usr/share/doc/navi/LICENSE']) {
    if (!listing.includes(needle)) throw new Error('deb 内容校验失败，缺少：' + needle);
  }
  if (/(^|\s)(\.\/)?(usr\/lib\/navi\/)?(config\.json|conversation\.json)(\s|$)/m.test(listing)) throw new Error('deb 中出现了配置/会话文件');
  const sizeMb = (fs.statSync(outPath).size / 1024 / 1024).toFixed(1);
  log(`已生成 deb：${outPath}（${sizeMb} MB，Depends 由 dpkg-shlibdeps 生成，校验通过）`);
  return outPath;
}

function sha256(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

async function main() {
  if (process.platform !== 'linux') throw new Error('scripts/pack-linux.js 只能在 Linux 上运行（AppImage 运行时与 dpkg 工具链都是 Linux 专用）。');
  if (process.arch !== 'x64') throw new Error('目前只支持 x86_64（amd64）打包：' + process.arch);
  for (const tool of ['dpkg-deb', 'dpkg-shlibdeps']) {
    if (!hasCommand(tool)) throw new Error(`缺少打包工具 ${tool}，Debian/Ubuntu 请先：sudo apt install dpkg-dev`);
  }
  fs.mkdirSync(RELEASE, { recursive: true });
  const pkg = await packApp();
  const outputs = [];
  if (!DEB_ONLY) outputs.push(await buildAppImage(pkg));
  if (!APPIMAGE_ONLY) outputs.push(buildDeb(pkg));
  log('完成（版本 ' + pkg.version + '）。产物：');
  for (const file of outputs) log(`  ${file}  (${(fs.statSync(file).size / 1024 / 1024).toFixed(1)} MB, sha256 ${sha256(file).slice(0, 16)}…)`);
}

main().catch((err) => {
  console.error('[pack-linux] 打包失败：' + (err && err.stack ? err.stack : err));
  try { fs.rmSync(PACK_TMP, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  process.exitCode = 1;
});