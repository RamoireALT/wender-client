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
 * The URL Windows hands to Minecraft. The `minecraft:` protocol is Mojang's
 * own and needs no injection or game modification. The launcher no longer
 * joins a server, so the URL simply opens the game.
 */
function buildLaunchUrl() {
  return 'minecraft:';
}

/* ------------------------------------------------------- in-game component */

/** Where the in-game component sits: beside the app in a build, ../component in dev. */
function componentDir(isPackaged, resourcesPath, appDir) {
  return isPackaged ? path.join(resourcesPath, 'component') : path.join(appDir, '..', 'component');
}

/**
 * The file the launcher injects: Wender.dll, which the build workflow writes.
 * Windows paths are not case-sensitive, so one name covers a lower-case copy.
 * In a build the DLL sits in resources/component; from source it sits in
 * component/build. Null when the build has not produced it.
 */
function findComponent(componentDirPath) {
  if (!componentDirPath) return null;
  const candidates = [
    path.join(componentDirPath, 'Wender.dll'),
    path.join(componentDirPath, 'build', 'Wender.dll'),
  ];
  for (const candidate of candidates) {
    const file = path.resolve(candidate);
    try {
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // not there: try the next place
    }
  }
  return null;
}

/**
 * Start Minecraft with the component loaded into it.
 *
 * The component is injected by a tiny PowerShell helper: the launcher starts
 * Minecraft itself, waits for its process, and the helper loads the DLL with
 * CreateRemoteThread(LoadLibraryW). Everything is logged to a file beside the
 * launcher's data, because a window-less launcher has nowhere else to say it.
 * Resolves { started, injected, pid, log } or { started: false, error }.
 */
async function launchWithComponent({ dllPath, scriptPath, logPath, args }) {
  const log = [];
  const write = (line) => {
    log.push(`${new Date().toISOString()} ${line}`);
    try {
      fs.writeFileSync(logPath, log.join('\n') + '\n', 'utf8');
    } catch {
      // a log we cannot write is not worth failing a launch over
    }
  };

  write(`component: ${dllPath}`);
  write(`launching: minecraft: ${args.join(' ')}`.trim());

  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = execFile(
    powershell,
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath,
      '-DllPath', dllPath, '-LogPath', logPath, ...args],
    { windowsHide: true },
    (error) => {
      if (error) write(`the helper reported: ${error.message}`);
    },
  );
  return { started: true, log: logPath };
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
  componentDir,
  findComponent,
  launchWithComponent,
  installPacks,
  isWindows,
};
