// One online match. The net client owns prediction, reconciliation and snapshot interpolation;
// this controller only turns its `sample()` into the same view model the offline path builds,
// and routes its deduplicated events into the same presentation layer.

import { createViewModel } from './viewmodel.js';
import { createPresentation } from './presentation.js';

export function createOnlineMatch({ mods, ctx, settings, net, audio, hud, ui, render, scene }) {
  const { data } = mods;
  const vm = createViewModel();
  let pres = null;
  let lastView = null;
  let lastSample = null;
  let over = false;
  let sawMatchEnd = false;
  const offs = [];

  /** `msg` is the net client's `match_start` payload. */
  function build(msg) {
    teardown();
    const st = net.state();
    const m = st.match || msg || {};
    const stageData = data.STAGES[m.stageId] || data.STAGES[Object.keys(data.STAGES)[0]];
    if (!stageData) return null;
    const slots = m.slots || [];
    const players = st.players || [];
    const localSlot = st.localSlot ?? -1;
    const slotInfos = slots.map((s, i) => {
      const p = players.find((x) => x.playerId === s.playerId) || {};
      const bot = s.kind === 'bot' || p.isBot;
      return {
        fighterId: data.FIGHTERS[s.fighterId] ? s.fighterId : Object.keys(data.FIGHTERS)[0],
        kind: bot ? 'bot' : 'human',
        tag: p.name || (bot ? 'CPU' + (i + 1) : 'P' + (i + 1)),
      };
    });
    pres = createPresentation({
      mods, ctx, settings, render, scene, audio, hud, ui, stageData, slotInfos,
      localSlot: Math.max(0, localSlot),
    });
    let colors = pres.colors;
    if (yoink) {
      colors = slots.map((sl, i) => (i === Math.max(0, localSlot) ? (sl.team === 'red' ? 0xff5a6e : 0x4e8bff) : (sl.team === 'red' ? 0xffa3ad : 0xa3c9ff)));
      pres.colors = colors;
    }
    vm.setMeta({ tags: pres.tags, colors, localSlot: Math.max(0, localSlot) });
    vm.reset();
    over = false;
    sawMatchEnd = false;
    lastSample = null;
    lastView = null;
    pres.onResults = () => {
      if (ui && lastSample) ui.show('results', pres.results(lastSample, { mode: yoink ? 'yoink' : 'online' }));
    };

    const off = (name, fn) => {
      const o = net.on ? net.on(name, fn) : null;
      if (typeof o === 'function') offs.push(o);
    };
    off('events', (payload) => {
      if (!pres || !payload || !Array.isArray(payload.ev)) return;
      for (const e of payload.ev) if (e.type === 'match_end') sawMatchEnd = true;
      pres.drain(payload.ev, lastView);
    });
    off('match_end', (payload) => {
      over = true;
      if (pres && !sawMatchEnd) {
        sawMatchEnd = true;
        pres.drain([{ type: 'match_end', winner: payload && payload.winner, draw: payload && payload.draw }], lastView);
      }
    });
    return pres;
  }

  function teardown() {
    for (const o of offs) { try { o(); } catch { /* already gone */ } }
    offs.length = 0;
    if (pres) { pres.teardown(); pres = null; }
    lastView = null;
    lastSample = null;
  }

  function frame(dt) {
    if (!pres) return;
    net.update(dt * 1000);
    const sample = net.sample();
    if (!sample) return;
    lastSample = sample;
    const view = vm.build(sample, sample.alpha ?? 1, scene.cameraInfo, { interpolate: false });
    lastView = view;
    pres.frame(view, dt);
  }

  return {
    build,
    teardown,
    frame,
    get presentation() { return pres; },
    get over() { return over; },
    get sample() { return lastSample; },
    get camera() { return pres ? pres.camera : null; },
    setViewport(w, h) { if (pres) pres.setViewport(w, h); },
  };
}
