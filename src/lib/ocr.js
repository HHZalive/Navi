'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const HELPER_SOURCE = path.join(__dirname, 'ocr-helper.ps1');

function ensureOcrHelper(dataDir) {
  const dir = path.join(dataDir, 'helpers');
  const target = path.join(dir, 'ocr-helper.ps1');
  try {
    const source = fs.readFileSync(HELPER_SOURCE, 'utf8');
    let current = '';
    try { current = fs.readFileSync(target, 'utf8'); } catch (_) { /* first run */ }
    if (current !== source) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(target, source, 'utf8');
    }
    return target;
  } catch (_) {
    return HELPER_SOURCE;
  }
}

function ocrImage(imagePath, { dataDir, isTestMode = false, timeoutMs = 5000 } = {}) {
  if (isTestMode) return Promise.resolve('');
  if (process.platform === 'linux') {
    // Linux：外部 Tesseract CLI（NAVI_TESSERACT_PATH 可覆盖路径），语言包缺失/未安装时回退为空字符串并记录在 getOcrStatus()。
    const linuxOcr = require('../platform/linux/ocr');
    return linuxOcr.recognize(imagePath, { timeoutMs: Math.max(timeoutMs, 15000) }).catch(() => '');
  }
  if (process.platform !== 'win32') return Promise.resolve('');
  if (!imagePath || !fs.existsSync(imagePath)) return Promise.resolve('');

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    try {
      const scriptPath = ensureOcrHelper(dataDir);
      const tempDir = dataDir ? path.join(dataDir, 'context') : os.tmpdir();
      fs.mkdirSync(tempDir, { recursive: true });
      const resultPath = path.join(tempDir, `ocr-${process.pid}-${Date.now()}.json`);
      const powershell = process.env.SystemRoot
        ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        : 'powershell.exe';
      const child = spawn(powershell, [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', scriptPath,
        '-ImagePath', imagePath,
        '-ResultPath', resultPath,
      ], { windowsHide: true, stdio: 'ignore' });
      const timer = setTimeout(() => {
        try { child.kill(); } catch (_) { /* ignore */ }
        try { fs.unlinkSync(resultPath); } catch (_) { /* ignore */ }
        finish('');
      }, timeoutMs);
      child.on('error', () => { clearTimeout(timer); finish(''); });
      child.on('close', () => {
        clearTimeout(timer);
        try {
          const raw = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
          try { fs.unlinkSync(resultPath); } catch (_) { /* ignore */ }
          if (raw && raw.ok && typeof raw.text === 'string') finish(raw.text.trim());
          else finish('');
        } catch (_) {
          try { fs.unlinkSync(resultPath); } catch (_) { /* ignore */ }
          finish('');
        }
      });
    } catch (_) {
      finish('');
    }
  });
}

function getOcrStatus({ fresh = false } = {}) {
  if (process.platform === 'linux') {
    // 只探测不阻塞：probe 是异步的，调用方 await 即可；Windows 返回恒可用（由系统 OCR 提供）。
    return require('../platform/linux/ocr').probe({ fresh });
  }
  return Promise.resolve({ available: process.platform === 'win32', bin: 'Windows.Media.Ocr', languages: [], missing: [], error: '' });
}

module.exports = { ocrImage, getOcrStatus };