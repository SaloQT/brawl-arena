// Reference numbers extracted from Brawl_Arena_Online.html (the playable design reference).
// This file is test-only: it is an oracle for "does the shipped simulation move and hit like
// the prototype", not shipped code. Every constant carries the reference line it came from.
//
// Reference coordinates are canvas-style: x right, y DOWN, 60 ticks per second (the prototype
// steps at a fixed 16.67 ms). The shipped simulation uses y UP, so tests compare magnitudes and
// durations, never absolute coordinates.

/** Fighter tuning, reference line 62 (`const TY=[...]`). */
export const REF_FIGHTERS = {
  blaze: { sp: 3.4, jp: 11, w: 1.0, d: 1.0 },
  bruno: { sp: 2.8, jp: 10, w: 1.3, d: 1.3 },
  zip: { sp: 4.2, jp: 12, w: 0.8, d: 0.8 },
  mystic: { sp: 3.2, jp: 11, w: 0.9, d: 0.9 },
};

/** Movement integration constants, reference `upd()` (lines ~110-140). */
export const REF_MOVE = {
  // ref upd(): `f.vx += dir * (f.g ? .8 : .35) * (f.ch > 0 ? .45 : 1)`
  groundAccel: 0.8, // px/tick^2 while standing on a platform
  airAccel: 0.35, // px/tick^2 while airborne
  chargeAccelMul: 0.45, // movement is slowed while the special is held
  // ref upd(): `f.vx *= f.g ? .8 : .97` — the prototype brakes hard on the ground and keeps
  // momentum in the air, which is why its steady ground speed (3.2 px/tick for every fighter)
  // is below the sp*2.2 clamp that only air acceleration can reach.
  groundFriction: 0.8, // per tick, applied after acceleration
  airFriction: 0.97, // per tick
  steadyGroundSpeed: 3.2, // closed form of v = (v + 0.8) * 0.8
  maxSpeedMul: 2.2, // maxRun = sp * 2.2
  gravity: 0.5, // px/tick^2
  terminalVy: 13, // px/tick
  doubleJumpMul: 0.9, // air jump velocity = jp * 0.9
  maxAirJumps: 2, // `jumps` counter: ground jump -> 1, air jump -> 2
  fastFall: 0.35, // extra downward velocity per tick while holding down and already falling
  dropThroughTicks: 12, // `f.drop` timer set while holding down on the ground
  platformEdgePad: 8, // ground() accepts x within [x-8, x+w+8]
};

/** Attack timing, reference `upd()` + `hits()`. */
export const REF_ATTACK = {
  totalTicks: 16, // `f.at = 16` on the press tick, decremented at the end of every tick
  activeAtMin: 5, // active while at > 5
  activeAtMax: 12, // and at < 12
  cooldown: 22, // `f.cd` for bare/bat swings
  hammerCooldown: 42, // `f.cd` for hammer swings
  // Tick offsets relative to the press tick (press tick = 0). `at` is 16 during the press tick,
  // so the first active tick is offset 4 and the last is offset 9.
  firstActiveOffset: 4,
  lastActiveOffset: 9,
  startupTicks: 4,
  activeTicks: 6,
  // Hit volumes: centre offset from the attacker and half extents.
  hitbox: {
    f: { dx: 30, dy: -24, hx: 36, hy: 38 },
    u: { dx: 0, dy: -62, hx: 36, hy: 38 },
    d: { dx: 0, dy: 8, hx: 36, hy: 38 },
  },
  // Damage before the global 1.4 multiplier and the item multiplier.
  damage: { f: 6, u: 5, d: 7 },
  // Launch direction (not normalised) per aim.
  dir: { f: [1, -0.55], u: [0.15, -1], d: [1, -0.35] },
  itemDamageMul: { none: 1, bat: 2, hammer: 2.6 },
  itemKnockMul: { none: 1, bat: 1.5, hammer: 2.1 },
};

/** Special / charge, reference `upd()` special block. */
export const REF_SPECIAL = {
  maxChargeTicks: 60, // `f.ch = Math.min(60, ...)`
  readyAt: 60, // charge-ready cue fires at ch == 60
  minChargeForPower: 8, // `p = f.ch >= 8 ? f.ch / 60 : 0`
  cooldown: 40, // `f.sc = 40`
  baseSpeed: 5.5,
  mysticSpeed: 7,
  chargeSpeedAdd: 3,
  baseRadius: 7,
  mysticRadius: 11,
  chargeRadiusAdd: 12,
  baseDamage: 4, // multiplied by fighter `d`
  chargeDamageMul: 1.7, // damage = 4 * d * (1 + p * 1.7)
  baseKnock: 0.7,
  chargeKnockAdd: 0.9,
  life: 80, // ticks
  spawnDx: 20,
  spawnDy: -26,
};

/** Blaster (reference item key `gun`). */
export const REF_BLASTER = {
  speed: 12,
  radius: 5,
  damage: 3,
  knock: 0.35,
  life: 45,
  magazine: 14,
  cooldown: 11,
};

/** Bomb. */
export const REF_BOMB = {
  throwVx: 5,
  throwVy: -4,
  inherits: 0.3, // fraction of the thrower's vx
  gravity: 0.4,
  fuse: 60,
  blastRadius: 95,
  damage: 12,
  knockMul: 1.3,
  throwCooldown: 20,
};

/** Items and pickups, reference `upd()` pickup loop and `step()` spawn block. */
export const REF_ITEMS = {
  heal: 30, // percentage points restored
  batSwings: 6,
  hammerSwings: 3,
  pickupHalfW: 28, // |it.x - f.x| < 28
  pickupHalfH: 34, // |it.y - f.y + 16| < 34
  pickupDy: 16,
  maxOnField: { compact: 3, xl: 6 },
  spawnInterval: { first: 200, compact: [300, 600], xl: [160, 320] },
  spawnDropHeight: 300,
  gravity: 0.3,
  terminalVy: 6,
  despawnAge: 1500,
  kinds: ['heal', 'bat', 'bomb', 'hammer', 'gun'],
};

/** Damage / knockback / KO, reference `hit()` and `ko()`. */
export const REF_HIT = {
  damageMul: 1.4, // every hit's damage is scaled by 1.4 before it is applied
  kbBase: 4,
  kbDamageTaken: 0.13, // per point of damage already taken
  kbDamageDealt: 0.3, // per point of the hit's own damage
  stunPerKb: 1.8,
  stunMax: 40,
  koAtDamage: 100, // health 0% == damage 100
};

/** Stocks, health, respawn. */
export const REF_RULES = {
  stocks: 3,
  startHealth: 100,
  respawnInvuln: 150, // ticks after a KO (`inv: 150`)
  spawnInvuln: 120, // ticks at match start (`inv: 120`)
  restartInvuln: 150,
};

/** Default blast zones for compact stages, reference line 71 (`s.bz = s.bz || [-150,-260,1110,720]`). */
export const REF_COMPACT_BLAST = [-150, -260, 1110, 720];

/**
 * The reference's `STG` table (lines 63-70), verbatim: platforms as `[x, yTop, width, groundBody?]`
 * in y-down pixels, `spawn` as `[xMin, xMax, y]` (the spawn range and its feet height), `blast` as
 * `[left, top, right, bottom]` in y-down pixels, `view` as `[x, y, w, h]` in y-down pixels.
 * A ground body is the first entry of every stage plus every entry flagged `1`.
 */
export const REF_STAGES = {
  plains: {
    spawn: [260, 700, 40],
    blast: [-150, -260, 1110, 720],
    platforms: [[230, 400, 500], [290, 300, 120], [550, 300, 120], [420, 200, 120]],
  },
  towers: {
    spawn: [260, 700, 40],
    blast: [-150, -260, 1110, 720],
    platforms: [[300, 420, 360], [130, 320, 120], [710, 320, 120], [390, 270, 180], [420, 150, 120]],
  },
  isles: {
    spawn: [260, 700, 40],
    blast: [-150, -260, 1110, 720],
    platforms: [[110, 410, 200], [650, 410, 200], [380, 330, 200], [210, 220, 110], [640, 220, 110], [430, 130, 100]],
  },
  citadel: {
    xl: true,
    spawn: [620, 1180, 760],
    blast: [-250, -350, 2050, 1350],
    view: [0, 0, 1800, 1100],
    minZoom: 0.55,
    platforms: [
      [500, 900, 800, 1], [60, 760, 280, 1], [1460, 760, 280, 1], [380, 700, 180], [1240, 700, 180],
      [720, 640, 360], [200, 520, 200], [1400, 520, 200], [520, 440, 200], [1080, 440, 200],
      [780, 330, 240], [350, 250, 180], [1270, 250, 180], [800, 150, 200],
    ],
  },
  neon: {
    xl: true,
    spawn: [1040, 1280, 600],
    blast: [-250, -350, 2250, 1250],
    view: [0, 0, 2000, 1000],
    minZoom: 0.55,
    platforms: [
      [1000, 780, 320, 1], [100, 760, 300, 1], [560, 700, 260, 1], [1500, 720, 300, 1], [420, 560, 140],
      [760, 500, 200], [1210, 540, 180], [1640, 540, 140], [250, 380, 180], [600, 330, 160],
      [980, 300, 240], [1380, 340, 160], [1700, 380, 180], [820, 150, 160],
    ],
  },
  crystal: {
    xl: true,
    spawn: [550, 1150, 860],
    blast: [-250, -350, 1950, 1450],
    view: [0, 0, 1700, 1200],
    minZoom: 0.55,
    platforms: [
      [450, 1000, 800, 1], [100, 880, 260, 1], [1340, 880, 260, 1], [390, 790, 150], [775, 760, 150],
      [1160, 790, 150], [150, 650, 180], [560, 620, 160], [980, 620, 160], [1370, 650, 180],
      [330, 500, 200], [750, 470, 200], [1170, 500, 200], [100, 360, 160], [620, 330, 140],
      [1000, 330, 140], [1440, 360, 160], [700, 210, 300, 1], [300, 200, 140], [1260, 200, 140],
    ],
  },
  forge: {
    xl: true,
    spawn: [950, 1250, 700],
    blast: [-250, -350, 2450, 1350],
    view: [0, 0, 2200, 1100],
    minZoom: 0.5,
    platforms: [
      [850, 800, 500, 1], [150, 860, 500, 1], [1550, 860, 500, 1], [60, 680, 200], [1940, 680, 200],
      [420, 640, 220], [1560, 640, 220], [900, 620, 400], [250, 480, 200], [880, 440, 440, 1],
      [1750, 480, 200], [560, 330, 200], [1440, 330, 200], [1000, 230, 200],
    ],
  },
};

/**
 * Independent re-integration of the prototype's per-tick movement for one fighter standing on a
 * single flat platform. Used as the oracle for movement timings. Reference y is DOWN, so `vy`
 * is negative while rising; the returned heights are converted to UP-positive distances.
 *
 * @param {{sp:number,jp:number}} fighter reference fighter row
 * @param {{platforms:Array<[number,number,number]>, startX:number, startY:number}} stage
 *   platforms as [x, yTop, width] in reference coordinates
 */
export function refMover(fighter, stage) {
  const M = REF_MOVE;
  const f = {
    x: stage.startX,
    y: stage.startY,
    vx: 0,
    vy: 0,
    g: 1,
    jumps: 0,
    drop: 0,
    face: 1,
    ch: 0,
    at: 0,
  };
  const ground = (x, py, y) => {
    for (const p of stage.platforms) {
      if (x > p[0] - M.platformEdgePad && x < p[0] + p[2] + M.platformEdgePad && py <= p[1] && y >= p[1]) {
        return p[1];
      }
    }
    return null;
  };
  return {
    state: f,
    /** @param {{l?:boolean,r?:boolean,u?:boolean,d?:boolean}} i */
    tick(i) {
      if (f.drop > 0) f.drop--;
      const dir = (i.r ? 1 : 0) - (i.l ? 1 : 0);
      if (f.at <= 0 && dir) {
        f.vx += dir * (f.g ? M.groundAccel : M.airAccel) * (f.ch > 0 ? M.chargeAccelMul : 1);
        f.face = dir;
      }
      f.vx *= f.g ? M.groundFriction : M.airFriction;
      const mx = fighter.sp * M.maxSpeedMul;
      f.vx = Math.max(-mx, Math.min(mx, f.vx));
      if (i.u) {
        if (f.g) {
          f.vy = -fighter.jp;
          f.g = 0;
          f.jumps = 1;
        } else if (f.jumps < M.maxAirJumps) {
          f.vy = -fighter.jp * M.doubleJumpMul;
          f.jumps = 2;
        }
      }
      if (i.d && f.g) f.drop = M.dropThroughTicks;
      if (i.d && !f.g && f.vy > 0) f.vy += M.fastFall;
      if (i.b && f.at <= 0) f.ch = Math.min(REF_SPECIAL.maxChargeTicks, f.ch + 1);
      else if (f.ch > 0 && !i.b) f.ch = 0;
      if (f.at > 0) f.at--;
      f.vy = Math.min(f.vy + M.gravity, M.terminalVy);
      f.x += f.vx;
      const py = f.y;
      f.y += f.vy;
      const was = f.g;
      f.g = 0;
      if (f.vy >= 0 && !f.drop) {
        const gy = ground(f.x, py, f.y);
        if (gy != null) {
          f.y = gy;
          f.vy = 0;
          f.g = 1;
          f.jumps = 0;
        }
      }
      void was;
    },
  };
}

/** Reference knockback magnitude for a hit, before the launch direction is applied. */
export function refKnockback({ damageTaken, damage, knockMul, weight }) {
  return ((REF_HIT.kbBase + damageTaken * REF_HIT.kbDamageTaken + damage * REF_HIT.kbDamageDealt) * knockMul) / weight;
}

/** Reference hitstun in ticks for a knockback magnitude. */
export function refHitstun(kb) {
  return Math.min(REF_HIT.stunMax, Math.floor(kb * REF_HIT.stunPerKb));
}

/** Reference projectile speed for a charge fraction p in [0,1]. */
export function refProjectileSpeed(p, mystic) {
  return (mystic ? REF_SPECIAL.mysticSpeed : REF_SPECIAL.baseSpeed) + p * REF_SPECIAL.chargeSpeedAdd;
}

/** Reference projectile damage for a charge fraction p in [0,1]. */
export function refProjectileDamage(p, fighterDamageMul) {
  return REF_SPECIAL.baseDamage * fighterDamageMul * (1 + p * REF_SPECIAL.chargeDamageMul);
}
