'use strict';

const fs = require('fs');
const path = require('path');

// The launcher no longer joins a server. `useInGame` asks for the Wender
// Client to be loaded into the game itself, which the in-game component will
// do once it ships; the launcher only records the choice.
const DEFAULTS = Object.freeze({
  useInGame: false,
  closeOnLaunch: false,
  // show Minecraft in the player's Discord profile while Wender Client is
  // loaded into it (the card comes from the launcher, not from the DLL)
  richPresence: true,
  // load the client once the game is up instead of during its start-up: the
  // hook taken mid-start-up is what stops some PCs on a white screen
  loadAtMenu: true,
});

/**
 * Validate and normalise a config object. Unknown keys are dropped and
 * invalid values fall back to the defaults, so a hand-edited or corrupted
 * file can never feed bad data into the launcher.
 */
function sanitize(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = { ...DEFAULTS };

  if (typeof src.useInGame === 'boolean') out.useInGame = src.useInGame;
  if (typeof src.closeOnLaunch === 'boolean') out.closeOnLaunch = src.closeOnLaunch;
  if (typeof src.richPresence === 'boolean') out.richPresence = src.richPresence;
  if (typeof src.loadAtMenu === 'boolean') out.loadAtMenu = src.loadAtMenu;

  return out;
}

function createConfigStore(userDataDir) {
  const file = path.join(userDataDir, 'config.json');

  function load() {
    try {
      return sanitize(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
      return { ...DEFAULTS };
    }
  }

  function save(next) {
    const clean = sanitize(next);
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(clean, null, 2), 'utf8');
    return clean;
  }

  return { load, save, file };
}

module.exports = { createConfigStore, sanitize, DEFAULTS };
