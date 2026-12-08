// Reference fidelity of `src/sim/data/**` — the numbers the simulation reads.
//
// Per #45 the coordinator approved one documented deviation from the reference: Bruno's and Zip's
// attack timings (weight-class frame data). Everything else must equal the reference exactly, so
// this file asserts exact equality for fighters' stats/moves/projectiles, all seven stages, the
// five items and the global tuning, and only skips the four timing fields on Bruno and Zip.

import test from 'node:test';
import assert from 'node:assert/strict';
import { FIGHTERS, STAGES, ITEMS, TUNING } from './support/harness.mjs';
import {
  REF_FIGHTERS,
  REF_MOVE,
  REF_ATTACK,
  REF_SPECIAL,
  REF_BLASTER,
  REF_BOMB,
  REF_ITEMS,
  REF_HIT,
  REF_RULES,
  REF_STAGES,
} from './support/reference.mjs';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
/** Equality that does not care about the sign of zero (`-0 === 0` is true for `===`). */
const same = (a, b, msg) => assert.ok(a === b, `${msg}: ${a} vs ${b}`);

test('fighter stats match the reference TY table', () => {
  for (const [id, ref] of Object.entries(REF_FIGHTERS)) {
    const f = FIGHTERS[id];
    assert.ok(f, `fighter ${id} exists`);
    assert.ok(near(f.stats.maxRun, ref.sp * REF_MOVE.maxSpeedMul), `${id}: maxRun ${f.stats.maxRun} vs ${ref.sp * REF_MOVE.maxSpeedMul}`);
    assert.ok(near(f.stats.airMaxSpeed, ref.sp * REF_MOVE.maxSpeedMul), `${id}: airMaxSpeed`);
    assert.equal(f.stats.jumpVel, ref.jp, `${id}: jumpVel`);
    assert.ok(near(f.stats.doubleJumpVel, ref.jp * REF_MOVE.doubleJumpMul), `${id}: doubleJumpVel`);
    assert.equal(f.stats.weight, ref.w, `${id}: weight`);
    assert.equal(f.stats.gravity, REF_MOVE.gravity, `${id}: gravity`);
    assert.equal(f.stats.maxFall, REF_MOVE.terminalVy, `${id}: maxFallSpeed`);
    assert.equal(f.stats.maxJumps, REF_MOVE.maxAirJumps, `${id}: maxJumps`);
    assert.equal(f.stats.fastFallSpeed, REF_MOVE.terminalVy, `${id}: fastFallSpeed`);
    assert.equal(f.stats.runAccel, REF_MOVE.groundAccel, `${id}: runAccel`);
    assert.equal(f.stats.airAccel, REF_MOVE.airAccel, `${id}: airAccel`);
    assert.equal(f.stats.groundFriction, REF_MOVE.groundFriction, `${id}: groundFriction`);
    assert.equal(f.stats.airFriction, REF_MOVE.airFriction, `${id}: airFriction`);
    assert.equal(f.stats.fastFallAccel, REF_MOVE.fastFall, `${id}: fastFallAccel`);
  }
});

test('move damage, launch angles and knockback constants match the reference', () => {
  for (const [id, ref] of Object.entries(REF_FIGHTERS)) {
    const m = FIGHTERS[id].moves;
    assert.ok(near(m.forward.damage, REF_ATTACK.damage.f * ref.d), `${id}: forward damage ${m.forward.damage}`);
    assert.ok(near(m.up.damage, REF_ATTACK.damage.u * ref.d), `${id}: up damage ${m.up.damage}`);
    assert.ok(near(m.down.damage, REF_ATTACK.damage.d * ref.d), `${id}: down damage ${m.down.damage}`);

    // Reference launch vectors (face, -0.55), (face*0.15, -1), (face, -0.35) in y-down.
    const angleOf = (dx, dy) => (Math.atan2(-dy, Math.abs(dx)) * 180) / Math.PI;
    assert.ok(near(m.forward.angle, angleOf(...REF_ATTACK.dir.f), 0.05), `${id}: forward angle ${m.forward.angle}`);
    assert.ok(near(m.up.angle, angleOf(...REF_ATTACK.dir.u), 0.05), `${id}: up angle ${m.up.angle}`);
    assert.ok(near(m.down.angle, angleOf(...REF_ATTACK.dir.d), 0.05), `${id}: down angle ${m.down.angle}`);

    for (const key of ['forward', 'up', 'down']) {
      assert.equal(m[key].baseKb, REF_HIT.kbBase, `${id}.${key}: baseKb`);
      assert.equal(m[key].kbScale, REF_HIT.kbDamageTaken, `${id}.${key}: kbScale`);
      assert.equal(m[key].hitstun, REF_HIT.stunPerKb, `${id}.${key}: hitstun per knockback unit`);
      assert.equal(m[key].hitstunMax, REF_HIT.stunMax, `${id}.${key}: hitstunMax`);
      // The hitbox window is always [startup, startup + active).
      assert.equal(m[key].hitboxes[0].from, m[key].startup, `${id}.${key}: hitbox window start`);
      assert.equal(m[key].hitboxes[0].to, m[key].startup + m[key].active, `${id}.${key}: hitbox window end`);
    }
  }
});

test('Blaze and Mystic keep the reference attack timings; Bruno and Zip deviate only in timing', () => {
  for (const id of ['blaze', 'mystic']) {
    for (const key of ['forward', 'up', 'down']) {
      const m = FIGHTERS[id].moves[key];
      assert.equal(m.startup, REF_ATTACK.startupTicks, `${id}.${key}: startup`);
      assert.equal(m.active, REF_ATTACK.activeTicks, `${id}.${key}: active`);
      assert.equal(m.recovery, REF_ATTACK.totalTicks - REF_ATTACK.startupTicks - REF_ATTACK.activeTicks, `${id}.${key}: recovery`);
      assert.equal(m.cooldown, REF_ATTACK.cooldown, `${id}.${key}: cooldown`);
    }
  }
  for (const id of ['bruno', 'zip']) {
    for (const key of ['forward', 'up', 'down']) {
      const m = FIGHTERS[id].moves[key];
      assert.ok(m.startup > 0 && m.active > 0 && m.recovery > 0, `${id}.${key}: positive timings`);
      assert.ok(m.cooldown >= m.startup + m.active + m.recovery,
        `${id}.${key}: cooldown ${m.cooldown} must cover the ${m.startup + m.active + m.recovery}-tick swing`);
    }
  }
});

test('the special keeps the reference charge data and the documented 6-tick release recovery', () => {
  // data's #73: the reference gives the special no recovery, which made `special_release`
  // unobservable; the shipped value is 6 ticks and carries a `// TUNED:` line.
  for (const [id, f] of Object.entries(FIGHTERS)) {
    const special = f.moves.special;
    assert.equal(special.startup, 0, `${id}: special startup`);
    assert.equal(special.active, 0, `${id}: special active`);
    assert.equal(special.recovery, 6, `${id}: special recovery (documented deviation from the reference's 0)`);
    assert.deepEqual(special.hitboxes, [], `${id}: the special has no body hitbox`);
  }
});

test('special and charge data match the reference', () => {
  for (const [id, ref] of Object.entries(REF_FIGHTERS)) {
    const mystic = id === 'mystic';
    const special = FIGHTERS[id].moves.special;
    const charge = special.charge;
    assert.equal(special.cooldown, REF_SPECIAL.cooldown, `${id}: special cooldown`);
    assert.equal(charge.maxTicks, REF_SPECIAL.maxChargeTicks, `${id}: charge maxTicks`);
    assert.equal(charge.scaleFromTicks ?? charge.minTicks, REF_SPECIAL.minChargeForPower, `${id}: charge minimum`);
    assert.equal(charge.speedBonus, REF_SPECIAL.chargeSpeedAdd, `${id}: charge speed bonus`);
    assert.equal(charge.sizeBonus, REF_SPECIAL.chargeRadiusAdd, `${id}: charge size bonus`);
    assert.equal(charge.damageBonus, REF_SPECIAL.chargeDamageMul, `${id}: charge damage bonus`);
    assert.equal(charge.kbBonus, REF_SPECIAL.chargeKnockAdd, `${id}: charge knockback bonus`);

    const p = FIGHTERS[id].projectile;
    assert.equal(p.speed, mystic ? REF_SPECIAL.mysticSpeed : REF_SPECIAL.baseSpeed, `${id}: projectile speed`);
    assert.equal(p.life, REF_SPECIAL.life, `${id}: projectile life`);
    assert.equal(p.size, mystic ? REF_SPECIAL.mysticRadius : REF_SPECIAL.baseRadius, `${id}: projectile radius`);
    assert.ok(near(p.damage, REF_SPECIAL.baseDamage * ref.d), `${id}: projectile damage ${p.damage}`);
    assert.equal(p.kb, REF_SPECIAL.baseKnock, `${id}: projectile knockback multiplier`);
  }
});

test('global tuning matches the reference', () => {
  assert.equal(TUNING.stocks, REF_RULES.stocks);
  assert.equal(TUNING.startHealth, REF_RULES.startHealth);
  assert.equal(TUNING.respawnInvulnTicks, REF_RULES.respawnInvuln);
  assert.equal(TUNING.matchStartInvulnTicks, REF_RULES.spawnInvuln);
  assert.equal(TUNING.gravity, REF_MOVE.gravity);
  assert.equal(TUNING.maxFallSpeed, REF_MOVE.terminalVy);
  assert.equal(TUNING.groundFriction, REF_MOVE.groundFriction);
  assert.equal(TUNING.airFriction, REF_MOVE.airFriction);
  assert.equal(TUNING.maxJumps, REF_MOVE.maxAirJumps);
  assert.equal(TUNING.fastFallAccel, REF_MOVE.fastFall);
  assert.equal(TUNING.dropThroughTicks, REF_MOVE.dropThroughTicks);
  assert.equal(TUNING.footHalfWidth, REF_MOVE.platformEdgePad);
  assert.equal(TUNING.damageScale, REF_HIT.damageMul);
  assert.equal(TUNING.kbBase, REF_HIT.kbBase);
  assert.equal(TUNING.kbPctScale, REF_HIT.kbDamageTaken);
  assert.equal(TUNING.kbDmgScale, REF_HIT.kbDamageDealt);
  assert.equal(TUNING.hitstunMax, REF_HIT.stunMax);
  assert.equal(TUNING.hitstunKbScale, REF_HIT.stunPerKb);
  assert.equal(TUNING.chargeMoveScale, REF_MOVE.chargeAccelMul);
  assert.equal(TUNING.itemFirstSpawnTicks, REF_ITEMS.spawnInterval.first);
  assert.equal(TUNING.itemMaxCompact, REF_ITEMS.maxOnField.compact);
  assert.equal(TUNING.itemMaxXL, REF_ITEMS.maxOnField.xl);
  assert.equal(TUNING.itemLifetimeTicks, REF_ITEMS.despawnAge);
  assert.equal(TUNING.itemGravity, REF_ITEMS.gravity);
  assert.equal(TUNING.itemMaxFall, REF_ITEMS.terminalVy);
  assert.equal(TUNING.itemSpawnHeight, REF_ITEMS.spawnDropHeight);
  assert.equal(TUNING.itemPickupHalfW, REF_ITEMS.pickupHalfW);
  assert.equal(TUNING.itemPickupHalfH, REF_ITEMS.pickupHalfH);
  assert.equal(TUNING.itemSpawnIntervalCompactMin, REF_ITEMS.spawnInterval.compact[0]);
  assert.equal(TUNING.itemSpawnIntervalCompactMax, REF_ITEMS.spawnInterval.compact[1]);
  assert.equal(TUNING.itemSpawnIntervalMin, REF_ITEMS.spawnInterval.xl[0]);
  assert.equal(TUNING.itemSpawnIntervalMax, REF_ITEMS.spawnInterval.xl[1]);
});

test('item data matches the reference', () => {
  assert.equal(ITEMS.heal.heal, REF_ITEMS.heal);
  assert.equal(ITEMS.bat.uses, REF_ITEMS.batSwings);
  assert.equal(ITEMS.bat.damageMult, REF_ATTACK.itemDamageMul.bat);
  assert.equal(ITEMS.bat.kbMult, REF_ATTACK.itemKnockMul.bat);
  assert.equal(ITEMS.bat.heavy, false);
  assert.equal(ITEMS.bat.cooldown, REF_ATTACK.cooldown);
  assert.equal(ITEMS.hammer.uses, REF_ITEMS.hammerSwings);
  assert.equal(ITEMS.hammer.damageMult, REF_ATTACK.itemDamageMul.hammer);
  assert.equal(ITEMS.hammer.kbMult, REF_ATTACK.itemKnockMul.hammer);
  assert.equal(ITEMS.hammer.heavy, true);
  assert.equal(ITEMS.hammer.cooldown, REF_ATTACK.hammerCooldown);
  assert.equal(ITEMS.blaster.magazine, REF_BLASTER.magazine);
  assert.equal(ITEMS.blaster.fireIntervalTicks, REF_BLASTER.cooldown);
  assert.equal(ITEMS.blaster.projectile.speed, REF_BLASTER.speed);
  assert.equal(ITEMS.blaster.projectile.life, REF_BLASTER.life);
  assert.equal(ITEMS.blaster.projectile.size, REF_BLASTER.radius);
  assert.equal(ITEMS.blaster.projectile.damage, REF_BLASTER.damage);
  assert.equal(ITEMS.blaster.projectile.kb, REF_BLASTER.knock);
  assert.equal(ITEMS.bomb.uses, 1);
  assert.equal(ITEMS.bomb.fuseTicks, REF_BOMB.fuse);
  assert.equal(ITEMS.bomb.radius, REF_BOMB.blastRadius);
  assert.equal(ITEMS.bomb.damage, REF_BOMB.damage);
  assert.equal(ITEMS.bomb.kb, REF_BOMB.knockMul);
  assert.equal(ITEMS.bomb.throwSpeedX, REF_BOMB.throwVx);
  assert.equal(ITEMS.bomb.gravity, REF_BOMB.gravity);
  assert.equal(ITEMS.heal.pickupWhileHolding, true);
  assert.equal(ITEMS.bat.pickupWhileHolding, false);
  assert.equal(ITEMS.hammer.pickupWhileHolding, false);
  assert.equal(ITEMS.blaster.pickupWhileHolding, false);
  assert.equal(ITEMS.bomb.pickupWhileHolding, false);
});

test('the seven reference stages match the reference layout, blast zones, view rects and spawns', () => {
  const refIds = Object.keys(REF_STAGES).sort();
  const stageIds = Object.keys(STAGES).filter((id) => refIds.includes(id)).sort();
  assert.deepEqual(stageIds, refIds, 'the seven arenas');
  for (const [id, ref] of Object.entries(REF_STAGES)) {
    const stage = STAGES[id];
    assert.equal(stage.size, ref.xl ? 'xl' : 'compact', `${id}: size`);

    assert.equal(stage.platforms.length, ref.platforms.length, `${id}: platform count`);
    ref.platforms.forEach((rp, i) => {
      const p = stage.platforms[i];
      const groundBody = i === 0 || rp[3] === 1;
      assert.equal(p.x, rp[0], `${id} p${i}: x`);
      assert.equal(p.w, rp[2], `${id} p${i}: width`);
      assert.equal(p.y + p.h, -rp[1], `${id} p${i}: walkable top ${p.y + p.h} vs reference ${-rp[1]}`);
      assert.equal(p.h, groundBody ? 120 : 14, `${id} p${i}: thickness`);
      // Coordinator decision #107: the reference's ground() only ever lands a fighter from above,
      // so every platform — ground bodies included — is one-way.
      assert.equal(p.oneWay, true, `${id} p${i}: oneWay`);
    });

    const [left, top, right, bottom] = ref.blast;
    assert.equal(stage.blast.left, left, `${id}: blast left`);
    assert.equal(stage.blast.right, right, `${id}: blast right`);
    assert.equal(stage.blast.top, -top, `${id}: blast top`);
    assert.equal(stage.blast.bottom, -bottom, `${id}: blast bottom`);

    if (ref.view) {
      const [vx, vy, vw, vh] = ref.view;
      same(stage.view.minX, vx, `${id}: view minX`);
      same(stage.view.maxX, vx + vw, `${id}: view maxX`);
      same(stage.view.maxY, -vy, `${id}: view maxY`);
      same(stage.view.minY, -(vy + vh), `${id}: view minY`);
    }

    const [sx0, sx1, sy] = ref.spawn;
    assert.equal(stage.spawns.length, 8, `${id}: eight spawn points`);
    for (const s of stage.spawns) {
      assert.equal(s.y, -sy, `${id}: spawn height ${s.y} vs ${-sy}`);
      assert.ok(s.x > stage.blast.left && s.x < stage.blast.right, `${id}: spawn ${s.x} inside the blast box`);
      assert.ok(s.y > stage.blast.bottom && s.y < stage.blast.top, `${id}: spawn y inside the blast box`);
    }
    const inRange = stage.spawns.filter((s) => s.x >= sx0 && s.x <= sx1).length;
    assert.ok(inRange >= 6, `${id}: ${inRange}/8 spawns inside the reference spawn range (data documents up to two nudges)`);
  }
});

test('the data modules export no functions (pure data)', () => {
  const walk = (value, path) => {
    if (typeof value === 'function') assert.fail(`${path} is a function; the data modules must be pure data`);
    if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${path}[${i}]`));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`);
  };
  walk(FIGHTERS, 'FIGHTERS');
  walk(STAGES, 'STAGES');
  walk(ITEMS, 'ITEMS');
  walk(TUNING, 'TUNING');
});

test('hitbox rects match the reference hit volumes', () => {
  // Reference hits() tests the target's hurtbox centre against a 72x76 region centred at
  // (x + face*30, y - 24) / (x, y - 62) / (x, y + 8) in y-down pixels.
  const rect = (h) => ({ x: h.dx - h.hx, y: -h.dy - h.hy, w: h.hx * 2, h: h.hy * 2 });
  const expected = {
    forward: rect(REF_ATTACK.hitbox.f),
    up: rect(REF_ATTACK.hitbox.u),
    down: rect(REF_ATTACK.hitbox.d),
  };
  for (const [id, f] of Object.entries(FIGHTERS)) {
    for (const [key, want] of Object.entries(expected)) {
      const got = f.moves[key].hitboxes[0];
      assert.deepEqual(
        { x: got.x, y: got.y, w: got.w, h: got.h },
        want,
        `${id}.${key}: hitbox rect`,
      );
    }
  }
});

test('TUNING mirrors match their flat fields', () => {
  const pairs = [
    ['knockback.base', 'kbBase'],
    ['knockback.pctScale', 'kbPctScale'],
    ['knockback.dmgScale', 'kbDmgScale'],
    ['knockback.stunPerKb', 'hitstunKbScale'],
    ['knockback.maxStun', 'hitstunMax'],
    ['hitstop.minTicks', 'hitstopMin'],
    ['hitstop.maxTicks', 'hitstopMax'],
    ['hitstop.kbScale', 'hitstopKbScale'],
    ['fastFall.accel', 'fastFallAccel'],
    ['fastFall.maxSpeed', 'fastFallSpeed'],
    ['itemSpawnInterval.first', 'itemFirstSpawnTicks'],
    ['itemSpawnInterval.compact.0', 'itemSpawnIntervalCompactMin'],
    ['itemSpawnInterval.compact.1', 'itemSpawnIntervalCompactMax'],
    ['itemSpawnInterval.xl.0', 'itemSpawnIntervalMin'],
    ['itemSpawnInterval.xl.1', 'itemSpawnIntervalMax'],
    ['jumpBuffer', 'jumpBufferTicks'],
    ['dropThrough', 'dropThroughTicks'],
  ];
  for (const [mirrorPath, flat] of pairs) {
    const mirror = mirrorPath.split('.').reduce((o, k) => (o == null ? o : o[k]), TUNING);
    assert.equal(mirror, TUNING[flat], `TUNING.${mirrorPath} must mirror TUNING.${flat}`);
  }
});

test('every spawn point has ground under it', () => {
  const pad = TUNING.footHalfWidth;
  for (const [id, stage] of Object.entries(STAGES)) {
    for (const s of stage.spawns) {
      const ground = stage.platforms.filter((p) => s.x >= p.x - pad && s.x <= p.x + p.w + pad && p.y + p.h <= s.y);
      assert.ok(ground.length > 0, `${id}: spawn (${s.x}, ${s.y}) has no platform under it`);
    }
  }
});

test('every platform is one-way, exactly as in the reference', () => {
  // Coordinator decision #107: the reference's `ground()` only lands a fighter from above, so a
  // fighter under a ground body can jump up through it. `data` reverted its earlier solid bodies.
  for (const [id, stage] of Object.entries(STAGES)) {
    const solid = stage.platforms.filter((p) => !p.oneWay);
    assert.deepEqual(solid.map((p) => p.id), [], `${id}: no solid platforms may remain`);
    for (const p of stage.platforms) {
      assert.equal(p.oneWay, true, `${id} ${p.id}: oneWay`);
      assert.ok(p.h === 14 || p.h === 120, `${id} ${p.id}: thickness ${p.h} must be a slab (14) or a ground body (120)`);
    }
  }
});
