// src/sim/data/items.js
// Item tuning, transcribed from the design reference Brawl_Arena_Online.html
// (`upd()` pickup and use branches, `step()` item spawn/fall/expiry, bomb physics, and the
// `H_.item` / `H_.proj` / `H_.bomb` handlers in the same file).
//
// Plane: x right, y up, reference pixels. Offsets are relative to the holder's feet with the
// holder facing right. `size` is a radius in px, and `weight` is the item's spawn chance.
//
// Damage values are the reference's base values: the damage applied is
// `damage * TUNING.damageScale`, and for the bat and hammer the wielder's
// `stats.damageScale` applies as well because those swings reuse the fighter's melee move.
//
// Pure data: no functions, no imports, no randomness.

export const ITEMS = {
  // ref upd(): `if (it.t == 'heal') { f.dmg = Math.max(0, f.dmg - 30) }` - always pickable,
  // even while holding another item, and consumed by the pickup itself.
  heal: {
    id: 'heal',
    name: 'Heal',
    glyph: '❤️',
    kind: 'consumable',
    size: 14, // TUNED: the reference draws a ~26 px glyph and tests a 56 x 68 pickup box
    weight: 0.28, // ref step(): `r < .28 ? 'heal'`
    heal: 30, // percentage points restored, clamped at full health
    uses: 1,
    pickupWhileHolding: true,
  },

  // Boom box: a held item that detonates a shockwave around the wielder.
  boombox: {
    id: 'boombox',
    name: 'Boom Box',
    glyph: '??',
    kind: 'aoe',
    size: 16,
    weight: 0.12,
    uses: 1,
    radius: 130,
    damage: 8,
    kb: 1.6,
    cooldown: 0,
    pickupWhileHolding: false,
  },

  // ref upd(): bat swing is `f.bat = 1`, `f.use = 6`, `f.cd = 22`
  bat: {
    id: 'bat',
    name: 'Bat',
    glyph: '🏏',
    kind: 'melee',
    size: 16, // TUNED: longest of the melee pickups, matching its drawn length
    weight: 0.18, // ref step(): `r < .46 ? 'bat'` -> 0.46 - 0.28
    uses: 6,
    damageMult: 2, // ref hits(): `bm = a.bat ? 2 : 1`
    kbMult: 1.5, // ref hits(): `m = a.bat ? 1.5 : 1`
    heavy: false,
    cooldown: 22, // ref upd(): `f.cd = 22`
    hitstopBonus: 2, // TUNED: two ticks over the unarmed move so the heavier swing reads heavier
    pickupWhileHolding: false,
  },

  // ref upd(): hammer swing is `f.bat = 2`, `f.use = 3`, `f.cd = 42`
  hammer: {
    id: 'hammer',
    name: 'Hammer',
    glyph: '🔨',
    kind: 'melee',
    size: 18, // TUNED: the biggest pickup, matching its drawn head
    weight: 0.18, // ref step(): `r < .82 ? 'hammer'` -> 0.82 - 0.64
    uses: 3,
    damageMult: 2.6, // ref hits(): `bm = a.bat == 2 ? 2.6 : 1`
    kbMult: 2.1, // ref hits(): `m = a.bat == 2 ? 2.1 : 1`
    heavy: true,
    cooldown: 42, // ref upd(): `f.cd = 42`
    hitstopBonus: 6, // TUNED: the heaviest hit in the game gets the longest freeze
    pickupWhileHolding: false,
  },

  // ref upd(): `f.item == 'gun'` fires on the HELD attack button every `f.cd = 11` ticks and
  // the magazine is `f.use = 14`.
  blaster: {
    id: 'blaster',
    name: 'Blaster',
    glyph: '🔫',
    refId: 'gun', // the reference calls this item 'gun'
    kind: 'ranged',
    size: 14, // TUNED: matches the drawn barrel length
    weight: 0.18, // ref step(): the remaining 0.18 of the roll
    magazine: 14,
    uses: 14, // same value as magazine, under the name the other pickups use
    fireIntervalTicks: 11,
    heldFire: true, // fires while attack is held, not on the press edge
    pickupWhileHolding: false,
    projectile: {
      speed: 12, // ref upd(): `vx: f.face * 12`
      life: 45, // ref: `life: 45`
      size: 5, // ref: `r: 5`
      damage: 3, // ref: `dm: 3`
      angle: 21.8, // ref step(): projectile launch vector (sign(vx), +0.4)
      kb: 0.35, // ref: `kb: .35`
      baseKb: 4,
      kbScale: 0.13,
      hitstun: 1.8,
      hitstunMax: 40,
      hitstop: 2, // TUNED: rapid fire must not stall the world; smallest readable freeze
      offsetX: 26, // ref: `x: f.x + f.face * 26`
      offsetY: 24, // ref: `y: f.y - 24`
      gravity: 0,
      color: '#7df9ff', // ref: `c: '#7df9ff'`
    },
  },

  // ref upd() throw plus step() bomb physics. The reference's generic branch sets `f.use = 6`
  // for anything that is not the hammer or the gun, but the bomb branch clears the item on
  // the throw, so a bomb is thrown exactly once.
  bomb: {
    id: 'bomb',
    name: 'Bomb',
    glyph: '💣',
    kind: 'thrown',
    size: 12, // TUNED: the reference draws the bomb as a 10 px radius circle
    weight: 0.18, // ref step(): `r < .64 ? 'bomb'` -> 0.64 - 0.46
    uses: 1,
    fuseTicks: 60, // TUNED: shorter fuse for fast-paced play
    radius: 95, // ref: `Math.hypot(...) < 95` around the target's hurtbox centre
    damage: 12, // ref: `hit(v, 12, ...)`
    kb: 1.3, // ref: `hit(v, 12, ..., 1.3)`
    throwSpeedX: 5, // TUNED: slightly shorter throw for control
    throwSpeedY: 5, // TUNED: a touch more airtime to place it
    inheritVx: 0.3,
    offsetY: 30, // ref: `y: f.y - 30`
    cooldown: 20, // ref: `f.cd = 20`
    gravity: 0.4, // ref step(): `b.vy += .4`
    maxFall: 13, // TUNED: the reference gives bombs no terminal speed; reuse the fighter cap
    groundFriction: 0.8, // ref step(): `b.vx *= .8` on landing
    hitstun: 1.8,
    hitstunMax: 40,
    hitstop: 8, // TUNED: an explosion is the biggest simultaneous hit; long enough to read
    hitsOwner: true, // ref step(): the blast loop has no owner check, so the thrower can be hit
    pickupWhileHolding: false,
  },
};

// ref upd(): `Math.abs(it.x - f.x) < 28 && Math.abs(it.y - f.y + 16) < 34`, i.e. the item's
// centre is compared with a point 16 above the fighter's feet.
export const ITEM_PICKUP = {
  halfWidth: 28,
  halfHeight: 34,
  offsetY: 16,
  requiresEmptyHand: true, // ref: anything but the heal needs `!f.item`
  resolveOnce: true, // ref: the item leaves the field the moment one fighter takes it
};

// ref step(): `itT = (S.big ? 160 : 300) + Math.random() * (S.big ? 160 : 300)`, first spawn
// at `itT = 200`, and `IT.length < (S.big ? 6 : 3)`.
export const ITEM_SPAWN = {
  initialDelay: 200,
  intervalCompact: [300, 600], // ticks, uniform
  intervalXl: [160, 320],
  maxOnFieldCompact: 3,
  maxOnFieldXl: 6,
  // ref step(): `r < .28 ? 'heal' : r < .46 ? 'bat' : r < .64 ? 'bomb' : r < .82 ? 'hammer' : 'gun'`
  weights: [
    { kind: 'heal', chance: 0.24 },
    { kind: 'bat', chance: 0.16 },
    { kind: 'bomb', chance: 0.16 },
    { kind: 'hammer', chance: 0.16 },
    { kind: 'blaster', chance: 0.16 },
    { kind: 'boombox', chance: 0.12 },
  ],
  // ref step(): `x: pp[0] + 20 + Math.random() * (pp[2] - 40)` over a random platform, and
  // `y: Math.max(S.bz[1] + 40, pp[1] - 300)` -> 300 above it, clamped under the top blast line.
  dropHeight: 300,
  edgeInset: 20,
  topClearance: 40,
  gravity: 0.3, // ref step(): `it.vy = Math.min(it.vy + .3, 6)`
  maxFallSpeed: 6,
  lifetimeTicks: 1500, // ref step(): `++it.age < 1500`
};

export const ITEM_IDS = ['heal', 'bat', 'hammer', 'blaster', 'bomb'];
