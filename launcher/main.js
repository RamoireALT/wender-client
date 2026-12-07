'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const { createConfigStore, sanitize } = require('./lib/config');
const { createAccountStore, detectAccount, fetchSkin, isValidName } = require('./lib/account');
const bedrock = require('./lib/bedrock');

// 16:9, sized so the layout has room to breathe on a 1080p screen.
const WINDOW_WIDTH = 960;
const WINDOW_HEIGHT = 540;

const UPDATE_CHECK_DELAY = 5000; // let the window show up first
const UPDATE_RECHECK_EVERY = 3 * 60 * 60 * 1000; // and every few hours while open

let mainWindow = null;
let configStore = null;
let accountStore = null;
let minecraft = { installed: false, familyName: null };
let account = { signedIn: false, name: null, skin: null };

// What the window shows about updates.
let updateState = {
  supported: false, // only an installed build can replace itself
  status: 'idle', // idle | checking | none | available | downloading | ready | error | dev
  version: app.getVersion(),
  latest: null,
  percent: 0,
  message: '',
};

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
    update: updateState,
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
  // Who this PC is signed in with, always, so the account list stays complete.
  const local = await detectAccount(getSkinCacheDir());
  const saved = accountStore.load();
  if (saved.selected) {
    const skin = await fetchSkin(getSkinCacheDir(), saved.selected);
    account = {
      signedIn: true,
      name: saved.selected,
      source: 'manual',
      skin,
      others: local.signedIn ? local.others : [],
    };
    return account;
  }
  account = local;
  return account;
}

/* ----------------------------------------------------------------- updates */

function setUpdateState(patch) {
  updateState = { ...updateState, ...patch };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update:state', updateState);
  }
}

/**
 * Auto-update from this project's GitHub releases.
 *
 * electron-updater reads the release feed the build was published with
 * (owner/repo in package.json > build > publish). The repository is private,
 * so a token is needed to read it — it is never written into the build:
 * the updater takes one from the GH_TOKEN / GITHUB_TOKEN environment
 * variable, which can be set for the launcher in Windows.
 * `private` is what tells it to use the authenticated GitHub API.
 */
function setupUpdater() {
  if (!app.isPackaged) {
    setUpdateState({ supported: false, status: 'dev', message: 'Updates only work in the installed build.' });
    return;
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.private = true;

  // electron-updater writes this into the build from package.json's publish
  // settings; without it there is no feed to ask.
  const feedConfig = path.join(process.resourcesPath, 'app-update.yml');
  if (!fs.existsSync(feedConfig)) {
    setUpdateState({
      supported: false,
      status: 'error',
      message: 'This build has no update feed configured.',
    });
    return;
  }

  setUpdateState({ supported: true, status: 'idle', version: app.getVersion() });

  autoUpdater.on('checking-for-update', () => setUpdateState({ status: 'checking', message: 'Checking for updates…' }));

  autoUpdater.on('update-available', (info) => {
    setUpdateState({
      status: 'available',
      latest: info && info.version ? info.version : null,
      percent: 0,
      message: `Version ${info && info.version ? info.version : 'newer'} is downloading…`,
    });
  });

  autoUpdater.on('update-not-available', () => {
    setUpdateState({ status: 'none', latest: null, percent: 0, message: '' });
  });

  autoUpdater.on('download-progress', (progress) => {
    const percent = Math.max(0, Math.min(100, Math.round(progress && progress.percent ? progress.percent : 0)));
    setUpdateState({ status: 'downloading', percent, message: `Downloading update… ${percent}%` });
  });

  autoUpdater.on('update-downloaded', (info) => {
    setUpdateState({
      status: 'ready',
      latest: info && info.version ? info.version : null,
      percent: 100,
      message: 'Update ready — it installs when the launcher closes.',
    });
  });

  autoUpdater.on('error', (error) => {
    const raw = String((error && (error.message || error)) || 'unknown error');
    let message = 'Could not check for updates.';
    if (/401|403|Not Found|404|authentication|token/i.test(raw)) {
      message = 'Update check failed: the repository is private, so the launcher needs a GitHub token (GH_TOKEN).';
    } else if (/ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|net::/i.test(raw)) {
      message = 'Update check failed: no connection to GitHub.';
    }
    setUpdateState({ status: 'error', message });
  });

  const check = () => {
    autoUpdater.checkForUpdates().catch(() => {
      // the 'error' event above already reports it
    });
  };

  setTimeout(check, UPDATE_CHECK_DELAY);
  setInterval(check, UPDATE_RECHECK_EVERY).unref?.();
}

/* -------------------------------------------------------------------- ipc */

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

  ipcMain.handle('update:check', async () => {
    if (!app.isPackaged) return updateState;
    setUpdateState({ status: 'checking', message: 'Checking for updates…' });
    try {
      await autoUpdater.checkForUpdates();
    } catch {
      // reported through the error event
    }
    return updateState;
  });

  // Restart into the downloaded version. Only ever on the user's click.
  ipcMain.handle('update:install', () => {
    if (updateState.status !== 'ready') return { ok: false };
    setImmediate(() => autoUpdater.quitAndInstall(false, true));
    return { ok: true };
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
    setupUpdater();
    await Promise.all([refreshMinecraft(), refreshAccount()]);
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
}
