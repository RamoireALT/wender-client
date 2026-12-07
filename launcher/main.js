'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const { createConfigStore, sanitize } = require('./lib/config');
const bedrock = require('./lib/bedrock');

let mainWindow = null;
let configStore = null;
let minecraft = { installed: false, familyName: null };

// In a packaged build the add-on lives in <resources>/addon,
// during development it is the sibling ../addon folder.
function getAddonDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'addon')
    : path.join(__dirname, '..', 'addon');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 520,
    height: 640,
    resizable: false,
    title: 'Wender Client',
    backgroundColor: '#0f1117',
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
  };
}

async function refreshMinecraft() {
  minecraft = await bedrock.detectMinecraft();
  return minecraft;
}

function registerIpc() {
  ipcMain.handle('state:get', () => currentState());

  ipcMain.handle('game:recheck', async () => {
    await refreshMinecraft();
    return currentState();
  });

  ipcMain.handle('settings:save', (_event, settings) => {
    configStore.save(settings);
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

    const target = settings.serverHost
      ? `Starting Minecraft and connecting to ${settings.serverHost}:${settings.serverPort}`
      : 'Starting Minecraft';
    return { ok: true, message: target, notes };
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
    registerIpc();
    await refreshMinecraft();
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
}
