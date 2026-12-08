'use strict';

const $ = (id) => document.getElementById(id);

const els = {
  dot: $('statusDot'),
  statusText: $('statusText'),
  recheck: $('recheckBtn'),
  useInGame: $('useInGame'),
  closeOnLaunch: $('closeOnLaunch'),
  launch: $('launchBtn'),
  launchLabel: document.querySelector('.launch-label'),
  message: $('message'),
  notes: $('notes'),
  // account panel
  stage: $('skinStage'),
  face: $('skinFace'),
  skeleton: $('skinSkeleton'),
  empty: $('skinEmpty'),
  name: $('accountName'),
  source: $('accountSource'),
  hint: $('accountHint'),
  signIn: $('accountSignIn'),
  signOut: $('accountSignOut'),
  panel: $('signInPanel'),
  code: $('signInCode'),
  copy: $('signInCopy'),
  open: $('signInOpen'),
  cancel: $('signInCancel'),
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
let skinRequest = 0;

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
 * Show the player's face. The skin is a 64x64 texture whose face is the 8x8
 * square at (8, 8); CSS crops exactly that region and scales it up sharp.
 */
function loadSkin(png) {
  const request = ++skinRequest;
  if (!png) {
    setStage('empty');
    return;
  }
  const img = new Image();
  img.onload = () => {
    if (request !== skinRequest) return;
    els.face.style.backgroundImage = `url("${png}")`;
    setStage('ready');
  };
  img.onerror = () => {
    if (request !== skinRequest) return;
    els.face.style.backgroundImage = '';
    setStage('empty');
    els.empty.textContent = 'That skin could not be read';
  };
  img.src = png;
}

function renderAccount() {
  const account = state.account || {};
  const signIn = state.signIn || {};
  // An error belongs to the attempt that failed; a new one clears it.
  if (signIn.active || signIn.done) signIn.error = null;

  if (account.signedIn && account.name && !signIn.active) {
    els.name.textContent = account.name;
    els.source.textContent = account.source === 'discord' ? 'Discord' : 'Xbox';
    els.source.className = 'account-source live';
    els.name.classList.remove('muted');
    if (account.source === 'discord') {
      els.hint.textContent = account.gamertag
        ? `Signed in with Discord. Your Minecraft skin comes from ${account.gamertag}.`
        : 'Signed in with Discord. Join the server below for updates.';
    } else {
      els.hint.textContent = account.skin && account.skin.png
        ? 'Signed in to the launcher. Your skin is the one you play with.'
        : 'Signed in to the launcher, but the skin could not be read — check your connection, it loads next time.';
    }
    els.signOut.hidden = false;
  } else if (signIn.active) {
    els.name.textContent = account.signedIn && account.name ? account.name : 'Not signed in';
    els.source.textContent = '';
    els.source.className = 'account-source';
    els.name.classList.add('muted');
    els.hint.textContent = signIn.kind === 'discord'
      ? 'Finish signing in on Discord\'s page in your browser.'
      : 'Finish the sign-in on Microsoft\'s page.';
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
  // A Discord sign-in happens in the browser: the panel only offers a place to
  // paste the code if the page could not reach the launcher itself.
  const discordFlow = signIn.active && signIn.kind === 'discord';
  els.panel.hidden = !signIn.active || discordFlow;
  if (els.discordCodeBox) els.discordCodeBox.hidden = !discordFlow;
  if (els.discordJoin) {
    els.discordJoin.hidden = !(account.signedIn && account.source === 'discord');
  }
  els.error.hidden = !signIn.error;
  els.error.textContent = signIn.error || '';
  if (signIn.active) {
    els.code.textContent = signIn.code || '----';
  }

  if (account.skin && account.skin.png) {
    loadSkin(account.skin.png);
  } else {
    els.face.style.backgroundImage = '';
    setStage('empty');
    els.empty.textContent = account.signedIn && account.name ? 'No skin yet' : 'Sign in to see your skin';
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

els.cancel.addEventListener('click', async () => {
  state = { ...state, signIn: { active: false } };
  renderAccount();
  await window.wender.cancelSignIn();
});

els.open.addEventListener('click', () => {
  const url = (state.signIn && state.signIn.url) || 'https://www.microsoft.com/link';
  window.wender.openExternal(url);
});

els.copy.addEventListener('click', async () => {
  const code = (state.signIn && state.signIn.code) || '';
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code);
    els.copy.classList.add('copied');
    setTimeout(() => els.copy.classList.remove('copied'), 1200);
  } catch {
    // The code is on screen anyway.
  }
});

els.signOut.addEventListener('click', async () => {
  setStage('empty');
  state = { ...(await window.wender.signOut()), signIn: { active: false } };
  renderAccount();
});

async function persist() {
  state = await window.wender.saveSettings({
    useInGame: els.useInGame.checked,
    closeOnLaunch: els.closeOnLaunch.checked,
  });
  els.useInGame.checked = state.settings.useInGame;
  els.closeOnLaunch.checked = state.settings.closeOnLaunch;
  return state;
}

for (const el of [els.useInGame, els.closeOnLaunch]) {
  el.addEventListener('change', () => { persist(); });
}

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
