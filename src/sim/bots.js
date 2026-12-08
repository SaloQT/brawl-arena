// Deterministic CPU opponents.
//
// A bot is a pure input producer: `think(state)` returns an InputFrame that the
// simulation consumes through exactly the same path as a human's, so bots obey
// every movement and action constraint a player does. Nothing here pokes state,
// reads hidden information (no `state.rng`, no `state.seed`, no events), or uses
// a clock or `Math.random`; all variation comes from a seeded generator owned by
// the bot instance, so the room server and replays stay deterministic.
//
// What a bot may look at is what a player can see: every fighter's position and
// public action state, projectiles, items and the stage layout.
//
// Conventions (simcore's, confirmed on the board): y is up, `slot.x` is the body
// centre, `slot.y` is the feet, item and projectile positions are centres,
// a platform's walkable top is `y + h`, and `InputFrame.my = +1` means up.
//
// Level (1..9) scales competence only — reaction delay, aim error, aggression,
// cadence — never physics.

import { STAGES } from './data/stages.js';
import { FIGHTERS } from './data/fighters.js';
import { ITEMS } from './data/items.js';
import { TUNING } from './data/tuning.js';

export const BOT_LEVEL_MIN = 1;
export const BOT_LEVEL_MAX = 9;

// Sign of InputFrame.my that means "aim up" (simcore: `my = +1` is up).
const MY_UP = 1;
const MY_DOWN = -MY_UP;

const MAX_DELAY = 32; // longest reaction delay we ever need
const RING = MAX_DELAY + 1;
const MAX_OPP = 8;
const MAX_ITEMS = 12;
const MAX_PROJ = 32;

const EDGE = 6; // how close to a lip a bot will launch from
const STAND = 16; // how close to a lip a bot will stand
const LAND = 30; // how far inside a lip a bot aims to land; a landing aimed at
// the very edge is a landing that misses it as soon as the arc drifts

// Aim point inside a platform's span, kept `margin` away from both lips.
function insideSpan(p, x, margin) {
  const lo = p.x0 + margin;
  const hi = p.x1 - margin;
  return lo > hi ? (p.x0 + p.x1) * 0.5 : clamp(x, lo, hi);
}

const ITEM_ALIAS = { gun: 'blaster', blaster: 'blaster', heal: 'heal', bat: 'bat', hammer: 'hammer', bomb: 'bomb' };

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

function num(v, d) {
  return typeof v === 'number' && isFinite(v) ? v : d;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function profile(level) {
  const l = clamp(Math.round(num(level, 5)), BOT_LEVEL_MIN, BOT_LEVEL_MAX);
  const t = (l - BOT_LEVEL_MIN) / (BOT_LEVEL_MAX - BOT_LEVEL_MIN);
  return {
    level: l,
    reaction: Math.round(22 - 19 * t), // ticks of perception delay
    aimErr: 44 - 42 * t, // px of target position error
    aggression: 0.35 + 0.62 * t, // chance to commit to an approach
    attackRate: 0.05 + 0.25 * t, // per-tick chance to swing when in range
    shotRate: 0.012 + 0.05 * t, // per-tick chance to fire a special
    chargeRate: 0.02 + 0.06 * t, // per-tick chance to start a charge when safe
    itemGreed: 0.45 + 0.3 * t, // chance to go for a pickup
    dodgeRate: 0.03 + 0.25 * t, // chance to hop a projectile
    replan: Math.round(14 - 10 * t), // ticks between decisions
    recoverSkill: 0.6 + 0.38 * t, // chance to spend a jump at the right moment
  };
}

function statsOf(fighterId) {
  const f = FIGHTERS[fighterId] || {};
  const s = f.stats || {};
  const gravity = num(s.gravity, num(TUNING.gravity, 0.5));
  const jumpVel = num(s.jumpVel, 11);
  const djumpVel = num(s.doubleJumpVel, jumpVel * 0.9);
  const airMaxSpeed = num(s.airMaxSpeed, num(s.maxRun, 6) * 1.2);
  const airAccel = num(s.airAccel, 0.35);
  const airFriction = num(s.airFriction, 0.97);
  const body = f.body || {};
  return {
    gravity,
    jumpVel,
    djumpVel,
    airMaxSpeed,
    airAccel,
    airFriction,
    maxRun: num(s.maxRun, 6),
    weight: num(s.weight, 1),
    bodyW: num(body.w, 28),
    bodyH: num(body.h, 48),
    // Height of the hurtbox centre above the feet; data carries it explicitly.
    bodyCy: num(body.cy, num(body.h, 48) * 0.5),
    jumpH: (jumpVel * jumpVel) / (2 * gravity),
    djumpH: (djumpVel * djumpVel) / (2 * gravity),
  };
}

function moveOf(fighterId, dir) {
  const f = FIGHTERS[fighterId];
  return (f && f.moves && f.moves[dir]) || null;
}

// Union of a move's hitbox windows in the attacker's own space: x measured
// forward from the body centre, y up from the feet. The simulation's hit test
// is "the target's hurtbox centre is inside the hitbox rect", so this region is
// exactly where a swing can connect.
const FALLBACK_WINDOW = {
  forward: { x0: -6, x1: 66, y0: -14, y1: 62 },
  up: { x0: -36, x1: 36, y0: 24, y1: 100 },
  down: { x0: -36, x1: 36, y0: -46, y1: 30 },
};

const windowCache = new Map();

function moveWindows(fighterId) {
  let w = windowCache.get(fighterId);
  if (w) return w;
  w = {};
  for (const dir of ['forward', 'up', 'down']) {
    const m = moveOf(fighterId, dir);
    let win = null;
    if (m && Array.isArray(m.hitboxes)) {
      for (const hb of m.hitboxes) {
        if (!hb) continue;
        const ax = num(hb.x, 0);
        const ay = num(hb.y, 0);
        const bx = ax + num(hb.w, 0);
        const by = ay + num(hb.h, 0);
        const x0 = Math.min(ax, bx);
        const x1 = Math.max(ax, bx);
        const y0 = Math.min(ay, by);
        const y1 = Math.max(ay, by);
        if (!win) win = { x0, x1, y0, y1 };
        else {
          win.x0 = Math.min(win.x0, x0);
          win.x1 = Math.max(win.x1, x1);
          win.y0 = Math.min(win.y0, y0);
          win.y1 = Math.max(win.y1, y1);
        }
      }
    }
    const base = win || FALLBACK_WINDOW[dir];
    w[dir] = {
      x0: base.x0,
      x1: base.x1,
      y0: base.y0,
      y1: base.y1,
      // Ticks the fighter is committed for: steering is locked for the whole
      // swing, so this is how far it can drift.
      len: m ? Math.max(1, num(m.startup, 4) + num(m.active, 6) + num(m.recovery, 6)) : 16,
    };
  }
  windowCache.set(fighterId, w);
  return w;
}

function fits(win, rx, ry, slack) {
  return rx >= win.x0 - slack && rx <= win.x1 + slack && ry >= win.y0 - slack && ry <= win.y1 + slack;
}

function chargeMaxOf(fighterId) {
  const sp = moveOf(fighterId, 'special');
  const c = sp && sp.charge;
  return Math.max(8, num(c && c.maxTicks, 60));
}

function itemKind(k) {
  return typeof k === 'string' ? ITEM_ALIAS[k] || k : null;
}

// True while the fighter is committed to an action it cannot cancel into a new
// swing. `slot.action` uses the simulation's fixed action vocabulary.
function committed(me) {
  const a = me.action;
  return (
    a === 'attack_forward' || a === 'attack_up' || a === 'attack_down' ||
    a === 'special_charge' || a === 'special_release' || a === 'item_fire' || a === 'item_throw'
  );
}

// How far a held item reaches, from the item data.
function itemRange(kind, fallback) {
  const def = ITEMS[kind];
  if (!def) return fallback;
  if (kind === 'blaster' && def.projectile) {
    const r = num(def.projectile.speed, 0) * num(def.projectile.life, 0);
    return r > 0 ? clamp(r * 0.7, 150, 460) : fallback;
  }
  if (kind === 'bomb') {
    const r = num(def.throwSpeedX, 0) * Math.max(20, num(def.fuseTicks, 90) * 0.6);
    return r > 0 ? clamp(r, 90, 300) : fallback;
  }
  return fallback;
}

function usableItem(state) {
  if (typeof state !== 'string') return true;
  return !/held|used|gone|explod|dead/i.test(state);
}

// ---------------------------------------------------------------------------
// stage navigation, built once per stage + fighter and cached
// ---------------------------------------------------------------------------

const navCache = new Map();

function buildNav(stage, st) {
  const plats = [];
  const src = (stage && stage.platforms) || [];
  for (let i = 0; i < src.length; i++) {
    const p = src[i];
    const w = num(p.w, 0);
    if (w <= 0) continue;
    // Contract: x,y is the rect's min corner with y up, so the walkable surface
    // is y + h. A platform without a height is treated as a thin slab whose top
    // is y.
    const hasH = typeof p.h === 'number';
    const top = hasH ? p.y + p.h : p.y;
    plats.push({
      idx: plats.length,
      id: p.id == null ? i : p.id,
      x0: p.x,
      x1: p.x + w,
      top,
      bottom: hasH ? p.y : p.y - 12,
      w,
      oneWay: p.oneWay === true,
      main: p.main === true,
    });
  }
  // Stable order: highest first, then left to right. Only used for iteration.
  plats.sort((a, b) => (b.top - a.top) || (a.x0 - b.x0));
  for (let i = 0; i < plats.length; i++) plats[i].idx = i;
  const blast = (stage && stage.blast) || {};
  return {
    plats,
    memo: new Map(),
    reach: buildReach(st),
    // How far past a platform end a fighter can still stand. Using the
    // simulation's own tolerance matters: a bot standing on that lip is on the
    // platform, not over a pit, and must not try to "recover".
    foot: num(TUNING.footHalfWidth, 8),
    blast: {
      left: num(blast.left, -1e9),
      right: num(blast.right, 1e9),
      top: num(blast.top, 1e9),
      bottom: num(blast.bottom, -1e9),
    },
  };
}

function navFor(stage, fighterId, st) {
  const key = (stage && stage.id ? stage.id : '?') + '|' + fighterId;
  let nav = navCache.get(key);
  if (!nav) {
    nav = buildNav(stage, st);
    navCache.set(key, nav);
  }
  return nav;
}

function platformUnder(nav, x, y, tol) {
  let best = null;
  const plats = nav.plats;
  const foot = nav.foot;
  for (let i = 0; i < plats.length; i++) {
    const p = plats[i];
    if (x < p.x0 - foot || x > p.x1 + foot) continue;
    if (p.top > y + tol) continue;
    if (!best || p.top > best.top) best = p;
  }
  return best;
}

function platformNearest(nav, x, y) {
  let best = null;
  let bd = 1e12;
  const plats = nav.plats;
  for (let i = 0; i < plats.length; i++) {
    const p = plats[i];
    const dx = x < p.x0 ? p.x0 - x : x > p.x1 ? x - p.x1 : 0;
    const dy = y - p.top;
    const d = dx * dx + dy * dy * 0.5;
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  return best;
}

function airtime(st, dy) {
  const g = st.gravity;
  const t1 = st.jumpVel / g;
  const t2 = st.djumpVel / g;
  const h = st.jumpH + st.djumpH;
  const fall = Math.sqrt(Math.max(0, (2 * Math.max(0, h - dy)) / g));
  return t1 + t2 + fall;
}

const REACH_TICKS = 200;

// Horizontal distance a fighter covers in `ticks` of air time, integrating the
// real air acceleration and friction instead of assuming top speed throughout.
function buildReach(st) {
  const table = new Float64Array(REACH_TICKS + 1);
  let v = 0;
  let x = 0;
  for (let i = 1; i <= REACH_TICKS; i++) {
    v = (v + st.airAccel) * st.airFriction;
    if (v > st.airMaxSpeed) v = st.airMaxSpeed;
    x += v;
    table[i] = x;
  }
  return table;
}

function airReach(nav, ticks) {
  const t = ticks <= 0 ? 0 : ticks >= REACH_TICKS ? REACH_TICKS : Math.round(ticks);
  return nav.reach[t];
}

// Ticks until a fighter falling from its current state crosses `targetY` on the
// way down, without spending a jump. Infinity when the current arc never gets
// that high. Used to decide whether a jump is needed to cover distance, not
// just height.
function timeToFallTo(me, st, targetY) {
  const g = st.gravity;
  const disc = me.vy * me.vy + 2 * g * (me.y - targetY);
  if (disc < 0) return Infinity;
  return (me.vy + Math.sqrt(disc)) / g;
}

function blockedBy(nav, a, b, A, B, st, up) {
  const lo = Math.min(A.x0, B.x0) - 4;
  const hi = Math.max(A.x1, B.x1) + 4;
  const floor = Math.min(A.top, B.top);
  const plats = nav.plats;
  for (let i = 0; i < plats.length; i++) {
    if (i === a || i === b) continue;
    const C = plats[i];
    if (C.oneWay) continue;
    if (C.x1 < lo || C.x0 > hi) continue;
    if (C.top <= floor + 4) continue; // not in the way vertically
    if (C.bottom > A.top + up) continue; // out of reach
    if (C.top - A.top + 14 <= up) continue; // we can clear it
    return true;
  }
  return false;
}

// Can a fighter standing on platform a get onto platform b with one jump
// sequence (ground jump plus one air jump, or a drop-through)?
function computeHop(nav, a, b, st) {
  const A = nav.plats[a];
  const B = nav.plats[b];
  const dy = B.top - A.top;
  const up = st.jumpH + st.djumpH;
  if (dy > up - 12) return null;

  const gap = Math.max(0, Math.max(A.x0 - B.x1, B.x0 - A.x1));
  let avoid = null;
  if (dy > 6 && !B.oneWay) {
    // A solid platform above us cannot be entered from below: launch from
    // outside its span, rise, then drift in.
    const lOk = A.x0 + EDGE <= B.x0 - EDGE;
    const rOk = A.x1 - EDGE >= B.x1 + EDGE;
    if (!lOk && !rOk) return null;
    avoid = { lOk, rOk };
  }
  const need = gap + (avoid ? 50 : 0);
  // 0.7, not 1.0: the estimate assumes a standing start and a double jump
  // spent exactly at the apex. A marginal hop is a hop that ends in the pit.
  if (need > airReach(nav, airtime(st, Math.max(0, dy))) * 0.7) return null;

  if (dy < -6 && A.oneWay) {
    const o0 = Math.max(A.x0, B.x0) + 2;
    const o1 = Math.min(A.x1, B.x1) - 2;
    if (o1 > o0) return { mode: 'drop', o0, o1, avoid: null };
  }
  if (blockedBy(nav, a, b, A, B, st, up)) return null;
  return { mode: 'jump', o0: 0, o1: 0, avoid };
}

function hopInfo(nav, a, b, st) {
  if (a === b) return WALK_HOP;
  const key = a * 64 + b;
  let h = nav.memo.get(key);
  if (h === undefined) {
    h = computeHop(nav, a, b, st);
    nav.memo.set(key, h);
  }
  return h;
}

const WALK_HOP = { mode: 'walk', o0: 0, o1: 0, avoid: null };

// Breadth-first platform path. Returns the list of platform indices, or null.
function pathTo(nav, from, to, st) {
  if (from === to) return [from];
  const n = nav.plats.length;
  const prev = new Array(n).fill(-1);
  const seen = new Array(n).fill(false);
  const queue = [from];
  seen[from] = true;
  for (let qi = 0; qi < queue.length; qi++) {
    const cur = queue[qi];
    for (let nb = 0; nb < n; nb++) {
      if (seen[nb]) continue;
      if (!hopInfo(nav, cur, nb, st)) continue;
      seen[nb] = true;
      prev[nb] = cur;
      if (nb === to) {
        const path = [to];
        let c = to;
        while (c !== from) {
          c = prev[c];
          path.push(c);
        }
        path.reverse();
        return path;
      }
      queue.push(nb);
    }
  }
  return null;
}

// Closest reachable platform to a goal we cannot reach directly.
function nearestReachable(nav, from, goalIdx, goalX, st) {
  const goal = nav.plats[goalIdx];
  const n = nav.plats.length;
  let best = from;
  let bd = 1e12;
  const seen = new Array(n).fill(false);
  const queue = [from];
  seen[from] = true;
  for (let qi = 0; qi < queue.length; qi++) {
    const cur = queue[qi];
    const p = nav.plats[cur];
    const dx = goalX < p.x0 ? p.x0 - goalX : goalX > p.x1 ? goalX - p.x1 : 0;
    const d = dx + Math.abs(p.top - goal.top) * 1.5 + (p.w < 100 ? 60 : 0);
    if (d < bd) {
      bd = d;
      best = cur;
    }
    for (let nb = 0; nb < n; nb++) {
      if (seen[nb]) continue;
      if (!hopInfo(nav, cur, nb, st)) continue;
      seen[nb] = true;
      queue.push(nb);
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// perception ring: the bot acts on what it saw `reaction` ticks ago
// ---------------------------------------------------------------------------

function blankFrame() {
  const opp = [];
  for (let i = 0; i < MAX_OPP; i++) {
    opp.push({
      slot: -1, x: 0, y: 0, vx: 0, vy: 0, onGround: false, invuln: 0, charge: 0,
      health: 100, stocks: 0, out: true, action: '', item: null, ammo: 0, respawn: 0,
    });
  }
  const items = [];
  for (let i = 0; i < MAX_ITEMS; i++) items.push({ id: -1, kind: null, x: 0, y: 0, state: '', fuse: 0 });
  const proj = [];
  for (let i = 0; i < MAX_PROJ; i++) proj.push({ owner: -1, x: 0, y: 0, vx: 0, vy: 0, life: 0 });
  return { nOpp: 0, opp, nItems: 0, items, nProj: 0, proj };
}

// ---------------------------------------------------------------------------
// the bot
// ---------------------------------------------------------------------------

// `think(state)` advances this bot's perception ring and its generator, so the
// caller must call it exactly once per tick per bot, in a fixed order. Calling
// it twice for one tick, or skipping a tick, changes behaviour. A bot that must
// be re-simulated from a restored state should be restored with `restore()`.
export function createBot(slot, level = 5, seed = 1) {
  const P = profile(level);
  // Seeded variation. The generator state is part of the bot's memory, so
  // snapshot()/restore() round-trip exactly.
  let rngState =
    (Math.imul((seed | 0) ^ 0x9e3779b9, 0x9e3779b1) ^ Math.imul((slot | 0) + 1, 40503) ^ Math.imul(P.level, 7919)) | 0;
  function rnd() {
    rngState = (rngState + 0x6d2b79f5) | 0;
    let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  const ring = [];
  for (let i = 0; i < RING; i++) ring.push(blankFrame());
  let head = 0;

  // button memory (for edges) and short-term plan
  let prevJump = false;
  let prevAttack = false;
  let prevSpecial = false;
  let jumpCd = 0;
  let atkCd = 0;
  let spCd = 0;
  let spHold = 0;
  let spAbort = false;
  let replanAt = 0;
  let plan = null;
  let errX = 0;
  let errY = 0;
  let errUntil = 0;
  let stuck = 0;
  let lastX = 0;
  let lastY = 0;
  let wanderUntil = 0;
  let wanderIdx = -1;
  // The hop in progress. Without it, a jump across a gap looks like an
  // emergency the moment there is no platform directly underneath, and the bot
  // turns back to the lip it just left.
  let hopIdx = -1;
  let hopX = 0;
  // Item chasing: a bot that keeps failing to reach a pickup has to give up and
  // fight, or two bots can spend a whole match walking towards items.
  let itemChaseSince = -1;
  let itemBanUntil = 0;
  // Direction of the patrol sweep used when there is no route to the goal.
  let patrolDir = 1;

  function sense(state, me) {
    const f = ring[head];
    head = (head + 1) % RING;
    const slots = state.slots || [];
    let n = 0;
    for (let i = 0; i < slots.length && n < MAX_OPP; i++) {
      const s = slots[i];
      if (s.slot === slot || s.spectator) continue;
      const o = f.opp[n++];
      o.slot = s.slot;
      o.x = num(s.x, 0);
      o.y = num(s.y, 0);
      o.vx = num(s.vx, 0);
      o.vy = num(s.vy, 0);
      o.onGround = !!s.onGround;
      o.invuln = num(s.invulnTicks, 0) | 0;
      o.charge = num(s.charge01, 0);
      o.health = num(s.health, 100);
      o.stocks = num(s.stocks, 0) | 0;
      o.out = !!s.eliminated || o.stocks <= 0;
      o.action = typeof s.action === 'string' ? s.action : '';
      o.item = s.heldItem || null;
      o.ammo = num(s.itemAmmo, 0) | 0;
      o.respawn = num(s.respawnTicks, 0) | 0;
    }
    f.nOpp = n;

    const items = state.items || [];
    let ni = 0;
    for (let i = 0; i < items.length && ni < MAX_ITEMS; i++) {
      const it = items[i];
      const o = f.items[ni++];
      o.id = it.id;
      o.kind = itemKind(it.kind);
      o.x = num(it.x, 0);
      o.y = num(it.y, 0);
      o.state = typeof it.state === 'string' ? it.state : '';
      o.fuse = num(it.fuseTicks, 0) | 0;
    }
    f.nItems = ni;

    const proj = state.projectiles || [];
    let np = 0;
    for (let i = 0; i < proj.length && np < MAX_PROJ; i++) {
      const p = proj[i];
      const o = f.proj[np++];
      o.owner = p.owner;
      o.x = num(p.x, 0);
      o.y = num(p.y, 0);
      o.vx = num(p.vx, 0);
      o.vy = num(p.vy, 0);
      o.life = num(p.life, 0) | 0;
    }
    f.nProj = np;
    return f;
  }

  function delayed() {
    return ring[(head - 1 - P.reaction + 2 * RING) % RING];
  }

  function emit(mx, my, jump, attack, special) {
    const frame = {
      mx: clamp(mx, -1, 1),
      my: clamp(my, -1, 1),
      jump: !!jump,
      attack: !!attack,
      special: !!special,
      jumpPressed: !!jump && !prevJump,
      attackPressed: !!attack && !prevAttack,
      specialPressed: !!special && !prevSpecial,
      specialReleased: !special && prevSpecial,
    };
    prevJump = frame.jump;
    prevAttack = frame.attack;
    prevSpecial = frame.special;
    return frame;
  }

  function pressJump(out) {
    if (jumpCd <= 0) {
      out.jump = true;
      jumpCd = 4; // guarantees a released tick before the next press
    }
  }

  function walkTo(p, me, x, out) {
    const lo = p.x0 + STAND * 0.5;
    const hi = p.x1 - STAND * 0.5;
    const tx = lo > hi ? (p.x0 + p.x1) * 0.5 : clamp(x, lo, hi);
    const dx = tx - me.x;
    if (Math.abs(dx) < 6) {
      out.mx = 0;
      return true;
    }
    out.mx = dx > 0 ? 1 : -1;
    return false;
  }

  // Off-stage or over a pit: get back onto something.
  function recover(me, nav, st, out) {
    const g = st.gravity;
    const jumps = me.onGround ? 1 : Math.max(0, num(me.jumpsLeft, 1) | 0);
    const rise = me.vy > 0 ? (me.vy * me.vy) / (2 * g) : 0;
    const avail = rise + (me.onGround ? st.jumpH : 0) + (me.onGround ? st.djumpH : jumps * st.djumpH);
    const jumpAir = (2 * st.djumpVel) / g; // airtime one more air jump buys
    const plats = nav.plats;
    let best = null;
    let bc = 1e12;
    for (let i = 0; i < plats.length; i++) {
      const p = plats[i];
      const need = p.top - me.y;
      if (need > avail - 6) continue;
      const cx = insideSpan(p, me.x, LAND);
      const hx = Math.abs(cx - me.x);
      // Airtime we can still count on: the current arc down to that top plus
      // one arc per remaining jump.
      const now = me.onGround ? airtime(st, Math.max(0, need)) : timeToFallTo(me, st, p.top);
      const air = Math.max(8, Math.min(REACH_TICKS, (isFinite(now) ? now : 0) + (me.onGround ? 0 : jumps * jumpAir)));
      if (hx > airReach(nav, air) * 0.75) continue;
      let cost = hx + Math.abs(need) * 0.4 + (p.w < 90 ? 40 : 0) - (p.main ? 60 : 0);
      const inside = me.x > p.x0 - nav.foot && me.x < p.x1 + nav.foot;
      if (!p.oneWay && inside && me.y < p.top) {
        const exit = Math.min(me.x - p.x0, p.x1 - me.x) + 24;
        if (exit > airReach(nav, air) * 0.7) continue;
        cost += exit * 1.5;
      }
      if (cost < bc) {
        bc = cost;
        best = p;
      }
    }

    if (!best) {
      // Nothing is in reach: steer for the nearest lip and spend jumps to slow
      // the fall.
      const near = platformNearest(nav, me.x, me.y);
      if (near) {
        const tx = insideSpan(near, me.x, LAND);
        out.mx = Math.abs(tx - me.x) < 4 ? 0 : tx > me.x ? 1 : -1;
      }
      if (!me.onGround && jumps > 0 && me.vy < 0 && rnd() < P.recoverSkill) pressJump(out);
      return;
    }

    const inside = me.x > best.x0 - nav.foot && me.x < best.x1 + nav.foot;
    if (!best.oneWay && inside && me.y < best.top) {
      // Under a solid platform: get out from under it before jumping, otherwise
      // the jump is wasted on its underside.
      const dl = me.x - best.x0;
      const dr = best.x1 - me.x;
      out.mx = dl < dr ? -1 : 1;
      return;
    }

    const need = best.top - me.y;
    let tx = insideSpan(best, me.x, LAND);
    if (!best.oneWay && me.y < best.top - 2 && !inside) {
      // Rise beside the wall first, then drift in over the lip.
      tx = me.x < (best.x0 + best.x1) * 0.5 ? best.x0 - 8 : best.x1 + 8;
    }
    out.mx = Math.abs(tx - me.x) < 6 ? 0 : tx > me.x ? 1 : -1;

    if (me.onGround) {
      if (need > -4) pressJump(out);
      return;
    }
    if (jumps <= 0) return;
    // An air jump sets vy to doubleJumpVel, so spending it while still rising
    // throws height away: the jump is worth most at the apex, and waiting for
    // the apex never loses the chance to use it.
    if (me.vy > 0) return;
    const shortHeight = need > -2 && rise < need + 8;
    const tFall = timeToFallTo(me, st, best.top);
    const shortReach =
      Math.abs(tx - me.x) > airReach(nav, Math.max(0, Math.min(tFall, REACH_TICKS))) * 0.9 + Math.abs(me.vx) * 6;
    if ((shortHeight || shortReach) && (me.vy <= -4 || rnd() < P.recoverSkill + 0.2)) pressJump(out);
  }

  // Can we still land on B from here?
  function viableHop(me, nav, st, B) {
    const g = st.gravity;
    const jumps = me.onGround ? 1 : Math.max(0, num(me.jumpsLeft, 1) | 0);
    const rise = me.vy > 0 ? (me.vy * me.vy) / (2 * g) : 0;
    const avail = rise + (me.onGround ? st.jumpH + st.djumpH : jumps * st.djumpH);
    if (B.top - me.y > avail - 6) return false;
    const cx = insideSpan(B, me.x, LAND);
    const hx = Math.abs(cx - me.x);
    const now = me.onGround ? airtime(st, Math.max(0, B.top - me.y)) : timeToFallTo(me, st, B.top);
    const air = Math.max(
      8,
      Math.min(REACH_TICKS, (isFinite(now) ? now : 0) + (me.onGround ? 0 : (jumps * 2 * st.djumpVel) / g)),
    );
    return hx <= airReach(nav, air) * 0.75 + Math.abs(me.vx) * 4;
  }

  // Air control on the way to a platform we have committed to.
  function airSteer(me, nav, st, B, landX, out) {
    const g = st.gravity;
    const rise = me.vy > 0 ? (me.vy * me.vy) / (2 * g) : 0;
    let tx = landX;
    if (!B.oneWay && me.y < B.top - 2 && (me.x < B.x0 - nav.foot || me.x > B.x1 + nav.foot)) {
      // Rise beside the wall first, then drift in over the lip.
      tx = me.x < (B.x0 + B.x1) * 0.5 ? B.x0 - 8 : B.x1 + 8;
    }
    out.mx = Math.abs(tx - me.x) < 6 ? 0 : tx > me.x ? 1 : -1;

    // Spend the air jump only when the current arc will not carry us onto B,
    // either because it is too low or because it is too short — and only at the
    // apex, where it buys the most height and airtime.
    const jumps = Math.max(0, num(me.jumpsLeft, 1) | 0);
    if (jumps > 0 && me.vy <= 0) {
      const hx = Math.abs(tx - me.x);
      const shortHeight = me.y < B.top + 2 && rise < B.top - me.y + 8;
      const tFall = timeToFallTo(me, st, B.top);
      const shortReach = hx > airReach(nav, Math.max(0, Math.min(tFall, REACH_TICKS))) * 0.9 + Math.abs(me.vx) * 6;
      // Still crossing a gap: the jump is for distance. Once we are over B, do
      // not spend it — that would only overshoot the far lip.
      const overB = me.x >= B.x0 - nav.foot && me.x <= B.x1 + nav.foot;
      const stillTravelling = !overB && hx > 40;
      if ((shortHeight || shortReach || stillTravelling) && (me.vy <= -4 || rnd() < P.recoverSkill + 0.2)) {
        pressJump(out);
      }
    }
  }

  // No route to where we want to be, and already as close as this platform
  // allows: sweep across it instead of standing frozen.
  function patrol(p, me, out) {
    const lo = p.x0 + STAND;
    const hi = p.x1 - STAND;
    if (lo >= hi) {
      out.mx = 0;
      return;
    }
    if (me.x <= lo) patrolDir = 1;
    else if (me.x >= hi) patrolDir = -1;
    out.mx = patrolDir;
  }

  // Move toward a goal platform / x using hops the fighter can actually make.
  function travel(me, nav, st, goalIdx, goalX, out) {
    const here = platformUnder(nav, me.x, me.y, me.onGround ? 4 : 8);
    if (me.onGround) hopIdx = -1;
    if (!me.onGround && hopIdx >= 0 && viableHop(me, nav, st, nav.plats[hopIdx])) {
      airSteer(me, nav, st, nav.plats[hopIdx], hopX, out);
      return true;
    }
    if (!here) {
      hopIdx = -1;
      recover(me, nav, st, out);
      return false;
    }
    if (here.idx === goalIdx) {
      walkTo(here, me, goalX, out);
      return true;
    }
    const path = pathTo(nav, here.idx, goalIdx, st);
    let nextIdx;
    if (path) nextIdx = path[1];
    else {
      nextIdx = nearestReachable(nav, here.idx, goalIdx, goalX, st);
      if (nextIdx === here.idx) {
        patrol(here, me, out);
        return false;
      }
    }
    const hop = hopInfo(nav, here.idx, nextIdx, st);
    if (!hop) {
      walkTo(here, me, goalX, out);
      return false;
    }
    const B = nav.plats[nextIdx];
    const landX = insideSpan(B, goalX, LAND);

    if (hop.mode === 'drop') {
      const tx = clamp(goalX, hop.o0, hop.o1);
      if (me.onGround && Math.abs(tx - me.x) < 8) {
        out.my = MY_DOWN;
        out.mx = 0;
      } else walkTo(here, me, tx, out);
      return true;
    }

    if (me.onGround) {
      let lo = here.x0 + EDGE;
      let hi = here.x1 - EDGE;
      if (hop.avoid) {
        // Launch outside the solid platform above.
        const cands = [];
        if (hop.avoid.lOk) cands.push([lo, Math.min(hi, B.x0 - EDGE - 2)]);
        if (hop.avoid.rOk) cands.push([Math.max(lo, B.x1 + EDGE + 2), hi]);
        let bestC = null;
        let bd = 1e12;
        for (const c of cands) {
          if (c[1] < c[0]) continue;
          const px = clamp(me.x, c[0], c[1]);
          const d = Math.abs(px - me.x);
          if (d < bd) {
            bd = d;
            bestC = c;
          }
        }
        if (bestC) {
          lo = bestC[0];
          hi = bestC[1];
        }
      }
      const lx = lo > hi ? (here.x0 + here.x1) * 0.5 : clamp(landX, lo, hi);
      if (Math.abs(lx - me.x) > 10) {
        walkTo(here, me, lx, out);
        // Close enough to the lip to commit.
      } else {
        hopIdx = nextIdx;
        hopX = landX;
        pressJump(out);
        out.mx = Math.abs(landX - me.x) < 6 ? 0 : landX > me.x ? 1 : -1;
      }
      return true;
    }

    // Airborne above a platform but not on it: keep heading for B.
    hopIdx = nextIdx;
    hopX = landX;
    airSteer(me, nav, st, B, landX, out);
    return true;
  }

  function pickTarget(d, me) {
    let best = null;
    let bs = 1e12;
    for (let i = 0; i < d.nOpp; i++) {
      const o = d.opp[i];
      if (o.out || o.respawn > 0) continue;
      let s = Math.abs(o.x - me.x) + Math.abs(o.y - me.y) * 1.3;
      if (o.invuln > 0) s += 140;
      s -= (100 - clamp(o.health, 0, 100)) * 0.4;
      if (s < bs) {
        bs = s;
        best = o;
      }
    }
    return best;
  }

  function pickItem(d, me, nav) {
    let best = null;
    let bd = 1e12;
    for (let i = 0; i < d.nItems; i++) {
      const it = d.items[i];
      if (!usableItem(it.state) || it.fuse > 0) continue;
      if (it.x < nav.blast.left || it.x > nav.blast.right || it.y < nav.blast.bottom) continue;
      const dist = Math.abs(it.x - me.x) + Math.abs(it.y - me.y) * 1.2;
      // A heal is only worth walking to when it does something.
      if (it.kind === 'heal' && me.health >= 92) continue;
      if (dist < bd) {
        bd = dist;
        best = it;
      }
    }
    return best;
  }

  function threatNear(d, me, radius) {
    for (let i = 0; i < d.nOpp; i++) {
      const o = d.opp[i];
      if (o.out || o.respawn > 0 || o.invuln > 0) continue;
      if (Math.abs(o.x - me.x) < radius && Math.abs(o.y - me.y) < radius) return o;
    }
    return null;
  }

  function projectileIncoming(d, me, st) {
    const cy = me.y + st.bodyCy;
    for (let i = 0; i < d.nProj; i++) {
      const p = d.proj[i];
      if (p.owner === slot) continue;
      const dx = me.x - p.x;
      if (Math.abs(dx) > 120) continue;
      if (dx * p.vx <= 0) continue; // moving away
      if (Math.abs(p.y - cy) > st.bodyH * 0.5 + 30) continue;
      return p;
    }
    return null;
  }

  // Intent for the next few ticks. The target is deliberately not stored in the
  // plan: it is re-derived from the delayed perception every tick, so a plan
  // survives snapshot/restore unchanged.
  function decide(d, me, nav, tick) {
    const target = pickTarget(d, me);
    const held = itemKind(me.heldItem);
    const hasItem = !!held && (held === 'heal' || num(me.itemAmmo, 1) > 0);
    const item = hasItem || tick < itemBanUntil ? null : pickItem(d, me, nav);
    const near = threatNear(d, me, 110);

    if (item && (!near || Math.abs(item.x - me.x) < 70) && rnd() < P.itemGreed) {
      // Only worth a detour, not a trek across the stage.
      const dist = Math.abs(item.x - me.x) + Math.abs(item.y - me.y) * 1.2;
      // items[].y is the item centre; a resting item sits just above a top.
      const p = dist < 420 ? platformUnder(nav, item.x, item.y, 4) || platformNearest(nav, item.x, item.y) : null;
      if (p) return { kind: 'item', plat: p.idx, x: item.x, range: 0, heavy: false };
    }

    if (!target) {
      // Nobody to fight: drift toward the middle of the biggest platform.
      let big = nav.plats[0];
      for (const p of nav.plats) if (p.w > big.w) big = p;
      return {
        kind: 'idle',
        plat: big ? big.idx : 0,
        x: big ? (big.x0 + big.x1) * 0.5 : me.x,
        range: 0,
        heavy: false,
      };
    }

    const dx = target.x - me.x;
    const dy = target.y - me.y;
    const adx = Math.abs(dx);
    const sign = dx >= 0 ? 1 : -1;
    const tPlat = platformUnder(nav, target.x, target.y, 8) || platformNearest(nav, target.x, target.y);
    const win = moveWindows(me.fighterId).forward;

    // Blaster: hold a firing line instead of closing.
    if (held === 'blaster') {
      const want = itemRange('blaster', 230);
      return { kind: 'shoot', plat: tPlat.idx, x: target.x - sign * want, range: want, heavy: false };
    }
    if (held === 'bomb') {
      const want = itemRange('bomb', 110);
      return { kind: 'throw', plat: tPlat.idx, x: target.x - sign * want, range: want, heavy: false };
    }
    if (held === 'hammer') {
      return { kind: 'melee', plat: tPlat.idx, x: target.x - sign * win.x1 * 0.6, range: win.x1, heavy: true };
    }

    // Cautious when we are the one in danger.
    const danger = clamp(me.health, 0, 100) - clamp(target.health, 0, 100);
    if (danger < -45 && adx < 150 && me.onGround && rnd() > P.aggression) {
      return { kind: 'retreat', plat: tPlat.idx, x: me.x - sign * 140, range: 0, heavy: false };
    }

    // Safe and alone: worth charging a special. A charge already under way is
    // worth finishing while it stays safe, whatever the replan thinks.
    const safe = me.onGround && !near && adx > 170 && Math.abs(dy) < 160;
    if (safe && (spHold > 0 || rnd() < P.chargeRate)) {
      return { kind: 'charge', plat: tPlat.idx, x: me.x, range: 0, heavy: false };
    }

    return { kind: 'melee', plat: tPlat.idx, x: target.x - sign * win.x1 * 0.6, range: win.x1, heavy: false };
  }

  function think(state) {
    const me = state.slots && state.slots[slot];
    if (!me) return emit(0, 0, false, false, false);

    const tick = num(state.tick, 0) | 0;
    const stage = STAGES[state.stageId] || STAGES[Object.keys(STAGES)[0]];
    const st = statsOf(me.fighterId);
    const nav = navFor(stage, me.fighterId, st);
    sense(state, me);
    const d = delayed();

    // Yoink! mode: seek loose tails, run away while holding one.
    if (state.mode === 'yoink') {
      const tails = state.yoinkTails || [];
      const myTail = tails.some((t) => t.holder === me.slot);
      let targetX = me.x;
      if (myTail) {
        let best = 1e9, enemy = null;
        for (const o of state.slots) {
          if (o.slot === me.slot || o.eliminated) continue;
          const dist = Math.hypot(o.x - me.x, o.y - me.y);
          if (dist < best) { best = dist; enemy = o; }
        }
        if (enemy) targetX = me.x - (enemy.x - me.x);
      } else {
        let best = 1e9, tail = null;
        for (const t of tails) {
          if (t.holder !== -1) continue;
          const dist = Math.hypot(t.x - me.x, t.y - me.y);
          if (dist < best) { best = dist; tail = t; }
        }
        if (tail) targetX = tail.x;
        else {
          for (const t of tails) {
            if (t.holder === -1) continue;
            const holder = state.slots.find((sl) => sl.slot === t.holder);
            if (holder && !holder.eliminated) { targetX = holder.x; break; }
          }
        }
      }
      const mx = targetX > me.x + 8 ? 1 : targetX < me.x - 8 ? -1 : 0;
      const jump = me.onGround && Math.abs(targetX - me.x) > 40;
      return emit(mx, 0, jump, false, false);
    }

    if (jumpCd > 0) jumpCd--;
    if (atkCd > 0) atkCd--;
    if (spCd > 0) spCd--;

    const out = { mx: 0, my: 0, jump: false, attack: false, special: false };

    if (state.phase !== 'fight' || me.eliminated || (num(me.stocks, 0) | 0) <= 0 || (num(me.respawnTicks, 0) | 0) > 0) {
      spHold = 0;
      plan = null;
      return emit(0, 0, false, false, false);
    }
    if ((num(me.hitstunTicks, 0) | 0) > 0) {
      // No control while launched; drop any charge we were holding and forget
      // the hop we were on.
      spHold = 0;
      atkCd = 0;
      hopIdx = -1;
      return emit(0, 0, false, false, false);
    }

    // Perception error wanders slowly instead of jittering every tick.
    if (tick >= errUntil) {
      errX = (rnd() * 2 - 1) * P.aimErr;
      errY = (rnd() * 2 - 1) * P.aimErr * 0.6;
      errUntil = tick + 20 + ((rnd() * 20) | 0);
    }

    // Watchdog: standing still with somewhere to be means the plan is wrong.
    if (Math.abs(me.x - lastX) < 1 && Math.abs(me.y - lastY) < 1) stuck++;
    else stuck = 0;
    lastX = me.x;
    lastY = me.y;
    if (stuck > 150) {
      stuck = 0;
      replanAt = 0;
      wanderUntil = tick + 90;
      wanderIdx = (rnd() * nav.plats.length) | 0;
    }

    const here = platformUnder(nav, me.x, me.y, me.onGround ? 4 : 8);
    const airbornePit = !me.onGround && !here;

    if (tick >= replanAt || !plan) {
      plan = decide(d, me, nav, tick);
      replanAt = tick + P.replan;
    }
    // A pickup chase that has not paid off in three seconds is a bad chase.
    if (plan.kind === 'item') {
      if (itemChaseSince < 0) itemChaseSince = tick;
      else if (tick - itemChaseSince > 180) {
        itemBanUntil = tick + 240;
        itemChaseSince = -1;
        replanAt = 0;
      }
    } else itemChaseSince = -1;
    // The target is re-derived every tick from the delayed perception; the plan
    // only carries what to do with it.
    const target = pickTarget(d, me);
    const tx = target ? target.x + errX : plan.x;
    const ty = target ? target.y + errY : me.y;
    let goalPlat = plan.plat;
    let goalX = plan.x;

    if (tick < wanderUntil && wanderIdx >= 0 && wanderIdx < nav.plats.length) {
      const w = nav.plats[wanderIdx];
      goalPlat = w.idx;
      goalX = (w.x0 + w.x1) * 0.5;
    } else if (target) {
      const sign = tx >= me.x ? 1 : -1;
      if (plan.kind === 'melee') goalX = tx - sign * plan.range * 0.6;
      else if (plan.kind === 'shoot' || plan.kind === 'throw') goalX = tx - sign * plan.range;
      else if (plan.kind === 'retreat') goalX = me.x - sign * 140;
      else if (plan.kind === 'charge') goalX = me.x;
      else if (plan.kind !== 'item') goalX = tx;
    }

    // ---- movement -------------------------------------------------------
    // travel() keeps a hop in progress going across a gap and falls back to
    // recover() only when there is nothing left to aim for.
    travel(me, nav, st, goalPlat, goalX, out);

    // Hop an incoming shot.
    if (me.onGround && rnd() < P.dodgeRate && projectileIncoming(d, me, st)) pressJump(out);

    // ---- actions --------------------------------------------------------
    const facing = num(me.facing, 1) >= 0 ? 1 : -1;
    const busy = committed(me);
    let wantAttack = false;
    let wantSpecial = false;
    let aim = 0;

    if (target && !target.out) {
      const dx = tx - me.x;
      const dy = ty - me.y;
      const adx = Math.abs(dx);
      const myCy = me.y + st.bodyCy;
      const tCy = ty + st.bodyCy;
      const dcy = tCy - myCy;
      const toward = dx >= 0 ? 1 : -1;

      const holdingBlaster = itemKind(me.heldItem) === 'blaster' && num(me.itemAmmo, 0) > 0;
      if (plan.kind === 'shoot' && holdingBlaster) {
        const inLine = adx > 40 && adx < plan.range * 1.6 && Math.abs(dy) < 60 && facing === toward;
        if (inLine) {
          wantAttack = true; // held fire
          if (dcy > 30) aim = MY_UP;
          // Safe on the ground: the simulation suppresses drop-through while a
          // down-aimed attack is starting or running.
          else if (dcy < -30) aim = MY_DOWN;
        }
      } else if (plan.kind === 'throw') {
        if (
          adx > 40 && adx < plan.range * 1.5 && Math.abs(dy) < 150 && facing === toward &&
          atkCd <= 0 && me.onGround && !busy
        ) {
          wantAttack = true;
          atkCd = 20;
          if (dcy > 40) aim = MY_UP;
        }
      } else if (plan.kind === 'melee') {
        const wins = moveWindows(me.fighterId);
        // The simulation hits when the target's hurtbox centre is inside the
        // hitbox rect, so test exactly that: x forward of our body centre, y
        // above our feet.
        const rx = (tx - me.x) * facing;
        const ry = tCy - me.y;
        const slack = 6;
        let ready = false;
        if (fits(wins.forward, rx, ry, slack)) {
          aim = 0;
          ready = true;
        } else if (fits(wins.up, rx, ry, slack)) {
          aim = MY_UP;
          ready = true;
        } else if (fits(wins.down, rx, ry, slack)) {
          aim = MY_DOWN; // grounded sweep or an airborne spike
          ready = true;
        }
        const heavyOk = !plan.heavy || (me.onGround && adx < 90);
        // A swing locks steering for its whole length, so one started while
        // drifting past a lip cannot be corrected and carries the bot off the
        // stage. Only swing when the drift stays on the platform underneath, or
        // when an air jump is left to fix it.
        const swingLen = Math.max(wins.forward.len, wins.up.len, wins.down.len);
        const drift = Math.abs(me.vx) * (me.onGround ? 2 : swingLen);
        const staysOn =
          !!here && me.x - drift >= here.x0 - nav.foot && me.x + drift <= here.x1 + nav.foot;
        const swingSafe =
          !airbornePit && (staysOn || (!me.onGround && (num(me.jumpsLeft, 0) | 0) > 0));
        if (
          ready && heavyOk && atkCd <= 0 && !busy && swingSafe && facing === toward &&
          rnd() < P.attackRate * (target.invuln > 0 ? 0.3 : 1)
        ) {
          wantAttack = true;
          atkCd = plan.heavy ? 34 : 12 + ((rnd() * 10) | 0);
        } else if (!ready && facing !== toward && fits(wins.forward, (tx - me.x) * toward, ry, slack)) {
          // Turning would put them in the forward window. Turn, and swing next
          // tick — but never at the cost of the walk we are already doing, or
          // the two directions cancel and the bot dithers on the spot.
          out.mx = toward;
        }
      } else if (plan.kind === 'charge') {
        if (me.onGround && !threatNear(d, me, 150)) {
          if (spHold <= 0 && spCd <= 0) spHold = chargeMaxOf(me.fighterId);
          if (me.charge01 >= 1) spAbort = true;
        } else {
          spAbort = true;
        }
      }

      // A quick uncharged shot when the line is clear and nobody is close.
      if (
        plan.kind !== 'charge' && plan.kind !== 'shoot' && spHold <= 0 && spCd <= 0 && !busy &&
        me.onGround && adx > 110 && adx < 420 && Math.abs(dy) < 80 && facing === toward &&
        rnd() < P.shotRate * (me.fighterId === 'mystic' ? 2.2 : 1)
      ) {
        spHold = 2;
      }
    }

    if (spHold > 0) {
      // A charge we started while safe is not worth holding once somebody is
      // on top of us, whatever the plan says now.
      if (plan.kind !== 'charge' && threatNear(d, me, 130)) spAbort = true;
      wantSpecial = true;
      spHold--;
      if (spAbort) spHold = 0;
      if (spHold === 0) {
        spAbort = false;
        spCd = 46;
      }
    }

    // On the ground, Down is a drop-through unless an attack is starting or
    // running, so never leave it held past the swing: with every platform
    // one-way that would drop the bot out of the stage.
    if (aim === MY_DOWN && me.onGround && !wantAttack && me.action !== 'attack_down') aim = 0;

    // Charge release needs a clean released tick, which emit() produces.
    if (wantAttack && !wantSpecial) out.attack = true;
    if (wantSpecial) out.special = true;
    if (aim !== 0) out.my = aim;

    return emit(out.mx, out.my, out.jump, out.attack, out.special);
  }

  function snapshot() {
    return {
      rngState,
      head,
      prevJump,
      prevAttack,
      prevSpecial,
      jumpCd,
      atkCd,
      spCd,
      spHold,
      spAbort,
      replanAt,
      plan: plan ? { kind: plan.kind, plat: plan.plat, x: plan.x, range: plan.range, heavy: !!plan.heavy } : null,
      errX,
      errY,
      errUntil,
      stuck,
      lastX,
      lastY,
      wanderUntil,
      wanderIdx,
      hopIdx,
      hopX,
      itemChaseSince,
      itemBanUntil,
      patrolDir,
      ring: ring.map((f) => ({
        nOpp: f.nOpp,
        opp: f.opp.map((o) => ({ ...o })),
        nItems: f.nItems,
        items: f.items.map((o) => ({ ...o })),
        nProj: f.nProj,
        proj: f.proj.map((o) => ({ ...o })),
      })),
    };
  }

  function restore(s) {
    if (!s) return;
    rngState = s.rngState | 0;
    head = s.head | 0;
    prevJump = !!s.prevJump;
    prevAttack = !!s.prevAttack;
    prevSpecial = !!s.prevSpecial;
    jumpCd = s.jumpCd | 0;
    atkCd = s.atkCd | 0;
    spCd = s.spCd | 0;
    spHold = s.spHold | 0;
    spAbort = !!s.spAbort;
    replanAt = s.replanAt | 0;
    plan = s.plan
      ? { kind: s.plan.kind, plat: s.plan.plat, x: s.plan.x, range: num(s.plan.range, 0), heavy: !!s.plan.heavy }
      : null;
    errX = num(s.errX, 0);
    errY = num(s.errY, 0);
    errUntil = s.errUntil | 0;
    stuck = s.stuck | 0;
    lastX = num(s.lastX, 0);
    lastY = num(s.lastY, 0);
    wanderUntil = s.wanderUntil | 0;
    wanderIdx = s.wanderIdx | 0;
    hopIdx = s.hopIdx | 0;
    hopX = num(s.hopX, 0);
    itemChaseSince = s.itemChaseSince | 0;
    itemBanUntil = s.itemBanUntil | 0;
    patrolDir = s.patrolDir >= 0 ? 1 : -1;
    if (Array.isArray(s.ring)) {
      for (let i = 0; i < RING && i < s.ring.length; i++) {
        const src = s.ring[i];
        const f = ring[i];
        f.nOpp = src.nOpp | 0;
        for (let k = 0; k < MAX_OPP; k++) Object.assign(f.opp[k], src.opp[k]);
        f.nItems = src.nItems | 0;
        for (let k = 0; k < MAX_ITEMS; k++) Object.assign(f.items[k], src.items[k]);
        f.nProj = src.nProj | 0;
        for (let k = 0; k < MAX_PROJ; k++) Object.assign(f.proj[k], src.proj[k]);
      }
    }
  }

  return { slot, level: P.level, think, snapshot, restore };
}
