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

/* ---------------------------------------------------- is the game running? */

// The process Minecraft Bedrock opens for itself on Windows.
const GAME_PROCESS = 'Minecraft.Windows';

// Tauri/Tasklist output is one line per process; this reads its length.
function processCount(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return 0;
  const first = text.split(/\r?\n/)[0];
  const n = Number.parseInt(first, 10);
  return Number.isFinite(n) ? n : 0;
}

/**
 * How many Minecraft processes are running right now.
 *
 * Two checks, because one of them is not enough on its own:
 *
 *  - `tasklist` is fast (a few hundred ms) and is asked first. But the game is
 *    a Microsoft Store app that keeps running while its window is closed, and
 *    tasklist does not always list it. Trusting it alone is how the launcher
 *    came to say "starting" while Minecraft was open.
 *  - `Get-Process` uses the same process list Task Manager shows, so it does
 *    see a Store app that is still alive. It costs about a second, so it is
 *    only asked when tasklist says nothing is running.
 *
 * Resolves 0 on any failure, so a missing game reads as "not running".
 */
function countGameProcesses() {
  if (!isWindows()) return Promise.resolve(0);

  const viaTasklist = new Promise((resolve) => {
    execFile(
      'tasklist.exe',
      ['/FI', `IMAGENAME eq ${GAME_PROCESS}.exe`, '/NH', '/FO', 'CSV'],
      { timeout: 5000, windowsHide: true },
      (error, stdout) => {
        if (error) return resolve(0);
        // "INFO: No tasks are running..." is one line and matches nothing
        const lines = String(stdout || '')
          .split(/\r?\n/)
          .filter((line) => /^"/.test(line.trim()));
        resolve(lines.length);
      }
    );
  });

  const viaPowerShell = new Promise((resolve) => {
    const command = `@(Get-Process -Name '${GAME_PROCESS}' -ErrorAction SilentlyContinue).Count`;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { timeout: 8000, windowsHide: true },
      (error, stdout) => {
        const n = Number.parseInt(String(stdout || '').trim(), 10);
        resolve(error || !Number.isFinite(n) ? 0 : n);
      }
    );
  });

  return viaTasklist.then((fast) => (fast > 0 ? fast : viaPowerShell));
}

/** True while any Minecraft process is running. */
async function isGameRunning() {
  return (await countGameProcesses()) > 0;
}

/**
 * Follow the game for as long as the launcher runs: `onChange(running)` fires
 * whenever it starts or stops. Polling is what an external process allows -
 * Windows has no event for "that app closed" - so the gap between checks is
 * wider than one check takes (tasklist plus, when it sees nothing, the
 * PowerShell fallback: about 1.5 s), or the checks would queue up.
 */
function watchGame(onChange, { intervalMs = 3000 } = {}) {
  let last = null;
  let timer = null;
  let stopped = false;

  const tick = async () => {
    if (stopped) return;
    const startedAt = Date.now();
    const running = await isGameRunning();
    if (stopped) return;
    // never let a slow answer run the next check before this one is done
    const wait = Math.max(intervalMs, Date.now() - startedAt + 500);
    if (running !== last) {
      last = running;
      try {
        onChange(running);
      } catch {
        // a listener that throws must not stop the watch
      }
    }
    timer = setTimeout(tick, wait);
    if (timer.unref) timer.unref();
  };

  tick();

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
    /** The last answer, or null before the first poll. */
    get current() {
      return last;
    },
  };
}

/**
 * The game's own processes, as a list of { pid, path }, read from one
 * PowerShell call.
 *
 * `path` is what tells two copies apart: the Store app runs
 * Minecraft.Windows.exe, and the Store's launcher (gamelaunchhelper.exe) sits
 * beside it in the same install folder. Only the game itself counts as "the
 * game is open"; the helper alone does not.
 */
function gameProcesses() {
  if (!isWindows()) return Promise.resolve([]);
  const command =
    "Get-Process -Name 'Minecraft.Windows' -ErrorAction SilentlyContinue | " +
    'ForEach-Object { $_.Id.ToString() + "|" + $_.Path }';
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { timeout: 10000, windowsHide: true },
      (error, stdout) => {
        if (error) return resolve([]);
        const list = String(stdout || '')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => /^\d+\|/.test(line))
          .map((line) => {
            const [pid, ...rest] = line.split('|');
            return { pid: Number.parseInt(pid, 10), path: rest.join('|') };
          })
          .filter((entry) => Number.isFinite(entry.pid));
        resolve(list);
      }
    );
  });
}

/**
 * Close the game, then wait for it to be gone.
 *
 * A relaunch must not run beside the old copy: two Minecraft windows sharing
 * one save folder is how a world gets damaged. So the launcher asks the game to
 * close, waits for the process to disappear, and only then starts it again.
 * Resolves true when the game has closed.
 */
async function closeGame({ timeoutMs = 20000 } = {}) {
  if (!isWindows()) return false;
  await new Promise((resolve) => {
    execFile(
      'taskkill.exe',
      ['/IM', `${GAME_PROCESS}.exe`, '/T'],
      { timeout: 10000, windowsHide: true },
      () => resolve(),
    );
  });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isGameRunning())) return true;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return false;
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
  // WenderClient.dll is the client itself (ImGui, injected by LoadLibrary, no
  // exported entry point); Wender.dll is the older proof-of-panel component
  // kept as a fallback. The client wins when both are there.
  const candidates = [
    path.join(componentDirPath, 'WenderClient.dll'),
    path.join(componentDirPath, 'vendor', 'WenderClient.dll'),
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

/** Does this DLL answer on the launcher's pipe? The shipped client does not. */
function speaksHandshake(dllPath) {
  return !/WenderClient\.dll$/i.test(String(dllPath || ''));
}

/**
 * Start Minecraft with the component loaded into it.
 *
 * The component is injected by a tiny PowerShell helper: the launcher starts
 * Minecraft itself, waits for its process, and the helper loads the DLL with
 * CreateRemoteThread(LoadLibraryW). Everything is logged to a file beside the
 * launcher's data, because a window-less launcher has nowhere else to say it.
 *
 * `readyPath` is a file the helper writes the moment the DLL reports itself
 * loaded: the launcher watches it instead of guessing when the game is up.
 * Resolves { started, readyPath, log } or { started: false, error }.
 */
async function launchWithComponent({ dllPath, scriptPath, logPath, readyPath, args, waitForWindow = true }) {
  // The helper writes its own lines to this same file, so each line is
  // appended: rewriting the file from here would wipe the helper's log and the
  // very reason a launch failed would be gone.
  const write = (line) => {
    try {
      fs.appendFileSync(logPath, `${new Date().toISOString()} launcher: ${line}\n`, 'utf8');
    } catch {
      // a log we cannot write is not worth failing a launch over
    }
  };

  write(`component: ${dllPath}`);
  write(`load timing: ${waitForWindow ? 'once the game window is up' : 'as soon as the game starts'}`);
  write(`launching: minecraft: ${args.join(' ')}`.trim());

  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = execFile(
    powershell,
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath,
      '-DllPath', dllPath, '-LogPath', logPath, '-ReadyPath', readyPath || logPath + '.ready',
      '-ExpectHandshake', speaksHandshake(dllPath) ? '1' : '0',
      // 1: the client is loaded once the game's window is up, not during its
      // start-up (see inject.ps1); 0: as soon as the process exists
      '-WaitForWindow', waitForWindow ? '1' : '0', ...args],
    { windowsHide: true },
    (error) => {
      if (error) write(`the helper reported: ${error.message}`);
    },
  );
  return { started: true, log: logPath, readyPath: readyPath || logPath + '.ready' };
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
  speaksHandshake,
  detectMinecraft,
  getComMojangDir,
  buildLaunchUrl,
  componentDir,
  findComponent,
  countGameProcesses,
  gameProcesses,
  isGameRunning,
  closeGame,
  watchGame,
  launchWithComponent,
  installPacks,
  isWindows,
};
