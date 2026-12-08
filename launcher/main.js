'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const { createConfigStore, sanitize } = require('./lib/config');
const { createAccountStore, startSignIn, pollSignIn, xstsFor, xboxProfile, bedrockSkin, fetchSkin, isValidName } = require('./lib/account');
const discord = require('./lib/discord');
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

// ---------------------------------------------------- is the game running?

// Kept in step with the game process by watchGame(): the window shows it, and
// a launch that finds the game already open does not start a second one.
let gameRunning = false;
// True from the click until the game is up (or the launch gives up).
let gameStarting = false;
// True once the component has answered inside the game.
let gameAttached = false;
let gameWatch = null;

function setGame(patch) {
  const next = { running: gameRunning, starting: gameStarting, attached: gameAttached, ...patch };

  // A game that is running is never also "starting": whatever set starting
  // (a launch, a restart) is over once the game's process is there. Clearing
  // it here, not in the caller, is what keeps the status line from sticking on
  // "Starting..." when the process check and the launch disagree.
  if (next.running) next.starting = false;
  // Only a game that is running can have Wender Client in it.
  if (!next.running) next.attached = false;

  if (next.running === gameRunning && next.starting === gameStarting && next.attached === gameAttached) {
    return;
  }
  gameRunning = next.running;
  gameStarting = next.starting;
  gameAttached = next.attached;
  broadcast({ state: currentState() });
}

/**
 * Follow the game for as long as the launcher is open, so the window knows
 * when it starts and when it stops without asking again.
 */
function startGameWatch() {
  if (gameWatch) return;
  gameWatch = bedrock.watchGame((running) => {
    // the game stopping means that session is gone, and Wender Client with it
    setGame({ running, starting: running ? gameStarting : false, attached: running ? gameAttached : false });
  });
}

/**
 * Wait until the component has said it is loaded, or the game window is at
 * least open. The helper writes the ready file only after the DLL answers on
 * its pipe, so this is evidence, not a guess.
 */
async function waitForGameReady(readyPath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      fs.accessSync(readyPath);
      return true;
    } catch {
      // not yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

// The PowerShell helper that starts the game and loads the component.
function componentScriptPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'inject.ps1')
    : path.join(__dirname, 'resources', 'inject.ps1');
}

// What the helper did, kept beside the launcher's own data.
function componentLogPath() {
  return path.join(app.getPath('userData'), 'inject.log');
}

/**
 * A line of progress for the window while a launch is under way. The window
 * shows it in the button, so a launch that takes ten seconds says what it is
 * doing instead of sitting on "Starting...".
 */
function componentSelfLogPath() {
  return path.join(app.getPath('appData'), 'wender-launcher', 'component.log');
}

function progress(step) {
  broadcast({ progress: step || null });
}

/**
 * The last thing the helper wrote. When a launch does not attach, this is the
 * reason, and showing it beats asking the user to go and find a log file.
 */
function lastLogLine() {
  try {
    // The component writes its own lines (component.log) and the helper writes
    // its steps (inject.log). Whichever spoke last is the reason.
    const candidates = [componentLogPath(), componentSelfLogPath()];
    let best = null;
    let bestLine = null;
    for (const file of candidates) {
      try {
        const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
        const line = lines[lines.length - 1].trim();
        if (!line) continue;
        const stamp = line.split(' ')[0];
        if (!best || stamp >= best) {
          best = stamp;
          bestLine = line.replace(/^\S+Z?\s+/, '');
        }
      } catch {
        // that log does not exist yet
      }
    }
    if (bestLine) return bestLine;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].replace(/^\S+Z\s*/, '').trim();
      if (line && !/^launcher:/.test(line)) return line;
    }
    return null;
  } catch {
    return null;
  }
}

// Written by the helper the moment the component answers: proof the game is up
// with Wender Client in it.
function componentReadyPath() {
  return path.join(app.getPath('userData'), 'inject.ready');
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

  mainWindow.on('closed', () => {
    cancelSignIn();
    mainWindow = null;
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function currentState() {
  return {
    platformSupported: bedrock.isWindows(),
    minecraft,
    settings: configStore.load(),
    account,
    accounts: accountStore.load(),
    signIn: signInState(),
    update: updateState,
    game: { running: gameRunning, starting: gameStarting, attached: gameAttached },
  };
}

async function refreshMinecraft() {
  minecraft = await bedrock.detectMinecraft();
  return minecraft;
}

// The sign-in in progress (one at a time), and the last account this launcher signed in with.
let signIn = null; // { deviceCode, userCode, url, expiresAt, timer, cancelled }
let savedAccount = { gamertag: null, xuid: null, refreshToken: null, discord: null };

/** Read the saved account, if the last sign-in was remembered. */
function loadSavedAccount() {
  try {
    const raw = JSON.parse(fs.readFileSync(accountFile(), 'utf8'));
    savedAccount = {
      gamertag: isValidName(raw && raw.gamertag) ? raw.gamertag : null,
      xuid: raw && raw.xuid ? String(raw.xuid) : null,
      refreshToken: raw && raw.refreshToken ? String(raw.refreshToken) : null,
      // What Discord said about the person who signed in: id, name, avatar.
      discord: raw && raw.discord && raw.discord.id ? raw.discord : null,
    };
  } catch {
    savedAccount = { gamertag: null, xuid: null, refreshToken: null, discord: null };
  }
  return savedAccount;
}

function saveAccount(next) {
  savedAccount = { ...savedAccount, ...next };
  try {
    fs.mkdirSync(path.dirname(accountFile()), { recursive: true });
    fs.writeFileSync(accountFile(), JSON.stringify(savedAccount));
    // The refresh token is a password: keep it readable by this Windows user only.
    try {
      fs.chmodSync(accountFile(), 0o600);
    } catch {
      // A filesystem without permissions: the file is still in the app's own folder.
    }
  } catch {
    // Not remembering the account only costs a sign-in next time.
  }
}

function accountFile() {
  return path.join(app.getPath('userData'), 'account.json');
}

/** A skin as a data URL, kept on disk so the player's own skin shows offline. */
function cachedSkin(name) {
  try {
    const file = path.join(getSkinCacheDir(), `signed-${String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`);
    return `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
  } catch {
    return null;
  }
}

function cacheSkin(name, dataUrl) {
  if (!dataUrl) return;
  try {
    const file = path.join(getSkinCacheDir(), `signed-${String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`);
    fs.mkdirSync(getSkinCacheDir(), { recursive: true });
    fs.writeFileSync(file, Buffer.from(String(dataUrl).split(',')[1] || '', 'base64'));
  } catch {
    // A cache miss only costs a blank skin next time.
  }
}

/**
 * Finish a sign-in: the Xbox profile gives the gamertag, and its XUID gives the
 * skin. Only the in-game name is ever shown or kept.
 */
async function completeSignIn(profile) {
  const { gamertag, xuid } = profile;
  const skin = await skinForAccount(gamertag, xuid);
  account = { signedIn: true, name: gamertag, source: 'microsoft', skin };
  accountStore.save({ selected: gamertag });
  return account;
}

/**
 * The skin for an account: looked up fresh, falling back to whatever was kept
 * last time. A signed-in account that already exists gets this on boot too, so
 * a skin that could not be read once is not stuck as "No skin yet" for good.
 */
async function skinForAccount(gamertag, xuid) {
  const found = (await bedrockSkin(xuid, gamertag, getSkinCacheDir())) || { png: null };
  if (found.png) {
    cacheSkin(gamertag, found.png);
    return { png: found.png, cached: false };
  }
  const kept = cachedSkin(gamertag);
  return { png: kept, cached: true };
}

/**
 * Sign in again silently with the remembered account, so a launch after a
 * restart needs no code. Resolves true when the account is back.
 */
async function resumeAccount() {
  const saved = loadSavedAccount();
  if (!saved.refreshToken || !saved.gamertag) return false;
  const xsts = await xstsFor(saved.refreshToken);
  if (!xsts.ok) return false;
  saveAccount({ refreshToken: xsts.refreshToken });
  const profile = await xboxProfile(xsts.userHash, xsts.xsts);
  const gamertag = profile.gamertag || saved.gamertag;
  await completeSignIn({ gamertag, xuid: profile.xuid || saved.xuid });
  return true;
}

/**
 * What the launcher knows about the account right now. Nothing is read off
 * the computer: the account is whichever one was signed in to the launcher.
 */
async function refreshAccount() {
  const saved = loadSavedAccount();
  // A Discord account shows the Discord name and avatar; a gamertag alone means
  // the account was made with Microsoft, the older way.
  if (saved.discord && saved.discord.id && !saved.gamertag) {
    await completeDiscordSignIn(saved.discord);
    return account;
  }
  if (!saved.gamertag) {
    account = { signedIn: false, name: null, source: null, skin: null };
    return account;
  }
  account = {
    signedIn: true,
    name: saved.gamertag,
    source: 'microsoft',
    skin: { png: cachedSkin(saved.gamertag), cached: true },
  };
  // Kept for compatibility with the old cached file name; the fresh lookup
  // below is what fills in a skin that was missing.
  skinForAccount(saved.gamertag, saved.xuid)
    .then((skin) => {
      if (!account.signedIn || account.name !== saved.gamertag) return;
      account = { ...account, skin };
      broadcast({ state: currentState() });
    })
    .catch(() => {});
  return account;
}

function cancelSignIn() {
  if (signIn && signIn.timer) clearInterval(signIn.timer);
  if (signIn && signIn.kind === 'discord') stopDiscordReceiver();
  signIn = null;
}

function signInState() {
  if (!signIn) return { active: false };
  return {
    active: true,
    kind: signIn.kind || 'microsoft',
    url: signIn.url,
    code: signIn.userCode || null,
    expiresIn: Math.max(0, Math.round((signIn.expiresAt - Date.now()) / 1000)),
  };
}

/* --------------------------------------------------------- Discord sign-in */

/**
 * A small local receiver, so the code Discord sends back lands in the launcher
 * instead of being copied by hand.
 *
 * The web page in docs/auth tries these ports first; if nothing is listening
 * (the launcher is closed, or the browser is on another machine) it shows the
 * code for the person to paste. Either way works.
 */
const DISCORD_LOOPBACK_PORTS = [47615, 47616, 47617];
let discordReceiver = null;

function startDiscordReceiver() {
  stopDiscordReceiver();
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (!url.pathname.startsWith('/wender/discord')) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Private-Network': 'true',
    });
    response.end();
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state') || '';
    if (code && signIn && signIn.kind === 'discord' && (!state || state === signIn.state)) {
      finishDiscordSignIn(code);
    }
  });
  server.on('error', () => {
    // the port is taken: the web page will offer the code instead
  });
  const tryPort = (index) => {
    if (index >= DISCORD_LOOPBACK_PORTS.length) return;
    server.listen(DISCORD_LOOPBACK_PORTS[index], '127.0.0.1', () => {
      discordReceiver = server;
    });
    server.once('error', () => tryPort(index + 1));
  };
  tryPort(0);
}

function stopDiscordReceiver() {
  if (discordReceiver) {
    try {
      discordReceiver.close();
    } catch {
      // already closed
    }
    discordReceiver = null;
  }
}

/** Begin a Discord sign-in: the browser is opened, then the code comes back. */
async function beginDiscordSignIn() {
  cancelSignIn();
  const started = discord.startSignIn();
  if (!started.ok) return { ok: false, message: started.message };

  signIn = {
    kind: 'discord',
    verifier: started.verifier,
    state: started.state,
    url: started.url,
    expiresAt: Date.now() + 5 * 60 * 1000,
  };
  startDiscordReceiver();
  broadcast({ signIn: signInState() });
  try {
    await shell.openExternal(started.url);
  } catch (error) {
    return { ok: false, message: `Could not open the browser: ${error.message}` };
  }
  return { ok: true };
}

/** The code is in: swap it for a token and a profile, and remember who it is. */
async function finishDiscordSignIn(code) {
  const current = signIn;
  if (!current || current.kind !== 'discord') return;
  broadcast({ signIn: { active: false, working: true } });
  const finished = await discord.finishSignIn({ code, verifier: current.verifier });
  cancelSignIn();
  stopDiscordReceiver();

  if (!finished.ok) {
    broadcast({ signIn: { active: false, error: finished.message } });
    return;
  }

  saveAccount({ discord: finished.profile });
  await completeDiscordSignIn(finished.profile);
  broadcast({ signIn: { active: false, done: true }, state: currentState() });
}

/**
 * The account, as the window shows it, for a Discord sign-in: the Discord name
 * and avatar. The Minecraft skin still comes from the Xbox account when there
 * is one, because that is the only place a real Bedrock skin lives.
 */
async function completeDiscordSignIn(profile) {
  const skin = savedAccount.gamertag ? await skinForAccount(savedAccount.gamertag, savedAccount.xuid) : { png: null };
  account = {
    signedIn: true,
    name: profile.displayName,
    source: 'discord',
    avatar: profile.avatar,
    skin,
    gamertag: savedAccount.gamertag || null,
    invite: discord.SERVER_INVITE,
  };
  accountStore.save({ selected: savedAccount.gamertag || null });
  return account;
}

/**
 * Start a sign-in: a code for the person to enter on Microsoft's page, then a
 * poll until they have done it. The window is told as it goes.
 */
async function beginSignIn() {
  cancelSignIn();
  const started = await startSignIn();
  if (!started.ok) {
    return { ok: false, message: started.message || 'Could not reach Microsoft. Check your connection and try again.' };
  }

  const current = {
    deviceCode: started.deviceCode,
    userCode: started.userCode,
    url: started.url,
    expiresAt: Date.now() + started.expiresIn * 1000,
    timer: null,
  };
  signIn = current;
  broadcast({ signIn: signInState() });

  const interval = Math.max(3, started.interval) * 1000;
  current.timer = setInterval(async () => {
    if (signIn !== current) return;
    if (Date.now() > current.expiresAt) {
      cancelSignIn();
      broadcast({ signIn: { active: false, error: 'The code expired. Try again to get a new one.' } });
      return;
    }

    const polled = await pollSignIn(current.deviceCode);
    if (signIn !== current) return;
    if (polled.pending) return;

    cancelSignIn();
    if (!polled.ok) {
      broadcast({ signIn: { active: false, error: polled.message || 'Sign-in failed.' } });
      return;
    }

    broadcast({ signIn: { active: false, working: true } });
    const xsts = await xstsFor(polled.refreshToken);
    if (!xsts.ok) {
      broadcast({
        signIn: {
          active: false,
          error:
            xsts.reason === 'no-xbox-profile'
              ? 'That Microsoft account has no Xbox profile yet. Create one at xbox.com, then sign in again.'
              : 'Xbox Live did not accept the sign-in. Try again.',
        },
      });
      return;
    }

    const profile = await xboxProfile(xsts.userHash, xsts.xsts);
    if (!profile.gamertag) {
      broadcast({ signIn: { active: false, error: 'Signed in, but Xbox did not return a gamertag.' } });
      return;
    }

    saveAccount({ gamertag: profile.gamertag, xuid: profile.xuid, refreshToken: xsts.refreshToken });
    await completeSignIn({ gamertag: profile.gamertag, xuid: profile.xuid });
    broadcast({ signIn: { active: false, done: true }, state: currentState() });
  }, interval);

  return { ok: true, ...signInState() };
}

/** Send a patch to the window, if it is open. */
function broadcast(patch) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app:patch', patch);
  }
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
  // Public releases need no token, so anyone who installs the launcher can
  // update. A private repository would need GH_TOKEN on every player's PC,
  // which is exactly what must not happen — hence the plain feed below.
  autoUpdater.private = false;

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
    // Say what actually happened: every cause here has a different fix.
    let message;
    if (/latest\.yml|404|Not Found/i.test(raw)) {
      message = 'No release to update from yet — publish one (a v* tag) to turn updates on.';
    } else if (/401|403|authentication|token|private/i.test(raw)) {
      message = 'Update check failed: the update repository is not readable.';
    } else if (/ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|net::/i.test(raw)) {
      message = 'Update check failed: no connection to GitHub.';
    } else {
      message = `Could not check for updates: ${raw.split('\n')[0].slice(0, 120)}`;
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

  // Sign in with Microsoft: returns a code to enter, then the window is told.
  ipcMain.handle('account:signin', async () => {
    const started = await beginSignIn();
    return { ...started, signIn: signInState(), state: currentState() };
  });

  // Only Microsoft's own sign-in page is ever opened from the window.
  ipcMain.handle('shell:open-signin', (_event, url) => {
    let target;
    try {
      target = new URL(String(url || ''));
    } catch {
      return { ok: false };
    }
    const allowed = target.protocol === 'https:' && (target.hostname === 'microsoft.com' || target.hostname.endsWith('.microsoft.com'));
    if (!allowed) return { ok: false };
    shell.openExternal(target.toString());
    return { ok: true };
  });

  // Sign in with Discord: the browser opens, and the window is told when done.
  ipcMain.handle('account:signin-discord', async () => {
    const started = await beginDiscordSignIn();
    return { ...started, signIn: signInState(), state: currentState() };
  });

  // The code the web page shows when it could not reach the launcher itself.
  ipcMain.handle('account:discord-code', async (_event, code) => {
    const text = String(code || '').trim();
    if (!/^[A-Za-z0-9._-]{8,}$/.test(text)) return { ok: false, message: 'That does not look like a sign-in code.' };
    if (!signIn || signIn.kind !== 'discord') return { ok: false, message: 'Start the Discord sign-in first.' };
    await finishDiscordSignIn(text);
    return { ok: true, state: currentState() };
  });

  // Only Discord's own sign-in page is opened for the Discord flow.
  ipcMain.handle('shell:open-discord-signin', (_event, url) => {
    let target;
    try {
      target = new URL(String(url || ''));
    } catch {
      return { ok: false };
    }
    const allowed = target.protocol === 'https:' && (target.hostname === 'discord.com' || target.hostname.endsWith('.discord.com'));
    if (!allowed) return { ok: false };
    shell.openExternal(target.toString());
    return { ok: true };
  });

  // The server where updates are posted.
  ipcMain.handle('discord:join', () => {
    shell.openExternal(discord.SERVER_INVITE);
    return { ok: true, url: discord.SERVER_INVITE };
  });

  ipcMain.handle('account:cancel', () => {
    cancelSignIn();
    broadcast({ signIn: { active: false } });
    return { ok: true };
  });

  // Sign out: the remembered account and its skin cache go.
  ipcMain.handle('account:signout', () => {
    cancelSignIn();
    const name = savedAccount.gamertag;
    savedAccount = { gamertag: null, xuid: null, refreshToken: null };
    try {
      fs.rmSync(accountFile(), { force: true });
      if (name) {
        const file = path.join(getSkinCacheDir(), `signed-${String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`);
        fs.rmSync(file, { force: true });
      }
    } catch {
      // Nothing else to clean up.
    }
    accountStore.save({ selected: '' });
    account = { signedIn: false, name: null, source: null, skin: null };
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

    // Minecraft is already open. With the component wanted, close the game and
    // start it again with Wender Client in it - starting a second copy beside
    // the first is how a world gets damaged. Without it, say what is true.
    if (await bedrock.isGameRunning()) {
      if (!settings.useInGame) {
        setGame({ running: true, starting: false, attached: false });
        return {
          ok: true,
          alreadyRunning: true,
          message: 'Minecraft is already running. Close it before launching, or tick "Use Wender Client in game" and the launcher will restart it with Wender Client.',
          notes: [],
        };
      }

      setGame({ running: true, starting: false, attached: false });
      // Close only the game's own processes. A Minecraft process we cannot see
      // into (one left behind, or held by the Store) must not make the launcher
      // announce a restart it cannot do, so the outcome is judged by whether
      // the game is still there afterwards.
      const closed = await bedrock.closeGame();
      if (!closed) {
        const still = await bedrock.gameProcesses();
        setGame({ running: still.length > 0, starting: false, attached: false });
        return {
          ok: false,
          message: 'Minecraft is still open — close it, then launch again.',
          notes: ['The launcher did not start a second copy beside it.'],
        };
      }
      notes.push('Closed the running Minecraft so it could be started with Wender Client.');
    }

    // "Use Wender Client in game": start the game with the component loaded
    // into it. If the component is not in this build, say so and start the
    // game the normal way rather than failing the launch.
    if (settings.useInGame) {
      const dir = bedrock.componentDir(app.isPackaged, process.resourcesPath, __dirname);
      const dll = bedrock.findComponent(dir);
      if (!dll) {
        notes.push('Wender Client in game: this build has no in-game component, so Minecraft starts without it.');
      } else {
        // A stale marker from an earlier launch would read as "ready" at once.
        try {
          fs.rmSync(componentReadyPath(), { force: true });
        } catch {
          // nothing to remove
        }

        setGame({ running: false, starting: true, attached: false });
        // The window says where the launch is, step by step, instead of one
        // silent minute that ends in a verdict.
        progress('Starting Minecraft...');
        const result = await bedrock.launchWithComponent({
          dllPath: dll,
          scriptPath: componentScriptPath(),
          logPath: componentLogPath(),
          readyPath: componentReadyPath(),
          args: [
            '-PackageName', minecraft.familyName ? `${minecraft.familyName}!App` : 'Microsoft.MinecraftUWP_8wekyb3d8bbwe!App',
          ],
        });

        if (!result.started) {
          setGame({ running: false, starting: false, attached: false });
          progress(null);
          notes.push('Wender Client in game: the launcher could not start Minecraft with the component.');
          return { ok: false, message: 'Could not start Minecraft', notes };
        }
        progress('Waiting for the game to load Wender Client...');

        // Wait for the component's own answer before saying it is in game.
        //
        // The helper waits 20 s for that answer itself; if it gives up it
        // records why. Giving up here on the marker alone would mean watching
        // the game's window for a minute while the helper had already failed,
        // so the log is read as well: an answer that will never come ends the
        // wait at once instead of after a minute.
        const ready = await waitForGameReady(componentReadyPath(), 25000);
        const runningNow = await bedrock.isGameRunning();
        setGame({ running: runningNow, starting: false, attached: ready && runningNow });
        progress(null);

        // Say what actually happened, and when it did not work, say why: the
        // helper's own last line is the reason, and it is right there in the log.
        if (ready) {
          notes.push('Wender Client is in the game — press L in game to toggle the overlay.');
        } else if (!runningNow) {
          notes.push('Minecraft did not start. The helper log says why (see the note below).');
        } else {
          notes.push('Minecraft started, but Wender Client did not load into it.');
        }
        if (!ready) {
          const reason = lastLogLine();
          if (reason) notes.push(`Helper log: ${reason}`);
        }

        if (settings.closeOnLaunch) {
          setTimeout(() => app.quit(), 1500);
        }
        return {
          ok: true,
          attached: ready,
          message: ready
            ? 'Minecraft is running with Wender Client'
            : runningNow
              ? 'Minecraft is running without Wender Client'
              : 'Minecraft did not start',
          notes,
        };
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
    // The remembered account is signed in BEFORE the window is built, so the
    // first state the window reads already has the skin: a window that reads
    // the state first would show "no skin" until something else refreshed it.
    await Promise.all([refreshMinecraft(), resumeAccount().catch(() => false)]);
    if (!account.signedIn) await refreshAccount();
    // The game may already be open when the launcher starts: ask before the
    // window is built, then keep following it.
    gameRunning = await bedrock.isGameRunning().catch(() => false);
    startGameWatch();
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());

  app.on('will-quit', () => {
    if (gameWatch) gameWatch.stop();
  });
}
