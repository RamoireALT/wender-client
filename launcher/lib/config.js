'use strict';

const fs = require('fs');
const path = require('path');

// The launcher no longer joins a server; these keys are kept only so an
// existing config.json still loads without complaint (they are ignored).
const DEFAULTS = Object.freeze({
  installPacks: true,
  closeOnLaunch: false,
});

/**
 * Validate and normalise a config object. Unknown keys are dropped and
 * invalid values fall back to the defaults, so a hand-edited or corrupted
 * file can never feed bad data into the launcher.
 */
function sanitize(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = { ...DEFAULTS };

  if (typeof src.installPacks === 'boolean') out.installPacks = src.installPacks;
  if (typeof src.closeOnLaunch === 'boolean') out.closeOnLaunch = src.closeOnLaunch;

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
