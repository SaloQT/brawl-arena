// src/sim/data/tuning.js
// Global simulation tuning, transcribed from the design reference Brawl_Arena_Online.html
// (`upd()`, `hit()`, `ko()`, `step()`, `ground()` and the spawn/item code in the same file).
//
// Units: ticks at 60 Hz and reference pixels. y is up; speeds are px per tick and
// accelerations are px per tick squared, exactly as the reference steps them.
//
// The flat names below are canonical - `src/sim` reads them directly. The grouped objects at
// the bottom (`knockback`, `hitstop`, `fastFall`, `itemSpawnInterval`) restate the same
// numbers under the contract's names; they are mirrors, not second sources.
//
// Pure data: no functions, no imports, no randomness.

export const TUNING = {
  // ---- match rules ----
  stocks: 3, // ref mk(): `st: 3`
  startHealth: 100, // ref: `dmg: 0`, knocked out at `v.dmg >= 100`
  respawnInvulnTicks: 150, // ref ko()/restart(): `inv: 150`
  matchStartInvulnTicks: 120, // ref mk(): `inv: 120`
  respawnDelayTicks: 0, // ref ko(): the fighter is back on the spawn point the same tick
  respawnHoverTicks: 120, // TUNED: hover shielded above the stage for 2s before dropping
  bounceVel: 18, // TUNED: spring board launch speed
  countdownTicks: 180, // TUNED: three-second 3,2,1 countdown before the fight
  final2Ticks: 60 * 60, // 60s countdown once only 2 fighters remain
  maxPlayers: 8, // ref: `others.length >= 8` -> room full

  // ---- movement ----
  gravity: 0.5, // ref upd(): `f.vy = Math.min(f.vy + .5, 13)`
  maxFallSpeed: 13, // ref: the same clamp
  groundFriction: 0.8, // ref upd(): `f.vx *= f.g ? .8 : .97`
  airFriction: 0.97,
  maxJumps: 2, // ref: `f.jumps < 2`
  jumpBufferTicks: 6, // TUNED: 100 ms, so a jump pressed just before landing still fires
  jumpBuffer: 6, // same value under the contract's name
  lateJumpGrace: 6, // TUNED: 100 ms after walking off a ledge the first jump still counts as
  //                 the ground jump, so it can never grant an extra aerial jump
  attackBufferTicks: 6, // TUNED: matches the jump buffer, so attack inputs stay responsive
  fastFallAccel: 0.35, // ref upd(): `if (i.d && !f.g && f.vy > 0) f.vy += .35`
  fastFallSpeed: 13, // ref has no separate cap; the shared terminal speed applies
  dropThroughTicks: 12, // ref upd(): `f.drop = 12`
  dropThrough: 12, // same value under the contract's name
  footHalfWidth: 8, // ref ground(): a fighter still stands 8 px past either end of a platform
  hardLandSpeed: 5, // ref upd(): `!was && f.vy > 5` -> landing dust and squash
  dashSpeed: 9.5,
  dashTicks: 8,
  dashCooldown: 28,
  dashTapWindow: 12,
  ledgeGrabRangeX: 20,
  ledgeGrabRangeY: 24,
  ledgeHoldTicks: 20,
  ledgeClimbTicks: 8,

  // ---- combat ----
  damageScale: 1.4, // ref hit(): `dmg *= 1.4` on every damage instance
  kbBase: 4, // ref hit(): `(4 + v.dmg * .13 + dmg * .3) * m / v.T.w`
  kbPctScale: 0.13, // knockback gained per point of the target's accumulated damage
  kbDmgScale: 0.3, // knockback gained per point of the hit's own damage
  hitstunMax: 40, // ref hit(): `Math.min(40, kb * 1.8 | 0)`
  hitstunKbScale: 1.8,
  hitstopMin: 2, // TUNED: no hit freezes for less than two ticks or it does not read
  hitstopMax: 12, // TUNED: caps the freeze so a multi-hit scramble cannot stall the world
  hitstopKbScale: 0.3, // TUNED: impact scaling, mirroring the reference's `kb * .7` shake
  chargeMoveScale: 0.45, // ref upd(): accel scale while charging
  // ref hits(): melee tests the target's hurtbox centre against a 72 x 76 region
  meleeHitHalfW: 36,
  meleeHitHalfH: 38,
  // ref step(): a projectile of radius r hits when |dx| < r + 16 and |dy| < r + 26
  projectileBodyHalfW: 16,
  projectileBodyHalfH: 26,
  hitOncePerAttack: true, // ref hits(): `v.hb[id]` remembers every attack id already landed

  // ---- rule flags, from ref upd()/hit()/hits()/step() ----
  accelerateWhileAttacking: false, // ref upd(): `if (f.at <= 0 && dir)` - no steering mid-swing
  invulnBlocksHits: true, // ref hit(): `if (v.inv > 0) return`
  hitCancelsAttack: true, // ref hit(): `v.at = 0`
  hitUngrounds: true, // ref hit(): `v.g = 0` - a hit always launches, even on the ground
  stunBlocksActions: true, // ref upd(): the whole move/jump/charge block is skipped while stunned
  stunResetsCharge: true, // ref upd(): `if (f.stun > 0) { f.stun--; f.ch = 0 }`
  projectileHitsOwner: false, // ref step(): `v.key !== p.o`
  chargeNeedsIdle: true, // ref upd(): `f.sc <= 0 && f.at <= 0`
  attackNeedsCooldown: true, // ref upd(): `f.cd <= 0`
  // The reference relied on the cooldown being longer than the 16-tick action, so it never
  // checked whether the swing had finished. With the weight-class timings that no longer
  // holds (Bruno's forward action is 34 ticks and the bat's cooldown is 22), so a new attack
  // must also require the current action to have ended.
  attackNeedsActionEnd: true,
  itemSwingUsesMoveTiming: true, // ref upd(): bat/hammer swings reuse `f.at = 16` and the aims
  landingNeedsFalling: true, // ref upd(): `f.vy >= 0 && !f.drop`
  dropThroughNeedsGround: true, // ref upd(): `if (i.d && f.g) f.drop = 12`

  // ---- items ----
  itemFirstSpawnTicks: 200, // ref: `itT = 200`
  itemSpawnIntervalMin: 160, // ref step(): XL range `(S.big ? 160 : 300) + rand * (S.big ? 160 : 300)`
  itemSpawnIntervalMax: 320,
  itemSpawnIntervalCompactMin: 300, // the same expression for a compact arena
  itemSpawnIntervalCompactMax: 600,
  itemMaxCompact: 3, // ref step(): `IT.length < (S.big ? 6 : 3)`
  itemMaxXL: 6,
  itemLifetimeTicks: 1500, // ref step(): `++it.age < 1500`
  itemGravity: 0.3, // ref step(): `it.vy = Math.min(it.vy + .3, 6)`
  itemMaxFall: 6,
  itemSpawnHeight: 300, // ref step(): `pp[1] - 300`
  itemSpawnEdgeInset: 20, // ref step(): `pp[0] + 20 + rand * (pp[2] - 40)`
  itemSpawnTopClearance: 40, // ref step(): `Math.max(S.bz[1] + 40, ...)`
  itemPickupHalfW: 28, // ref upd(): `Math.abs(it.x - f.x) < 28`
  itemPickupHalfH: 34, // ref upd(): `Math.abs(it.y - f.y + 16) < 34`
  itemPickupOffsetY: 16,
  explosionUpBias: 20, // ref step(): `hit(v, 12, v.x - b.x, v.y - 24 - b.y - 20, 1.3)`

  // ---- grouped mirrors of the flat names above ----
  knockback: { base: 4, pctScale: 0.13, dmgScale: 0.3, stunPerKb: 1.8, maxStun: 40 },
  hitstop: { minTicks: 2, maxTicks: 12, kbScale: 0.3 },
  fastFall: { accel: 0.35, maxSpeed: 13 },
  itemSpawnInterval: { first: 200, compact: [300, 600], xl: [160, 320] },
};


