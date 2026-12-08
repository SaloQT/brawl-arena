// snapshot / restore / stateHash.
//
// A snapshot is plain JSON with a fixed key order and no functions or cycles, so
// `restore(snapshot(state))` reproduces `state` exactly and a net client can reconcile by
// restoring an acknowledged snapshot and replaying its pending inputs.
//
// `stateHash` covers the authoritative fields only. `events` is output, not state: a caller
// that drains it every tick and one that does not must still hash identically, so neither
// `events` nor the event id counter takes part.

import { createHasher } from './hash.js';

export const SLOT_KEYS = [
  'slot', 'fighterId', 'kind', 'team', 'stocks', 'health', 'eliminated', 'spectator',
  'x', 'y', 'vx', 'vy', 'facing', 'onGround', 'groundId', 'jumpsLeft',
  'action', 'actionTick', 'actionTotal', 'actionStage', 'move', 'aim', 'attackKind',
  'attackId', 'attackHits', 'chargeTicks', 'charge01',
  'invulnTicks', 'hitstunTicks', 'hitstopTicks',
  'heldItem', 'itemAmmo', 'respawnTicks', 'lastHitBy',
  'dropTicks', 'lateJumpTicks', 'jumpBufferTicks', 'attackBufferTicks',
  'cooldownTicks', 'specialCooldownTicks', 'koPending',
  'prevJump', 'prevAttack', 'prevSpecial',
];

export const PROJECTILE_KEYS = [
  'id', 'owner', 'kind', 'x', 'y', 'vx', 'vy', 'life', 'r', 'damage', 'kb',
  'heavy', 'angle', 'dirX', 'dirY',
];

export const ITEM_KEYS = [
  'id', 'kind', 'owner', 'x', 'y', 'vx', 'vy', 'state', 'fuseTicks', 'ammo', 'age',
];

function copyByKeys(src, keys) {
  const out = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = src[k];
    out[k] = Array.isArray(v) ? v.slice() : v;
  }
  return out;
}

function copyEvent(e) {
  const out = {};
  for (const k in e) out[k] = e[k];
  return out;
}

function copyState(s) {
  const slots = [];
  for (let i = 0; i < s.slots.length; i++) slots.push(copyByKeys(s.slots[i], SLOT_KEYS));
  const projectiles = [];
  for (let i = 0; i < s.projectiles.length; i++) projectiles.push(copyByKeys(s.projectiles[i], PROJECTILE_KEYS));
  const items = [];
  for (let i = 0; i < s.items.length; i++) items.push(copyByKeys(s.items[i], ITEM_KEYS));
  const events = [];
  for (let i = 0; i < s.events.length; i++) events.push(copyEvent(s.events[i]));
  return {
    tick: s.tick,
    seed: s.seed,
    rng: s.rng,
    stageId: s.stageId,
    rules: { stocks: s.rules.stocks, startHealth: s.rules.startHealth },
    phase: s.phase,
    countdown: s.countdown,
    countdownShown: s.countdownShown,
    final2: s.final2,
    mode: s.mode,
    yoinkTimer: s.yoinkTimer,
    yoinkScores: { red: s.yoinkScores.red, blue: s.yoinkScores.blue },

    final2Shown: s.final2Shown,
    winner: s.winner,
    draw: s.draw,
    nextId: s.nextId,
    eventSeq: s.eventSeq,
    itemTimer: s.itemTimer,
    slots,
    projectiles,
    items,
    yoinkTails: (s.yoinkTails || []).map((t) => ({ id: t.id, x: t.x, y: t.y, holder: t.holder })),
    events,
  };
}

/** Plain-JSON copy of the whole state, stable key order, no functions, no cycles. */
export function snapshot(state) {
  return copyState(state);
}

/** Rebuild a live state from a snapshot. The result is safe to `step`. */
export function restore(snap) {
  return copyState(snap);
}

/** 16 hex digits over the authoritative fields. */
export function stateHash(state) {
  const h = createHasher();
  h.num(state.tick);
  h.num(state.seed);
  h.num(state.rng);
  h.str(state.stageId);
  h.num(state.rules.stocks);
  h.num(state.rules.startHealth);
  h.str(state.phase);
  h.num(state.countdown);
  h.num(state.countdownShown);
  h.num(state.final2);
  h.num(state.final2Shown);
  h.value(state.winner);
  h.bool(state.draw);
  h.num(state.nextId);
  h.num(state.itemTimer);
  // Yoink! state is authoritative too: a tail pickup or a score tick that diverges
  // between server and client must change the hash.
  h.str(state.mode || 'classic');
  h.num(state.yoinkTimer || 0);
  h.num(state.yoinkScores ? state.yoinkScores.red : 0);
  h.num(state.yoinkScores ? state.yoinkScores.blue : 0);
  const tails = state.yoinkTails || [];
  h.num(tails.length);
  for (let i = 0; i < tails.length; i++) {
    const t = tails[i];
    h.num(t.id);
    h.num(t.x);
    h.num(t.y);
    h.num(t.holder);
  }

  h.num(state.slots.length);
  for (let i = 0; i < state.slots.length; i++) {
    const s = state.slots[i];
    for (let k = 0; k < SLOT_KEYS.length; k++) h.value(s[SLOT_KEYS[k]]);
  }
  h.num(state.projectiles.length);
  for (let i = 0; i < state.projectiles.length; i++) {
    const p = state.projectiles[i];
    for (let k = 0; k < PROJECTILE_KEYS.length; k++) h.value(p[PROJECTILE_KEYS[k]]);
  }
  h.num(state.items.length);
  for (let i = 0; i < state.items.length; i++) {
    const it = state.items[i];
    for (let k = 0; k < ITEM_KEYS.length; k++) h.value(it[ITEM_KEYS[k]]);
  }
  return h.hex();
}
