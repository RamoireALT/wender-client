'use strict';

const $ = (id) => document.getElementById(id);

const els = {
  dot: $('statusDot'),
  statusText: $('statusText'),
  recheck: $('recheckBtn'),
  useInGame: $('useInGame'),
  closeOnLaunch: $('closeOnLaunch'),
  richPresence: $('richPresence'),
  loadAtMenu: $('loadAtMenu'),
  configCopy: $('configCopy'),
  configSaveAs: $('configSaveAs'),
  configCode: $('configCode'),
  configImport: $('configImport'),
  configImportFile: $('configImportFile'),
  shareMessage: $('shareMessage'),
  launch: $('launchBtn'),
  launchLabel: document.querySelector('.launch-label'),
  message: $('message'),
  notes: $('notes'),
  // account panel
  stage: $('skinStage'),
  face: $('skinFace'),
  skeleton: $('skinSkeleton'),
  empty: $('skinEmpty'),
  banner: $('profileBanner'),
  name: $('accountName'),
  source: $('accountSource'),
  hint: $('accountHint'),
  signIn: $('accountSignIn'),
  signOut: $('accountSignOut'),
  error: $('signInError'),
  // Discord: the code box for when the browser cannot reach the launcher
  discordCodeBox: $('discordCodeBox'),
  discordCodeInput: $('discordCodeInput'),
  discordCodeSubmit: $('discordCodeSubmit'),
  discordJoin: $('discordJoin'),
  // updates
  updateBar: $('updateBar'),
  updateMessage: $('updateMessage'),
  updateVersion: $('updateVersion'),
  updateFill: $('updateFill'),
  updateBtn: $('updateBtn'),
  versionLabel: $('versionLabel'),
  checkUpdateBtn: $('checkUpdateBtn'),
};

const IDLE_LABEL = 'Launch Minecraft';

let state = { account: null, accounts: { selected: null, history: [] } };
let pictureRequest = 0;

/* ------------------------------------------------------------------ status */

function setMessage(text, kind) {
  els.message.textContent = text || '';
  els.message.className = 'message' + (kind ? ` ${kind}` : '');
}

function setNotes(notes) {
  els.notes.replaceChildren();
  for (const note of notes || []) {
    const li = document.createElement('li');
    li.textContent = note;
    els.notes.appendChild(li);
  }
}

function setBusy(busy, label) {
  els.launch.classList.toggle('is-busy', busy);
  els.launchLabel.textContent = busy ? label || 'Launching...' : IDLE_LABEL;
}

// Set while a launch is in flight, so the status line is not overwritten by a
// game-state patch halfway through it.
let launching = false;

function renderStatus(next) {
  if (!next.platformSupported) {
    els.dot.className = 'dot bad';
    els.statusText.textContent = 'The launcher only works on Windows.';
    els.launch.disabled = true;
    return;
  }
  if (!next.minecraft.installed) {
    els.dot.className = 'dot bad';
    els.statusText.textContent = 'Minecraft Bedrock for Windows not found';
    els.launch.disabled = true;
    return;
  }

  const game = next.game || {};
  els.launch.disabled = false;

  // No Discord account: the game is not started at all, and the line says so
  // before anything about the game. This is the gate, not a suggestion.
  const account = next.account || {};
  if (!(account.signedIn && account.source === 'discord')) {
    els.dot.className = 'dot busy';
    els.statusText.textContent = 'Sign in with Discord to play — Wender Client is for the server.';
    els.launchLabel.textContent = 'Sign in with Discord first';
    els.launch.disabled = true;
    return;
  }

  // The launcher follows the game, so the line says what is true right now:
  // open with Wender Client in it, open without it, or not open at all.
  //
  // "running" is checked FIRST on purpose. It comes from watching the game's
  // process; "starting" is set by the launch and cleared when that watch sees
  // the game. If the two ever disagree, the game being open is the fact, and a
  // status line that says "starting" forever is the worse mistake.
  if (game.running) {
    els.dot.className = game.attached ? 'dot ok' : 'dot busy';
    els.statusText.textContent = game.attached
      ? 'Minecraft is running — Wender Client is in game. Press L in game for the panel.'
      : 'Minecraft is running without Wender Client — restart it from here to load it';
    els.launchLabel.textContent = game.attached ? 'Minecraft is running' : 'Restart with Wender Client';
    return;
  }
  if (game.starting) {
    els.dot.className = 'dot busy';
    els.statusText.textContent = 'Starting Minecraft with Wender Client...';
    els.launchLabel.textContent = 'Starting...';
    els.launch.disabled = true;
    return;
  }

  els.dot.className = 'dot ok';
  els.statusText.textContent = 'Minecraft Bedrock found';
  if (!launching) els.launchLabel.textContent = IDLE_LABEL;
}

/* ----------------------------------------------------------------- account */

function setStage(name) {
  els.stage.dataset.state = name; // empty | loading | ready
  els.skeleton.hidden = name !== 'loading';
  els.empty.hidden = name !== 'empty';
}

/**
 * Show the account's picture: the Discord profile picture, whole and round.
 * (The skin face this used to crop went with the Xbox account.)
 */
function loadPicture(src) {
  const request = ++pictureRequest;
  if (!src) {
    els.face.style.backgroundImage = '';
    setStage('empty');
    return;
  }
  const img = new Image();
  img.onload = () => {
    if (request !== pictureRequest) return;
    els.face.style.backgroundImage = `url("${src}")`;
    setStage('ready');
  };
  img.onerror = async () => {
    if (request !== pictureRequest) return;
    // The URL did not load (offline, or Discord moved it). The launcher keeps a
    // copy of the picture for exactly this: ask it before giving up.
    let kept = null;
    try {
      const result = await window.wender.picture();
      kept = result && result.ok ? result.picture : null;
      // The kept banner comes with it: the URL may be the thing that is down.
      if (result && result.banner && els.banner) {
        els.banner.hidden = false;
        els.banner.style.backgroundImage = `url("${result.banner}")`;
      }
    } catch {
      kept = null;
    }
    if (request !== pictureRequest) return;
    if (kept && kept !== src) {
      const retry = new Image();
      retry.onload = () => {
        if (request !== pictureRequest) return;
        els.face.style.backgroundImage = `url("${kept}")`;
        setStage('ready');
      };
      retry.onerror = () => {
        if (request !== pictureRequest) return;
        els.face.style.backgroundImage = '';
        setStage('empty');
        els.empty.textContent = 'Your profile picture could not be loaded';
      };
      retry.src = kept;
      return;
    }
    els.face.style.backgroundImage = '';
    setStage('empty');
    els.empty.textContent = 'Your profile picture could not be loaded';
  };
  img.src = src;
}

/**
 * The background behind the picture: the Discord profile banner for the people
 * who have one (a Nitro perk), otherwise the banner's colour, otherwise the
 * plain stage.
 */
function renderBanner(account) {
  if (!els.banner) return;
  const picture = account && account.banner;
  const colour = account && account.bannerColor;
  if (picture) {
    els.banner.style.backgroundImage = `url("${picture}")`;
    els.banner.style.backgroundColor = colour || 'transparent';
    els.banner.classList.add('has-picture');
  } else if (colour) {
    els.banner.style.backgroundImage = '';
    els.banner.style.backgroundColor = colour;
    els.banner.classList.remove('has-picture');
  } else {
    els.banner.style.backgroundImage = '';
    els.banner.style.backgroundColor = 'transparent';
    els.banner.classList.remove('has-picture');
  }
  els.banner.hidden = !(picture || colour);
}

function renderAccount() {
  const account = state.account || {};
  const signIn = state.signIn || {};
  // An error belongs to the attempt that failed; a new one clears it.
  if (signIn.active || signIn.done) signIn.error = null;

  if (account.signedIn && account.name && !signIn.active) {
    els.name.textContent = account.name;
    els.source.textContent = 'Discord';
    els.source.className = 'account-source live';
    els.name.classList.remove('muted');
    els.hint.textContent = 'Signed in with Discord. Join the server below for updates.';
    els.signOut.hidden = false;
  } else if (signIn.active) {
    els.name.textContent = account.signedIn && account.name ? account.name : 'Not signed in';
    els.source.textContent = '';
    els.source.className = 'account-source';
    els.name.classList.add('muted');
    els.hint.textContent = signIn.kind === 'discord'
      ? 'Finish signing in on Discord\'s page in your browser.'
      : 'Finish the sign-in on Discord\'s page.';
    els.signOut.hidden = true;
  } else {
    els.name.textContent = 'Not signed in';
    els.source.textContent = '';
    els.source.className = 'account-source';
    els.hint.textContent = 'Sign in with Discord — that is the launcher\'s account, and where updates are posted.';
    els.name.classList.add('muted');
    els.signOut.hidden = true;
  }

  // Signing in is only offered when there is no account (a signed-in player
  // signs out first), and only while no sign-in is already running.
  els.signIn.hidden = Boolean(signIn.active) || Boolean(account.signedIn && account.name);
  // A Discord sign-in happens in the browser: the only thing the launcher can
  // offer is a place to paste the code, for when the page could not reach it.
  const discordFlow = signIn.active && signIn.kind === 'discord';
  if (els.discordCodeBox) els.discordCodeBox.hidden = !discordFlow;
  if (els.discordJoin) {
    els.discordJoin.hidden = !(account.signedIn && account.source === 'discord');
  }
  els.error.hidden = !signIn.error;
  els.error.textContent = signIn.error || '';

  renderBanner(account);

  // The account's picture is the Discord profile picture: this launcher has no
  // Minecraft skin, because it has no Xbox account.
  if (account.avatar) {
    loadPicture(account.avatar);
  } else {
    els.face.style.backgroundImage = '';
    setStage('empty');
    els.empty.textContent = account.signedIn && account.name ? 'No picture yet' : 'Sign in with Discord to see your picture';
  }
}

async function startSignIn() {
  if (els.signIn.disabled) return;
  els.signIn.disabled = true;
  els.error.hidden = true;
  const label = els.signIn.querySelector('span') || els.signIn;
  label.textContent = 'Opening Discord…';
  try {
    const result = await window.wender.signInDiscord();
    if (result && result.state) state = result.state;
    if (!result || !result.ok) {
      state = {
        ...state,
        signIn: { active: false, error: (result && result.message) || 'Could not start the sign-in. Try again.' },
      };
    } else {
      state = { ...state, signIn: result.signIn || { active: true } };
    }
    renderAccount();
  } catch {
    state = { ...state, signIn: { active: false, error: 'Could not start the sign-in. Try again.' } };
    renderAccount();
  } finally {
    label.textContent = 'Sign in with Discord';
    els.signIn.disabled = false;
  }
}

// The code the browser shows, pasted into the launcher when the page could not
// reach it directly. The same finish as the automatic path.
async function submitDiscordCode() {
  const code = (els.discordCodeInput.value || '').trim();
  if (!code) return;
  els.discordCodeSubmit.disabled = true;
  try {
    const result = await window.wender.submitDiscordCode(code);
    if (result && result.state) state = result.state;
    if (!result || !result.ok) {
      state = {
        ...state,
        signIn: { active: false, error: (result && result.message) || 'That code did not work.' },
      };
    } else {
      els.discordCodeInput.value = '';
    }
    renderAccount();
  } finally {
    els.discordCodeSubmit.disabled = false;
  }
}

/* ----------------------------------------------------------------- updates */

const HIDDEN_UPDATE_STATES = ['idle', 'none', 'dev'];

function renderUpdate(update) {
  if (!update) return;
  const status = update.status || 'idle';

  els.versionLabel.textContent = update.version ? `Wender Client v${update.version}` : 'Wender Client';
  els.checkUpdateBtn.hidden = !update.supported || status === 'checking' || status === 'downloading';
  const hidden = HIDDEN_UPDATE_STATES.includes(status);
  els.updateBar.hidden = hidden;
  if (hidden) return;

  els.updateBar.dataset.status = status;
  els.updateMessage.textContent = update.message || '';
  els.updateVersion.textContent =
    update.latest && update.latest !== update.version ? `Now on v${update.version} · new v${update.latest}` : '';
  els.updateBtn.hidden = status !== 'ready';
  // set once the bar is on screen, or a hidden element takes no transition
  const percent = status === 'ready' ? 100 : update.percent || 0;
  requestAnimationFrame(() => {
    els.updateFill.style.width = `${percent}%`;
  });
}

async function checkForUpdate() {
  els.checkUpdateBtn.disabled = true;
  try {
    renderUpdate(await window.wender.checkUpdate());
  } finally {
    els.checkUpdateBtn.disabled = false;
  }
}

els.checkUpdateBtn.addEventListener('click', checkForUpdate);

els.updateBtn.addEventListener('click', async () => {
  els.updateBtn.disabled = true;
  const result = await window.wender.installUpdate();
  if (!result || !result.ok) els.updateBtn.disabled = false;
});

window.wender.onUpdate(renderUpdate);

// Sign-in progress, and a finished sign-in, arrive as patches from the main process.
window.wender.onPatch((patch) => {
  if (!patch) return;
  // A launch in progress says what it is doing: shown in the button, and the
  // message line keeps the reason from the last attempt out of the way.
  if (patch.progress) {
    els.launchLabel.textContent = patch.progress;
    els.launch.disabled = true;
    return;
  }
  if (patch.progress === null) {
    // the launch is past its steps; the result message takes over from here
    els.launchLabel.textContent = launching ? 'Finishing...' : IDLE_LABEL;
    return;
  }
  if (patch.state) {
    state = patch.state;
    renderStatus(state);
    renderAccount();
    return;
  }
  if (patch.signIn) {
    state = { ...state, signIn: patch.signIn };
    renderAccount();
  }
});

/* ------------------------------------------------------------------- wire */

async function init() {
  state = await window.wender.getState();
  els.useInGame.checked = state.settings.useInGame;
  els.closeOnLaunch.checked = state.settings.closeOnLaunch;
  els.richPresence.checked = state.settings.richPresence;
  els.loadAtMenu.checked = state.settings.loadAtMenu;
  renderStatus(state);
  renderUpdate(state.update);
  setStage(state.account && state.account.signedIn ? 'loading' : 'empty');
  renderAccount();
}

els.recheck.addEventListener('click', async () => {
  els.statusText.textContent = 'Checking for Minecraft...';
  els.dot.className = 'dot checking';
  els.recheck.disabled = true;
  try {
    state = await window.wender.recheck();
    renderStatus(state);
    renderAccount();
  } finally {
    els.recheck.disabled = false;
  }
});

els.signIn.addEventListener('click', startSignIn);

if (els.discordCodeSubmit) els.discordCodeSubmit.addEventListener('click', submitDiscordCode);
if (els.discordCodeInput) {
  els.discordCodeInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submitDiscordCode();
  });
}
if (els.discordJoin) els.discordJoin.addEventListener('click', () => window.wender.joinDiscord());

els.signOut.addEventListener('click', async () => {
  setStage('empty');
  state = { ...(await window.wender.signOut()), signIn: { active: false } };
  renderAccount();
});

async function persist() {
  state = await window.wender.saveSettings({
    useInGame: els.useInGame.checked,
    closeOnLaunch: els.closeOnLaunch.checked,
    richPresence: els.richPresence.checked,
    loadAtMenu: els.loadAtMenu.checked,
  });
  els.useInGame.checked = state.settings.useInGame;
  els.closeOnLaunch.checked = state.settings.closeOnLaunch;
  els.richPresence.checked = state.settings.richPresence;
  els.loadAtMenu.checked = state.settings.loadAtMenu;
  return state;
}

for (const el of [els.useInGame, els.closeOnLaunch, els.richPresence, els.loadAtMenu]) {
  el.addEventListener('change', () => { persist(); });
}

/* ------------------------------------------------- sharing a look */

function shareMessage(text, kind) {
  els.shareMessage.textContent = text;
  els.shareMessage.className = 'share-message' + (kind ? ` ${kind}` : '');
}

els.configCopy.addEventListener('click', async () => {
  els.configCopy.disabled = true;
  try {
    const result = await window.wender.copyConfig();
    if (result.ok) {
      // the code is in the box too, so it can be selected by hand if the
      // clipboard is not what the user wants
      els.configCode.value = result.code;
      shareMessage(`Copied (${result.length} characters). Paste it to whoever you like.`, 'good');
    } else {
      shareMessage(result.message || 'Could not copy the config.', 'bad');
    }
  } finally {
    els.configCopy.disabled = false;
  }
});

els.configSaveAs.addEventListener('click', async () => {
  const result = await window.wender.saveConfigAs();
  if (result.ok) shareMessage(`Saved to ${result.file}`, 'good');
  else if (!result.canceled) shareMessage(result.message || 'Could not save the config.', 'bad');
});

els.configImport.addEventListener('click', async () => {
  const code = els.configCode.value.trim();
  if (!code) {
    shareMessage('Paste a config code first.', 'bad');
    return;
  }
  els.configImport.disabled = true;
  try {
    const result = await window.wender.importConfig(code);
    if (result.ok) {
      shareMessage(result.message, 'good');
      els.configCode.value = '';
    } else {
      shareMessage(result.message || 'Could not import that code.', 'bad');
    }
  } finally {
    els.configImport.disabled = false;
  }
});

els.configImportFile.addEventListener('click', async () => {
  const result = await window.wender.importConfigFile();
  if (result.ok) shareMessage(result.message, 'good');
  else if (!result.canceled) shareMessage(result.message || 'Could not import that file.', 'bad');
});

els.launch.addEventListener('click', async () => {
  els.launch.disabled = true;
  launching = true;
  setBusy(true, 'Launching...');
  setMessage('', '');
  setNotes([]);

  try {
    await persist();
    setBusy(true, 'Starting Minecraft...');
    const result = await window.wender.launch();
    setMessage(result.message, result.ok ? 'ok' : 'bad');
    setNotes(result.notes);
  } catch (error) {
    setMessage(`Something went wrong: ${error.message}`, 'bad');
  } finally {
    launching = false;
    setBusy(false);
    els.launch.disabled = false;

    // the state has moved on while we waited: show what is true now
    if (state) renderStatus(state);
  }
});



init();
