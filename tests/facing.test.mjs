// Facing: a fighter faces the way it is walking, and the mirror is applied exactly once.
//
// `s.facing` in the simulation is +1 (right) / -1 (left) and follows the walk direction.
// The rig mirrors once (pivot scale.x, or root scale.x on a self-mirroring fallback rig);
// the presentation layer must NOT also flip `group.scale.x`, which would cancel the mirror,
// and must not clobber the rig's fitted uniform scale.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, step, NO_INPUT } from '../src/sim/index.js';
import { buildFighter, poseFor } from '../src/client/render/fighters/index.js';

function arena() {
  const state = createMatch({
    seed: 1, stageId: 'plains', rules: { stocks: 3, startHealth: 100 },
    slots: [{ fighterId: 'blaze', kind: 'human' }, { fighterId: 'bruno', kind: 'human' }],
  });
  for (let i = 0; i < 180; i++) step(state, [NO_INPUT, NO_INPUT]);
  return state;
}

test('facing follows the direction the fighter is walking', () => {
  const state = arena();
  const other = { ...NO_INPUT };

  for (let i = 0; i < 30; i++) step(state, [{ ...NO_INPUT, mx: 1 }, other]);
  assert.equal(state.slots[0].facing, 1, 'walking right faces right');
  assert.ok(state.slots[0].vx > 0, 'and is actually moving right');

  for (let i = 0; i < 30; i++) step(state, [{ ...NO_INPUT, mx: -1 }, other]);
  assert.equal(state.slots[0].facing, -1, 'walking left faces left');
  assert.ok(state.slots[0].vx < 0, 'and is actually moving left');

  // Standing still keeps the last walking direction.
  for (let i = 0; i < 10; i++) step(state, [NO_INPUT, other]);
  assert.equal(state.slots[0].facing, -1, 'standing still keeps facing');
});

test('a left-facing fighter is mirrored exactly once and the fitted scale is preserved', () => {
  const w = buildFighter('blaze', {});
  const rig = w.rig;
  const fitted = rig.root.scale.x;
  assert.ok(fitted > 0 && Number.isFinite(fitted));

  for (const facing of [1, -1]) {
    const p = poseFor({
      action: 'run', actionTick: 1, actionTotal: 0, actionStage: null,
      onGround: true, vx: facing * 3, vy: 0, facing, charge01: 0,
    });
    w.setPose(p.pose, p.t, p.extras || {});
    w.update(1 / 60);

    // Exactly one horizontal flip total across root and pivot.
    const net = rig.root.scale.x * rig.pivot.scale.x;
    assert.equal(Math.sign(net), facing, `net horizontal scale sign must equal facing (${facing})`);

    // The rig's fitted uniform scale is not overwritten with a bare ±1.
    assert.ok(Math.abs(rig.root.scale.x - fitted) < 1e-9, 'root scale.x stays the fitted scale, not ±1');
    assert.ok(Math.abs(rig.root.scale.y - fitted) < 1e-9, 'root scale.y stays the fitted scale');
  }
});

