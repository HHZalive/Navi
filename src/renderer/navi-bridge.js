/* Navi Android WebView 桥（由 src/renderer 同步到 APK assets，桌面版加载时为无操作）。
 * 原生侧通过 WebViewCompat.addWebMessageListener 注入 window.NaviHost（只有 postMessage 一个方法）。
 * 本文件把 window.desktopAPI 的 29 个方法逐一映射为带 id 的异步请求；事件由原生 evaluateJavascript 回调
 * window.__naviBridgeEmit 分发。CSP 仍为 connect-src 'none'：网络、文件、密钥全部留在原生层。 */
(function () {
  'use strict';
  var host = window.NaviHost;
  if (!host || typeof host.postMessage !== 'function' || window.desktopAPI) return;

  var pending = {};
  var listeners = {};
  var seq = 1;

  window.__NAVI_ANDROID__ = true;
  window.__naviFiles = window.__naviFiles || {};
  try { document.documentElement.setAttribute('data-platform', 'android'); } catch (_) { /* ignore */ }

  // 从悬浮球进入时原生传入 ?overlay=1：页面背景透明，只保留底部输入框/消息，上方显示原屏幕。
  function setOverlayMode(enabled) {
    try {
      if (enabled) document.documentElement.setAttribute('data-overlay', '1');
      else document.documentElement.removeAttribute('data-overlay');
    } catch (_) { /* ignore */ }
  }
  if (/[?&]overlay=1(?:&|$)/.test(window.location.search || '')) setOverlayMode(true);
  window.__naviSetOverlayMode = setOverlayMode;

  // 原生文件选择器把选中的文件复制到应用私有目录后，用唯一显示名调用本函数登记“显示名 -> 沙盒路径”。
  window.__naviPicked = function (pairs) {
    if (!pairs || typeof pairs !== 'object') return;
    Object.keys(pairs).forEach(function (name) { window.__naviFiles[name] = pairs[name]; });
  };

  window.__naviBridgeReceive = function (raw) {
    var msg;
    try { msg = JSON.parse(raw); } catch (_) { return; }
    if (!msg || typeof msg.id !== 'number') return;
    var entry = pending[msg.id];
    if (!entry) return;
    delete pending[msg.id];
    if (msg.ok) entry.resolve(msg.result === undefined ? null : msg.result);
    else entry.reject(new Error(msg.error || '原生操作失败'));
  };

  window.__naviBridgeEmit = function (name, payload) {
    var list = listeners[name];
    if (!list || !list.length) return;
    list.slice().forEach(function (cb) {
      try { cb(payload); } catch (err) { if (window.console) console.error(err); }
    });
  };

  function invoke(method, args) {
    return new Promise(function (resolve, reject) {
      var id = seq++;
      pending[id] = { resolve: resolve, reject: reject };
      try {
        host.postMessage(JSON.stringify({ id: id, method: method, args: args || [] }));
      } catch (err) {
        delete pending[id];
        reject(err);
      }
    });
  }

  // 应用回到前台（页面重新可见）时派发 DOM 事件，供设置页刷新无障碍服务等系统状态。
  subscribe('app:resumed', function (payload) {
    try { document.dispatchEvent(new CustomEvent('navi:resumed', { detail: payload || {} })); } catch (_) { /* ignore */ }
  });

  function subscribe(name, cb) {
    if (typeof cb !== 'function') return function () {};
    (listeners[name] = listeners[name] || []).push(cb);
    return function () {
      var list = listeners[name];
      if (!list) return;
      var idx = list.indexOf(cb);
      if (idx >= 0) list.splice(idx, 1);
    };
  }

  window.desktopAPI = {
    getState: function () { return invoke('getState', []); },
    copyText: function (text) { return invoke('copyText', [text]); },
    saveImage: function (dataUrl, name) { return invoke('saveImage', [dataUrl, name]); },
    openExternal: function (url) { return invoke('openExternal', [url]); },
    openSettings: function () { return invoke('openSettings', []); },
    quitApp: function () { return invoke('quitApp', []); },
    onSettingsChanged: function (cb) { return subscribe('settings:changed', cb); },
    updateOptions: function (draft) { return invoke('updateOptions', [draft]); },
    listCurrentModels: function () { return invoke('listCurrentModels', []); },
    sendMessage: function (text, attachments) { return invoke('sendMessage', [text, attachments || []]); },
    inspectFiles: function (paths) { return invoke('inspectFiles', [paths || []]); },
    // DOM File 对象无法跨桥序列化：原生在文件选择完成时用 __naviPicked 登记显示名到沙盒路径的映射。
    getPathForFile: function (file) {
      var name = file && typeof file.name === 'string' ? file.name : '';
      return (name && window.__naviFiles && window.__naviFiles[name]) || '';
    },
    cancel: function () { return invoke('cancel', []); },
    clearConversation: function () { return invoke('clearConversation', []); },
    resizeWindow: function (height, metrics) { return invoke('resizeWindow', [height, metrics]); },
    hideToTray: function () { return invoke('hideToTray', []); },
    onConversationChanged: function (cb) { return subscribe('conversation:changed', cb); },
    onLiveUpdate: function (cb) { return subscribe('chat:live', cb); },
    onRuntimeChanged: function (cb) { return subscribe('runtime:changed', cb); },
    onFocusInput: function (cb) { return subscribe('focus:input', cb); },
    getSettings: function () { return invoke('getSettings', []); },
    saveSettings: function (draft) { return invoke('saveSettings', [draft]); },
    testProvider: function (draft) { return invoke('testProvider', [draft]); },
    listModels: function (draft) { return invoke('listModels', [draft]); },
    webLogin: function (vendorId) { return invoke('webLogin', [vendorId]); },
    webLogout: function () { return invoke('webLogout', []); },
    closeSettings: function () { return invoke('closeSettings', []); },
    chooseDirectory: function (initialPath) { return invoke('chooseDirectory', [initialPath]); },
    onWebAuthChanged: function (cb) { return subscribe('web:auth', cb); },

    // Android 独有（桌面版不存在）：打开系统无障碍设置，由 NaviAccessibilityService 实验版使用。
    androidOpenAccessibilitySettings: function () { return invoke('androidOpenAccessibilitySettings', []); },
  };
})();