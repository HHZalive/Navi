'use strict';

const {
  app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, safeStorage,
  screen, globalShortcut, clipboard, shell, dialog, session,
} = require('electron');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const {
  PROVIDER_CATALOG, PROVIDER_MAP, LOCAL_ENGINES, LOCAL_ENGINE_MAP, normalizeLocalOptions,
  THINKING_OPTIONS, THINKING_MAP, PERMISSION_OPTIONS, PERMISSION_MAP, SYSTEM_PROMPT,
} = require('./lib/catalog');
const { Store, isValidHttpUrl } = require('./lib/store');
const { streamChat, listModels, testChat, prepareMessages, isAbortError } = require('./lib/openai');
const { WebQuotaService } = require('./lib/web-quota');
const { WebAccountManager } = require('./lib/web-account');
const { WEB_VENDORS, WEB_VENDOR_MAP, getWebVendorModels, getDefaultWebModel, isWebModelForVendor } = require('./lib/web-catalog');
const {
  normalizeProxyUrl, createProxyResolver, createProxyFetch, createDynamicProxyFetch,
} = require('./lib/network-proxy');
const { captureScreenContext, buildScreenContextBlock, messageRequestsScreen } = require('./lib/screen-context');
const { buildPermissionTransitionNote } = require('./lib/permission-context');
const {
  MAX_ATTACHMENTS, normalizePathList, inspectFiles, buildAttachmentPayload, imageToDataUrl, cropImageToDataUrl,
  findMentionedFiles, listDirectoryNames,
} = require('./lib/attachments');
const { ocrImage } = require('./lib/ocr');
const { toolDefinitions, isDesktopTool, normalizeDesktopBatchActions } = require('./lib/automation');
const {
  SEND_IMAGE_TOOL, MAX_SENT_IMAGES, loadImagePayload, collectMarkdownImages,
  listPageImages, collectNewPageImages,
} = require('./lib/assistant-images');
const { migrateLegacyDataDir } = require('./lib/data-migration');
const { WEB_SEARCH_TOOL, webSearch } = require('./lib/web-search');
const observationDiff = require('./lib/observation-diff');
const platform = require('./platform');

const APP_NAME = 'Navi';
const LEGACY_APP_NAME = 'Jimi';
const WIN_WIDTH = 440;
const MIN_WIN_HEIGHT = 72;
const MAX_WIN_HEIGHT = 640;

app.setName('Navi');
if (process.platform === 'win32') app.setAppUserModelId('com.navi.assistant');
if (platform.isLinux) {
  // Linux：数据目录 0700、配置/对话/密钥文件 0600 —— 从进程启动起统一收紧新建文件权限。
  try { process.umask(0o077); } catch (_) { /* ignore */ }
}

const isTestMode = process.env.DESKTOP_ASSISTANT_TEST === '1';
const startHidden = process.argv.includes('--autostart') || process.env.DESKTOP_ASSISTANT_START_HIDDEN === '1';
const useLauncherTray = process.argv.includes('--launcher-tray');

function isDirWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return true;
  } catch (_) {
    return false;
  }
}

let migratedFromLegacy = false;
const displaySession = platform.getDisplaySession(process.env);
let trayAvailable = true;
const shortcutStatus = { primary: false, alias: false };

function resolveDataDir() {
  const resolved = platform.resolveDataDir({
    appDataRoot: app.getPath('appData'),
    localBase: process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    homedir: os.homedir(),
    execPath: process.execPath,
    isPackaged: app.isPackaged,
    env: process.env,
    migrate: (legacy, target) => {
      const ok = migrateLegacyDataDir(legacy, target);
      if (ok) migratedFromLegacy = true;
      return ok;
    },
  });
  if (resolved && resolved.migrated) migratedFromLegacy = true;
  return (resolved && resolved.dir) || path.join(app.getPath('appData'), APP_NAME);
}

// 首次从 Jimi 迁移后，移除旧名字的开机自启项（Windows 注册表 Run 项 / Linux XDG autostart）；旧数据与旧程序原样保留。
function cleanupLegacyAutoStart() {
  if (isTestMode) return;
  platform.cleanupLegacyAutoStart({ env: process.env, logError });
}

const dataDir = resolveDataDir();
fs.mkdirSync(dataDir, { recursive: true });
platform.hardenDataDir(dataDir);
app.setPath('userData', dataDir);

let store = null;
let webQuota = null;
let webAccount = null;
let mainWindow = null;
let settingsWindow = null;
let tray = null;
let anchor = null;
let activePanelExtra = 0;
let lastComposerTop = null;
let programmaticBoundsAt = 0;
let isQuitting = false;
let activeJob = null;
let turnStarting = false;
let conversationEpoch = 0;
let moveSaveTimer = null;
let liveTimer = null;
let livePayload = null;
let trayHintShown = false;
let lastAutomationExecutor = null;
const MAX_AUTOMATION_STEPS = 60;
const MAX_TOOL_CALLS = 240;
const MAX_DESKTOP_ACTIONS_PER_BATCH = 8;
const DESKTOP_POST_ACTION_SETTLE_MS = 220;
const DESKTOP_POST_LAUNCH_SETTLE_MS = 900;
const DESKTOP_BATCH_BOUNDARY_TOOLS = new Set(['desktop_observe', 'desktop_screenshot', 'desktop_windows', 'desktop_launch', 'desktop_focus', 'desktop_batch']);
const DESKTOP_MUTATING_TOOLS = new Set(['desktop_invoke', 'desktop_set_value', 'desktop_click', 'desktop_move', 'desktop_type', 'desktop_key', 'desktop_scroll', 'desktop_drag']);
const REPLY_DISCIPLINE = '回复约束（每轮生效）：直接回答或直接执行，说完即止。无论对话已经进行多少轮，都不得在结尾追加“要我把这些答案填入当前页面吗？”“需要我……吗？”“要我帮你……吗？”“要我继续吗？”等反问、客套或下一步提议。用户已明确要求填写、点击、打开或操作时，直接调用工具完成，不先询问是否执行；只有付款、删除重要数据、发送重要消息等不可逆操作才在操作前确认。';
const pendingWebImages = { gpt: [], gemini: [] };

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) showMainWindow();
  });
  app.whenReady().then(bootstrap).catch((err) => {
    logError('bootstrap', err);
    app.quit();
  });
}

function assetsDir() {
  return app.isPackaged ? path.join(process.resourcesPath, 'assets') : path.join(__dirname, '..', 'assets');
}

function logError(context, err) {
  try {
    const file = path.join(dataDir, 'app.log');
    const text = `[${new Date().toISOString()}] ${context}: ${err && err.stack ? err.stack : String(err)}\n`;
    fs.appendFileSync(file, text, 'utf8');
  } catch (_) { /* logging must never crash the app */ }
}

const cryptoAdapter = {
  encrypt(plain) {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        return `safe:${safeStorage.encryptString(plain).toString('base64')}`;
      }
    } catch (err) {
      logError('safeStorage.encrypt', err);
    }
    return `b64:${Buffer.from(plain, 'utf8').toString('base64')}`;
  },
  decrypt(value) {
    if (!value || typeof value !== 'string') return '';
    if (value.startsWith('safe:')) {
      return safeStorage.decryptString(Buffer.from(value.slice(5), 'base64'));
    }
    if (value.startsWith('b64:')) {
      return Buffer.from(value.slice(4), 'base64').toString('utf8');
    }
    return '';
  },
};

/* ------------------------------------------------------------------ */
/* Window positioning: anchored by its bottom edge, growing upward.    */
/* ------------------------------------------------------------------ */

function defaultAnchor() {
  const wa = screen.getPrimaryDisplay().workArea;
  return {
    x: Math.round(wa.x + Math.max(0, (wa.width - WIN_WIDTH) / 2)),
    bottom: Math.round(wa.y + wa.height - 16),
  };
}

function isAnchorVisible(saved) {
  if (!saved) return false;
  return screen.getAllDisplays().some((display) => {
    const wa = display.workArea;
    return saved.x + WIN_WIDTH > wa.x + 100
      && saved.x < wa.x + wa.width - 100
      && saved.bottom > wa.y + 100
      && saved.bottom <= wa.y + wa.height + 30;
  });
}

function ensureAnchorOnScreen() {
  if (!isAnchorVisible(anchor)) {
    anchor = defaultAnchor();
    if (mainWindow && !mainWindow.isDestroyed()) resizeMainWindow(mainWindow.getBounds().height, true);
  }
}

function resizeMainWindow(height, force = false, metrics = null) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const requested = Number(height);
  if (!Number.isFinite(requested)) return;
  let target = Math.round(Math.min(MAX_WIN_HEIGHT, Math.max(MIN_WIN_HEIGHT, requested)));
  const current = mainWindow.getBounds();
  const hasMetrics = Boolean(metrics)
    && Number.isFinite(Number(metrics.composerTop))
    && Number.isFinite(Number(metrics.extra));
  const composerTop = hasMetrics ? Math.max(0, Math.round(Number(metrics.composerTop))) : null;
  const extra = hasMetrics ? Math.max(0, Math.round(Number(metrics.extra))) : 0;

  const display = screen.getDisplayNearestPoint({
    x: current.x + Math.round(WIN_WIDTH / 2),
    y: current.y + Math.max(1, Math.round(current.height / 2)),
  });
  const wa = display.workArea;
  target = Math.min(target, Math.max(MIN_WIN_HEIGHT, wa.height));
  let x = current.x;
  if (x + WIN_WIDTH > wa.x + wa.width) x = wa.x + wa.width - WIN_WIDTH;
  if (x < wa.x) x = wa.x;

  let y;
  if (hasMetrics && lastComposerTop !== null) {
    // Keep the composer capsule at the same screen position while the
    // stage grows or shrinks around it (panel opens below, answers above).
    y = current.y + lastComposerTop - composerTop;
  } else if (extra > 0) {
    y = current.y;
  } else {
    y = anchor.bottom - target;
  }

  if (extra === 0 && y < wa.y) {
    // Closed capsule: preserve the bottom anchor when there is no room above.
    y = wa.y;
    target = Math.max(MIN_WIN_HEIGHT, Math.min(target, anchor.bottom - y));
  }
  if (y + target > wa.y + wa.height) y = wa.y + wa.height - target;
  if (y < wa.y) y = wa.y;

  const bounds = {
    x: Math.round(x),
    y: Math.round(y),
    width: WIN_WIDTH,
    height: Math.max(MIN_WIN_HEIGHT, Math.round(target)),
  };
  activePanelExtra = extra;
  if (hasMetrics) lastComposerTop = composerTop;
  const changed = force || bounds.x !== current.x || bounds.y !== current.y
    || bounds.width !== current.width || bounds.height !== current.height;
  if (changed) {
    programmaticBoundsAt = Date.now();
    mainWindow.setBounds(bounds, false);
  }
  if (extra === 0) anchor.bottom = bounds.y + bounds.height;
}

function scheduleAnchorSave() {
  if (moveSaveTimer) clearTimeout(moveSaveTimer);
  moveSaveTimer = setTimeout(() => {
    moveSaveTimer = null;
    try { store.updateAnchor(anchor); } catch (err) { logError('saveAnchor', err); }
  }, 250);
}

const LAUNCHER_PIPE = '\\\\.\\pipe\\Navi-Tray-v1';
const LAUNCHER_MAX_BUFFER = 64 * 1024;
const LAUNCHER_MAX_COMMAND = 256;
let launcherServer = null;
let launcherSocket = null;
let launcherBuffer = '';
let launcherStatePending = false;

function writeLauncherLine(payload) {
  if (!useLauncherTray) return;
  if (!launcherSocket || launcherSocket.destroyed) {
    if (payload && payload.type === 'state') launcherStatePending = true;
    return;
  }
  try { launcherSocket.write('__DA_IPC__' + JSON.stringify(payload) + '\n'); } catch (_) { /* pipe closed */ }
}

function sendLauncherState() {
  if (!useLauncherTray) return;
  writeLauncherLine({
    type: 'state',
    visible: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()),
  });
}

function handleLauncherCommand(command) {
  switch (command) {
    case 'show': showMainWindow(); break;
    case 'hide': hideMainWindow(false); break;
    case 'toggle':
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) hideMainWindow(false);
      else showMainWindow();
      break;
    case 'new':
      clearConversation();
      showMainWindow();
      break;
    case 'settings': openSettingsWindow(); break;
    case 'quit': quitApp(); break;
    default: break;
  }
}

function setupLauncherBridge() {
  if (!useLauncherTray) return;
  try {
    launcherServer = net.createServer((socket) => {
      if (launcherSocket && !launcherSocket.destroyed) {
        try { launcherSocket.end(); } catch (_) { /* ignore */ }
      }
      launcherSocket = socket;
      launcherBuffer = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => {
        launcherBuffer += chunk;
        let idx;
        while ((idx = launcherBuffer.indexOf('\n')) >= 0) {
          const command = launcherBuffer.slice(0, idx).trim();
          launcherBuffer = launcherBuffer.slice(idx + 1);
          if (command.length > LAUNCHER_MAX_COMMAND) {
            launcherBuffer = '';
            try { socket.destroy(); } catch (_) { /* ignore */ }
            return;
          }
          if (command) handleLauncherCommand(command);
        }
        if (launcherBuffer.length > LAUNCHER_MAX_BUFFER) {
          launcherBuffer = '';
          try { socket.destroy(); } catch (_) { /* ignore */ }
        }
      });
      socket.on('error', () => { /* launcher closed the pipe */ });
      socket.on('close', () => {
        if (launcherSocket === socket) launcherSocket = null;
      });
      launcherStatePending = false;
      sendLauncherState();
    });
    launcherServer.on('error', (err) => logError('launcherBridge', err));
    launcherServer.listen(LAUNCHER_PIPE, () => {
      if (launcherStatePending) { launcherStatePending = false; sendLauncherState(); }
    });
  } catch (err) {
    logError('launcherBridge', err);
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  ensureAnchorOnScreen();
  mainWindow.setAlwaysOnTop(Boolean(store.getConfig().alwaysOnTop));
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send('window:focus-input');
  sendLauncherState();
}

function hideMainWindow(showHint = false) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!trayAvailable) {
    // 没有系统托盘（如未装 AppIndicator 的 GNOME）：隐藏后用户找不回来，改为保持窗口可见。
    return;
  }
  mainWindow.hide();
  sendLauncherState();
  if (showHint) writeLauncherLine({ type: 'hint' });
  if (!tray || !showHint || trayHintShown || isTestMode) return;
  trayHintShown = true;
  try {
    tray.displayBalloon({
      iconType: 'info',
      title: `${APP_NAME} 仍在后台运行`,
      content: '点击托盘图标可重新打开；右键托盘图标可设置或退出。',
    });
  } catch (_) { /* ignore */ }
}

/* ------------------------------------------------------------------ */
/* Tray & app lifecycle                                                */
/* ------------------------------------------------------------------ */

function trayTooltip() {
  const cfg = store.getConfig();
  const item = PROVIDER_MAP[cfg.provider] || PROVIDER_MAP.deepseek;
  const p = cfg.providers[cfg.provider] || {};
  const model = p.model || item.shortName;
  return `${APP_NAME} · ${item.shortName} / ${model}`;
}

function rebuildTrayMenu() {
  if (!tray) return;
  const cfg = store.getConfig();
  const menu = Menu.buildFromTemplate([
    { label: '显示 Navi', click: () => showMainWindow() },
    { label: '新建对话', click: () => { clearConversation(); showMainWindow(); } },
    { type: 'separator' },
    { label: '设置…', click: () => openSettingsWindow() },
    {
      label: '始终置顶',
      type: 'checkbox',
      checked: cfg.alwaysOnTop,
      click: (item) => applyConfigFlag('alwaysOnTop', Boolean(item.checked)),
    },
    {
      label: cfg.permissionMode === 'full' ? '允许操作电脑' : '允许操作电脑（仅完全开放权限下生效）',
      type: 'checkbox',
      enabled: cfg.permissionMode === 'full',
      checked: cfg.computerControl !== false,
      click: (item) => applyConfigFlag('computerControl', Boolean(item.checked)),
    },
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: cfg.autoStart,
      click: (item) => applyConfigFlag('autoStart', Boolean(item.checked)),
    },
    { type: 'separator' },
    { label: '唤醒快捷键  Ctrl+Alt+J / Ctrl+Alt+Space', enabled: false },
    { type: 'separator' },
    { label: '退出 Navi', click: () => quitApp() },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(trayTooltip());
}

function applyAutoStart(enabled) {
  if (isTestMode) return; // Never touch the real startup registry / autostart file during automated tests.
  // AppImage 的 execPath 在只读临时挂载点里，Linux 后端会优先使用 APPIMAGE 指向的真实文件路径。
  const applied = platform.applyAutoStart({
    enabled: Boolean(enabled),
    app,
    execPath: process.execPath,
    appPath: app.getAppPath(),
    isPackaged: app.isPackaged,
    env: process.env,
    logError,
  });
  if (!applied) logError('applyAutoStart', `设置开机自启失败（enabled=${Boolean(enabled)}）`);
}

function applyConfigFlag(key, value) {
  store.setFlag(key, value);
  if (key === 'alwaysOnTop' && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setAlwaysOnTop(Boolean(value));
    if (mainWindow.isVisible()) mainWindow.moveTop();
  }
  if (key === 'autoStart') applyAutoStart(Boolean(value));
  if (key === 'computerControl' && !value && activeJob) abortJob(activeJob);
  rebuildTrayMenu();
  broadcast('settings:changed', store.getSafeSettings());
}

function createTray() {
  if (!trayAvailable) {
    logError('tray', '未检测到系统托盘宿主，主窗口保留任务栏入口（关闭窗口即退出）');
    return false;
  }
  try {
    const icoPath = path.join(assetsDir(), 'tray.ico');
    const pngPath = path.join(assetsDir(), 'tray.png');
    let image = nativeImage.createFromPath(icoPath);
    if (image.isEmpty()) image = nativeImage.createFromPath(pngPath);
    tray = new Tray(image);
    rebuildTrayMenu();
    tray.on('click', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isVisible()) hideMainWindow(false);
      else showMainWindow();
    });
    tray.on('double-click', () => showMainWindow());
    return true;
  } catch (err) {
    tray = null;
    trayAvailable = false;
    logError('tray', err);
    return false;
  }
}

function quitApp() {
  isQuitting = true;
  if (activeJob) abortJob(activeJob);
  app.quit();
}

/* ------------------------------------------------------------------ */
/* Settings & runtime helpers                                          */
/* ------------------------------------------------------------------ */

function getDraftProviderRuntime(draft, providerId) {
  const saved = store.getConfig().providers[providerId] || {};
  const item = PROVIDER_MAP[providerId];
  const isLocal = Boolean(item && item.kind === 'local');
  if (item && item.kind === 'web') {
    const draftProvider = draft && draft.providers && draft.providers[providerId] ? draft.providers[providerId] : null;
    const model = draftProvider && draftProvider.model !== undefined
      ? String(draftProvider.model || '').trim()
      : (saved.model || '');
    return {
      baseUrl: webQuota ? webQuota.baseUrl : (saved.baseUrl || ''),
      model,
      apiKey: webQuota ? webQuota.clientKey : '',
      hasKey: Boolean(webQuota),
    };
  }
  if (!draft || !draft.providers || !draft.providers[providerId]) {
    const runtime = {
      baseUrl: saved.baseUrl || '',
      model: saved.model || '',
      apiKey: store.getApiKey(providerId),
      hasKey: Boolean(saved.apiKeyEnc),
    };
    if (isLocal) runtime.localOptions = normalizeLocalOptions(saved.localOptions);
    return runtime;
  }
  const d = draft.providers[providerId];
  const baseUrl = d.baseUrl !== undefined ? String(d.baseUrl || '').trim().replace(/\/+$/, '') : (saved.baseUrl || '');
  const model = d.model !== undefined ? String(d.model || '').trim() : (saved.model || '');
  let apiKey = store.getApiKey(providerId);
  if (typeof d.apiKey === 'string' && d.apiKey.trim()) apiKey = d.apiKey.trim();
  else if (d.clearKey === true) apiKey = '';
  const runtime = { baseUrl, model, apiKey, hasKey: Boolean(apiKey) };
  if (isLocal) runtime.localOptions = normalizeLocalOptions(d.localOptions !== undefined ? d.localOptions : saved.localOptions);
  return runtime;
}

function buildAppInfo() {
  return {
    name: APP_NAME,
    version: app.getVersion(),
    dataDir,
    platform: platform.name,
    // 密钥保护强度（Linux 上 basic_text / 不可用时 weak=true，设置页会提示）。
    security: platform.inspectSecrets(safeStorage),
    // 全局唤醒快捷键注册结果（失败时设置页会提示，避免用户以为已生效）。
    shortcuts: {
      primary: { accelerator: TOGGLE_SHORTCUTS.primary, ok: Boolean(shortcutStatus.primary) },
      alias: { accelerator: TOGGLE_SHORTCUTS.alias, ok: Boolean(shortcutStatus.alias) },
    },
  };
}

function buildAppState() {
  return {
    settings: store.getSafeSettings(),
    catalog: PROVIDER_CATALOG,
    localEngines: LOCAL_ENGINES,
    webVendors: WEB_VENDORS,
    permissionOptions: PERMISSION_OPTIONS,
    thinkingOptions: THINKING_OPTIONS,
    conversation: store.getConversation().messages,
    runtime: { running: Boolean(activeJob), activeId: activeJob ? activeJob.id : null },
    appInfo: buildAppInfo(),
  };
}

function providerLabel(providerId) {
  return (PROVIDER_MAP[providerId] && PROVIDER_MAP[providerId].shortName) || providerId;
}

function trimText(value, max = 500) {
  const s = String(value == null ? '' : value).replace(/\r/g, '').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function friendlyError(err, providerId) {
  if (!err) return '发生未知错误，请稍后重试。';
  const code = err.code || '';
  const raw = String(err.message || err);
  if (code === 'NETWORK' || code === 'TIMEOUT') return trimText(raw, 500);
  if (PROVIDER_MAP[providerId] && PROVIDER_MAP[providerId].kind === 'web') return trimText(raw, 550) || '发生未知错误，请稍后重试。';
  if (code.startsWith('HTTP_') || code === 'STREAM_ERROR') {
    return `${providerLabel(providerId)}：${trimText(raw, 500)}`;
  }
  return trimText(raw, 550) || '发生未知错误，请稍后重试。';
}

/* ------------------------------------------------------------------ */
/* Broadcasting                                                        */
/* ------------------------------------------------------------------ */

function broadcast(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      try { win.webContents.send(channel, payload); } catch (_) { /* ignore */ }
    }
  }
}

function broadcastConversation() {
  broadcast('conversation:changed', store.getConversation().messages);
}

function broadcastRuntime() {
  broadcast('runtime:changed', {
    running: Boolean(activeJob),
    activeId: activeJob ? activeJob.id : null,
    epoch: conversationEpoch,
  });
}

/* ------------------------------------------------------------------ */
/* Chat execution                                                      */
/* ------------------------------------------------------------------ */

function isJobCurrent(job) {
  return Boolean(activeJob === job && job.epoch === conversationEpoch && job.msg && job.msg.status === 'pending');
}

function queueLive(job, payload) {
  if (!isJobCurrent(job)) return;
  livePayload = { ...payload, messageId: job.id, startedAt: job.startedAt, providerId: job.providerId };
  if (liveTimer) return;
  liveTimer = setTimeout(() => {
    liveTimer = null;
    const data = livePayload;
    livePayload = null;
    if (!data) return;
    if (activeJob && activeJob.id === data.messageId && activeJob.epoch === conversationEpoch && activeJob.msg.status === 'pending') {
      broadcast('chat:live', data);
    }
  }, 55);
}

function abortJob(job) {
  if (!job) return;
  job.cancelled = true;
  try { job.controller.abort(); } catch (_) { /* ignore */ }
}

function buildApiHistory(messages, newText) {
  const history = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.role === 'user') {
      const next = messages[i + 1];
      if (next && next.role === 'assistant' && next.status === 'done' && next.text) {
        history.push({ role: 'user', text: msg.text });
        history.push({ role: 'assistant', text: next.text });
        i += 1;
      }
    }
  }
  history.push({ role: 'user', text: newText });
  return history;
}

function addImagesToJob(job, images) {
  if (!job || !Array.isArray(images) || !images.length) return;
  if (!Array.isArray(job.sentImages)) job.sentImages = Array.isArray(job.msg && job.msg.meta && job.msg.meta.images) ? job.msg.meta.images.slice() : [];
  for (const image of images) {
    if (!image || typeof image.dataUrl !== 'string' || !image.dataUrl.startsWith('data:image/')) continue;
    if (job.sentImages.length >= MAX_SENT_IMAGES) break;
    if (job.sentImages.some((item) => item && item.dataUrl === image.dataUrl)) continue;
    job.sentImages.push(image);
  }
  if (job.sentImages.length && job.msg && job.msg.meta) {
    job.msg.meta.images = job.sentImages.slice();
  }
}

function consumePendingWebImages(vendorId) {
  const id = String(vendorId || '');
  const list = Array.isArray(pendingWebImages[id]) ? pendingWebImages[id].slice() : [];
  pendingWebImages[id] = [];
  return list;
}

/**
 * 在不改动网页反代协议的前提下，额外记录隐藏网页会话里本次新生成的图片
 * （例如 ChatGPT / Gemini 网页自己生成的图片），供主对话结束前附加到回复里。
 */
async function watchGptImageOnlyCompletion(page, beforeSrcs, innerController, outerSignal, isFinished, onHit) {
  let stable = 0;
  let sawStop = false;
  let lastSig = '';
  while (!isFinished() && !innerController.signal.aborted) {
    if (outerSignal && outerSignal.aborted) return false;
    await new Promise((resolve) => setTimeout(resolve, 260));
    if (isFinished() || innerController.signal.aborted) return false;
    const worker = page && page.worker;
    if (!worker || worker.isDestroyed()) continue;
    let state = null;
    try { state = await page._state(); } catch (_) { continue; }
    if (!state) { stable = 0; continue; }
    if (state.stop) { sawStop = true; stable = 0; continue; }
    const inConversation = sawStop || Number(state.userCount) >= 1 || /\/c\/[^/?#]+/i.test(String(state.href || ''));
    if (!inConversation) { stable = 0; continue; }
    const text = String(state.text || '').trim();
    let fresh = [];
    try {
      const list = await listPageImages(worker);
      fresh = list.filter((item) => item && item.src && !beforeSrcs.has(item.src) && item.complete && item.naturalWidth >= 96);
    } catch (_) { fresh = []; }
    if (!fresh.length) { stable = 0; lastSig = ''; continue; }
    const sig = `${text}::${fresh[0].src}`;
    if (sig === lastSig) stable += 1;
    else { lastSig = sig; stable = 1; }
    if (stable >= 4) {
      if (typeof onHit === 'function') onHit(text);
      try { innerController.abort(); } catch (_) { /* ignore */ }
      return true;
    }
  }
  return false;
}

/**
 * 在不改动网页反代协议的前提下，额外记录隐藏网页会话里本次新生成的图片
 * （例如 ChatGPT / Gemini 网页自己生成的图片），供主对话结束前附加到回复里。
 * 对 GPT 纯图片回复（没有正文文字），这里会在新图片加载完成且停止按钮消失后
 * 提前结束网页等待，避免反代等到 240 秒后报“网页回复超时”。
 */
function wrapWebAccountImageCapture(account) {
  if (!account) return;
  const wrapOne = (method, vendor, partition, getPage) => {
    const original = account[method];
    if (typeof original !== 'function') return;
    account[method] = async (options) => {
      const beforeSrcs = new Set();
      try {
        const page = getPage();
        const worker = page && page.worker;
        if (worker && !worker.isDestroyed()) {
          const list = await listPageImages(worker);
          for (const item of list) {
            if (item && item.src) beforeSrcs.add(item.src);
          }
        }
      } catch (_) { /* ignore */ }

      let result;
      if (vendor === 'gpt') {
        const outerSignal = options && options.signal;
        const inner = new AbortController();
        const onOuterAbort = () => { try { inner.abort(); } catch (_) { /* ignore */ } };
        if (outerSignal) {
          if (outerSignal.aborted) inner.abort();
          else outerSignal.addEventListener('abort', onOuterAbort, { once: true });
        }
        let finished = false;
        let imageOnlyHit = false;
        let imageOnlyText = '';
        let sawDelta = false;
        const onTextDelta = (delta) => {
          if (delta) sawDelta = true;
          if (typeof options.onTextDelta === 'function') options.onTextDelta(delta);
        };
        const watcher = watchGptImageOnlyCompletion(
          getPage(),
          beforeSrcs,
          inner,
          outerSignal,
          () => finished,
          (text) => { imageOnlyHit = true; imageOnlyText = String(text || ''); }
        );
        if (watcher && typeof watcher.catch === 'function') watcher.catch(() => {});
        try {
          result = await original.call(account, { ...options, signal: inner.signal, onTextDelta });
        } catch (err) {
          if (imageOnlyHit && !(outerSignal && outerSignal.aborted)) {
            const fallbackText = imageOnlyText || '图片已生成。';
            if (!sawDelta && typeof options.onTextDelta === 'function') {
              try { options.onTextDelta(fallbackText); } catch (_) { /* ignore */ }
            }
            result = { text: fallbackText, reasoning: '', finishReason: 'stop', model: options && options.model, usage: null };
          } else {
            throw err;
          }
        } finally {
          finished = true;
          if (outerSignal) outerSignal.removeEventListener('abort', onOuterAbort);
        }
      } else {
        result = await original.call(account, options);
      }

      try {
        if (options && options.signal && options.signal.aborted) return result;
        const page = getPage();
        const worker = page && page.worker;
        if (worker && !worker.isDestroyed()) {
          const images = await collectNewPageImages({
            worker,
            partition,
            session,
            nativeImage,
            beforeSrcs,
            prompt: options && options.prompt,
            maxImages: MAX_SENT_IMAGES,
          });
          if (images.length) pendingWebImages[vendor] = images;
        }
      } catch (err) {
        logError(`webImageCapture:${vendor}`, err);
      }
      return result;
    };
  };
  wrapOne('chatWithGptWeb', 'gpt', 'persist:navi-web-gpt', () => account.gptPage);
  wrapOne('chatWithGeminiWeb', 'gemini', 'persist:navi-web-gemini', () => account.geminiPage);
}

function permissionForConfig(cfg) {
  const mode = cfg && PERMISSION_MAP[cfg.permissionMode] ? cfg.permissionMode : 'full';
  const item = PERMISSION_MAP[mode];
  return {
    mode,
    label: item.label,
    description: item.description,
    allowedDirectory: cfg && typeof cfg.allowedDirectory === 'string' ? cfg.allowedDirectory.trim() : '',
  };
}

function isExistingDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch (_) { return false; }
}

function canonicalPath(p) {
  const resolved = path.resolve(String(p || ''));
  try { return fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved); } catch (_) { return resolved; }
}

function isPathWithinDir(target, dir) {
  if (!target || !dir) return false;
  let t = canonicalPath(target);
  let d = canonicalPath(dir);
  if (process.platform === 'win32') { t = t.toLowerCase(); d = d.toLowerCase(); }
  const rel = path.relative(d, t);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function permissionProblem(permission) {
  if (!permission || permission.mode !== 'restricted') return '';
  if (!permission.allowedDirectory) return '限制区域还没有选择文件夹，请先到设置中选择允许访问的文件夹。';
  if (!isExistingDir(permission.allowedDirectory)) return `限制区域的文件夹不存在：${permission.allowedDirectory}`;
  return '';
}

function effectiveComputerControl(cfg) {
  return permissionForConfig(cfg).mode === 'full' && cfg.computerControl !== false;
}

function finishSystemPrompt(lines) {
  lines.push(REPLY_DISCIPLINE);
  return lines.join('\n');
}

function systemPromptFor(permission, basePrompt, screenContextEnabled = false, computerControlEnabled = false, source = {}) {
  const prompt = (typeof basePrompt === 'string' && basePrompt.trim()) ? basePrompt.trim() : SYSTEM_PROMPT;
  const lines = [prompt];
  const perm = permission || { mode: 'full', label: '完全开放', allowedDirectory: '' };
  const isWebSource = Boolean(source && source.kind === 'web');
  const webVendorName = source && source.webVendorName ? String(source.webVendorName) : '';
  lines.push('权限说明：每轮请求都会附带当前权限；历史对话中关于旧权限、旧文件访问范围或旧能力限制的结论均已失效。凡是历史回答提到“当前处于某权限”“无权访问/拒绝访问”等，一律以本轮声明的当前权限为准，不要沿用旧权限语境拒绝当前请求。');

  if (perm.mode === 'chat') {
    lines.push('当前权限：仅限聊天。');
    lines.push('权限限制（优先级高于上面的基础提示词）：本轮只允许纯文字对话，不提供任何本地文件读取、屏幕读取、桌面自动化或工具调用能力。不要声称读取了当前屏幕、窗口、文件或文件夹，也不要输出工具调用；如果用户要求读文件、看屏幕、打开或操作电脑，请明确说明当前是“仅限聊天”权限，需要用户在设置中切换为“完全开放”或“限制区域”。');
    lines.push('直接依据对话文字回答；涉及最新信息或事实但无依据时只说明缺少哪些信息。');
    return finishSystemPrompt(lines);
  }

  if (perm.mode === 'restricted') {
    lines.push(`当前权限：限制区域（${perm.allowedDirectory}）。`);
    try {
      const entries = fs.readdirSync(perm.allowedDirectory, { withFileTypes: true })
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
      lines.push(entries.length ? `限制区域顶层条目（仅名称）：${entries.join('、')}。` : '限制区域当前为空。');
    } catch (_) {
      lines.push('（当前无法读取该限制区域目录，可能已被移动或没有权限。）');
    }
    lines.push('权限限制（优先级高于上面的基础提示词）：只允许读取、引用和分析上述文件夹及其子文件夹中的文件；不得访问或猜测该文件夹之外的任何本地文件、目录、桌面文件或其他磁盘内容。如果用户要求区域外的文件，直接说明当前是“限制区域”权限、只能访问该文件夹，请用户把文件放进该文件夹或切换为“完全开放”。');
    lines.push('当前权限下不会读取屏幕，也不能操作电脑、点击或控制其他软件；如果用户要求看屏幕或操作界面，请说明需要切换为“完全开放”权限。');
    lines.push('如果客户端随消息附带了 [本地文件] 内容或图片，它们都来自限制区域内，请直接据此回答，不要输出 <|DSML|>、tool_calls、glob 等假装调用工具的文本。');
    return finishSystemPrompt(lines);
  }

  lines.push('当前权限：完全开放。');
  lines.push('权限完全开放：本机所有磁盘和目录都在允许范围内，用户提到的任意路径都可以直接作为当前工作路径，不需要用户再切换权限，也不要主动缩小范围。');
  if (isWebSource) {
    lines.push(`当前来源：网页账号额度（${webVendorName ? webVendorName + ' 网页' : '网页版'}）。`);
    lines.push('来源限制（优先级高于上面的基础提示词）：网页账号额度只用于文字类工作，包括文字问答、总结、写作、翻译、分析随消息附带的文件文字，以及阅读图片或屏幕截图里的本地 OCR 文字。你不能调用工具，不能点击、输入、打开或控制任何软件，也不能修改本地文件；不要输出 desktop_*、tool_calls、<|DSML|> 等工具调用，也不要假装调用工具。');
    if (screenContextEnabled) {
      lines.push('本轮附带的 [当前屏幕上下文] 只包含窗口标题、网址、页面文字和可用的本地 OCR 文字，不包含原始截图画面；请依据这些文字回答。如果没有可用文字或需要查看实际画面，直接说明网页账号来源看不到原始图片，建议切换到支持视觉的 API 或本地模型。');
    }
    lines.push('如果用户要求打开软件、点击按钮、填写表单、操作电脑或执行桌面任务，请明确说明当前是网页账号额度、只支持文字与读图 OCR 文字类工作，不支持操作电脑，建议切换到 API 或本地模型。');
    lines.push('客户端会把可读取的 [本地文件]、[本地图片]（含本地 OCR 文字）随消息发送；请直接据此回答，不要声称执行了点击、输入、保存等动作，也不要补充没有提供的图片细节。');
    return finishSystemPrompt(lines);
  }
  if (screenContextEnabled) {
    lines.push('你可以读取用户发消息时最近使用的窗口和网页，以及覆盖所有显示器的完整屏幕截图：本轮已附带 [当前屏幕上下文]，其中包含覆盖所有显示器的完整虚拟桌面截图，可能另附当前窗口的放大截图，以及窗口标题、网址和文字层。读取页面文字、选项顺序、字母标号或小字时以截图画面（优先放大截图）为准；文字层可能漏项，不能因为文字层没有就否认画面内容。不要再调用 desktop_screenshot 或让用户重发网址、正文、截图。');
  }
  if (computerControlEnabled) {
    lines.push('本轮已启用桌面自动化工具（desktop_launch / desktop_observe / desktop_batch / desktop_invoke / desktop_set_value / desktop_type / desktop_key / desktop_focus / desktop_wait / desktop_click / desktop_scroll / desktop_drag / desktop_windows / desktop_screenshot）、web_search 以及 navi_send_image。用户让你点击按钮、填写表单、操作其他软件或打开东西时，请直接调用这些工具，不要只给步骤。');
    lines.push('先想好再操作：每次行动前先根据最新观察在内部想好接下来 2–4 步，然后把不依赖中途新画面的低层动作一次性放进 desktop_batch（2–8 个动作按顺序执行），例如 desktop_click → desktop_type → desktop_key，或 desktop_set_value → desktop_set_value → desktop_invoke。优先使用 desktop_batch，不要每次只做一个 desktop_click / desktop_type / desktop_key 就停下来等待截图再思考；只有确实需要看新窗口、菜单、对话框或操作结果时，才结束本批等新观察。desktop_batch 内不可嵌套 desktop_observe / desktop_screenshot / desktop_launch / desktop_focus / desktop_windows，需要这些时先单独调用，拿到新观察后再批量执行后续动作。');
    lines.push('桌面动作支持连续批处理：同一轮回复可以按顺序发起多个 desktop_* 调用（最多 8 个），例如 desktop_set_value → desktop_set_value → desktop_invoke，或 desktop_click → desktop_type → desktop_key；客户端会连续执行，整批结束后才统一截图观察，不要在每个动作之间等待截图或调用 desktop_move。只把确定连续、不依赖中途新画面的动作放在同一批；需要看新窗口、菜单、对话框或操作结果时，单独调用 desktop_observe（或利用整批结束后的自动观察）拿到新画面再决定下一步。desktop_observe / desktop_screenshot / desktop_windows / desktop_launch / desktop_focus / desktop_batch 会结束当前批次，同批其后的调用会被跳过；某个动作失败后，本批其余桌面动作也会跳过。');
    lines.push('多步任务先在内部列出 2–4 个简短阶段（不要输出给用户），每批动作后核对当前阶段是否完成、下一步是什么；如果系统提示“连续执行相同桌面动作后界面没有变化”，立即换策略（改用最新 element_id 语义控件、快捷键或重新 desktop_observe），不要继续盲点同一位置。任务完成后直接简洁汇报，不要在正文里反问用户是否继续或是否填入页面。');
    lines.push('每批动作后的观察可能附带“[本地变化核验]”：说明本地对比是否发现窗口标题/焦点、控件或截图画面的变化。它只是线索，不能证明任务成功或失败；无论本地对比结果如何，都以当前截图为准判断界面是否已按预期变化并决定下一步，不要因为“未发现明显变化”就立刻重复同一动作。');
    lines.push('查询天气、汇率、新闻、比分等可在线查到的实时信息时，优先调用 web_search（天气查询可直接传城市名），依据结果直接回答，不要为查这类信息打开浏览器或操控桌面；结果不完整或查不到时只说明缺少的范围，不做额外解释。');
    lines.push('当你已经生成、下载或找到一张本机图片，需要直接发给用户看时，调用 navi_send_image 并传入图片绝对路径；不要只在正文里写路径。');
    lines.push('如果本轮没有附带 [当前屏幕上下文]，用户问“当前屏幕/桌面上有什么/看看我的屏幕/多个显示器显示什么”，或需要查看当前界面/页面/窗口才能回答时，先调用 desktop_screenshot 获取覆盖所有显示器的完整全屏截图再回答；如果本轮已附带 [当前屏幕上下文]，直接依据已附带的截图回答。不要凭 desktop_windows 列表里随便一个后台窗口就认定用户正看着它，也不要声称只能看到某个小窗口。');
    if (process.platform === 'linux') {
      lines.push('Linux 桌面没有 UI Automation / AT-SPI 语义控件：desktop_observe 会尝试在窗口截图上用粉色数字标出本地检测到的候选点击目标（1–48），并在观察文字里给出“图上编号 → element_id”对照。编号只是辅助定位：已标编号且框选准确时，可直接调用 desktop_click(element_id)（本地换算成真实 X11 坐标）；需要在该目标输入文字时用 desktop_type(text, element_id)，或先 desktop_click 再 desktop_type；快捷键用 desktop_key。截图上的数字本身不是 element_id，必须传文字列表里给出的 element_id。未标编号或编号框不贴合目标时，直接使用窗口截图坐标（左上角 0,0）；坐标必须来自最新一次 desktop_observe 窗口截图或 desktop_screenshot 全屏截图；随附的“当前窗口放大截图”只用于阅读文字，禁止用它的坐标操作，也不要使用 [当前屏幕上下文] 的截图坐标。desktop_click、desktop_drag、desktop_scroll 会自动平滑移动光标到目标位置，不需要先单独调用 desktop_move；desktop_move 只用于触发悬停菜单或提示。');
      lines.push('Linux 的编号只对本次观察的截图有效；画面变化或重新 desktop_observe 后会生成新的 element_id，旧编号和旧 element_id 立即失效，不要凭记忆复用。desktop_set_value 在 Linux 没有可直接设值的语义控件，不要用；需要输入文字时先 desktop_click 编号再 desktop_type，或直接 desktop_type(text, element_id)。');
    } else {
      lines.push('操作具体软件遵循语义优先：先用 desktop_launch 或 desktop_observe 拿到最新窗口观察；按钮/菜单/链接/标签页/复选框/单选项用 desktop_invoke；输入框/文件名框用 desktop_set_value；编辑区用 desktop_type（带 element_id）；快捷键用 desktop_key。正常窗口有可交互控件时禁止用 desktop_click(x,y) 代替语义控件；坐标点击即使发了，只要落在可调用/可选择的控件上，客户端也会改为该控件的语义操作。只有窗口控件列表为空（自绘/游戏/远程画面）或目标确实不在任何控件上时才用坐标，坐标必须来自最新一次 desktop_observe 窗口截图或 desktop_screenshot 全屏截图（左上角 0,0）；随附的“当前窗口放大截图”只用于阅读文字，禁止用它的坐标操作，也不要使用 [当前屏幕上下文] 的截图坐标。desktop_click、desktop_drag、desktop_scroll 会自动平滑移动光标到目标位置，不需要先单独调用 desktop_move；desktop_move 只用于触发悬停菜单或提示。');
    }
    lines.push('每批桌面动作执行完后客户端都会自动返回新的窗口观察、截图和重新编号的 element_id；旧 element_id 立即失效，不要凭记忆复用。每次行动前先看最新观察；如果弹出“另存为”“确认”等对话框，观察会自动切换到该对话框。');
    if (process.platform !== 'linux') {
      lines.push('典型例子（记事本保存 .md）：desktop_launch("notepad") → 观察后用 desktop_type（element_id 指向记事本正文控件）输入文字 → desktop_key("Ctrl+Shift+S") 打开“另存为” → 在新观察中用 desktop_set_value 把“文件名”输入框设为完整绝对路径（含盘符、目录和目标文件名，例如 C:\\Users\\<用户名>\\Desktop\\哦金金.md），不要只填短文件名 → 用 desktop_invoke 调用“保存”按钮 → 出现扩展名/覆盖确认时按新观察调用“是/确定/保存” → 确认对话框关闭且标题变成目标文件名。不要操作“保存类型”下拉框、地址栏或左侧文件夹，不要用 Enter 或坐标猜按钮。');
      lines.push('操作浏览器页面时直接在当前页面上使用语义控件或快捷键，不要打开 F12、开发者工具或调试界面；页面没有可读控件时先 desktop_observe，仍读不到再按最新窗口截图坐标操作。点击后界面没变化或连续两次没成功时，先 desktop_observe 重新观察，再换语义控件或快捷键方案，不要反复盲点同一位置。任务完成后核对窗口标题或状态，再简洁汇报实际完成的操作和结果。');
    } else {
      lines.push('操作浏览器页面或其它软件时直接在当前窗口内使用编号目标、快捷键或坐标，不要打开 F12、开发者工具或调试界面；已标编号且框选准确时可直接用 desktop_click(element_id)，未标编号或编号框不贴合目标时用窗口截图坐标。点击后界面没变化或连续两次没成功时，结合当前截图和本地变化核验换编号目标、快捷键或坐标，必要时重新 desktop_observe，不要反复盲点同一位置。任务完成后核对窗口标题或状态，再简洁汇报实际完成的操作和结果。');
    }
    lines.push('如果现有提示词里写过“不能操作电脑”或“不要调用工具”，以本轮提供的 desktop_* 工具为准；工具调用必须走真实的函数调用通道，不要在正文输出伪造的调用标记。');
  } else {
    lines.push('当前未开启“允许操作电脑”，你不能点击、输入或控制其他软件；用户要求操作界面时，请让他在设置或托盘菜单中开启“允许操作电脑”。');
  }
  lines.push('当用户拖入图片/文件，或在消息里提到桌面上的文件名时，客户端会把可读取的 [本地文件] 内容或图片随本条消息发送；图片类问题以实际附带的图片画面为主，[本地图片] 里的 OCR 文字只作辅助，OCR 漏字或错字不能覆盖画面本身；请直接根据这些内容回答，不要输出 <|DSML|>、tool_calls、glob 等假装调用工具的文本。');
  return finishSystemPrompt(lines);
}

function searchDirsFor(permission) {
  if (!permission || permission.mode === 'chat') return [];
  if (permission.mode === 'restricted') {
    if (permission.allowedDirectory && isExistingDir(permission.allowedDirectory)) return [path.resolve(permission.allowedDirectory)];
    return [];
  }
  const dirs = [];
  if (isTestMode) {
    dirs.push(
      path.join(dataDir, 'Desktop'),
      path.join(dataDir, 'Documents'),
      path.join(dataDir, 'Downloads')
    );
  } else {
    for (const name of ['desktop', 'documents', 'downloads']) {
      try { dirs.push(app.getPath(name)); } catch (_) { /* ignore */ }
    }
    const home = os.homedir();
    dirs.push(path.join(home, 'Desktop'), path.join(home, 'Documents'), path.join(home, 'Downloads'));
    const oneDrive = process.env.OneDrive || process.env.OneDriveConsumer || '';
    if (oneDrive) dirs.push(path.join(oneDrive, 'Desktop'), path.join(oneDrive, 'Documents'));
  }
  const out = [];
  const seen = new Set();
  for (const dir of dirs) {
    if (!dir) continue;
    let resolved;
    try { resolved = path.resolve(dir); } catch (_) { continue; }
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    try { if (fs.statSync(resolved).isDirectory()) out.push(resolved); } catch (_) { /* ignore */ }
  }
  return out;
}

function inspectFilesForPermission(paths) {
  const permission = permissionForConfig(store.getConfig());
  if (permission.mode === 'chat') {
    const error = '当前权限为“仅限聊天”，不能添加图片或文件。请先在设置中切换权限。';
    return { ok: false, attachments: [], errors: [error], error };
  }
  if (permission.mode === 'restricted') {
    const problem = permissionProblem(permission);
    if (problem) return { ok: false, attachments: [], errors: [problem], error: problem };
    const rawList = normalizePathList(paths).slice(0, MAX_ATTACHMENTS);
    const allowed = [];
    const blocked = [];
    for (const p of rawList) {
      if (isPathWithinDir(p, permission.allowedDirectory)) allowed.push(p);
      else blocked.push(`“${path.basename(p)}”不在限制区域内（${permission.allowedDirectory}）。`);
    }
    const result = allowed.length ? inspectFiles(allowed, nativeImage) : { ok: true, attachments: [], errors: [] };
    const errors = blocked.concat(Array.isArray(result.errors) ? result.errors : []);
    if (errors.length) {
      result.ok = Boolean(result.attachments && result.attachments.length);
      result.errors = errors;
      result.error = errors[0];
    }
    return result;
  }
  return inspectFiles(paths, nativeImage);
}

function messagesHaveImages(messages) {
  return (messages || []).some((m) => Array.isArray(m.content) && m.content.some((part) => part && part.type === 'image_url'));
}

function isVisionUnsupportedError(err) {
  if (!err) return false;
  const msg = String(err.message || '');
  if (/invalid image|corrupt|truncat|decode|too large|exceeds|size limit/i.test(msg)) return false;
  if (!/image|vision|multimodal|content.*(part|type|array)|unsupported.*(content|type|image)|invalid.*content|unknown.*(type|variant)/i.test(msg)) return false;
  return err.code === 'HTTP_400' || err.code === 'HTTP_422' || err.code === 'STREAM_ERROR';
}

function stripImagesFromMessages(messages, imageCount) {
  const copy = (messages || []).map((m) => ({ ...m }));
  const last = copy[copy.length - 1];
  if (!last) return copy;
  let text = last.content;
  if (Array.isArray(text)) {
    text = text.filter((p) => p && p.type === 'text').map((p) => p.text || '').join('\n');
  }
  text = String(text || '');
  text += `\n\n[系统提示：当前模型不支持图片识别，本次附带的 ${imageCount} 张图片已被忽略；如果下面没有文字可读，请告诉用户切换到支持看图的模型（如 GPT、Gemini、Claude 或视觉版 Qwen/GLM）。]`;
  last.content = text;
  return copy;
}

function finishJob(job, updates) {
  if (!isJobCurrent(job)) return;
  const meta = updates.meta || {};
  delete updates.meta;
  Object.assign(job.msg, updates);
  job.msg.meta = {
    ...job.msg.meta,
    ...meta,
    elapsedMs: Math.max(0, Date.now() - job.startedAt),
    finishedAt: Date.now(),
  };
  if (job.msg.status === 'cancelled' && Array.isArray(job.msg.meta.tools)) {
    job.msg.meta.tools = job.msg.meta.tools.map((t) => (t.status === 'running' ? { ...t, status: 'stopped' } : t));
  }
  store.saveConversation();
  if (activeJob === job) {
    activeJob = null;
    broadcast('conversation:changed', store.getConversation().messages);
    broadcastRuntime();
    notifyCompletion(job);
  }
}

function notifyCompletion(job) {
  if (!tray || !mainWindow || mainWindow.isVisible()) {
    if (useLauncherTray && mainWindow && !mainWindow.isVisible() && (job.msg.status === 'done' || job.msg.status === 'error')) {
      const preview = job.msg.status === 'done'
        ? trimText(job.msg.text.replace(/\s+/g, ' '), 100)
        : trimText(job.msg.error || '任务未完成', 100);
      writeLauncherLine({
        type: 'notify',
        title: job.msg.status === 'done' ? '任务已完成' : '任务未完成',
        content: preview || '点击托盘图标查看详情。',
        status: job.msg.status,
      });
    }
    return;
  }
  if (job.msg.status !== 'done' && job.msg.status !== 'error') return;
  try {
    const preview = job.msg.status === 'done'
      ? trimText(job.msg.text.replace(/\s+/g, ' '), 100)
      : trimText(job.msg.error || '任务未完成', 100);
    tray.displayBalloon({
      iconType: job.msg.status === 'done' ? 'info' : 'warning',
      title: job.msg.status === 'done' ? '任务已完成' : '任务未完成',
      content: preview || '点击托盘图标查看详情。',
    });
  } catch (_) { /* ignore */ }
}

function makeAbortErr() {
  const err = new Error('任务已取消');
  err.name = 'AbortError';
  err.code = 'ABORTED';
  return err;
}

function delayMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function ensureJobActive(job) {
  if (!isJobCurrent(job) || job.cancelled || job.controller.signal.aborted) throw makeAbortErr();
}

async function waitAbortable(job, ms) {
  const end = Date.now() + Math.max(0, ms);
  while (Date.now() < end) {
    ensureJobActive(job);
    await delayMs(Math.min(100, end - Date.now()));
  }
  ensureJobActive(job);
}

function cloneMessages(messages) {
  return (messages || []).map((m) => ({
    ...m,
    content: Array.isArray(m.content) ? m.content.map((part) => (part && typeof part === 'object' ? { ...part } : part)) : m.content,
  }));
}

function appendTextPart(content, note) {
  if (!Array.isArray(content)) return String(content == null ? '' : content) + note;
  const copy = content.map((part) => (part && typeof part === 'object' ? { ...part } : part));
  const textPart = copy.find((part) => part && part.type === 'text');
  if (textPart) textPart.text = String(textPart.text || '') + note;
  else copy.unshift({ type: 'text', text: note });
  return copy;
}

function appendTextToLastMessage(messages, note) {
  const last = messages[messages.length - 1];
  if (!last) return;
  last.content = appendTextPart(last.content, note);
}

function isToolUnsupportedError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  if (!/^HTTP_(400|404|422|500)$/.test(code) && code !== 'STREAM_ERROR') return false;
  const msg = String(err.message || '');
  return /(tools?|functions?|function calling)\b.*(not support|unsupported|not allowed|not available|invalid|unknown|extra)/i.test(msg)
    || /(unsupported|does not support|not support|unrecognized|unknown).*(tools?|functions?|function calling)/i.test(msg)
    || /tool_choice|invalid.*tools|tools.*invalid|function calling.*not/i.test(msg);
}

function setAutomationOverlayPassThrough(active) {
  if (isTestMode || !mainWindow || mainWindow.isDestroyed()) return;
  try {
    if (active) {
      // 操控期间保持输入/输出框可见，不隐藏也不改透明度；鼠标事件穿透到目标窗口。
      // Windows 下临时置顶，避免目标窗口最大化时把 Navi 盖住；其余平台临时取消置顶，
      // 让目标窗口盖在 Navi 上方，避免遮挡目标窗口的截图与点击。
      mainWindow.setAlwaysOnTop(process.platform === 'win32');
      mainWindow.setIgnoreMouseEvents(true, { forward: true });
      mainWindow.setOpacity(1);
      if (process.platform === 'linux') {
        try { mainWindow.blur(); } catch (_) { /* ignore */ }
      }
    } else {
      mainWindow.setIgnoreMouseEvents(false);
      mainWindow.setOpacity(1);
      mainWindow.setAlwaysOnTop(Boolean(store.getConfig().alwaysOnTop));
    }
  } catch (err) {
    // 某些窗口管理器不支持忽略鼠标：绝不退回隐藏窗口，自动化结束后统一恢复置顶和交互。
    logError('automationOverlay', err);
    try {
      mainWindow.setOpacity(1);
    } catch (_) { /* ignore */ }
  }
}

function restoreNaviAfterAutomation() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.setIgnoreMouseEvents(false);
    if (!isTestMode) mainWindow.setOpacity(1);
    mainWindow.setAlwaysOnTop(Boolean(store.getConfig().alwaysOnTop));
  } catch (err) {
    logError('automationRestore', err);
  }
}

const TOOL_LABELS = {
  desktop_windows: '列出窗口',
  desktop_screenshot: '截取全屏',
  desktop_launch: '打开应用',
  desktop_observe: '观察窗口',
  desktop_batch: '批量操作',
  desktop_invoke: '调用控件',
  desktop_set_value: '填写控件',
  desktop_click: '点击',
  desktop_move: '移动鼠标',
  desktop_type: '输入文字',
  desktop_key: '按键',
  desktop_scroll: '滚动',
  desktop_drag: '拖拽',
  desktop_focus: '切换窗口',
  desktop_wait: '等待',
  web_search: '联网搜索',
  navi_send_image: '发送图片',
};

function toolLabel(name) {
  return TOOL_LABELS[name] || name || '操作';
}

function snapshotTools(job) {
  return (job.toolLog || []).slice(-12).map((t) => ({
    name: t.name,
    label: t.label,
    status: t.status,
    summary: t.summary,
    step: t.step,
  }));
}

function syncJobTools(job) {
  job.msg.meta.tools = (job.toolLog || []).map((t) => ({
    name: t.name,
    label: t.label,
    status: t.status,
    summary: t.summary,
    step: t.step,
  }));
}

function emitToolLive(job, statusText) {
  queueLive(job, {
    phase: 'acting',
    liveText: job.narration || '',
    statusText: statusText || '正在操作电脑…',
    tools: snapshotTools(job),
  });
}

function parseToolArgs(tc) {
  const raw = tc && tc.function ? tc.function.arguments : '';
  if (!raw || !String(raw).trim()) return {};
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function toCoordInt(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Math.round(Number(value));
  return NaN;
}

function mapShotPoint(meta, x, y) {
  if (!meta) {
    return { error: '本轮还没有窗口截图或全屏截图。请先调用 desktop_observe 获取目标窗口截图和控件列表，或调用 desktop_screenshot 获取所有屏幕的全屏截图，再操作。' };
  }
  const xi = toCoordInt(x);
  const yi = toCoordInt(y);
  if (!Number.isFinite(xi) || !Number.isFinite(yi)) return { error: '坐标 x、y 必须是整数。' };
  if (xi < 0 || yi < 0 || xi >= meta.sentWidth || yi >= meta.sentHeight) {
    return { error: `坐标 (${xi}, ${yi}) 超出最新截图的可见范围：x 应在 0-${meta.sentWidth - 1}，y 应在 0-${meta.sentHeight - 1}。没有可用控件时请使用最新截图坐标；若刚弹出新窗口，请先重新观察。` };
  }
  const sx = meta.width / meta.sentWidth;
  const sy = meta.height / meta.sentHeight;
  const px = Math.round(meta.screenX + xi * sx);
  const py = Math.round(meta.screenY + yi * sy);
  const minX = meta.screenX;
  const minY = meta.screenY;
  const maxX = meta.screenX + meta.width - 1;
  const maxY = meta.screenY + meta.height - 1;
  return {
    xi,
    yi,
    x: Math.max(minX, Math.min(maxX, px)),
    y: Math.max(minY, Math.min(maxY, py)),
  };
}

function describeToolRunning(name, args) {
  if (!args) return `${toolLabel(name)}…`;
  if (name === 'desktop_windows') return '查看当前打开的窗口…';
  if (name === 'desktop_screenshot') return '截取所有显示器的完整屏幕…';
  if (name === 'desktop_observe') return args.window_id || args.title ? `观察窗口 ${trimText(String(args.window_id || args.title), 24)}…` : '观察当前窗口…';
  if (name === 'desktop_batch') {
    const list = Array.isArray(args.actions) ? args.actions : [];
    return `批量执行 ${list.length} 个动作（${trimText(list.map((a) => toolLabel(a && (a.tool || a.action || a.name))).join(' → '), 42)}）…`;
  }
  if (name === 'desktop_invoke') return `调用控件 ${trimText(String(args.element_id || ''), 12)}…`;
  if (name === 'desktop_set_value') return `填写控件 ${trimText(String(args.element_id || ''), 12)}…`;
  if (name === 'desktop_click') return args.element_id ? `点击控件 ${trimText(String(args.element_id), 12)}…` : `点击 (${args.x}, ${args.y})…`;
  if (name === 'desktop_move') return args.element_id ? `移动到控件 ${trimText(String(args.element_id), 12)}…` : `移动到 (${args.x}, ${args.y})…`;
  if (name === 'desktop_type') return `输入文字（${String(args.text || '').length} 字）…`;
  if (name === 'desktop_key') return `按键 ${trimText(args.keys || '', 30)}…`;
  if (name === 'desktop_scroll') return `滚动（${args.direction === 'up' ? '向上' : '向下'} ${Math.min(12, Math.max(1, Number(args.amount) || 3))} 格）…`;
  if (name === 'desktop_drag') return `拖拽 (${args.from_x}, ${args.from_y}) → (${args.to_x}, ${args.to_y})…`;
  if (name === 'desktop_launch') return `打开 ${trimText(args.target || '', 36)}…`;
  if (name === 'desktop_focus') return `切换窗口 ${trimText(String(args.window_id || args.title || ''), 28)}…`;
  if (name === 'desktop_wait') return `等待 ${Math.min(10, Math.max(0.2, Number(args.seconds) || 1))} 秒…`;
  if (name === 'web_search') return `搜索 ${trimText(String(args.query || args.location || ''), 36)}…`;
  if (name === 'navi_send_image') return `发送图片 ${trimText(path.basename(String(args.path || '')), 30) || '…'}…`;
  return `${toolLabel(name)}…`;
}

function findObservedElement(executor, elementId) {
  const obs = executor && executor.lastObservation;
  if (!obs || !Array.isArray(obs.elements)) return null;
  return obs.elements.find((e) => e && e.id === elementId) || null;
}

function elementLookupError(executor, elementId) {
  const id = String(elementId == null ? '' : elementId).trim();
  const obs = executor && executor.lastObservation;
  const elements = obs && Array.isArray(obs.elements) ? obs.elements : [];
  if (obs && obs.targetMode === 'numbered' && /^\d+$/.test(id)) {
    const label = Number(id);
    const hit = elements.find((e) => e && e.source === 'linux-numbering' && Number(e.numberedLabel) === label);
    if (hit) return `截图上的数字 ${id} 只是画面标签，不是 element_id；最新观察中该编号对应 element_id "${hit.id}"，请直接传入它。`;
    return `截图上的数字 ${id} 不是 element_id，且最新观察中没有这个编号；请使用观察文字里列出的 element_id（旧编号已失效），或重新 desktop_observe。`;
  }
  if (obs && obs.targetMode === 'numbered') {
    return `控件编号 ${id} 无效或已过期：Linux 的编号只在最近一次 desktop_observe 的结果中有效，请使用本次观察文字里列出的 element_id（截图上的数字不是 element_id），或重新 desktop_observe。`;
  }
  return `控件编号 ${id} 不在最新窗口观察中，请先 desktop_observe 后使用新的 element_id。`;
}

const SEMANTIC_INVOKE_ACTIONS = ['invoke', 'toggle', 'select', 'expand'];

function supportsSemanticInvoke(el) {
  if (!el || el.enabled === false || !Array.isArray(el.actions)) return false;
  return el.actions.some((a) => SEMANTIC_INVOKE_ACTIONS.includes(a));
}

// DeepSeek CUA 式语义优先：模型若仍给坐标，先在最新观察里找命中的可交互控件；
// 命中按钮/菜单/复选框/标签页等语义控件时直接走 element_id，而不是发原始鼠标点击。
function findObservedElementAtPoint(executor, screenX, screenY) {
  const obs = executor && executor.lastObservation;
  const elements = obs && Array.isArray(obs.elements) ? obs.elements : [];
  let best = null;
  let bestArea = Infinity;
  for (const el of elements) {
    if (!el || el.enabled === false) continue;
    if (!supportsSemanticInvoke(el)) continue;
    const b = el.bounds;
    if (!b) continue;
    const x = Number(b.x);
    const y = Number(b.y);
    const w = Number(b.width);
    const h = Number(b.height);
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
    if (screenX < x || screenX > x + w || screenY < y || screenY > y + h) continue;
    const area = w * h;
    if (area < bestArea) { best = el; bestArea = area; }
  }
  return best;
}

async function executeAutomationTool(job, executor, tc, step, lastShotMeta, batchState) {
  const name = tc && tc.function ? tc.function.name : '';
  const label = toolLabel(name);
  const entry = { name, label, status: 'running', summary: `${label}…`, step };
  job.toolLog.push(entry);
  syncJobTools(job);

  const parsedArgs = parseToolArgs(tc);
  entry.summary = describeToolRunning(name, parsedArgs);
  emitToolLive(job, name === 'web_search' ? `正在搜索网络：${entry.summary}` : `正在操作电脑：${entry.summary}`);

  const done = (status, summary, payload) => {
    entry.status = status;
    entry.summary = summary;
    syncJobTools(job);
    emitToolLive(job, status === 'error' ? `操作未成功：${summary}` : `已完成：${summary}`);
    return payload;
  };

  if (!parsedArgs) {
    const message = '工具参数不是有效的 JSON，请重新调用。';
    return done('error', message, { ok: false, error: message });
  }

  if (name === 'web_search') {
    const payload = await webSearch(parsedArgs.query, {
      location: parsedArgs.location,
      signal: job && job.controller ? job.controller.signal : undefined,
    });
    if (!payload || !payload.ok) {
      const message = (payload && payload.error) || '联网查询失败。';
      return done('error', message, payload || { ok: false, error: message });
    }
    const summary = payload.type === 'weather'
      ? `已查到${trimText(payload.location || '', 26)}天气`
      : `搜索到 ${Array.isArray(payload.results) ? payload.results.length : 0} 条结果`;
    return done('done', summary, payload);
  }

  if (name !== 'navi_send_image' && !isDesktopTool(name)) {
    const message = `未知的桌面工具：${name || '（空）'}`;
    return done('error', message, { ok: false, error: message });
  }

  if (name === 'navi_send_image') {
    if (Array.isArray(job.sentImages) && job.sentImages.length >= MAX_SENT_IMAGES) {
      const message = `一条回复最多发送 ${MAX_SENT_IMAGES} 张图片，已忽略后续图片。`;
      return done('error', message, { ok: false, error: message });
    }
    const loaded = loadImagePayload(parsedArgs.path, {
      nativeImage,
      permission: job.permission,
      isPathWithinDir,
      caption: parsedArgs.caption || '',
    });
    if (!loaded.ok) return done('error', loaded.error, { ok: false, error: loaded.error });
    addImagesToJob(job, [loaded.image]);
    return done('done', `已发送图片：${trimText(loaded.image.name, 26)}`, {
      ok: true,
      summary: '图片已附在回复下方，用户可以直接在 Navi 里看到。',
    });
  }

  if (name === 'desktop_batch') {
    const normalized = normalizeDesktopBatchActions(parsedArgs.actions);
    if (!normalized.ok) {
      const message = normalized.error;
      return done('error', message, { ok: false, error: message });
    }
    const results = [];
    for (let i = 0; i < normalized.actions.length; i += 1) {
      if (job && job.cancelled) {
        return done('error', '已停止', { ok: false, error: '操作已取消。', cancelled: true });
      }
      if (job && job.toolLog && job.toolLog.length >= MAX_TOOL_CALLS) {
        const message = '已达到工具调用次数上限，未执行剩余批量动作。';
        return done('error', message, { ok: false, error: message });
      }
      const sub = normalized.actions[i];
      const subMessage = sub.args && Object.keys(sub.args).length ? JSON.stringify(sub.args) : '{}';
      const subRes = await executeAutomationTool(
        job,
        executor,
        { function: { name: sub.tool, arguments: subMessage } },
        step,
        lastShotMeta,
        batchState
      );
      const item = {
        tool: sub.tool,
        ok: Boolean(subRes && subRes.ok),
        summary: subRes && subRes.summary ? String(subRes.summary) : '',
      };
      results.push(item);
      if (!item.ok) {
        const reason = subRes && subRes.error ? String(subRes.error) : '动作失败。';
        const summary = `批量第 ${i + 1}/${normalized.actions.length} 个动作未成功（${toolLabel(sub.tool)}）：${trimText(reason, 60)}`;
        return done('error', summary, {
          ok: false,
          error: reason,
          completed: results.slice(0, i),
          failed: item,
        });
      }
    }
    const actionSummary = results.map((r) => r.summary).filter(Boolean).join(' → ');
    return done('done', `已连续执行 ${results.length} 个动作`, {
      ok: true,
      summary: `已连续执行 ${results.length} 个动作：${trimText(actionSummary, 180)}。请查看随后的新窗口观察再决定下一步。`,
      actions: results,
    });
  }

  if (name === 'desktop_observe') {
    const automationSignal = job && job.controller ? job.controller.signal : null;
    try {
      const raw = await executor.observe({ window_id: parsedArgs.window_id, title: parsedArgs.title }, automationSignal);
      if (batchState) { batchState.obs = raw; batchState.fullShot = null; }
      const w = raw.window || {};
      return done('done', `观察窗口“${trimText(w.title || '当前窗口', 28)}”`, {
        ok: true,
        summary: '已获取目标窗口的最新截图和控件列表，见下一条窗口观察消息；请使用其中新的 element_id。',
      });
    } catch (err) {
      logError('automation:desktop_observe', err);
      const message = (err && err.message) ? err.message : '窗口观察失败。';
      return done('error', message, { ok: false, error: message });
    }
  }

  if (name === 'desktop_screenshot') {
    const automationSignal = job && job.controller ? job.controller.signal : null;
    try {
      const raw = await executor.fullScreenshot(automationSignal);
      if (batchState) { batchState.fullShot = raw; batchState.obs = null; }
      const screens = Math.max(1, Number(raw.screenCount) || 1);
      return done('done', `已截取所有 ${screens} 块屏幕的完整桌面`, {
        ok: true,
        summary: '已获取覆盖所有显示器的完整虚拟桌面截图，见下一条全屏观察消息。',
      });
    } catch (err) {
      logError('automation:desktop_screenshot', err);
      const message = (err && err.message) ? err.message : '全屏截图失败。';
      return done('error', message, { ok: false, error: message });
    }
  }

  if (name === 'desktop_windows') {
    const automationSignal = job && job.controller ? job.controller.signal : null;
    try {
      const res = await executor.listWindows(automationSignal);
      const windows = Array.isArray(res.windows) ? res.windows : [];
      if (batchState) { batchState.obs = null; batchState.fullShot = null; }
      return done('done', `找到 ${windows.length} 个窗口`, {
        ok: true,
        summary: `当前共有 ${windows.length} 个可见窗口，详情见 windows 字段。`,
        windows: windows.map((w) => ({
          window_id: w.id,
          title: w.title,
          process: w.process,
          bounds: w.bounds,
          is_dialog: Boolean(w.isDialog),
          owner_title: w.ownerTitle || '',
          minimized: Boolean(w.minimized),
          foreground: Boolean(w.foreground),
        })),
      });
    } catch (err) {
      logError('automation:desktop_windows', err);
      const message = (err && err.message) ? err.message : '窗口列表获取失败。';
      return done('error', message, { ok: false, error: message });
    }
  }

  if (name === 'desktop_wait') {
    const raw = Number(parsedArgs.seconds);
    if (!Number.isFinite(raw)) return done('error', '等待秒数无效', { ok: false, error: 'seconds 必须是 0.2 到 10 之间的数字。' });
    const seconds = Math.min(10, Math.max(0.2, raw));
    if (batchState) { batchState.obs = null; batchState.fullShot = null; }
    try {
      await waitAbortable(job, seconds * 1000);
    } catch (err) {
      if (err && err.code === 'ABORTED') throw err;
      return done('error', err.message || '等待失败', { ok: false, error: err.message || '等待失败' });
    }
    return done('done', `等待 ${seconds} 秒`, { ok: true, summary: `等待了 ${seconds} 秒` });
  }

  let execArgs = { ...parsedArgs };
  let execName = name;
  let semanticFromPoint = false;
  let summary = entry.summary.replace(/…$/, '');
  if (batchState) { batchState.obs = null; batchState.fullShot = null; }

  const applyPoint = (keyX, keyY) => {
    const mapped = mapShotPoint(lastShotMeta, parsedArgs[keyX], parsedArgs[keyY]);
    if (mapped.error) return mapped;
    execArgs[keyX] = mapped.x;
    execArgs[keyY] = mapped.y;
    return mapped;
  };

  if (name === 'desktop_launch') {
    const target = String(parsedArgs.target || '').trim();
    if (!target) return done('error', '没有指定打开目标', { ok: false, error: 'target 不能为空。' });
    execArgs = { target };
    summary = `打开 ${trimText(target, 44)}`;
  } else if (name === 'desktop_invoke') {
    const elementId = String(parsedArgs.element_id || '').trim();
    if (!elementId) return done('error', '没有指定 element_id', { ok: false, error: 'element_id 不能为空。' });
    const meta = findObservedElement(executor, elementId);
    if (!meta) return done('error', '控件编号已过期', { ok: false, error: elementLookupError(executor, elementId) });
    execArgs = { element_id: elementId };
    summary = `调用控件 ${elementId}${meta.name ? `（${trimText(meta.name, 20)}）` : ''}`;
  } else if (name === 'desktop_set_value') {
    const elementId = String(parsedArgs.element_id || '').trim();
    if (!elementId) return done('error', '没有指定 element_id', { ok: false, error: 'element_id 不能为空。' });
    const value = parsedArgs.value == null ? '' : String(parsedArgs.value);
    const meta = findObservedElement(executor, elementId);
    if (!meta) return done('error', '控件编号已过期', { ok: false, error: elementLookupError(executor, elementId) });
    execArgs = { element_id: elementId, value };
    summary = `设置控件 ${elementId}${meta.name ? `（${trimText(meta.name, 14)}）` : ''} 为“${trimText(value, 32)}”`;
  } else if (name === 'desktop_type') {
    const text = parsedArgs.text == null ? '' : String(parsedArgs.text);
    if (!text) return done('error', '没有可输入的文字', { ok: false, error: 'text 不能为空。' });
    const elementId = String(parsedArgs.element_id || '').trim();
    if (elementId) {
      const meta = findObservedElement(executor, elementId);
      if (!meta) return done('error', '控件编号已过期', { ok: false, error: elementLookupError(executor, elementId) });
    }
    // 未传 element_id 时不再从旧观察猜 focused 控件：默认发给真实当前前台焦点，或按显式 window_id 聚焦目标。
    execArgs = { text };
    if (elementId) execArgs.element_id = elementId;
    const rawWinId = parsedArgs.window_id;
    if (rawWinId != null && String(rawWinId).trim() !== '') {
      const wid = Number(rawWinId);
      if (!Number.isFinite(wid) || wid <= 0) return done('error', 'window_id 无效', { ok: false, error: 'window_id 必须是正整数。' });
      if (!elementId) execArgs.window_id = Math.round(wid);
    }
    summary = `${elementId ? `向控件 ${elementId} ` : (execArgs.window_id ? `向窗口 ${execArgs.window_id} ` : '')}输入 ${text.length} 个字`;
  } else if (name === 'desktop_key') {
    const keys = String(parsedArgs.keys || '').trim();
    if (!keys) return done('error', '没有指定按键', { ok: false, error: 'keys 不能为空。' });
    execArgs = { keys };
    const rawWinId = parsedArgs.window_id;
    if (rawWinId != null && String(rawWinId).trim() !== '') {
      const wid = Number(rawWinId);
      if (!Number.isFinite(wid) || wid <= 0) return done('error', 'window_id 无效', { ok: false, error: 'window_id 必须是正整数。' });
      execArgs.window_id = Math.round(wid);
    }
    summary = `按键 ${keys}${execArgs.window_id ? `（窗口 ${execArgs.window_id}）` : ''}`;
  } else if (name === 'desktop_focus') {
    const windowId = parsedArgs.window_id;
    const title = String(parsedArgs.title || '').trim();
    if ((windowId == null || String(windowId).trim() === '') && !title) {
      return done('error', '没有指定窗口', { ok: false, error: 'window_id 或 title 至少提供一个。' });
    }
    execArgs = {};
    if (windowId != null && String(windowId).trim() !== '') execArgs.window_id = windowId;
    if (title) execArgs.title = title;
    summary = `切换到窗口 ${trimText(String(windowId || title), 32)}`;
  } else if (name === 'desktop_click' || name === 'desktop_move' || name === 'desktop_scroll') {
    const elementId = String(parsedArgs.element_id || '').trim();
    if (elementId) {
      const meta = findObservedElement(executor, elementId);
      if (!meta) return done('error', '控件编号已过期', { ok: false, error: elementLookupError(executor, elementId) });
      execArgs = { ...execArgs, element_id: elementId };
      delete execArgs.x;
      delete execArgs.y;
      const button = ['left', 'right', 'middle'].includes(parsedArgs.button) ? parsedArgs.button : 'left';
      const clicks = Math.min(3, Math.max(1, Math.round(Number(parsedArgs.clicks) || 1)));
      if (name === 'desktop_click' && button === 'left' && clicks === 1 && supportsSemanticInvoke(meta)) {
        execName = 'desktop_invoke';
        execArgs = { element_id: elementId };
        summary = `调用控件 ${elementId}${meta.name ? `（${trimText(meta.name, 20)}）` : ''}`;
      } else {
        summary = `${toolLabel(name)}控件 ${elementId}${meta.name ? `（${trimText(meta.name, 20)}）` : ''}`;
      }
    } else {
      const mapped = applyPoint('x', 'y');
      if (mapped.error) return done('error', mapped.error, { ok: false, error: mapped.error });
      const modelPoint = `(${mapped.xi}, ${mapped.yi})`;
      if (name === 'desktop_click') {
        const button = ['left', 'right', 'middle'].includes(parsedArgs.button) ? parsedArgs.button : 'left';
        const clicks = Math.min(3, Math.max(1, Math.round(Number(parsedArgs.clicks) || 1)));
        const hit = button === 'left' && clicks === 1
          ? findObservedElementAtPoint(executor, mapped.x, mapped.y)
          : null;
        if (hit && supportsSemanticInvoke(hit)) {
          execName = 'desktop_invoke';
          execArgs = { element_id: hit.id };
          semanticFromPoint = true;
          summary = `调用控件 ${hit.id}${hit.name ? `（${trimText(hit.name, 20)}）` : ''}（坐标命中自动语义化）`;
        } else {
          execArgs.button = button;
          execArgs.clicks = clicks;
          summary = `${clicks === 2 ? '双击' : (button === 'right' ? '右键点击' : (button === 'middle' ? '中键点击' : '点击'))} ${modelPoint}`;
        }
      } else if (name === 'desktop_move') {
        summary = `移动到 ${modelPoint}`;
      } else {
        const direction = parsedArgs.direction === 'up' ? 'up' : 'down';
        const amount = Math.min(12, Math.max(1, Math.round(Number(parsedArgs.amount) || 3)));
        execArgs.direction = direction;
        execArgs.amount = amount;
        summary = `在 ${modelPoint} ${direction === 'up' ? '向上' : '向下'}滚动 ${amount} 格`;
      }
    }
  } else if (name === 'desktop_drag') {
    const from = mapShotPoint(lastShotMeta, parsedArgs.from_x, parsedArgs.from_y);
    const to = mapShotPoint(lastShotMeta, parsedArgs.to_x, parsedArgs.to_y);
    const errMsg = from.error || to.error;
    if (errMsg) return done('error', errMsg, { ok: false, error: errMsg });
    execArgs = { from_x: from.x, from_y: from.y, to_x: to.x, to_y: to.y };
    summary = `拖拽 (${from.xi}, ${from.yi}) → (${to.xi}, ${to.yi})`;
  } else {
    return done('error', `未实现的工具：${name}`, { ok: false, error: `未实现的工具：${name}` });
  }

  const automationSignal = job && job.controller ? job.controller.signal : null;
  let res = null;
  try {
    res = await executor.invokeTool(execName, execArgs, automationSignal);
  } catch (err) {
    logError(`automation:${name}`, err);
    const message = (err && err.message) ? err.message : '桌面自动化服务执行失败。';
    return done('error', message, { ok: false, error: message });
  }
  if (!res || !res.ok) {
    const message = (res && res.error) ? res.error : '操作失败。';
    return done('error', message, { ok: false, error: message });
  }
  if (name === 'desktop_set_value' && res.verified === false) {
    const message = `填写后的内容未读回确认${res.value !== undefined ? `（当前读回：${trimText(String(res.value), 60)}）` : ''}，未确认成功，已中止后续操作。`;
    return done('error', message, { ok: false, error: message });
  }
  if (name === 'desktop_launch') {
    const w = res.window;
    if (w && w.title) summary = `打开 ${trimText(w.title, 36)}`;
    else if (res.message) summary = trimText(String(res.message), 80);
    if (executor) executor.lastObservation = null;
  }
  if (name === 'desktop_focus') {
    const w = res.window;
    if (w && w.title) summary = `切换到窗口“${trimText(w.title, 36)}”`;
    if (executor) executor.lastObservation = null;
  }
  if (name === 'desktop_set_value') {
    // verified=false 已在上面按失败中止，不再继续 batch 后续动作。
  }
  return done('done', summary, {
    ok: true,
    summary,
    ...(semanticFromPoint ? { semantic: true, note: '坐标命中了语义控件，已自动改用 element_id 语义操作。' } : {}),
    ...(res.action ? { action: res.action } : {}),
    ...(res.verified !== undefined ? { verified: Boolean(res.verified) } : {}),
    ...(res.value !== undefined ? { value: res.value } : {}),
    ...(res.window ? { window: res.window } : {}),
  });
}

async function captureAutomationObservation(executor, preObs = null, signal = null) {
  let raw = preObs;
  if (!raw) {
    try {
      raw = await executor.observe({}, signal);
    } catch (err) {
      return { error: (err && err.message) ? err.message : '窗口截图失败。' };
    }
  }
  const shotInfo = raw && raw.screenshot ? raw.screenshot : null;
  const shot = shotInfo && shotInfo.path ? imageToDataUrl(shotInfo.path, nativeImage, { maxEdge: 2000 }) : null;
  if (!shot || !shot.dataUrl) return { error: '窗口截图无法读取或解码。' };
  const wRaw = raw && raw.window ? raw.window : {};
  const win = {
    id: wRaw.id,
    title: String(wRaw.title || '').trim(),
    process: String(wRaw.process || '').trim(),
    isDialog: Boolean(wRaw.isDialog),
    ownerTitle: String(wRaw.ownerTitle || '').trim(),
    bounds: wRaw.bounds || null,
    minimized: Boolean(wRaw.minimized),
    foreground: Boolean(wRaw.foreground),
  };
  const elements = Array.isArray(raw && raw.elements) ? raw.elements : [];
  const meta = {
    path: shotInfo.path,
    rawPath: String(shotInfo.rawPath || shotInfo.path || ''),
    width: Number(shotInfo.width) > 0 ? Number(shotInfo.width) : shot.width,
    height: Number(shotInfo.height) > 0 ? Number(shotInfo.height) : shot.height,
    screenX: Number.isFinite(Number(shotInfo.screenX)) ? Number(shotInfo.screenX) : 0,
    screenY: Number.isFinite(Number(shotInfo.screenY)) ? Number(shotInfo.screenY) : 0,
    method: String(shotInfo.method || ''),
    targetMode: String(raw && raw.targetMode || ''),
    numberedTargets: Boolean(raw && raw.numberedTargets),
    numberingFrame: Number(raw && raw.numberingFrame) || 0,
    sentWidth: shot.sentWidth || shot.width,
    sentHeight: shot.sentHeight || shot.height,
    window: win,
    elements,
  };
  return {
    meta,
    window: win,
    elements,
    targetMode: meta.targetMode,
    numberedTargets: meta.numberedTargets,
    image: { dataUrl: shot.dataUrl, sentWidth: meta.sentWidth, sentHeight: meta.sentHeight },
  };
}

function buildFullScreenObservation(raw) {
  const shotInfo = raw && raw.path ? raw : null;
  if (!shotInfo) return { error: '全屏截图失败：没有生成截图文件。' };
  const shot = imageToDataUrl(shotInfo.path, nativeImage, { maxEdge: 2400 });
  if (!shot || !shot.dataUrl) return { error: '全屏截图无法读取或解码。' };
  const width = Number(shotInfo.width) > 0 ? Number(shotInfo.width) : shot.width;
  const height = Number(shotInfo.height) > 0 ? Number(shotInfo.height) : shot.height;
  const screenX = Number.isFinite(Number(shotInfo.virtualX)) ? Number(shotInfo.virtualX) : 0;
  const screenY = Number.isFinite(Number(shotInfo.virtualY)) ? Number(shotInfo.virtualY) : 0;
  const fgRaw = shotInfo.foreground && typeof shotInfo.foreground === 'object' ? shotInfo.foreground : {};
  const screenCount = Math.max(1, Number(shotInfo.screenCount) || 1);
  const fullImage = { dataUrl: shot.dataUrl, sentWidth: shot.sentWidth || shot.width, sentHeight: shot.sentHeight || shot.height };
  let detailImage = null;
  const fgX = Number(fgRaw.x);
  const fgY = Number(fgRaw.y);
  const fgW = Number(fgRaw.width);
  const fgH = Number(fgRaw.height);
  if (Number.isFinite(fgX) && Number.isFinite(fgY) && fgW >= 240 && fgH >= 180
    && (fgW < width - 8 || fgH < height - 8)) {
    const detail = cropImageToDataUrl(shotInfo.path, {
      x: fgX - screenX,
      y: fgY - screenY,
      width: fgW,
      height: fgH,
    }, nativeImage, { maxEdge: 1800, quality: 90 });
    if (detail) {
      detailImage = { dataUrl: detail.dataUrl, sentWidth: detail.sentWidth, sentHeight: detail.sentHeight };
    }
  }
  const meta = {
    path: shotInfo.path,
    width,
    height,
    screenX,
    screenY,
    sentWidth: shot.sentWidth || shot.width,
    sentHeight: shot.sentHeight || shot.height,
    fullScreen: true,
    screenCount,
    window: null,
    elements: [],
  };
  return {
    meta,
    fullScreen: true,
    screenCount,
    foreground: {
      title: String(fgRaw.title || '').trim(),
      process: String(fgRaw.processName || fgRaw.process || '').trim(),
      bounds: Number.isFinite(fgX) && Number.isFinite(fgY) && fgW > 0 && fgH > 0
        ? { x: fgX, y: fgY, width: fgW, height: fgH }
        : null,
    },
    elements: [],
    window: null,
    image: fullImage,
    images: detailImage ? [fullImage, detailImage] : [fullImage],
    detailImage,
  };
}

function buildFullScreenObservationText(step, obs) {
  const meta = obs.meta;
  const fg = obs.foreground || {};
  const left = meta.screenX;
  const top = meta.screenY;
  const right = meta.screenX + meta.width - 1;
  const bottom = meta.screenY + meta.height - 1;
  const lines = [
    `这是第 ${step} 步操作后的全屏观察。已截取覆盖所有显示器的完整虚拟桌面（${obs.screenCount} 块屏幕，截图可见尺寸 ${meta.sentWidth}×${meta.sentHeight}，对应虚拟桌面坐标范围 x ${left}..${right}，y ${top}..${bottom}）。`,
    `当前最前面的窗口：${fg.title || '（未识别到标题）'}${fg.process ? `（进程 ${fg.process}）` : ''}。`,
    '这张图是整块桌面的全屏截图，不是单个窗口截图；所有显示器上的内容都已包含在内。用户问“当前屏幕/桌面/多屏上有什么”时，请直接依据这张全屏截图回答，不要回答只能看到某个小窗口。',
    ...(obs.detailImage ? ['另外附带了当前最前面窗口的放大截图：读取页面正文、表格、下拉选项、字母标号或小字时以这张放大截图为准，它不替代全屏截图。'] : []),
    '如果接下来要操作某个具体窗口的按钮/输入框，先用 desktop_observe 观察该窗口并使用语义控件 element_id（更稳），不要用放大截图的坐标操作；只有确认窗口没有可读控件时才用坐标，坐标一律使用本张全屏截图上的像素坐标（左上角 0,0），系统会映射到实际桌面坐标。',
    '旧窗口观察中的 element_id 已失效；需要操作控件请重新 desktop_observe。如果任务已完成或只是回答屏幕内容，直接用中文简洁汇报。',
  ];
  return lines.join('\n');
}

function formatObservedElement(el) {
  if (!el) return '';
  const actionLabels = {
    invoke: '可调用',
    set_value: '可填值',
    type: '可输入',
    click: '可点击',
    select: '可选择',
    toggle: '可切换',
    expand: '可展开',
  };
  const actions = Array.isArray(el.actions) ? el.actions.map((a) => actionLabels[a] || a).join('/') : '';
  let line = `${el.id} [${el.type || '控件'}] "${trimText(String(el.name || ''), 100)}"`;
  const val = String(el.value == null ? '' : el.value).replace(/\r?\n/g, ' ↵ ');
  if (val.trim()) line += ` 当前值="${trimText(val, 180)}"`;
  if (actions) line += ` 操作:${actions}`;
  if (el.enabled === false) line += '（当前不可用）';
  if (el.focused) line += '（已聚焦）';
  return line;
}

function formatNumberedTarget(el) {
  if (!el) return '';
  const label = el.numberedLabel == null ? '' : el.numberedLabel;
  return `- 图上编号 ${label} → element_id "${el.id}"（点击目标）`;
}

function buildObservationText(step, obs) {
  const meta = obs.meta;
  const w = obs.window || meta.window || {};
  const elements = Array.isArray(obs.elements) ? obs.elements : (Array.isArray(meta.elements) ? meta.elements : []);
  const kind = w.isDialog ? '对话框' : '窗口';
  const title = w.title || '（无标题）';
  const owner = w.isDialog && w.ownerTitle ? `，属于“${trimText(w.ownerTitle, 40)}”` : '';
  const numberedMode = meta.targetMode === 'numbered';
  const lines = [
    `这是第 ${step} 步操作后的目标窗口观察。当前目标窗口：${title}（${kind}，进程 ${w.process || '未知'}${owner}，窗口ID ${w.id}）。`,
    `窗口截图的可见尺寸为 ${meta.sentWidth}×${meta.sentHeight}（窗口截图坐标范围：x 0-${meta.sentWidth - 1}，y 0-${meta.sentHeight - 1}）。`,
  ];
  if (meta.method === 'copyfromscreen') {
    lines.push('注意：这张窗口截图由屏幕矩形回退截取，可能包含盖在目标窗口上的其他窗口或 Navi 自己的置顶悬浮框；被遮挡区域不代表目标窗口内容，必要时先关闭/移开遮挡窗口或重新 desktop_observe。');
  }
  if (numberedMode) {
    if (elements.length) {
      lines.push('这张窗口截图已用粉色数字标出本地检测到的候选点击目标（1–48）；编号只是辅助定位，只对本次观察的截图有效，画面刷新或重新 desktop_observe 后旧编号与旧 element_id 立即失效。');
      lines.push('已标编号且框选准确时，可直接传对应 element_id：用 desktop_click(element_id) 点击（本地会换算成真实 X11 坐标）；需要在该目标处输入文字时用 desktop_type(text, element_id)，或先 desktop_click 再 desktop_type。截图上的数字本身不是 element_id，不需要用肉眼估算编号目标的坐标。');
      lines.push('图上编号与 element_id 对照：');
      elements.slice(0, 48).forEach((el) => lines.push(formatNumberedTarget(el)));
      lines.push('未标编号或编号框不贴合目标时，直接使用窗口截图坐标（左上角 0,0）。');
      lines.push('请核对当前截图确认刚才操作的结果；继续时使用本次观察中的 element_id，或按截图坐标操作。本地变化核验只是线索，无论结果如何都以当前截图为准决定下一步。');
    } else {
      lines.push('Linux 当前没有从这张窗口截图中检测到可编号的候选目标（可能是界面元素较大、自绘内容或对比度不足）。请直接依据截图，用 desktop_click / desktop_scroll / desktop_drag 的窗口截图坐标（左上角 0,0）操作，文字输入用 desktop_type / desktop_key。');
      lines.push('请核对当前截图确认刚才操作的结果；继续时以最新截图为准，不要重复盲点同一位置。');
    }
    return lines.join('\n');
  }
  if (elements.length) {
    lines.push('可交互控件列表（element_id 仅在本次观察有效；优先用 desktop_invoke 调用按钮/菜单/链接，用 desktop_set_value 填写输入框或文件名，用 desktop_type 向编辑区输入，用 desktop_click(element_id) 点击控件）：');
    elements.slice(0, 80).forEach((el) => lines.push(formatObservedElement(el)));
  } else {
    lines.push('该窗口没有读取到可交互控件（可能是自绘/游戏/远程界面）。请直接依据这张窗口截图，用 desktop_click / desktop_scroll / desktop_drag 的窗口截图坐标（左上角 0,0）操作，文字输入用 desktop_type / desktop_key。');
  }
  lines.push('请先核对截图与控件状态：刚才的操作是否生效、界面是否切换到了新窗口/对话框。需要继续时使用本次观察中的 element_id；旧观察的 element_id 已失效。只有没有合适控件时才使用窗口截图坐标（不是整个桌面坐标）。');
  lines.push('继续操作时先想好接下来 2–4 步：不需要中途新画面的连续动作请一次性放进 desktop_batch（2–8 个动作按顺序执行），不要只做一个 desktop_click / desktop_type / desktop_key 就停下来重新观察；只有确实需要查看新窗口、菜单或操作结果时才单独调用 desktop_observe。');
  lines.push('如果任务已经完成，不要再调用工具，直接用中文简洁汇报实际完成的操作和结果；若还需要用户确认或补充信息，也请直接说明。');
  return lines.join('\n');
}

function buildToolFailureObservation(step, obs) {
  const reason = obs && obs.error ? obs.error : '未知原因';
  return `第 ${step} 步操作后的窗口观察失败：${reason}。请不要在未确认界面的情况下盲目点击；可以调用 desktop_observe 重试，或调用 desktop_windows 查看当前窗口，仍失败时直接向用户说明目前的进展。`;
}

function desktopMutationSignature(toolCalls) {
  const parts = [];
  for (const tc of (Array.isArray(toolCalls) ? toolCalls : [])) {
    const name = tc && tc.function ? tc.function.name : '';
    const rawArgs = tc && tc.function ? (tc.function.arguments || '{}') : '{}';
    if (name === 'desktop_batch') {
      try {
        const parsed = JSON.parse(rawArgs);
        const actions = Array.isArray(parsed && parsed.actions) ? parsed.actions : [];
        for (const a of actions) {
          const subTool = a && (a.tool || a.action || a.name);
          if (DESKTOP_MUTATING_TOOLS.has(subTool)) parts.push(`${subTool}:${JSON.stringify((a && a.args) || {})}`);
        }
      } catch (_) { /* 参数无效时由执行阶段报错 */ }
      continue;
    }
    if (DESKTOP_MUTATING_TOOLS.has(name)) parts.push(`${name}:${rawArgs}`);
  }
  return parts.join('|');
}

function sampleObservationImage(obs) {
  try {
    const src = obs && obs.meta ? String(obs.meta.rawPath || obs.meta.path || '') : '';
    if (!src || !nativeImage) return null;
    let img = nativeImage.createFromPath(src);
    if (!img || img.isEmpty()) return null;
    const original = img.getSize();
    if (!(original.width > 0) || !(original.height > 0)) return null;
    const maxEdge = Math.max(original.width, original.height);
    const limit = Math.max(64, Number(observationDiff.MAX_SAMPLE_EDGE) || 1280);
    if (maxEdge > limit) {
      const factor = limit / maxEdge;
      img = img.resize({
        width: Math.max(1, Math.round(original.width * factor)),
        height: Math.max(1, Math.round(original.height * factor)),
        quality: 'good',
      });
      if (!img || img.isEmpty()) return null;
    }
    const size = img.getSize();
    if (!(size.width > 0) || !(size.height > 0)) return null;
    const bitmap = img.toBitmap({ scaleFactor: 1 });
    const sample = observationDiff.sampleLumaFromBitmap(bitmap, size.width, size.height);
    if (!sample) return null;
    return { sample, size: { width: size.width, height: size.height } };
  } catch (_) {
    return null;
  }
}

function buildObservationLocalState(obs) {
  if (!obs || !obs.meta) return null;
  const w = obs.window || obs.meta.window || {};
  const elements = Array.isArray(obs.elements) ? obs.elements : (Array.isArray(obs.meta.elements) ? obs.meta.elements : []);
  // Linux 的截图编号是本地检测叠加层，不是真实控件状态；避免编号重排误判为控件变化。
  const semanticElements = elements.filter((e) => e && e.source !== 'linux-numbering');
  const sampled = sampleObservationImage(obs);
  return observationDiff.buildObservationState({
    scope: obs.fullScreen ? 'full' : 'window',
    window: w,
    foreground: obs.foreground || {},
    elements: semanticElements,
    imageSample: sampled ? sampled.sample : null,
    sampleSize: sampled ? sampled.size : null,
    imageSize: { width: obs.meta.width, height: obs.meta.height },
  });
}

function observationFingerprint(obs) {
  if (!obs || !obs.meta) return '';
  if (obs.localState && obs.localState.signature) return obs.localState.signature;
  const w = obs.window || obs.meta.window || {};
  const elements = Array.isArray(obs.elements) ? obs.elements : (Array.isArray(obs.meta.elements) ? obs.meta.elements : []);
  const elementSig = elements
    .filter((e) => e && e.source !== 'linux-numbering')
    .map((e) => [
      e && e.type, e && e.name, e && e.value, e && e.enabled, e && e.focused,
    ].join('\u0001')).join('\u0002');
  const img = obs.image && obs.image.dataUrl
    ? crypto.createHash('sha1').update(obs.image.dataUrl).digest('hex')
    : '';
  return [w.id, w.title, w.isDialog ? 1 : 0, obs.fullScreen ? 'full' : 'win', elementSig, img].join('|');
}

function buildRepeatActionWarning(repeatCount) {
  const attempts = Math.min(repeatCount + 1, 9);
  return `\n[系统提示：连续第 ${attempts} 次执行相同桌面动作后，本地观察未发现界面变化。不要继续重复同一动作；请根据最新截图核对，必要时改用其他编号目标、快捷键或重新 desktop_observe 后换一个方案。]`;
}

async function runApiTurn(job, messages, imageCount = 0) {
  const cfg = store.getConfig();
  const p = cfg.providers[job.providerId];
  const isWebQuota = Boolean(PROVIDER_MAP[job.providerId] && PROVIDER_MAP[job.providerId].kind === 'web');
  const apiKey = isWebQuota ? (webQuota ? webQuota.clientKey : '') : store.getApiKey(job.providerId);
  const jobPermission = job.permission || permissionForConfig(cfg);
  const computerControl = !isWebQuota && jobPermission.mode === 'full' && cfg.computerControl !== false;
  const tools = computerControl ? toolDefinitions().concat([SEND_IMAGE_TOOL, WEB_SEARCH_TOOL]) : null;
  const webVendorId = isWebQuota ? (WEB_VENDOR_MAP[p.webProvider] || WEB_VENDOR_MAP.deepseek).id : '';
  if (webVendorId) pendingWebImages[webVendorId] = [];
  job.sentImages = Array.isArray(job.msg && job.msg.meta && job.msg.meta.images) ? job.msg.meta.images.slice() : [];
  let allowTools = computerControl;
  let executor = null;
  let lastShotMeta = null;
  let sawReasoning = false;
  let lastUsage = null;
  job.liveText = '';
  job.narration = '';
  job.toolLog = [];
  let step = 0;
  let lastDesktopMutationSig = '';
  let lastDesktopObservationFp = '';
  let lastDesktopObsState = null;
  let desktopRepeatCount = 0;

  let loopMessages = cloneMessages(messages);
  const localOptions = PROVIDER_MAP[job.providerId] && PROVIDER_MAP[job.providerId].kind === 'local'
    ? normalizeLocalOptions(p.localOptions)
    : null;
  const callStream = (msgList, toolDefs) => streamChat({
    baseUrl: p.baseUrl,
    model: p.model,
    apiKey,
    messages: msgList,
    signal: job.controller.signal,
    thinking: job.thinking,
    providerId: job.providerId,
    localOptions,
    tools: toolDefs && toolDefs.length ? toolDefs : null,
    onDelta: ({ text, reasoning }) => {
      if (!isJobCurrent(job)) return;
      job.liveText = text;
      if (reasoning) sawReasoning = true;
      queueLive(job, {
        phase: text ? 'streaming' : 'thinking',
        liveText: text,
        reasoningSeen: sawReasoning,
        tools: snapshotTools(job),
        statusText: '',
      });
    },
  });

  let usedDesktopTools = false;
  try {
    if (computerControl) {
      executor = platform.createAutomationExecutor({ dataDir, isTestMode, logError });
      lastAutomationExecutor = executor;
    }

    let visionFallbackDone = false;
    let toolFallbackDone = false;
    let finalText = '';

    while (true) {
      ensureJobActive(job);
      step += 1;
      job.liveText = '';
      if (step > 1) {
        queueLive(job, {
          phase: 'thinking',
          liveText: '',
          statusText: '正在思考下一步…',
          tools: snapshotTools(job),
        });
      }

      let result = null;
      while (true) {
        try {
          result = await callStream(loopMessages, allowTools ? tools : null);
          break;
        } catch (err) {
          if (step === 1 && !visionFallbackDone && imageCount > 0 && messagesHaveImages(loopMessages)
            && isVisionUnsupportedError(err) && isJobCurrent(job) && !job.cancelled) {
            visionFallbackDone = true;
            job.msg.meta.visionFallback = true;
            allowTools = false;
            loopMessages = stripImagesFromMessages(loopMessages, imageCount);
            const last = loopMessages[loopMessages.length - 1];
            if (last) {
              const note = '\n\n[系统提示：当前模型不支持图片识别，本轮已停用桌面自动化工具，无法查看屏幕截图或操作界面；请直接告诉用户这一点，并建议切换到支持视觉与工具调用的模型（如 DeepSeek、GPT、Gemini、Claude）。]';
              last.content = typeof last.content === 'string' ? last.content + note : appendTextPart(last.content, note);
            }
            queueLive(job, { phase: 'starting', liveText: '', tools: snapshotTools(job) });
            sawReasoning = false;
            continue;
          }
          if (step === 1 && allowTools && !toolFallbackDone && isToolUnsupportedError(err)
            && isJobCurrent(job) && !job.cancelled) {
            toolFallbackDone = true;
            allowTools = false;
            job.msg.meta.toolsUnsupported = true;
            appendTextToLastMessage(loopMessages, '[系统提示：当前模型或接口不支持工具调用，本轮无法直接点击、输入或操作电脑；请直接告诉用户当前模型不支持自动操作，并建议更换支持工具调用的模型。]');
            queueLive(job, { phase: 'starting', liveText: '', tools: snapshotTools(job) });
            sawReasoning = false;
            continue;
          }
          throw err;
        }
      }
      if (!isJobCurrent(job)) return;
      if (result && result.usage) lastUsage = result.usage;
      if (webVendorId) {
        const captured = consumePendingWebImages(webVendorId);
        if (captured.length) addImagesToJob(job, captured);
      }
      const text = String(result && result.text ? result.text : '').trim();
      const toolCalls = allowTools && result && Array.isArray(result.toolCalls) ? result.toolCalls : [];
      if (!toolCalls.length) {
        finalText = text;
        break;
      }

      job.narration = text || job.narration;
      loopMessages.push({
        role: 'assistant',
        content: text || null,
        tool_calls: toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.function.name, arguments: tc.function.arguments || '{}' },
        })),
      });

      let hadLaunch = false;
      const needsDesktopTools = toolCalls.some((tc) => isDesktopTool(tc && tc.function ? tc.function.name : ''));
      const hadDesktopTool = needsDesktopTools;
      let obs = null;
      const batchState = { obs: null, fullShot: null };
      if (needsDesktopTools) {
        usedDesktopTools = true;
        setAutomationOverlayPassThrough(true);
      }
      try {
        await delayMs(isTestMode ? 0 : 60);
        ensureJobActive(job);
        let desktopActionsRun = 0;
        let desktopBatchStopReason = '';
        for (const tc of toolCalls) {
          ensureJobActive(job);
          if (job.toolLog.length >= MAX_TOOL_CALLS) {
            loopMessages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify({ ok: false, error: '已达到工具调用次数上限，未执行。' }) });
            continue;
          }
          const callName = tc && tc.function ? tc.function.name : '';
          // 常见 Computer Use 做法：同一轮回复里的连续低层动作按顺序批执行，整批结束才截图观察；
          // 依赖中途新画面的动作（观察/切窗/启动）或失败的动作用来截断本批，避免拿旧画面继续盲点。
          if (isDesktopTool(callName)) {
            let skipReason = '';
            if (desktopBatchStopReason) {
              skipReason = `本轮桌面批量动作已停止：${desktopBatchStopReason}`;
            } else if (desktopActionsRun >= MAX_DESKTOP_ACTIONS_PER_BATCH) {
              desktopBatchStopReason = `单批最多连续执行 ${MAX_DESKTOP_ACTIONS_PER_BATCH} 个桌面动作`;
              skipReason = desktopBatchStopReason;
            }
            if (skipReason) {
              loopMessages.push({
                role: 'tool',
                tool_call_id: tc.id,
                content: JSON.stringify({
                  ok: false,
                  skipped: true,
                  error: `${skipReason}。此动作未执行，请查看随后返回的新窗口观察，再决定下一步。`,
                }),
              });
              continue;
            }
            desktopActionsRun += 1;
          }
          const payload = await executeAutomationTool(job, executor, tc, step, lastShotMeta, batchState);
          if (callName === 'desktop_launch' && payload && payload.ok) hadLaunch = true;
          loopMessages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(payload) });
          if (isDesktopTool(callName)) {
            if (!payload || !payload.ok) {
              desktopBatchStopReason = '前一个桌面动作未成功，本批后续桌面动作已跳过';
            } else if (DESKTOP_BATCH_BOUNDARY_TOOLS.has(callName)) {
              desktopBatchStopReason = `${callName} 已获取新画面或切换窗口，本批后续桌面动作已跳过`;
            }
          }
        }
        if (hadDesktopTool) {
          const hasPreCaptured = Boolean(batchState.obs || batchState.fullShot);
          if (!hasPreCaptured) {
            await waitAbortable(job, hadLaunch ? DESKTOP_POST_LAUNCH_SETTLE_MS : DESKTOP_POST_ACTION_SETTLE_MS);
          }
          obs = batchState.fullShot
            ? buildFullScreenObservation(batchState.fullShot)
            : await captureAutomationObservation(executor, batchState.obs, job.controller ? job.controller.signal : null);
        }
      } finally {
        if (needsDesktopTools) setAutomationOverlayPassThrough(false);
      }
      if (!isJobCurrent(job)) return;

      if (hadDesktopTool) {
        if (obs && obs.meta) {
          lastShotMeta = obs.meta;
          const localState = buildObservationLocalState(obs);
          if (localState) obs.localState = localState;
          const mutationSig = desktopMutationSignature(toolCalls);
          const fp = observationFingerprint(obs);
          let repeatWarning = '';
          if (mutationSig && lastDesktopMutationSig && mutationSig === lastDesktopMutationSig
            && fp && fp === lastDesktopObservationFp) {
            desktopRepeatCount += 1;
            repeatWarning = buildRepeatActionWarning(desktopRepeatCount);
          } else if (mutationSig) {
            desktopRepeatCount = 0;
          }
          if (mutationSig) lastDesktopMutationSig = mutationSig;
          if (fp) lastDesktopObservationFp = fp;
          const localDiff = observationDiff.diffObservationStates(lastDesktopObsState, localState);
          const localHint = mutationSig
            ? observationDiff.buildLocalResultHint(localDiff, { hasMutation: true })
            : '';
          lastDesktopObsState = localState;
          const obsText = (obs.fullScreen ? buildFullScreenObservationText(step, obs) : buildObservationText(step, obs))
            + localHint + repeatWarning;
          const obsImages = Array.isArray(obs.images) && obs.images.length
            ? obs.images
            : (obs.image && obs.image.dataUrl ? [obs.image] : []);
          loopMessages.push({
            role: 'user',
            content: obsImages.length ? [
              { type: 'text', text: obsText },
              ...obsImages.filter((img) => img && img.dataUrl).map((img) => ({
                type: 'image_url',
                image_url: { url: img.dataUrl },
              })),
            ] : obsText,
          });
        } else {
          lastShotMeta = null;
          lastDesktopObsState = null;
          lastDesktopObservationFp = '';
          lastDesktopMutationSig = '';
          desktopRepeatCount = 0;
          loopMessages.push({ role: 'user', content: buildToolFailureObservation(step, obs) });
        }
      }

      if (step >= MAX_AUTOMATION_STEPS || job.toolLog.length >= MAX_TOOL_CALLS) {
        loopMessages.push({
          role: 'user',
          content: '[系统提示] 已达到自动操作步数上限，请停止调用工具，直接向用户汇报目前完成了什么、结果如何以及是否还需要继续。',
        });
        step += 1;
        let finalRes = null;
        try {
          finalRes = await callStream(loopMessages, null);
        } catch (err) {
          if (!(err && (err.name === 'AbortError' || err.code === 'ABORTED'))) logError('automationSummary', err);
        }
        if (finalRes && finalRes.usage) lastUsage = finalRes.usage;
        finalText = String(finalRes && finalRes.text ? finalRes.text : '').trim()
          || job.narration
          || '已达到自动操作步数上限，已停止。请告诉我是否继续。';
        break;
      }
    }

    ensureJobActive(job);
    const markdownImages = collectMarkdownImages(finalText, {
      nativeImage,
      permission: job.permission,
      isPathWithinDir,
    });
    if (markdownImages.images.length) {
      addImagesToJob(job, markdownImages.images);
      finalText = markdownImages.text;
    }
    finishJob(job, {
      text: finalText.trim(),
      status: 'done',
      model: p.model,
      error: '',
      meta: {
        usage: lastUsage,
        tools: snapshotTools(job),
        visionFallback: Boolean(job.msg.meta.visionFallback),
        toolSteps: step,
        ...(job.sentImages.length ? { images: job.sentImages.slice() } : {}),
        ...(job.msg.meta.toolsUnsupported ? { toolsUnsupported: true } : {}),
      },
    });
  } finally {
    if (executor) {
      try { await executor.close(); } catch (err) { logError('automationClose', err); }
    }
    if (usedDesktopTools) restoreNaviAfterAutomation();
  }
}

async function startTurn(rawText, rawAttachments) {
  const text = String(rawText == null ? '' : rawText).trim();
  const explicitPaths = normalizePathList(rawAttachments);
  if (!text && !explicitPaths.length) return { ok: false, error: '请输入内容，或拖入图片/文件。' };
  if (text.length > 12000) return { ok: false, error: '输入内容过长，请控制在 12000 字以内。' };
  if (activeJob || turnStarting) return { ok: false, error: '上一个任务还在进行中，请稍等或点击停止。' };
  turnStarting = true;
  try {
    return await startTurnReady(text, explicitPaths);
  } finally {
    turnStarting = false;
  }
}

async function startTurnReady(text, explicitPaths = []) {
  const cfg = store.getConfig();
  const providerId = cfg.provider;
  const provider = PROVIDER_MAP[providerId];
  if (!provider) return { ok: false, error: '当前 AI 来源无效，请打开设置重新选择。' };
  const providerConfig = cfg.providers[providerId];
  if (!providerConfig) {
    return { ok: false, error: `请先打开设置，配置 ${provider.name}。` };
  }
  const isWebSource = provider.kind === 'web';
  const webVendor = isWebSource ? (WEB_VENDOR_MAP[providerConfig.webProvider] || WEB_VENDOR_MAP.deepseek) : null;
  if (isWebSource) {
    if (!webQuota || !webQuota.baseUrl) {
      return { ok: false, error: '网页额度反代服务未启动，请重新启动 Navi 后再试。' };
    }
    const vendor = WEB_VENDOR_MAP[providerConfig.webProvider] || WEB_VENDOR_MAP.deepseek;
    if (!store.hasWebAuth(vendor.id) || !store.getWebAuthToken(vendor.id)) {
      return { ok: false, error: `请先打开设置，登录自己的 ${vendor.name} 网页账号。` };
    }
  } else if (!providerConfig.baseUrl) {
    return { ok: false, error: `请先打开设置，填写 ${provider.name} 的接口地址。` };
  }
  if (!providerConfig.model) {
    return { ok: false, error: `请先打开设置，选择或填写 ${provider.name} 的模型。` };
  }
  if (provider.kind === 'api' && !provider.keyOptional && !store.getApiKey(providerId)) {
    return { ok: false, error: `请先打开设置，为 ${provider.name} 填写 API Key。` };
  }

  const permission = permissionForConfig(cfg);
  const permProblem = permissionProblem(permission);
  if (permProblem) return { ok: false, error: permProblem };
  if (permission.mode === 'chat' && explicitPaths.length) {
    return { ok: false, error: '当前权限为“仅限聊天”，不能读取图片或文件。请先在设置中切换权限。' };
  }
  if (permission.mode === 'restricted') {
    for (const p of explicitPaths) {
      if (!isPathWithinDir(p, permission.allowedDirectory)) {
        return { ok: false, error: `当前权限为“限制区域”，不能读取区域外的文件：${path.basename(p) || p}` };
      }
    }
  }

  const providerThinking = THINKING_MAP[providerConfig.thinking] ? providerConfig.thinking : cfg.thinking;
  const thinkingItem = THINKING_MAP[providerThinking] || THINKING_MAP.medium;
  const thinking = thinkingItem.id;
  // 网页账号额度只做文字与 OCR 读图文字类工作，不向网页反代发送工具定义或触发桌面自动化。
  const computerControl = effectiveComputerControl(cfg) && !isWebSource;

  // Local files: explicitly dropped/attached files plus filenames mentioned in the message.
  const searchDirs = searchDirsFor(permission);
  const rawAutoPaths = text && permission.mode !== 'chat' ? findMentionedFiles(text, { searchDirs }) : [];
  const autoPaths = permission.mode === 'restricted'
    ? rawAutoPaths.filter((p) => isPathWithinDir(p, permission.allowedDirectory))
    : rawAutoPaths;
  const keyOf = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
  const merged = [];
  const seen = new Set();
  const autoSet = new Set();
  for (const p of explicitPaths) {
    const key = keyOf(p);
    if (!seen.has(key)) { seen.add(key); merged.push(p); }
  }
  for (const p of autoPaths) {
    const key = keyOf(p);
    if (!seen.has(key) && merged.length < MAX_ATTACHMENTS) { seen.add(key); merged.push(p); autoSet.add(key); }
  }
  const finalPaths = merged.slice(0, MAX_ATTACHMENTS);

  // 屏幕读取默认按需：普通消息完全不截屏、不读窗口；
// 仅在用户设置里开启“每条消息自动读取屏幕”，或本条消息明确要求看屏幕/当前页面/桌面时才读取。
  const autoScreenContext = cfg.screenContext === true;
  const shouldReadScreen = permission.mode === 'full' && (autoScreenContext || messageRequestsScreen(text));
  const capturePromise = shouldReadScreen
    ? captureScreenContext({ dataDir, isTestMode }).catch((err) => { logError('screen-context', err); return null; })
    : Promise.resolve(null);
  const attachmentPromise = finalPaths.length
    ? buildAttachmentPayload(finalPaths, {
      nativeImage,
      dataDir,
      isTestMode,
      sendImages: !isWebSource,
      ocrImage: (p) => ocrImage(p, { dataDir, isTestMode }),
    }).catch((err) => { logError('attachments', err); return { files: [], blocks: [], images: [], note: '' }; })
    : Promise.resolve({ files: [], blocks: [], images: [], note: '' });

  let screenContext;
  let attachments;
  [screenContext, attachments] = await Promise.all([capturePromise, attachmentPromise]);
  if (!attachments) attachments = { files: [], blocks: [], images: [], note: '' };

  let screenImage = null;
  let screenDetailImage = null;
  let screenOcrText = '';
  if (screenContext && screenContext.screenshotPath && fs.existsSync(screenContext.screenshotPath)) {
    if (isWebSource) {
      const textLength = screenContext.pageText ? screenContext.pageText.length : 0;
      if (textLength < 30) {
        // 网页账号来源不能接收图片，改为本地 OCR 成文字后交给网页模型阅读。
        try {
          const ocr = String(await ocrImage(screenContext.screenshotPath, { dataDir, isTestMode }) || '').trim();
          if (ocr) screenOcrText = ocr.length > 4000 ? `${ocr.slice(0, 4000)}\n…（OCR 文字过长，已截断）` : ocr;
        } catch (_) { screenOcrText = ''; }
      }
    } else {
      // 截图与文字层同时发送：文字层经常漏掉下拉选项、标号和自绘内容。
      const shot = imageToDataUrl(screenContext.screenshotPath, nativeImage, { maxEdge: 2400 });
      if (shot) {
        screenImage = {
          name: '当前屏幕截图（所有显示器）',
          dataUrl: shot.dataUrl,
          width: shot.width,
          height: shot.height,
        };
      }
      const vw = screenContext.width;
      const vh = screenContext.height;
      const ww = screenContext.windowWidth;
      const wh = screenContext.windowHeight;
      const sameAsDesktop = vw > 0 && vh > 0 && ww > 0 && wh > 0
        && ww >= vw - 8 && wh >= vh - 8;
      if (shot && ww >= 240 && wh >= 180 && !sameAsDesktop) {
        const cropRect = {
          x: screenContext.windowX - screenContext.virtualX,
          y: screenContext.windowY - screenContext.virtualY,
          width: ww,
          height: wh,
        };
        const detail = cropImageToDataUrl(screenContext.screenshotPath, cropRect, nativeImage, {
          maxEdge: 1800,
          quality: 90,
        });
        if (detail) {
          screenDetailImage = {
            name: `当前窗口放大截图（${trimText(screenContext.title || '当前窗口', 24)}）`,
            dataUrl: detail.dataUrl,
            width: detail.width,
            height: detail.height,
          };
        }
      }
    }
  }

  const conversation = store.getConversation();
  const extraParts = [];
  if (attachments.blocks.length) extraParts.push(attachments.blocks.join('\n\n'));
  if (screenOcrText) extraParts.push(`[屏幕截图 OCR 文字]\n${screenOcrText}\n[/屏幕截图 OCR 文字]`);
  if (!attachments.files.length && text && permission.mode === 'full' && /桌面/.test(text) && /(文件|读取|读一下|打开|看看|找)/.test(text)) {
    const names = searchDirs.length ? listDirectoryNames(searchDirs[0], 80) : [];
    if (names.length) {
      extraParts.push(`[桌面文件列表]\n${names.join('\n')}\n[/桌面文件列表]`);
    }
  }
  const permissionTransition = buildPermissionTransitionNote(conversation.messages, permission);
  if (permissionTransition) extraParts.push(permissionTransition);
  const storedText = text || '请读取并分析这些附件。';
  const extraText = extraParts.join('\n\n');
  const contextBlock = screenContext
    ? buildScreenContextBlock(screenContext, storedText, {
      imageAttached: Boolean(screenImage),
      detailAttached: Boolean(screenDetailImage),
      extraText,
    })
    : '';
  if (!contextBlock) screenContext = null;
  let requestText = storedText;
  if (contextBlock) requestText = contextBlock;
  else if (extraText) requestText = `${extraText}\n\n用户消息：${storedText}`;

  const history = buildApiHistory(conversation.messages, storedText);
  history[history.length - 1] = { role: 'user', text: requestText };
  // 网页账号来源关闭系统提示词输入：只把对话内容交给网页反代，保留网页端自己的语气与能力。
  const baseSystemPrompt = typeof providerConfig.systemPrompt === 'string' && providerConfig.systemPrompt.trim()
    ? providerConfig.systemPrompt
    : (cfg.systemPrompt || SYSTEM_PROMPT);
  const systemPrompt = isWebSource ? '' : systemPromptFor(permission, baseSystemPrompt, Boolean(screenContext), computerControl, {
    kind: provider.kind,
    webVendorName: webVendor ? webVendor.name : '',
  });
  const localOptions = provider.kind === 'local' ? normalizeLocalOptions(providerConfig.localOptions) : null;
  const messages = prepareMessages(history, systemPrompt, localOptions ? {
    contextLength: localOptions.contextLength,
    maxTokens: localOptions.maxTokens,
  } : undefined);

  const images = [];
  if (!isWebSource) {
    for (const img of attachments.images) images.push(img);
    if (screenImage) images.push(screenImage);
    if (screenDetailImage) images.push(screenDetailImage);
  }
  if (images.length) {
    const last = messages[messages.length - 1];
    const textPart = typeof last.content === 'string' ? last.content : requestText;
    last.content = [
      { type: 'text', text: textPart },
      ...images.map((img) => ({ type: 'image_url', image_url: { url: img.dataUrl } })),
    ];
  }

  const attachmentMeta = attachments.files.map((f) => ({
    name: f.name,
    kind: f.kind,
    size: f.size,
    auto: autoSet.has(keyOf(f.path)),
  }));

  const userMsg = {
    id: Store.newId('u'),
    role: 'user',
    text: storedText,
    ts: Date.now(),
    providerId,
  };
  if (screenContext || attachmentMeta.length) {
    userMsg.meta = {};
    if (screenContext) {
      userMsg.meta.context = {
        title: screenContext.title,
        processName: screenContext.processName,
        url: screenContext.url,
        ocrUsed: Boolean(screenContext.ocrUsed || screenOcrText),
        screenshot: Boolean(screenImage),
      };
    }
    if (attachmentMeta.length) userMsg.meta.attachments = attachmentMeta;
  }
  const assistantMsg = {
    id: Store.newId('a'),
    role: 'assistant',
    text: '',
    ts: Date.now(),
    providerId,
    providerName: provider.name,
    model: providerConfig.model,
    status: 'pending',
    error: '',
    meta: {
      startedAt: Date.now(),
      tools: [],
      usage: null,
      thinking,
      thinkingLabel: thinkingItem.label,
      permissionMode: permission.mode,
      permissionLabel: permission.label,
      allowedDirectory: permission.mode === 'restricted' ? permission.allowedDirectory : '',
      computerControl,
      imageCount: images.length,
      files: attachmentMeta.map((a) => ({ name: a.name, kind: a.kind, auto: a.auto })),
      contextUsed: screenContext ? {
        title: screenContext.title,
        processName: screenContext.processName,
        url: screenContext.url,
        ocrUsed: Boolean(screenContext.ocrUsed || screenOcrText),
        screenshot: Boolean(screenImage),
        method: screenContext.method,
      } : null,
    },
  };

  store.addMessages(userMsg, assistantMsg);
  const job = {
    id: assistantMsg.id,
    epoch: conversationEpoch,
    controller: new AbortController(),
    providerId,
    thinking,
    permission,
    cancelled: false,
    startedAt: assistantMsg.meta.startedAt,
    msg: assistantMsg,
    liveText: '',
    narration: '',
    toolLog: [],
  };
  activeJob = job;
  broadcastConversation();
  broadcastRuntime();
  queueLive(job, { phase: 'starting', liveText: '', tools: [] });

  // Run asynchronously; the invoke returns immediately so the UI shows the pending card.
  (async () => {
    try {
      await runApiTurn(job, messages, images.length);
    } catch (err) {
      if (!isJobCurrent(job)) return;
      if (job.cancelled || isAbortError(err) || err.code === 'ABORTED') {
        finishJob(job, {
          status: 'cancelled',
          text: String(job.liveText || '').trim() || '已停止本次回复。',
          error: '',
          meta: { tools: job.msg.meta.tools || [] },
        });
      } else {
        logError(`chat:${providerId}`, err);
        finishJob(job, {
          status: 'error',
          text: String(job.liveText || '').trim(),
          error: friendlyError(err, providerId),
          meta: { tools: job.msg.meta.tools || [] },
        });
      }
    }
  })();

  return {
    ok: true,
    messageId: assistantMsg.id,
    context: screenContext ? {
      title: screenContext.title,
      processName: screenContext.processName,
      url: screenContext.url,
      screenshot: Boolean(screenImage),
    } : null,
    files: attachmentMeta.map((a) => ({ name: a.name, kind: a.kind, auto: a.auto })),
  };
}

function cancelActive() {
  if (!activeJob) return false;
  abortJob(activeJob);
  return true;
}

function clearConversation() {
  conversationEpoch += 1;
  if (activeJob) {
    const job = activeJob;
    activeJob = null;
    abortJob(job);
  }
  if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; livePayload = null; }
  store.clearConversation();
  broadcastConversation();
  broadcastRuntime();
}

/* ------------------------------------------------------------------ */
/* Settings window & settings actions                                  */
/* ------------------------------------------------------------------ */

function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 720,
    height: 900,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    minimizable: true,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    title: `设置 · ${APP_NAME}`,
    icon: path.join(assetsDir(), 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  settingsWindow.setMenuBarVisibility(false);
  settingsWindow.loadFile(path.join(__dirname, 'renderer', 'settings.html'));
  settingsWindow.once('ready-to-show', () => {
    if (!settingsWindow || settingsWindow.isDestroyed()) return;
    settingsWindow.show();
    settingsWindow.focus();
  });
  settingsWindow.on('closed', () => { settingsWindow = null; });
  settingsWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  settingsWindow.webContents.on('will-navigate', (e) => e.preventDefault());
}

function broadcastSettingsChanged() {
  broadcast('settings:changed', store.getSafeSettings());
}

function handleSaveSettings(draft) {
  const before = store.getConfig();
  const prevAlwaysOnTop = before.alwaysOnTop;
  const prevAutoStart = before.autoStart;
  const prevPermission = permissionForConfig(before);
  const prevControl = effectiveComputerControl(before);
  const result = store.updateSettings(draft);
  if (!result.ok) return result;
  const cfg = store.getConfig();
  const nextPermission = permissionForConfig(cfg);
  const permissionChanged = prevPermission.mode !== nextPermission.mode
    || prevPermission.allowedDirectory !== nextPermission.allowedDirectory;
  const nextControl = effectiveComputerControl(cfg);
  if (cfg.alwaysOnTop !== prevAlwaysOnTop && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setAlwaysOnTop(Boolean(cfg.alwaysOnTop));
  }
  if (cfg.autoStart !== prevAutoStart) applyAutoStart(Boolean(cfg.autoStart));
  rebuildTrayMenu();
  if (activeJob && (permissionChanged || (prevControl && !nextControl))) abortJob(activeJob);
  broadcastSettingsChanged();
  return result;
}

function handleQuickOptions(draft) {
  const before = store.getConfig();
  const prevPermission = permissionForConfig(before);
  const prevControl = effectiveComputerControl(before);
  const result = store.updateQuickOptions(draft);
  if (!result.ok) return result;
  const after = store.getConfig();
  const nextPermission = permissionForConfig(after);
  const nextControl = effectiveComputerControl(after);
  const permissionChanged = prevPermission.mode !== nextPermission.mode
    || prevPermission.allowedDirectory !== nextPermission.allowedDirectory;
  if (before.computerControl !== after.computerControl || permissionChanged) {
    rebuildTrayMenu();
    if (activeJob && (permissionChanged || (prevControl && !nextControl))) abortJob(activeJob);
  }
  broadcastSettingsChanged();
  return result;
}

async function handleWebLogin(vendor) {
  if (!webAccount) return { ok: false, error: '网页账号登录管理器尚未就绪，请稍后重试。' };
  const id = WEB_VENDOR_MAP[vendor] ? vendor : 'deepseek';
  try {
    // 已登录时再次点“重新登录 / 切换账号”使用干净的外部浏览器 profile，
    // 避免直接复用旧账号 Cookie 导致无法换号。
    return await webAccount.login(id, { forceFresh: store.hasWebAuth(id) });
  } catch (err) {
    logError('webAccount.login', err);
    return { ok: false, error: `无法启动系统浏览器登录：${trimText(err && err.message ? err.message : err, 200)}` };
  }
}

async function handleWebLogout(vendor) {
  const id = WEB_VENDOR_MAP[vendor] ? vendor : 'deepseek';
  try {
    if (webAccount) await webAccount.logout(id);
  } catch (err) {
    logError('webAccount.logout', err);
  }
  store.clearWebAuth(id);
  broadcastSettingsChanged();
  return { ok: true };
}

function getDraftWebVendor(draft) {
  const draftWeb = draft && draft.providers && draft.providers.web ? draft.providers.web : null;
  const saved = store.getConfig().providers.web || {};
  const id = draftWeb && draftWeb.webProvider !== undefined
    ? draftWeb.webProvider
    : (draft && draft.webProvider !== undefined ? draft.webProvider : saved.webProvider);
  return WEB_VENDOR_MAP[id] || WEB_VENDOR_MAP.deepseek;
}

async function handleTestProvider(draft) {
  const providerId = draft && PROVIDER_MAP[draft.provider] ? draft.provider : store.getConfig().provider;
  const item = PROVIDER_MAP[providerId];
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 65000);
  try {
    const p = getDraftProviderRuntime(draft, providerId);
    let webVendor = null;
    if (item.kind === 'web') {
      webVendor = getDraftWebVendor(draft);
      if (!webQuota || !webQuota.baseUrl) return { ok: false, message: '网页额度反代服务未启动，请重新启动 Navi 后再试。' };
      if (!store.hasWebAuth(webVendor.id) || !store.getWebAuthToken(webVendor.id)) return { ok: false, message: `请先点击“系统浏览器登录”，登录自己选中的 ${webVendor.name} 网页账号。` };
    } else {
      if (!p.baseUrl) return { ok: false, message: '请先填写接口地址。' };
      if (!isValidHttpUrl(p.baseUrl)) return { ok: false, message: '接口地址需要以 http:// 或 https:// 开头。' };
    }
    let testModel = p.model;
    if (item.kind === 'web') {
      // 严格测试当前选中的网页端：模型与所选服务不一致时用该服务的默认模型，不串测其他网页端。
      if (!isWebModelForVendor(webVendor.id, testModel)) testModel = getDefaultWebModel(webVendor.id);
      if (!testModel) return { ok: false, message: `当前选中的 ${webVendor.name} 没有可用模型。` };
    }
    if (!testModel) return { ok: false, message: '请先填写模型名称，或点击“获取模型”。' };
    if (item.kind === 'api' && !item.keyOptional && !p.apiKey) {
      return { ok: false, message: `请填写 ${item.name} 的 API Key。` };
    }
    const result = await testChat({
      baseUrl: p.baseUrl,
      model: testModel,
      apiKey: p.apiKey,
      signal: controller.signal,
      providerId,
      localOptions: p.localOptions || null,
      webStateless: item.kind === 'web',
    });
    const engineLabel = item.kind === 'local' && p.localOptions && LOCAL_ENGINE_MAP[p.localOptions.engine]
      ? `（${LOCAL_ENGINE_MAP[p.localOptions.engine].name}）`
      : '';
    let targetName = item.name;
    if (item.kind === 'web' && webVendor) {
      const vendorName = webVendor.id === 'gpt' ? 'GPT' : String(webVendor.name || '').replace(/（[^）]*）/g, '').trim();
      targetName = `${vendorName} 网页账号额度`;
    }
    return { ok: true, message: `${targetName}${engineLabel} 连接成功，模型返回：${trimText(result.text, 70)}` };
  } catch (err) {
    const message = timedOut
      ? (item.kind === 'web'
        ? '网页额度测试超时（65 秒），请检查网络或代理，或重新登录对应网页账号后再试。'
        : '连接测试超时（65 秒），请检查网络、接口地址或本地服务状态。')
      : friendlyError(err, providerId);
    return { ok: false, message };
  } finally {
    clearTimeout(timer);
  }
}

async function handleListModels(draft) {
  const providerId = draft && PROVIDER_MAP[draft.provider] ? draft.provider : store.getConfig().provider;
  const item = PROVIDER_MAP[providerId];
  const p = getDraftProviderRuntime(draft, providerId);
  if (item.kind === 'web') {
    const webVendor = getDraftWebVendor(draft);
    if (!webQuota || !webQuota.baseUrl) return { ok: false, error: '网页额度反代服务未启动，请重新启动 Navi 后再试。' };
    if (!store.hasWebAuth(webVendor.id) || !store.getWebAuthToken(webVendor.id)) return { ok: false, error: `请先点击“系统浏览器登录”，登录自己的 ${webVendor.name} 网页账号。` };
    return { ok: true, models: getWebVendorModels(webVendor.id).map((model) => model.id) };
  } else {
    if (!p.baseUrl) return { ok: false, error: '请先填写接口地址。' };
    if (!isValidHttpUrl(p.baseUrl)) return { ok: false, error: '接口地址需要以 http:// 或 https:// 开头。' };
  }
  if (item.kind === 'api' && !item.keyOptional && !p.apiKey) {
    return { ok: false, error: '请先填写 API Key（或确认已保存 Key）。' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const models = await listModels({ baseUrl: p.baseUrl, apiKey: p.apiKey, signal: controller.signal, providerId });
    return { ok: true, models };
  } catch (err) {
    let message = friendlyError(err, providerId);
    if (item.kind === 'local' && /NETWORK|TIMEOUT/.test(err.code || '')) {
      const engine = p.localOptions && LOCAL_ENGINE_MAP[p.localOptions.engine];
      message += ` 请确认本地模型${engine ? `（${engine.name}）` : ''}已启动并监听 ${p.baseUrl}。`;
    }
    return { ok: false, error: message };
  } finally {
    clearTimeout(timer);
  }
}

function registerIpc() {
  ipcMain.handle('app:get-state', () => buildAppState());
  ipcMain.handle('chat:send', (_event, text, attachments) => startTurn(text, attachments));
  ipcMain.handle('files:inspect', (_event, paths) => inspectFilesForPermission(paths));
  ipcMain.handle('chat:cancel', () => ({ ok: cancelActive() }));
  ipcMain.handle('chat:clear', () => { clearConversation(); return { ok: true }; });
  ipcMain.handle('app:update-options', (_event, draft) => handleQuickOptions(draft));
  ipcMain.handle('app:list-models', () => handleListModels(null));
  ipcMain.on('window:resize', (_event, height, metrics) => resizeMainWindow(height, false, metrics));
  ipcMain.on('window:hide', () => hideMainWindow(true));
  ipcMain.handle('app:copy', (_event, text) => {
    try { clipboard.writeText(String(text == null ? '' : text)); return true; } catch (_) { return false; }
  });
  ipcMain.handle('navi:save-image', async (_event, dataUrl, name) => {
    const match = /^data:image\/(png|jpe?g|webp|gif|bmp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || ''));
    if (!match) return { ok: false, error: '图片数据无效，无法保存。' };
    const mime = match[1].toLowerCase();
    const ext = mime === 'jpeg' || mime === 'jpg' ? 'jpg' : mime;
    let baseName = path.basename(String(name || 'navi-image')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'navi-image';
    if (!path.extname(baseName)) baseName += '.' + ext;
    let defaultDir = os.homedir();
    try { defaultDir = app.getPath('pictures'); } catch (_) { /* ignore */ }
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const res = await dialog.showSaveDialog(parent, {
      title: '保存图片',
      defaultPath: path.join(defaultDir, baseName),
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
    });
    if (res.canceled || !res.filePath) return { ok: true, canceled: true };
    try {
      fs.writeFileSync(res.filePath, Buffer.from(match[2].replace(/\s+/g, ''), 'base64'));
      return { ok: true, path: res.filePath };
    } catch (err) {
      return { ok: false, error: `保存图片失败：${err && err.message ? err.message : err}` };
    }
  });
  ipcMain.handle('app:open-external', (_event, url) => {
    try {
      const parsed = new URL(String(url));
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        shell.openExternal(parsed.toString());
        return true;
      }
    } catch (_) { /* ignore */ }
    return false;
  });
  ipcMain.handle('app:open-settings', () => { openSettingsWindow(); return true; });
  ipcMain.on('app:quit', () => quitApp());

  ipcMain.handle('settings:get', () => ({
    settings: store.getSafeSettings(),
    catalog: PROVIDER_CATALOG,
    localEngines: LOCAL_ENGINES,
    webVendors: WEB_VENDORS,
    permissionOptions: PERMISSION_OPTIONS,
    thinkingOptions: THINKING_OPTIONS,
    appInfo: buildAppInfo(),
  }));
  ipcMain.handle('settings:save', (_event, draft) => handleSaveSettings(draft));
  ipcMain.handle('settings:test', (_event, draft) => handleTestProvider(draft));
  ipcMain.handle('settings:models', (_event, draft) => handleListModels(draft));
  ipcMain.handle('web:login', (_event, vendor) => handleWebLogin(vendor));
  ipcMain.handle('web:logout', (_event, vendor) => handleWebLogout(vendor));
  ipcMain.on('settings:close', () => {
    if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close();
  });
  ipcMain.handle('settings:choose-directory', async (_event, initialPath) => {
    if (!settingsWindow || settingsWindow.isDestroyed()) return null;
    const cfg = store.getConfig();
    const configured = typeof cfg.allowedDirectory === 'string' && isExistingDir(cfg.allowedDirectory)
      ? cfg.allowedDirectory
      : '';
    const fallback = configured || os.homedir();
    const res = await dialog.showOpenDialog(settingsWindow, {
      title: '选择限制区域文件夹',
      defaultPath: (typeof initialPath === 'string' && initialPath.trim() && isExistingDir(initialPath.trim())) ? initialPath.trim() : fallback,
      properties: ['openDirectory', 'createDirectory'],
    });
    return !res.canceled && res.filePaths.length ? res.filePaths[0] : null;
  });
}

/* ------------------------------------------------------------------ */
/* Main window & bootstrap                                             */
/* ------------------------------------------------------------------ */

function createMainWindow() {
  const initialHeight = 74;
  mainWindow = new BrowserWindow({
    width: WIN_WIDTH,
    height: initialHeight,
    x: anchor.x,
    y: anchor.bottom - initialHeight,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: Boolean(displaySession.nativeWayland),
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    // 有系统托盘（Windows 或有 StatusNotifier 的 Linux 桌面）时收起为托盘常驻；
    // 没有托盘时保留任务栏入口（skipTaskbar=false），否则窗口隐藏后无法找回。
    skipTaskbar: trayAvailable,
    alwaysOnTop: Boolean(store.getConfig().alwaysOnTop),
    hasShadow: false,
    show: false,
    title: APP_NAME,
    icon: path.join(assetsDir(), 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    if (startHidden) {
      hideMainWindow(false);
    } else {
      showMainWindow();
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      if (!trayAvailable) {
        // 无托盘宿主：关闭窗口即退出应用（保留任务栏入口，不存在“隐藏后找不回来”的状态）。
        isQuitting = true;
        return;
      }
      event.preventDefault();
      hideMainWindow(true);
    }
  });

  const rememberWindowAnchor = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (Date.now() - programmaticBoundsAt < 180) return;
    const [x, y] = mainWindow.getPosition();
    const [w, h] = mainWindow.getSize();
    // While the options panel is open below the capsule, the window bottom
    // includes the panel; the anchor still tracks the collapsed capsule bottom.
    const extra = activePanelExtra > 0 ? Math.min(activePanelExtra, h) : 0;
    const bottom = y + h - extra;
    if (Math.abs(x - anchor.x) <= 2 && Math.abs(bottom - anchor.bottom) <= 2) return;
    anchor = { x, bottom };
    scheduleAnchorSave();
  };
  // On Windows/Linux Chromium emits `move`; `moved` is the macOS variant.
  mainWindow.on('move', rememberWindowAnchor);
  mainWindow.on('moved', rememberWindowAnchor);

  mainWindow.on('closed', () => { mainWindow = null; });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  mainWindow.webContents.on('render-process-gone', (_e, details) => logError('render-process-gone', JSON.stringify(details)));
}

const TOGGLE_SHORTCUTS = {
  primary: 'CommandOrControl+Alt+J',
  alias: 'CommandOrControl+Alt+Space',
};

function toggleMainWindowFromShortcut() {
  if (mainWindow && mainWindow.isVisible() && mainWindow.isFocused()) hideMainWindow(false);
  else showMainWindow();
}

function registerGlobalShortcuts() {
  Object.keys(TOGGLE_SHORTCUTS).forEach((key) => {
    const accelerator = TOGGLE_SHORTCUTS[key];
    try {
      const ok = globalShortcut.register(accelerator, toggleMainWindowFromShortcut);
      shortcutStatus[key] = Boolean(ok);
      if (!ok) logError('globalShortcut', `${accelerator} 注册失败，可能被其他程序占用`);
    } catch (err) {
      shortcutStatus[key] = false;
      logError('globalShortcut', err);
    }
  });
}

async function bootstrap() {
  store = new Store({ dataDir, crypto: cryptoAdapter }).init();
  try {
    const secretsState = platform.inspectSecrets(safeStorage);
    if (secretsState.weak && secretsState.message) logError('safeStorage', secretsState.message);
  } catch (err) { logError('safeStorage.inspect', err); }
  anchor = isAnchorVisible(store.getConfig().anchor) ? store.getConfig().anchor : defaultAnchor();

  // GPT / Gemini 在部分网络下必须走本机 VPN 代理，Claude 则复用同一出站。
  // 自动识别环境变量、系统代理和常见本机代理端口；VPN 重连换端口时，
  // 每次网页请求前都会重新确认当前可用代理，不需要重启 Navi。DeepSeek 保持直连。
  let webProxyUrl = '';
  let proxyResolver = null;
  let webProxyFetch = null;
  try {
    if (isTestMode) {
      webProxyUrl = normalizeProxyUrl(process.env.NAVI_WEB_PROXY || '');
      if (webProxyUrl) webProxyFetch = createProxyFetch(webProxyUrl);
    } else {
      proxyResolver = createProxyResolver();
      const resolved = await proxyResolver.resolve();
      webProxyUrl = resolved.url || '';
      webProxyFetch = createDynamicProxyFetch(({ force } = {}) => proxyResolver.resolve({ force }));
    }
  } catch (err) {
    logError('webProxy.detect', err);
  }

  const testUpstream = isTestMode && process.env.NAVI_E2E_WEB_UPSTREAM_URL
    ? String(process.env.NAVI_E2E_WEB_UPSTREAM_URL)
    : '';
  let testUpstreams = {};
  let testLoginUrls = {};
  let testAppUrls = {};
  if (isTestMode) {
    try { testUpstreams = JSON.parse(process.env.NAVI_E2E_WEB_UPSTREAM_URLS || '{}') || {}; } catch (_) { testUpstreams = {}; }
    try { testLoginUrls = JSON.parse(process.env.NAVI_E2E_WEB_LOGIN_URLS || '{}') || {}; } catch (_) { testLoginUrls = {}; }
    try { testAppUrls = JSON.parse(process.env.NAVI_E2E_WEB_APP_URLS || '{}') || {}; } catch (_) { testAppUrls = {}; }
  }
  try {
    webQuota = new WebQuotaService({
      getToken: (vendor) => store.getWebAuthToken(vendor),
      getCookie: (vendor) => (webAccount ? webAccount.getCookieHeader(vendor) : ''),
      upstreamBase: testUpstream,
      upstreamBases: testUpstreams,
      gptChat: (options) => (webAccount ? webAccount.chatWithGptWeb(options) : Promise.reject(new Error('ChatGPT 网页会话尚未就绪'))),
      geminiChat: isTestMode ? null : (options) => (webAccount ? webAccount.chatWithGeminiWeb(options) : Promise.reject(new Error('Gemini 网页会话尚未就绪'))),
      refreshSession: (vendor) => (vendor === 'deepseek' && webAccount ? webAccount.refreshDeepSeekSession() : null),
      getDeepSeekClientVersion: () => (webAccount ? webAccount.getDeepSeekClientVersion() : ''),
      getDeepSeekSession: () => store.getDeepSeekSession(),
      setDeepSeekSession: (session) => store.setDeepSeekSession(session),
      fetchImpls: webProxyFetch ? { claude: webProxyFetch, gemini: webProxyFetch } : {},
    });
    await webQuota.start();
    store.setWebProxyBaseUrl(webQuota.baseUrl);
  } catch (err) {
    logError('webQuota.start', err);
    if (webQuota) {
      try { await webQuota.stop(); } catch (_) { /* ignore */ }
    }
    webQuota = null;
  }
  webAccount = new WebAccountManager({
    dataDir,
    isTestMode,
    externalLogin: isTestMode ? process.env.NAVI_E2E_EXTERNAL_LOGIN === '1' : true,
    testLoginUrl: isTestMode && process.env.NAVI_E2E_WEB_LOGIN_URL ? String(process.env.NAVI_E2E_WEB_LOGIN_URL) : '',
    testLoginUrls,
    testAppUrls,
    pollInterval: isTestMode ? 300 : 800,
    deepseekRefreshIntervalMs: isTestMode
      ? (process.env.NAVI_E2E_WEB_REFRESH_INTERVAL_MS ? Number(process.env.NAVI_E2E_WEB_REFRESH_INTERVAL_MS) : 0)
      : undefined,
    resolveProxy: proxyResolver ? (() => proxyResolver.resolve()) : null,
    onToken: async (vendor, token) => {
      const changed = store.setWebAuthToken(vendor, token);
      if (changed) broadcastSettingsChanged();
      return changed;
    },
    onAuthExpired: (vendor) => {
      if (vendor === 'deepseek' && store.hasWebAuth('deepseek')) {
        store.clearWebAuth('deepseek');
        broadcastSettingsChanged();
      }
    },
    onError: (err) => logError('webAccount', err),
  });
  wrapWebAccountImageCapture(webAccount);
  try {
    await webAccount.configureProxy(webProxyUrl);
  } catch (err) {
    logError('webAccount.proxy', err);
  }
  if (store.hasWebAuth('deepseek')) webAccount.scheduleDeepSeekRefresh();

  registerIpc();
  // 先判断系统托盘是否可用：没有 StatusNotifierWatcher 的 Linux 桌面保留任务栏入口，不隐藏到托盘。
  trayAvailable = isTestMode ? true : platform.isTraySupported({ env: process.env, logError });
  createMainWindow();
  if (useLauncherTray) setupLauncherBridge();
  createTray();

  screen.on('display-removed', ensureAnchorOnScreen);
  screen.on('display-metrics-changed', ensureAnchorOnScreen);

  registerGlobalShortcuts();

  if (migratedFromLegacy) cleanupLegacyAutoStart();
  if (store.getConfig().autoStart) applyAutoStart(true);

  if (isTestMode) {
    global.__daTest = {
      showMainWindow,
      hideMainWindow,
      clearConversation,
      getState: () => buildAppState(),
      getWindow: () => mainWindow,
      getAnchor: () => ({ ...anchor }),
      toggleMainWindowFromShortcut,
      getShortcuts: () => ({
        primary: globalShortcut.isRegistered(TOGGLE_SHORTCUTS.primary),
        alias: globalShortcut.isRegistered(TOGGLE_SHORTCUTS.alias),
      }),
      getAutomationCalls: () => (lastAutomationExecutor && Array.isArray(lastAutomationExecutor.mockCalls)
        ? JSON.parse(JSON.stringify(lastAutomationExecutor.mockCalls))
        : []),
      setConfigFlag: (key, value) => applyConfigFlag(key, value),
    };
  }

  app.on('activate', () => showMainWindow());
}

app.on('before-quit', () => {
  isQuitting = true;
  if (activeJob) abortJob(activeJob);
  if (webAccount) {
    try { webAccount.dispose(); } catch (_) { /* ignore */ }
  }
});

app.on('will-quit', () => {
  try { globalShortcut.unregisterAll(); } catch (_) { /* ignore */ }
  if (webQuota) {
    try { webQuota.stop().catch(() => {}); } catch (_) { /* ignore */ }
  }
});

app.on('window-all-closed', () => {
  // The assistant is a tray-resident app: keep running even if all windows are closed.
  if (process.platform !== 'win32' && process.platform !== 'linux' && isQuitting) app.quit();
});

process.on('uncaughtException', (err) => logError('uncaughtException', err));
process.on('unhandledRejection', (err) => logError('unhandledRejection', err));
