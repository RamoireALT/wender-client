'use strict';

/**
 * Sharing a Wender Client look between people.
 *
 * The client keeps everything that makes a look - where each HUD element sits,
 * its colours, the watermark's words, the menu key - in one file it writes
 * itself: `%ProgramData%\WenderClient\config.ini`. It has no import or export
 * of its own (it only reads that file), so the sharing is done around it, here:
 *
 *   copy   -> the file's text, compressed and written as a short code
 *   import -> that code, unpacked and written back to the same file
 *
 * The code is `WENDER1z:` + base64 of the deflated config: a whole look is
 * about 550 characters, which fits in a Discord message. Nothing is sent
 * anywhere - the user copies the code and pastes it to whoever they like.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const PREFIX = 'WENDER1z:';

/** Where the client keeps its settings and its window layout. */
function clientDir(programData) {
  return path.join(programData || process.env.ProgramData || 'C:\\ProgramData', 'WenderClient');
}

function configPath(programData) {
  return path.join(clientDir(programData), 'config.ini');
}

function layoutPath(programData) {
  return path.join(clientDir(programData), 'imgui.ini');
}

/** Read the client's config, or null when the client has never run. */
function readConfig(programData) {
  try {
    return fs.readFileSync(configPath(programData), 'utf8');
  } catch {
    return null;
  }
}

/** A config's text as the code people paste to each other. */
function packConfig(text) {
  return PREFIX + zlib.deflateRawSync(Buffer.from(String(text), 'utf8'), { level: 9 }).toString('base64');
}

/**
 * A pasted code back into config text. Anything that is not one of ours, or
 * that does not unpack into a config, throws - a bad paste must never reach
 * the file the client reads.
 */
function unpackConfig(code) {
  const clean = String(code || '').trim().replace(/\s+/g, '');
  if (!clean.startsWith(PREFIX)) {
    throw new Error('That is not a Wender Client config code (it should start with WENDER1z:)');
  }
  let text;
  try {
    text = zlib.inflateRawSync(Buffer.from(clean.slice(PREFIX.length), 'base64')).toString('utf8');
  } catch {
    throw new Error('That code is damaged - copy it again, whole and without spaces');
  }
  if (text.length > 1024 * 1024) throw new Error('That code is too big to be a Wender Client config');
  // what the client writes always opens with its first section
  if (!/^\[general\]/.test(text) || !/\[watermark\]/.test(text)) {
    throw new Error('That code is not a Wender Client config');
  }
  return text;
}

/** The config as a file the user can keep or send, next to the launcher's data. */
function exportFile(programData, outPath) {
  const text = readConfig(programData);
  if (text === null) throw new Error('Wender Client has no settings yet - start the game once with the client in it');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, text, 'utf8');
  return outPath;
}

/**
 * Write a config in place of the client's own. The old one is kept beside it
 * (`config.ini.backup`), because the client overwrites the file on its own
 * save and a mistake here would otherwise be permanent.
 */
function writeConfig(programData, text) {
  const file = configPath(programData);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.backup`);
  fs.writeFileSync(file, text, 'utf8');
  return file;
}

module.exports = {
  PREFIX,
  clientDir,
  configPath,
  layoutPath,
  readConfig,
  packConfig,
  unpackConfig,
  exportFile,
  writeConfig,
};
