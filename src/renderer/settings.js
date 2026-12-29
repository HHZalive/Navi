(function () {
  'use strict';

  var api = window.desktopAPI;
  // Android WebView 桥（navi-bridge.js）在页面加载前设置；桌面版为 false，下面所有分支均不生效。
  var IS_ANDROID = Boolean(window.__NAVI_ANDROID__);

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  var state = {
    settings: null,
    catalog: [],
    localEngines: [],
    webVendors: [],
    thinkingOptions: [],
    permissionOptions: [],
    appInfo: null,
    currentProvider: 'deepseek',
    savedProvider: 'deepseek',
    savedWebVendor: 'deepseek',
    lastApiProvider: '',
    providerCategory: 'api',
    drafts: {},
    models: {},
    webAuth: { loggedIn: false, provider: 'deepseek', accounts: {} },
    permissionMode: 'full',
    allowedDirectory: '',
    testing: false,
    saving: false,
    loadingModels: false,
    modelMenuOpen: false,
    webLoginBusy: false,
    theme: 'cmd',
  };

  var THEME_IDS = { cmd: true, dos: true };

  function normalizeTheme(theme) {
    return THEME_IDS[theme] ? theme : 'cmd';
  }

  function applyTheme(theme) {
    var id = normalizeTheme(theme);
    document.documentElement.setAttribute('data-theme', id);
  }

  function renderThemeOptions() {
    var grid = $('themeGrid');
    if (!grid) return;
    var cards = grid.querySelectorAll('.theme-card');
    for (var i = 0; i < cards.length; i += 1) {
      var active = cards[i].getAttribute('data-theme') === normalizeTheme(state.theme);
      cards[i].classList.toggle('active', active);
      cards[i].setAttribute('aria-checked', active ? 'true' : 'false');
    }
  }

  applyTheme('cmd');

  var FALLBACK_PERMISSIONS = [
    { id: 'full', label: '完全开放', description: '整台电脑：文件、屏幕与桌面操作。' },
    { id: 'restricted', label: '限制区域', description: '只读指定文件夹；不读屏、不操作电脑。' },
    { id: 'chat', label: '仅限聊天', description: '仅文字对话；不读文件、屏幕，不操作电脑。' },
  ];

  var els = {};

  function $(id) { return document.getElementById(id); }

  function catalogItem(id) {
    for (var i = 0; i < state.catalog.length; i += 1) {
      if (state.catalog[i].id === id) return state.catalog[i];
    }
    return state.catalog[0];
  }

  function currentItem() { return catalogItem(state.currentProvider); }
  function currentDraft() { return state.drafts[state.currentProvider]; }

  function webVendorById(id) {
    var list = state.webVendors || [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].id === id) return list[i];
    }
    return list[0] || { id: id || 'deepseek', name: 'DeepSeek', loginUrl: 'https://chat.deepseek.com/', models: [{ id: 'deepseek-web-default', label: 'DeepSeek 网页标准对话' }] };
  }

  function webProviderFromSettings(settings, providerId) {
    if (!settings || !settings.providers) return '';
    var p = settings.providers[providerId || 'web'];
    if (!p) return '';
    return p.webProvider || (p.web && p.web.provider) || '';
  }

  function currentWebVendor() {
    var d = currentDraft();
    return webVendorById(d && d.webProvider ? d.webProvider : 'deepseek');
  }

  function webVendorLoggedIn(vendorId) {
    var auth = state.webAuth || {};
    if (auth.accounts && auth.accounts[vendorId]) return Boolean(auth.accounts[vendorId].loggedIn);
    return auth.provider === vendorId && Boolean(auth.loggedIn);
  }

  function presetModelsFor(item, draft) {
    if (item && item.kind === 'web') {
      var vendor = webVendorById(draft && draft.webProvider ? draft.webProvider : 'deepseek');
      return (vendor.models || []).map(function (m) { return m.id; });
    }
    return Array.isArray(item && item.modelPresets) ? item.modelPresets : [];
  }

  function engineById(id) {
    for (var i = 0; i < state.localEngines.length; i += 1) {
      if (state.localEngines[i].id === id) return state.localEngines[i];
    }
    return state.localEngines[0] || { id: 'llamacpp', name: 'llama.cpp（llama-server）', defaultBaseUrl: 'http://127.0.0.1:8080/v1', defaultModel: 'local-model', hint: '', modelPlaceholder: '' };
  }

  function localDraftFromSettings(lo) {
    var src = lo && typeof lo === 'object' ? lo : {};
    return {
      engine: src.engine || 'llamacpp',
      contextLength: src.contextLength === undefined || src.contextLength === null ? '8192' : String(src.contextLength),
      maxTokens: src.maxTokens === undefined || src.maxTokens === null ? '0' : String(src.maxTokens),
      temperature: src.temperature === undefined || src.temperature === null ? '' : String(src.temperature),
      topP: src.topP === undefined || src.topP === null ? '' : String(src.topP),
      sendThinking: src.sendThinking !== false,
      extraBody: src.extraBody || '',
    };
  }

  function localOptionsPayload(lo) {
    var src = lo && typeof lo === 'object' ? lo : localDraftFromSettings();
    return {
      engine: src.engine || 'llamacpp',
      contextLength: String(src.contextLength == null ? '' : src.contextLength).trim() === '' ? 0 : Number(src.contextLength),
      maxTokens: String(src.maxTokens == null ? '' : src.maxTokens).trim() === '' ? 0 : Number(src.maxTokens),
      temperature: String(src.temperature == null ? '' : src.temperature).trim() === '' ? null : Number(src.temperature),
      topP: String(src.topP == null ? '' : src.topP).trim() === '' ? null : Number(src.topP),
      sendThinking: src.sendThinking !== false,
      extraBody: String(src.extraBody || '').trim(),
    };
  }

  function validateLocalDraft(lo) {
    var src = lo && typeof lo === 'object' ? lo : {};
    if (!src.engine || engineById(src.engine).id !== src.engine) return '请选择有效的本地部署渠道。';
    function checkInt(value, min, max, label) {
      var text = String(value == null ? '' : value).trim();
      if (text === '') return '';
      var n = Number(text);
      if (!isFinite(n) || Math.floor(n) !== n || n < min || n > max) return label + '需要是 ' + min + '–' + max + ' 之间的整数。';
      return '';
    }
    var err = checkInt(src.contextLength, 0, 1048576, '上下文长度');
    if (err) return err;
    err = checkInt(src.maxTokens, 0, 262144, '最大输出 tokens');
    if (err) return err;
    function checkNum(value, min, max, label) {
      var text = String(value == null ? '' : value).trim();
      if (text === '') return '';
      var n = Number(text);
      if (!isFinite(n) || n < min || n > max) return label + '需要是 ' + min + '–' + max + ' 之间的数字。';
      return '';
    }
    err = checkNum(src.temperature, 0, 2, '温度');
    if (err) return err;
    err = checkNum(src.topP, 0, 1, 'Top P');
    if (err) return err;
    var extra = String(src.extraBody || '').trim();
    if (extra) {
      try {
        var parsed = JSON.parse(extra);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return '自定义请求参数需要是一个 JSON 对象，例如 {"seed": 42}。';
        }
      } catch (_) {
        return '自定义请求参数不是合法的 JSON，请检查引号、逗号和括号。';
      }
    }
    return '';
  }

  function basename(p) {
    var s = String(p || '').replace(/[\\/]+$/, '');
    var idx = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
    return idx >= 0 ? s.slice(idx + 1) : s;
  }

  function setStatus(text, tone) {
    els.statusLine.textContent = text || '';
    els.statusLine.className = 'status-line' + (tone ? ' ' + tone : '');
  }

  function validateDraft(item, draft) {
    if (item.kind === 'web') {
      var vendor = webVendorById(draft.webProvider || 'deepseek');
      if (!webVendorLoggedIn(vendor.id)) return '请先登录 ' + webVendorName(vendor) + ' 账号。';
      if (!draft.model) return '请填写模型名称，或点击“获取模型”查看可用模型。';
      return '';
    }
    if (!draft.baseUrl) return '请填写接口地址 Base URL。';
    if (!/^https?:\/\/[^\s]+$/i.test(draft.baseUrl)) return '接口地址需要以 http:// 或 https:// 开头。';
    if (!draft.model) return '请填写模型名称，或点击“获取模型”选择。';
    if (item.kind === 'api' && !item.keyOptional && !draft.apiKey && (!draft.hasKey || draft.clearKey)) {
      return '请填写 ' + providerDisplayName(item) + ' 的 API Key。';
    }
    if (item.kind === 'local') {
      var localErr = validateLocalDraft(draft.localOptions);
      if (localErr) return localErr;
    }
    return '';
  }

  function markDirty() {
    setStatus('有未保存的修改，点击“保存并应用”生效。', '');
  }

  /* ------------------------------ Render: top ------------------------------ */

  var PROVIDER_NAMES = {
    deepseek: 'DeepSeek',
    zhipu: '智谱 GLM',
    kimi: 'Kimi',
    openai: 'GPT',
    gemini: 'Gemini',
    claude: 'Claude',
    qwen: '通义千问',
    minimax: 'MiniMax',
    custom: '自定义 API',
    local: '本地模型',
    web: '网页反代',
  };

  var PROVIDER_LOGOS = {
    deepseek: 'deepseek',
    zhipu: 'zhipu',
    kimi: 'kimi',
    openai: 'openai',
    gemini: 'gemini',
    claude: 'claude',
    qwen: 'qwen',
    minimax: 'minimax',
    custom: 'custom',
    local: 'local',
  };

  var WEB_VENDOR_META = {
    deepseek: { name: 'DeepSeek', logo: 'deepseek' },
    gpt: { name: 'ChatGPT', logo: 'openai' },
    claude: { name: 'Claude', logo: 'claude' },
    gemini: { name: 'Gemini', logo: 'gemini' },
  };

  var CATEGORY_LABELS = { api: 'API', local: '本地', web: '网页反代' };

  function categoryOf(item) {
    if (item && item.kind === 'local') return 'local';
    if (item && item.kind === 'web') return 'web';
    return 'api';
  }

  function currentCategory() {
    return state.providerCategory || 'api';
  }

  function providerDisplayName(item) {
    if (!item) return '';
    return PROVIDER_NAMES[item.id] || item.name;
  }

  function webVendorName(vendor) {
    if (!vendor) return '';
    var meta = WEB_VENDOR_META[vendor.id];
    if (meta) return meta.name;
    return String(vendor.name || '').replace(/（[^）]*）/g, '').replace(/\s*网页\s*/g, '').trim() || vendor.id;
  }

  function webVendorLogo(vendorId) {
    var meta = WEB_VENDOR_META[vendorId];
    return meta ? meta.logo : 'deepseek';
  }

  function activeProviderName() {
    var activeId = state.savedProvider || (state.settings && state.settings.provider) || 'deepseek';
    var item = catalogItem(activeId);
    if (item && item.kind === 'web') {
      return webVendorName(webVendorById(state.savedWebVendor || 'deepseek'));
    }
    return providerDisplayName(item);
  }

  function providerTileHtml(attrs, logo, name, selected, extraClass) {
    return '<button type="button" class="provider-tile' + (selected ? ' selected' : '') + (extraClass ? ' ' + extraClass : '') + '" ' + attrs + ' role="radio" aria-checked="' + (selected ? 'true' : 'false') + '">'
      + '<span class="tile-logo" data-logo="' + esc(logo) + '" aria-hidden="true"></span>'
      + '<span class="tile-copy"><span class="tile-name">' + esc(name) + '</span></span>'
      + '<span class="tile-meta"><span class="tile-check">✓</span></span>'
      + '</button>';
  }

  function renderProviderTabs() {
    if (!els.providerTabs) return;
    var tabs = els.providerTabs.querySelectorAll('.provider-tab');
    for (var i = 0; i < tabs.length; i += 1) {
      var active = tabs[i].getAttribute('data-category') === currentCategory();
      tabs[i].classList.toggle('active', active);
      tabs[i].setAttribute('aria-selected', active ? 'true' : 'false');
    }
  }

  function renderProviderGrid() {
    renderProviderTabs();
    var category = currentCategory();
    var html = '';
    if (category === 'web') {
      var vendors = state.webVendors && state.webVendors.length ? state.webVendors : [webVendorById('deepseek')];
      var draft = state.drafts.web || { webProvider: 'deepseek' };
      var activeVendor = draft.webProvider || 'deepseek';
      html = vendors.map(function (vendor) {
        var selected = state.currentProvider === 'web' && activeVendor === vendor.id;
        return providerTileHtml(
          'data-provider="web" data-web-vendor="' + esc(vendor.id) + '"',
          webVendorLogo(vendor.id),
          webVendorName(vendor),
          selected,
          ''
        );
      }).join('');
    } else {
      var items = state.catalog.filter(function (item) { return categoryOf(item) === category; });
      html = items.map(function (item) {
        var selected = item.id === state.currentProvider;
        var cls = item.kind === 'local' ? 'span-all' : '';
        return providerTileHtml(
          'data-provider="' + esc(item.id) + '"',
          PROVIDER_LOGOS[item.id] || 'custom',
          providerDisplayName(item),
          selected,
          cls
        );
      }).join('');
    }
    els.providerGrid.innerHTML = html;
  }

  function modelChoices() {
    var item = currentItem();
    var extra = state.models[item.id] || [];
    var presets = presetModelsFor(item, currentDraft());
    return presets.concat(extra).filter(function (v, i, arr) { return v && arr.indexOf(v) === i; }).slice(0, 200);
  }

  function closeModelMenu() {
    if (els.modelMenu) els.modelMenu.hidden = true;
    state.modelMenuOpen = false;
    if (els.modelToggleBtn) els.modelToggleBtn.setAttribute('aria-expanded', 'false');
    if (els.model) els.model.setAttribute('aria-expanded', 'false');
  }

  function renderModelList() {
    var item = currentItem();
    var extra = state.models[item.id] || [];
    var presets = presetModelsFor(item, currentDraft());
    var all = modelChoices();
    var current = els.model.value.trim();
    els.modelMenu.innerHTML = all.map(function (m) {
      var active = m === current;
      var tag = active ? '当前' : (extra.indexOf(m) >= 0 && presets.indexOf(m) < 0 ? '已获取' : '');
      return '<button type="button" class="model-option' + (active ? ' active' : '') + '" role="option" aria-selected="' + (active ? 'true' : 'false') + '" data-model="' + esc(m) + '">'
        + '<span class="model-name">' + esc(m) + '</span>'
        + (tag ? '<span class="model-tag">' + esc(tag) + '</span>' : '')
        + '</button>';
    }).join('');
    if (els.modelToggleBtn) els.modelToggleBtn.disabled = !all.length;
    if (state.modelMenuOpen && !all.length) closeModelMenu();
    if (extra.length) {
      els.modelHint.textContent = '已获取 ' + extra.length + ' 个模型，可展开选择或手动输入。';
    } else if (presets.length) {
      els.modelHint.textContent = '可手动输入，或点击“获取模型”。';
    } else {
      els.modelHint.textContent = '可手动输入，或点击“获取模型”。';
    }
    if (item.kind === 'web' && !extra.length) {
      els.modelHint.textContent = '默认 ' + presets[0] + '；仅文字与读图。';
    }
  }

  function scrollModelOption(option) {
    var menu = els.modelMenu;
    if (!menu || !option) return;
    var menuRect = menu.getBoundingClientRect();
    var optRect = option.getBoundingClientRect();
    if (optRect.top < menuRect.top) menu.scrollTop -= (menuRect.top - optRect.top) + 4;
    else if (optRect.bottom > menuRect.bottom) menu.scrollTop += (optRect.bottom - menuRect.bottom) + 4;
    menu.scrollLeft = 0;
    if (els.scrollArea) els.scrollArea.scrollLeft = 0;
  }

  function openModelMenu() {
    if (!els.modelMenu) return;
    if (!modelChoices().length) {
      closeModelMenu();
      return;
    }
    renderModelList();
    els.modelMenu.hidden = false;
    state.modelMenuOpen = true;
    els.modelToggleBtn.setAttribute('aria-expanded', 'true');
    els.model.setAttribute('aria-expanded', 'true');
    scrollModelOption(els.modelMenu.querySelector('.model-option.active'));
  }

  function toggleModelMenu() {
    if (state.modelMenuOpen) closeModelMenu();
    else openModelMenu();
  }

  function selectModel(value) {
    if (!value) return;
    currentDraft().model = value;
    els.model.value = value;
    closeModelMenu();
    markDirty();
  }

  function updateLocalContextHint(engine) {
    var id = engine ? engine.id : 'llamacpp';
    if (id === 'ollama') {
      els.localContextHint.textContent = '限制 Navi 保留的上下文长度；0 表示不限制。';
    } else if (id === 'llamacpp') {
      els.localContextHint.textContent = '应与 -c / --ctx-size 保持一致；0 表示不限制。';
    } else {
      els.localContextHint.textContent = '应与服务端上下文窗口保持一致；0 表示不限制。';
    }
  }

  function renderLocalForm(item, d) {
    var isLocal = item.kind === 'local';
    els.localPanel.hidden = !isLocal;
    els.localParamsPanel.hidden = !isLocal;
    if (!isLocal) return null;
    var lo = d.localOptions || localDraftFromSettings();
    d.localOptions = lo;
    els.localEngine.innerHTML = state.localEngines.map(function (engine) {
      return '<option value="' + esc(engine.id) + '">' + esc(engine.name) + '</option>';
    }).join('');
    var validIds = state.localEngines.map(function (engine) { return engine.id; });
    if (validIds.indexOf(lo.engine) < 0) lo.engine = validIds[0] || 'llamacpp';
    els.localEngine.value = lo.engine;
    var engine = engineById(lo.engine);
    els.localEngineHint.textContent = engine.hint || '';
    els.localContextLength.value = lo.contextLength;
    els.localMaxTokens.value = lo.maxTokens;
    els.localTemperature.value = lo.temperature;
    els.localTopP.value = lo.topP;
    els.localSendThinking.checked = lo.sendThinking !== false;
    els.localExtraBody.value = lo.extraBody || '';
    updateLocalContextHint(engine);
    return engine;
  }

  function renderWebPanel() {
    var vendor = currentWebVendor();
    var loggedIn = webVendorLoggedIn(vendor.id);
    els.webAccountTitle.textContent = webVendorName(vendor) + ' 网页反代';
    els.webStatusText.textContent = loggedIn ? '已登录 · 会话已加密保存' : '尚未登录';
    els.webStatusText.className = loggedIn ? 'online' : '';
    els.webStatusDot.className = 'web-dot' + (loggedIn ? ' online' : '');
    els.webLoginBtn.textContent = state.webLoginBusy
      ? '正在打开系统浏览器…'
      : (loggedIn ? '切换账号' : '系统浏览器登录');
    els.webLoginBtn.disabled = Boolean(state.webLoginBusy);
    els.webLogoutBtn.hidden = !loggedIn;
    els.webLogoutBtn.disabled = Boolean(state.webLoginBusy);
  }

  function ensureAndroidCleartextHint() {
    if (!IS_ANDROID || !els.baseUrl) return null;
    var hint = $('androidCleartextHint');
    if (!hint) {
      hint = document.createElement('div');
      hint.id = 'androidCleartextHint';
      hint.className = 'field-hint';
      hint.style.cssText = 'color:#d9a441;margin-top:6px;';
      hint.hidden = true;
      if (els.baseUrlField && els.baseUrlField.parentNode) {
        els.baseUrlField.parentNode.insertBefore(hint, els.baseUrlField.nextSibling);
      }
    }
    return hint;
  }

  function updateAndroidCleartextHint() {
    if (!IS_ANDROID) return;
    var hint = ensureAndroidCleartextHint();
    if (!hint) return;
    var isHttp = /^http:\/\//i.test(String(els.baseUrl ? els.baseUrl.value : '').trim());
    hint.hidden = !isHttp;
    hint.textContent = '明文 HTTP 仅允许本机或局域网地址（如 127.0.0.1、10.x、192.168.x、172.16–31.x、.local）；只应在可信局域网使用，公网地址必须用 https://。';
  }

  function setAndroidSwitchDesc(row, text) {
    if (!row || !row.querySelector) return;
    var small = row.querySelector('small');
    if (small) small.textContent = text;
  }

  // Android 端设置项映射：隐藏不可用的桌面项，改写为 Android 实际行为说明（桌面版直接返回，不改动 DOM）。
  function applyAndroidUi() {
    if (!IS_ANDROID) return;
    // Android 版只保留 API 来源，不显示“本地 / 网页反代”分类，也不提供访问权限档位与限制目录。
    if (els.providerTabs) els.providerTabs.hidden = true;
    if (els.permissionSection) els.permissionSection.hidden = true;
    state.providerCategory = 'api';
    if (els.thinkingHint) els.thinkingHint.textContent = '只对当前 API 来源生效。';
    if (els.quitBtn) els.quitBtn.title = '退出 Navi 并停止后台服务';
    [els.alwaysOnTop, els.autoStart].forEach(function (input) {
      if (!input) return;
      var row = input.closest ? input.closest('.switch-row') : null;
      if (!row) return;
      var prev = row.previousElementSibling;
      var next = row.nextElementSibling;
      if (prev && prev.classList && prev.classList.contains('divider')) prev.hidden = true;
      if (next && next.classList && next.classList.contains('divider')) next.hidden = true;
      row.hidden = true;
    });
    var behaviorSection = els.screenContext && els.screenContext.closest ? els.screenContext.closest('.section') : null;
    var behaviorHeading = behaviorSection && behaviorSection.querySelector ? behaviorSection.querySelector('.section-head h2') : null;
    if (behaviorHeading) behaviorHeading.textContent = '屏幕读取';
    var screenRow = els.screenContext && els.screenContext.closest ? els.screenContext.closest('.switch-row') : null;
    if (screenRow) {
      var screenStrong = screenRow.querySelector('strong');
      if (screenStrong) screenStrong.textContent = '自动读取屏幕';
    }
    setAndroidSwitchDesc(screenRow, '关闭时仅在消息明确要求查看屏幕时才读取；每次读取都会弹出系统录屏授权，只捕获主屏。');
    var controlRow = els.computerControl && els.computerControl.closest ? els.computerControl.closest('.switch-row') : null;
    var androidPanel = $('androidPanel');
    if (controlRow && androidPanel && controlRow.parentNode !== androidPanel) {
      // 操作手机只由“允许操作手机（实验功能）”开关决定，把它移入 Android 实验功能卡片。
      var strong = controlRow.querySelector('strong');
      if (strong) strong.textContent = '允许操作手机（实验功能）';
      setAndroidSwitchDesc(controlRow, '打开后可观察、点击、填写、滚动与打开应用；需同时开启下方无障碍服务。关闭后不声明任何界面操作工具。');
      var prev = controlRow.previousElementSibling;
      var next = controlRow.nextElementSibling;
      if (prev && prev.classList && prev.classList.contains('divider')) prev.hidden = true;
      if (next && next.classList && next.classList.contains('divider')) next.hidden = true;
      var divider = document.createElement('div');
      divider.className = 'divider';
      androidPanel.insertBefore(controlRow, androidPanel.firstChild);
      androidPanel.insertBefore(divider, controlRow.nextSibling);
    }
    if (androidPanel) androidPanel.hidden = false;
    renderAndroidPanel();
    updateAndroidCleartextHint();
  }

  function renderAndroidPanel() {
    if (!IS_ANDROID) return;
    var status = $('androidA11yStatus');
    if (!status) return;
    var android = state.appInfo && state.appInfo.android ? state.appInfo.android : null;
    if (!android) {
      status.textContent = '无法读取无障碍服务状态。';
      return;
    }
    status.textContent = android.accessibilityEnabled
      ? '无障碍服务：已开启。打开上方“允许操作手机（实验功能）”后，Navi 可观察、点击、填写、滚动与打开应用。'
      : '无障碍服务：未开启。请先打开系统无障碍设置开启“Navi 界面操作（实验）”，再打开上方“允许操作手机（实验功能）”。';
  }

  function renderSourceOptionSections(isWeb) {
    if (els.modelChatSection) els.modelChatSection.hidden = Boolean(isWeb);
    if (els.systemPromptSection) els.systemPromptSection.hidden = Boolean(isWeb);
  }

  function renderCurrentSourceOptions(item) {
    if (!item || item.kind === 'web') return;
    var d = currentDraft();
    if (!d) return;
    els.thinkingSelect.value = d.thinking || 'medium';
    els.systemPrompt.disabled = false;
    if (els.resetPromptBtn) els.resetPromptBtn.disabled = false;
    els.systemPrompt.value = d.systemPrompt != null
      ? d.systemPrompt
      : ((state.settings && state.settings.defaultSystemPrompt) || '');
    if (els.systemPromptHint) {
      els.systemPromptHint.textContent = IS_ANDROID
        ? '修改后点击“保存并应用”生效；Android 运行说明会自动追加在提示词后。'
        : '修改后点击“保存并应用”生效；权限范围会自动追加在提示词后。';
    }
  }

  function renderForm() {
    var item = currentItem();
    var d = currentDraft();
    var isWeb = item.kind === 'web';
    renderSourceOptionSections(isWeb);
    renderCurrentSourceOptions(item);
    var localEngine = renderLocalForm(item, d);
    els.webPanel.hidden = !isWeb;
    els.baseUrlField.hidden = isWeb;
    els.apiKeyField.hidden = isWeb;
    if (isWeb) renderWebPanel();
    els.selectedProviderName.textContent = '当前使用：' + activeProviderName();

    els.baseUrl.value = d.baseUrl || '';
    if (IS_ANDROID) updateAndroidCleartextHint();
    els.model.value = d.model || '';
    els.model.placeholder = item.kind === 'local' && localEngine && localEngine.modelPlaceholder
      ? localEngine.modelPlaceholder
      : (isWeb ? presetModelsFor(item, d)[0] || '模型名称' : '模型名称');
    els.apiKey.value = d.apiKey || '';
    els.apiKey.type = 'password';
    els.toggleKeyBtn.textContent = '显示';
    els.apiKey.placeholder = item.keyPlaceholder || (item.kind === 'api' ? 'sk-...' : '本地服务通常无需填写');
    els.apiKey.disabled = Boolean(d.clearKey);
    els.keySavedBadge.hidden = !d.hasKey;
    els.clearKeyRow.hidden = !d.hasKey;
    els.clearKey.checked = Boolean(d.clearKey);
    if (item.kind === 'local') {
      els.keyHint.textContent = '仅服务端启用鉴权时填写。';
    } else if (item.keyOptional) {
      els.keyHint.textContent = '需要鉴权时填写；加密保存在本机。';
    } else {
      els.keyHint.textContent = '加密保存在本机，仅发送到上面的接口地址。';
    }
    closeModelMenu();
    renderModelList();
  }

  function renderThinkingOptions() {
    var list = state.thinkingOptions || [];
    els.thinkingSelect.innerHTML = list.map(function (item) {
      return '<option value="' + esc(item.id) + '">' + esc(item.label) + (item.description ? ' — ' + esc(item.description) : '') + '</option>';
    }).join('');
    var d = currentDraft();
    els.thinkingSelect.value = (d && d.thinking) || (state.settings && state.settings.thinking) || 'medium';
  }

  function permissionList() {
    return Array.isArray(state.permissionOptions) && state.permissionOptions.length ? state.permissionOptions : FALLBACK_PERMISSIONS;
  }

  function renderPermissionOptions() {
    if (IS_ANDROID) return;
    var list = permissionList();
    var current = state.permissionMode || 'full';
    els.permissionGrid.innerHTML = list.map(function (item) {
      var active = item.id === current;
      return '<button type="button" class="perm-card' + (active ? ' active' : '') + '" data-permission="' + esc(item.id) + '" role="radio" aria-checked="' + (active ? 'true' : 'false') + '" title="' + esc(item.description || '') + '">'
        + '<strong>' + esc(item.label) + '</strong>'
        + '<small>' + esc(item.description || '') + '</small>'
        + '</button>';
    }).join('');
    var restricted = current === 'restricted';
    els.allowedDirField.hidden = !restricted;
    els.allowedDirectory.value = state.allowedDirectory || '';
    var full = current === 'full';
    els.screenContext.disabled = !full;
    els.computerControl.disabled = !full;
    var screenRow = els.screenContext.closest ? els.screenContext.closest('.switch-row') : null;
    var controlRow = els.computerControl.closest ? els.computerControl.closest('.switch-row') : null;
    if (screenRow) screenRow.classList.toggle('disabled', !full);
    if (controlRow) controlRow.classList.toggle('disabled', !full);
  }

  function validatePermissionDraft() {
    if (state.permissionMode === 'restricted' && !String(state.allowedDirectory || '').trim()) {
      return '选择“限制区域”时需要先指定一个文件夹。';
    }
    return '';
  }

  function captureForm() {
    if (!state.drafts[state.currentProvider]) return;
    var d = currentDraft();
    var item = currentItem();
    d.baseUrl = els.baseUrl.value.trim();
    d.model = els.model.value.trim();
    d.apiKey = els.apiKey.value.trim();
    d.clearKey = els.clearKey.checked;
    if (item.kind !== 'web') {
      d.thinking = els.thinkingSelect.value || d.thinking || 'medium';
      d.systemPrompt = els.systemPrompt.value;
    }
    if (item.kind === 'local') {
      var lo = d.localOptions || localDraftFromSettings();
      lo.engine = els.localEngine.value || lo.engine;
      lo.contextLength = els.localContextLength.value.trim();
      lo.maxTokens = els.localMaxTokens.value.trim();
      lo.temperature = els.localTemperature.value.trim();
      lo.topP = els.localTopP.value.trim();
      lo.sendThinking = els.localSendThinking.checked;
      lo.extraBody = els.localExtraBody.value;
      d.localOptions = lo;
    }
  }

  function renderAll() {
    renderProviderGrid();
    renderThinkingOptions();
    renderForm();
    renderThemeOptions();
    els.alwaysOnTop.checked = state.settings ? state.settings.alwaysOnTop !== false : true;
    els.screenContext.checked = state.settings ? state.settings.screenContext === true : false;
    els.computerControl.checked = state.settings ? state.settings.computerControl !== false : true;
    els.autoStart.checked = state.settings ? state.settings.autoStart === true : false;
    if (!IS_ANDROID) renderPermissionOptions();
    applyAndroidUi();
  }

  function applySettings(settings, opts) {
    opts = opts || {};
    state.settings = settings;
    state.currentProvider = settings.provider || 'deepseek';
    state.savedProvider = settings.provider || 'deepseek';
    state.savedWebVendor = webProviderFromSettings(settings, 'web') || 'deepseek';
    state.providerCategory = IS_ANDROID ? 'api' : categoryOf(catalogItem(state.currentProvider));
    if (state.providerCategory === 'api') {
      state.lastApiProvider = state.currentProvider;
    } else if (!state.lastApiProvider || categoryOf(catalogItem(state.lastApiProvider)) !== 'api') {
      state.lastApiProvider = categoryOf(catalogItem(state.savedProvider)) === 'api' ? state.savedProvider : 'deepseek';
    }
    state.drafts = {};
    for (var i = 0; i < state.catalog.length; i += 1) {
      var item = state.catalog[i];
      var p = (settings.providers && settings.providers[item.id]) || {};
      var fallbackPrompt = p.systemPrompt != null
        ? p.systemPrompt
        : (settings.systemPrompt || settings.defaultSystemPrompt || '');
      state.drafts[item.id] = {
        baseUrl: p.baseUrl || '',
        model: p.model || '',
        apiKey: '',
        hasKey: Boolean(p.hasKey),
        clearKey: false,
        thinking: p.thinking || settings.thinking || 'medium',
        systemPrompt: item.kind === 'web' ? '' : fallbackPrompt,
      };
      if (item.kind === 'local') state.drafts[item.id].localOptions = localDraftFromSettings(p.localOptions);
      if (item.kind === 'web') state.drafts[item.id].webProvider = webProviderFromSettings(settings, item.id) || 'deepseek';
    }
    state.webAuth = (settings.providers && settings.providers.web && settings.providers.web.web)
      || { loggedIn: false, provider: 'deepseek', accounts: {} };
    state.models = {};
    state.permissionMode = IS_ANDROID ? 'full' : (settings.permissionMode || 'full');
    state.allowedDirectory = IS_ANDROID || typeof settings.allowedDirectory !== 'string' ? '' : settings.allowedDirectory;
    state.theme = normalizeTheme(settings.theme);
    applyTheme(state.theme);
    renderAll();
    if (state.appInfo) {
      var notes = [];
      var sec = state.appInfo.security;
      if (sec && sec.weak && sec.message) notes.push('密钥保护：' + sec.message);
      var sc = state.appInfo.shortcuts;
      if (sc) {
        var bad = [];
        if (sc.primary && sc.primary.ok === false) bad.push(String(sc.primary.accelerator || '').replace(/CommandOrControl/g, 'Ctrl'));
        if (bad.length) notes.push('唤醒快捷键未生效（可能被占用）：' + bad.join('、'));
      }
      if (IS_ANDROID) {
        els.fineprint.textContent = state.appInfo.name + ' v' + state.appInfo.version
          + ' · Android 版'
          + (notes.length ? ' · ' + notes.join('；') : '');
      } else {
        els.fineprint.textContent = state.appInfo.name + ' v' + state.appInfo.version
          + ' · Esc 收起；Ctrl+Alt+Space 唤醒。'
          + (notes.length ? ' · ' + notes.join('；') : '');
      }
      els.fineprint.title = '数据保存在：' + state.appInfo.dataDir;
    }
  }

  /* -------------------------------- Actions -------------------------------- */

  function buildPayload() {
    captureForm();
    var providers = {};
    for (var i = 0; i < state.catalog.length; i += 1) {
      var id = state.catalog[i].id;
      var d = state.drafts[id];
      var out = { baseUrl: d.baseUrl, model: d.model, clearKey: Boolean(d.clearKey) };
      if (d.apiKey) out.apiKey = d.apiKey;
      if (state.catalog[i].kind !== 'web') {
        out.thinking = d.thinking || 'medium';
        out.systemPrompt = d.systemPrompt != null
          ? d.systemPrompt
          : ((state.settings && state.settings.defaultSystemPrompt) || '');
      }
      if (state.catalog[i].kind === 'local') out.localOptions = localOptionsPayload(d.localOptions);
      if (state.catalog[i].kind === 'web') out.webProvider = d.webProvider || 'deepseek';
      providers[id] = out;
    }
    var payload = {
      provider: state.currentProvider,
      theme: normalizeTheme(state.theme),
      screenContext: els.screenContext.checked,
      computerControl: els.computerControl.checked,
      providers: providers,
    };
    if (!IS_ANDROID) {
      payload.permissionMode = state.permissionMode || 'full';
      payload.allowedDirectory = String(state.allowedDirectory || '').trim();
      payload.alwaysOnTop = els.alwaysOnTop.checked;
      payload.autoStart = els.autoStart.checked;
    }
    return payload;
  }

  async function fetchModels() {
    if (state.loadingModels) return;
    captureForm();
    var item = currentItem();
    var d = currentDraft();
    if (item.kind === 'web') {
      var vendor = currentWebVendor();
      if (!webVendorLoggedIn(vendor.id)) return setStatus('请先登录 ' + webVendorName(vendor) + ' 账号，再获取模型列表。', 'error');
    } else if (!d.baseUrl) {
      return setStatus('请先填写接口地址 Base URL。', 'error');
    }
    if (item.kind === 'api' && !item.keyOptional && !d.apiKey && (!d.hasKey || d.clearKey)) {
      return setStatus('请先填写 API Key，再获取模型列表。', 'error');
    }
    state.loadingModels = true;
    els.fetchModelsBtn.disabled = true;
    els.fetchModelsBtn.textContent = '获取中…';
    setStatus('正在从 ' + providerDisplayName(item) + ' 获取模型列表…', 'busy');
    try {
      var res = await api.listModels({ provider: state.currentProvider, providers: { [state.currentProvider]: d } });
      if (!res || !res.ok) {
        setStatus((res && res.error) || '获取模型列表失败。', 'error');
        return;
      }
      state.models[item.id] = Array.isArray(res.models) ? res.models : [];
      renderModelList();
      if (state.models[item.id].length) {
        openModelMenu();
        setStatus('已获取 ' + state.models[item.id].length + ' 个模型，请在下方列表中选择。', 'ok');
      } else {
        setStatus('服务返回了空模型列表，请手动输入模型名称。', 'ok');
      }
    } catch (err) {
      setStatus('获取模型失败：' + (err && err.message ? err.message : '未知错误'), 'error');
    } finally {
      state.loadingModels = false;
      els.fetchModelsBtn.disabled = false;
      els.fetchModelsBtn.textContent = '获取模型';
    }
  }

  async function testConnection() {
    if (state.testing) return;
    captureForm();
    var item = currentItem();
    var d = currentDraft();
    var invalid = validateDraft(item, d);
    if (invalid) return setStatus(invalid, 'error');
    state.testing = true;
    els.testBtn.disabled = true;
    els.testBtn.textContent = '测试中…';
    var isWeb = item.kind === 'web';
    var targetVendor = isWeb ? currentWebVendor() : null;
    var testDraft = isWeb ? Object.assign({}, d, { webProvider: targetVendor.id }) : d;
    var targetName = isWeb ? webVendorName(targetVendor) + ' 网页账号额度' : providerDisplayName(item);
    setStatus('正在连接 ' + targetName + '…', 'busy');
    try {
      var testPayload = { provider: state.currentProvider, providers: { [state.currentProvider]: testDraft } };
      if (isWeb) testPayload.webProvider = targetVendor.id;
      var res = await api.testProvider(testPayload);
      if (res && res.ok) setStatus(res.message || '连接成功。', 'ok');
      else setStatus((res && res.message) || '连接失败。', 'error');
    } catch (err) {
      setStatus('连接测试失败：' + (err && err.message ? err.message : '未知错误'), 'error');
    } finally {
      state.testing = false;
      els.testBtn.disabled = false;
      els.testBtn.textContent = '测试连接';
    }
  }

  async function saveSettings() {
    if (state.saving) return;
    var payload = buildPayload();
    if (!IS_ANDROID) {
      var permissionError = validatePermissionDraft();
      if (permissionError) return setStatus(permissionError, 'error');
    }
    var item = catalogItem(payload.provider);
    var invalid = validateDraft(item, state.drafts[payload.provider]);
    if (invalid) return setStatus(invalid, 'error');
    state.saving = true;
    els.saveBtn.disabled = true;
    els.saveBtn.textContent = '保存中…';
    setStatus('正在保存设置…', 'busy');
    try {
      var res = await api.saveSettings(payload);
      if (!res || !res.ok) {
        setStatus((res && res.error) || '保存失败，请检查填写内容。', 'error');
        return;
      }
      applySettings(res.settings);
      setStatus('已保存并应用。', 'ok');
    } catch (err) {
      setStatus('保存失败：' + (err && err.message ? err.message : '未知错误'), 'error');
    } finally {
      state.saving = false;
      els.saveBtn.disabled = false;
      els.saveBtn.textContent = '保存并应用';
    }
  }

  async function browseAllowedDirectory() {
    var picked = await api.chooseDirectory(String(state.allowedDirectory || '').trim());
    if (!picked) return;
    state.allowedDirectory = picked;
    els.allowedDirectory.value = picked;
    markDirty();
  }

  async function loginWebAccount() {
    if (state.webLoginBusy) return;
    var vendor = currentWebVendor();
    state.webLoginBusy = true;
    if (state.currentProvider === 'web') renderWebPanel();
    setStatus('正在打开系统浏览器…', 'busy');
    try {
      var res = await api.webLogin(vendor.id);
      if (!res || !res.ok) {
        setStatus((res && res.error) || '无法打开系统浏览器。', 'error');
      } else if (res.existing) {
        setStatus(res.external
          ? '请在系统浏览器中完成登录，成功后会自动保存。'
          : '登录窗口已打开，登录成功后会自动保存。', '');
      } else if (res.external) {
        setStatus('已打开系统浏览器，请登录 ' + webVendorName(vendor) + ' 网页账号；成功后会自动保存。', '');
      } else {
        setStatus('请在弹出的窗口中登录 ' + webVendorName(vendor) + '；成功后会自动保存。', '');
      }
    } catch (err) {
      setStatus('打开系统浏览器失败：' + (err && err.message ? err.message : '未知错误'), 'error');
    } finally {
      state.webLoginBusy = false;
      if (state.currentProvider === 'web') renderWebPanel();
    }
  }

  async function logoutWebAccount() {
    if (state.webLoginBusy) return;
    var vendor = currentWebVendor();
    state.webLoginBusy = true;
    if (state.currentProvider === 'web') renderWebPanel();
    setStatus('正在退出 ' + webVendorName(vendor) + ' 账号并清除本机会话…', 'busy');
    try {
      var res = await api.webLogout(vendor.id);
      if (!res || !res.ok) {
        setStatus((res && res.error) || '退出网页账号失败。', 'error');
        return;
      }
      var accounts = Object.assign({}, state.webAuth && state.webAuth.accounts ? state.webAuth.accounts : {});
      accounts[vendor.id] = { loggedIn: false };
      state.webAuth = Object.assign({}, state.webAuth || {}, { loggedIn: false, provider: vendor.id, accounts: accounts });
      setStatus('已退出 ' + webVendorName(vendor) + ' 账号并清除本机会话。', 'ok');
    } catch (err) {
      setStatus('退出网页账号失败：' + (err && err.message ? err.message : '未知错误'), 'error');
    } finally {
      state.webLoginBusy = false;
      if (state.currentProvider === 'web') renderWebPanel();
    }
  }

  function bindUi() {
    if (els.providerTabs) {
      els.providerTabs.addEventListener('click', function (event) {
        if (IS_ANDROID) return;
        var tab = event.target.closest ? event.target.closest('[data-category]') : null;
        if (!tab) return;
        var category = tab.getAttribute('data-category');
        if (!CATEGORY_LABELS[category] || category === state.providerCategory) return;
        captureForm();
        state.providerCategory = category;
        if (category === 'local') {
          state.currentProvider = 'local';
        } else if (category === 'web') {
          var webDraft = state.drafts.web;
          if (!webDraft) {
            webDraft = state.drafts.web = { webProvider: state.savedWebVendor || 'deepseek', model: '' };
          }
          var vendor = webVendorById(webDraft.webProvider || state.savedWebVendor || 'deepseek');
          webDraft.webProvider = vendor.id;
          var vendorModels = (vendor.models || []).map(function (m) { return m.id; });
          if (!webDraft.model || vendorModels.indexOf(webDraft.model) < 0) webDraft.model = vendorModels[0] || '';
          state.currentProvider = 'web';
        } else if (categoryOf(catalogItem(state.currentProvider)) !== 'api') {
          var preferredApi = state.lastApiProvider && categoryOf(catalogItem(state.lastApiProvider)) === 'api'
            ? state.lastApiProvider
            : '';
          if (!preferredApi && categoryOf(catalogItem(state.savedProvider)) === 'api') preferredApi = state.savedProvider;
          if (!preferredApi) {
            var firstApi = state.catalog.filter(function (item) { return categoryOf(item) === 'api'; })[0];
            preferredApi = firstApi ? firstApi.id : 'deepseek';
          }
          state.currentProvider = preferredApi;
          state.lastApiProvider = preferredApi;
        }
        renderProviderGrid();
        renderForm();
        markDirty();
      });
    }

    els.providerGrid.addEventListener('click', function (event) {
      var tile = event.target.closest ? event.target.closest('[data-provider]') : null;
      if (!tile) return;
      var id = tile.getAttribute('data-provider');
      if (id === 'web') {
        var vendorId = tile.getAttribute('data-web-vendor') || 'deepseek';
        var draft = state.drafts.web;
        var prevVendor = draft.webProvider || 'deepseek';
        if (state.currentProvider === 'web' && prevVendor === vendorId) return;
        captureForm();
        var vendor = webVendorById(vendorId);
        var vendorModels = (vendor.models || []).map(function (m) { return m.id; });
        var changedVendor = prevVendor !== vendorId;
        draft.webProvider = vendorId;
        if (!draft.model || changedVendor || vendorModels.indexOf(draft.model) < 0) {
          draft.model = vendorModels[0] || '';
        }
        if (changedVendor) state.models.web = [];
        state.currentProvider = 'web';
        renderProviderGrid();
        renderForm();
        setStatus('已选择 ' + webVendorName(vendor) + '，登录后点击“保存并应用”。', '');
        markDirty();
        return;
      }
      if (id === state.currentProvider) return;
      captureForm();
      state.currentProvider = id;
      if (categoryOf(catalogItem(id)) === 'api') state.lastApiProvider = id;
      renderProviderGrid();
      renderForm();
      setStatus('已选择 ' + catalogItem(id).name + '，填写配置后点击“保存并应用”。', '');
    });

    els.localEngine.addEventListener('change', function () {
      var d = currentDraft();
      var lo = d.localOptions || localDraftFromSettings();
      var oldEngine = engineById(lo.engine);
      var newEngine = engineById(els.localEngine.value);
      lo.engine = newEngine.id;
      d.localOptions = lo;
      var knownDefaults = state.localEngines.map(function (engine) { return engine.defaultBaseUrl; }).filter(function (u) { return Boolean(u); });
      var curBase = els.baseUrl.value.trim();
      if (newEngine.defaultBaseUrl && (!curBase || knownDefaults.indexOf(curBase) >= 0)) {
        d.baseUrl = newEngine.defaultBaseUrl;
        els.baseUrl.value = newEngine.defaultBaseUrl;
      }
      var curModel = els.model.value.trim();
      if (!curModel || (oldEngine && oldEngine.defaultModel && curModel === oldEngine.defaultModel)) {
        d.model = newEngine.defaultModel || '';
        els.model.value = d.model;
      }
      state.models[state.currentProvider] = [];
      closeModelMenu();
      els.localEngineHint.textContent = newEngine.hint || '';
      els.model.placeholder = newEngine.modelPlaceholder || '模型名称';
      updateLocalContextHint(newEngine);
      renderModelList();
      markDirty();
    });

    function bindLocalInput(el, key, isCheckbox) {
      el.addEventListener(isCheckbox ? 'change' : 'input', function () {
        var d = currentDraft();
        var lo = d.localOptions || localDraftFromSettings();
        lo[key] = isCheckbox ? el.checked : el.value.trim();
        d.localOptions = lo;
        markDirty();
      });
    }
    bindLocalInput(els.localContextLength, 'contextLength', false);
    bindLocalInput(els.localMaxTokens, 'maxTokens', false);
    bindLocalInput(els.localTemperature, 'temperature', false);
    bindLocalInput(els.localTopP, 'topP', false);
    bindLocalInput(els.localExtraBody, 'extraBody', false);
    bindLocalInput(els.localSendThinking, 'sendThinking', true);

    els.baseUrl.addEventListener('input', function () { currentDraft().baseUrl = els.baseUrl.value.trim(); markDirty(); if (IS_ANDROID) updateAndroidCleartextHint(); });
    els.model.addEventListener('input', function () {
      currentDraft().model = els.model.value.trim();
      if (state.modelMenuOpen) closeModelMenu();
      markDirty();
    });
    els.model.addEventListener('focus', function () { if (!state.modelMenuOpen) openModelMenu(); });
    els.model.addEventListener('click', function () { if (!state.modelMenuOpen) openModelMenu(); });
    els.model.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (!state.modelMenuOpen) openModelMenu();
        var opts = els.modelMenu.querySelectorAll('.model-option');
        if (opts.length) {
          var activeOpt = els.modelMenu.querySelector('.model-option.active') || opts[0];
          activeOpt.focus();
        }
      } else if (event.key === 'Escape' && state.modelMenuOpen) {
        event.preventDefault();
        event.stopPropagation();
        closeModelMenu();
      }
    });
    els.modelToggleBtn.addEventListener('click', function (event) {
      event.preventDefault();
      toggleModelMenu();
    });
    els.modelMenu.addEventListener('click', function (event) {
      var opt = event.target.closest ? event.target.closest('.model-option') : null;
      if (!opt) return;
      selectModel(opt.getAttribute('data-model'));
    });
    els.modelMenu.addEventListener('keydown', function (event) {
      var opts = Array.prototype.slice.call(els.modelMenu.querySelectorAll('.model-option'));
      var idx = opts.indexOf(document.activeElement);
      if (event.key === 'ArrowDown' && opts.length) {
        event.preventDefault();
        (opts[idx + 1] || opts[0]).focus();
      } else if (event.key === 'ArrowUp' && opts.length) {
        event.preventDefault();
        (opts[idx - 1] || opts[opts.length - 1]).focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeModelMenu();
      } else if (event.key === 'Tab') {
        closeModelMenu();
      }
    });
    els.apiKey.addEventListener('input', function () { currentDraft().apiKey = els.apiKey.value.trim(); markDirty(); });
    els.toggleKeyBtn.addEventListener('click', function () {
      var showing = els.apiKey.type === 'text';
      els.apiKey.type = showing ? 'password' : 'text';
      els.toggleKeyBtn.textContent = showing ? '显示' : '隐藏';
    });
    els.clearKey.addEventListener('change', function () {
      var d = currentDraft();
      d.clearKey = els.clearKey.checked;
      if (d.clearKey) {
        d.apiKey = '';
        els.apiKey.value = '';
      }
      els.apiKey.disabled = d.clearKey;
      markDirty();
    });
    els.fetchModelsBtn.addEventListener('click', fetchModels);
    els.testBtn.addEventListener('click', testConnection);
    els.saveBtn.addEventListener('click', saveSettings);
    els.closeBtn.addEventListener('click', function () { api.closeSettings(); });
    var titleMarkClicks = 0;
    if (els.titleMark) {
      els.titleMark.addEventListener('click', function () {
        titleMarkClicks += 1;
        if (titleMarkClicks < 9) return;
        titleMarkClicks = 0;
        if (els.thanksOverlay) els.thanksOverlay.hidden = false;
        if (els.thanksCloseBtn) els.thanksCloseBtn.focus();
      });
    }
    if (els.thanksCloseBtn) {
      els.thanksCloseBtn.addEventListener('click', function () {
        if (els.thanksOverlay) els.thanksOverlay.hidden = true;
      });
    }
    if (els.thanksOverlay) {
      els.thanksOverlay.addEventListener('click', function (event) {
        if (event.target === els.thanksOverlay) els.thanksOverlay.hidden = true;
      });
    }
    els.webLoginBtn.addEventListener('click', loginWebAccount);
    els.webLogoutBtn.addEventListener('click', logoutWebAccount);
    els.quitBtn.addEventListener('click', function () {
      setStatus('正在退出 Navi…', 'busy');
      api.quitApp();
    });
    if (typeof api.onWebAuthChanged === 'function') {
      api.onWebAuthChanged(function (settings) {
        if (!settings || !settings.providers) return;
        var vendor = state.currentProvider === 'web' ? currentWebVendor() : null;
        var wasLoggedIn = vendor ? webVendorLoggedIn(vendor.id) : false;
        state.settings = settings;
        state.webAuth = (settings.providers.web && settings.providers.web.web) || { loggedIn: false, provider: 'deepseek', accounts: {} };
        if (state.currentProvider === 'web') {
          renderWebPanel();
          if (!wasLoggedIn && webVendorLoggedIn(vendor.id) && !state.saving) {
            setStatus(webVendorName(vendor) + ' 账号已登录，保存后生效。', 'ok');
          }
        }
      });
    }

    els.thinkingSelect.addEventListener('change', function () {
      var d = currentDraft();
      if (d && currentItem().kind !== 'web') d.thinking = els.thinkingSelect.value || 'medium';
      markDirty();
    });
    els.systemPrompt.addEventListener('input', function () {
      var d = currentDraft();
      if (d && currentItem().kind !== 'web') d.systemPrompt = els.systemPrompt.value;
      markDirty();
    });
    els.resetPromptBtn.addEventListener('click', function () {
      var d = currentDraft();
      var fallback = (state.settings && state.settings.defaultSystemPrompt) || '';
      if (d && currentItem().kind !== 'web') d.systemPrompt = fallback;
      els.systemPrompt.value = fallback;
      markDirty();
      els.systemPrompt.focus();
    });
    if (els.themeGrid) {
      els.themeGrid.addEventListener('click', function (event) {
        var card = event.target.closest ? event.target.closest('.theme-card') : null;
        if (!card) return;
        var id = card.getAttribute('data-theme');
        if (!THEME_IDS[id] || id === state.theme) return;
        state.theme = id;
        applyTheme(id);
        renderThemeOptions();
        markDirty();
      });
    }
    els.alwaysOnTop.addEventListener('change', markDirty);
    els.screenContext.addEventListener('change', markDirty);
    els.computerControl.addEventListener('change', markDirty);
    els.autoStart.addEventListener('change', markDirty);

    if (!IS_ANDROID) {
      els.permissionGrid.addEventListener('click', function (event) {
        var card = event.target.closest ? event.target.closest('[data-permission]') : null;
        if (!card) return;
        var id = card.getAttribute('data-permission');
        if (!id || id === state.permissionMode) return;
        state.allowedDirectory = els.allowedDirectory.value.trim();
        state.permissionMode = id;
        renderPermissionOptions();
        markDirty();
      });
      els.allowedDirectory.addEventListener('input', function () {
        state.allowedDirectory = els.allowedDirectory.value.trim();
        markDirty();
      });
      if (els.browseAllowedDirBtn) {
        els.browseAllowedDirBtn.addEventListener('click', browseAllowedDirectory);
      }
    }
    if (IS_ANDROID) {
      var a11yBtn = $('androidA11yBtn');
      if (a11yBtn) {
        a11yBtn.addEventListener('click', function () {
          if (typeof api.androidOpenAccessibilitySettings === 'function') api.androidOpenAccessibilitySettings();
        });
      }
      // 从系统无障碍设置返回时刷新“是否已开启”的状态。
      document.addEventListener('navi:resumed', function () {
        if (typeof api.getState !== 'function') return;
        api.getState().then(function (st) {
          if (st && st.appInfo) {
            state.appInfo = st.appInfo;
            renderAndroidPanel();
          }
        }).catch(function () { /* ignore */ });
      });
    }

    document.addEventListener('pointerdown', function (event) {
      if (!state.modelMenuOpen) return;
      if ((els.modelCombo && els.modelCombo.contains(event.target)) || els.modelMenu.contains(event.target)) return;
      closeModelMenu();
    });

    window.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !event.isComposing) {
        if (els.thanksOverlay && !els.thanksOverlay.hidden) {
          event.preventDefault();
          els.thanksOverlay.hidden = true;
          return;
        }
        if (state.modelMenuOpen) {
          event.preventDefault();
          closeModelMenu();
          return;
        }
        event.preventDefault();
        api.closeSettings();
      }
    });
  }

  async function init() {
    els.providerTabs = $('providerTabs');
    els.providerGrid = $('providerGrid');
    els.selectedProviderName = $('selectedProviderName');
    els.apiPanel = $('apiPanel');
    els.localPanel = $('localPanel');
    els.localParamsPanel = $('localParamsPanel');
    els.localEngine = $('localEngine');
    els.localEngineHint = $('localEngineHint');
    els.localContextLength = $('localContextLength');
    els.localMaxTokens = $('localMaxTokens');
    els.localTemperature = $('localTemperature');
    els.localTopP = $('localTopP');
    els.localSendThinking = $('localSendThinking');
    els.localExtraBody = $('localExtraBody');
    els.localContextHint = $('localContextHint');
    els.webPanel = $('webPanel');
    els.webAccountTitle = $('webAccountTitle');
    els.webStatusText = $('webStatusText');
    els.webStatusDot = $('webStatusDot');
    els.webLoginBtn = $('webLoginBtn');
    els.webLogoutBtn = $('webLogoutBtn');
    els.baseUrlField = $('baseUrlField');
    els.baseUrl = $('baseUrl');
    els.model = $('model');
    els.modelCombo = $('modelCombo');
    els.modelToggleBtn = $('modelToggleBtn');
    els.modelMenu = $('modelMenu');
    els.modelHint = $('modelHint');
    els.fetchModelsBtn = $('fetchModelsBtn');
    els.apiKeyField = $('apiKeyField');
    els.apiKey = $('apiKey');
    els.keySavedBadge = $('keySavedBadge');
    els.toggleKeyBtn = $('toggleKeyBtn');
    els.keyHint = $('keyHint');
    els.clearKeyRow = $('clearKeyRow');
    els.clearKey = $('clearKey');
    els.thinkingSelect = $('thinkingSelect');
    els.thinkingHint = $('thinkingHint');
    els.modelChatSection = $('modelChatSection');
    els.permissionSection = $('permissionSection');
    els.systemPromptSection = $('systemPromptSection');
    els.systemPrompt = $('systemPrompt');
    els.systemPromptHint = $('systemPromptHint');
    els.resetPromptBtn = $('resetPromptBtn');
    els.permissionGrid = $('permissionGrid');
    els.permissionHint = $('permissionHint');
    els.allowedDirField = $('allowedDirField');
    els.allowedDirectory = $('allowedDirectory');
    els.allowedDirectoryHint = $('allowedDirectoryHint');
    els.browseAllowedDirBtn = $('browseAllowedDirBtn');
    els.alwaysOnTop = $('alwaysOnTop');
    els.themeGrid = $('themeGrid');
    els.screenContext = $('screenContext');
    els.computerControl = $('computerControl');
    els.autoStart = $('autoStart');
    els.fineprint = $('fineprint');
    els.statusLine = $('statusLine');
    els.testBtn = $('testBtn');
    els.quitBtn = $('quitBtn');
    els.saveBtn = $('saveBtn');
    els.closeBtn = $('closeBtn');
    els.titleMark = document.querySelector('.title-mark');
    els.thanksOverlay = $('thanksOverlay');
    els.thanksCloseBtn = $('thanksCloseBtn');
    els.scrollArea = $('scrollArea');

    bindUi();

    try {
      var data = await api.getSettings();
      state.catalog = data.catalog || [];
      state.localEngines = data.localEngines || [];
      state.webVendors = data.webVendors || [];
      state.thinkingOptions = data.thinkingOptions || [];
      state.permissionOptions = data.permissionOptions || [];
      state.appInfo = data.appInfo || null;
      applySettings(data.settings);
    } catch (err) {
      setStatus('读取设置失败：' + (err && err.message ? err.message : '未知错误'), 'error');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
