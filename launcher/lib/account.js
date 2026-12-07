'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');

// ---------------------------------------------------------------------------
// Player skins, from Mojang's public profile endpoints (no sign-in needed).
// ---------------------------------------------------------------------------

const SESSION_HOST = 'https://sessionserver.mojang.com';
const PROFILE_HOST = 'https://api.mojang.com';
const TEXTURE_HOST = 'textures.minecraft.net';
const MAX_SKIN_BYTES = 512 * 1024;
const MAX_JSON_BYTES = 64 * 1024;
const HISTORY_LIMIT = 4;

const NAME_RE = /^[A-Za-z0-9_ ]{1,16}$/;
const UUID_RE = /^[0-9a-fA-F]{32}$/;

function isValidName(name) {
  return typeof name === 'string' && NAME_RE.test(name);
}

/** GET a small body (JSON or PNG). Redirects to another host are refused. */
function getBuffer(url, redirectsLeft = 1) {
  return new Promise((resolve) => {
    const req = https.get(
      url,
      {
        timeout: 8000,
        headers: { 'User-Agent': 'WenderClientLauncher/0.1', Accept: 'image/png, application/json' },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          let next;
          try {
            const target = new URL(res.headers.location, url);
            if (target.hostname !== new URL(url).hostname) {
              resolve({ ok: false, reason: 'cross-host-redirect' });
              return;
            }
            next = target.toString();
          } catch {
            resolve({ ok: false, reason: 'bad-redirect' });
            return;
          }
          resolve(getBuffer(next, redirectsLeft - 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          resolve({ ok: false, reason: `http-${res.statusCode}` });
          return;
        }
        const limit = String(res.headers['content-type'] || '').includes('json')
          ? MAX_JSON_BYTES
          : MAX_SKIN_BYTES;
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > limit) {
            req.destroy();
            resolve({ ok: false, reason: 'too-large' });
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ ok: true, body: Buffer.concat(chunks) }));
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, reason: 'timeout' });
    });
    req.on('error', (error) => resolve({ ok: false, reason: error.code || 'network' }));
  });
}

function parseJson(buffer) {
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    return null;
  }
}

/** name -> UUID -> signed texture property -> skin PNG URL. */
async function skinUrlForName(name) {
  const lookup = await getBuffer(`${PROFILE_HOST}/users/profiles/minecraft/${encodeURIComponent(name)}`);
  if (!lookup.ok) return { ok: false, reason: lookup.reason };

  const profile = parseJson(lookup.body);
  const id = String(profile?.id || '');
  if (!UUID_RE.test(id)) return { ok: false, reason: 'no-profile' };

  const session = await getBuffer(`${SESSION_HOST}/session/minecraft/profile/${id}`);
  if (!session.ok) return { ok: false, reason: session.reason };

  const data = parseJson(session.body);
  const textures = Array.isArray(data?.properties)
    ? data.properties.find((entry) => entry && entry.name === 'textures')
    : null;
  if (!textures || typeof textures.value !== 'string') return { ok: false, reason: 'no-textures' };

  let decoded;
  try {
    decoded = JSON.parse(Buffer.from(textures.value, 'base64').toString('utf8'));
  } catch {
    return { ok: false, reason: 'unreadable' };
  }

  const raw = decoded?.textures?.SKIN?.url;
  if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw)) return { ok: false, reason: 'no-skin' };

  // The textures host still hands out http links; upgrade it, and only to that host.
  let url;
  try {
    url = new URL(raw.replace(/^http:\/\//i, 'https://'));
  } catch {
    return { ok: false, reason: 'no-skin' };
  }
  if (url.hostname !== TEXTURE_HOST) return { ok: false, reason: 'unexpected-host' };

  return { ok: true, url: url.toString(), name: String(profile.name || name) };
}

/**
 * The player's skin as a data URL the window can draw, kept on disk so the
 * launcher still shows it with no connection.
 * Resolves { png, cached } or { png: null, reason }.
 */
async function fetchSkin(cacheDir, name) {
  const file = path.join(cacheDir, 'skin.png');
  const cachedPng = () => {
    try {
      return `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
    } catch {
      return null;
    }
  };

  const located = isValidName(name) ? await skinUrlForName(name) : { ok: false, reason: 'bad-name' };
  const downloaded = located.ok ? await getBuffer(located.url) : { ok: false };

  if (!downloaded.ok) {
    const png = cachedPng();
    return png ? { png, cached: true } : { png: null, reason: located.reason || 'unavailable' };
  }

  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(file, downloaded.body);
  } catch {
    // A cache miss is not worth failing the lookup over.
  }
  return { png: `data:image/png;base64,${downloaded.body.toString('base64')}`, cached: false };
}

// ---------------------------------------------------------------------------
// Who the Microsoft Store / Xbox app on this PC is signed in with. Only the
// display name is read, from the account's local token cache.
// ---------------------------------------------------------------------------

const MAX_CACHE_BYTES = 4 * 1024 * 1024;

function readGamertag(file) {
  let raw;
  try {
    if (fs.statSync(file).size > MAX_CACHE_BYTES) return null;
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const match = /"gamertag"\s*:\s*"((?:[^"\\]|\\.){1,40})"/i.exec(raw);
  if (!match) return null;
  try {
    const name = JSON.parse(`"${match[1]}"`).trim();
    return isValidName(name) ? name : null;
  } catch {
    return null;
  }
}

function findGamertag(roots) {
  for (const root of roots) {
    if (!root) continue;
    let entries;
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = readGamertag(path.join(root, entry.name));
      if (name) return name;
    }
  }
  return null;
}

/** The Microsoft account Windows itself is signed in with (WinRT, read-only). */
function getWindowsAccount() {
  if (process.platform !== 'win32') {
    return Promise.resolve({ signedIn: false, reason: 'not-windows' });
  }

  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
    '$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {',
    "  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and",
    "  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0].MakeGenericMethod([object])",
    '[void][Windows.System.User, Windows.System, ContentType = WindowsRuntime]',
    '$op = [Windows.System.User]::GetForUserAsync((New-Object Windows.System.UserType))',
    '$users = $asTask.Invoke($null, @($op)).Result',
    '$u = @($users)[0]',
    "if (-not $u) { '{\"signedIn\":false}'; exit }",
    "$name = $asTask.Invoke($null, @($u.GetPropertyAsync('AccountName'))).Result",
    "$display = $asTask.Invoke($null, @($u.GetPropertyAsync('DisplayName'))).Result",
    "ConvertTo-Json -Compress -InputObject ([pscustomobject]@{ signedIn = $true; accountName = [string]$name; displayName = [string]$display })",
  ].join('\n');

  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 15000, windowsHide: true },
      (error, stdout) => {
        const text = String(stdout || '').trim();
        if (error || !text) {
          resolve({ signedIn: false, reason: 'unavailable' });
          return;
        }
        const parsed = parseJson(Buffer.from(text.split(/\r?\n/).pop(), 'utf8'));
        if (!parsed || !parsed.signedIn) {
          resolve({ signedIn: false, reason: 'no-account' });
          return;
        }
        resolve({
          signedIn: true,
          accountName: String(parsed.accountName || ''),
          displayName: String(parsed.displayName || ''),
        });
      }
    );
  });
}

/**
 * Who is signed in, as far as this PC can tell: the Xbox gamertag from the
 * local token cache, else the Windows account name, plus the skin.
 * Resolves { signedIn, name, source, skin, reason }.
 */
async function detectAccount(cacheDir) {
  if (process.platform !== 'win32') {
    return { signedIn: false, name: null, source: null, skin: null, reason: 'not-windows' };
  }

  const local = process.env.LOCALAPPDATA;
  const roots = [
    local ? path.join(local, 'XboxGameServices', 'Tokens') : null,
    local ? path.join(local, 'Xbox', 'Tokens') : null,
    local ? path.join(local, 'Microsoft', 'XboxGameServices') : null,
    local ? path.join(local, 'Packages', 'Microsoft.GamingApp_8wekyb3d8bbwe', 'LocalState') : null,
  ];

  const [gamertag, windowsAccount] = await Promise.all([
    Promise.resolve(findGamertag(roots)),
    getWindowsAccount(),
  ]);

  const name = gamertag || windowsAccount.accountName || windowsAccount.displayName || null;
  if (!isValidName(name)) {
    return { signedIn: false, name: null, source: null, skin: null, reason: 'no-account' };
  }

  const skin = await fetchSkin(cacheDir, name);
  return { signedIn: true, name, source: gamertag ? 'xbox' : 'windows', skin };
}

// ---------------------------------------------------------------------------
// A short history of account names, so you can switch between them.
// ---------------------------------------------------------------------------

function createAccountStore(userDataDir) {
  const file = path.join(userDataDir, 'accounts.json');

  function load() {
    const parsed = (() => {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        return null;
      }
    })();
    const selected = typeof parsed?.selected === 'string' ? parsed.selected : null;
    const history = Array.isArray(parsed?.history) ? parsed.history : [];
    return {
      selected: isValidName(selected) ? selected : null,
      history: history.filter(isValidName).slice(0, HISTORY_LIMIT),
    };
  }

  function save(next) {
    const current = load();
    const requested = next && typeof next.selected === 'string' ? next.selected.trim() : '';
    const selected = isValidName(requested) ? requested : null;
    const history = [selected, ...current.history]
      .filter(isValidName)
      .filter((name, index, list) => list.indexOf(name) === index)
      .slice(0, HISTORY_LIMIT);
    const clean = { selected, history };
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(clean, null, 2), 'utf8');
    } catch {
      // History is a convenience; failing to write it changes nothing.
    }
    return clean;
  }

  return { load, save, file };
}

module.exports = { detectAccount, fetchSkin, createAccountStore, isValidName };
