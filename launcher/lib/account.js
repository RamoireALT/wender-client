'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');

// ---------------------------------------------------------------------------
// Player skins, from Mojang's public profile endpoints (no sign-in needed).
// ---------------------------------------------------------------------------

const SESSION_HOST = 'https://sessionserver.mojang.com';
const PROFILE_HOST = 'https://api.mojang.com';
const TEXTURE_HOST = 'textures.minecraft.net';
// Bedrock skins by XUID: works for a player who has no Java account at all.
const GEYSER_HOST = 'https://api.geysermc.org';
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

/**
 * The skin a gamertag carries, by a lookup route:
 *   java  - the Java profile endpoints (the Java account of the same name)
 *   boxed - BoxedMinecrafts' Xbox lookup (a Bedrock gamertag, no Java needed)
 */
async function skinUrlForName(name, route) {
  if (route === 'bedrock') {
    // GeyserMC keeps the last skin a Bedrock player used on a server: the
    // answer is a signed texture property, exactly like Java's.
    const answer = await getBuffer(`${GEYSER_HOST}/v2/skin/${encodeURIComponent(name)}`, {
      timeout: LOOKUP_TIMEOUT,
      headers: { Accept: 'application/json' },
    });
    if (!answer.ok) return { ok: false, reason: answer.reason };
    const data = parseJson(answer.body);
    if (!data || typeof data.value !== 'string') return { ok: false, reason: 'no-skin' };
    return textureSkinUrl(data.value);
  }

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

  const skin = textureSkinUrl(textures.value);
  return skin.ok ? { ...skin, name: String(profile.name || name) } : skin;
}

/**
 * A signed texture property (base64 JSON) -> the skin PNG's URL. Only the
 * textures host is accepted, over https.
 */
function textureSkinUrl(value) {
  let decoded;
  try {
    decoded = JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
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

  return { ok: true, url: url.toString() };
}

/**
 * The player's skin as a data URL the window can draw, kept on disk so the
 * launcher still shows it with no connection.
 * Resolves { png, cached } or { png: null, reason }.
 */
async function fetchSkin(cacheDir, name, route = 'java') {
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'player';
  const file = path.join(cacheDir, `skin-${route}-${slug}.png`);
  const cachedPng = () => {
    try {
      return `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
    } catch {
      return null;
    }
  };

  const located = isValidName(name) ? await skinUrlForName(name, route) : { ok: false, reason: 'bad-name' };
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
// Signing in the way Minecraft itself does: Microsoft -> Xbox Live -> XSTS,
// then the player's own Xbox profile for the gamertag and their skin.
//
// The account is chosen by the person, in Microsoft's own sign-in page, with a
// code (the "device code" flow). The launcher never sees the password, reads
// nothing off the computer, and only ever shows the in-game name.
// ---------------------------------------------------------------------------

const MSA_DEVICE_URL = 'https://login.live.com/oauth20_connect.srf';
// Xbox Live's own public client id: the one every Minecraft launcher signs in with.
const XBOX_CLIENT_ID = '00000000402B5328';
const XBOX_SCOPE = 'XboxLive.signin offline_access';
const XBOX_TOKEN_URL = 'https://login.live.com/oauth20_token.srf';
const XBL_URL = 'https://user.auth.xboxlive.com/user/authenticate';
const XSTS_URL = 'https://xsts.auth.xboxlive.com/xsts/authorize';
const PEOPLE_URL = 'https://profile.xboxlive.com/users/me/profile/settings';
const LOOKUP_TIMEOUT = 9000;

/** POST a form body and get JSON back (never throws). */
function postForm(url, body, headers = {}) {
  return new Promise((resolve) => {
    let target;
    try {
      target = new URL(url);
    } catch {
      resolve({ ok: false, reason: 'bad-url' });
      return;
    }
    const payload = Buffer.from(body, 'utf8');
    const req = https.request(
      {
        hostname: target.hostname,
        path: target.pathname + target.search,
        method: 'POST',
        timeout: LOOKUP_TIMEOUT,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': payload.length,
          'User-Agent': 'WenderClientLauncher/0.1',
          Accept: 'application/json',
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_JSON_BYTES) {
            req.destroy();
            resolve({ ok: false, reason: 'too-large' });
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const data = parseJson(Buffer.from(text, 'utf8'));
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data, text });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, reason: 'timeout' });
    });
    req.on('error', (error) => resolve({ ok: false, reason: error.code || 'network' }));
    req.end(payload);
  });
}

/** POST a JSON body and get JSON back (never throws). */
function postJson(url, value, headers = {}) {
  return postForm(url, JSON.stringify(value), { 'Content-Type': 'application/json', ...headers });
}

/** The error a Microsoft endpoint returned, in a few words. */
function msaError(result) {
  const data = result && result.data;
  if (!data) return 'The sign-in page did not answer. Check your connection and try again.';
  const code = String(data.error || '');
  if (code === 'authorization_pending') return 'Waiting for the code to be entered…';
  if (code === 'slow_down') return 'Waiting for the code to be entered…';
  if (code === 'expired_token' || code === 'code_expired') return 'The code expired. Start again to get a new one.';
  if (code === 'authorization_declined' || code === 'access_denied') return 'The sign-in was cancelled.';
  return String(data.error_description || data.message || code || 'Sign-in failed.').split('\r')[0].slice(0, 160);
}

/**
 * Step 1: a code to enter on Microsoft's page. Resolves
 * { ok, deviceCode, userCode, url, expiresIn, interval }.
 */
async function startSignIn() {
  const body = new URLSearchParams({
    client_id: XBOX_CLIENT_ID,
    scope: XBOX_SCOPE,
    response_type: 'device_code',
  }).toString();
  const result = await postForm(MSA_DEVICE_URL, body);
  const data = result.data;
  if (!result.ok || !data || !data.device_code) {
    return { ok: false, message: msaError(result) };
  }
  return {
    ok: true,
    deviceCode: String(data.device_code),
    userCode: String(data.user_code || ''),
    url: String(data.verification_uri || 'https://www.microsoft.com/link'),
    expiresIn: Number(data.expires_in) || 900,
    interval: Number(data.interval) || 5,
  };
}

/**
 * Step 2, once: ask whether the code has been entered. Resolves
 * { pending } | { ok: true, refreshToken } | { ok: false, message }.
 */
async function pollSignIn(deviceCode) {
  const body = new URLSearchParams({
    client_id: XBOX_CLIENT_ID,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    device_code: deviceCode,
  }).toString();
  const result = await postForm(XBOX_TOKEN_URL, body);
  const data = result.data || {};
  const error = String(data.error || '');
  if (error === 'authorization_pending' || error === 'slow_down') return { pending: true };
  if (!result.ok || !data.refresh_token) return { ok: false, message: msaError(result) };
  return { ok: true, refreshToken: String(data.refresh_token) };
}

/**
 * A refresh token -> Xbox Live user token -> XSTS token.
 * Resolves { ok, refreshToken, userHash, xsts } or { ok: false, reason }.
 */
async function xstsFor(refreshToken) {
  const oauthBody = new URLSearchParams({
    client_id: XBOX_CLIENT_ID,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    scope: XBOX_SCOPE,
  }).toString();
  const oauth = await postForm(XBOX_TOKEN_URL, oauthBody);
  if (!oauth.ok || !oauth.data || !oauth.data.access_token) {
    return { ok: false, reason: 'sign-in-expired' };
  }
  const accessToken = String(oauth.data.access_token);
  const nextRefresh = oauth.data.refresh_token ? String(oauth.data.refresh_token) : refreshToken;

  const user = await postJson(XBL_URL, {
    Properties: {
      AuthMethod: 'RPS',
      SiteName: 'user.auth.xboxlive.com',
      RpsTicket: `d=${accessToken}`,
    },
    RelyingParty: 'http://auth.xboxlive.com',
    TokenType: 'JWT',
  });
  const userToken = user.data && user.data.Token ? String(user.data.Token) : null;
  if (!userToken) return { ok: false, reason: 'xbox-rejected' };

  const xsts = await postJson(XSTS_URL, {
    Properties: { SandboxId: 'RETAIL', UserTokens: [userToken] },
    RelyingParty: 'http://xboxlive.com',
    TokenType: 'JWT',
  });
  if (!xsts.ok || !xsts.data || !xsts.data.Token) {
    // 2148916233: no Xbox profile yet, 2148916238: a child account, 2148916235: region
    const xerr = String((xsts.data && xsts.data.XErr) || '');
    return {
      ok: false,
      reason: xerr === '2148916233' ? 'no-xbox-profile' : 'xbox-rejected',
      xerr,
    };
  }
  const claims = (xsts.data.DisplayClaims && xsts.data.DisplayClaims.xui) || [];
  const userHash = claims[0] && claims[0].uhs ? String(claims[0].uhs) : null;
  if (!userHash) return { ok: false, reason: 'xbox-rejected' };
  return { ok: true, refreshToken: nextRefresh, userHash, xsts: String(xsts.data.Token) };
}

/**
 * The Xbox profile of a signed-in player: their gamertag (the in-game name) and
 * the XUID, which is also the id of the skin they play with.
 */
async function xboxProfile(userHash, xsts) {
  const url =
    `${PEOPLE_URL}?settings=Gamertag,ModernGamertag,UniqueModernGamertag&lang=en-US`;
  const headers = {
    Authorization: `XBL3.0 x=${userHash};${xsts}`,
    'x-xbl-contract-version': '2',
    Accept: 'application/json',
  };
  const result = await new Promise((resolve) => {
    const req = https.get(url, { headers: { ...headers, 'User-Agent': 'WenderClientLauncher/0.1' }, timeout: LOOKUP_TIMEOUT }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const data = parseJson(Buffer.concat(chunks));
        resolve({ ok: res.statusCode === 200, data });
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false });
    });
    req.on('error', () => resolve({ ok: false }));
  });
  if (!result.ok || !result.data) return { gamertag: null, xuid: null };

  const settings = result.data?.profileUsers?.[0]?.settings || [];
  const value = (name) => {
    const hit = settings.find((entry) => entry && entry.id === name);
    return hit && hit.value ? String(hit.value) : null;
  };
  const xuid = result.data?.profileUsers?.[0]?.id ? String(result.data.profileUsers[0].id) : null;
  return {
    gamertag: value('Gamertag') || value('ModernGamertag') || value('UniqueModernGamertag'),
    xuid,
  };
}

/** The skin a Bedrock player uses, by their XUID. */
/**
 * The player's Bedrock skin, by the gamertag their sign-in gave us.
 *
 * There is no official skin API for Bedrock, so this goes through the Java
 * profile endpoints with the same gamertag: for a player who also owns Java
 * (which is most of them) that is the skin they actually wear, and it is the
 * one service that answers reliably. The old Bedrock XUID services are gone
 * (codetools no longer resolves, mcprofile times out, GeyserMC answers {}), so
 * they are only a fallback when Java has nothing.
 */
async function bedrockSkin(xuid, gamertag, cacheDir) {
  if (!cacheDir) return { png: null, reason: 'no-cache-dir' };
  // A Java account of the same gamertag first, then the Bedrock account itself.
  const routes = [];
  if (isValidName(gamertag)) routes.push({ route: 'java', key: gamertag });
  if (xuid) routes.push({ route: 'bedrock', key: String(xuid) });
  for (const { route, key } of routes) {
    const found = await fetchSkin(cacheDir, key, route);
    if (found.png) return { png: found.png, cached: found.cached, from: route };
  }
  return { png: null, reason: 'no-skin' };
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
  startSignIn,
  pollSignIn,
  xstsFor,
  xboxProfile,
  bedrockSkin,
  fetchSkin,
  createAccountStore,
  isValidName,
};
