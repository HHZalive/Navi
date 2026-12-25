'use strict';

/**
 * Linux OCR：调用外部 Tesseract CLI（不打进安装包）。
 *  - 可执行文件：环境变量 NAVI_TESSERACT_PATH，默认 PATH 里的 tesseract；
 *  - 语言包：自动挑选已安装的 chi_sim / eng / jpn（按此优先级用 + 连接）；
 *  - 缺失时给出可操作的错误提示（apt / dnf 安装命令），不再静默返回空字符串；
 *  - 识别失败返回空字符串，与 Windows OCR 的返回契约一致（调用方只关心文字）。
 */

const fs = require('fs');
const { execFile } = require('child_process');

const PREFERRED_LANGS = ['chi_sim', 'eng', 'jpn'];

const INSTALL_HINTS = {
  debian: 'sudo apt install tesseract-ocr tesseract-ocr-chi-sim tesseract-ocr-jpn',
  fedora: 'sudo dnf install tesseract tesseract-langpack-chi_sim tesseract-langpack-jpn',
  arch: 'sudo pacman -S tesseract tesseract-data-chi_sim tesseract-data-jpn',
  generic: '请安装 tesseract 及 chi_sim / eng / jpn 语言包',
};

function parseLangList(output) {
  const lines = String(output || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const idx = lines.findIndex((l) => /^List of available languages/i.test(l));
  const candidates = idx >= 0 ? lines.slice(idx + 1) : lines;
  return candidates.filter((l) => /^[a-z0-9_]+$/.test(l) && l !== 'osd');
}

function pickLanguages(available) {
  const set = new Set(Array.isArray(available) ? available : []);
  return PREFERRED_LANGS.filter((l) => set.has(l));
}

function detectDistroHint(env = process.env) {
  try {
    if (fs.existsSync('/etc/debian_version')) return INSTALL_HINTS.debian;
    if (fs.existsSync('/etc/fedora-release')) return INSTALL_HINTS.fedora;
    if (fs.existsSync('/etc/arch-release')) return INSTALL_HINTS.arch;
  } catch (_) { /* ignore */ }
  return INSTALL_HINTS.generic;
}

function resolveTesseractBin(env = process.env) {
  return env.NAVI_TESSERACT_PATH || 'tesseract';
}

function runTesseract(bin, args, { timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    try {
      execFile(bin, args, {
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
        env: { ...process.env, OMP_THREAD_LIMIT: '1', LC_ALL: 'C' },
      }, (err, stdout, stderr) => {
        resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err || null });
      });
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: '', error: err });
    }
  });
}

let cachedProbe = null;

async function probe({ bin = resolveTesseractBin(), env = process.env, fresh = false } = {}) {
  if (!fresh && cachedProbe && cachedProbe.bin === bin) return cachedProbe;
  const version = await runTesseract(bin, ['--version'], { timeoutMs: 5000 });
  if (!version.ok) {
    const notFound = version.error && version.error.code === 'ENOENT';
    cachedProbe = {
      available: false,
      bin,
      version: '',
      languages: [],
      missing: [...PREFERRED_LANGS],
      error: notFound
        ? `未找到 Tesseract（${bin}）。请安装后重试：${detectDistroHint(env)}`
        : `Tesseract 无法运行：${(version.stderr || (version.error && version.error.message) || '').trim()}`,
    };
    return cachedProbe;
  }
  const langsRes = await runTesseract(bin, ['--list-langs'], { timeoutMs: 5000 });
  const languages = parseLangList(`${langsRes.stdout}\n${langsRes.stderr}`);
  const usable = pickLanguages(languages);
  const missing = PREFERRED_LANGS.filter((l) => !languages.includes(l));
  cachedProbe = {
    available: true,
    bin,
    version: (version.stdout.split(/\r?\n/)[0] || '').trim(),
    languages,
    usable,
    missing,
    error: usable.length ? '' : `Tesseract 已安装，但缺少 chi_sim / eng / jpn 语言包。${detectDistroHint(env)}`,
  };
  return cachedProbe;
}

async function recognize(imagePath, { timeoutMs = 20000, isTestMode = false, env = process.env, fresh = false } = {}) {
  if (isTestMode) return '';
  if (!imagePath) return '';
  try { if (!fs.existsSync(imagePath)) return ''; } catch (_) { return ''; }
  const info = await probe({ bin: resolveTesseractBin(env), env, fresh });
  if (!info.available || !info.usable || !info.usable.length) return '';
  const res = await runTesseract(info.bin, [imagePath, 'stdout', '-l', info.usable.join('+')], { timeoutMs });
  if (!res.ok) return '';
  return String(res.stdout || '').trim();
}

function resetCache() { cachedProbe = null; }

module.exports = {
  PREFERRED_LANGS,
  parseLangList,
  pickLanguages,
  detectDistroHint,
  resolveTesseractBin,
  probe,
  recognize,
  resetCache,
};