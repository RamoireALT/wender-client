/*
 * Discord sign-in for Wender Client.
 *
 * The launcher is an open app, so it cannot keep a client secret. That is why
 * this is the authorization-code flow with PKCE: the app makes a random
 * verifier, sends only its hash, and the code that comes back is useless
 * without the verifier. No secret is ever shipped inside the launcher.
 *
 * The sign-in happens in the user's own browser, so Discord's own page shows
 * what is being asked for, and the password is never seen by us.
 */
'use strict';

const crypto = require('crypto');
const http = require('http');

const AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';
const TOKEN_URL = 'https://discord.com/api/oauth2/token';
const API_URL = 'https://discord.com/api/v10';

/** What the launcher asks for: who they are, and their avatar. Nothing else. */
const SCOPES = 'identify';

/** Where Discord sends the browser back. Must match the app's redirect list. */
const REDIRECT_URI = 'https://ramoirealt.github.io/wender-client/auth/';

const CLIENT_ID = '1579977789799669763';

/** How long a sign-in attempt is allowed to sit waiting for the browser. */
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;

function base64url(buffer) {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * A local loopback receiver, for the case where the browser is on this machine
 * and the redirect can be handled here instead of on the web page.
 *
 * Discord requires the redirect to be https, so the web page is the real path;
 * this is kept because a future "localhost" redirect (allowed for some app
 * types) would make the round trip invisible to the user.
 */
function waitForLoopbackCode(port) {
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      const url = new URL(request.url, `http://127.0.0.1:${port}`);
      const code = url.searchParams.get('code');
      const error = url.searchParams.get('error');
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(
        '<!doctype html><meta charset="utf-8"><title>Wender Client</title>' +
          '<body style="background:#0b0812;color:#e9e2ff;font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0">' +
          `<div style="text-align:center"><h1 style="color:#a06bff">${code ? 'Signed in' : 'Sign-in cancelled'}</h1>` +
          '<p>You can close this tab and go back to the launcher.</p></div></body>',
      );
      server.close();
      resolve(code ? { code } : { error: error || 'cancelled' });
    });
    server.listen(port, '127.0.0.1');
    setTimeout(() => {
      try {
        server.close();
      } catch {
        // already closed
      }
      resolve({ error: 'timeout' });
    }, SIGN_IN_TIMEOUT_MS).unref();
  });
}

/**
 * Step 1: everything the window needs to open the browser.
 * Resolves { ok, url, verifier, state } or { ok: false, message }.
 */
function startSignIn() {
  try {
    const verifier = base64url(crypto.randomBytes(32));
    const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
    const state = base64url(crypto.randomBytes(16));

    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('client_id', CLIENT_ID);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', REDIRECT_URI);
    url.searchParams.set('scope', SCOPES);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('state', state);
    url.searchParams.set('prompt', 'consent');

    return { ok: true, url: url.toString(), verifier, state };
  } catch (error) {
    return { ok: false, message: `Could not start the Discord sign-in: ${error.message}` };
  }
}

/** Turn Discord's error JSON into a sentence a person can act on. */
function discordError(status, data) {
  const code = String((data && (data.error || data.error_description)) || '');
  if (status === 400 && /invalid_grant/i.test(code)) {
    return 'That sign-in link has expired. Press Sign in again.';
  }
  if (status === 401) {
    return 'Discord rejected the launcher’s application settings. The Client ID or redirect URL does not match.';
  }
  if (status === 429) {
    return 'Discord is rate-limiting the launcher. Try again in a minute.';
  }
  return code || `Discord answered with ${status}.`;
}

async function postForm(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'WenderClient (launcher)',
    },
    body: body.toString(),
  });
  const text = await response.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { ok: response.ok, status: response.status, data };
}

/**
 * Step 2: the code from the browser becomes a token, then the profile.
 * Resolves { ok, profile: { id, username, displayName, avatar, tag }, token }
 * or { ok: false, message }.
 */
async function finishSignIn({ code, verifier }) {
  if (!code) return { ok: false, message: 'Discord did not send a code back. Try signing in again.' };

  const result = await postForm(
    TOKEN_URL,
    new URLSearchParams({
      client_id: CLIENT_ID,
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    }),
  );

  if (!result.ok || !result.data || !result.data.access_token) {
    return { ok: false, message: discordError(result.status, result.data) };
  }

  const token = String(result.data.access_token);
  const profile = await fetchProfile(token);
  if (!profile) return { ok: false, message: 'Discord did not say who signed in. Try again.' };
  return { ok: true, profile, token };
}

/** Who is signed in, from the token. Resolves the profile or null. */
async function fetchProfile(token) {
  try {
    const response = await fetch(`${API_URL}/users/@me`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'User-Agent': 'WenderClient (launcher)',
      },
    });
    if (!response.ok) return null;
    const user = await response.json();
    if (!user || !user.id) return null;
    const displayName = user.global_name || user.username || 'Discord user';
    return {
      id: String(user.id),
      username: String(user.username || ''),
      displayName: String(displayName),
      // A new Discord username has no tag; the old kind shows its #0000.
      tag: user.discriminator && user.discriminator !== '0' ? `#${user.discriminator}` : '',
      // The profile picture, at 256px: sharp at the size the launcher shows it.
      avatar: user.avatar
        ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=256`
        // No picture set: Discord's own default, so the panel is never blank.
        : `https://cdn.discordapp.com/embed/avatars/${Number(user.id) % 5}.png`,
      // The profile banner, for the people who have one (a Nitro perk). A
      // colour-only banner is a gradient and has no picture to fetch.
      banner: bannerUrl(user),
      bannerColor: user.banner_color || bannerColorFromHash(user.banner),
    };
  } catch {
    return null;
  }
}

/**
 * A banner is either animated (a_<hash>) or still (<hash>). Only people with a
 * Nitro perk have one, so most accounts get null here and the panel falls back
 * to the plain background.
 */
function bannerUrl(user) {
  if (!user || !user.banner) return null;
  const animated = String(user.banner).startsWith('a_');
  return `https://cdn.discordapp.com/banners/${user.id}/${user.banner}.${animated ? 'gif' : 'png'}?size=600`;
}

/**
 * Discord's own fallback for a banner with no picture: the colour of the top
 * left pixel of the image. Their CDN will not tell us, so this is the same
 * trick the API documents - a hash turned into a colour.
 */
function bannerColorFromHash(hash) {
  if (!hash) return null;
  const value = parseInt(String(hash).slice(0, 6), 16);
  if (Number.isNaN(value)) return null;
  return `#${(value & 0xffffff).toString(16).padStart(6, '0')}`;
}

/** The invite the launcher opens for "Join the server". */
const SERVER_INVITE = 'https://discord.gg/CvpFX5UfrY';

module.exports = {
  startSignIn,
  finishSignIn,
  fetchProfile,
  waitForLoopbackCode,
  REDIRECT_URI,
  CLIENT_ID,
  SERVER_INVITE,
};
