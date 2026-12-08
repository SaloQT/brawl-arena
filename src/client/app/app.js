// The app shell: builds the render context, wires every other worker's module through the
// contract's factory names, and owns the lobby -> match -> results flow plus the fixed-step loop.

import * as THREE from 'three';
import { createSettings } from './settings.js';
import { loadModules } from './mods.js';
import { createLoop } from './loop.js';
import { createInputLatch } from './latch.js';
import { createOfflineMatch } from './match.js';
import { createOnlineMatch } from './netmatch.js';
import { bridgeNet } from './netbridge.js';
import { createRenderer } from '../render/renderer.js';
import { createScene } from '../render/scene.js';
import { createLighting } from '../render/lighting.js';
import { createMaterials, PLAYER_COLORS } from '../render/materials.js';
import { createAssets } from '../render/assets.js';
import { resolveTier } from '../render/quality.js';

const DEFAULT_SEED = 20261204;

function roomUrl() {
  const fromEnv = import.meta.env && import.meta.env.VITE_ROOM_URL;
  if (fromEnv) return fromEnv;
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return proto + '://' + window.location.host + '/room';
}

export async function createApp(dom) {
  const { canvas, hudRoot, uiRoot, bootEl, bootMsg, bootBar, fatalEl } = dom;
  const progress = (msg, pct) => {
    if (bootMsg) bootMsg.textContent = msg;
    if (bootBar) bootBar.style.width = Math.round(pct * 100) + '%';
  };
  const fail = (msg) => {
    if (bootEl) bootEl.dataset.state = 'error';
    if (bootMsg) bootMsg.textContent = msg;
    if (fatalEl) { fatalEl.style.display = 'block'; fatalEl.textContent = msg; }
  };

  const settings = createSettings();
  const t0 = performance.now();
  const marks = {};
  progress('Loading modules…', 0.15);
  const mods = await loadModules();
  marks.modulesMs = performance.now() - t0;
  for (const w of mods.warnings) console.warn('[shell] ' + w);
  // Rigs read their move timing from the same data the simulation uses.
  if (typeof mods.registerFighterData === 'function') {
    try { mods.registerFighterData(mods.data.FIGHTERS); }
    catch (err) { console.warn('[shell] registerFighterData failed', err); }
  }

  progress('Starting renderer…', 0.35);
  let render;
  try {
    render = createRenderer(canvas, settings.get());
  } catch (err) {
    const friendly = err && err.code === 'NO_WEBGL2'
      ? 'This browser cannot start WebGL 2, which Brawl Arena Online needs. Try a current Chromium, Firefox or Safari with hardware acceleration enabled.'
      : 'The renderer failed to start: ' + (err && err.message ? err.message : err);
    if (err) err.userMessage = friendly;
    fail(friendly);
    throw err;
  }

  marks.rendererMs = performance.now() - t0;
  const scene = createScene();
  const materials = createMaterials();
  const lighting = createLighting(scene.scene, render.tier);
  const assets = createAssets({ render, materials, lighting });

  // Presentation-only randomness (particles, jitter). Never read by the simulation.
  let rngState = 0x2f6e2b1;
  const rng = () => {
    rngState ^= rngState << 13; rngState >>>= 0;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5; rngState >>>= 0;
    return (rngState || 1) / 4294967296;
  };

  const ctx = {
    THREE,
    scene: scene.scene,
    camera: scene.camera,
    cameraInfo: scene.cameraInfo,
    layers: scene.layers,
    parallax: scene.parallax,
    assets,
    palette: { players: PLAYER_COLORS },
    settings,
    rng,
    lighting,
    materials,
    data: mods.data,
    stageData: null,
    onImpulse: null,
  };
  Object.defineProperty(ctx, 'quality', { get: () => render.tier });
  Object.defineProperty(ctx, 'post', { get: () => render.post });

  progress('Wiring input, audio and views…', 0.55);
  const input = mods.createInput(settings);
  const latch = createInputLatch(input, mods.sim.NO_INPUT);
  const audio = mods.createAudio(settings);
  const hud = mods.createHud(hudRoot, ctx);
  if (hud.setData) hud.setData({ FIGHTERS: mods.data.FIGHTERS, STAGES: mods.data.STAGES, TUNING: mods.data.TUNING, ITEMS: mods.data.ITEMS });
  if (hud.setPractice) hud.setPractice({ enabled: !!(settings.debug && settings.debug.practiceOverlay) });
  const setPracticeOverlay = (on) => {
    settings.set({ debug: { practiceOverlay: !!on } });
    if (hud.setPractice) hud.setPractice({ enabled: !!on });
  };

  let net = null;
  if (!import.meta.env.OFFLINE_EXPORT && mods.createNetClient) {
    try {
      // The net client polls input once per simulation tick it runs, so it consumes the latch.
      net = mods.createNetClient(roomUrl(), { sim: mods.sim, pollInput: () => latch.consume(), settings });
    } catch (err) { console.warn('[shell] net client unavailable:', err); }
  }

  // `ui` reads room state and subscribes to net events through this bridged handle; shell's own
  // match wiring keeps using the raw client.
  const netApi = net ? bridgeNet(net) : null;

  const api = {
    settings,
    data: mods.data,
    audio,
    input,
    net: netApi,
    bindings: () => (input.bindings ? input.bindings() : null),
    preview: { buildFighter: mods.buildFighter, poseFor: mods.poseFor },
    buildFighter: mods.buildFighter,
    poseFor: mods.poseFor,
    modules: mods.status,
  };
  const ui = mods.createUi(uiRoot, ctx, api);

  const offline = createOfflineMatch({ mods, ctx, settings, latch, audio, hud, ui, render, scene, seed: DEFAULT_SEED });
  const online = net ? createOnlineMatch({ mods, ctx, settings, net, audio, hud, ui, render, scene }) : null;
  let active = null; // the match controller currently driving the frame
  let lobbyStage = null;
  let time = 0;

  /** Connection plate: hidden for offline practice, live room state while an online match runs. */
  function syncConnection() {
    if (!hud.setConnection) return;
    if (active !== online || !net) { hud.setConnection(null); return; }
    const s = net.state();
    hud.setConnection({
      state: s.connected ? 'online' : 'offline',
      room: s.roomCode || null,
      ping: s.rttMs ?? null,
    });
  }
  if (net && net.on) {
    for (const ev of ['room_state', 'snap', 'resync', 'close', 'error', 'joined', 'left']) net.on(ev, syncConnection);
  }

  function aspect() {
    const s = render.size;
    return s.cssW / Math.max(1, s.cssH);
  }

  /** The shadow map only exists when lighting actually has a caster that can be seen. */
  function syncShadowMap() {
    const on = !!(ctx.lighting && ctx.lighting.shadowsEnabled);
    if (render.renderer.shadowMap.enabled !== on) render.renderer.shadowMap.enabled = on;
  }

  function clearLobbyBackdrop() {
    if (lobbyStage) { lobbyStage.dispose?.(); lobbyStage = null; }
  }

  function showLobbyBackdrop() {
    clearLobbyBackdrop();
    const id = settings.last && settings.last.stageId && mods.data.STAGES[settings.last.stageId]
      ? settings.last.stageId
      : Object.keys(mods.data.STAGES)[0];
    const stageData = mods.data.STAGES[id];
    if (!stageData) return;
    scene.setBaseView(stageData.view);
    lobbyStage = mods.buildStage(stageData, ctx);
    ctx.scene.add(lobbyStage.group);
    scene.applyRect(scene.baseRect(), aspect());
  }

  function startOffline(cfg) {
    clearLobbyBackdrop();
    if (active && active !== offline) active.teardown();
    offline.configure({ seed: DEFAULT_SEED, ...cfg });
    offline.build();
    active = offline;
    loop.setPaused(false);
    syncShadowMap();
    syncConnection();
    ui.hide();
    assets.warm(scene.scene, scene.camera); // compile every program before the countdown
  }

  function startOnline(msg) {
    if (!online) return;
    clearLobbyBackdrop();
    if (active && active !== online) active.teardown();
    if (!online.build(msg)) return;
    active = online;
    loop.setPaused(false);
    syncShadowMap();
    syncConnection();
    ui.hide();
    assets.warm(scene.scene, scene.camera);
  }

  if (net && net.on) {
    net.on('match_start', (msg) => startOnline(msg));
    const resetToLobby = () => {
      if (active === online) {
        try { active.teardown(); } catch {}
        active = null;
      }
      loop.setPaused(false);
      syncShadowMap();
      syncConnection();
      showLobbyBackdrop();
      ui.show('lobby');
    };
    net.on('session_reset', resetToLobby);
    net.on('reconnect_failed', resetToLobby);
  }

  function pause() {
    if (!active) return;
    // An online room cannot be held: show the menu, keep the room running.
    if (active === offline) loop.setPaused(true);
    audio.play('pause', {});
    ui.show('pause', { mode: active === online ? 'online' : 'offline' });
  }

  function resume() {
    if (active === offline) loop.setPaused(false);
    ui.hide();
  }

  function restart(payload) {
    if (!active) return;
    if (active === online) { net.rematch?.(); return; }
    startOffline({ ...offline.cfg, seed: offline.cfg.seed });
    void payload;
  }

  function quit(d) {
    const wasOnline = active === online;
    if (active) { active.teardown(); active = null; }
    loop.setPaused(false);
    syncShadowMap();
    syncConnection();
    if (wasOnline && net && net.leaveRoom && !(d && d.keepRoom)) { try { net.leaveRoom(); } catch { /* room already gone */ } }
    showLobbyBackdrop();
    if (d && d.to && d.to !== 'lobby') ui.show(d.to, d);
    else ui.show('lobby');
  }

  /** True while an online room is open; an offline match must never start behind its back. */
  function roomOpen() {
    if (!net || !net.state) return false;
    try { return !!net.state().room; } catch { return false; }
  }

  ui.on('start-match', (cfg) => {
    if (cfg && cfg.mode === 'online') { if (net && net.startMatch) net.startMatch(); return; }
    if (roomOpen()) {
      // The picker was opened in its offline flavour while a room is live (#154). Never start a
      // local match behind the room: apply the picked stage to the room (host only) and return
      // to the room panel, where the room's own Start match button lives. The server does not
      // require players to be ready, so shell must not start the room on a practice click.
      const s = net.state();
      if (s.isHost && cfg && cfg.stageId && net.setStage) {
        try { net.setStage(cfg.stageId); } catch { /* server rejects unknown stages */ }
      }
      ui.show('lobby', {});
      return;
    }
    startOffline(cfg || {});
  });
  ui.on('stage-picked', (d) => {
    if (!roomOpen() || !d || !d.stageId || !net.setStage) return;
    const s = net.state();
    if (s.isHost) { try { net.setStage(d.stageId); } catch { /* server rejects unknown stages */ } }
  });
  ui.on('resume', resume);
  ui.on('restart', restart);
  ui.on('rematch', restart);
  ui.on('quit', quit);
  ui.on('menu', pause);
  ui.on('settings', (d) => { if (d && d.settings) settings.set(d.settings); });
  ui.on('room-request', (d) => {
    if (!net || !d || !d.action) return;
    const fn = net[d.action];
    if (typeof fn !== 'function') return;
    try { const r = fn.call(net, d.value ?? d.code); if (r && r.catch) r.catch(() => {}); }
    catch (err) { console.warn('[shell] room request failed', err); }
  });

  settings.onChange((state, changed) => {
    if (changed.some((k) => k.startsWith('graphics'))) {
      render.setTier(resolveTier(state, render.gpu));
      if (active) {
        active.setViewport(render.size.cssW, render.size.cssH);
        if (active.presentation && active.presentation.applyShadows) active.presentation.applyShadows();
      }
      syncShadowMap();
      // A tier change rebuilds the composer and can flip shadow defines, so the new programs are
      // compiled off the critical path and then pushed through one real frame. Without this a
      // switch costs a ~1 s frame in the middle of a match (qa #155).
      const warm = () => assets.warm(scene.scene, scene.camera);
      if (render.renderer.compileAsync) render.renderer.compileAsync(scene.scene, scene.camera).then(warm, warm);
      else warm();
    }
    if (changed.some((k) => k.startsWith('accessibility')) && active && active.camera && active.camera.setReducedMotion) {
      active.camera.setReducedMotion(!!state.accessibility.reducedMotion);
    }
  });

  function onResize() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    render.resize(w, h);
    if (active) active.setViewport(w, h);
    else scene.applyRect(scene.baseRect(), aspect());
  }
  window.addEventListener('resize', onResize);
  onResize();

  const loop = createLoop({
    tickHz: mods.sim.TICK_HZ,
    step: () => { if (active === offline) offline.tick(); },
    frame: (dt, alpha) => {
      time += dt;
      latch.poll();
      // `ui` owns the menu / mute / rematch keys; drain input's edge latch so it cannot fire late.
      if (input.pollUi) input.pollUi();
      if (online && active === online) online.frame(dt);
      else if (active === offline) offline.frame(dt, alpha);
      else {
        if (lobbyStage) lobbyStage.update(dt, time);
        scene.applyRect(scene.baseRect(), aspect());
      }
      render.beginFrame();
      render.render(scene.scene, scene.camera);
      assets.runDeferred(4);
    },
  });

  progress('Building lobby…', 0.8);
  showLobbyBackdrop();
  assets.warm(scene.scene, scene.camera);
  ui.show('lobby');
  try {
    const params = new URLSearchParams(location.search);
    const code = params.get('room');
    if (code && net && typeof net.joinRoom === 'function') net.joinRoom(code);
  } catch { /* ignore */ }
  loop.start();
  progress('Ready', 1);
  if (bootEl) bootEl.dataset.state = 'ready';
  marks.readyMs = performance.now() - t0;

  const app = {
    ctx, mods, render, scene, settings, loop, audio, input, ui, hud, net, api,
    offline, online,
    boot: marks,
    startMatch: startOffline,
    startOnline,
    pause, resume, restart, quit, setPracticeOverlay,
    get match() { return active || offline; },
    get presentation() { return active ? active.presentation : null; },
    get matchActive() { return !!active; },
    perf() {
      return {
        boot: marks,
        tier: render.tier.id,
        gpu: render.gpu,
        buffer: render.size,
        drawCalls: render.stats.calls,
        triangles: render.stats.triangles,
        programs: render.stats.programs,
        geometries: render.stats.geometries,
        textures: render.stats.textures,
        frames: loop.stats.frames,
        ticks: loop.stats.ticks,
        droppedTicks: loop.stats.droppedTicks,
        frameIntervals: loop.percentiles(),
        assets: assets.stats(),
        modules: mods.status,
      };
    },
    measureShadows(opts = {}) {
      const p = active && active.presentation;
      return lighting.measureShadows({
        renderer: render.renderer,
        camera: scene.camera,
        frames: opts.frames ?? 40,
        mapSize: opts.mapSize ?? 1024,
        bounds: p ? p.stageData.view : undefined,
      });
    },
  };
  window.__brawl = app;
  return app;
}
