'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Only these few calls are exposed to the UI; it has no direct Node access.
contextBridge.exposeInMainWorld('wender', {
  getState: () => ipcRenderer.invoke('state:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  launch: () => ipcRenderer.invoke('game:launch'),
  recheck: () => ipcRenderer.invoke('game:recheck'),
  // the account: signed in to the launcher, never read off the computer
  refreshAccount: () => ipcRenderer.invoke('account:refresh'),
  // Discord: the browser does the signing in, and the code comes back here
  signInDiscord: () => ipcRenderer.invoke('account:signin-discord'),
  submitDiscordCode: (code) => ipcRenderer.invoke('account:discord-code', code),
  openDiscordSignIn: (url) => ipcRenderer.invoke('shell:open-discord-signin', url),
  joinDiscord: () => ipcRenderer.invoke('discord:join'),

  // sharing a look: the client's config as a code, and back
  copyConfig: () => ipcRenderer.invoke('config:copy'),
  saveConfigAs: () => ipcRenderer.invoke('config:saveAs'),
  importConfig: (code) => ipcRenderer.invoke('config:import', code),
  importConfigFile: () => ipcRenderer.invoke('config:importFile'),
  // the picture kept on disk, for when Discord's own URL will not load
  picture: () => ipcRenderer.invoke('account:picture'),
  cancelSignIn: () => ipcRenderer.invoke('account:cancel'),
  signOut: () => ipcRenderer.invoke('account:signout'),
  // something the main process decided to tell the window (account, sign-in, state)
  onPatch: (callback) => {
    const listener = (_event, patch) => callback(patch);
    ipcRenderer.on('app:patch', listener);
    return () => ipcRenderer.removeListener('app:patch', listener);
  },
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  // update progress pushed from the main process
  onUpdate: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('update:state', listener);
    return () => ipcRenderer.removeListener('update:state', listener);
  },
});
