// FALLBACK FIGHTER — used only while `src/client/render/fighters/**` (owned by `fighters`) is
// absent or fails to load. An articulated primitive rig with one silhouette per fighter (crest,
// horns, headband + scarf, pointed hat) and the pose vocabulary published in #27. It reads
// `ctx.data.FIGHTERS[id].body` for its collision-sized proportions.

const LOOKS = {
  blaze: { body: 0xf2703a, trim: 0x7a2a12, feature: 'crest', accent: 0xffd43b, lean: 0.1 },
  bruno: { body: 0x6f7d92, trim: 0x2c333f, feature: 'horns', accent: 0xff9f43, lean: 0.02, wide: 1.18 },
  zip: { body: 0x35c4a7, trim: 0x14524a, feature: 'scarf', accent: 0xff5a4e, lean: 0.14, small: 0.9 },
  mystic: { body: 0x7c5ad6, trim: 0x2c1b73, feature: 'hat', accent: 0x2ee6d6, lean: 0.04 },
};

const HIDDEN = new Set(['respawn', 'out']);

export function buildFighter(fighterId, ctx) {
  const { THREE, materials, assets } = ctx;
  const look = LOOKS[fighterId] || LOOKS.blaze;
  const data = ctx.data && ctx.data.FIGHTERS ? ctx.data.FIGHTERS[fighterId] : null;
  const bw = (data ? data.body.w : 32) * (look.wide || 1) * (look.small || 1);
  const bh = (data ? data.body.h : 54) * (look.small || 1);
  const box = assets.geometries.box;
  const sphere = assets.geometries.sphere;
  const cone = assets.geometries.cone;

  const root = new THREE.Group();
  root.name = 'fighter:' + fighterId;
  const tilt = new THREE.Group();
  const squash = new THREE.Group();
  root.add(tilt);
  tilt.add(squash);

  const bodyMat = materials.toon(look.body, { name: 'fighter-body' });
  const trimMat = materials.toon(look.trim, { name: 'fighter-trim' });
  let accentMat = materials.toon(look.accent, { name: 'fighter-accent' });
  const accentMeshes = [];

  const part = (geo, mat, sx, sy, sz, x, y, z, parent = squash) => {
    const m = new THREE.Mesh(geo, mat);
    m.scale.set(sx, sy, sz);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };
  const pivot = (x, y, z, parent = squash) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  };

  const legLen = bh * 0.26;
  const torsoH = bh * 0.34;
  const headH = bh * 0.26;
  const hipY = legLen;
  const shoulderY = hipY + torsoH * 0.9;

  const legF = pivot(bw * 0.18, hipY, 6);
  const legB = pivot(-bw * 0.18, hipY, -6);
  part(box, trimMat, bw * 0.26, legLen, bw * 0.26, 0, -legLen / 2, 0, legF);
  part(box, trimMat, bw * 0.26, legLen, bw * 0.26, 0, -legLen / 2, 0, legB);

  part(box, bodyMat, bw * 0.82, torsoH, bw * 0.6, 0, hipY + torsoH / 2, 0);

  const head = pivot(0, hipY + torsoH, 0);
  part(box, bodyMat, bw * 0.62, headH, bw * 0.56, 0, headH / 2, 0, head);

  const armLen = bh * 0.3;
  const armF = pivot(bw * 0.46, shoulderY, 8);
  const armB = pivot(-bw * 0.46, shoulderY, -8);
  part(box, trimMat, bw * 0.2, armLen, bw * 0.2, 0, -armLen / 2, 0, armF);
  part(box, trimMat, bw * 0.2, armLen, bw * 0.2, 0, -armLen / 2, 0, armB);

  // --- per-fighter silhouette ------------------------------------------------------------
  const glow = [];
  if (look.feature === 'crest') {
    const crest = part(cone, accentMat, bw * 0.42, bh * 0.3, bw * 0.42, bw * 0.06, headH + bh * 0.12, 0, head);
    crest.rotation.z = -0.25;
    accentMeshes.push(crest);
    const flame = part(cone, materials.emissive(0xffb347, 2.2), bw * 0.2, bh * 0.16, bw * 0.2, bw * 0.16, headH + bh * 0.06, 0, head);
    flame.rotation.z = -0.4;
    glow.push(flame);
  } else if (look.feature === 'horns') {
    for (const side of [1, -1]) {
      const horn = part(cone, accentMat, bw * 0.2, bh * 0.16, bw * 0.2, side * bw * 0.26, headH + bh * 0.05, 0, head);
      horn.rotation.z = -side * 0.5;
      accentMeshes.push(horn);
    }
    const belt = part(box, accentMat, bw * 0.86, bh * 0.06, bw * 0.64, 0, hipY + torsoH * 0.2, 0);
    accentMeshes.push(belt);
  } else if (look.feature === 'scarf') {
    const band = part(box, accentMat, bw * 0.66, bh * 0.05, bw * 0.6, 0, headH * 0.72, 0, head);
    accentMeshes.push(band);
    const tail = pivot(-bw * 0.3, headH * 0.7, 0, head);
    part(box, accentMat, bw * 0.5, bh * 0.06, bw * 0.14, -bw * 0.25, 0, 0, tail);
    part(box, accentMat, bw * 0.34, bh * 0.05, bw * 0.12, -bw * 0.55, -bh * 0.05, 0, tail);
    accentMeshes.push(...tail.children);
    glow.push(tail);
  } else if (look.feature === 'hat') {
    const hat = part(cone, accentMat, bw * 0.62, bh * 0.42, bw * 0.62, 0, headH + bh * 0.19, 0, head);
    hat.rotation.z = -0.12;
    accentMeshes.push(hat);
    const brim = part(box, trimMat, bw * 0.86, bh * 0.04, bw * 0.8, 0, headH + 2, 0, head);
    brim.rotation.z = -0.05;
    const orb = part(sphere, materials.emissive(0x2ee6d6, 2.4), bw * 0.2, bw * 0.2, bw * 0.2, 0, -armLen - 2, 0, armF);
    glow.push(orb);
  }

  // --- held item silhouette --------------------------------------------------------------
  const weapon = pivot(0, -armLen, 0, armF);
  const bat = part(box, materials.toon(0xd9b382), bw * 0.14, bh * 0.5, bw * 0.14, 0, -bh * 0.22, 0, weapon);
  const hammer = part(box, materials.toon(0x8d99ae), bw * 0.5, bh * 0.2, bw * 0.3, 0, -bh * 0.5, 0, weapon);
  const hammerShaft = part(box, materials.toon(0x6b4a3a), bw * 0.1, bh * 0.5, bw * 0.1, 0, -bh * 0.25, 0, weapon);
  const blaster = part(box, materials.toon(0x4a5568), bw * 0.5, bw * 0.2, bw * 0.16, bw * 0.2, 0, 0, weapon);
  const bomb = part(sphere, materials.toon(0x2b2d42), bw * 0.3, bw * 0.3, bw * 0.3, 0, -bw * 0.1, 0, weapon);
  const weapons = { bat: [bat], hammer: [hammer, hammerShaft], blaster: [blaster], bomb: [bomb] };
  for (const list of Object.values(weapons)) for (const m of list) m.visible = false;

  let pose = 'idle';
  let t = 0;
  let opts = {};
  let time = 0;
  let facing = 1;
  let invuln = false;
  const cur = { lean: 0, y: 0, squash: 1, armF: 0.15, armB: -0.15, legF: 0, legB: 0, head: 0 };
  let first = true;

  function target(poseName, tt, o, tm) {
    switch (poseName) {
      case 'run': {
        const s = Math.sin(tm * 14);
        return { lean: 0.28, y: Math.abs(s) * 2, squash: 1, armF: -s * 0.9, armB: s * 0.9, legF: s * 0.9, legB: -s * 0.9, head: 0 };
      }
      case 'jump': return { lean: 0.1, y: 0, squash: 1.06, armF: 2.4, armB: 2.0, legF: 0.5, legB: -0.3, head: 0.1 };
      case 'fall': return { lean: 0.05, y: 0, squash: 1, armF: 1.9, armB: 1.7, legF: -0.2, legB: 0.3, head: -0.1 };
      case 'fastfall': return { lean: 0.22, y: 0, squash: 1.1, armF: -0.6, armB: -0.8, legF: 0.1, legB: -0.1, head: 0 };
      case 'attack_forward':
        if (tt < 0.3) return { lean: -0.25, y: 0, squash: 0.96, armF: -2.2, armB: 0.4, legF: -0.2, legB: 0.2, head: 0 };
        if (tt < 0.7) return { lean: 0.4, y: 0, squash: 1.02, armF: 1.5, armB: -0.6, legF: 0.5, legB: -0.4, head: 0 };
        return { lean: 0.15, y: 0, squash: 1, armF: 0.8, armB: -0.2, legF: 0.2, legB: -0.1, head: 0 };
      case 'attack_up':
        if (tt < 0.3) return { lean: 0.2, y: 0, squash: 0.94, armF: -0.5, armB: 0.3, legF: 0.1, legB: -0.1, head: 0.1 };
        if (tt < 0.7) return { lean: -0.15, y: 0, squash: 1.08, armF: 2.9, armB: -0.4, legF: 0.2, legB: -0.2, head: 0.15 };
        return { lean: -0.05, y: 0, squash: 1, armF: 2.0, armB: -0.2, legF: 0.1, legB: -0.1, head: 0 };
      case 'attack_down':
        if (tt < 0.3) return { lean: -0.1, y: 0, squash: 1.04, armF: 2.6, armB: 0.2, legF: 0, legB: 0, head: 0 };
        if (tt < 0.7) return { lean: 0.45, y: 0, squash: 0.85, armF: 0.4, armB: -0.5, legF: 0.6, legB: -0.5, head: -0.1 };
        return { lean: 0.2, y: 0, squash: 0.95, armF: 0.2, armB: -0.2, legF: 0.3, legB: -0.2, head: 0 };
      case 'special_charge': return { lean: 0.1, y: 0, squash: 0.82, armF: -0.8, armB: -0.8, legF: 0.3, legB: -0.3, head: 0.1 };
      case 'special_release': return { lean: 0.45, y: 0, squash: 1.02, armF: 1.55, armB: -0.5, legF: 0.5, legB: -0.4, head: 0 };
      case 'item_fire': return { lean: 0.2, y: 0, squash: 1, armF: 1.5, armB: -0.3, legF: 0.2, legB: -0.2, head: 0 };
      case 'item_throw': return { lean: 0.35, y: 0, squash: 1, armF: 2.2, armB: -0.4, legF: 0.4, legB: -0.3, head: 0 };
      case 'hitstun': return { lean: -0.7, y: 0, squash: 1, armF: 2.2, armB: 2.4, legF: -0.5, legB: 0.4, head: -0.3 };
      default: return { lean: look.lean, y: Math.sin(tm * 3) * 1.2, squash: 1, armF: 0.15, armB: -0.15, legF: 0, legB: 0, head: 0 };
    }
  }

  function apply(p) {
    tilt.rotation.z = -p.lean;
    tilt.position.y = p.y;
    squash.scale.y = p.squash;
    squash.scale.x = 1 / Math.sqrt(p.squash);
    // Mirror once at the root for a left-facing fighter (facing follows movement).
    // This rig does not scale its root, so a plain ±1 is safe.
    root.scale.x = facing;
    armF.rotation.z = p.armF;
    armB.rotation.z = p.armB;
    legF.rotation.z = p.legF;
    legB.rotation.z = p.legB;
    head.rotation.z = p.head;
  }

  return {
    group: root,
    setTint(hex) {
      accentMat = materials.toon(hex, { name: 'fighter-accent' });
      for (const m of accentMeshes) m.material = accentMat;
    },
    setPose(poseName, tt = 0, options = {}) {
      pose = poseName || 'idle';
      t = tt;
      opts = options;
      invuln = !!options.invuln;
      facing = (options.facing === undefined ? 1 : options.facing) < 0 ? -1 : 1;
      const held = options.heldItem || null;
      for (const [kind, list] of Object.entries(weapons)) {
        for (const m of list) m.visible = kind === held;
      }
    },
    update(dt) {
      time += dt;
      const hidden = HIDDEN.has(pose);
      // Invulnerability reads as a steady blink, never as a full-screen flash.
      root.visible = !hidden && (!invuln || Math.floor(time * 10) % 2 === 0);
      const goal = target(pose, t, opts, time);
      const k = first ? 1 : 1 - Math.exp(-dt * 25);
      first = false;
      for (const key of Object.keys(cur)) cur[key] += (goal[key] - cur[key]) * k;
      apply(cur);
      const charge = opts.charge01 || 0;
      for (const g of glow) g.scale.setScalar(Math.max(0.001, (g.userData.baseScale ?? (g.userData.baseScale = g.scale.x)) * (1 + charge * 0.9)));
    },
    dispose() {
      root.removeFromParent();
    },
  };
}

/** Map a simulation slot to `{ pose, t, extras }` (contract). */
export function poseFor(state) {
  const total = state.actionTotal || 0;
  return {
    pose: state.action || 'idle',
    t: total > 0 ? Math.min(1, (state.actionTick || 0) / total) : 0,
    extras: {
      aim: state.aim ?? 'f',
      move: state.move ?? null,
      attackKind: state.attackKind ?? null,
      charge01: state.charge01 || 0,
      facing: state.facing ?? 1,
      onGround: !!state.onGround,
      heldItem: state.heldItem ?? null,
      invuln: !!state.invuln,
    },
  };
}
