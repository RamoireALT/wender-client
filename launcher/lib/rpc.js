'use strict';

/**
 * Discord Rich Presence for Minecraft.
 *
 * The game's DLL knows nothing about Discord (its only "rpc" strings are
 * inside the ImGui font tables), so the presence is published from here, in
 * the launcher: the launcher is the Discord app on this PC, it already knows
 * who signed in and whether the game is up with Wender Client inside it, and
 * it can be told to stay quiet.
 *
 * How Discord hears it: the Discord desktop app listens on a named pipe,
 * `discord-ipc-0` (1..9 when several copies run). The protocol is JSON frames
 * over that pipe, each frame a little-endian uint32 opcode, uint32 length,
 * then the JSON. Opcodes: 0 handshake, 1 frame, 2 close, 3 ping, 4 pong.
 *
 * The one thing that cannot be done from code alone: Discord shows the app's
 * name, its icon and its buttons only for an application id that Discord knows
 * (an app in the Discord Developer Portal). Wender Client has one - the same
 * one the sign-in uses - so its name and picture are what the card shows.
 */

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const PIPE_COUNT = 10; // discord-ipc-0 .. discord-ipc-9
// Discord draws its "?" placeholder for an asset key the app does not have, so
// the card asks for no pictures until they are uploaded in the Discord app.
// Set WENDER_RPC_ART=1 to send the keys anyway.
const SHOW_ART = process.env.WENDER_RPC_ART === '1';
const CONNECT_TIMEOUT = 3000;
const HEARTBEAT_EVERY = 30000;

/** Where Discord's IPC socket lives on this PC. */
function pipePath(index) {
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\discord-ipc-${index}`
    : path.join(
      process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || process.env.TEMP || os.tmpdir(),
      'discord-ipc-' + index,
    );
}

/** One frame: opcode, length, JSON - all little-endian. */
function encode(op, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.alloc(8);
  header.writeUInt32LE(op, 0);
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

/** Is a Discord app running on this PC? Cheap, and the answer rarely changes. */
function discordRunning() {
  if (process.platform !== 'win32') return true; // the pipe decides on other systems
  try {
    // the pipe files are what the client connects to: cheaper than a process scan
    return fs.existsSync('\\\\.\\pipe\\discord-ipc-0') || fs.existsSync('\\\\.\\pipe\\discord-ipc-1');
  } catch {
    return false;
  }
}

class RichPresence {
  /**
   * @param {object} options
   * @param {string} options.clientId  the Discord application id
   * @param {string} [options.inviteUrl] the server's invite, shown as a button
   */
  constructor({ clientId, inviteUrl }) {
    this.clientId = clientId;
    this.inviteUrl = inviteUrl;
    this.socket = null;
    this.connected = false;
    this.closed = false; // set by destroy(): no reconnects after it
    this.lastActivity = null;
    this.pendingActivity = null;
    this.user = null;
    this.timer = null;
    this.heartbeat = null;
    this.retryTimer = null;
    this.retryDelay = 15000;
    this.log = () => {};
  }

  /** Say things to the launcher's log, when it wants to hear them. */
  onLog(fn) {
    if (typeof fn === 'function') this.log = fn;
  }

  /** Connect, if Discord is there. Safe to call repeatedly. */
  start() {
    if (this.closed || this.socket) return;
    if (!this.clientId) {
      this.log('rpc: no application id; presence is off');
      return;
    }
    this.connect(0);
  }

  connect(index) {
    if (this.closed) return;
    if (index >= PIPE_COUNT) {
      // Discord is not running (or its IPC is off): try again in a while, the
      // player may open it after the game
      this.log('rpc: no Discord IPC pipe found; will retry');
      this.scheduleRetry();
      return;
    }
    const socket = net.createConnection(pipePath(index));
    let settled = false;
    const fail = (why) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      this.log(`rpc: pipe ${index} ${why}`);
      this.connect(index + 1);
    };
    socket.setTimeout(CONNECT_TIMEOUT, () => fail('timed out'));
    socket.once('error', (error) => fail(error && error.code ? error.code : 'error'));
    socket.once('connect', () => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0);
      this.socket = socket;
      this.attach(socket);
      // handshake: this is what tells Discord which app's presence it is
      socket.write(encode(0, { v: 1, client_id: this.clientId }));
    });
  }

  attach(socket) {
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 8) {
        const op = buffer.readUInt32LE(0);
        const length = buffer.readUInt32LE(4);
        if (buffer.length < 8 + length) break;
        const body = buffer.subarray(8, 8 + length).toString('utf8');
        buffer = buffer.subarray(8 + length);
        this.handle(op, body);
      }
    });
    socket.on('close', () => this.lost('closed'));
    socket.on('error', () => this.lost('error'));
  }

  lost(why) {
    if (this.socket) this.log(`rpc: connection ${why}`);
    this.connected = false;
    this.socket = null;
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    if (!this.closed) this.scheduleRetry();
  }

  scheduleRetry() {
    if (this.closed || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.start();
    }, this.retryDelay);
    this.retryTimer.unref?.();
  }

  handle(op, body) {
    let message = null;
    try {
      message = body ? JSON.parse(body) : null;
    } catch {
      return;
    }
    if (op === 3) {
      // ping: answer, or Discord drops us
      if (this.socket) this.socket.write(encode(4, message || {}));
      return;
    }
    if (op === 2) {
      this.lost('asked to close');
      return;
    }
    if (!message) return;

    const event = message.evt || (message.cmd ? String(message.cmd) : '');
    if (event === 'READY') {
      this.connected = true;
      this.user = message.data && message.data.user ? message.data.user : null;
      this.log(`rpc: connected${this.user && this.user.username ? ` as ${this.user.username}` : ''}`);
      this.heartbeat = setInterval(() => {
        if (this.socket) this.socket.write(encode(3, {}));
      }, HEARTBEAT_EVERY);
      this.heartbeat.unref?.();
      // whatever was waiting for a connection goes out now
      if (this.pendingActivity) {
        const activity = this.pendingActivity;
        this.pendingActivity = null;
        this.setActivity(activity);
      } else if (this.lastActivity) {
        this.setActivity(this.lastActivity);
      }
      return;
    }
    if (event === 'ERROR' || (message.data && message.data.message && message.cmd)) {
      const why = (message.data && message.data.message) || 'error';
      this.log(`rpc: Discord said: ${why}`);
    }
  }

  /**
   * Set what the card says. `activity` is Discord's shape: details, state,
   * timestamps.start, assets.{large_image,large_text,small_image,small_text},
   * buttons: [{label, url}]. Null clears the card.
   */
  setActivity(activity) {
    this.lastActivity = activity;
    if (!this.connected || !this.socket) {
      this.pendingActivity = activity;
      return;
    }
    const payload = { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce: `${Date.now()}-${Math.random()}` };
    try {
      this.socket.write(encode(1, payload));
    } catch (error) {
      this.log(`rpc: could not send the presence: ${error.message}`);
    }
  }

  /** Close the pipe and stop trying. */
  destroy() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.timer = this.retryTimer = this.heartbeat = null;
    if (this.socket) {
      try {
        this.socket.end();
      } catch {
        // already gone
      }
      this.socket.destroy();
    }
    this.socket = null;
    this.connected = false;
  }
}

/**
 * The presence for the state the launcher is in. Kept here, not in main.js, so
 * what the card says is one short, testable function.
 *
 * @param {object} view { account, game: {running, attached}, version, inviteUrl, startedAt }
 */
function activityFor(view) {
  const { account, game, version, inviteUrl } = view || {};
  const who = account && account.signedIn ? account.name : null;

  const activity = {
    // what the player is doing, and where: the two lines of the card
    details: game && game.attached ? 'Playing with Wender Client' : game && game.running ? 'In Minecraft' : 'In the launcher',
    state: who ? `Signed in as ${who}` : 'Not signed in',
    // No pictures until the app has them in Discord. A key that is not in the
    // app's Rich Presence Art Assets shows Discord's own "?" placeholder, which
    // looks worse than no picture at all; upload `logo` (and optionally
    // `discord` for the corner badge) and this comes back.
    assets: SHOW_ART
      ? {
        large_image: 'logo',
        large_text: `Wender Client v${version || ''}`.trim(),
        small_image: 'discord',
        small_text: 'Join the Wender Client Discord',
      }
      : { large_text: `Wender Client v${version || ''}`.trim() },
    instance: false,
  };

  // the clock: how long this session has lasted, so the card reads "12:34 elapsed"
  if (view && view.startedAt) activity.timestamps = { start: view.startedAt };

  // the button: Discord allows two; one is the server invite. It has to be an
  // https URL, which the invite is.
  if (inviteUrl) activity.buttons = [{ label: 'Join the Discord', url: inviteUrl }];

  return activity;
}

module.exports = { RichPresence, activityFor, encode, pipePath, discordRunning };
