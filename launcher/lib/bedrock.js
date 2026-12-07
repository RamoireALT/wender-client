'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

// Package identity of Minecraft Bedrock Edition for Windows (release).
const PACKAGE_NAME = 'Microsoft.MinecraftUWP';
const DEFAULT_FAMILY_NAME = 'Microsoft.MinecraftUWP_8wekyb3d8bbwe';

const PACK_TARGETS = [
  { source: 'behavior_pack', dest: 'development_behavior_packs', folder: 'WenderClient_BP' },
  { source: 'resource_pack', dest: 'development_resource_packs', folder: 'WenderClient_RP' },
];

function isWindows() {
  return process.platform === 'win32';
}

/**
 * Ask Windows whether Minecraft Bedrock is installed for this user.
 * Resolves { installed, familyName }. Never rejects.
 */
function detectMinecraft() {
  if (!isWindows()) {
    return Promise.resolve({ installed: false, familyName: null, reason: 'not-windows' });
  }

  const command = `(Get-AppxPackage -Name ${PACKAGE_NAME} | Select-Object -First 1).PackageFamilyName`;

  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { timeout: 15000, windowsHide: true },
      (error, stdout) => {
        const familyName = String(stdout || '').trim();
        if (error || !familyName) {
          resolve({ installed: false, familyName: null, reason: 'not-found' });
        } else {
          resolve({ installed: true, familyName });
        }
      }
    );
  });
}

/** Folder where Bedrock keeps worlds and packs ("com.mojang"). */
function getComMojangDir(familyName) {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) return null;
  return path.join(
    localAppData,
    'Packages',
    familyName || DEFAULT_FAMILY_NAME,
    'LocalState',
    'games',
    'com.mojang'
  );
}

/**
 * Build the URL that Windows hands to Minecraft. The `minecraft:` protocol
 * is Mojang's own and needs no injection or game modification.
 * The config is expected to be sanitized already (see lib/config.js).
 */
function buildLaunchUrl(config) {
  const host = config && config.serverHost ? config.serverHost : '';
  if (!host) return 'minecraft:';
  const port = Number.isInteger(config.serverPort) ? config.serverPort : 19132;
  return `minecraft://connect/?serverUrl=${encodeURIComponent(host)}&serverPort=${port}`;
}

/**
 * Copy the bundled add-on packs into Bedrock's development pack folders.
 * Packs without a manifest.json are skipped, so an empty add-on folder
 * is harmless.
 */
async function installPacks(addonDir, comMojangDir) {
  const result = { installed: [], skipped: [] };

  if (!addonDir || !comMojangDir) {
    result.skipped.push('Add-on or Minecraft folder not found');
    return result;
  }

  for (const target of PACK_TARGETS) {
    const from = path.join(addonDir, target.source);
    if (!fs.existsSync(path.join(from, 'manifest.json'))) {
      result.skipped.push(`${target.source}: no manifest.json yet`);
      continue;
    }

    const to = path.join(comMojangDir, target.dest, target.folder);
    await fs.promises.rm(to, { recursive: true, force: true });
    await fs.promises.mkdir(path.dirname(to), { recursive: true });
    await fs.promises.cp(from, to, { recursive: true });
    result.installed.push(target.source);
  }

  return result;
}

module.exports = {
  detectMinecraft,
  getComMojangDir,
  buildLaunchUrl,
  installPacks,
  isWindows,
};
