'use strict';

/**
 * Linux 平台实现。
 * 与 windows/index.js 保持同一组接口；屏幕读取 / OCR / 自动化 / 浏览器 / 代理 的 Linux 叶子实现
 * 分别位于同目录的 screen.js、ocr.js、automation.js、browser.js、proxy.js。
 */

const paths = require('./paths');
const autostart = require('./autostart');
const tray = require('./tray');
const secrets = require('./secrets');
const display = require('./display');

function resolveDataDir(ctx) { return paths.resolveDataDir(ctx); }
function hardenDataDir(dataDir) { return paths.hardenDataDir(dataDir); }
function cleanupLegacyAutoStart(ctx) { return paths.cleanupLegacyAutoStart(ctx); }

function applyAutoStart(ctx) { return autostart.setEnabled(ctx); }

function isTraySupported(ctx) { return tray.isTraySupported(ctx); }

function inspectSecrets(safeStorage) { return secrets.inspectSecrets(safeStorage, { platform: 'linux' }); }

function getDisplaySession(env) { return display.getDisplaySession(env); }

function createAutomationExecutor(opts) {
  if (opts && opts.isTestMode) {
    const { AutomationExecutor } = require('../../lib/automation');
    return new AutomationExecutor(opts);
  }
  const { LinuxAutomationExecutor } = require('./automation');
  return new LinuxAutomationExecutor(opts);
}

module.exports = {
  resolveDataDir,
  hardenDataDir,
  cleanupLegacyAutoStart,
  applyAutoStart,
  isTraySupported,
  inspectSecrets,
  getDisplaySession,
  createAutomationExecutor,
};