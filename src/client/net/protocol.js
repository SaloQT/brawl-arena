// Wire protocol shared by the room server (server/**) and the browser client
// (src/client/net/**). Pure JavaScript: no DOM, no Node built-ins.
//
// Transport: one WebSocket per client, JSON text frames.
// Ordering: WebSocket rides on TCP, so every message is delivered exactly once and
// in order. The protocol still carries ids (event ids, input sequence numbers) so a
// client can deduplicate after a resync that replays an event tail.

export const PROTOCOL_VERSION = 1;

/** Authoritative tick rate. The server confirms it in `match_start`. */
export const TICK_HZ = 60;

/** Room capacity from the spec: up to eight players. */
export const MAX_PLAYERS = 8;

/** Client -> server message types. */
export const C2S = Object.freeze({
  HELLO: 'hello',
  CREATE_ROOM: 'create_room',
  JOIN_ROOM: 'join_room',
  LEAVE_ROOM: 'leave_room',
  SET_FIGHTER: 'set_fighter',
  SET_STAGE: 'set_stage',
  SET_READY: 'set_ready',
  ADD_BOT: 'add_bot',
  REMOVE_BOT: 'remove_bot',
  START_MATCH: 'start_match',
  REMATCH: 'rematch',
  BACK_TO_LOBBY: 'back_to_lobby',
  INPUT: 'input',
  PING: 'ping',
  RESYNC: 'resync',
});

/** Server -> client message types. */
export const S2C = Object.freeze({
  WELCOME: 'welcome',
  JOINED: 'joined',
  LEFT: 'left',
  ROOM_STATE: 'room_state',
  ERROR: 'error',
  MATCH_START: 'match_start',
  SNAP: 'snap',
  EVENTS: 'events',
  MATCH_END: 'match_end',
  PONG: 'pong',
  RESYNC: 'resync',
  KICKED: 'kicked',
});

/** Machine-readable error codes. `message` is always human readable. */
export const ERR = Object.freeze({
  PROTOCOL: 'PROTOCOL',
  BAD_REQUEST: 'BAD_REQUEST',
  ROOM_NOT_FOUND: 'ROOM_NOT_FOUND',
  ROOM_FULL: 'ROOM_FULL',
  NOT_IN_ROOM: 'NOT_IN_ROOM',
  NOT_HOST: 'NOT_HOST',
  WRONG_PHASE: 'WRONG_PHASE',
  BAD_STAGE: 'BAD_STAGE',
  BAD_FIGHTER: 'BAD_FIGHTER',
  TOO_FEW_PLAYERS: 'TOO_FEW_PLAYERS',
  RATE_LIMIT: 'RATE_LIMIT',
  SERVER_ERROR: 'SERVER_ERROR',
});

/** Close codes the server uses for deliberate disconnects. */
export const CLOSE = Object.freeze({
  PROTOCOL: 4000,
  RATE_LIMIT: 4001,
  SLOW_CLIENT: 4002,
  INPUT_FLOOD: 4003,
  SERVER_SHUTDOWN: 4004,
  REPLACED: 4005,
});

/** Hard caps so one client cannot flood the server or a slow client's queue. */
export const LIMITS = Object.freeze({
  MAX_MESSAGE_BYTES: 64 * 1024,
  MAX_INPUT_FRAMES: 32,
  MAX_PENDING_INPUTS: 12,
  MAX_NAME: 12,
  MAX_EVENTS_PER_MESSAGE: 64,
  EVENT_LOG: 512,
});

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function makeRoomCode(rand = Math.random) {
  let out = '';
  for (let i = 0; i < 4; i++) out += ROOM_CODE_ALPHABET[(rand() * ROOM_CODE_ALPHABET.length) | 0];
  return out;
}

export function sanitizeName(raw) {
  const s = String(raw ?? '').replace(/[\u0000-\u001f\u007f<>&"']/g, '').trim();
  return (s || 'Player').slice(0, LIMITS.MAX_NAME);
}

export function encode(msg) {
  return JSON.stringify(msg);
}

/** Parse a wire message. Returns null for anything that is not a JSON object with a string `t`. */
export function decode(data) {
  let msg;
  try {
    msg = JSON.parse(typeof data === 'string' ? data : String(data));
  } catch {
    return null;
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.t !== 'string') return null;
  return msg;
}

const clamp11 = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return n < -1 ? -1 : n > 1 ? 1 : n;
};
const bit = (v) => (v ? 1 : 0);

/** Normalise a held-input object or wire array into `{ mx, my, jump, attack, special }`. */
export function normaliseHeld(raw) {
  if (Array.isArray(raw)) {
    return {
      mx: clamp11(raw[0]),
      my: clamp11(raw[1]),
      jump: bit(raw[2]),
      attack: bit(raw[3]),
      special: bit(raw[4]),
    };
  }
  const o = raw && typeof raw === 'object' ? raw : {};
  return {
    mx: clamp11(o.mx),
    my: clamp11(o.my),
    jump: bit(o.jump),
    attack: bit(o.attack),
    special: bit(o.special),
  };
}

/** Compact wire form of a held frame: `[mx, my, jump, attack, special]`. */
export function packHeld(held) {
  return [held.mx, held.my, held.jump, held.attack, held.special];
}

/**
 * Held state only: `step()` derives `jumpPressed` / `attackPressed` / `specialPressed` /
 * `specialReleased` from each slot's previous held state (see simcore's conventions), so
 * the server and the predicting client derive identical edges from identical sequences
 * without any edge ever crossing the wire.
 */
export const NO_HELD = Object.freeze({ mx: 0, my: 0, jump: 0, attack: 0, special: 0 });

export function noFrame() {
  return {
    mx: 0,
    my: 0,
    jump: 0,
    attack: 0,
    special: 0,
    jumpPressed: 0,
    attackPressed: 0,
    specialPressed: 0,
    specialReleased: 0,
  };
}

/** Validate one `input` message. Returns `[{ seq, held }]` or null. */
export function parseInputMessage(msg) {
  const frames = msg.frames;
  if (!Array.isArray(frames) || frames.length === 0 || frames.length > LIMITS.MAX_INPUT_FRAMES) return null;
  const out = [];
  for (const f of frames) {
    if (!Array.isArray(f) || f.length < 2) return null;
    const seq = Number(f[0]);
    if (!Number.isInteger(seq) || seq < 0 || seq > 0x7fffffff) return null;
    // Wire form is `[seq, mx, my, jump, attack, special]`: the held fields start at 1.
    out.push({ seq, held: normaliseHeld(f.slice(1)) });
  }
  return out;
}

/** Validate a server snapshot envelope. Returns null when unusable. */
export function isSnapshot(msg) {
  return (
    !!msg &&
    msg.t === S2C.SNAP &&
    Number.isInteger(msg.tick) &&
    msg.s !== null &&
    typeof msg.s === 'object' &&
    Array.isArray(msg.ack)
  );
}
