'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const { createConfigStore, sanitize } = require('./lib/config');
const { createAccountStore, detectAccount, fetchSkin, isValidName } = require('./lib/account');
const bedrock = require('./lib/bedrock');

// 16:9, sized so the layout has room to breathe on a 1080p screen.
const WINDOW_WIDTH = 960;
const WINDOW_HEIGHT = 540;

let mainWindow = null;
let configStore = null;
let accountStore = null;
let minecraft = { installed: false, familyName: null };
let account = { signedIn: false, name: null, skin: null };

// In a packaged build the add-on lives in <resources>/addon,
// during development it is the sibling ../addon folder.
function getAddonDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'addon')
    : path.join(__dirname, '..', 'addon');
}

function getSkinCacheDir() {
  return path.join(app.getPath('userData'), 'skin-cache');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    minWidth: 800,
    minHeight: 450,
    resizable: true,
    title: 'Wender Client',
    backgroundColor: '#0d0a14',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Never let the UI navigate away or open new windows.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function currentState() {
  return {
    platformSupported: bedrock.isWindows(),
    minecraft,
    settings: configStore.load(),
    account,
    accounts: accountStore.load(),
  };
}

async function refreshMinecraft() {
  minecraft = await bedrock.detectMinecraft();
  return minecraft;
}

/**
 * Work out which account to show: one picked earlier, else whoever this PC is
 * signed in with. Falls back to the last known name with no skin.
 */
async function refreshAccount() {
  const saved = accountStore.load();
  if (saved.selected) {
    const skin = await fetchSkin(getSkinCacheDir(), saved.selected);
    account = { signedIn: true, name: saved.selected, source: 'manual', skin };
    return account;
  }
  account = await detectAccount(getSkinCacheDir());
  return account;
}

function registerIpc() {
  ipcMain.handle('state:get', () => currentState());

  ipcMain.handle('game:recheck', async () => {
    await Promise.all([refreshMinecraft(), refreshAccount()]);
    return currentState();
  });

  ipcMain.handle('settings:save', (_event, settings) => {
    configStore.save(settings);
    return currentState();
  });

  ipcMain.handle('account:refresh', async () => {
    await refreshAccount();
    return currentState();
  });

  // Pick an account name to show (from the history or typed in).
  ipcMain.handle('account:select', async (_event, name) => {
    const clean = typeof name === 'string' ? name.trim() : '';
    if (!isValidName(clean)) return currentState();
    accountStore.save({ selected: clean });
    await refreshAccount();
    return currentState();
  });

  // Back to whatever this PC is signed in with.
  ipcMain.handle('account:auto', async () => {
    accountStore.save({ selected: '' });
    await refreshAccount();
    return currentState();
  });

  ipcMain.handle('game:launch', async () => {
    if (!bedrock.isWindows()) {
      return { ok: false, message: 'The launcher only works on Windows.' };
    }
    if (!minecraft.installed) {
      await refreshMinecraft();
      if (!minecraft.installed) {
        return {
          ok: false,
          message: 'Minecraft Bedrock Edition for Windows was not found. Install it from the Microsoft Store first.',
        };
      }
    }

    const settings = sanitize(configStore.load());
    const notes = [];

    if (settings.installPacks) {
      try {
        const comMojang = bedrock.getComMojangDir(minecraft.familyName);
        const packs = await bedrock.installPacks(getAddonDir(), comMojang);
        if (packs.installed.length) notes.push(`Installed: ${packs.installed.join(', ')}`);
        if (packs.skipped.length) notes.push(`Skipped: ${packs.skipped.join('; ')}`);
      } catch (error) {
        notes.push(`Pack install failed: ${error.message}`);
      }
    }

    try {
      await shell.openExternal(bedrock.buildLaunchUrl(settings));
    } catch (error) {
      return { ok: false, message: `Could not start Minecraft: ${error.message}`, notes };
    }

    if (settings.closeOnLaunch) {
      setTimeout(() => app.quit(), 1500);
    }

    const who = account && account.name ? ` as ${account.name}` : '';
    return { ok: true, message: `Starting Minecraft${who}`, notes };
  });
}

// Only one launcher window at a time.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    configStore = createConfigStore(app.getPath('userData'));
    accountStore = createAccountStore(app.getPath('userData'));
    registerIpc();
    await Promise.all([refreshMinecraft(), refreshAccount()]);
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
}
