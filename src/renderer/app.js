(function () {
  'use strict';

  var api = window.desktopAPI;
  // Android WebView 桥在页面加载前设置；桌面版为 false，以下 Android 分支均不生效。
  var IS_ANDROID = Boolean(window.__NAVI_ANDROID__);
  var esc = window.escapeHtml;
  var THEME_IDS = { cmd: true, dos: true };

  function applyTheme(theme) {
    var id = THEME_IDS[theme] ? theme : 'cmd';
    document.documentElement.setAttribute('data-theme', id);
  }
  applyTheme('cmd');

  var els = {};
  var state = {
    settings: null,
    catalog: [],
    webVendors: [],
    thinkingOptions: [],
    permissionOptions: [],
    conversation: [],
    runtime: { running: false, activeId: null },
    appInfo: null,
    live: null,
    sending: false,
    inspecting: false,
    attachments: [],
    dragDepth: 0,
    cancelling: false,
    fetchingModels: false,
    optionsOpen: false,
    quickModelMenuOpen: false,
    fetchedModels: [],
    ticker: null,
    toastTimer: null,
    resizeRaf: 0,
    lastLayoutKey: '',
    renderedIds: [],
    viewerImage: null,
  };

  function $(id) { return document.getElementById(id); }

  function nowClock(ts) {
    var d = new Date(ts || Date.now());
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    return hh + ':' + mm;
  }

  function formatElapsed(ms) {
    var total = Math.max(0, Number(ms) || 0);
    if (total < 60000) return (total / 1000).toFixed(1) + 's';
    var m = Math.floor(total / 60000);
    var s = Math.floor((total % 60000) / 1000);
    return m + ':' + String(s).padStart(2, '0');
  }

  function formatDuration(ms) {
    if (ms == null || !isFinite(ms)) return '';
    var total = Math.max(0, Number(ms) || 0);
    if (total < 1000) return '不到 1 秒';
    if (total < 60000) return (total / 1000).toFixed(1) + ' 秒';
    var m = Math.floor(total / 60000);
    var s = Math.round((total % 60000) / 1000);
    return m + ' 分 ' + s + ' 秒';
  }

  function trimText(v, max) {
    var s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max) + '…' : s;
  }

  function catalogItem(id) {
    for (var i = 0; i < state.catalog.length; i += 1) {
      if (state.catalog[i].id === id) return state.catalog[i];
    }
    return { id: id, name: id, shortName: id, kind: 'api', modelPresets: [], defaults: {} };
  }

  function webVendorById(id) {
    var list = state.webVendors || [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].id === id) return list[i];
    }
    return list[0] || { id: id || 'deepseek', name: '网页账号', models: [] };
  }

  function providerPresets(d) {
    if (d && d.item && d.item.kind === 'web') {
      var vendor = webVendorById(d.webProvider);
      return (vendor.models || []).map(function (m) { return m.id; });
    }
    return d && d.item && Array.isArray(d.item.modelPresets) ? d.item.modelPresets : [];
  }

  function thinkingOption(id) {
    var list = state.thinkingOptions || [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].id === id) return list[i];
    }
    return { id: id || 'medium', label: '中', short: '中', description: '' };
  }

  var FALLBACK_PERMISSIONS = [
    { id: 'full', label: '完全开放', short: '完全开放', description: '可访问整台电脑：文件、屏幕与桌面操作。' },
    { id: 'restricted', label: '限制区域', short: '限制区域', description: '只读取指定文件夹内的文件。' },
    { id: 'chat', label: '仅限聊天', short: '仅限聊天', description: '只进行文字对话。' },
  ];

  function permissionOptionsList() {
    return Array.isArray(state.permissionOptions) && state.permissionOptions.length
      ? state.permissionOptions
      : FALLBACK_PERMISSIONS;
  }

  function permissionOption(id) {
    // Android 版没有访问权限档位：不读取、不展示任何权限状态。
    if (IS_ANDROID) return { id: 'full', label: '', short: '', description: '' };
    var list = permissionOptionsList();
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].id === id) return list[i];
    }
    return list[0];
  }

  function providerDisplay() {
    var s = state.settings || { provider: 'deepseek', providers: {}, thinking: 'medium', permissionMode: 'full' };
    var id = s.provider || 'deepseek';
    var item = catalogItem(id);
    var p = (s.providers || {})[id] || {};
    var needsKey = item.kind === 'api' && !item.keyOptional;
    var isWeb = item.kind === 'web';
    var webProvider = isWeb && p.web && p.web.provider ? p.web.provider : 'deepseek';
    var webVendor = isWeb ? webVendorById(webProvider) : null;
    var webLoggedIn = !isWeb || Boolean(p.web && p.web.loggedIn);
    var ready = Boolean(p.baseUrl && p.model && (!needsKey || p.hasKey) && webLoggedIn);
    return {
      id: id,
      item: item,
      p: p,
      model: p.model || '',
      hasKey: Boolean(p.hasKey),
      needsKey: needsKey,
      isWeb: isWeb,
      webLoggedIn: webLoggedIn,
      webProvider: webProvider,
      webVendor: webVendor,
      ready: ready,
      thinking: thinkingOption(s.thinking || 'medium'),
      permission: permissionOption(s.permissionMode || 'full'),
      allowedDirectory: typeof s.allowedDirectory === 'string' ? s.allowedDirectory : '',
    };
  }

  function providerTitle(msg) {
    var item = catalogItem(msg.providerId);
    return item.shortName || item.name || msg.providerName || 'AI';
  }

  /* ------------------------------- Rendering ------------------------------ */

  function updateComposerMeta() {
    if (!state.settings) return;
    var d = providerDisplay();
    var running = Boolean(state.runtime.running);
    els.providerName.textContent = d.item.shortName || d.item.name;
    els.providerModel.textContent = d.model || '未设置模型';
    els.providerModel.title = d.model || '未设置模型';
    els.thinkingLabel.textContent = d.thinking.short || '';
    els.thinkingLabel.title = '思考强度：' + d.thinking.label;
    if (IS_ANDROID) {
      els.permissionLabel.textContent = '';
      els.permissionLabel.title = '';
      els.permissionLabel.hidden = true;
    } else {
      els.permissionLabel.textContent = d.permission.short || d.permission.label;
      els.permissionLabel.title = '权限：' + d.permission.label
        + (d.permission.id === 'restricted' && d.allowedDirectory ? '（' + d.allowedDirectory + '）' : '')
        + ' — ' + (d.permission.description || '');
    }
    els.statusDot.className = 'status-dot' + (running ? ' busy' : (d.ready ? '' : ' warn'));
    if (d.isWeb && !d.p.baseUrl) els.input.placeholder = '网页额度反代服务未启动，请重启 Navi…';
    else if (!d.p.baseUrl) els.input.placeholder = '先到设置填写接口地址…';
    else if (!d.model) els.input.placeholder = '先到设置选择模型…';
    else if (d.isWeb && !d.webLoggedIn) els.input.placeholder = '先到设置登录 ' + (d.webVendor ? d.webVendor.name : '网页') + ' 账号…';
    else if (d.needsKey && !d.hasKey) els.input.placeholder = '先到设置填入 API Key…';
    else if (!IS_ANDROID && d.permission.id === 'restricted' && !d.allowedDirectory) els.input.placeholder = '先到设置选择限制区域的文件夹…';
    else if (!IS_ANDROID && d.permission.id === 'restricted') els.input.placeholder = '发消息，仅限区域内的文件…';
    else if (!IS_ANDROID && d.permission.id === 'chat') els.input.placeholder = '发消息开始聊天…';
    else els.input.placeholder = IS_ANDROID ? '发消息，点回形针添加图片/文件…' : '发消息、拖图/文件或看页面…';
    autoGrow();
  }

  function updateRunningUI() {
    var running = Boolean(state.runtime.running);
    els.composer.classList.toggle('running', running);
    els.sendBtn.classList.toggle('running', running);
    els.sendBtn.title = running ? '停止' : '发送 (Enter)';
    els.sendBtn.setAttribute('aria-label', running ? '停止' : '发送');
    updateComposerMeta();
    updateControls();
  }

  function updateControls() {
    var running = Boolean(state.runtime.running);
    var hasConversation = state.conversation.length > 0;
    var hasText = els.input.value.trim().length > 0;
    var hasAttachments = state.attachments.length > 0;
    var chatOnly = !IS_ANDROID && providerDisplay().permission.id === 'chat';
    els.clearBtn.disabled = !hasConversation && !running;
    if (els.attachBtn) {
      els.attachBtn.disabled = running || Boolean(state.sending) || Boolean(state.inspecting) || chatOnly;
      els.attachBtn.title = IS_ANDROID ? '添加图片或文件' : (chatOnly ? '仅限聊天权限不能添加附件' : '添加图片 / 文件');
    }
    if (running) {
      els.sendBtn.disabled = Boolean(state.cancelling);
    } else {
      els.sendBtn.disabled = (!hasText && !hasAttachments) || Boolean(state.sending) || Boolean(state.inspecting);
    }
  }

  function attachmentKey(p) {
    return String(p || '').replace(/\//g, '\\').toLowerCase();
  }

  function attachmentBadge(item) {
    if (item.kind === 'directory') return 'DIR';
    if (item.kind === 'binary') return 'BIN';
    var ext = String(item.ext || '').replace(/^\./, '').toUpperCase();
    if (ext) return ext.slice(0, 4);
    return item.kind === 'image' ? 'IMG' : 'TXT';
  }

  function renderAttachmentBar() {
    if (!els.attachmentBar) return;
    while (els.attachmentBar.firstChild) els.attachmentBar.removeChild(els.attachmentBar.firstChild);
    if (!state.attachments.length) {
      els.attachmentBar.hidden = true;
      return;
    }
    els.attachmentBar.hidden = false;
    state.attachments.forEach(function (item, index) {
      var chip = document.createElement('div');
      chip.className = 'attachment-chip';
      chip.dataset.attachmentIndex = String(index);
      chip.title = (item.path || item.name || '') + (item.summary ? '\n' + item.summary : '');
      if (item.kind === 'image' && item.previewDataUrl) {
        var img = document.createElement('img');
        img.className = 'attachment-thumb';
        img.src = item.previewDataUrl;
        img.alt = '';
        img.draggable = false;
        chip.appendChild(img);
      } else {
        var badge = document.createElement('span');
        badge.className = 'attachment-badge';
        badge.textContent = attachmentBadge(item);
        chip.appendChild(badge);
      }
      var meta = document.createElement('span');
      meta.className = 'attachment-meta';
      var name = document.createElement('span');
      name.className = 'attachment-name';
      name.textContent = item.name || '';
      var sub = document.createElement('span');
      sub.className = 'attachment-sub';
      sub.textContent = item.summary || '';
      meta.appendChild(name);
      meta.appendChild(sub);
      chip.appendChild(meta);
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'attachment-remove';
      remove.dataset.removeAttachment = String(index);
      remove.title = '移除附件';
      remove.setAttribute('aria-label', '移除附件 ' + (item.name || ''));
      remove.textContent = '×';
      chip.appendChild(remove);
      els.attachmentBar.appendChild(chip);
    });
  }

  function removeAttachment(index) {
    if (!(index >= 0 && index < state.attachments.length)) return;
    state.attachments.splice(index, 1);
    renderAttachmentBar();
    updateControls();
  }

  async function addAttachmentsByPaths(paths) {
    if (providerDisplay().permission.id === 'chat') {
      showToast('当前权限为“仅限聊天”，不能添加图片或文件。', 3000);
      return;
    }
    var incoming = (Array.isArray(paths) ? paths : []).map(function (p) { return typeof p === 'string' ? p.trim() : ''; }).filter(Boolean);
    if (!incoming.length) return;
    var existing = {};
    state.attachments.forEach(function (a) { existing[attachmentKey(a.path)] = true; });
    var filtered = [];
    incoming.forEach(function (p) {
      var key = attachmentKey(p);
      if (existing[key]) return;
      existing[key] = true;
      filtered.push(p);
    });
    if (!filtered.length) {
      showToast('这个文件已经在附件列表里了。', 1800);
      return;
    }
    var room = 8 - state.attachments.length;
    if (room <= 0) {
      showToast('一次最多添加 8 个附件。', 2400);
      return;
    }
    if (filtered.length > room) filtered = filtered.slice(0, room);
    state.inspecting = true;
    updateControls();
    try {
      var res = await api.inspectFiles(filtered);
      var added = 0;
      if (res && res.attachments) {
        res.attachments.forEach(function (item) {
          if (state.attachments.length >= 8) return;
          var key = attachmentKey(item.path);
          for (var i = 0; i < state.attachments.length; i += 1) {
            if (attachmentKey(state.attachments[i].path) === key) return;
          }
          state.attachments.push(item);
          added += 1;
        });
      }
      renderAttachmentBar();
      var errors = (res && res.errors) || [];
      if (errors.length) showToast(errors[0], 3200);
      else if (added) showToast('已添加 ' + added + ' 个附件', 1500);
      else if (!res || !res.ok) showToast((res && res.error) || '读取附件失败。', 3000);
    } catch (err) {
      showToast('读取附件失败：' + (err && err.message ? err.message : '未知错误'), 3200);
    } finally {
      state.inspecting = false;
      updateControls();
    }
  }

  function showDropOverlay(visible) {
    if (!els.dropOverlay) return;
    els.dropOverlay.hidden = !visible;
  }

  function manageTicker() {
    var hasTimer = Boolean(els.feed.querySelector('[data-elapsed]'));
    if (hasTimer && !state.ticker) {
      state.ticker = setInterval(tickElapsed, 100);
    } else if (!hasTimer && state.ticker) {
      clearInterval(state.ticker);
      state.ticker = null;
    }
    tickElapsed();
  }

  function tickElapsed() {
    var nodes = els.feed.querySelectorAll('[data-elapsed]');
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i];
      var start = Number(node.dataset.start || 0);
      if (start > 0) node.textContent = formatElapsed(Date.now() - start);
    }
  }

  function describeLive(live) {
    var hasText = Boolean(live.liveText);
    switch (live.phase) {
      case 'starting': return '正在连接模型…';
      case 'thinking': return live.statusText || '正在思考…';
      case 'streaming': return '正在生成回复…';
      case 'acting': return live.statusText || '正在操作电脑…';
      default: return live.statusText || (hasText ? '正在继续生成…' : '正在处理…');
    }
  }

  function renderLiveToolsHtml(tools) {
    if (!Array.isArray(tools) || !tools.length) return '';
    return tools.slice(-6).map(function (t) {
      var state = ['running', 'done', 'error', 'stopped'].indexOf(t.status) >= 0 ? t.status : 'done';
      var label = t.label || t.name || '操作';
      var detail = String(t.summary || '');
      if (detail.indexOf(label) === 0) detail = detail.slice(label.length).trim();
      return '<div class="live-tool">'
        + '<span class="t-state ' + state + '"></span>'
        + '<span class="t-name">' + esc(label) + '</span>'
        + '<span class="t-input">' + esc(detail) + '</span>'
        + '</div>';
    }).join('');
  }

  function buildUserMessage(msg) {
    var wrap = document.createElement('div');
    wrap.className = 'msg user';
    wrap.dataset.id = msg.id;
    var meta = msg.meta || {};
    if (meta.attachments && meta.attachments.length) {
      var row = document.createElement('div');
      row.className = 'user-attachments';
      meta.attachments.forEach(function (att) {
        var tag = document.createElement('span');
        tag.className = 'user-attachment-tag';
        var kindLabel = att.kind === 'image' ? '图片' : (att.kind === 'directory' ? '文件夹' : '文件');
        tag.textContent = kindLabel + ' · ' + trimText(att.name || '', 28);
        tag.title = (att.name || '') + (att.auto ? '（消息中提到的文件）' : '');
        row.appendChild(tag);
      });
      wrap.appendChild(row);
    }
    var bubble = document.createElement('div');
    bubble.className = 'user-bubble';
    bubble.textContent = msg.text || '';
    wrap.appendChild(bubble);
    return wrap;
  }

  function copyButton() {
    return '<button type="button" class="mini-btn" data-copy-answer="true" title="复制回答" aria-label="复制回答">'
      + '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'
      + '<rect x="8.5" y="8.5" width="10.5" height="10.5" rx="2.4"/><path d="M15.5 8.5V7a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v6.5a2 2 0 0 0 2 2h1.5"/></svg></button>';
  }

  function assistantImagesHtml(images) {
    if (!Array.isArray(images) || !images.length) return '';
    var figures = [];
    images.forEach(function (img, index) {
      if (!img || typeof img.dataUrl !== 'string' || img.dataUrl.indexOf('data:image/') !== 0) return;
      var name = img.name || ('图片 ' + (index + 1));
      var caption = img.caption ? '<figcaption>' + esc(img.caption) + '</figcaption>' : '';
      figures.push('<figure class="assistant-image">'
        + '<button type="button" class="assistant-image-btn" data-preview-image="' + index + '" title="点击查看大图">'
        + '<img src="' + esc(img.dataUrl) + '" alt="' + esc(name) + '" draggable="false">'
        + '</button>' + caption + '</figure>');
    });
    if (!figures.length) return '';
    return '<div class="assistant-images">' + figures.join('') + '</div>';
  }

  function buildAssistantMessage(msg, isLatest) {
    var wrap = document.createElement('div');
    wrap.className = 'msg assistant';
    wrap.dataset.id = msg.id;
    var latestCls = isLatest ? ' latest' : '';
    var title = esc(providerTitle(msg));
    var time = '<span class="card-time">' + nowClock(msg.ts) + '</span>';
    var meta = msg.meta || {};
    var thinkSuffix = meta.thinkingLabel ? ' · 思考' + meta.thinkingLabel : '';
    var imagesHtml = assistantImagesHtml(meta.images);

    if (msg.status === 'pending') {
      var live = (state.live && state.live.messageId === msg.id)
        ? state.live
        : { phase: 'starting', liveText: '', startedAt: meta.startedAt || msg.ts };
      var startedAt = live.startedAt || meta.startedAt || msg.ts;
      var sub = (msg.model || '正在生成') + thinkSuffix;
      var hasText = Boolean(live.liveText);
      var liveToolsHtml = renderLiveToolsHtml(live.tools);
      wrap.innerHTML = '<article class="assistant-card pending' + latestCls + '">'
        + '<div class="card-head"><span class="card-orb"></span>'
        + '<div class="card-heading"><div class="card-title">' + title + '</div><div class="card-sub">' + esc(sub) + '</div></div>'
        + time + '</div>'
        + '<div class="live-panel">'
        + '<div class="live-status"><span class="live-dots"><i></i><i></i><i></i></span>'
        + '<span data-live-status>' + esc(describeLive(live)) + '</span>'
        + '<span class="live-timer" data-elapsed data-start="' + Number(startedAt) + '">' + formatElapsed(Date.now() - Number(startedAt)) + '</span></div>'
        + '<div class="live-body md" data-live-body' + (hasText ? '' : ' hidden') + '>' + (hasText ? window.renderMarkdown(live.liveText) : '') + '</div>'
        + '<div class="live-tools" data-live-tools' + (liveToolsHtml ? '' : ' hidden') + '>' + liveToolsHtml + '</div>'
        + '</div></article>';
      return wrap;
    }

    if (msg.status === 'error') {
      var partial = msg.text
        ? '<div class="md partial-body" style="margin-top:10px">' + window.renderMarkdown(msg.text) + '</div>'
        : '';
      wrap.innerHTML = '<article class="assistant-card error' + latestCls + '">'
        + '<div class="card-head"><span class="card-orb"></span>'
        + '<div class="card-heading"><div class="card-title">' + title + '</div><div class="card-sub">未能完成</div></div>'
        + time + '<div class="card-actions">' + copyButton() + '</div></div>'
        + '<div class="error-box"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.2M12 16.4v.1"/></svg>'
        + '<div>' + esc(msg.error || '请求未能完成，请稍后重试。') + '</div></div>'
        + partial
        + imagesHtml
        + '<div class="error-actions"><button type="button" class="ghost-btn" data-open-settings="true">打开设置</button>'
        + '<button type="button" class="ghost-btn" data-copy-answer="true">复制错误信息</button></div>'
        + '</article>';
      return wrap;
    }

    var duration = formatDuration(meta.elapsedMs);
    var doneSub = (msg.model || '模型') + thinkSuffix + (duration ? ' · ' + duration : '');
    if (msg.status === 'cancelled') doneSub = '已停止 · ' + doneSub;
    var body = window.renderMarkdown(msg.text || '');
    wrap.innerHTML = '<article class="assistant-card' + (msg.status === 'cancelled' ? ' cancelled' : '') + latestCls + '">'
      + '<div class="card-head"><span class="card-orb"></span>'
      + '<div class="card-heading"><div class="card-title">' + title + '</div><div class="card-sub">' + esc(doneSub) + '</div></div>'
      + time + '<div class="card-actions">' + copyButton() + '</div></div>'
      + '<div class="md">' + body + '</div>'
      + imagesHtml
      + '</article>';
    return wrap;
  }

  function isNearBottom() {
    return els.feed.scrollHeight - els.feed.scrollTop - els.feed.clientHeight < 64;
  }

  function updateFeedTopFade() {
    if (!els.feed) return;
    var amount = Math.min(1, Math.max(0, els.feed.scrollTop) / 20);
    els.feed.style.setProperty('--feed-fade-top', amount.toFixed(3));
    if (els.stage) {
      var feedRect = els.feed.getBoundingClientRect();
      var stageRect = els.stage.getBoundingClientRect();
      els.stage.style.setProperty('--feed-top', Math.max(0, feedRect.top - stageRect.top).toFixed(1) + 'px');
      els.stage.classList.toggle('feed-fade-active', amount > 0.01);
    }
  }

  function renderConversation(options) {
    options = options || {};
    var frag = document.createDocumentFragment();
    var previous = {};
    var previousIds = state.renderedIds || [];
    for (var p = 0; p < previousIds.length; p += 1) previous[previousIds[p]] = true;
    var nextIds = [];
    var total = state.conversation.length;
    for (var i = 0; i < total; i += 1) {
      var msg = state.conversation[i];
      var el = msg.role === 'user' ? buildUserMessage(msg) : buildAssistantMessage(msg, i === total - 1);
      if (msg.id && !previous[msg.id]) el.classList.add('animate-in');
      if (msg.id) nextIds.push(msg.id);
      frag.appendChild(el);
    }
    state.renderedIds = nextIds;
    els.feed.replaceChildren(frag);
    els.feed.classList.toggle('has-items', total > 0);
    if (options.scrollBottom) els.feed.scrollTop = els.feed.scrollHeight;
    updateFeedTopFade();
    manageTicker();
  }

  function findMessageEl(id) {
    var nodes = els.feed.querySelectorAll('.msg[data-id]');
    for (var i = 0; i < nodes.length; i += 1) {
      if (nodes[i].dataset.id === id) return nodes[i];
    }
    return null;
  }

  function updateLiveCard(messageId) {
    var live = state.live;
    if (!live || live.messageId !== messageId) return;
    var wrap = findMessageEl(messageId);
    if (!wrap) return;
    var card = wrap.querySelector('.assistant-card.pending');
    if (!card) return;
    var near = isNearBottom();
    var statusEl = card.querySelector('[data-live-status]');
    if (statusEl) statusEl.textContent = describeLive(live);
    var timerEl = card.querySelector('[data-elapsed]');
    if (timerEl) {
      if (live.startedAt) timerEl.dataset.start = String(live.startedAt);
      var start = Number(timerEl.dataset.start || 0);
      if (start > 0) timerEl.textContent = formatElapsed(Date.now() - start);
    }
    var bodyEl = card.querySelector('[data-live-body]');
    if (bodyEl) {
      var text = live.liveText || '';
      if (text) {
        if (bodyEl.dataset.rendered !== text) {
          bodyEl.innerHTML = window.renderMarkdown(text);
          bodyEl.dataset.rendered = text;
        }
        bodyEl.hidden = false;
      } else {
        bodyEl.hidden = true;
      }
    }
    var toolsEl = card.querySelector('[data-live-tools]');
    if (toolsEl) {
      var toolsHtml = renderLiveToolsHtml(live.tools);
      if (toolsHtml && toolsEl.dataset.rendered !== toolsHtml) {
        toolsEl.innerHTML = toolsHtml;
        toolsEl.dataset.rendered = toolsHtml;
      } else if (!toolsHtml) {
        toolsEl.innerHTML = '';
        toolsEl.dataset.rendered = '';
      }
      toolsEl.hidden = !toolsHtml;
    }
    if (near) els.feed.scrollTop = els.feed.scrollHeight;
    updateFeedTopFade();
  }

  /* ----------------------------- Options panel ----------------------------- */

  function modelChoices() {
    var d = providerDisplay();
    if (!d) return [];
    var presets = providerPresets(d);
    var extra = state.fetchedModels || [];
    return presets.concat(extra).filter(function (v, i, arr) { return v && arr.indexOf(v) === i; }).slice(0, 200);
  }

  function closeQuickModelMenu() {
    state.quickModelMenuOpen = false;
    if (els.quickModelMenu) els.quickModelMenu.hidden = true;
    if (els.quickModelToggle) els.quickModelToggle.setAttribute('aria-expanded', 'false');
    if (els.quickModel) els.quickModel.setAttribute('aria-expanded', 'false');
  }

  function renderQuickModelMenu() {
    var d = providerDisplay();
    if (!d) return;
    var presets = providerPresets(d);
    var extra = state.fetchedModels || [];
    var all = modelChoices();
    var current = els.quickModel.value.trim();
    els.quickModelMenu.innerHTML = all.map(function (m) {
      var active = m === current;
      var tag = active ? '当前' : (extra.indexOf(m) >= 0 && presets.indexOf(m) < 0 ? '已获取' : '');
      return '<button type="button" class="model-option' + (active ? ' active' : '') + '" role="option" aria-selected="' + (active ? 'true' : 'false') + '" data-model="' + esc(m) + '">'
        + '<span class="model-name">' + esc(m) + '</span>'
        + (tag ? '<span class="model-tag">' + esc(tag) + '</span>' : '')
        + '</button>';
    }).join('');
    if (els.quickModelToggle) els.quickModelToggle.disabled = !all.length || state.fetchingModels;
    if (state.quickModelMenuOpen && !all.length) closeQuickModelMenu();
  }

  function scrollQuickMenuOption(option) {
    var menu = els.quickModelMenu;
    if (!menu || !option) return;
    var menuRect = menu.getBoundingClientRect();
    var optRect = option.getBoundingClientRect();
    if (optRect.top < menuRect.top) menu.scrollTop -= (menuRect.top - optRect.top) + 4;
    else if (optRect.bottom > menuRect.bottom) menu.scrollTop += (optRect.bottom - menuRect.bottom) + 4;
    menu.scrollLeft = 0;
    if (document.documentElement) document.documentElement.scrollLeft = 0;
    if (document.body) document.body.scrollLeft = 0;
  }

  function openQuickModelMenu() {
    if (!state.settings || state.fetchingModels) return;
    if (!modelChoices().length) {
      closeQuickModelMenu();
      return;
    }
    renderQuickModelMenu();
    els.quickModelMenu.hidden = false;
    state.quickModelMenuOpen = true;
    els.quickModelToggle.setAttribute('aria-expanded', 'true');
    els.quickModel.setAttribute('aria-expanded', 'true');
    scrollQuickMenuOption(els.quickModelMenu.querySelector('.model-option.active'));
  }

  function toggleQuickModelMenu() {
    if (state.quickModelMenuOpen) closeQuickModelMenu();
    else openQuickModelMenu();
  }

  function selectQuickModel(model) {
    if (!model) return;
    els.quickModel.value = model;
    closeQuickModelMenu();
    commitQuickModel();
  }

  function renderModelOptions() {
    var d = providerDisplay();
    if (!d) return;
    var current = els.quickModel.value.trim();
    if (document.activeElement !== els.quickModel) els.quickModel.value = d.model || '';
    if (!current) els.quickModel.value = d.model || '';
    els.quickModel.disabled = state.fetchingModels;
    renderQuickModelMenu();
  }

  function renderThinkingOptions() {
    var s = state.settings || {};
    var current = s.thinking || 'medium';
    var list = state.thinkingOptions || [];
    els.thinkingSeg.innerHTML = list.map(function (item) {
      return '<button type="button" role="radio" data-thinking="' + esc(item.id) + '" aria-checked="' + (item.id === current ? 'true' : 'false') + '"'
        + ' class="' + (item.id === current ? 'active' : '') + '" title="' + esc(item.description || item.label) + '">' + esc(item.label) + '</button>';
    }).join('');
  }

  function renderPermissionOptions() {
    if (IS_ANDROID) {
      els.quickPermission.innerHTML = '';
      return;
    }
    var s = state.settings || {};
    var list = permissionOptionsList();
    var current = s.permissionMode || 'full';
    els.quickPermission.innerHTML = list.map(function (item) {
      return '<option value="' + esc(item.id) + '">' + esc(item.label) + '</option>';
    }).join('');
    els.quickPermission.value = current;
    if (els.quickPermission.value !== current && list.length) els.quickPermission.value = list[0].id;
  }

  function renderOptionsPanel() {
    if (!state.settings) return;
    var d = providerDisplay();
    renderModelOptions();
    renderThinkingOptions();
    renderPermissionOptions();
    var hints = [];
    if (d.needsKey && !d.hasKey) hints.push(d.item.shortName + ' 还没有保存 API Key，请先到设置里填写。');
    if (d.isWeb && !d.webLoggedIn) hints.push('还没有登录 ' + (d.webVendor ? d.webVendor.name : '网页') + ' 账号，请先到设置里登录。');
    if (d.isWeb) hints.push('网页账号不调用工具、不操作电脑，可使用网页端自身能力');
    if (!IS_ANDROID) {
      if (d.permission.id === 'restricted') {
        hints.push('限制区域：' + (d.allowedDirectory || '尚未选择文件夹，请点“设置”选择'));
      } else if (d.permission.id === 'chat') {
        hints.push('仅限聊天：不读取文件或屏幕，不操作电脑');
      }
      if (d.item.kind === 'local') hints.push('接口地址：' + (d.p.baseUrl || '未填写'));
    }
    els.quickHint.textContent = hints.join('；');
  }

  function setOptionsOpen(open) {
    state.optionsOpen = Boolean(open);
    if (!state.optionsOpen) closeQuickModelMenu();
    els.optionsPanel.hidden = !state.optionsOpen;
    els.optionsBtn.classList.toggle('active', state.optionsOpen);
    els.optionsBtn.setAttribute('aria-expanded', state.optionsOpen ? 'true' : 'false');
    if (state.optionsOpen) renderOptionsPanel();
  }

  function applyQuickResult(res, okMessage) {
    if (!res || !res.ok) {
      showToast((res && res.error) || '修改失败。');
      if (state.optionsOpen) renderOptionsPanel();
      return false;
    }
    state.settings = res.settings || state.settings;
    updateRunningUI();
    if (state.optionsOpen) renderOptionsPanel();
    if (okMessage) showToast(okMessage);
    return true;
  }

  async function commitQuickModel() {
    if (!state.settings) return;
    var d = providerDisplay();
    var next = els.quickModel.value.trim();
    if (!next) {
      els.quickModel.value = d.model || '';
      showToast('模型名称不能为空。');
      return;
    }
    if (next === d.model) return;
    try {
      var res = await api.updateOptions({ model: next });
      applyQuickResult(res, '模型已切换为 ' + trimText(next, 30));
    } catch (err) {
      showToast('切换模型失败：' + (err && err.message ? err.message : '未知错误'));
      els.quickModel.value = d.model || '';
    }
  }

  async function pickThinking(id) {
    if (!state.settings || id === state.settings.thinking) return;
    try {
      var res = await api.updateOptions({ thinking: id });
      applyQuickResult(res, '思考强度：' + thinkingOption(id).label);
    } catch (err) {
      showToast('切换思考强度失败：' + (err && err.message ? err.message : '未知错误'));
    }
  }

  async function pickPermission(id) {
    if (IS_ANDROID) return;
    if (!state.settings || id === (state.settings.permissionMode || 'full')) return;
    try {
      var res = await api.updateOptions({ permissionMode: id });
      var opt = permissionOption(id);
      applyQuickResult(res, '权限：' + opt.label);
    } catch (err) {
      showToast('切换权限失败：' + (err && err.message ? err.message : '未知错误'));
      renderOptionsPanel();
    }
  }

  async function fetchCurrentModels() {
    if (state.fetchingModels) return;
    state.fetchingModels = true;
    els.quickFetchModelsBtn.disabled = true;
    els.quickFetchModelsBtn.textContent = '获取中';
    try {
      var res = await api.listCurrentModels();
      if (!res || !res.ok) {
        showToast((res && res.error) || '获取模型列表失败。');
        return;
      }
      state.fetchedModels = Array.isArray(res.models) ? res.models : [];
      state.fetchingModels = false;
      renderModelOptions();
      if (state.fetchedModels.length) {
        openQuickModelMenu();
        showToast('已获取 ' + state.fetchedModels.length + ' 个模型，点击列表选择');
      } else {
        showToast('服务没有返回模型，可手动填写名称。');
      }
    } catch (err) {
      showToast('获取模型失败：' + (err && err.message ? err.message : '未知错误'));
    } finally {
      state.fetchingModels = false;
      els.quickFetchModelsBtn.disabled = false;
      els.quickFetchModelsBtn.textContent = '获取';
      els.quickModel.disabled = false;
      if (els.quickModelToggle) els.quickModelToggle.disabled = !modelChoices().length;
    }
  }

  /* ------------------------------ Event wiring ----------------------------- */

  function handleConversationChanged(messages) {
    var near = isNearBottom();
    var list = Array.isArray(messages) ? messages : [];
    var last = list[list.length - 1];
    var forceScroll = Boolean(last && (last.role === 'user' || last.status === 'pending'));
    state.conversation = list;
    if (state.live && !list.some(function (m) { return m.id === state.live.messageId && m.status === 'pending'; })) {
      state.live = null;
    }
    renderConversation({ scrollBottom: forceScroll || near });
    updateRunningUI();
  }

  function handleRuntimeChanged(rt) {
    var next = rt || { running: false, activeId: null };
    state.runtime = next;
    if (!next.running) {
      state.live = null;
      state.cancelling = false;
    }
    updateRunningUI();
  }

  function handleLiveUpdate(data) {
    if (!data || !data.messageId) return;
    var msg = null;
    for (var i = 0; i < state.conversation.length; i += 1) {
      if (state.conversation[i].id === data.messageId) { msg = state.conversation[i]; break; }
    }
    if (!msg || msg.status !== 'pending') return;
    state.live = Object.assign({}, state.live || {}, data);
    if (!findMessageEl(data.messageId)) {
      renderConversation({ scrollBottom: true });
      return;
    }
    updateLiveCard(data.messageId);
  }

  async function handleSettingsChanged(settings) {
    var prevProvider = state.settings && state.settings.provider;
    var prevPermission = state.settings && state.settings.permissionMode;
    state.settings = settings;
    applyTheme(settings && settings.theme);
    try {
      var fresh = await api.getState();
      if (fresh) {
        state.settings = fresh.settings || state.settings;
        applyTheme(state.settings && state.settings.theme);
        state.catalog = fresh.catalog || state.catalog;
        state.webVendors = fresh.webVendors || state.webVendors;
        state.thinkingOptions = fresh.thinkingOptions || state.thinkingOptions;
        state.permissionOptions = fresh.permissionOptions || state.permissionOptions;
      }
    } catch (_) { /* keep local settings */ }
    if (prevProvider && state.settings && prevProvider !== state.settings.provider) {
      state.fetchedModels = [];
    }
    if (!IS_ANDROID && state.settings && state.settings.permissionMode === 'chat' && state.attachments.length) {
      state.attachments = [];
      renderAttachmentBar();
      if (prevPermission !== 'chat') showToast('当前为“仅限聊天”，已清空附件。', 2600);
    }
    closeQuickModelMenu();
    renderConversation({ scrollBottom: isNearBottom() });
    updateRunningUI();
    if (state.optionsOpen) renderOptionsPanel();
  }

  async function submitInput() {
    if (state.runtime.running || state.sending || state.inspecting) return;
    var raw = els.input.value;
    var text = raw.trim();
    var pendingAttachments = state.attachments.slice();
    if (!IS_ANDROID && providerDisplay().permission.id === 'chat' && pendingAttachments.length) {
      showToast('当前权限为“仅限聊天”，不能发送图片或文件。', 3000);
      return;
    }
    if (!text && !pendingAttachments.length) {
      showToast(IS_ANDROID ? '先输入内容，或点回形针添加图片/文件再发送。' : '先输入内容，或拖入图片/文件再发送。');
      els.input.focus();
      return;
    }
    var attachmentPaths = pendingAttachments.map(function (a) { return a.path; });
    state.sending = true;
    updateControls();
    els.input.value = '';
    autoGrow();
    state.attachments = [];
    renderAttachmentBar();
    updateControls();
    try {
      var res = await api.sendMessage(text, attachmentPaths);
      if (!res || !res.ok) {
        if (!els.input.value.trim()) {
          els.input.value = raw;
          autoGrow();
        }
        if (!state.attachments.length && pendingAttachments.length) {
          state.attachments = pendingAttachments;
          renderAttachmentBar();
        }
        updateControls();
        showToast((res && res.error) || '发送失败，请稍后重试。', 3600);
        return;
      }
      var notes = [];
      if (res.context && res.context.title) {
        notes.push('已读取当前屏幕：' + trimText(res.context.title, 22) + (res.context.screenshot ? '（含截图）' : ''));
      }
      if (res.files && res.files.length) {
        notes.push('已读取 ' + res.files.length + ' 个文件');
      }
      if (notes.length) showToast(notes.join(' · '), 2200);
    } catch (err) {
      if (!els.input.value.trim()) {
        els.input.value = raw;
        autoGrow();
      }
      if (!state.attachments.length && pendingAttachments.length) {
        state.attachments = pendingAttachments;
        renderAttachmentBar();
      }
      updateControls();
      showToast('发送失败：' + (err && err.message ? err.message : '未知错误'));
    } finally {
      state.sending = false;
      updateControls();
      focusInput();
    }
  }

  async function cancelCurrent() {
    if (!state.runtime.running || state.cancelling) return;
    state.cancelling = true;
    updateControls();
    try {
      var res = await api.cancel();
      if (res && res.ok === false) {
        state.cancelling = false;
        updateControls();
      }
    } catch (_) {
      state.cancelling = false;
      updateControls();
    }
  }

  function autoGrow() {
    els.input.style.height = '20px';
    var next = Math.min(60, Math.max(20, els.input.scrollHeight));
    els.input.style.height = next + 'px';
    els.input.style.overflowY = els.input.scrollHeight > 60 ? 'auto' : 'hidden';
  }

  function focusInput() {
    try { els.input.focus({ preventScroll: true }); } catch (_) { els.input.focus(); }
  }

  function showToast(message, ms) {
    els.toast.textContent = message;
    els.toast.classList.add('show');
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      state.toastTimer = null;
      els.toast.classList.remove('show');
    }, ms || 2300);
  }

  async function copyText(text, okMessage) {
    try {
      var ok = await api.copyText(String(text == null ? '' : text));
      showToast(ok ? (okMessage || '已复制到剪贴板') : '复制失败');
    } catch (_) {
      showToast('复制失败');
    }
  }

  function closeImageViewer() {
    state.viewerImage = null;
    if (els.imageViewer) els.imageViewer.hidden = true;
    if (els.imageViewerImg) els.imageViewerImg.removeAttribute('src');
  }

  function openImageViewer(btn) {
    if (!btn || !els.imageViewer || !els.imageViewerImg) return;
    var msgEl = btn.closest ? btn.closest('.msg[data-id]') : null;
    if (!msgEl) return;
    var msg = null;
    for (var i = 0; i < state.conversation.length; i += 1) {
      if (state.conversation[i].id === msgEl.dataset.id) { msg = state.conversation[i]; break; }
    }
    var images = msg && msg.meta && Array.isArray(msg.meta.images) ? msg.meta.images : [];
    var image = images[Number(btn.getAttribute('data-preview-image'))];
    if (!image || typeof image.dataUrl !== 'string') return;
    state.viewerImage = image;
    els.imageViewerImg.src = image.dataUrl;
    els.imageViewerImg.alt = image.name || '图片';
    els.imageViewer.hidden = false;
    if (els.imageViewerClose) { try { els.imageViewerClose.focus(); } catch (_) { /* ignore */ } }
  }

  async function saveViewerImage() {
    if (!state.viewerImage) return;
    try {
      var res = await api.saveImage(state.viewerImage.dataUrl, state.viewerImage.name || 'navi-image');
      if (!res || !res.ok) showToast((res && res.error) || '保存图片失败。', 3200);
      else if (res.canceled) { /* user canceled */ }
      else showToast('图片已保存：' + trimText(res.path || '', 40), 2600);
    } catch (err) {
      showToast('保存图片失败：' + (err && err.message ? err.message : '未知错误'), 3200);
    }
  }

  function handleFeedClick(event) {
    var previewBtn = event.target.closest ? event.target.closest('[data-preview-image]') : null;
    if (previewBtn) {
      event.preventDefault();
      openImageViewer(previewBtn);
      return;
    }

    var link = event.target.closest ? event.target.closest('a[data-external]') : null;
    if (link) {
      event.preventDefault();
      api.openExternal(link.getAttribute('href'));
      return;
    }

    var settingsBtn = event.target.closest ? event.target.closest('[data-open-settings]') : null;
    if (settingsBtn) {
      api.openSettings();
      return;
    }

    var copyCode = event.target.closest ? event.target.closest('[data-copy-code]') : null;
    if (copyCode) {
      var block = copyCode.closest('.code-block');
      var code = block ? block.querySelector('pre code') : null;
      if (code) {
        var oldLabel = copyCode.textContent;
        copyText(code.textContent || '', '代码已复制').then(function () {
          copyCode.textContent = '已复制';
          setTimeout(function () { copyCode.textContent = oldLabel || '复制'; }, 1200);
        });
      }
      return;
    }

    var copyBtn = event.target.closest ? event.target.closest('[data-copy-answer]') : null;
    if (copyBtn) {
      var msgEl = copyBtn.closest('.msg[data-id]');
      if (!msgEl) return;
      var msg = null;
      for (var i = 0; i < state.conversation.length; i += 1) {
        if (state.conversation[i].id === msgEl.dataset.id) { msg = state.conversation[i]; break; }
      }
      if (!msg) return;
      if (msg.status === 'error') copyText(msg.error || msg.text || '', '错误信息已复制');
      else copyText(msg.text || '', msg.status === 'cancelled' ? '已复制的部分内容' : '回答已复制');
    }
  }

  function bindUi() {
    els.composer.addEventListener('submit', function (event) {
      event.preventDefault();
      if (state.runtime.running) cancelCurrent();
      else submitInput();
    });

    els.input.addEventListener('keydown', function (event) {
      // Android 软键盘的回车用于换行，发送统一走发送按钮；桌面维持回车发送。
      if (event.key === 'Enter' && !event.shiftKey && !IS_ANDROID) {
        if (event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        if (state.runtime.running) {
          showToast('当前任务仍在进行中，可点击右侧按钮停止。');
          return;
        }
        submitInput();
      }
    });

    els.input.addEventListener('input', function () {
      autoGrow();
      updateControls();
    });

    if (els.attachBtn) {
      els.attachBtn.addEventListener('click', function () {
        if (els.attachBtn.disabled) return;
        els.fileInput.value = '';
        els.fileInput.click();
      });
    }
    if (els.fileInput) {
      els.fileInput.addEventListener('change', function () {
        var files = Array.prototype.slice.call(els.fileInput.files || []);
        var paths = [];
        files.forEach(function (file) {
          var p = '';
          try { p = api.getPathForFile(file); } catch (_) { p = ''; }
          if (!p && file && file.path) p = file.path;
          if (p) paths.push(p);
        });
        els.fileInput.value = '';
        if (paths.length) addAttachmentsByPaths(paths);
        else if (files.length) showToast(IS_ANDROID ? '没有取得所选文件，请重新选择。' : '没有取得文件路径，请直接把文件拖进窗口再试。', 3200);
        focusInput();
      });
    }
    if (els.attachmentBar) {
      els.attachmentBar.addEventListener('click', function (event) {
        var btn = event.target.closest ? event.target.closest('[data-remove-attachment]') : null;
        if (!btn) return;
        removeAttachment(Number(btn.getAttribute('data-remove-attachment')));
      });
    }

    function isFileDrag(event) {
      var dt = event.dataTransfer;
      if (!dt) return false;
      var types = Array.prototype.slice.call(dt.types || []);
      return types.indexOf('Files') !== -1 || types.indexOf('application/x-navi-paths') !== -1;
    }
    window.addEventListener('dragenter', function (event) {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!IS_ANDROID && providerDisplay().permission.id === 'chat') {
        showDropOverlay(false);
        showToast('当前权限为“仅限聊天”，不能拖入图片或文件。', 2600);
        return;
      }
      state.dragDepth += 1;
      showDropOverlay(true);
    });
    window.addEventListener('dragover', function (event) {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      try { event.dataTransfer.dropEffect = (!IS_ANDROID && providerDisplay().permission.id === 'chat') ? 'none' : 'copy'; } catch (_) { /* ignore */ }
      if (IS_ANDROID || providerDisplay().permission.id !== 'chat') showDropOverlay(true);
    });
    window.addEventListener('dragleave', function (event) {
      if (els.dropOverlay.hidden) return;
      state.dragDepth = Math.max(0, state.dragDepth - 1);
      var out = event.clientX <= 0 || event.clientY <= 0 || event.clientX >= window.innerWidth || event.clientY >= window.innerHeight;
      if (state.dragDepth === 0 || out) {
        state.dragDepth = 0;
        showDropOverlay(false);
      }
    });
    window.addEventListener('drop', function (event) {
      event.preventDefault();
      event.stopPropagation();
      state.dragDepth = 0;
      showDropOverlay(false);
      var dt = event.dataTransfer;
      if (!dt) return;
      var paths = [];
      try {
        var files = Array.prototype.slice.call(dt.files || []);
        files.forEach(function (file) {
          var p = '';
          try { p = api.getPathForFile(file); } catch (_) { p = ''; }
          if (!p && file && file.path) p = file.path;
          if (p) paths.push(p);
        });
      } catch (_) { /* ignore */ }
      if (!paths.length) {
        try {
          var raw = dt.getData('application/x-navi-paths');
          if (raw) {
            var parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) paths = parsed.filter(function (x) { return typeof x === 'string' && x.trim(); });
          }
        } catch (_) { /* ignore */ }
      }
      if (paths.length) addAttachmentsByPaths(paths);
      else showToast('没有识别到文件路径，请改用回形针按钮选择文件。', 3200);
      focusInput();
    });
    window.addEventListener('dragend', function () {
      state.dragDepth = 0;
      showDropOverlay(false);
    });

    els.optionsBtn.addEventListener('click', function () { setOptionsOpen(!state.optionsOpen); });
    els.quickModel.addEventListener('change', commitQuickModel);
    els.quickModel.addEventListener('focus', function () { if (!state.quickModelMenuOpen) openQuickModelMenu(); });
    els.quickModel.addEventListener('click', function () { if (!state.quickModelMenuOpen) openQuickModelMenu(); });
    els.quickModel.addEventListener('input', function () { if (state.quickModelMenuOpen) closeQuickModelMenu(); });
    els.quickModel.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (!state.quickModelMenuOpen) openQuickModelMenu();
        var opts = els.quickModelMenu.querySelectorAll('.model-option');
        if (opts.length) {
          var activeOpt = els.quickModelMenu.querySelector('.model-option.active') || opts[0];
          activeOpt.focus();
        }
      } else if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        closeQuickModelMenu();
        commitQuickModel();
        focusInput();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (state.quickModelMenuOpen) {
          closeQuickModelMenu();
        } else {
          setOptionsOpen(false);
          focusInput();
        }
      }
    });
    els.quickModelToggle.addEventListener('click', function (event) {
      event.preventDefault();
      toggleQuickModelMenu();
    });
    els.quickModelMenu.addEventListener('click', function (event) {
      var opt = event.target.closest ? event.target.closest('.model-option') : null;
      if (!opt) return;
      selectQuickModel(opt.getAttribute('data-model'));
    });
    els.quickModelMenu.addEventListener('keydown', function (event) {
      var opts = Array.prototype.slice.call(els.quickModelMenu.querySelectorAll('.model-option'));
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
        closeQuickModelMenu();
      } else if (event.key === 'Tab') {
        closeQuickModelMenu();
      }
    });
    els.thinkingSeg.addEventListener('click', function (event) {
      var btn = event.target.closest ? event.target.closest('[data-thinking]') : null;
      if (btn) pickThinking(btn.getAttribute('data-thinking'));
    });
    els.quickPermission.addEventListener('change', function () { pickPermission(els.quickPermission.value); });
    els.quickFetchModelsBtn.addEventListener('click', fetchCurrentModels);
    els.quickManagePermission.addEventListener('click', function () { api.openSettings(); });

    document.addEventListener('pointerdown', function (event) {
      if (!state.optionsOpen) return;
      if (els.optionsPanel.contains(event.target) || els.optionsBtn.contains(event.target)) return;
      if (els.composer.contains(event.target) && event.target.closest && event.target.closest('.composer-actions')) return;
      setOptionsOpen(false);
    });
    document.addEventListener('pointerdown', function (event) {
      if (!state.quickModelMenuOpen) return;
      if ((els.quickModelCombo && els.quickModelCombo.contains(event.target)) || els.quickModelMenu.contains(event.target)) return;
      closeQuickModelMenu();
    });

    els.clearBtn.addEventListener('click', async function () {
      if (els.clearBtn.disabled) return;
      try { await api.clearConversation(); } catch (_) { /* ignore */ }
      state.live = null;
      state.cancelling = false;
      focusInput();
    });
    els.settingsBtn.addEventListener('click', function () { api.openSettings(); });
    els.hideBtn.addEventListener('click', function () { api.hideToTray(); });

    els.feed.addEventListener('click', handleFeedClick);
    els.feed.addEventListener('scroll', updateFeedTopFade, { passive: true });
    if (els.imageViewerClose) els.imageViewerClose.addEventListener('click', closeImageViewer);
    if (els.imageViewerSave) els.imageViewerSave.addEventListener('click', saveViewerImage);
    if (els.imageViewer) {
      els.imageViewer.addEventListener('click', function (event) {
        if (event.target === els.imageViewer) closeImageViewer();
      });
    }

    window.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        if (state.viewerImage) {
          closeImageViewer();
          focusInput();
        } else if (state.quickModelMenuOpen) {
          closeQuickModelMenu();
        } else if (state.optionsOpen) {
          setOptionsOpen(false);
          focusInput();
        } else {
          api.hideToTray();
        }
      }
    });
  }

  function observeStageSize() {
    function report() {
      state.resizeRaf = 0;
      updateFeedTopFade();
      var stageRect = els.stage.getBoundingClientRect();
      var h = Math.ceil(stageRect.height);
      if (!(h > 0)) return;
      var composerTop = Math.max(0, Math.round(els.composer.getBoundingClientRect().top - stageRect.top));
      var extra = 0;
      if (state.optionsOpen && els.optionsPanel && !els.optionsPanel.hidden) {
        var ps = getComputedStyle(els.optionsPanel);
        extra = Math.ceil(els.optionsPanel.getBoundingClientRect().height
          + (parseFloat(ps.marginTop) || 0) + (parseFloat(ps.marginBottom) || 0));
      }
      var key = h + '|' + composerTop + '|' + extra;
      if (key !== state.lastLayoutKey) {
        state.lastLayoutKey = key;
        api.resizeWindow(h, { composerTop: composerTop, extra: extra });
      }
    }
    var observer = new ResizeObserver(function () {
      if (state.resizeRaf) return;
      state.resizeRaf = requestAnimationFrame(report);
    });
    observer.observe(els.stage);
    window.addEventListener('load', report);
  }

  async function init() {
    els.stage = $('stage');
    els.feed = $('feed');
    els.toast = $('toast');
    els.attachmentBar = $('attachmentBar');
    els.attachBtn = $('attachBtn');
    els.fileInput = $('fileInput');
    els.dropOverlay = $('dropOverlay');
    els.optionsPanel = $('optionsPanel');
    els.composer = $('composer');
    els.dragHandle = $('dragHandle');
    els.input = $('input');
    els.providerName = $('providerName');
    els.providerModel = $('providerModel');
    els.thinkingLabel = $('thinkingLabel');
    els.permissionLabel = $('permissionLabel');
    els.statusDot = $('statusDot');
    els.optionsBtn = $('optionsBtn');
    els.clearBtn = $('clearBtn');
    els.settingsBtn = $('settingsBtn');
    els.hideBtn = $('hideBtn');
    els.quickPermission = $('quickPermission');
    els.quickManagePermission = $('quickManagePermission');
    if (IS_ANDROID) {
      els.hideBtn.title = '收起为悬浮球';
      els.hideBtn.setAttribute('aria-label', '收起为悬浮球');
      els.dragHandle.title = 'Navi';
      els.attachBtn.title = '添加图片或文件';
      els.attachBtn.setAttribute('aria-label', '添加图片或文件');
      els.optionsBtn.title = '模型 / 思考强度';
      els.optionsBtn.setAttribute('aria-label', '对话选项');
      els.permissionLabel.hidden = true;
      var permRow = els.quickPermission && els.quickPermission.closest ? els.quickPermission.closest('.opt-row') : null;
      if (permRow) permRow.style.display = 'none';
    }
    els.sendBtn = $('sendBtn');
    els.quickModel = $('quickModel');
    els.quickModelCombo = $('quickModelCombo');
    els.quickModelToggle = $('quickModelToggle');
    els.quickModelMenu = $('quickModelMenu');
    els.quickFetchModelsBtn = $('quickFetchModelsBtn');
    els.thinkingSeg = $('thinkingSeg');
    els.quickHint = $('quickHint');
    els.imageViewer = $('imageViewer');
    els.imageViewerImg = $('imageViewerImg');
    els.imageViewerSave = $('imageViewerSave');
    els.imageViewerClose = $('imageViewerClose');

    bindUi();
    observeStageSize();

    api.onConversationChanged(handleConversationChanged);
    api.onRuntimeChanged(handleRuntimeChanged);
    api.onLiveUpdate(handleLiveUpdate);
    api.onSettingsChanged(handleSettingsChanged);
    api.onFocusInput(function () { focusInput(); });

    try {
      var initial = await api.getState();
      state.settings = initial.settings;
      applyTheme(state.settings && state.settings.theme);
      state.catalog = initial.catalog || [];
      state.webVendors = initial.webVendors || [];
      state.thinkingOptions = initial.thinkingOptions || [];
      state.permissionOptions = initial.permissionOptions || [];
      state.conversation = initial.conversation || [];
      state.runtime = initial.runtime || { running: false, activeId: null };
      state.appInfo = initial.appInfo || null;
    } catch (err) {
      showToast('初始化失败：' + (err && err.message ? err.message : '未知错误'), 5000);
    }

    renderConversation({ scrollBottom: true });
    updateRunningUI();
    focusInput();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
