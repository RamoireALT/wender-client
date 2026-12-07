'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULTS = Object.freeze({
  serverHost: '',
  serverPort: 19132,
  installPacks: true,
  closeOnLaunch: false,
});

const HOST_PATTERN = /^[A-Za-z0-9.-]{1,253}$/;

/**
 * Validate and normalise a config object. Unknown keys are dropped and
 * invalid values fall back to the defaults, so a hand-edited or corrupted
 * file can never feed bad data into the launch URL.
 */
function sanitize(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = { ...DEFAULTS };

  if (typeof src.serverHost === 'string') {
    const host = src.serverHost.trim();
    if (host === '' || HOST_PATTERN.test(host)) out.serverHost = host;
  }

  const port = Number(src.serverPort);
  if (Number.isInteger(port) && port >= 1 && port <= 65535) out.serverPort = port;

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
