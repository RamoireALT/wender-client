'use strict';

const $ = (id) => document.getElementById(id);

const els = {
  dot: $('statusDot'),
  statusText: $('statusText'),
  recheck: $('recheckBtn'),
  installPacks: $('installPacks'),
  closeOnLaunch: $('closeOnLaunch'),
  launch: $('launchBtn'),
  launchLabel: document.querySelector('.launch-label'),
  message: $('message'),
  notes: $('notes'),
  // account panel
  stage: $('skinStage'),
  canvas: $('skinCanvas'),
  spin: $('skinSpin'),
  head: $('skinHead'),
  skeleton: $('skinSkeleton'),
  empty: $('skinEmpty'),
  name: $('accountName'),
  source: $('accountSource'),
  hint: $('accountHint'),
  history: $('accountHistory'),
  form: $('accountForm'),
  input: $('accountInput'),
  auto: $('accountAuto'),
  refresh: $('accountRefresh'),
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
const view = window.WenderSkinView.create(els.canvas);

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

function renderStatus(next) {
  if (!next.platformSupported) {
    els.dot.className = 'dot bad';
    els.statusText.textContent = 'The launcher only works on Windows.';
    els.launch.disabled = true;
    return;
  }
  if (next.minecraft.installed) {
    els.dot.className = 'dot ok';
    els.statusText.textContent = 'Minecraft Bedrock found';
    els.launch.disabled = false;
  } else {
    els.dot.className = 'dot bad';
    els.statusText.textContent = 'Minecraft Bedrock for Windows not found';
    els.launch.disabled = true;
  }
}

/* ----------------------------------------------------------------- account */

function setStage(name) {
  els.stage.dataset.state = name; // empty | loading | ready
  els.skeleton.hidden = name !== 'loading';
  els.empty.hidden = name !== 'empty';
  els.head.hidden = true;
  if (name === 'ready') {
    view.start();
  } else {
    view.stop();
    if (name === 'empty') view.clear();
  }
}

/* ---------------------------------------------------------------- avatars */

/** The name part of an email address, as a gamertag to try. */
function nameFromEmail(email) {
  const local = String(email || '').split('@')[0].replace(/[._-]+/g, ' ').trim().replace(/\s+/g, ' ');
  return /^[A-Za-z0-9_ ]{1,15}$/.test(local) ? local : '';
}


/**
 * A player head drawn from a colour pair, for an account whose skin the
 * launcher cannot read (a Bedrock account keeps its skin with Xbox). It is a
 * whole 8x8 Minecraft head, so it reads as one at 96 px.
 */
function headPng(seed) {
  const n = Number(seed) || 0;
  const size = 8;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const hue = n % 360;
  const shade = (lightness) => `hsl(${hue} 55% ${lightness}%)`;

  ctx.fillStyle = shade(62); // skin
  ctx.fillRect(0, 0, size, size);

  ctx.fillStyle = shade(32); // hair
  ctx.fillRect(0, 0, size, 2);
  ctx.fillRect(0, 2, 1, 2);
  ctx.fillRect(size - 1, 2, 1, 2);

  ctx.fillStyle = shade(22); // eyes
  ctx.fillRect(1, 3, 2, 2);
  ctx.fillRect(5, 3, 2, 2);

  ctx.fillStyle = shade(46); // mouth
  ctx.fillRect(3, 6, 2, 1);

  return canvas.toDataURL('image/png');
}

/** A flat face of the skin, so there is always something to look at. */
function showHead(png) {
  // The head replaces the canvas in the stage rather than sitting inside the
  // 3D layer, whose stylesheet only shows it for a rendered skin.
  els.head.src = png;
  els.head.hidden = false;
  els.spin.hidden = true;
  els.stage.dataset.state = 'ready';
}

function loadSkin(png) {
  const request = ++skinRequest;
  if (!png) {
    setStage('empty');
    return;
  }
  const img = new Image();
  img.onload = () => {
    if (request !== skinRequest) return;
    els.head.hidden = true;
    els.spin.hidden = false;
    view.setSkin(img);
    setStage('ready');
    // the panel may have been laid out after the animation started
    requestAnimationFrame(() => view.redraw());
  };
  img.onerror = () => {
    if (request !== skinRequest) return;
    setStage('ready');
    showHead(png);
  };
  img.src = png;
}

function renderAccount() {
  const account = state.account || {};
  const history = (state.accounts && state.accounts.history) || [];
  const selected = state.accounts && state.accounts.selected;

  if (account.signedIn && account.name) {
    els.name.textContent = account.name;
    els.source.textContent = account.source === 'manual' ? 'picked' : account.source === 'xbox' ? 'Xbox' : 'this PC';
    els.source.className = 'account-source' + (account.source === 'manual' ? '' : ' live');
    els.name.classList.remove('muted');

    if (account.skin && account.skin.png) {
      els.hint.textContent = account.skin.cached
        ? 'Skin from the last time the launcher was online.'
        : 'Skin from your Minecraft profile.';
    } else if (account.reason === 'gamertag-unknown') {
      els.hint.textContent = account.email
        ? `Signed in as ${account.email} on this PC. Its Minecraft skin lives with Xbox, so this is a stand-in — type the gamertag below to show the real one.`
        : 'This account has no Minecraft skin on its profile yet.';
    } else {
      els.hint.textContent = 'No skin uploaded on your profile yet — the launcher shows one once you upload it.';
    }
  } else {
    els.name.textContent = 'Not signed in';
    els.source.textContent = '';
    els.source.className = 'account-source';
    els.hint.textContent =
      'Sign in to the Microsoft Store or Xbox app and the launcher picks the account up. You can also type a gamertag below.';
    els.name.classList.add('muted');
  }

  // Chips: the other accounts signed in to this PC, then names used before.
  els.history.replaceChildren();
  const addChip = (label, title, onClick) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = label;
    chip.title = title;
    chip.addEventListener('click', onClick);
    els.history.appendChild(chip);
  };

  const onThisPc = Array.isArray(account.others) ? account.others : [];
  for (const email of onThisPc) {
    if (account.email && email === account.email) continue;
    const suggested = nameFromEmail(email);
    addChip(
      suggested || email,
      suggested ? `${email} — try its name as a gamertag` : email,
      () => pickAccount(suggested || email)
    );
  }
  for (const entry of history) {
    if (entry === account.name) continue;
    if (onThisPc.some((email) => nameFromEmail(email) === entry)) continue;
    addChip(entry, `Show ${entry}`, () => pickAccount(entry));
  }
  els.auto.hidden = !selected;

  if (account.skin && account.skin.png) {
    loadSkin(account.skin.png);
  } else {
    // no skin to read: show a head made from the account instead of nothing
    const seed = account.avatarSeed || account.name || 'player';
    const png = headPng(seed);
    if (png) showHead(png);
    else setStage('empty');
  }
}

async function pickAccount(name) {
  setStage('loading');
  state = await window.wender.selectAccount(name);
  renderAccount();
  renderStatus(state);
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

/* ------------------------------------------------------------------- wire */

async function init() {
  state = await window.wender.getState();
  els.installPacks.checked = state.settings.installPacks;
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

els.refresh.addEventListener('click', async () => {
  els.refresh.classList.add('spinning');
  setStage('loading');
  try {
    state = await window.wender.refreshAccount();
    renderAccount();
  } finally {
    setTimeout(() => els.refresh.classList.remove('spinning'), 500);
  }
});

els.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = els.input.value.trim();
  if (!name) return;
  els.input.value = '';
  await pickAccount(name);
});

els.auto.addEventListener('click', async () => {
  setStage('loading');
  state = await window.wender.autoAccount();
  renderAccount();
  renderStatus(state);
});

async function persist() {
  state = await window.wender.saveSettings({
    installPacks: els.installPacks.checked,
    closeOnLaunch: els.closeOnLaunch.checked,
  });
  els.installPacks.checked = state.settings.installPacks;
  els.closeOnLaunch.checked = state.settings.closeOnLaunch;
  return state;
}

for (const el of [els.installPacks, els.closeOnLaunch]) {
  el.addEventListener('change', () => { persist(); });
}

els.launch.addEventListener('click', async () => {
  els.launch.disabled = true;
  setBusy(true, 'Launching...');
  setMessage('', '');
  setNotes([]);

  try {
    await persist();
    setBusy(true, els.installPacks.checked ? 'Installing packs...' : 'Starting Minecraft...');
    const result = await window.wender.launch();
    setMessage(result.message, result.ok ? 'ok' : 'bad');
    setNotes(result.notes);
  } catch (error) {
    setMessage(`Something went wrong: ${error.message}`, 'bad');
  } finally {
    setBusy(false);
    els.launch.disabled = false;
  }
});

window.addEventListener('resize', () => view.redraw());

init();
