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
function getBuffer(url, options = {}, redirectsLeft = 1) {
  const { timeout = 8000, headers } = options;
  return new Promise((resolve) => {
    const req = https.get(
      url,
      {
        timeout,
        headers: {
          'User-Agent': 'WenderClientLauncher/0.1',
          Accept: 'image/png, application/json',
          ...(headers || {}),
        },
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
          resolve(getBuffer(next, options, redirectsLeft - 1));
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
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'player';
  const file = path.join(cacheDir, `skin-${slug}.png`);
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
// Who this PC is signed in with.
//
// Which Minecraft account is active cannot be read off the disk: the Store's
// token cache is encrypted and Minecraft's own profile files are locked while
// it runs. What Windows does keep in the clear is the list of Microsoft
// accounts added to this PC (Settings > Accounts > Email & accounts) — the same
// list the Store and Xbox app sign in through. Each of those addresses is tried
// as a gamertag (most people use the same name in both places) and the rest of
// the account's email as the seed for a default avatar, so the launcher opens
// already showing who is signed in. Read-only; nothing is written or sent.
// ---------------------------------------------------------------------------

/** Xbox gamertags are 1-15 characters of letters, digits and spaces. */
const GAMERTAG_RE = /^[A-Za-z0-9_ ]{1,15}$/;
const LOOKUP_TIMEOUT = 6000;
const PROFILE_HOST_MC = 'https://api.minecraftservices.com';
const NEWLINE = String.fromCharCode(10);
const IDENTITY_KEY = 'HKCU:\\Software\\Microsoft\\IdentityCRL\\UserExtendedProperties';
const IDENTITY_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  `$key = '${IDENTITY_KEY}'`,
  'if (-not (Test-Path $key)) { "[]"; exit }',
  '$rows = @()',
  'foreach ($k in Get-ChildItem $key) {',
  '  $p = Get-ItemProperty $k.PSPath',
  '  $rows += [pscustomobject]@{',
  '    email = [string]$k.PSChildName',
  '    puid = [string]$p.puid',
  '    cid = [string]$p.cid',
  '  }',
  '}',
  'ConvertTo-Json -Compress -InputObject @($rows)',
].join('\n');
const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,64}\.[A-Za-z]{2,}$/;

/**
 * The Microsoft accounts added to this PC, most recently used first.
 * Resolves [{ email, puid, cid }].
 */
async function windowsIdentities() {
  if (process.platform !== 'win32') return [];
  const rows = (await runPowerShell(IDENTITY_SCRIPT)) || [];
  return rows
    .filter((row) => row && typeof row === 'object')
    .map((row) => ({
      email: String(row.email || '').trim(),
      puid: String(row.puid || '').trim(),
      cid: String(row.cid || '').trim(),
    }))
    .filter((row) => EMAIL_RE.test(row.email));
}

/** The part of an email address before the @, as a gamertag candidate. */
function nameFromEmail(email) {
  const local = String(email || '').split('@')[0];
  return toGamertag(local.replace(/[._-]+/g, ' '));
}

/** A stable number from a string, for picking colours and avatars. */
function hashString(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

// One PowerShell run, because starting it is the slow part (~1 s).
const WHO_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  '$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {',
  "  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and",
  "  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]",
  'function Await($op, $type) { $asTask.MakeGenericMethod($type).Invoke($null, @($op)).Result }',
  '$users = @()',
  'try {',
  '  [void][Windows.System.User, Windows.System, ContentType = WindowsRuntime]',
  '  $users = @(Await ([Windows.System.User]::FindAllAsync([Windows.System.UserType]::LocalUser)) ([System.Collections.Generic.IReadOnlyList[Windows.System.User]]))',
  '} catch {',
  '  try { $users = @([Windows.System.User]::GetDefault()) } catch { $users = @() }',
  '}',
  '$found = @()',
  'foreach ($u in $users) {',
  '  if (-not $u) { continue }',
  '  try {',
  "    $display = Await ($u.GetPropertyAsync('DisplayName')) ([object])",
  "    $account = Await ($u.GetPropertyAsync('AccountName')) ([object])",
  "    $found += [pscustomobject]@{ display = [string]$display; account = [string]$account }",
  '  } catch { }',
  '}',
  'if ($found.Count -eq 0) {',
  '  $who = [Security.Principal.WindowsIdentity]::GetCurrent().Name',
  "  $found += [pscustomobject]@{ display = ''; account = [string]$who }",
  '}',
  'ConvertTo-Json -Compress -InputObject @($found)',
].join('\n');

function runPowerShell(script) {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: 15000, windowsHide: true },
      (error, stdout) => {
        const text = String(stdout || '').trim();
        if (error || !text) {
          resolve(null);
          return;
        }
        const parsed = parseJson(Buffer.from(text.split(/\r?\n/).pop(), 'utf8'));
        resolve(Array.isArray(parsed) ? parsed : parsed ? [parsed] : null);
      }
    );
  });
}

/** The Microsoft accounts signed in to Windows, in the order Windows lists them. */
async function windowsUsers() {
  if (process.platform !== 'win32') return [];
  const rows = (await runPowerShell(WHO_SCRIPT)) || [];
  return rows
    .filter((row) => row && typeof row === 'object')
    .map((row) => ({
      display: String(row.display || '').trim(),
      account: String(row.account || '').trim(),
    }));
}

/**
 * A Windows display name as a Minecraft gamertag: spaces are legal inside a
 * gamertag but not at its edges.
 */
function toGamertag(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (!name || !GAMERTAG_RE.test(name)) return null;
  return name;
}

/**
 * Minecraft's public profile for a name: whether it exists, and the skin if it
 * has one (a Java account does; a Bedrock account's skin lives with Xbox).
 * Resolves { found, name, skinUrl }.
 */
async function bedrockProfile(name) {
  const lookup = await getBuffer(
    `${PROFILE_HOST_MC}/minecraft/profile/lookup/name/${encodeURIComponent(name)}`,
    { timeout: LOOKUP_TIMEOUT, headers: { Accept: 'application/json' } }
  );
  if (!lookup.ok) return { found: false, reason: lookup.reason };

  const profile = parseJson(lookup.body);
  const id = String(profile?.id || '');
  if (!UUID_RE.test(id)) return { found: false, reason: 'no-profile' };

  const session = await getBuffer(`${SESSION_HOST}/session/minecraft/profile/${id}`, {
    timeout: LOOKUP_TIMEOUT,
    headers: { Accept: 'application/json' },
  });
  if (!session.ok) return { found: true, name: String(profile.name || name), skinUrl: null };

  const data = parseJson(session.body);
  const property = Array.isArray(data?.properties)
    ? data.properties.find((entry) => entry && entry.name === 'textures')
    : null;
  if (!property || typeof property.value !== 'string') {
    return { found: true, name: String(profile.name || name), skinUrl: null };
  }

  let decoded = null;
  try {
    decoded = JSON.parse(Buffer.from(property.value, 'base64').toString('utf8'));
  } catch {
    decoded = null;
  }

  const raw = decoded?.textures?.SKIN?.url;
  let skinUrl = null;
  if (typeof raw === 'string') {
    try {
      const url = new URL(raw.replace(/^http:\/\//i, 'https://'));
      if (url.hostname === TEXTURE_HOST) skinUrl = url.toString();
    } catch {
      skinUrl = null;
    }
  }

  return { found: true, name: String(profile.name || name), skinUrl };
}

/** One skin PNG per gamertag on disk, so it still shows with no connection. */
async function skinForName(cacheDir, name, profile) {
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'player';
  const file = path.join(cacheDir, `skin-${slug}.png`);
  const cachedPng = () => {
    try {
      return `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
    } catch {
      return null;
    }
  };

  if (profile && profile.skinUrl) {
    const downloaded = await getBuffer(profile.skinUrl, { timeout: LOOKUP_TIMEOUT });
    if (downloaded.ok) {
      try {
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(file, downloaded.body);
      } catch {
        // A cache miss is not worth failing the lookup over.
      }
      return { png: `data:image/png;base64,${downloaded.body.toString('base64')}`, cached: false };
    }
  }

  const png = cachedPng();
  return png ? { png, cached: true } : { png: null, reason: 'no-skin' };
}

/**
 * The account this PC is signed in with, resolved to a Minecraft profile.
 * Resolves { signedIn, name, source, skin, others, reason }.
 */
async function detectAccount(cacheDir) {
  if (process.platform !== 'win32') {
    return { signedIn: false, name: null, source: null, skin: null, others: [], reason: 'not-windows' };
  }

  const identities = await windowsIdentities();
  if (identities.length === 0) {
    return { signedIn: false, name: null, source: null, skin: null, others: [], reason: 'no-account' };
  }

  // Try each signed-in address's name as a gamertag, most recent first.
  const tried = [];
  let match = null;
  for (const identity of identities.slice(0, 4)) {
    const candidate = nameFromEmail(identity.email);
    if (!candidate || tried.includes(candidate.toLowerCase())) continue;
    tried.push(candidate.toLowerCase());
    const profile = await bedrockProfile(candidate);
    if (profile.found) {
      match = { name: profile.name || candidate, profile, identity };
      break;
    }
  }

  const others = identities
    .map((identity) => identity.email)
    .filter((email) => !match || email !== match.identity.email)
    .slice(0, 3);

  const base = {
    signedIn: true,
    source: 'windows',
    email: identities[0].email,
    avatarSeed: String(hashString(identities[0].email)),
    others,
  };

  if (!match) {
    // The address is not a gamertag: the account is still known, so show it
    // with an avatar made from the address and say the skin is elsewhere.
    const shown = nameFromEmail(identities[0].email) || identities[0].email;
    return { ...base, name: shown, skin: { png: null, reason: 'no-skin' }, reason: 'gamertag-unknown' };
  }

  const skin = await skinForName(cacheDir, match.name, match.profile);
  return {
    ...base,
    name: match.name,
    email: match.identity.email,
    avatarSeed: String(hashString(match.identity.email)),
    skin,
  };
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

module.exports = {
  detectAccount,
  fetchSkin,
  createAccountStore,
  isValidName,
  bedrockProfile,
  skinForName,
  windowsIdentities,
  nameFromEmail,
  hashString,
};
