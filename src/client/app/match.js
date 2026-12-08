// One offline match: the simulation state, the bots and the local input latch. Presentation
// lives in presentation.js; this file only decides what the simulation is fed each tick.

import { createViewModel } from './viewmodel.js';
import { createPresentation } from './presentation.js';

export function createOfflineMatch({ mods, ctx, settings, latch, audio, hud, ui, render, scene, seed }) {
  const { sim, data } = mods;
  const fighterIds = Object.keys(data.FIGHTERS);
  const stageIds = Object.keys(data.STAGES);
  const cfg = {
    seed: seed >>> 0,
    stageId: stageIds[0] || 'plains',
    rules: { stocks: 3, startHealth: 100 },
    slots: [{ fighterId: fighterIds[0] || 'blaze', kind: 'human' }],
  };
  const vm = createViewModel();
  let pres = null;
  let state = null;
  let bots = null;
  let over = false;
  let lastView = null;

  function configure(next = {}) {
    cfg.seed = (next.seed ?? cfg.seed) >>> 0;
    cfg.stageId = data.STAGES[next.stageId] ? next.stageId : stageIds[0];
    cfg.rules = { stocks: next.rules?.stocks ?? 3, startHealth: next.rules?.startHealth ?? 100, mode: next.rules?.mode ?? cfg.rules?.mode ?? 'classic' };
    const slots = next.slots && next.slots.length ? next.slots : cfg.slots;
    cfg.slots = slots.map((s) => ({
      fighterId: data.FIGHTERS[s.fighterId] ? s.fighterId : fighterIds[0],
      kind: s.kind === 'bot' ? 'bot' : 'human',
      level: s.level ?? 2,
    }));
  }

  function build() {
    teardown();
    const stageData = data.STAGES[cfg.stageId];
    state = sim.createMatch(cfg);
    bots = cfg.slots.map((s, i) => (s.kind === 'bot' ? mods.createBot(i, s.level ?? 2, (cfg.seed + i * 7919) >>> 0) : null));
    const localSlot = Math.max(0, cfg.slots.findIndex((s) => s.kind !== 'bot'));
    const slotInfos = state.slots.map((s, i) => ({
      fighterId: s.fighterId,
      kind: s.kind,
      tag: s.kind === 'bot' ? 'CPU' + (i + 1) : (settings.profile && settings.profile.name) || 'YOU',
      color: (cfg.rules && cfg.rules.mode === 'yoink')
        ? (i === Math.max(0, cfg.slots.findIndex((x) => x.kind !== 'bot'))
            ? (s.team === 'red' ? 0xff5a6e : 0x4e8bff)
            : (s.team === 'red' ? 0xffa3ad : 0xa3c9ff))
        : undefined,
    }));
    pres = createPresentation({ mods, ctx, settings, render, scene, audio, hud, ui, stageData, slotInfos, localSlot });
    let colors = pres.colors;
    if (cfg.rules && cfg.rules.mode === 'yoink') {
      colors = state.slots.map((sl, i) => {
        const isLocal = i === localSlot;
        if (sl.team === 'red') return isLocal ? 0xff5a6e : 0xffa3ad;
        return isLocal ? 0x4e8bff : 0xa3c9ff;
      });
      pres.colors = colors;
    }
    vm.setMeta({ tags: pres.tags, colors, localSlot });
    vm.reset();
    pres.onResults = () => { if (ui) ui.show('results', pres.results(state, { mode: cfg.rules.mode === 'yoink' ? 'yoink' : 'offline' })); };
    over = false;
    lastView = null;
    return pres;
  }

  function teardown() {
    if (pres) { pres.teardown(); pres = null; }
    state = null;
    bots = null;
    lastView = null;
  }

  /** One simulation tick. */
  function tick() {
    if (!state) return;
    vm.beforeTick(state);
    const inputs = new Array(state.slots.length);
    for (let i = 0; i < state.slots.length; i++) {
      if (bots[i]) inputs[i] = bots[i].think(state);
      else if (i === pres.localSlot) inputs[i] = latch.consume();
      else inputs[i] = sim.NO_INPUT;
    }
    sim.step(state, inputs);
    if (hud.pushInput && inputs[pres.localSlot]) hud.pushInput(pres.localSlot, inputs[pres.localSlot]);
    if (state.phase === 'over') over = true;
    pres.drain(state.events, lastView);
    state.events.length = 0;
  }

  /** One rendered frame, interpolated between the last two simulation states. */
  function frame(dt, alpha) {
    if (!state) return;
    const view = vm.build(state, alpha, scene.cameraInfo);
    lastView = view;
    pres.frame(view, dt);
  }

  return {
    configure,
    build,
    teardown,
    tick,
    frame,
    get cfg() { return { ...cfg, slots: cfg.slots.map((s) => ({ ...s })) }; },
    get state() { return state; },
    get over() { return over; },
    get presentation() { return pres; },
    get camera() { return pres ? pres.camera : null; },
    setViewport(w, h) { if (pres) pres.setViewport(w, h); },
  };
}
