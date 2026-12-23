(function () {
  'use strict';

  var api = window.desktopAPI;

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
  };

  var FALLBACK_PERMISSIONS = [
    { id: 'full', label: '完全开放', description: '可访问整台电脑：文件、屏幕与桌面操作。' },
    { id: 'restricted', label: '限制区域', description: '只读取指定文件夹内的文件；不读取屏幕，不操作电脑。' },
    { id: 'chat', label: '仅限聊天', description: '只进行文字对话；不读取文件或屏幕，不操作电脑。' },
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
      if (!webVendorLoggedIn(vendor.id)) return '请先点击“登录网页账号”，登录自己的 ' + vendor.name + ' 网页账号。';
      if (!draft.model) return '请填写模型名称，或点击“获取模型”查看可用模型。';
      return '';
    }
    if (!draft.baseUrl) return '请填写接口地址 Base URL。';
    if (!/^https?:\/\/[^\s]+$/i.test(draft.baseUrl)) return '接口地址需要以 http:// 或 https:// 开头。';
    if (!draft.model) return '请填写模型名称，或点击“获取模型”选择。';
    if (item.kind === 'api' && !item.keyOptional && !draft.apiKey && (!draft.hasKey || draft.clearKey)) {
      return '请填写 ' + item.name + ' 的 API Key。';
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

  var GLYPHS = {
    deepseek: 'DS',
    zhipu: 'GL',
    kimi: 'KM',
    openai: 'GPT',
    gemini: 'GM',
    claude: 'CL',
    qwen: 'QW',
    minimax: 'MM',
    custom: 'API',
    local: 'LM',
    web: 'WQ',
  };

  var WEB_VENDOR_META = {
    deepseek: { glyph: 'DS', desc: 'DeepSeek 网页账号 · 标准对话 / 专家模式' },
    gpt: { glyph: 'GPT', desc: 'ChatGPT 网页账号 · 默认模型' },
    claude: { glyph: 'CL', desc: 'Claude 网页账号 · Haiku / Sonnet / Opus' },
    gemini: { glyph: 'GM', desc: 'Gemini 网页账号 · Flash / Pro' },
  };

  var CATEGORY_LABELS = { api: 'API', local: '本地', web: '网页' };

  function categoryOf(item) {
    if (item && item.kind === 'local') return 'local';
    if (item && item.kind === 'web') return 'web';
    return 'api';
  }

  function currentCategory() {
    return state.providerCategory || 'api';
  }

  function webVendorDesc(vendor) {
    var meta = WEB_VENDOR_META[vendor.id];
    if (meta) return meta.desc;
    return vendor.name + ' 网页账号额度';
  }

  function providerTileHtml(attrs, glyph, name, desc, badge, selected, extraClass) {
    return '<button type="button" class="provider-tile' + (selected ? ' selected' : '') + (extraClass ? ' ' + extraClass : '') + '" ' + attrs + ' role="radio" aria-checked="' + (selected ? 'true' : 'false') + '">'
      + '<span class="tile-glyph">' + esc(glyph) + '</span>'
      + '<span class="tile-copy"><span class="tile-name">' + esc(name) + '</span><span class="tile-desc">' + esc(desc) + '</span></span>'
      + '<span class="tile-meta"><span class="tile-badge">' + esc(badge || '') + '</span><span class="tile-check">✓</span></span>'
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
        var meta = WEB_VENDOR_META[vendor.id] || {};
        var selected = state.currentProvider === 'web' && activeVendor === vendor.id;
        var title = vendor.id === 'gpt' ? 'ChatGPT 网页' : (vendor.name.indexOf('网页') >= 0 ? vendor.name : vendor.name + ' 网页');
        return providerTileHtml(
          'data-provider="web" data-web-vendor="' + esc(vendor.id) + '"',
          meta.glyph || (vendor.id === 'gpt' ? 'GPT' : vendor.name.slice(0, 2).toUpperCase()),
          title,
          webVendorDesc(vendor),
          '网页',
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
          GLYPHS[item.id] || item.shortName.slice(0, 2),
          item.name,
          item.description,
          item.badge,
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
      els.modelHint.textContent = '已获取 ' + extra.length + ' 个模型，点击“模型”输入框右侧箭头展开选择，也可以手动输入。';
    } else if (presets.length) {
      els.modelHint.textContent = '可直接从常用模型中选择，或点击“获取模型”读取完整列表。';
    } else {
      els.modelHint.textContent = '可手动输入，或点击“获取模型”从服务读取列表。';
    }
    if (item.kind === 'web' && !extra.length) {
      var vendor = currentWebVendor();
      els.modelHint.textContent = '当前网页服务：' + vendor.name + '，默认 ' + presets[0] + '；网页账号不调用工具、不操作电脑。';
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
      els.localContextHint.textContent = 'Ollama 会作为 options.num_ctx 发送，同时限制 Jimi 保留的历史上下文长度；建议不超过模型实际上下文窗口（0 = 不传 num_ctx、不限制历史）。';
    } else if (id === 'llamacpp') {
      els.localContextHint.textContent = 'llama.cpp 的上下文窗口由启动参数 -c / --ctx-size 决定；这里限制 Jimi 保留并发送的历史上下文长度（0 = 不限制），请与服务端窗口保持一致。';
    } else {
      els.localContextHint.textContent = '上下文窗口主要由服务端的启动参数或加载设置决定；这里限制 Jimi 保留并发送的历史上下文长度（0 = 不限制），请与服务端窗口保持一致。';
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
    var vendorTitle = vendor.id === 'gpt' ? 'ChatGPT' : vendor.name.replace(/（[^）]*）/g, '').trim();
    els.webAccountTitle.textContent = vendorTitle + ' 网页账号额度';
    els.webStatusText.textContent = loggedIn ? '已登录 · 会话已加密保存' : '尚未登录';
    els.webStatusText.className = loggedIn ? 'online' : '';
    els.webStatusDot.className = 'web-dot' + (loggedIn ? ' online' : '');
    els.webLoginBtn.textContent = state.webLoginBusy
      ? '正在打开登录窗口…'
      : (loggedIn ? '重新登录 / 切换账号' : (vendor.id === 'deepseek' ? '登录网页账号' : '用系统浏览器登录'));
    els.webLoginBtn.disabled = Boolean(state.webLoginBusy);
    els.webLogoutBtn.hidden = !loggedIn;
    els.webLogoutBtn.disabled = Boolean(state.webLoginBusy);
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
      els.systemPromptHint.textContent = '当前 AI 来源独立保存；修改后点击底部“保存并应用”生效；选择权限时，权限范围说明会自动追加在提示词后面。';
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
    if (isWeb) {
      var selectedVendor = currentWebVendor();
      els.selectedProviderName.textContent = '当前：网页账号额度 · ' + selectedVendor.name;
      renderWebPanel();
    } else {
      els.selectedProviderName.textContent = '当前：' + item.name;
    }
    els.apiDesc.textContent = item.kind === 'local' && localEngine
      ? item.description + ' 当前部署渠道：' + localEngine.name + '。'
      : item.description + (item.hint ? ' ' + item.hint : '');

    els.baseUrl.value = d.baseUrl || '';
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
      els.keyHint.textContent = '本地服务通常不需要 API Key；仅当服务端启用了鉴权（例如 llama-server --api-key，或局域网/远程代理）才填写。';
    } else if (item.keyOptional) {
      els.keyHint.textContent = 'API Key 可选：仅当接口需要鉴权时填写；使用系统加密后只保存在本机，并只会发送到上面的接口地址。';
    } else {
      els.keyHint.textContent = '密钥使用系统加密后仅保存在本机，只会发送到上面的接口地址。';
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
    els.alwaysOnTop.checked = state.settings ? state.settings.alwaysOnTop !== false : true;
    els.screenContext.checked = state.settings ? state.settings.screenContext === true : false;
    els.computerControl.checked = state.settings ? state.settings.computerControl !== false : true;
    els.autoStart.checked = state.settings ? state.settings.autoStart === true : false;
    renderPermissionOptions();
  }

  function applySettings(settings, opts) {
    opts = opts || {};
    state.settings = settings;
    state.currentProvider = settings.provider || 'deepseek';
    state.providerCategory = categoryOf(catalogItem(state.currentProvider));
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
      if (item.kind === 'web') state.drafts[item.id].webProvider = p.webProvider || 'deepseek';
    }
    state.webAuth = (settings.providers && settings.providers.web && settings.providers.web.web)
      || { loggedIn: false, provider: 'deepseek', accounts: {} };
    state.models = {};
    state.permissionMode = settings.permissionMode || 'full';
    state.allowedDirectory = typeof settings.allowedDirectory === 'string' ? settings.allowedDirectory : '';
    renderAll();
    if (state.appInfo) {
      els.fineprint.textContent = state.appInfo.name + ' v' + state.appInfo.version
        + ' · 按 Esc 或关闭窗口只会收起设置；Jimi 仍驻留在系统托盘。按 Ctrl+Alt+J 或 Ctrl+Alt+Space 可随时唤醒。';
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
    return {
      provider: state.currentProvider,
      permissionMode: state.permissionMode || 'full',
      allowedDirectory: String(state.allowedDirectory || '').trim(),
      alwaysOnTop: els.alwaysOnTop.checked,
      screenContext: els.screenContext.checked,
      computerControl: els.computerControl.checked,
      autoStart: els.autoStart.checked,
      providers: providers,
    };
  }

  async function fetchModels() {
    if (state.loadingModels) return;
    captureForm();
    var item = currentItem();
    var d = currentDraft();
    if (item.kind === 'web') {
      var vendor = currentWebVendor();
      if (!webVendorLoggedIn(vendor.id)) return setStatus('请先登录自己的 ' + vendor.name + ' 网页账号，再获取模型列表。', 'error');
    } else if (!d.baseUrl) {
      return setStatus('请先填写接口地址 Base URL。', 'error');
    }
    if (item.kind === 'api' && !item.keyOptional && !d.apiKey && (!d.hasKey || d.clearKey)) {
      return setStatus('请先填写 API Key，再获取模型列表。', 'error');
    }
    state.loadingModels = true;
    els.fetchModelsBtn.disabled = true;
    els.fetchModelsBtn.textContent = '获取中…';
    setStatus('正在从 ' + item.name + ' 获取模型列表…', 'busy');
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
    setStatus('正在连接 ' + item.name + '…', 'busy');
    try {
      var res = await api.testProvider({ provider: state.currentProvider, providers: { [state.currentProvider]: d } });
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
    var permissionError = validatePermissionDraft();
    if (permissionError) return setStatus(permissionError, 'error');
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
    setStatus('正在打开 ' + vendor.name + ' 登录页面…', 'busy');
    try {
      var res = await api.webLogin(vendor.id);
      if (!res || !res.ok) {
        setStatus((res && res.error) || '无法打开网页登录窗口。', 'error');
      } else if (res.existing) {
        setStatus(res.external
          ? '系统浏览器登录窗口已经打开，请在该浏览器里完成登录；检测到登录成功后会自动保存并关闭这个专用窗口。'
          : '登录窗口已经打开：可查看状态或退出后切换账号。', '');
      } else if (res.external) {
        setStatus('已用 ' + (res.browser || '系统浏览器') + ' 打开 ' + vendor.name + ' 官方登录页：请在外部浏览器里登录自己的账号，登录成功后回到 Jimi 会自动保存并关闭这个专用登录窗口。', '');
      } else {
        setStatus('请在打开的 ' + vendor.name + ' 官方网页窗口里登录自己的账号；登录成功后会自动保存会话。', '');
      }
    } catch (err) {
      setStatus('打开网页登录窗口失败：' + (err && err.message ? err.message : '未知错误'), 'error');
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
    setStatus('正在退出 ' + vendor.name + ' 网页账号并清除该服务的本机独立会话…', 'busy');
    try {
      var res = await api.webLogout(vendor.id);
      if (!res || !res.ok) {
        setStatus((res && res.error) || '退出网页账号失败。', 'error');
        return;
      }
      var accounts = Object.assign({}, state.webAuth && state.webAuth.accounts ? state.webAuth.accounts : {});
      accounts[vendor.id] = { loggedIn: false };
      state.webAuth = Object.assign({}, state.webAuth || {}, { loggedIn: false, provider: vendor.id, accounts: accounts });
      setStatus('已退出 ' + vendor.name + ' 网页账号并清除该服务会话；其他网页账号、AI 来源和已有对话不受影响。', 'ok');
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
        var tab = event.target.closest ? event.target.closest('[data-category]') : null;
        if (!tab) return;
        var category = tab.getAttribute('data-category');
        if (!CATEGORY_LABELS[category] || category === state.providerCategory) return;
        captureForm();
        state.providerCategory = category;
        if (category === 'local') {
          state.currentProvider = 'local';
        } else if (category === 'web') {
          state.currentProvider = 'web';
        } else if (categoryOf(catalogItem(state.currentProvider)) !== 'api') {
          var firstApi = state.catalog.filter(function (item) { return categoryOf(item) === 'api'; })[0];
          state.currentProvider = firstApi ? firstApi.id : 'deepseek';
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
        setStatus('已选择 ' + vendor.name + ' 网页账号，登录后点击“保存并应用”。', '');
        markDirty();
        return;
      }
      if (id === state.currentProvider) return;
      captureForm();
      state.currentProvider = id;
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
      els.apiDesc.textContent = currentItem().description + ' 当前部署渠道：' + newEngine.name + '。';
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

    els.baseUrl.addEventListener('input', function () { currentDraft().baseUrl = els.baseUrl.value.trim(); markDirty(); });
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
    els.webLoginBtn.addEventListener('click', loginWebAccount);
    els.webLogoutBtn.addEventListener('click', logoutWebAccount);
    els.quitBtn.addEventListener('click', function () {
      setStatus('正在退出 Jimi…', 'busy');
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
            setStatus(vendor.name + ' 网页账号已登录，可点击“测试连接”或“保存并应用”。', 'ok');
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
    els.alwaysOnTop.addEventListener('change', markDirty);
    els.screenContext.addEventListener('change', markDirty);
    els.computerControl.addEventListener('change', markDirty);
    els.autoStart.addEventListener('change', markDirty);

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
    els.browseAllowedDirBtn.addEventListener('click', browseAllowedDirectory);

    document.addEventListener('pointerdown', function (event) {
      if (!state.modelMenuOpen) return;
      if ((els.modelCombo && els.modelCombo.contains(event.target)) || els.modelMenu.contains(event.target)) return;
      closeModelMenu();
    });

    window.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !event.isComposing) {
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
    els.apiDesc = $('apiDesc');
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
    els.screenContext = $('screenContext');
    els.computerControl = $('computerControl');
    els.autoStart = $('autoStart');
    els.fineprint = $('fineprint');
    els.statusLine = $('statusLine');
    els.testBtn = $('testBtn');
    els.quitBtn = $('quitBtn');
    els.saveBtn = $('saveBtn');
    els.closeBtn = $('closeBtn');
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
