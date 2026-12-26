'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const {
  PROVIDER_CATALOG, PROVIDER_MAP, LOCAL_DEFAULT_OPTIONS, normalizeLocalOptions, validateLocalOptions,
  THINKING_MAP, PERMISSION_MAP, SYSTEM_PROMPT, LEGACY_SYSTEM_PROMPTS,
} = require('./catalog');
const {
  WEB_VENDORS, WEB_VENDOR_MAP, getDefaultWebModel, isWebModelForVendor,
} = require('./web-catalog');

const MAX_MESSAGES = 40;
const THEME_IDS = new Set(['cmd', 'dos']);
// DeepSeek 已下线的旧模型别名（deepseek-chat / deepseek-reasoner 于 2026-07-24 停止使用），升级后统一指向当前的 deepseek-flash。
const DEEPSEEK_LEGACY_MODELS = new Set([
  'deepseek-chat',
  'deepseek-reasoner',
  'deepseek-v4-flash',
  'deepseek-v4-flash-vision-exp',
]);

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  }
}

function existingDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch (_) { return false; }
}

function emptyWebAccounts() {
  return Object.fromEntries(WEB_VENDORS.map((vendor) => [vendor.id, { authEnc: '' }]));
}

function createDefaultConfig() {
  const providers = {};
  for (const item of PROVIDER_CATALOG) {
    const provider = {
      baseUrl: (item.defaults && item.defaults.baseUrl) || '',
      model: (item.defaults && item.defaults.model) || '',
      apiKeyEnc: '',
      thinking: 'medium',
    };
    if (item.kind !== 'web') provider.systemPrompt = SYSTEM_PROMPT;
    if (item.kind === 'local') provider.localOptions = { ...LOCAL_DEFAULT_OPTIONS };
    if (item.kind === 'web') {
      provider.webProvider = 'deepseek';
      provider.webAuthEnc = '';
      provider.webAccounts = emptyWebAccounts();
    }
    providers[item.id] = provider;
  }
  return {
    version: 5,
    provider: 'deepseek',
    thinking: 'medium',
    systemPrompt: SYSTEM_PROMPT,
    permissionMode: 'full',
    allowedDirectory: '',
    theme: 'cmd',
    alwaysOnTop: true,
    autoStart: false,
    // 默认关闭：平时不读取屏幕，只在用户明确要求看屏幕/页面/桌面时读取。
    screenContext: false,
    computerControl: true,
    anchor: null,
    providers,
  };
}

function isValidHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function normalizeDeepSeekSession(value) {
  if (!value || typeof value !== 'object') return null;
  const sessionId = typeof value.sessionId === 'string' ? value.sessionId.trim() : '';
  const parent = value.parentMessageId;
  const parentValid = (typeof parent === 'number' && Number.isFinite(parent))
    || (typeof parent === 'string' && Boolean(parent.trim()));
  const nextHistoryCount = Number(value.nextHistoryCount);
  if (!sessionId || !parentValid || !Number.isInteger(nextHistoryCount) || nextHistoryCount <= 0) return null;
  return {
    sessionId,
    parentMessageId: typeof parent === 'string' ? parent.trim() : parent,
    nextHistoryCount,
  };
}

class Store {
  constructor({ dataDir, crypto }) {
    this.dataDir = dataDir;
    this.crypto = crypto;
    this.configPath = path.join(dataDir, 'config.json');
    this.conversationPath = path.join(dataDir, 'conversation.json');
    this.config = null;
    this.conversation = { messages: [], deepseekSession: null };
    this.corruptBackups = [];
  }

  init() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.config = this._loadConfig();
    // 把旧版本默认提示词、旧工作区/权限迁移结果落盘，避免每次启动重复迁移。
    this.saveConfig();
    this._loadConversation();
    return this;
  }

  _readJson(filePath) {
    if (!fs.existsSync(filePath)) return null;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw.trim()) return null;
      return JSON.parse(raw);
    } catch (err) {
      const backup = `${filePath}.corrupt-${Date.now()}`;
      try { fs.renameSync(filePath, backup); this.corruptBackups.push(backup); } catch (_) { /* ignore */ }
      return null;
    }
  }

  _normalizeConfig(loaded) {
    const def = createDefaultConfig();
    const src = loaded && typeof loaded === 'object' ? loaded : {};
    const loadedVersion = Number(src.version) || 0;
    const out = { ...def, ...src };
    const loadedProviders = src.providers && typeof src.providers === 'object' ? src.providers : {};

    // 旧版本（DeepSeek Harness 或已下线的 AI 来源）统一迁移到 DeepSeek 官方直连；
    // 仍在目录中的来源（如 zhipu / kimi / openai / qwen）保留已保存的 baseUrl、model 与 Key。
    if (!PROVIDER_MAP[out.provider]) out.provider = 'deepseek';
    // v4：旧的独立 llama.cpp 本地来源并入“本地模型”，部署渠道默认 llama.cpp。
    if (src.provider === 'llamacpp') out.provider = 'local';
    if (out.provider === 'llamacpp') out.provider = 'local';
    out.version = 5;
    const legacyThinking = THINKING_MAP[src.thinking] ? src.thinking : 'medium';
    let legacyPrompt = typeof src.systemPrompt === 'string' && src.systemPrompt.trim()
      ? src.systemPrompt.replace(/\r\n/g, '\n').trim()
      : SYSTEM_PROMPT;
    if (LEGACY_SYSTEM_PROMPTS.includes(legacyPrompt)) legacyPrompt = SYSTEM_PROMPT;
    if (legacyPrompt.length > 8000) legacyPrompt = legacyPrompt.slice(0, 8000);
    out.thinking = legacyThinking;
    out.systemPrompt = legacyPrompt;
    out.alwaysOnTop = out.alwaysOnTop !== false;
    out.autoStart = out.autoStart === true;
    out.theme = THEME_IDS.has(src.theme) ? src.theme : 'cmd';
    // v3 之前“感知当前窗口”默认开启；升级到 v3 时统一改成默认关闭（按需读取），
    // 之后用户在设置里手动开启才会逐条自动读取。
    out.screenContext = loadedVersion >= 3 ? src.screenContext === true : false;
    out.computerControl = out.computerControl !== false;
    out.anchor = out.anchor && typeof out.anchor === 'object' ? {
      x: Number.isFinite(Number(out.anchor.x)) ? Math.round(Number(out.anchor.x)) : null,
      bottom: Number.isFinite(Number(out.anchor.bottom)) ? Math.round(Number(out.anchor.bottom)) : null,
    } : null;
    if (out.anchor && (out.anchor.x === null || out.anchor.bottom === null)) out.anchor = null;

    out.providers = {};
    for (const item of PROVIDER_CATALOG) {
      const sourceProvider = item.id === 'local'
        ? (loadedProviders.local || loadedProviders.llamacpp || {})
        : loadedProviders[item.id];
      const saved = sourceProvider && typeof sourceProvider === 'object' ? sourceProvider : {};
      let model = typeof saved.model === 'string' ? saved.model.trim() : '';
      if (item.id === 'deepseek' && DEEPSEEK_LEGACY_MODELS.has(model)) model = item.defaults.model;
      if (!model) model = (item.defaults && item.defaults.model) || '';
      const nextProvider = {
        baseUrl: typeof saved.baseUrl === 'string' ? saved.baseUrl.trim() : ((item.defaults && item.defaults.baseUrl) || ''),
        model,
        apiKeyEnc: typeof saved.apiKeyEnc === 'string' ? saved.apiKeyEnc : '',
        thinking: THINKING_MAP[saved.thinking] ? saved.thinking : legacyThinking,
      };
      if (item.kind !== 'web') {
        let prompt = typeof saved.systemPrompt === 'string' && saved.systemPrompt.trim()
          ? saved.systemPrompt.replace(/\r\n/g, '\n').trim()
          : legacyPrompt;
        if (LEGACY_SYSTEM_PROMPTS.includes(prompt)) prompt = SYSTEM_PROMPT;
        if (prompt.length > 8000) prompt = prompt.slice(0, 8000);
        nextProvider.systemPrompt = prompt || SYSTEM_PROMPT;
      }
      if (item.id === 'local') nextProvider.localOptions = normalizeLocalOptions(saved.localOptions);
      if (item.kind === 'web') {
        const vendorId = WEB_VENDOR_MAP[saved.webProvider] ? saved.webProvider : 'deepseek';
        if (!isWebModelForVendor(vendorId, nextProvider.model)) nextProvider.model = getDefaultWebModel(vendorId);
        const savedAccounts = saved.webAccounts && typeof saved.webAccounts === 'object' ? saved.webAccounts : {};
        const accounts = emptyWebAccounts();
        for (const vendor of WEB_VENDORS) {
          const account = savedAccounts[vendor.id];
          if (account && typeof account.authEnc === 'string') accounts[vendor.id].authEnc = account.authEnc;
        }
        if (!accounts.deepseek.authEnc && typeof saved.webAuthEnc === 'string' && saved.webAuthEnc) {
          accounts.deepseek.authEnc = saved.webAuthEnc;
        }
        nextProvider.webProvider = vendorId;
        nextProvider.webAccounts = accounts;
        nextProvider.webAuthEnc = accounts.deepseek.authEnc;
      }
      out.providers[item.id] = nextProvider;
    }
    // 兼容旧字段：顶层 thinking / systemPrompt 始终跟随当前来源，真正生效值保存在各自来源里。
    const activeProvider = out.providers[out.provider];
    const activeItem = PROVIDER_MAP[out.provider];
    out.thinking = activeProvider.thinking || legacyThinking;
    out.systemPrompt = activeItem && activeItem.kind === 'web'
      ? SYSTEM_PROMPT
      : (activeProvider.systemPrompt || legacyPrompt);

    // v5：移除“常用文件夹/当前工作区”，改为权限模式。
    // 旧配置里若选中的是非“完全开放”的工作区目录，则迁移为“限制区域”并保留该目录。
    let permissionMode = PERMISSION_MAP[src.permissionMode] ? src.permissionMode : '';
    let allowedDirectory = typeof src.allowedDirectory === 'string' ? src.allowedDirectory.trim() : '';
    if (!permissionMode) {
      const oldList = Array.isArray(src.workspaces) ? src.workspaces : [];
      const activeId = typeof src.activeWorkspaceId === 'string' ? src.activeWorkspaceId.trim() : '';
      const active = oldList.find((w) => w && w.id === activeId && w.id !== 'ws_open'
        && typeof w.path === 'string' && w.path.trim() && w.path.trim() !== '*');
      if (active) {
        permissionMode = 'restricted';
        allowedDirectory = active.path.trim();
      } else {
        permissionMode = 'full';
      }
    }
    out.permissionMode = permissionMode;
    out.allowedDirectory = allowedDirectory;
    delete out.workspaces;
    delete out.activeWorkspaceId;
    return out;
  }

  _loadConfig() {
    const loaded = this._readJson(this.configPath);
    return this._normalizeConfig(loaded);
  }

  _loadConversation() {
    const loaded = this._readJson(this.conversationPath);
    let messages = Array.isArray(loaded && loaded.messages) ? loaded.messages : [];
    let changed = false;
    messages = messages
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.id === 'string')
      .map((m) => {
        const copy = { ...m, text: typeof m.text === 'string' ? m.text : '' };
        if (copy.status === 'pending') {
          copy.status = 'error';
          copy.error = '程序上次退出时任务尚未完成，本次任务已中断。';
          changed = true;
        }
        return copy;
      })
      .slice(-MAX_MESSAGES);
    const deepseekSession = normalizeDeepSeekSession(loaded && loaded.deepseekSession);
    this.conversation = { messages, deepseekSession };
    if (changed) this.saveConversation();
  }

  saveConfig() {
    atomicWriteJson(this.configPath, this.config);
  }

  saveConversation() {
    this.conversation.messages = this.conversation.messages.slice(-MAX_MESSAGES);
    atomicWriteJson(this.conversationPath, {
      version: 2,
      messages: this.conversation.messages,
      deepseekSession: this.conversation.deepseekSession || null,
    });
  }

  getConfig() {
    return this.config;
  }

  getConversation() {
    return this.conversation;
  }

  getApiKey(providerId) {
    const p = this.config.providers[providerId];
    if (!p || !p.apiKeyEnc) return '';
    try {
      return this.crypto.decrypt(p.apiKeyEnc) || '';
    } catch (err) {
      return '';
    }
  }

  _webAccount(vendorId) {
    const p = this.config.providers.web;
    if (!p.webAccounts || typeof p.webAccounts !== 'object') p.webAccounts = emptyWebAccounts();
    const id = WEB_VENDOR_MAP[vendorId] ? vendorId : 'deepseek';
    if (!p.webAccounts[id] || typeof p.webAccounts[id] !== 'object') p.webAccounts[id] = { authEnc: '' };
    return p.webAccounts[id];
  }

  hasWebAuth(vendorId = 'deepseek') {
    return Boolean(this._webAccount(vendorId).authEnc);
  }

  getWebAuthToken(vendorId = 'deepseek') {
    const account = this._webAccount(vendorId);
    if (!account.authEnc) return '';
    try {
      return this.crypto.decrypt(account.authEnc) || '';
    } catch (_) {
      return '';
    }
  }

  /** 保存指定网页服务的登录会话（仅密文落盘）。返回令牌是否发生变化。 */
  setWebAuthToken(vendorOrToken, maybeToken) {
    const hasVendor = typeof maybeToken === 'string';
    const vendorId = hasVendor && WEB_VENDOR_MAP[vendorOrToken] ? vendorOrToken : 'deepseek';
    const token = hasVendor ? maybeToken : vendorOrToken;
    const plain = String(token || '').trim();
    if (!plain) return this.clearWebAuth(vendorId);
    const p = this.config.providers.web;
    const account = this._webAccount(vendorId);
    if (account.authEnc && this.getWebAuthToken(vendorId) === plain) return false;
    account.authEnc = this.crypto.encrypt(plain);
    if (vendorId === 'deepseek') p.webAuthEnc = account.authEnc; // 兼容旧版读取 webAuthEnc 的构建。
    this.saveConfig();
    return true;
  }

  clearWebAuth(vendorId = 'deepseek') {
    const p = this.config.providers.web;
    const id = WEB_VENDOR_MAP[vendorId] ? vendorId : 'deepseek';
    const account = this._webAccount(id);
    let changed = false;
    if (account.authEnc) { account.authEnc = ''; changed = true; }
    if (id === 'deepseek' && p.webAuthEnc) { p.webAuthEnc = ''; changed = true; }
    if (changed) this.saveConfig();
    return changed;
  }

  /** 回环反代每次启动端口可能不同；只保存地址，桥接密钥仅留在内存。 */
  setWebProxyBaseUrl(baseUrl) {
    const p = this.config.providers.web;
    if (!p || typeof baseUrl !== 'string' || !baseUrl) return;
    if (p.baseUrl === baseUrl) return;
    p.baseUrl = baseUrl;
    this.saveConfig();
  }

  encryptKey(plain) {
    return this.crypto.encrypt(plain);
  }

  getSafeSettings() {
    const providers = {};
    for (const item of PROVIDER_CATALOG) {
      const p = this.config.providers[item.id];
      providers[item.id] = {
        baseUrl: p.baseUrl,
        model: p.model,
        hasKey: Boolean(p.apiKeyEnc),
        thinking: p.thinking || 'medium',
      };
      if (item.kind !== 'web') providers[item.id].systemPrompt = p.systemPrompt || SYSTEM_PROMPT;
      if (item.kind === 'local') providers[item.id].localOptions = normalizeLocalOptions(p.localOptions);
      if (item.kind === 'web') {
        providers[item.id].hasKey = false;
        const activeVendor = WEB_VENDOR_MAP[p.webProvider] ? p.webProvider : 'deepseek';
        const accounts = {};
        for (const vendor of WEB_VENDORS) {
          const account = p.webAccounts && p.webAccounts[vendor.id] ? p.webAccounts[vendor.id] : null;
          accounts[vendor.id] = { loggedIn: Boolean(account && account.authEnc) };
        }
        providers[item.id].webProvider = activeVendor;
        providers[item.id].web = {
          loggedIn: accounts[activeVendor].loggedIn,
          provider: activeVendor,
          accounts,
        };
      }
    }
    const activeProvider = this.config.providers[this.config.provider] || {};
    const activeItem = PROVIDER_MAP[this.config.provider];
    return {
      version: 5,
      provider: this.config.provider,
      thinking: activeProvider.thinking || this.config.thinking || 'medium',
      systemPrompt: activeItem && activeItem.kind === 'web'
        ? SYSTEM_PROMPT
        : (activeProvider.systemPrompt || this.config.systemPrompt || SYSTEM_PROMPT),
      defaultSystemPrompt: SYSTEM_PROMPT,
      permissionMode: this.config.permissionMode,
      allowedDirectory: this.config.allowedDirectory || '',
      theme: THEME_IDS.has(this.config.theme) ? this.config.theme : 'cmd',
      alwaysOnTop: this.config.alwaysOnTop,
      autoStart: this.config.autoStart,
      screenContext: this.config.screenContext === true,
      computerControl: this.config.computerControl !== false,
      providers,
    };
  }

  /**
   * Applies settings from the settings window. API keys are write-only:
   * plaintext keys are never returned to any renderer.
   */
  updateSettings(draft) {
    if (!draft || typeof draft !== 'object') return { ok: false, error: '设置内容无效。' };
    const next = JSON.parse(JSON.stringify(this.config));

    if (draft.provider !== undefined) {
      if (!PROVIDER_MAP[draft.provider]) return { ok: false, error: '未知的 AI 来源。' };
      next.provider = draft.provider;
    }
    // 兼容旧调用：顶层 thinking / systemPrompt 仅作用于当前选中的非网页来源；
    // 正常设置页会为每个 AI 来源分别提交 providers[id].thinking / systemPrompt。
    let topThinking;
    let topPrompt;
    if (draft.thinking !== undefined) {
      if (!THINKING_MAP[draft.thinking]) return { ok: false, error: '未知的思考强度。' };
      topThinking = draft.thinking;
    }
    if (draft.systemPrompt !== undefined) {
      if (typeof draft.systemPrompt !== 'string') return { ok: false, error: '系统提示词内容无效。' };
      const prompt = draft.systemPrompt.replace(/\r\n/g, '\n').trim();
      if (prompt.length > 8000) return { ok: false, error: '系统提示词过长，请控制在 8000 字以内。' };
      topPrompt = prompt || SYSTEM_PROMPT;
    }
    if (draft.theme !== undefined) {
      if (!THEME_IDS.has(draft.theme)) return { ok: false, error: '未知的外观主题。' };
      next.theme = draft.theme;
    }
    if (typeof draft.alwaysOnTop === 'boolean') next.alwaysOnTop = draft.alwaysOnTop;
    if (typeof draft.autoStart === 'boolean') next.autoStart = draft.autoStart;
    if (typeof draft.screenContext === 'boolean') next.screenContext = draft.screenContext;
    if (typeof draft.computerControl === 'boolean') next.computerControl = draft.computerControl;

    if (draft.permissionMode !== undefined) {
      if (!PERMISSION_MAP[draft.permissionMode]) return { ok: false, error: '未知的权限选项。' };
      next.permissionMode = draft.permissionMode;
    }
    if (draft.allowedDirectory !== undefined) {
      if (typeof draft.allowedDirectory !== 'string') return { ok: false, error: '限制区域路径无效。' };
      next.allowedDirectory = draft.allowedDirectory.trim();
    }
    if (next.permissionMode === 'restricted') {
      if (!next.allowedDirectory) return { ok: false, error: '选择“限制区域”时需要先指定一个文件夹。' };
      if (!existingDir(next.allowedDirectory)) return { ok: false, error: `限制区域的文件夹不存在：${next.allowedDirectory}` };
    }

    const incomingProviders = draft.providers && typeof draft.providers === 'object' ? draft.providers : {};
    for (const item of PROVIDER_CATALOG) {
      const src = incomingProviders[item.id];
      const hasSrc = src && typeof src === 'object';
      const dst = next.providers[item.id];
      if (item.kind === 'web') {
        if (hasSrc) {
          // 网页额度的地址由本机反代管理，登录令牌只走 setWebAuthToken，不接受渲染器覆盖。
          if (typeof src.webProvider === 'string') {
            if (!WEB_VENDOR_MAP[src.webProvider]) return { ok: false, error: '未知的网页账号服务。' };
            dst.webProvider = src.webProvider;
          }
          if (typeof src.model === 'string') dst.model = src.model.trim();
        }
        if (item.id === next.provider && topThinking !== undefined) dst.thinking = topThinking;
        continue;
      }
      if (hasSrc) {
        if (typeof src.baseUrl === 'string') {
          const baseUrl = src.baseUrl.trim().replace(/\/+$/, '');
          if (baseUrl && !isValidHttpUrl(baseUrl)) {
            return { ok: false, error: `${item.name} 的接口地址需要以 http:// 或 https:// 开头。` };
          }
          dst.baseUrl = baseUrl;
        }
        if (typeof src.model === 'string') dst.model = src.model.trim();
        if (item.kind === 'local' && src.localOptions !== undefined) {
          const localError = validateLocalOptions(src.localOptions);
          if (localError) return { ok: false, error: `本地模型：${localError}` };
          dst.localOptions = normalizeLocalOptions(src.localOptions);
        }
        if (typeof src.apiKey === 'string' && src.apiKey.trim()) {
          dst.apiKeyEnc = this.crypto.encrypt(src.apiKey.trim());
        } else if (src.clearKey === true) {
          dst.apiKeyEnc = '';
        }
      }
      const nextThinking = hasSrc && src.thinking !== undefined
        ? src.thinking
        : (item.id === next.provider ? topThinking : undefined);
      if (nextThinking !== undefined) {
        if (!THINKING_MAP[nextThinking]) return { ok: false, error: `${item.name} 的思考强度无效。` };
        dst.thinking = nextThinking;
      }
      const nextPrompt = hasSrc && src.systemPrompt !== undefined
        ? src.systemPrompt
        : (item.id === next.provider ? topPrompt : undefined);
      if (nextPrompt !== undefined) {
        if (typeof nextPrompt !== 'string') return { ok: false, error: `${item.name} 的系统提示词内容无效。` };
        const prompt = nextPrompt.replace(/\r\n/g, '\n').trim();
        if (prompt.length > 8000) return { ok: false, error: `${item.name} 的系统提示词过长，请控制在 8000 字以内。` };
        dst.systemPrompt = prompt || SYSTEM_PROMPT;
      }
    }
    const active = next.providers[next.provider];
    const activeMeta = PROVIDER_MAP[next.provider];
    next.thinking = active.thinking || 'medium';
    if (!activeMeta || activeMeta.kind !== 'web') next.systemPrompt = active.systemPrompt || SYSTEM_PROMPT;

    // Validate the currently selected provider so an unusable setup is not saved silently.
    const item = PROVIDER_MAP[next.provider];
    const p = next.providers[next.provider];
    if (item.kind === 'web') {
      const vendor = WEB_VENDOR_MAP[p.webProvider] || WEB_VENDOR_MAP.deepseek;
      if (!p.model || !isWebModelForVendor(vendor.id, p.model)) {
        return { ok: false, error: `请选择 ${vendor.name} 网页版支持的模型。` };
      }
      const account = p.webAccounts && p.webAccounts[vendor.id];
      if (!account || !account.authEnc) return { ok: false, error: `请先登录自己的 ${vendor.name} 网页账号，再保存并应用。` };
    } else {
      if (!p.baseUrl) return { ok: false, error: `请填写 ${item.name} 的接口地址。` };
      if (!p.model) return { ok: false, error: `请填写 ${item.name} 的模型名称，或点击“获取模型”选择。` };
      if (item.kind === 'api' && !item.keyOptional && !p.apiKeyEnc) {
        return { ok: false, error: `请填写 ${item.name} 的 API Key。` };
      }
    }

    this.config = next;
    this.saveConfig();
    return { ok: true, settings: this.getSafeSettings() };
  }

  /** Quick switches from the floating capsule: thinking, permission mode, current model. */
  updateQuickOptions(draft) {
    if (!draft || typeof draft !== 'object') return { ok: false, error: '选项无效。' };
    const next = JSON.parse(JSON.stringify(this.config));
    if (draft.thinking !== undefined) {
      if (!THINKING_MAP[draft.thinking]) return { ok: false, error: '未知的思考强度。' };
      next.providers[next.provider].thinking = draft.thinking;
      next.thinking = draft.thinking;
    }
    if (draft.permissionMode !== undefined) {
      const mode = String(draft.permissionMode || '').trim();
      if (!PERMISSION_MAP[mode]) return { ok: false, error: '未知的权限选项。' };
      if (mode === 'restricted') {
        if (!next.allowedDirectory) return { ok: false, error: '限制区域还没有选择文件夹，请先到设置中选择。' };
        if (!existingDir(next.allowedDirectory)) return { ok: false, error: `限制区域的文件夹不存在：${next.allowedDirectory}` };
      }
      next.permissionMode = mode;
    }
    if (draft.model !== undefined) {
      const model = String(draft.model || '').trim();
      if (!model) return { ok: false, error: '模型名称不能为空。' };
      if (model.length > 200) return { ok: false, error: '模型名称过长。' };
      next.providers[next.provider].model = model;
    }
    if (draft.computerControl !== undefined) {
      if (typeof draft.computerControl !== 'boolean') return { ok: false, error: '操作电脑开关无效。' };
      next.computerControl = draft.computerControl;
    }
    this.config = next;
    this.saveConfig();
    return { ok: true, settings: this.getSafeSettings() };
  }

  setFlag(key, value) {
    if (key !== 'alwaysOnTop' && key !== 'autoStart' && key !== 'computerControl') return false;
    this.config[key] = value === true;
    this.saveConfig();
    return true;
  }

  updateAnchor(anchor) {
    if (!anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.bottom)) return;
    this.config.anchor = { x: Math.round(anchor.x), bottom: Math.round(anchor.bottom) };
    this.saveConfig();
  }

  addMessages(...messages) {
    this.conversation.messages.push(...messages);
    if (this.conversation.messages.length > MAX_MESSAGES) {
      this.conversation.messages = this.conversation.messages.slice(-MAX_MESSAGES);
    }
    this.saveConversation();
  }

  getDeepSeekSession() {
    return this.conversation.deepseekSession || null;
  }

  setDeepSeekSession(session) {
    this.conversation.deepseekSession = normalizeDeepSeekSession(session);
    this.saveConversation();
    return this.conversation.deepseekSession;
  }

  clearConversation() {
    this.conversation.messages = [];
    this.conversation.deepseekSession = null;
    this.saveConversation();
  }

  static newId(prefix = 'm') {
    return `${prefix}_${randomUUID()}`;
  }
}

module.exports = { Store, createDefaultConfig, isValidHttpUrl };
