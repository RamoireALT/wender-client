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
 * The skin a Bedrock player carries, by a lookup route:
 *   java    - the Java profile endpoints (the Java account of the same name)
 *   bedrock - GeyserMC's record of the skin the player last used on a server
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

module.exports = {
  fetchSkin,
};
