// A fighter shoots in the direction it is facing.
//
// `s.facing` is +1 (right) / -1 (left). Blaster shots, the special projectile and melee hitboxes
// all launch from `facing`, so a left-facing fighter's shots travel left and a right-facing one's
// travel right. This stays in sync with the rendering mirror (see facing.test.mjs).

import test from 'node:test';
import assert from 'node:assert/strict';
import { match, startFight, place, give, mainPlatform } from './support/harness.mjs';
import { step, NO_INPUT } from '../src/sim/index.js';

function arena(facing) {
  const state = match({ stageId: 'plains', fighters: ['blaze', 'bruno'] });
  startFight(state);
  const main = mainPlatform('plains');
  const top = main.y + main.h;
  place(state, 0, { x: 200, y: top, facing });
  place(state, 1, { x: 600, y: top, facing: -facing });
  state.slots[0].invulnTicks = 0;
  return state;
}

test('a blaster shot travels in the direction the fighter is facing', () => {
  for (const facing of [1, -1]) {
    const state = arena(facing);
    give(state, 0, 'blaster');
    step(state, [{ ...NO_INPUT, attack: true, attackPressed: true }, NO_INPUT]);
    const p = state.projectiles.find((q) => q.owner === 0);
    assert.ok(p, 'a shot was fired');
    assert.equal(Math.sign(p.vx), facing, `blaster travels toward facing (${facing})`);
    assert.equal(Math.sign(p.dirX), facing, `knockback dirX matches facing (${facing})`);
    assert.ok((p.x - state.slots[0].x) * facing > 0, 'shot spawns in front of the fighter');
  }
});

test('the special projectile travels in the direction the fighter is facing', () => {
  for (const facing of [1, -1]) {
    const state = arena(facing);
    state.slots[0].specialCooldownTicks = 0;
    // hold to charge, then release
    step(state, [{ ...NO_INPUT, special: true, specialPressed: true }, NO_INPUT]);
    step(state, [NO_INPUT, NO_INPUT]); // release fires
    const p = state.projectiles.find((q) => q.owner === 0);
    assert.ok(p, 'a projectile was fired');
    assert.equal(Math.sign(p.vx), facing, `special travels toward facing (${facing})`);
    assert.equal(Math.sign(p.dirX), facing, `knockback dirX matches facing (${facing})`);
  }
});
