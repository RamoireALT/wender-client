'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Only these few calls are exposed to the UI; it has no direct Node access.
contextBridge.exposeInMainWorld('wender', {
  getState: () => ipcRenderer.invoke('state:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  launch: () => ipcRenderer.invoke('game:launch'),
  recheck: () => ipcRenderer.invoke('game:recheck'),
  refreshAccount: () => ipcRenderer.invoke('account:refresh'),
  selectAccount: (name) => ipcRenderer.invoke('account:select', name),
  autoAccount: () => ipcRenderer.invoke('account:auto'),
});
