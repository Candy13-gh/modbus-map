'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  settings: {
    load: () => ipcRenderer.invoke('settings:load'),
  },
  engine: {
    start: (cfg) => ipcRenderer.invoke('engine:start', cfg),
    stop: () => ipcRenderer.invoke('engine:stop'),
    onData: (cb) => ipcRenderer.on('engine:data', (_e, d) => cb(d)),
    onStatus: (cb) => ipcRenderer.on('engine:status', (_e, d) => cb(d)),
    onFrame: (cb) => ipcRenderer.on('engine:frame', (_e, d) => cb(d)),
    write: (req) => ipcRenderer.invoke('engine:write', req),
  },
  serial: {
    list: () => ipcRenderer.invoke('serial:list'),
  },
  file: {
    pathFor: (file) => {
      try {
        return webUtils.getPathForFile(file) || '';
      } catch (_) {
        return '';
      }
    },
  },
  config: {
    save: (data) => ipcRenderer.invoke('config:save', data),
    writeTo: (filePath, data) => ipcRenderer.invoke('config:write', filePath, data),
    load: () => ipcRenderer.invoke('config:load'),
    importMbp: (name, bytes) => ipcRenderer.invoke('config:import-mbp', name, bytes),
    exportMbp: (data) => ipcRenderer.invoke('config:export-mbp', data),
  },
  onMenuSettings: (cb) => ipcRenderer.on('menu:settings', (_e, tab) => cb(tab)),
  onFileMenu: (cb) => ipcRenderer.on('menu:file', (_e, action) => cb(action)),
  clipboard: {
    write: (text) => ipcRenderer.invoke('clipboard:write', String(text)),
    read: () => ipcRenderer.invoke('clipboard:read'),
  },
  ui: {
    setCaptureMode: (v) => ipcRenderer.send('ui:capture-mode', !!v),
    onShortcut: (cb) => ipcRenderer.on('edit:shortcut', (_e, k) => cb(k)),
    setDirty: (v) => ipcRenderer.send('ui:dirty', !!v),
    saveResult: (ok) => ipcRenderer.send('ui:save-result', !!ok),
    setTitle: (t) => ipcRenderer.send('ui:title', String(t || '')),
    showError: (message, detail) => ipcRenderer.invoke('ui:error', message, detail),
    confirm: (opts) => ipcRenderer.invoke('ui:confirm', opts),
  },
  info: { version: '0.1.0', platform: process.platform },
});
