// Orthographic presentation camera for Brawl Arena Online.
//
// Pure JavaScript: no Three.js, no DOM (except an optional reduced-motion probe),
// no Math.random. It owns framing only; it never touches simulation state.
//
// Coordinates: x right, y up, world units are the reference's pixels (the same plane
// as fighters and stage collision). `zoom` is pixels per world unit at the viewport
// last handed to setViewport()/applyTo(); `viewRect()` is in world units and never
// includes the shake offset, so the HUD and the minimap stay anchored while the
// rendered camera is being kicked around.

const DESIGN_W = 960;
const DESIGN_H = 540;

const DEFAULTS = {
  padX: 200,          // reference: x1 -= 200; x2 += 200
  padY: 150,          // reference: y1 -= 150; y2 += 150
  minZoom: 0.55,      // reference zmin, expressed against the 960-wide design frame
  maxZoom: 1,         // never zoom in past the design frame
  panRate: 6.2,       // 1/s; reference lerps 0.1 per 60 Hz frame  (ln(1/0.9)*60 = 6.3)
  zoomRate: 4.6,      // 1/s; reference lerps 0.08 per 60 Hz frame (ln(1/0.92)*60 = 5.0)
  zoomHysteresis: 0.035, // ignore zoom targets within 3.5% of the current one
  lead: 0.22,         // seconds of velocity look-ahead, so a launch gets room early
  maxLeadX: 300,
  maxLeadY: 190,
  extentsSide: 34,    // fighter half-width in the frame
  extentsDown: 30,    // below the feet (reference: f.y + 30 in y-down)
  extentsUp: 72,      // above the feet (reference: f.y - 70 in y-down)
  shakeDecay: 7.7,    // 1/s; reference multiplies by 0.88 per tick
  shakeFreq: 34,      // rad/s oscillation of the directional kick
  maxShakePx: 16,     // logical pixels; reference caps hit shake at 14 and KO at 18
  jitterRatio: 0.35,  // share of an impulse that becomes unstructured jitter
};

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Deterministic presentation noise in [0,1). */
function makeNoise(seed) {
  let s = (seed >>> 0) || 0x9e3779b9;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17; s >>>= 0;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

function boundsOf(stage) {
  const v = stage && stage.view;
  if (v && Number.isFinite(v.minX) && Number.isFinite(v.maxX)) {
    return {
      minX: v.minX, maxX: v.maxX,
      minY: Number.isFinite(v.minY) ? v.minY : 0,
      maxY: Number.isFinite(v.maxY) ? v.maxY : DESIGN_H,
    };
  }
  // Compact stages in the reference are framed by the whole 960x540 design frame.
  return { minX: 0, maxX: DESIGN_W, minY: 0, maxY: DESIGN_H };
}

function prefersReducedMotion() {
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * Settings arrive in two shapes in this project: the live `settings` object from the ui
 * module (`{ accessibility: { reducedMotion, screenShake, flashes } }`) and a flat one.
 * Both are read every frame so toggles apply without a rebuild.
 */
export function readAccessibility(settings) {
  const a = (settings && settings.accessibility) || settings || {};
  const shake = a.screenShake !== undefined ? a.screenShake : a.shake;
  const flashes = a.flashes !== undefined ? a.flashes : a.flash;
  const reduced = a.reducedMotion !== undefined ? a.reducedMotion : a.reduced;
  return { shake, flashes, reducedMotion: reduced };
}

/**
 * @param stageData stage entry from src/sim/data/stages.js
 * @param settings  live settings object (see readAccessibility)
 */
export function createCamera(stageData, settings = {}) {
  const stage = stageData || {};
  const view = stage.view || null;
  const blast = stage.blast || null;
  const bounds = boundsOf(stage);
  // `data` ships a view rect for every stage, compact ones included, so `size` is the
  // only reliable signal; fall back to "has a view" when the field is absent.
  const xl = stage.size === 'xl' || (stage.size === undefined && !!view);

  const cfg = { ...DEFAULTS };
  if (view) {
    // `data` ships pad as {x, y} and the reference's frame extents as {above, below}.
    const pad = view.pad;
    if (Number.isFinite(pad)) {
      cfg.padX = pad; cfg.padY = pad * 0.75;
    } else if (pad && typeof pad === 'object') {
      if (Number.isFinite(pad.x)) cfg.padX = pad.x;
      if (Number.isFinite(pad.y)) cfg.padY = pad.y;
    }
    if (Number.isFinite(view.minZoom)) cfg.minZoom = view.minZoom;
    if (Number.isFinite(view.maxZoom)) cfg.maxZoom = view.maxZoom;
    if (view.frame && typeof view.frame === 'object') {
      if (Number.isFinite(view.frame.above)) cfg.extentsUp = view.frame.above;
      if (Number.isFinite(view.frame.below)) cfg.extentsDown = view.frame.below;
    }
  }
  if (Number.isFinite(stage.minZoom)) cfg.minZoom = stage.minZoom;

  const noise = makeNoise(0x5eed1234);

  let vw = DESIGN_W;
  let vh = DESIGN_H;
  let reduced = readAccessibility(settings).reducedMotion === undefined
    ? prefersReducedMotion()
    : !!readAccessibility(settings).reducedMotion;
  let snap = true;

  // Framing state (never includes shake).
  let x = (bounds.minX + bounds.maxX) / 2;
  let y = (bounds.minY + bounds.maxY) / 2;
  let zoom = 1;
  let targetX = x;
  let targetY = y;
  let targetZoom = 1;

  // Impulse state (render-only).
  let kickX = 0;
  let kickY = 0;
  let kickMag = 0;
  let kickPhase = 0;
  let jitter = 0;
  const shake = { x: 0, y: 0 };

  function minZoomPx() {
    return vw / (DESIGN_W / cfg.minZoom);
  }
  function maxZoomPx() {
    return vw / (DESIGN_W / cfg.maxZoom);
  }
  function clampZoom(z) {
    return clamp(z, minZoomPx(), maxZoomPx());
  }

  function fitCompact() {
    // A compact stage is framed as a whole and never pans. The minimum-scale clamp is
    // deliberately not applied here: on a canvas wider than the design frame it would
    // crop the top and bottom of the arena, so we letterbox with extra world instead.
    const w = bounds.maxX - bounds.minX;
    const h = bounds.maxY - bounds.minY;
    targetZoom = Math.min(maxZoomPx(), Math.min(vw / w, vh / h));
    targetX = (bounds.minX + bounds.maxX) / 2;
    targetY = (bounds.minY + bounds.maxY) / 2;
  }

  function fitPoints(points) {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity, n = 0;
    if (points) {
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        if (p.dead || p.eliminated) continue;
        if (blast && (p.x < blast.left || p.x > blast.right || p.y < blast.bottom || p.y > blast.top)) continue;
        n++;
        const lx = clamp((p.vx || 0) * cfg.lead, -cfg.maxLeadX, cfg.maxLeadX);
        const ly = clamp((p.vy || 0) * cfg.lead, -cfg.maxLeadY, cfg.maxLeadY);
        const up = Number.isFinite(p.h) ? p.h - cfg.extentsDown : cfg.extentsUp;
        const px = p.x + lx;
        const py = p.y + ly;
        if (px - cfg.extentsSide < x1) x1 = px - cfg.extentsSide;
        if (px + cfg.extentsSide > x2) x2 = px + cfg.extentsSide;
        if (py - cfg.extentsDown < y1) y1 = py - cfg.extentsDown;
        if (py + up > y2) y2 = py + up;
      }
    }
    if (!n) {
      // Nobody in play: fall back to the middle of the arena, as the reference does.
      x1 = bounds.minX + (bounds.maxX - bounds.minX) * 0.25;
      x2 = bounds.maxX - (bounds.maxX - bounds.minX) * 0.25;
      y1 = bounds.minY + (bounds.maxY - bounds.minY) * 0.3;
      y2 = bounds.maxY - (bounds.maxY - bounds.minY) * 0.2;
    }
    x1 -= cfg.padX; x2 += cfg.padX; y1 -= cfg.padY; y2 += cfg.padY;

    const z = clampZoom(Math.min(vw / (x2 - x1), vh / (y2 - y1)));
    const hw = vw / 2 / z;
    const hh = vh / 2 / z;
    const bw = bounds.maxX - bounds.minX;
    const bh = bounds.maxY - bounds.minY;
    let tx = (x1 + x2) / 2;
    let ty = (y1 + y2) / 2;

    // Bias framing toward the local player so the user's fighter stays near centre.
    let local = null;
    if (points) {
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        if (p && p.local && !p.dead && !p.eliminated) { local = p; break; }
      }
    }
    if (local && n > 1) {
      const lx = local.x + clamp((local.vx || 0) * cfg.lead, -cfg.maxLeadX, cfg.maxLeadX);
      const ly = local.y + clamp((local.vy || 0) * cfg.lead, -cfg.maxLeadY, cfg.maxLeadY);
      tx += (lx - tx) * 0.45;
      ty += (ly - ty) * 0.45;
    }

    tx = bw <= hw * 2 ? (bounds.minX + bounds.maxX) / 2 : clamp(tx, bounds.minX + hw, bounds.maxX - hw);
    ty = bh <= hh * 2 ? (bounds.minY + bounds.maxY) / 2 : clamp(ty, bounds.minY + hh, bounds.maxY - hh);
    if (Math.abs(z - targetZoom) / targetZoom > cfg.zoomHysteresis || snap) targetZoom = z;
    targetX = tx;
    targetY = ty;
  }

  function shakeScale() {
    const s = readAccessibility(settings).shake;
    if (s === false || s === 0) return 0;
    if (typeof s === 'number') return clamp(s, 0, 1);
    return 1;
  }

  function update(focusPoints, dt) {
    const d = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    if (xl) fitPoints(focusPoints);
    else fitCompact();

    if (snap || d === 0) {
      if (snap) { x = targetX; y = targetY; zoom = targetZoom; snap = false; }
    } else {
      const kp = 1 - Math.exp(-cfg.panRate * d);
      const kz = 1 - Math.exp(-cfg.zoomRate * d);
      x += (targetX - x) * kp;
      y += (targetY - y) * kp;
      zoom += (targetZoom - zoom) * kz;
      if (Math.abs(targetX - x) < 0.05) x = targetX;
      if (Math.abs(targetY - y) < 0.05) y = targetY;
      if (Math.abs(targetZoom - zoom) < 0.0005) zoom = targetZoom;
    }

    // Impulses: a directional kick that springs back plus a little unstructured jitter.
    const scale = reduced ? 0 : shakeScale();
    if (kickMag > 0.01 || jitter > 0.01) {
      kickPhase += d * cfg.shakeFreq;
      const k = kickMag * Math.cos(kickPhase);
      let ox = (kickX * k) + (noise() * 2 - 1) * jitter;
      let oy = (kickY * k) + (noise() * 2 - 1) * jitter;
      const maxWorld = (cfg.maxShakePx * (vw / DESIGN_W)) / zoom;
      const len = Math.hypot(ox, oy);
      if (len > maxWorld && len > 0) { ox *= maxWorld / len; oy *= maxWorld / len; }
      shake.x = ox * scale;
      shake.y = oy * scale;
      const decay = Math.exp(-cfg.shakeDecay * d);
      kickMag *= decay;
      jitter *= Math.exp(-cfg.shakeDecay * 1.4 * d);
      if (kickMag <= 0.01) { kickMag = 0; kickPhase = 0; }
      if (jitter <= 0.01) jitter = 0;
    } else if (shake.x !== 0 || shake.y !== 0) {
      shake.x = 0; shake.y = 0;
    }
    return api;
  }

  function impulse(dx, dy, mag) {
    if (reduced) return;
    const scale = shakeScale();
    if (scale <= 0) return;
    const m = Number.isFinite(mag) ? mag : 0;
    if (m <= 0) return;
    const len = Math.hypot(dx || 0, dy || 0);
    const nx = len > 1e-4 ? dx / len : (noise() * 2 - 1);
    const ny = len > 1e-4 ? dy / len : (noise() * 2 - 1);
    const capped = Math.min(m, cfg.maxShakePx);
    const add = capped * (vw / DESIGN_W) / zoom; // logical px -> world units
    kickX = nx; kickY = ny;
    kickMag = Math.min(kickMag + add * (1 - cfg.jitterRatio), (cfg.maxShakePx * (vw / DESIGN_W)) / zoom);
    kickPhase = 0;
    jitter = Math.min(jitter + add * cfg.jitterRatio, (cfg.maxShakePx * (vw / DESIGN_W)) / zoom);
  }

  function viewRect() {
    const w = vw / zoom;
    const h = vh / zoom;
    return {
      // authoritative framing: centre + size in sim units (shell reads x, y, w, h)
      x, y, w, h, zoom,
      width: w, height: h,
      minX: x - w / 2, maxX: x + w / 2,
      minY: y - h / 2, maxY: y + h / 2,
    };
  }

  const api = {
    // Live framing (world units / pixels per world unit).
    get x() { return x; },
    get y() { return y; },
    get zoom() { return zoom; },
    get isXL() { return xl; },
    get reducedMotion() { return reduced; },
    // Render-only impulse offset in world units; add it to x/y when positioning the
    // Three.js camera. viewRect() deliberately excludes it.
    shake,
    update,
    impulse,
    viewRect,
    /** Report the canvas size in CSS pixels; call on resize. */
    setViewport(width, height) {
      const nw = Number.isFinite(width) && width > 0 ? width : vw;
      const nh = Number.isFinite(height) && height > 0 ? height : vh;
      // Keep the visible world width across a resize so the frame does not jump;
      // update() re-fits the height for the new aspect on the next frame.
      const visibleW = vw / zoom;
      vw = nw;
      vh = nh;
      // Only the upper bound here: applying the minimum-scale clamp on a resize would
      // crop a compact arena on a wide canvas. update() re-clamps per stage type.
      zoom = Math.min(vw / visibleW, maxZoomPx());
      targetZoom = Math.min(targetZoom, maxZoomPx());
    },
    /** Same thing from an aspect ratio alone; keeps the current width. */
    setAspect(aspect) {
      if (Number.isFinite(aspect) && aspect > 0) api.setViewport(vw, vw / aspect);
    },
    get viewport() { return { width: vw, height: vh }; },
    /** Orthographic frustum for the current framing (no shake). */
    frustum() {
      const hw = vw / 2 / zoom;
      const hh = vh / 2 / zoom;
      return { left: -hw, right: hw, top: hh, bottom: -hh, near: -2000, far: 2000 };
    },
    /** Apply framing (plus shake) to a THREE.OrthographicCamera. */
    applyTo(cam3d) {
      if (!cam3d) return;
      const f = api.frustum();
      if (cam3d.left !== f.left || cam3d.right !== f.right || cam3d.top !== f.top || cam3d.bottom !== f.bottom) {
        cam3d.left = f.left; cam3d.right = f.right; cam3d.top = f.top; cam3d.bottom = f.bottom;
        cam3d.updateProjectionMatrix();
      }
      cam3d.position.x = x + shake.x;
      cam3d.position.y = y + shake.y;
      if (typeof cam3d.updateMatrixWorld === 'function') cam3d.updateMatrixWorld();
    },
    setReducedMotion(b) {
      reduced = !!b;
      if (reduced) { kickMag = 0; jitter = 0; shake.x = 0; shake.y = 0; }
    },
    /** Jump straight to the framing target on the next update. */
    reset() {
      snap = true;
      kickMag = 0; jitter = 0; kickPhase = 0;
      shake.x = 0; shake.y = 0;
    },
    config: cfg,
  };

  fitCompact();
  zoom = targetZoom;
  x = targetX;
  y = targetY;
  return api;
}

export const CAMERA_DESIGN = { width: DESIGN_W, height: DESIGN_H };
