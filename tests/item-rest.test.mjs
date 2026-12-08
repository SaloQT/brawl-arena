// Items dropped on the map fall, snap to the platform, and then sit perfectly still.
//
// Regression: a resting item must not keep applying gravity, re-falling, snapping, or
// oscillating; `state === 'rest'` items are left untouched (vy 0, y stable) while still
// remaining pickable, ageing, and expiring normally.

import test from 'node:test';
import assert from 'node:assert/strict';
import { match, startFight, place, mainPlatform, runHeld } from './support/harness.mjs';
import { IDLE } from './support/inputs.mjs';

test('a dropped item falls, snaps to the platform, then sits exactly in place', () => {
  const state = match({ stageId: 'plains', fighters: ['blaze', 'bruno'] });
  startFight(state);
  const main = mainPlatform(state.stageId);
  const top = main.y + main.h;
  // Keep fighters far away so nothing picks the item up.
  place(state, 0, { x: main.x + main.w - 20, y: top });
  place(state, 1, { x: main.x + main.w - 24, y: top });

  // Drop a falling item above a platform.
  const kind = 'bat';
  state.items.push({ id: 424242, kind, owner: -1, x: 600, y: 400, vx: 0, vy: 0, state: 'fall', fuseTicks: 0, ammo: 6, age: 0 });
  const it = () => state.items.find((k) => k.id === 424242);

  // Run until it comes to rest.
  let rested = false;
  for (let t = 0; t < 600 && !rested; t++) {
    runHeld(state, IDLE, 1);
    const k = it();
    if (k && k.state === 'rest') rested = true;
  }
  assert.ok(rested, 'the item comes to rest');

  const k = it();
  assert.equal(k.vy, 0, 'no residual downward velocity');
  assert.ok(k.vx === 0, 'no residual horizontal velocity');
  const restX = k.x;
  const restY = k.y;

  // Many ticks later it is still byte-for-byte in the same place and still resting.
  for (let t = 0; t < 240; t++) runHeld(state, IDLE, 1);
  const k2 = it();
  assert.ok(k2, 'the resting item is not removed or re-spawned');
  assert.equal(k2.state, 'rest');
  assert.equal(k2.vy, 0);
  assert.equal(k2.x, restX, 'x does not drift');
  assert.equal(k2.y, restY, 'y does not drift or oscillate');

  // It is still pickable while sitting in place.
  place(state, 0, { x: restX, y: restY - 16, onGround: true });
  runHeld(state, IDLE, 5);
  assert.equal(it(), undefined, 'a resting item can still be picked up');
});
