'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('desktopAPI', {
  // Shared
  getState: () => ipcRenderer.invoke('app:get-state'),
  copyText: (text) => ipcRenderer.invoke('app:copy', text),
  saveImage: (dataUrl, name) => ipcRenderer.invoke('jimi:save-image', dataUrl, name),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  openSettings: () => ipcRenderer.invoke('app:open-settings'),
  quitApp: () => ipcRenderer.send('app:quit'),
  onSettingsChanged: (callback) => subscribe('settings:changed', callback),
  updateOptions: (draft) => ipcRenderer.invoke('app:update-options', draft),
  listCurrentModels: () => ipcRenderer.invoke('app:list-models'),

  // Main floating window
  sendMessage: (text, attachments) => ipcRenderer.invoke('chat:send', text, attachments),
  inspectFiles: (paths) => ipcRenderer.invoke('files:inspect', paths),
  getPathForFile: (file) => {
    try {
      if (webUtils && typeof webUtils.getPathForFile === 'function') {
        const p = webUtils.getPathForFile(file);
        if (p) return p;
      }
    } catch (_) { /* fall through */ }
    return file && typeof file.path === 'string' ? file.path : '';
  },
  cancel: () => ipcRenderer.invoke('chat:cancel'),
  clearConversation: () => ipcRenderer.invoke('chat:clear'),
  resizeWindow: (height, metrics) => ipcRenderer.send('window:resize', height, metrics),
  hideToTray: () => ipcRenderer.send('window:hide'),
  onConversationChanged: (callback) => subscribe('conversation:changed', callback),
  onLiveUpdate: (callback) => subscribe('chat:live', callback),
  onRuntimeChanged: (callback) => subscribe('runtime:changed', callback),
  onFocusInput: (callback) => subscribe('window:focus-input', callback),

  // Settings window
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (draft) => ipcRenderer.invoke('settings:save', draft),
  testProvider: (draft) => ipcRenderer.invoke('settings:test', draft),
  listModels: (draft) => ipcRenderer.invoke('settings:models', draft),
  webLogin: (vendor) => ipcRenderer.invoke('web:login', vendor),
  webLogout: (vendor) => ipcRenderer.invoke('web:logout', vendor),
  onWebAuthChanged: (callback) => subscribe('settings:changed', callback),
  closeSettings: () => ipcRenderer.send('settings:close'),
  chooseDirectory: (initialPath) => ipcRenderer.invoke('settings:choose-directory', initialPath),
});
