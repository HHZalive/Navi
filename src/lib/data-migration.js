'use strict';

/**
 * 旧产品名 Jimi → Navi 的首次启动数据迁移。
 *
 * 原则：
 *  - 只复制、不移动/不删除旧目录，旧数据保留作回退备份；
 *  - 目标目录里已经有 config.json 时不覆盖（视为已迁移或已有 Navi 数据）；
 *  - 跳过可直接重建的缓存、临时截图/脚本目录与外部浏览器登录用 profile，只带走过配置、对话、
 *    网页账号持久化分区（含重命名到 navi-web-*）、根级 Local State（Cookie 加密密钥）等关键状态；
 *  - 任何单文件读写失败都吞掉，迁移失败不能阻止应用启动（下次启动会重试）。
 */

const fs = require('fs');
const path = require('path');

// 这些目录是 Chromium / 浏览器缓存或临时数据，重新生成即可，不参与迁移。
const SKIP_DIRS = new Set([
  'cache', 'code cache', 'gpucache', 'grshadercache', 'shadercache',
  'dawngraphitecache', 'dawnwebgpucache', 'gpupersistentcache', 'blob_storage',
]);
const SKIP_FILES = new Set(['lock', 'lockfile']);
// 根目录下需要带走的小体积状态；大缓存、web-login-browser、helpers、automation、context 等一律不迁移。
const ROOT_FILES = ['Local State', 'Preferences', 'conversation.json', 'app.log'];
const ROOT_DIRS = ['Local Storage', 'Network', 'Session Storage', 'IndexedDB', 'WebStorage'];

function isDirectory(p) {
  try { return fs.statSync(p).isDirectory(); } catch (_) { return false; }
}

function copyTreeSkipCaches(src, dst) {
  try { fs.mkdirSync(dst, { recursive: true }); } catch (_) { return; }
  let entries = [];
  try { entries = fs.readdirSync(src, { withFileTypes: true }); } catch (_) { return; }
  for (const entry of entries) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
      copyTreeSkipCaches(from, to);
    } else if (entry.isFile()) {
      if (SKIP_FILES.has(entry.name.toLowerCase())) continue;
      try { fs.copyFileSync(from, to); } catch (_) { /* 旧程序可能正占用个别文件：跳过即可 */ }
    }
  }
}

function migrateLegacyDataDir(legacyDir, targetDir) {
  try {
    if (!legacyDir || !targetDir) return false;
    if (path.resolve(legacyDir).toLowerCase() === path.resolve(targetDir).toLowerCase()) return false;
    if (!isDirectory(legacyDir)) return false;
    if (fs.existsSync(path.join(targetDir, 'config.json'))) return false;
    try { fs.mkdirSync(targetDir, { recursive: true }); } catch (_) { return false; }

    let copiedParts = 0;
    for (const name of ROOT_DIRS) {
      const src = path.join(legacyDir, name);
      if (isDirectory(src)) {
        copyTreeSkipCaches(src, path.join(targetDir, name));
        copiedParts += 1;
      }
    }

    // 网页账号独立分区：旧目录名 Partitions/jimi-web-* → Partitions/navi-web-*。
    const legacyPartitions = path.join(legacyDir, 'Partitions');
    if (isDirectory(legacyPartitions)) {
      let entries = [];
      try { entries = fs.readdirSync(legacyPartitions, { withFileTypes: true }); } catch (_) { entries = []; }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const targetName = entry.name.startsWith('jimi-web-')
          ? 'navi-web-' + entry.name.slice('jimi-web-'.length)
          : entry.name;
        copyTreeSkipCaches(path.join(legacyPartitions, entry.name), path.join(targetDir, 'Partitions', targetName));
        copiedParts += 1;
      }
    }

    for (const name of ROOT_FILES) {
      const src = path.join(legacyDir, name);
      try {
        if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(targetDir, name));
      } catch (_) { /* ignore */ }
    }

    // config.json 最后复制：它作为「迁移完成」的标记，避免半途失败后下次启动误以为已经迁移过。
    const legacyConfig = path.join(legacyDir, 'config.json');
    if (!fs.existsSync(legacyConfig)) return false;
    try {
      fs.copyFileSync(legacyConfig, path.join(targetDir, 'config.json'));
    } catch (_) {
      return false;
    }
    return fs.existsSync(path.join(targetDir, 'config.json'));
  } catch (_) {
    return false;
  }
}

module.exports = { migrateLegacyDataDir };