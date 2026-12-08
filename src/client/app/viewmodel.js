// The `view` model every view factory receives (docs/CONTRACT.md). Built from the simulation
// state plus the previous tick's positions, so rendering interpolates between simulation
// states and never reads a half-updated world.

const lerp = (a, b, t) => a + (b - a) * t;
const TELEPORT = 200; // beyond this a position change is a respawn, not motion

export function createViewModel() {
  let prev = null;
  let meta = { tags: [], colors: [], localSlot: 0 };

  function capture(state) {
    const slots = new Array(state.slots.length);
    for (let i = 0; i < state.slots.length; i++) slots[i] = { x: state.slots[i].x, y: state.slots[i].y };
    const projectiles = new Map();
    for (const p of state.projectiles) projectiles.set(p.id, { x: p.x, y: p.y });
    const items = new Map();
    for (const it of state.items) items.set(it.id, { x: it.x, y: it.y });
    return { slots, projectiles, items };
  }

  /** Call immediately before each simulation tick. */
  function beforeTick(state) {
    prev = capture(state);
  }

  function setMeta(next) {
    meta = { tags: [], colors: [], localSlot: 0, ...(next || {}) };
  }

  function interpolate(a, b, alpha) {
    if (!a) return { x: b.x, y: b.y };
    if (Math.abs(b.x - a.x) > TELEPORT || Math.abs(b.y - a.y) > TELEPORT) return { x: b.x, y: b.y };
    return { x: lerp(a.x, b.x, alpha), y: lerp(a.y, b.y, alpha) };
  }

  /**
   * Build the view. `interpolate: false` takes positions as they are, which is what an already
   * interpolated source (the net client's `sample()`) needs.
   */
  function build(state, alpha, cameraInfo, opts = {}) {
    const useInterp = opts.interpolate !== false;
    const p = prev || capture(state);
    const view = {
      tick: state.tick,
      alpha,
      phase: state.phase,
      mode: state.mode,
      yoinkTimer: state.yoinkTimer,
      yoinkScores: state.yoinkScores,
      yoinkTails: state.yoinkTails,
      slots: [],
      projectiles: [],
      items: [],
      camera: {
        x: cameraInfo.x,
        y: cameraInfo.y,
        zoom: cameraInfo.zoom,
        viewRect: cameraInfo.viewRect,
      },
    };

    for (let i = 0; i < state.slots.length; i++) {
      const s = state.slots[i];
      const pos = useInterp ? interpolate(p.slots[i], s, alpha) : { x: s.x, y: s.y };
      view.slots.push({
        slot: s.slot,
        fighterId: s.fighterId,
        playerColor: meta.colors[i] ?? 0xffffff,
        tag: meta.tags[i] ?? 'P' + (i + 1),
        x: pos.x,
        y: pos.y,
        vx: s.vx,
        vy: s.vy,
        facing: s.facing,
        onGround: s.onGround,
        jumpsLeft: s.jumpsLeft,
        action: s.action,
        actionTick: s.actionTick,
        actionTotal: s.actionTotal,
        actionStage: s.actionStage ?? null,
        move: s.move ?? null,
        aim: s.aim ?? 'f',
        attackKind: s.attackKind ?? null,
        charge01: s.charge01,
        health: s.health,
        stocks: s.stocks,
        invuln: s.invulnTicks > 0,
        heldItem: s.heldItem,
        itemAmmo: s.itemAmmo,
        eliminated: s.eliminated,
        respawnTicks: s.respawnTicks ?? 0,
        lastHitBy: s.lastHitBy ?? null,
        isLocal: s.slot === meta.localSlot,
        team: s.team || null,
        hasTail: (state.yoinkTails || []).some((t) => t.holder === s.slot),
      });
    }

    for (const pr of state.projectiles) {
      const pos = useInterp ? interpolate(p.projectiles.get(pr.id), pr, alpha) : { x: pr.x, y: pr.y };
      view.projectiles.push({ ...pr, x: pos.x, y: pos.y });
    }
    for (const it of state.items) {
      const pos = useInterp ? interpolate(p.items.get(it.id), it, alpha) : { x: it.x, y: it.y };
      view.items.push({ ...it, x: pos.x, y: pos.y });
    }
    return view;
  }

  return { beforeTick, build, setMeta, reset: () => { prev = null; } };
}
