// The authoritative fixed-60 Hz simulation.
//
// One tick, in this order:
//   1. every slot ascending (input, action state machine, movement, stage collision)
//   2. melee hit resolution (collected first, then applied, so mirrored trades both land)
//   3. projectiles
//   4. items (spawn timer, falling, pickups, bombs)
//   5. blast boundaries, then stock/KO resolution and the match result
//
// Pure JavaScript: no DOM, no clocks, no Math.random, no Node built-ins. The only maths used
// is + - * / Math.sqrt / Math.floor / Math.round / Math.min / Math.max / Math.abs / Math.imul,
// all of which IEEE-754 and ECMAScript define exactly, so the browser and Node agree bit for
// bit. Trigonometry goes through `math.js` for the same reason.

import {
  FIGHTERS, STAGES, ITEMS, ITEM_PICKUP, ITEM_SPAWN, TUNING, TICK_HZ,
  requireFighter, requireStage, itemUses,
} from './defs.js';
import { nextRandom } from './rng.js';
import { cosDeg, sinDeg } from './math.js';
import { NO_INPUT } from './input.js';

const MAX_SLOTS = 8;

// Yoink! tuning: first team to YOINK_TARGET points wins, a held tail scores
// YOINK_POINTS_PER_TAIL per second, and the match ends at YOINK_TIME_TICKS even
// if nobody reached the target (highest score wins, level scores draw).
export const YOINK_TARGET = 500;
export const YOINK_POINTS_PER_TAIL = 5;
export const YOINK_TIME_TICKS = 5 * 60 * TICK_HZ; // 5 minutes
const YOINK_TAIL_PICKUP_RADIUS = 24;
// A thrown bomb ignores impact explosions for its first few ticks: point-blank
// throws would otherwise detonate on the tick they leave the hand.
const BOMB_IMPACT_GRACE_TICKS = 8;

// Melee pairs are collected before any of them is applied. The scratch buffers are module
// level and reused, so a tick allocates nothing; `step` is not reentrant.
const HIT_CAP = 256;
const pairA = new Int32Array(HIT_CAP);
const pairT = new Int32Array(HIT_CAP);
const atkMove = new Array(MAX_SLOTS).fill('forward');
const atkKind = new Array(MAX_SLOTS).fill('unarmed');

// Downward speed at the moment of the landing `moveBody` just resolved, for the `land` event.
let landImpact = 0;

// The parameters of the hit currently being applied.
const hit = {
  attacker: -1,
  damage: 0,
  baseKb: 0,
  kbScale: 0,
  hitstun: 0,
  hitstunMax: 0,
  hitstop: 0,
  hitstopBonus: 0,
  kbMult: 1,
  heavy: false,
  angle: 0,
  dirX: 0,
  dirY: 0,
  source: 'melee',
  x: 0,
  y: 0,
};

function emit(state, type, payload) {
  state.events.push({ id: state.eventSeq++, t: state.tick, type, ...payload });
}

/**
 * cfg: { seed:int, stageId, rules:{ stocks, startHealth }, slots:[{ fighterId, kind }] }
 */
export function createMatch(cfg) { console.log("CREATEMATCH", cfg.rules && cfg.rules.mode);
  if (!cfg || typeof cfg !== 'object') throw new Error('createMatch: cfg is required');
  requireStage(cfg.stageId);
  const slotCfg = cfg.slots;
  if (!Array.isArray(slotCfg) || slotCfg.length < 1 || slotCfg.length > MAX_SLOTS) {
    throw new Error(`createMatch: cfg.slots must hold 1..${MAX_SLOTS} entries`);
  }
  const rules = {
    stocks: cfg.rules && cfg.rules.stocks !== undefined ? cfg.rules.stocks : TUNING.stocks,
    startHealth: cfg.rules && cfg.rules.startHealth !== undefined ? cfg.rules.startHealth : TUNING.startHealth,
  };
  const seed = (cfg.seed | 0) >>> 0;
  const mode = (cfg.rules && cfg.rules.mode) || 'classic';
  const state = {
    tick: 0,
    seed,
    rng: seed,
    stageId: cfg.stageId,
    rules,
    phase: 'countdown',
    countdown: TUNING.countdownTicks,
    countdownShown: 0,
    final2: -1,
    final2Shown: 0,
    mode,
    yoinkTimer: mode === 'yoink' ? YOINK_TIME_TICKS : 0,
    yoinkTails: [],
    yoinkScores: { red: 0, blue: 0 },
    winner: null,
    draw: false,
    nextId: 1,
    eventSeq: 1,
    itemTimer: ITEM_SPAWN.initialDelay,
    slots: [],
    projectiles: [],
    items: [],
    events: [],
  };
  const stage = STAGES[cfg.stageId];
  for (let i = 0; i < slotCfg.length; i++) {
    const slot = createSlot(state, stage, i, slotCfg[i]);
    slot.team = mode === 'yoink' ? (i % 2 === 0 ? 'red' : 'blue') : null;
    state.slots.push(slot);
  }
  if (mode === 'yoink') {
    const n = slotCfg.length <= 3 ? 1 : slotCfg.length <= 5 ? 2 : 4;
    const spawns = (stage.yoinkSpawns && stage.yoinkSpawns.length ? stage.yoinkSpawns : stage.spawns);
    for (let t = 0; t < n; t++) {
      const sp = spawns[t % spawns.length];
      state.yoinkTails.push({ id: state.nextId++, x: sp.x, y: sp.y, holder: -1 });
    }
  }
  return state;
}

function createSlot(state, stage, index, cfg) {
  const fighter = requireFighter(cfg.fighterId);
  const spawn = stage.spawns[index % stage.spawns.length];
  if (!spawn) throw new Error(`stage "${state.stageId}" has no spawn points`);
  return {
    slot: index,
    fighterId: cfg.fighterId,
    kind: cfg.kind === 'bot' ? 'bot' : 'human',
    stocks: state.rules.stocks,
    health: state.rules.startHealth,
    eliminated: false,
    spectator: false,
    x: spawn.x,
    y: spawn.y,
    vx: 0,
    vy: 0,
    facing: spawn.x < (stage.blast.left + stage.blast.right) / 2 ? 1 : -1,
    onGround: false,
    groundId: null,
    jumpsLeft: fighter.stats.maxJumps,
    action: 'fall',
    actionTick: 0,
    actionTotal: 0,
    actionStage: null,
    move: null,
    aim: 'f',
    attackKind: null,
    attackId: 0,
    attackHits: [],
    chargeTicks: 0,
    charge01: 0,
    invulnTicks: TUNING.matchStartInvulnTicks,
    hitstunTicks: 0,
    hitstopTicks: 0,
    heldItem: null,
    itemAmmo: 0,
    respawnTicks: 0,
    lastHitBy: -1,
    dropTicks: 0,
    lateJumpTicks: 0,
    jumpBufferTicks: 0,
    attackBufferTicks: 0,
    cooldownTicks: 0,
    specialCooldownTicks: 0,
    dashTicks: 0,
    dashCooldown: 0,
    dashDir: 0,
    tapDir: 0,
    tapNeutralTicks: 0,
    ledgeGrab: null, // { platformId, side, x, y, ticks }
    koPending: null,
    prevJump: false,
    prevAttack: false,
    prevSpecial: false,
  };
}

/** Advance the match by exactly one tick. `inputs[i]` is slot i's InputFrame. */
export function step(state, inputs) {
  state.tick += 1;
  if (state.phase === 'over') return;
  const stage = STAGES[state.stageId];

  if (state.phase === 'countdown') {
    const n = Math.ceil(state.countdown / TICK_HZ);
    if (n > 0 && n !== state.countdownShown) {
      state.countdownShown = n;
      emit(state, 'countdown', { n });
    }
    state.countdown -= 1;
    if (state.countdown <= 0) {
      state.countdown = 0;
      state.phase = 'fight';
      emit(state, 'fight_start', {});
    }
  }

  const live = state.phase === 'fight';
  for (let i = 0; i < state.slots.length; i++) {
    const inp = live && inputs ? inputs[i] : NO_INPUT;
    updateSlot(state, stage, state.slots[i], inp || NO_INPUT, live);
  }
  if (live) resolveMelee(state);
  updateProjectiles(state);
  updateItems(state, stage);
  resolveBoundaries(state, stage);
  resolveStocks(state, stage);
  if (live && state.phase === 'fight' && state.mode === 'yoink') updateYoink(state, stage);
  if (live && state.phase === 'fight') updateFinal2(state);
}

// ---------------------------------------------------------------------------------------
// slots
// ---------------------------------------------------------------------------------------

function updateSlot(state, stage, s, inp, live) {
  // Edges are read before anything can return early, so a press during hitstop or a respawn
  // is not silently dropped, and the held state is remembered for frames that omit edges.
  // In Yoink! a tail holder may only jump and run: attack and special are suppressed, and
  // the explicit press edges a latched caller sends are gated too, so a buffered press
  // cannot fire an attack the moment after the tail is picked up.
  const holdsTail = state.mode === 'yoink' && state.yoinkTails.some((t) => t.holder === s.slot);
  const jump = !!inp.jump;
  const attack = !holdsTail && !!inp.attack;
  const special = !holdsTail && !!inp.special;
  if (holdsTail) { s.attackBufferTicks = 0; s.specialCooldownTicks = 0; }
  const jumpPressed = inp.jumpPressed === undefined ? (jump && !s.prevJump) : !!inp.jumpPressed;
  const attackPressed = (inp.attackPressed === undefined ? (attack && !s.prevAttack) : !!inp.attackPressed) && !holdsTail;
  const specialPressed = (inp.specialPressed === undefined ? (special && !s.prevSpecial) : !!inp.specialPressed) && !holdsTail;
  s.prevJump = jump;
  s.prevAttack = attack;
  s.prevSpecial = special;
  const mx = inp.mx > 1 ? 1 : inp.mx < -1 ? -1 : inp.mx;
  const my = inp.my > 1 ? 1 : inp.my < -1 ? -1 : inp.my;
  const dir = mx > 0.25 ? 1 : mx < -0.25 ? -1 : 0;
  const aimUp = my > 0.5;
  const aimDown = my < -0.5;

  if (s.eliminated) return;
  if (s.respawnTicks > 0) {
    s.respawnTicks -= 1;
    if (s.respawnTicks === 0) respawn(state, stage, s);
    return;
  }
  if (s.invulnTicks > 0) s.invulnTicks -= 1;

  // Respawn hover: hold the fighter shielded above the spawn point for a few seconds before gravity takes over.
  if (s.action === 'respawn' && s.actionTotal > 0) {
    s.vx = 0;
    s.vy = 0;
    advanceAction(s);
    if (s.actionTotal === 0) {
      s.action = 'fall';
      s.onGround = false;
    }
    return;
  }

  // Buffers are set on the press tick and count down on later ticks; a frozen slot keeps
  // whatever it had, so hitstop never eats a buffered input.
  const frozen = s.hitstopTicks > 0;
  if (live && jumpPressed) s.jumpBufferTicks = TUNING.jumpBufferTicks;
  else if (!frozen && s.jumpBufferTicks > 0) s.jumpBufferTicks -= 1;
  if (live && attackPressed) s.attackBufferTicks = TUNING.attackBufferTicks;
  else if (!frozen && s.attackBufferTicks > 0) s.attackBufferTicks -= 1;
  if (frozen) {
    s.hitstopTicks -= 1;
    return;
  }

  if (s.cooldownTicks > 0) s.cooldownTicks -= 1;
  if (s.specialCooldownTicks > 0) s.specialCooldownTicks -= 1;
  if (s.dropTicks > 0) s.dropTicks -= 1;
  if (s.dashCooldown > 0) s.dashCooldown -= 1;
  if (s.dashTicks > 0) {
    s.dashTicks -= 1;
    if (s.dashTicks === 0) s.dashDir = 0;
  }
  // double-tap dash
  if (dir === 0) {
    if (s.tapDir !== 0 && s.tapNeutralTicks === -1) s.tapNeutralTicks = 1;
    else if (s.tapNeutralTicks > 0) s.tapNeutralTicks = Math.min(s.tapNeutralTicks + 1, TUNING.dashTapWindow + 2);
  } else if (dir !== 0) {
    if (s.tapNeutralTicks > 0 && s.tapNeutralTicks <= TUNING.dashTapWindow && dir === s.tapDir && s.dashCooldown === 0 && s.dashTicks === 0 && !locked(s) && live) {
      s.dashTicks = TUNING.dashTicks;
      s.dashCooldown = TUNING.dashCooldown;
      s.dashDir = dir;
      s.facing = dir;
      s.vx = dir * TUNING.dashSpeed;
      s.tapDir = 0;
      s.tapNeutralTicks = 0;
      emit(state, 'dash', { slot: s.slot, dir });
    } else if (s.tapNeutralTicks !== -1 || dir !== s.tapDir) {
      s.tapDir = dir;
      s.tapNeutralTicks = -1;
    }
  }

  const f = FIGHTERS[s.fighterId];
  const st = f.stats;
  const wasGround = s.onGround;
  let jumped = false;

  if (s.hitstunTicks > 0) {
    // Launched: the action clock keeps running but there is no control.
    s.hitstunTicks -= 1;
    s.actionTick = s.actionTotal - s.hitstunTicks;
    if (s.hitstunTicks === 0) endAction(s);
    const landed = moveBody(stage, s, f, 0, false, false, 1);
    settleGround(state, stage, s, st, landed, wasGround, jumped);
    if (s.actionTotal === 0) setLocomotion(s, st, false);
    return;
  }

  // ---- special: hold to charge, release to fire ----
  let chargeScale = 1;
  if (s.action === 'special_charge') {
    if (holdsTail) {
      // A tail picked up mid-charge fizzles the charge instead of firing it:
      // a holder never releases an attack.
      s.chargeTicks = 0;
      s.charge01 = 0;
      s.action = 'fall';
      s.actionTick = 0;
      s.actionTotal = 0;
      s.actionStage = null;
      s.move = null;
    } else {
      const ch = f.moves.special.charge;
      if (s.chargeTicks < ch.maxTicks) {
        s.chargeTicks += 1;
        if (s.chargeTicks === ch.readyTick) emit(state, 'charge_ready', { slot: s.slot });
      }
      s.actionTick = s.chargeTicks - 1;
      s.charge01 = s.chargeTicks / ch.maxTicks;
      chargeScale = st.chargeMoveScale;
      if (!special) releaseSpecial(state, s, f);
    }
  } else if ((special || specialPressed) && !locked(s) && s.specialCooldownTicks === 0) {
    startCharge(state, s, f);
    chargeScale = st.chargeMoveScale;
    if (!special) releaseSpecial(state, s, f);
  }

  // ---- jumps ----
  // A ground jump leaves `onGround` set for the rest of this tick: the reference runs its
  // acceleration and friction lines before the jump clears `f.g`, so the jump tick still uses
  // ground acceleration and ground friction. `settleGround` clears it once the move resolves.
  if (s.jumpBufferTicks > 0) {
    if (s.onGround) {
      s.vy = st.jumpVel;
      s.jumpsLeft -= 1;
      s.lateJumpTicks = 0;
      s.dropTicks = 0;
      s.jumpBufferTicks = 0;
      jumped = true;
      emit(state, 'jump', { slot: s.slot });
    } else if (s.lateJumpTicks > 0) {
      // Inside the grace window after leaving the ground without jumping: this still counts
      // as the first jump, so it can never become a second aerial jump.
      s.vy = st.jumpVel;
      s.jumpsLeft -= 1;
      s.lateJumpTicks = 0;
      s.jumpBufferTicks = 0;
      jumped = true;
      emit(state, 'jump', { slot: s.slot });
    } else if (s.jumpsLeft > 0) {
      s.vy = st.doubleJumpVel;
      s.jumpsLeft -= 1;
      s.jumpBufferTicks = 0;
      jumped = true;
      emit(state, 'double_jump', { slot: s.slot });
    }
  }

  // ---- attacks ----
  if (s.heldItem === 'blaster') {
    if (attack && s.cooldownTicks === 0) fireBlaster(state, s, f);
  } else if (!holdsTail && !locked(s) && s.attackBufferTicks > 0 && s.cooldownTicks === 0) {
    startAttack(state, s, f, aimUp, aimDown);
  }

  // ---- drop through a one-way ledge, or fast fall ----
  // `jumped` counts as airborne here: the reference has already cleared `f.g` by this point.
  // TUNED: the reference sets `f.drop = 12` on any grounded Down press, so with every platform
  // one-way a grounded Down+Attack dropped the fighter through the floor instead of performing
  // the down sweep. A down-aimed attack owns the grounded Down press while it starts and while
  // its startup and active windows run; Down alone, and Down held once the attack is over,
  // still drop exactly as the reference does.
  let fastFall = false;
  if (aimDown) {
    if (s.onGround && !jumped) {
      if (!downAttackHolds(s, f)) {
        const p = groundPlatform(stage, s);
        if (p && p.oneWay && p.canDrop !== false) s.dropTicks = TUNING.dropThroughTicks;
      }
    } else if (s.vy < 0) {
      fastFall = true;
    }
  }

  const swinging = s.action === 'attack_forward' || s.action === 'attack_up' || s.action === 'attack_down';
  const landed = moveBody(stage, s, f, dir, fastFall, swinging, chargeScale);
  const walkedOff = settleGround(state, stage, s, st, landed, wasGround, jumped);

  if (s.action !== 'special_charge') advanceAction(s);

  if (s.lateJumpTicks > 0 && !walkedOff) {
    s.lateJumpTicks -= 1;
    // The grace window closed: the first jump is spent, one aerial jump remains.
    if (s.lateJumpTicks === 0 && s.jumpsLeft > st.maxJumps - 1) s.jumpsLeft = st.maxJumps - 1;
  }
  if (s.actionTotal === 0) setLocomotion(s, st, fastFall);
}

/**
 * Whether an action is still running. With `TUNING.attackNeedsActionEnd` a new attack waits
 * for the current action to finish outright; without it a new action may begin on the last
 * tick of the current one, as in the reference.
 */
function locked(s) {
  if (s.actionTotal <= 0) return false;
  return TUNING.attackNeedsActionEnd ? true : s.actionTick < s.actionTotal - 1;
}

/**
 * Whether a down-aimed attack currently owns the grounded Down press, so that Down+Attack
 * performs the down sweep instead of dropping through the platform. See the drop block in
 * `updateSlot` for why this is not the reference's behaviour.
 */
function downAttackHolds(s, f) {
  if (s.action === 'attack_down' && s.move === 'down') {
    const move = f.moves.down;
    return s.actionTick < move.startup + move.active;
  }
  // TUNED: an item attack started with down aim holds the press for its whole action, so
  // aiming a blaster down from the ground fires instead of dropping out of the stage.
  return (s.action === 'item_fire' || s.action === 'item_throw') && s.actionTick < s.actionTotal;
}

function advanceAction(s) {
  if (s.actionTotal <= 0) return;
  s.actionTick += 1;
  if (s.actionTick >= s.actionTotal) {
    endAction(s);
    return;
  }
  if (s.move !== null) {
    const move = FIGHTERS[s.fighterId].moves[s.move];
    s.actionStage = s.actionTick < move.startup ? 'startup'
      : s.actionTick < move.startup + move.active ? 'active' : 'recovery';
  }
}

function endAction(s) {
  s.actionTotal = 0;
  s.actionTick = 0;
  s.actionStage = null;
  s.move = null;
}

function setLocomotion(s, st, fastFall) {
  if (s.onGround) s.action = Math.abs(s.vx) > st.maxRun * 0.1 ? 'run' : 'idle';
  else if (fastFall) s.action = 'fastfall';
  else s.action = s.vy > 0 ? 'jump' : 'fall';
  s.actionTick = 0;
  s.actionTotal = 0;
  s.actionStage = null;
  s.move = null;
  s.attackKind = null;
}

function startCharge(state, s, f) {
  const ch = f.moves.special.charge;
  s.action = 'special_charge';
  s.move = 'special';
  s.attackKind = null;
  s.actionStage = null;
  s.chargeTicks = 1;
  s.actionTick = 0;
  s.actionTotal = ch.maxTicks;
  s.charge01 = 1 / ch.maxTicks;
  emit(state, 'charge_start', { slot: s.slot });
}

function releaseSpecial(state, s, f) {
  const ch = f.moves.special.charge;
  const base = f.projectile;
  const scale = s.chargeTicks >= ch.scaleFromTicks ? s.chargeTicks / ch.maxTicks : 0;
  const id = state.nextId++;
  const x = s.x + s.facing * base.offsetX;
  const y = s.y + base.offsetY;
  state.projectiles.push({
    id,
    owner: s.slot,
    kind: 'special',
    x,
    y,
    vx: s.facing * (base.speed + scale * ch.speedBonus),
    vy: 0,
    life: base.life,
    r: base.size + scale * ch.sizeBonus,
    damage: base.damage * (1 + scale * ch.damageBonus),
    kb: base.kb + scale * ch.kbBonus,
    heavy: scale > 0,
    angle: base.angle,
    dirX: s.facing * cosDeg(base.angle) + 0,
    dirY: sinDeg(base.angle),
  });
  emit(state, 'charge_release', { slot: s.slot, charge01: scale });
  emit(state, 'projectile_spawn', { projectileId: id, owner: s.slot, kind: 'special', x, y });
  s.chargeTicks = 0;
  s.charge01 = 0;
  s.action = 'special_release';
  s.actionTick = -1;
  // At least one tick, so a zero-recovery move cannot vanish before a pose can show it.
  s.actionTotal = Math.max(1, f.moves.special.recovery);
  s.actionStage = 'recovery';
  s.attackKind = null;
  s.specialCooldownTicks = f.moves.special.cooldown;
}

function startAttack(state, s, f, aimUp, aimDown) {
  const aim = aimUp ? 'u' : aimDown ? 'd' : 'f';
  const moveId = aim === 'u' ? 'up' : aim === 'd' ? 'down' : 'forward';
  if (s.heldItem === 'boombox') {
    boomboxBlast(state, s);
    return;
  }
  if (s.heldItem === 'bomb') {
    throwBomb(state, s);
    return;
  }
  const move = f.moves[moveId];
  const item = s.heldItem;
  s.aim = aim;
  s.move = moveId;
  s.attackId += 1;
  s.attackHits.length = 0;
  s.attackBufferTicks = 0;
  s.cooldownTicks = move.cooldown;
  if (item === 'bat' || item === 'hammer') {
    s.attackKind = item;
    s.cooldownTicks = ITEMS[item].cooldown;
    useHeldItem(state, s, item);
  } else {
    s.attackKind = 'unarmed';
  }
  s.action = 'attack_' + moveId;
  s.actionTick = -1;
  s.actionTotal = move.startup + move.active + move.recovery;
  s.actionStage = 'startup';
}

function fireBlaster(state, s, f) {
  const item = ITEMS.blaster;
  const base = item.projectile;
  const id = state.nextId++;
  const x = s.x + s.facing * base.offsetX;
  const y = s.y + base.offsetY;
  state.projectiles.push({
    id,
    owner: s.slot,
    kind: 'blaster',
    x,
    y,
    vx: s.facing * base.speed,
    vy: 0,
    life: base.life,
    r: base.size,
    damage: base.damage,
    kb: base.kb,
    heavy: false,
    angle: base.angle,
    dirX: s.facing * cosDeg(base.angle) + 0,
    dirY: sinDeg(base.angle),
  });
  emit(state, 'projectile_spawn', { projectileId: id, owner: s.slot, kind: 'blaster', x, y });
  s.action = 'item_fire';
  s.actionTick = -1;
  s.actionTotal = item.fireIntervalTicks;
  s.actionStage = null;
  s.move = null;
  s.aim = 'f';
  s.attackKind = 'blaster';
  s.cooldownTicks = item.fireIntervalTicks;
  useHeldItem(state, s, 'blaster');
}

function throwBomb(state, s) {
  const b = ITEMS.bomb;
  const id = state.nextId++;
  state.items.push({
    id,
    kind: 'bomb',
    owner: s.slot,
    x: s.x,
    y: s.y + b.offsetY,
    vx: (s.aim === 'u' ? s.facing * b.throwSpeedX * 0.4 : s.facing * b.throwSpeedX) + s.vx * b.inheritVx,
    vy: s.aim === 'u' ? b.throwSpeedY + 4 : (s.aim === 'd' ? -b.throwSpeedY : b.throwSpeedY),
    state: 'fuse',
    fuseTicks: b.fuseTicks,
    ammo: 0,
    age: 0,
  });
  emit(state, 'item_use', { slot: s.slot, kind: 'bomb' });
  s.heldItem = null;
  s.itemAmmo = 0;
  emit(state, 'item_break', { slot: s.slot, kind: 'bomb', reason: 'thrown' });
  s.action = 'item_throw';
  s.actionTick = -1;
  s.actionTotal = b.cooldown;
  s.actionStage = null;
  s.move = null;
  s.aim = 'f';
  s.attackKind = 'bomb';
  s.attackId += 1;
  s.attackHits.length = 0;
  s.attackBufferTicks = 0;
  s.cooldownTicks = b.cooldown;
}

function useHeldItem(state, s, kind) {
  s.itemAmmo -= 1;
  emit(state, 'item_use', { slot: s.slot, kind });
  if (s.itemAmmo <= 0) {
    s.itemAmmo = 0;
    s.heldItem = null;
    emit(state, 'item_break', { slot: s.slot, kind, reason: 'empty' });
  }
}

function groundPlatform(stage, s) {
  if (s.groundId === null) return null;
  const ps = stage.platforms;
  for (let i = 0; i < ps.length; i++) if (ps[i].id === s.groundId) return ps[i];
  return null;
}

/**
 * Integrate one tick of movement and resolve stage collision. Returns the platform the
 * fighter landed on this tick, or null.
 *
 * Solid platforms (`oneWay: false`) block from below and from the sides using the fighter's
 * `bodyVsProjectile` box anchored at the feet; one-way platforms only catch a falling
 * fighter, and are ignored while `dropTicks` is running.
 */
function moveBody(stage, s, f, dir, fastFall, swingLock, chargeScale) {
  const st = f.stats;
  const dashing = s.dashTicks > 0 && s.dashDir !== 0;
  if (dashing) {
    s.vx = s.dashDir * TUNING.dashSpeed;
    s.facing = s.dashDir;
  } else {
    if (dir !== 0 && !swingLock) {
      s.vx += dir * (s.onGround ? st.runAccel : st.airAccel) * chargeScale;
      s.facing = dir;
    }
    s.vx *= s.onGround ? st.groundFriction : st.airFriction;
    const maxSpeed = s.onGround ? st.maxRun : st.airMaxSpeed;
    if (s.vx > maxSpeed) s.vx = maxSpeed;
    else if (s.vx < -maxSpeed) s.vx = -maxSpeed;
  }

  if (fastFall && s.vy < 0) s.vy -= st.fastFallAccel;
  s.vy -= st.gravity;
  const maxFall = fastFall ? st.fastFallSpeed : st.maxFall;
  if (s.vy < -maxFall) s.vy = -maxFall;

  const box = f.bodyVsProjectile;
  const halfW = box.w / 2;
  const ps = stage.platforms;

  s.x += s.vx;
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    if (p.oneWay) continue;
    if (s.y >= p.y + p.h || s.y + box.h <= p.y) continue;
    if (s.x + halfW <= p.x || s.x - halfW >= p.x + p.w) continue;
    // Push out through whichever face is nearer, so a fighter that drops past a ledge edge
    // is nudged outwards instead of being teleported across the body.
    if (s.x + halfW - p.x < p.x + p.w - (s.x - halfW)) s.x = p.x - halfW;
    else s.x = p.x + p.w + halfW;
    s.vx = 0;
  }

  const py = s.y;
  s.y += s.vy;
  if (s.vy > 0) {
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      if (p.oneWay) continue;
      if (s.x + halfW <= p.x || s.x - halfW >= p.x + p.w) continue;
      if (py + box.h <= p.y && s.y + box.h > p.y) {
        s.y = p.y - box.h;
        s.vy = 0;
      }
    }
    return null;
  }

  let best = null;
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    if (p.oneWay && s.dropTicks > 0) continue;
    if (s.x + TUNING.footHalfWidth <= p.x || s.x - TUNING.footHalfWidth >= p.x + p.w) continue;
    const top = p.y + p.h;
    if (py >= top && s.y <= top && (best === null || top > best.y + best.h)) best = p;
  }
  if (best !== null) {
    landImpact = -s.vy;
    s.y = best.y + best.h;
    s.vy = 0;
  }
  return best;
}

/** Apply the result of `moveBody` to the grounded state. Returns true on a walk-off. */
function settleGround(state, stage, s, st, landed, wasGround, jumped) {
  if (landed !== null && landed.bounce) {
    s.onGround = false;
    s.groundId = null;
    s.vy = TUNING.bounceVel;
    s.jumpsLeft = st.maxJumps;
    s.lateJumpTicks = 0;
    emit(state, 'bounce', { slot: s.slot, x: s.x, y: s.y });
    return false;
  }
  if (landed !== null) {
    s.onGround = true;
    s.groundId = landed.id;
    if (!wasGround) {
      s.jumpsLeft = st.maxJumps;
      s.lateJumpTicks = 0;
      emit(state, 'land', { slot: s.slot, x: s.x, y: s.y, hard: landImpact > TUNING.hardLandSpeed });
    }
    return false;
  }
  s.onGround = false;
  s.groundId = null;
  if (wasGround && !jumped) {
    // Left the ground without jumping: the first jump is still available for the grace
    // window, and is spent when that window closes.
    s.lateJumpTicks = TUNING.lateJumpGrace;
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------
// melee
// ---------------------------------------------------------------------------------------

function eligible(t) {
  return !t.eliminated && t.respawnTicks === 0 && t.koPending === null && t.invulnTicks === 0;
}

function resolveMelee(state) {
  const slots = state.slots;
  let n = 0;
  for (let i = 0; i < slots.length; i++) {
    const a = slots[i];
    atkMove[i] = a.move === null ? 'forward' : a.move;
    atkKind[i] = a.attackKind === null ? 'unarmed' : a.attackKind;
    if (a.action !== 'attack_forward' && a.action !== 'attack_up' && a.action !== 'attack_down') continue;
    const boxes = FIGHTERS[a.fighterId].moves[a.move].hitboxes;
    for (let h = 0; h < boxes.length; h++) {
      const hb = boxes[h];
      if (a.actionTick < hb.from || a.actionTick >= hb.to) continue;
      const bx = a.facing > 0 ? a.x + hb.x : a.x - hb.x - hb.w;
      const by = a.y + hb.y;
      for (let j = 0; j < slots.length; j++) {
        const t = slots[j];
        if (t === a || !eligible(t)) continue;
        if (a.attackHits.indexOf(t.slot) >= 0) continue;
        const tb = FIGHTERS[t.fighterId].body;
        const cx = t.x + tb.cx;
        const cy = t.y + tb.cy;
        // The reference asks whether the target's hurtbox centre is inside the hitbox.
        if (cx <= bx || cx >= bx + hb.w || cy <= by || cy >= by + hb.h) continue;
        let dup = false;
        for (let k = 0; k < n; k++) {
          if (pairA[k] === i && pairT[k] === j) { dup = true; break; }
        }
        if (dup) continue;
        if (n === HIT_CAP) throw new Error('resolveMelee: hit pair buffer overflow');
        pairA[n] = i;
        pairT[n] = j;
        n++;
      }
    }
  }

  for (let k = 0; k < n; k++) {
    const ai = pairA[k];
    const a = slots[ai];
    const t = slots[pairT[k]];
    if (t.koPending !== null) continue;
    const move = FIGHTERS[a.fighterId].moves[atkMove[ai]];
    const kind = atkKind[ai];
    const item = kind === 'unarmed' ? null : ITEMS[kind];
    const tb = FIGHTERS[t.fighterId].body;
    hit.attacker = a.slot;
    hit.damage = move.damage * (item === null ? 1 : item.damageMult);
    hit.baseKb = move.baseKb;
    hit.kbScale = move.kbScale;
    hit.hitstun = move.hitstun;
    hit.hitstunMax = move.hitstunMax;
    hit.hitstop = move.hitstop;
    hit.hitstopBonus = item === null ? 0 : item.hitstopBonus;
    hit.kbMult = item === null ? 1 : item.kbMult;
    hit.heavy = item !== null && item.heavy;
    hit.angle = move.angle;
    hit.dirX = a.facing * cosDeg(move.angle) + 0;
    hit.dirY = sinDeg(move.angle);
    hit.source = 'melee';
    hit.x = t.x + tb.cx;
    hit.y = t.y + tb.cy;
    a.attackHits.push(t.slot);
    const stop = applyHit(state, t);
    if (stop > a.hitstopTicks) a.hitstopTicks = stop;
  }
}

/** Apply the scratch `hit` to `t`. Returns the hitstop length in ticks. */
function applyHit(state, t) {
  const f = FIGHTERS[t.fighterId];
  const st = f.stats;
  const damage = hit.damage * TUNING.damageScale;
  t.health -= damage;
  if (t.health < 0) t.health = 0;
  const pct = state.rules.startHealth - t.health;
  const kb = (hit.baseKb + pct * hit.kbScale + damage * TUNING.kbDmgScale) * hit.kbMult / st.weight;
  t.vx = hit.dirX * kb;
  t.vy = hit.dirY * kb;

  const stun = Math.min(hit.hitstunMax, Math.floor(kb * hit.hitstun));
  let stop = hit.hitstop + hit.hitstopBonus + Math.round(kb * TUNING.hitstopKbScale);
  if (stop < TUNING.hitstopMin) stop = TUNING.hitstopMin;
  else if (stop > TUNING.hitstopMax) stop = TUNING.hitstopMax;

  if (stun > 0) {
    t.hitstunTicks = stun;
    t.action = 'hitstun';
    t.actionTick = 0;
    t.actionTotal = stun;
  } else {
    t.actionTotal = 0;
  }
  t.actionStage = null;
  t.move = null;
  t.attackKind = null;
  t.onGround = false;
  t.groundId = null;
  if (t.jumpsLeft > st.maxJumps - 1) t.jumpsLeft = st.maxJumps - 1;
  t.lateJumpTicks = 0;
  t.dropTicks = 0;
  t.chargeTicks = 0;
  t.charge01 = 0;
  t.lastHitBy = hit.attacker;
  t.hitstopTicks = stop;

  emit(state, 'hit', {
    attacker: hit.attacker,
    target: t.slot,
    damage,
    kb,
    angle: hit.angle,
    dirX: hit.dirX,
    dirY: hit.dirY,
    heavy: hit.heavy,
    hitstopTicks: stop,
    source: hit.source,
    x: hit.x,
    y: hit.y,
  });
  if (t.health <= 0) t.koPending = 'health';
  return stop;
}

// ---------------------------------------------------------------------------------------
// projectiles
// ---------------------------------------------------------------------------------------

function updateProjectiles(state) {
  const slots = state.slots;
  const list = state.projectiles;
  let w = 0;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const src = p.kind === 'blaster' ? ITEMS.blaster.projectile : FIGHTERS[slots[p.owner].fighterId].projectile;
    p.vy -= src.gravity;
    p.x += p.vx;
    p.y += p.vy;
    p.life -= 1;
    let dead = false;
    if (p.life <= 0) {
      emit(state, 'projectile_expire', { projectileId: p.id, owner: p.owner, x: p.x, y: p.y });
      dead = true;
    } else {
      for (let j = 0; j < slots.length; j++) {
        const t = slots[j];
        if (t.slot === p.owner || !eligible(t)) continue;
        const b = FIGHTERS[t.fighterId].bodyVsProjectile;
        const cx = t.x + b.cx;
        const cy = t.y + b.cy;
        if (Math.abs(cx - p.x) >= p.r + b.w / 2 || Math.abs(cy - p.y) >= p.r + b.h / 2) continue;
        hit.attacker = p.owner;
        hit.damage = p.damage;
        hit.baseKb = src.baseKb;
        hit.kbScale = src.kbScale;
        hit.hitstun = src.hitstun;
        hit.hitstunMax = src.hitstunMax;
        hit.hitstop = src.hitstop;
        hit.hitstopBonus = 0;
        hit.kbMult = p.kb;
        hit.heavy = p.heavy;
        hit.angle = p.angle;
        hit.dirX = p.dirX;
        hit.dirY = p.dirY;
        hit.source = 'projectile';
        hit.x = cx;
        hit.y = cy;
        applyHit(state, t);
        emit(state, 'projectile_hit', { projectileId: p.id, owner: p.owner, target: t.slot, x: p.x, y: p.y });
        dead = true;
        break;
      }
    }
    if (!dead) list[w++] = p;
  }
  list.length = w;
}

// ---------------------------------------------------------------------------------------
// items
// ---------------------------------------------------------------------------------------

function updateItems(state, stage) {
  if (state.phase === 'fight') {
    state.itemTimer -= 1;
    if (state.itemTimer <= 0) spawnItem(state, stage);
  }
  const slots = state.slots;
  const list = state.items;
  let w = 0;
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    const def = ITEMS[it.kind];
    if (it.state === 'fuse') {
      it.vy -= def.gravity;
      if (it.vy < -def.maxFall) it.vy = -def.maxFall;
      const py = it.y;
      it.x += it.vx;
      it.y += it.vy;
      const p = landingPlatform(stage, it.x, py, it.y);
      if (p !== null) {
        it.y = p.y + p.h + def.size;
        it.vy = 0;
        it.vx *= def.groundFriction;
      }
      // Explode on impact with an enemy fighter for fast-paced play. The first ticks
      // after the throw are a grace window: without it a point-blank throw detonates
      // on the tick the bomb leaves the hand, before it has travelled anywhere.
      const moving = Math.abs(it.vy || 0) > 0.5;
      const sinceThrow = def.fuseTicks - it.fuseTicks;
      let impacted = false;
      if (moving && sinceThrow >= BOMB_IMPACT_GRACE_TICKS) {
        for (let j = 0; j < slots.length; j++) {
          const t = slots[j];
          if (t.eliminated || t.slot === it.owner) continue;
          const tb = FIGHTERS[t.fighterId].body;
          const dx = t.x + tb.cx - it.x;
          const dy = t.y + tb.cy - it.y;
          if (Math.hypot(dx, dy) < 30) { impacted = true; break; }
        }
      }
      if (impacted) { explode(state, it); continue; }
      it.fuseTicks -= 1;
      if (it.fuseTicks > 0) list[w++] = it;
      else explode(state, it);
      continue;
    }

    // A dropped item falls until it lands, then snaps to rest on the platform and
    // stays exactly where it is: no residual velocity, no re-falling, no jitter.
    // Only a still-falling item integrates; a resting item is left untouched.
    if (it.state !== 'rest') {
      it.vy -= ITEM_SPAWN.gravity;
      if (it.vy < -ITEM_SPAWN.maxFallSpeed) it.vy = -ITEM_SPAWN.maxFallSpeed;
      const py = it.y;
      it.y += it.vy;
      const p = landingPlatform(stage, it.x, py, it.y);
      if (p !== null) {
        it.y = p.y + p.h + def.size;
        it.vx = 0;
        it.vy = 0;
        it.state = 'rest';
      }
    } else {
      it.vx = 0;
      it.vy = 0;
    }
    it.age += 1;
    if (it.age > ITEM_SPAWN.lifetimeTicks || it.y < stage.blast.bottom) continue;

    let taken = false;
    for (let j = 0; j < slots.length; j++) {
      const s = slots[j];
      if (s.eliminated || s.respawnTicks > 0 || s.koPending !== null) continue;
      if (!def.pickupWhileHolding && s.heldItem !== null) continue;
      if (Math.abs(it.x - s.x) >= ITEM_PICKUP.halfWidth) continue;
      if (Math.abs(it.y - (s.y + ITEM_PICKUP.offsetY)) >= ITEM_PICKUP.halfHeight) continue;
      pickup(state, s, it, def);
      taken = true;
      break;
    }
    if (!taken) list[w++] = it;
  }
  list.length = w;
}

function landingPlatform(stage, x, py, y) {
  if (y > py) return null;
  const ps = stage.platforms;
  let best = null;
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    if (x + TUNING.footHalfWidth <= p.x || x - TUNING.footHalfWidth >= p.x + p.w) continue;
    const top = p.y + p.h;
    if (py >= top && y <= top && (best === null || top > best.y + best.h)) best = p;
  }
  return best;
}

function spawnItem(state, stage) {
  const xl = stage.size === 'xl';
  const range = xl ? ITEM_SPAWN.intervalXl : ITEM_SPAWN.intervalCompact;
  state.itemTimer = range[0] + Math.floor(nextRandom(state) * (range[1] - range[0] + 1));

  let onField = 0;
  for (let i = 0; i < state.items.length; i++) if (state.items[i].state !== 'fuse') onField++;
  if (onField >= (xl ? ITEM_SPAWN.maxOnFieldXl : ITEM_SPAWN.maxOnFieldCompact)) return;

  const ps = stage.platforms;
  const p = ps[Math.floor(nextRandom(state) * ps.length)];
  const table = ITEM_SPAWN.weights;
  let roll = nextRandom(state);
  let kind = table[table.length - 1].kind;
  for (let i = 0; i < table.length; i++) {
    if (roll < table[i].chance) {
      kind = table[i].kind;
      break;
    }
    roll -= table[i].chance;
  }
  const inset = Math.min(ITEM_SPAWN.edgeInset, p.w / 2);
  const x = p.x + inset + nextRandom(state) * (p.w - inset * 2);
  const y = Math.min(stage.blast.top - ITEM_SPAWN.topClearance, p.y + p.h + ITEM_SPAWN.dropHeight);
  const id = state.nextId++;
  state.items.push({ id, kind, owner: -1, x, y, vx: 0, vy: 0, state: 'fall', fuseTicks: 0, ammo: itemUses(kind), age: 0 });
  emit(state, 'spawn_item', { itemId: id, kind, x, y });
}

function pickup(state, s, it, def) {
  if (it.kind === 'heal') {
    const before = s.health;
    s.health += def.heal;
    if (s.health > state.rules.startHealth) s.health = state.rules.startHealth;
    emit(state, 'pickup', { slot: s.slot, itemId: it.id, kind: it.kind, amount: s.health - before, ammo: 0 });
    return;
  }
  if (it.kind === 'shield') {
    const before = s.health;
    s.health += def.overheal;
    const cap = state.rules.startHealth + 4 * def.overheal;
    if (s.health > cap) s.health = cap;
    emit(state, 'pickup', { slot: s.slot, itemId: it.id, kind: it.kind, amount: s.health - before, ammo: 0 });
    return;
  }
  s.heldItem = it.kind;
  s.itemAmmo = itemUses(it.kind);
  emit(state, 'pickup', { slot: s.slot, itemId: it.id, kind: it.kind, amount: 0, ammo: s.itemAmmo });
}

function boomboxBlast(state, s) {
  const b = ITEMS.boombox;
  const cx = s.x;
  const cy = s.y + 24;
  for (let i = 0; i < state.slots.length; i++) {
    const t = state.slots[i];
    if (t.slot === s.slot || t.eliminated || t.respawnTicks > 0 || t.koPending !== null) continue;
    const tb = FIGHTERS[t.fighterId].body;
    const dx = t.x + tb.cx - cx;
    const dy = t.y + tb.cy - cy;
    if (Math.hypot(dx, dy) > b.radius) continue;
    hit.attacker = s.slot;
    hit.damage = b.damage;
    hit.baseKb = TUNING.kbBase;
    hit.kbScale = TUNING.kbPctScale;
    hit.hitstun = 1.2;
    hit.hitstunMax = 30;
    hit.hitstop = 4;
    hit.hitstopBonus = 0;
    hit.kbMult = b.kb;
    hit.heavy = true;
    hit.angle = 60;
    hit.dirX = dx === 0 && dy === 0 ? 0 : dx / Math.max(1, Math.hypot(dx, dy));
    hit.dirY = dy === 0 ? 1 : dy / Math.max(1, Math.hypot(dx, dy));
    hit.source = 'explosion';
    hit.x = t.x + tb.cx;
    hit.y = t.y + tb.cy;
    applyHit(state, t);
  }
  emit(state, 'item_use', { slot: s.slot, kind: 'boombox' });
  emit(state, 'explosion', { itemId: -1, owner: s.slot, x: cx, y: cy, radius: b.radius });
  s.heldItem = null;
  s.itemAmmo = 0;
  emit(state, 'item_break', { slot: s.slot, kind: 'boombox', reason: 'used' });
}

function explode(state, bomb) {
  const b = ITEMS.bomb;
  const slots = state.slots;
  for (let j = 0; j < slots.length; j++) {
    const t = slots[j];
    if (!eligible(t)) continue;
    const tb = FIGHTERS[t.fighterId].body;
    const cx = t.x + tb.cx;
    const cy = t.y + tb.cy;
    const dx = cx - bomb.x;
    const dy = cy - bomb.y;
    if (dx * dx + dy * dy >= b.radius * b.radius) continue;
    const uy = dy + TUNING.explosionUpBias;
    const len = Math.sqrt(dx * dx + uy * uy);
    hit.attacker = bomb.owner;
    hit.damage = b.damage;
    hit.baseKb = TUNING.kbBase;
    hit.kbScale = TUNING.kbPctScale;
    hit.hitstun = b.hitstun;
    hit.hitstunMax = b.hitstunMax;
    hit.hitstop = b.hitstop;
    hit.hitstopBonus = 0;
    hit.kbMult = b.kb;
    hit.heavy = true;
    hit.angle = 0;
    hit.dirX = len > 0 ? dx / len : 0;
    hit.dirY = len > 0 ? uy / len : 1;
    hit.source = 'explosion';
    hit.x = cx;
    hit.y = cy;
    applyHit(state, t);
  }
  emit(state, 'explosion', { itemId: bomb.id, owner: bomb.owner, x: bomb.x, y: bomb.y, radius: b.radius });
}

// ---------------------------------------------------------------------------------------
// boundaries, stocks, match result
// ---------------------------------------------------------------------------------------

function resolveBoundaries(state, stage) {
  const b = stage.blast;
  for (let i = 0; i < state.slots.length; i++) {
    const s = state.slots[i];
    if (s.eliminated || s.respawnTicks > 0 || s.koPending !== null) continue;
    if (s.x < b.left || s.x > b.right || s.y < b.bottom || s.y > b.top) s.koPending = 'ringout';
  }
}

function updateYoink(state, stage) {
  if (state.yoinkTimer > 0) state.yoinkTimer -= 1;

  // Pick up loose tails on contact.
  for (const tail of state.yoinkTails) {
    if (tail.holder !== -1) continue;
    for (let i = 0; i < state.slots.length; i++) {
      const sl = state.slots[i];
      if (sl.eliminated || sl.respawnTicks > 0 || sl.koPending !== null) continue;
      if (Math.hypot(sl.x - tail.x, (sl.y + 24) - tail.y) < 24) {
        tail.holder = sl.slot;
        break;
      }
    }
  }

  // Score: each held tail ticks for its team.
  const perTick = YOINK_POINTS_PER_TAIL / TICK_HZ;
  for (const tail of state.yoinkTails) {
    if (tail.holder === -1) continue;
    const sl = state.slots.find((x) => x.slot === tail.holder);
    if (!sl || sl.eliminated) { tail.holder = -1; continue; }
    const team = sl.team;
    if (team === 'red') state.yoinkScores.red += perTick;
    else if (team === 'blue') state.yoinkScores.blue += perTick;
  }

  // Move held tails to holders.
  for (const tail of state.yoinkTails) {
    if (tail.holder === -1) continue;
    const sl = state.slots.find((x) => x.slot === tail.holder);
    if (sl) { tail.x = sl.x; tail.y = sl.y + 10; }
  }

  const win = state.yoinkScores.red >= YOINK_TARGET || state.yoinkScores.blue >= YOINK_TARGET || state.yoinkTimer <= 0;
  if (win) {
    state.phase = 'over';
    const redWins = state.yoinkScores.red >= state.yoinkScores.blue;
    const team = redWins ? 'red' : 'blue';
    state.winner = state.slots.find((x) => x.team === team)?.slot ?? null;
    state.draw = state.yoinkScores.red === state.yoinkScores.blue;
    emit(state, 'match_end', { winner: state.winner, draw: state.draw, team: state.draw ? null : team });
  }
}

function updateFinal2(state) {
  let alive = 0;
  for (let i = 0; i < state.slots.length; i++) if (!state.slots[i].eliminated) alive++;
  if (state.final2 < 0) {
    if (alive === 2 && state.slots.length > 2) {
      state.final2 = TUNING.final2Ticks;
      state.final2Shown = Math.ceil(state.final2 / TICK_HZ);
      emit(state, 'final2_start', { ticks: state.final2 });
    }
    return;
  }
  if (alive <= 1) return; // resolveStocks handles winner
  state.final2 -= 1;
  const n = Math.max(0, Math.ceil(state.final2 / TICK_HZ));
  if (n !== state.final2Shown) {
    state.final2Shown = n;
    emit(state, 'final2_countdown', { n });
  }
  if (state.final2 <= 0) {
    state.final2 = 0;
    // Winner: more stocks, then more health, then lower damage taken, else draw.
    let best = null;
    let tie = false;
    for (let i = 0; i < state.slots.length; i++) {
      const s = state.slots[i];
      if (s.eliminated) continue;
      if (!best) { best = s; continue; }
      if (s.stocks !== best.stocks) {
        if (s.stocks > best.stocks) { best = s; tie = false; }
      } else if (s.health !== best.health) {
        if (s.health > best.health) { best = s; tie = false; }
      } else if (s.damageTaken !== best.damageTaken) {
        if (s.damageTaken < best.damageTaken) { best = s; tie = false; }
      } else {
        tie = true;
      }
    }
    state.phase = 'over';
    if (!best || tie) {
      state.winner = null;
      state.draw = true;
      emit(state, 'match_end', { winner: null, draw: true, reason: 'timeout' });
    } else {
      state.winner = best.slot;
      state.draw = false;
      emit(state, 'match_end', { winner: best.slot, draw: false, reason: 'timeout' });
    }
  }
}

function tailDropPoint(stage, x, y) {
  // Where a dropped tail lands: clamped into the stage, resting on the highest
  // platform surface at or just below the KO point. A ring-out has no surface
  // under it, so the tail respawns at a spawn point instead of being lost past
  // the blast zone forever.
  const b = stage.blast;
  const cx = Math.max(b.left + 40, Math.min(b.right - 40, x));
  let best = null;
  const ps = stage.platforms;
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    if (cx + 10 <= p.x || cx - 10 >= p.x + p.w) continue;
    const top = p.y + p.h;
    if (top > y + 30) continue; // only surfaces at or below the drop point
    if (best === null || top > best) best = top;
  }
  if (best !== null) return { x: cx, y: best + 12 };
  const spawns = stage.yoinkSpawns && stage.yoinkSpawns.length ? stage.yoinkSpawns : stage.spawns;
  const sp = spawns[0];
  return { x: sp.x, y: sp.y + 12 };
}

function resolveStocks(state, stage) {
  let any = false;
  for (let i = 0; i < state.slots.length; i++) {
    if (state.slots[i].koPending !== null) { any = true; break; }
  }
  if (!any) return;

  for (let i = 0; i < state.slots.length; i++) {
    const s = state.slots[i];
    if (s.koPending === null) continue;
    const cause = s.koPending;
    s.koPending = null;
    const yoink = state.mode === 'yoink';
    if (yoink) {
      // Unlimited stocks: a KO costs the held tails, never a life. The tails drop
      // at a reachable point so the chase can continue.
      for (const t of state.yoinkTails) {
        if (t.holder === s.slot) {
          const drop = tailDropPoint(stage, s.x, s.y);
          t.holder = -1;
          t.x = drop.x;
          t.y = drop.y;
        }
      }
    } else {
      s.stocks -= 1;
    }
    const speed = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
    emit(state, 'ko', {
      slot: s.slot,
      cause,
      x: s.x,
      y: s.y,
      dirX: speed > 0 ? s.vx / speed : 0,
      dirY: speed > 0 ? s.vy / speed : 0,
    });
    if (!yoink) emit(state, 'stock_lost', { slot: s.slot, stocks: s.stocks < 0 ? 0 : s.stocks });
    if (s.heldItem !== null) {
      emit(state, 'item_break', { slot: s.slot, kind: s.heldItem, reason: 'ko' });
      s.heldItem = null;
      s.itemAmmo = 0;
    }
    s.chargeTicks = 0;
    s.charge01 = 0;
    s.hitstunTicks = 0;
    s.hitstopTicks = 0;
    s.actionTick = 0;
    s.actionTotal = 0;
    s.actionStage = null;
    s.move = null;
    s.attackKind = null;
    s.aim = 'f';
    s.vx = 0;
    s.vy = 0;
    s.onGround = false;
    s.groundId = null;
    s.dropTicks = 0;
    s.lateJumpTicks = 0;
    s.jumpBufferTicks = 0;
    s.attackBufferTicks = 0;
    s.dashTicks = 0;
    s.dashCooldown = 0;
    s.dashDir = 0;
    s.tapDir = 0;
    s.tapNeutralTicks = 0;
    s.ledgeGrab = null;
    if (!yoink && s.stocks <= 0) {
      s.stocks = 0;
      s.eliminated = true;
      s.spectator = true;
      s.respawnTicks = 0;
      s.action = 'out';
      emit(state, 'eliminated', { slot: s.slot });
    } else if (TUNING.respawnDelayTicks > 0) {
      s.action = 'respawn';
      s.respawnTicks = TUNING.respawnDelayTicks;
    } else {
      respawn(state, stage, s);
    }
  }

  let alive = 0;
  let last = null;
  for (let i = 0; i < state.slots.length; i++) {
    const s = state.slots[i];
    if (!s.eliminated) {
      alive += 1;
      last = s;
    }
  }
  if (alive === 0) {
    state.phase = 'over';
    state.winner = null;
    state.draw = true;
    emit(state, 'match_end', { winner: null, draw: true });
  } else if (alive === 1 && state.slots.length > 1) {
    state.phase = 'over';
    state.winner = last.slot;
    state.draw = false;
    emit(state, 'match_end', { winner: last.slot, draw: false });
  }
}

function respawn(state, stage, s) {
  const spawn = stage.spawns[s.slot % stage.spawns.length];
  const f = FIGHTERS[s.fighterId];
  s.x = spawn.x;
  s.y = spawn.y;
  s.vx = 0;
  s.vy = 0;
  s.facing = spawn.x < (stage.blast.left + stage.blast.right) / 2 ? 1 : -1;
  s.health = state.rules.startHealth;
  s.invulnTicks = TUNING.respawnInvulnTicks;
  s.action = 'respawn';
  s.actionTick = 0;
  s.actionTotal = TUNING.respawnHoverTicks;
  s.jumpsLeft = f.stats.maxJumps;
  s.lateJumpTicks = 0;
  s.dropTicks = 0;
  s.jumpBufferTicks = 0;
  s.attackBufferTicks = 0;
  s.dashTicks = 0;
  s.dashCooldown = 0;
  s.dashDir = 0;
  s.tapDir = 0;
  s.tapNeutralTicks = 0;
  s.ledgeGrab = null;
  s.onGround = false;
  s.groundId = null;
  emit(state, 'respawn', { slot: s.slot, x: s.x, y: s.y });
}
