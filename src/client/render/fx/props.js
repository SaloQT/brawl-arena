// Item and projectile visuals.
//
// No module in the contract owned these, so `shell` drew them until fx claimed them
// (`ownsProps = true` makes presentation skip its own layer). They are drawn here through
// the same pooled instanced layers as every other effect, which means zero extra draw
// calls, zero scene objects and no per-item allocation: an item is a handful of immediate
// quads, so the pool is bounded by the layer capacities.
//
// Every icon is authored as a *silhouette* first — a plus, a tapered bar, a handle with a
// block head, a body with a barrel and a grip, a ball with a fuse — so it still reads at
// the XL minimum zoom and in a single tint, which is how it is capture-tested
// (`setPropTint(hex)` on the fx instance).
import { ITEMS } from '../../../sim/data/items.js';
import { SHAPE } from './particles.js';
import { colorOf } from './util.js';

const col = new Float32Array(3);

const ITEM_TINT = {
  heal: 0x51d88a,
  bat: 0xd9b382,
  hammer: 0x8d99ae,
  blaster: 0x4e8bff,
  bomb: 0x2b2d42,
  boombox: 0x3a86ff,
  shield: 0x9aa0a6,
};

const BOMB_FUSE = (ITEMS.bomb && ITEMS.bomb.fuseTicks) || 90;

function sizeOf(kind) {
  const def = ITEMS[kind];
  return def && Number.isFinite(def.size) ? def.size : 14;
}

/** A rotated rectangle centred on (x, y). */
function rect(layer, x, y, w, h, rot, c, a, shape) {
  layer.immediate(x, y, w, h, rot, c[0], c[1], c[2], a, shape === undefined ? SHAPE.RECT : shape);
}

/** A rectangle given by its offset in the icon's own rotated frame. */
function rectAt(layer, cx, cy, ox, oy, w, h, rot, c, a, shape) {
  const co = Math.cos(rot);
  const si = Math.sin(rot);
  rect(layer, cx + ox * co - oy * si, cy + ox * si + oy * co, w, h, rot, c, a, shape);
}

/**
 * @param {number|null} tintOverride single colour for every part of every icon, used by the
 *        monochrome capture test; null keeps the authored colours.
 */
export function createProps({ tintOverride = null } = {}) {
  let tint = tintOverride;

  /** Resolve an authored colour through the override. */
  function c(hex) {
    return colorOf(tint === null || tint === undefined ? hex : tint, col);
  }

  function drawItem(it, clock, addLayer, alphaLayer) {
    const kind = it.kind;
    const s = sizeOf(kind);
    // Icons are authored at radius 14 and drawn a little larger than the pickup radius,
    // as the reference draws a ~26 px glyph for a 14 px item, so they stay legible at the
    // XL minimum zoom. The icon is lifted by the extra half-height so it still rests on
    // the surface rather than sinking into it.
    const vis = 1.25;
    const k = (s / 14) * vis;
    // Only the thrown bomb carries a distinct state ('fuse'); a landed pickup rests
    // (`state: 'rest'`, `vy` 0) and must sit exactly in place. "Falling" (and its drop
    // column) is read from velocity but never applied to a resting item.
    const armed = it.state === 'fuse';
    const resting = it.state === 'rest';
    const falling = !armed && !resting;
    const x = it.x;
    const y = it.y + (armed ? 0 : (vis - 1) * s * 0.5);

    if (falling) {
      // The reference's drop column, so a spawning item can be found before it lands.
      rect(alphaLayer, x, y + 150, 8, 300, 0, c(ITEM_TINT[kind] || 0xffffff), 0.32);
    }

    // Soft halo so the pickup reads against any backdrop.
    addLayer.immediate(x, y, s * 3.2, s * 3.2, 0, c(ITEM_TINT[kind] || 0xffffff)[0], col[1], col[2], 0.12, SHAPE.SOFT);

    if (kind === 'heal') {
      // A plus, not a disc with a plus inside: the cross has to be the silhouette.
      rect(alphaLayer, x, y, 22 * k, 8 * k, 0, c(0xffffff), 1);
      rect(alphaLayer, x, y, 8 * k, 22 * k, 0, c(0xffffff), 1);
      rect(alphaLayer, x, y, 16 * k, 4.5 * k, 0, c(0x51d88a), 1);
      rect(alphaLayer, x, y, 4.5 * k, 16 * k, 0, c(0x51d88a), 1);
    } else if (kind === 'bat') {
      const rot = 0.62;
      rectAt(alphaLayer, x, y, 4 * k, 0, 30 * k, 8 * k, rot, c(0xc68a4a), 1);
      rectAt(alphaLayer, x, y, -12 * k, 0, 14 * k, 4.5 * k, rot, c(0x6b3f1d), 1);
      rectAt(addLayer, x, y, 8 * k, 0, 18 * k, 3 * k, rot, c(0xffd9a8), 0.5);
    } else if (kind === 'hammer') {
      const rot = 0.62;
      rectAt(alphaLayer, x, y, -4 * k, 0, 30 * k, 5 * k, rot, c(0x6b3f1d), 1);
      rectAt(alphaLayer, x, y, 12 * k, 0, 16 * k, 24 * k, rot, c(0x8d99ae), 1);
      rectAt(addLayer, x, y, 12 * k, 5 * k, 14 * k, 4 * k, rot, c(0xffffff), 0.35);
    } else if (kind === 'blaster') {
      // The blaster was the least distinct of the five in the single-tint capture, so the
      // silhouette is a clear gun: long barrel, deep grip, and a stock notch at the back.
      // Body / receiver.
      rect(alphaLayer, x - 2 * k, y, 22 * k, 11 * k, 0, c(0x2b2f3d), 1);
      // Barrel.
      rect(alphaLayer, x + 16 * k, y + 2 * k, 18 * k, 5 * k, 0, c(0x1a1c26), 1);
      // Muzzle glow.
      addLayer.immediate(x + 26 * k, y + 2 * k, 8 * k, 8 * k, 0, c(0x7df9ff)[0], col[1], col[2], 0.55, SHAPE.SOFT);
      addLayer.immediate(x + 26 * k, y + 2 * k, 4 * k, 4 * k, 0, c(0xffffff)[0], col[1], col[2], 0.9, SHAPE.HARD);
      // Energy channel.
      rect(alphaLayer, x + 10 * k, y + 2 * k, 12 * k, 3 * k, 0, c(0x7df9ff), 1);
      // Grip.
      rect(alphaLayer, x - 6 * k, y - 10 * k, 9 * k, 13 * k, 0, c(0x1a1c26), 1);
      // Stock / butt.
      rect(alphaLayer, x - 16 * k, y + 1 * k, 8 * k, 9 * k, 0, c(0x2b2f3d), 1);
      // Sight.
      rect(alphaLayer, x + 4 * k, y + 7 * k, 6 * k, 3 * k, 0, c(0x7df9ff), 0.8);

    } else if (kind === 'boombox') {
      // Boom box: a speaker cabinet with a grille.
      rect(alphaLayer, x, y, 26 * k, 20 * k, 0, c(0x2b2d42), 1, SHAPE.HARD);
      rect(alphaLayer, x, y - 2 * k, 22 * k, 4 * k, 0, c(0x1a1c26), 1, SHAPE.HARD);
      rect(alphaLayer, x - 6 * k, y + 2 * k, 8 * k, 8 * k, 0, c(0x8d99ae), 1, SHAPE.HARD);
      rect(alphaLayer, x + 6 * k, y + 2 * k, 8 * k, 8 * k, 0, c(0x8d99ae), 1, SHAPE.HARD);
      rect(alphaLayer, x, y + 8 * k, 18 * k, 3 * k, 0, c(0x3a86ff), 0.8, SHAPE.HARD);
    } else {
      // Bomb: the fuse is the readable part. Its length follows the remaining fuse and the
      // tip blinks faster as it runs down, so a player can time the blast off the icon.
      const left = armed ? Math.max(0, Math.min(1, (it.fuseTicks || 0) / BOMB_FUSE)) : 1;
      const fuseLen = (armed ? 5 + 13 * left : 18) * k;
      const rate = armed ? 5 + (1 - left) * 22 : 4;
      // The tip only blinks on a live (armed, thrown) bomb; a resting bomb sits still.
      const blink = armed && Math.floor(clock * rate) % 2 === 0;
      rect(alphaLayer, x, y, 26 * k, 26 * k, 0, c(armed && blink ? 0xe33a3a : 0x1a1a1a), 1, SHAPE.HARD);
      rect(alphaLayer, x, y - 2 * k, 16 * k, 6 * k, 0, c(0xff3b3b), 0.9, SHAPE.HARD);
      rect(alphaLayer, x - 4 * k, y + 5 * k, 8 * k, 8 * k, 0, c(0xffffff), 0.4, SHAPE.HARD);
      // fuse runs up and to the right from the top of the ball
      const fx0 = x + 5 * k;
      const fy0 = y + 9 * k;
      const rot = 0.9;
      rectAt(alphaLayer, x, y, 5 * k + (fuseLen / 2) * Math.cos(rot), 9 * k + (fuseLen / 2) * Math.sin(rot), fuseLen, 3 * k, rot, c(0xd8c9a0), 1);
      const tipX = fx0 + fuseLen * Math.cos(rot);
      const tipY = fy0 + fuseLen * Math.sin(rot);
      addLayer.immediate(tipX, tipY, (blink ? 11 : 7) * k, (blink ? 11 : 7) * k, 0,
        c(blink ? 0xffd43b : 0xff6b3a)[0], col[1], col[2], 1, SHAPE.HARD);
    }
  }

  function drawProjectile(pr, slots, addLayer) {
    const owner = slots && pr.owner !== undefined ? slots[pr.owner] : null;
    const hex = pr.kind === 'blaster' ? 0x7df9ff : (owner ? owner.playerColor : 0xffffff);
    // simcore sizes a charged special as `r = base.size + charge01 * sizeBonus`, so the
    // icon scales with the charge on its own; `heavy` adds a second ring so a charged
    // shot is unmistakable even at minimum zoom.
    const r = Number.isFinite(pr.r) ? Math.max(3, pr.r) : 6;
    const vx = Number.isFinite(pr.vx) ? pr.vx : 0;
    const vy = Number.isFinite(pr.vy) ? pr.vy : 0;
    const body = c(hex);
    for (let k = 3; k > 0; k--) {
      const s = r * 2 * (1 - k * 0.15);
      addLayer.immediate(pr.x - vx * k * 1.6, pr.y - vy * k * 1.6, s, s, 0, body[0], body[1], body[2], 0.18 * (4 - k), SHAPE.SOFT);
    }
    addLayer.immediate(pr.x, pr.y, r * 4, r * 4, 0, body[0], body[1], body[2], 0.55, SHAPE.SOFT);
    addLayer.immediate(pr.x, pr.y, r * 2, r * 2, 0, body[0], body[1], body[2], 1, SHAPE.HARD);
    const core = c(0xffffff);
    addLayer.immediate(pr.x, pr.y, r * 1.1, r * 1.1, 0, core[0], core[1], core[2], 1, SHAPE.HARD);
    if (pr.kind !== 'blaster') {
      addLayer.immediate(pr.x, pr.y, r * 3.4, r * 3.4, 0, body[0], body[1], body[2], 0.6, SHAPE.RING);
      if (pr.heavy) {
        addLayer.immediate(pr.x, pr.y, r * 5, r * 5, 0, body[0], body[1], body[2], 0.5, SHAPE.RING);
        addLayer.immediate(pr.x, pr.y, r * 6.4, r * 6.4, 0, core[0], core[1], core[2], 0.35, SHAPE.RING);
      }
    }
  }

  /**
   * Draw every item and projectile in the view. Call after the layers' update() and before
   * commit(); everything is an immediate instance, so nothing is simulated or retained.
   */
  function draw(view, clock, addLayer, alphaLayer) {
    if (!view) return 0;
    let drawn = 0;
    const items = view.items;
    if (items) {
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it || !Number.isFinite(it.x) || !Number.isFinite(it.y)) continue;
        drawItem(it, clock, addLayer, alphaLayer);
        drawn++;
      }
    }
    const projectiles = view.projectiles;
    if (projectiles) {
      for (let i = 0; i < projectiles.length; i++) {
        const pr = projectiles[i];
        if (!pr || !Number.isFinite(pr.x) || !Number.isFinite(pr.y)) continue;
        drawProjectile(pr, view.slots, addLayer);
        drawn++;
      }
    }
    return drawn;
  }

  return {
    draw,
    /** Single-tint override for the monochrome capture test; null restores the colours. */
    setTint(hex) { tint = hex === undefined ? null : hex; },
    get tint() { return tint; },
  };
}
