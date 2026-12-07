'use strict';

const $ = (id) => document.getElementById(id);

const els = {
  dot: $('statusDot'),
  statusText: $('statusText'),
  recheck: $('recheckBtn'),
  host: $('serverHost'),
  port: $('serverPort'),
  installPacks: $('installPacks'),
  closeOnLaunch: $('closeOnLaunch'),
  launch: $('launchBtn'),
  launchLabel: document.querySelector('.launch-label'),
  message: $('message'),
  notes: $('notes'),
};

const IDLE_LABEL = 'Launch Minecraft';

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

// Puts the launch button into its busy state (spinner + label) or back to idle.
function setBusy(busy, label) {
  els.launch.classList.toggle('is-busy', busy);
  els.launchLabel.textContent = busy ? (label || 'Launching...') : IDLE_LABEL;
}

function renderStatus(state) {
  if (!state.platformSupported) {
    els.dot.className = 'dot bad';
    els.statusText.textContent = 'The launcher only works on Windows.';
    els.launch.disabled = true;
    return;
  }
  if (state.minecraft.installed) {
    els.dot.className = 'dot ok';
    els.statusText.textContent = 'Minecraft Bedrock found';
    els.launch.disabled = false;
  } else {
    els.dot.className = 'dot bad';
    els.statusText.textContent = 'Minecraft Bedrock for Windows not found';
    els.launch.disabled = true;
  }
}

function fillSettings(settings) {
  els.host.value = settings.serverHost;
  els.port.value = settings.serverPort;
  els.installPacks.checked = settings.installPacks;
  els.closeOnLaunch.checked = settings.closeOnLaunch;
}

function readSettings() {
  return {
    serverHost: els.host.value.trim(),
    serverPort: Number(els.port.value),
    installPacks: els.installPacks.checked,
    closeOnLaunch: els.closeOnLaunch.checked,
  };
}

async function persist() {
  // The main process validates everything and returns the cleaned values.
  const state = await window.wender.saveSettings(readSettings());
  fillSettings(state.settings);
  return state;
}

async function init() {
  const state = await window.wender.getState();
  fillSettings(state.settings);
  renderStatus(state);
}

els.recheck.addEventListener('click', async () => {
  els.statusText.textContent = 'Checking for Minecraft...';
  els.dot.className = 'dot checking';
  els.recheck.disabled = true;
  try {
    const state = await window.wender.recheck();
    renderStatus(state);
  } finally {
    els.recheck.disabled = false;
  }
});

for (const el of [els.host, els.port, els.installPacks, els.closeOnLaunch]) {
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

init();
