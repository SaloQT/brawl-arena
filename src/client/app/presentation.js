// Everything that turns simulation state into a picture and a sound: the stage, the rigs, fx,
// the camera, the HUD and the event -> cue mapping. Both match controllers (offline and online)
// use this, so a cue can never differ between them.

const RESULT_DELAY = 1.6; // seconds of presentation time between match_end and the results screen

export function createPresentation({ mods, ctx, settings, render, scene, audio, hud, ui, stageData, slotInfos, localSlot }) {
  const colors = slotInfos.map((s, i) => (typeof s.color === 'number' ? s.color : ctx.palette.players[i % ctx.palette.players.length]));
  const tags = slotInfos.map((s, i) => s.tag || (s.kind === 'bot' ? 'CPU' + (i + 1) : 'YOU'));
  const stats = slotInfos.map(() => ({ kos: 0, damageDealt: 0, damageTaken: 0, eliminatedAt: -1 }));

  scene.setBaseView(stageData.view);
  if (stageData.theme && stageData.theme.lighting && ctx.lighting) ctx.lighting.setTheme(stageData.theme.lighting);
  if (stageData.theme && stageData.theme.haze !== undefined) scene.setHaze(stageData.theme.haze, -80, -520);

  const stage = mods.buildStage(stageData, ctx);
  ctx.scene.add(stage.group);

  const camera = mods.createCamera(stageData, settings);
  const size = render.size;
  if (camera.setViewport) camera.setViewport(size.cssW, size.cssH);
  else if (camera.setAspect) camera.setAspect(size.cssW / Math.max(1, size.cssH));

  const fx = mods.createFx(ctx);
  if (fx.setStage) fx.setStage(stageData);
  if (hud.setStage) hud.setStage(stageData);
  if (hud.hideResults) hud.hideResults();
  ctx.stageData = stageData;

  const fighters = slotInfos.map((s, i) => {
    const rig = mods.buildFighter(s.fighterId, ctx);
    if (rig.setTint) rig.setTint(colors[i]);
    ((ctx.layers && ctx.layers.actors) || ctx.scene).add(rig.group);
    return rig;
  });

  if (audio.setBounds) audio.setBounds(stageData.blast);
  if (audio.startMusic) audio.startMusic(stageData.id);
  ctx.onImpulse = (dx, dy, mag) => camera.impulse(dx, dy, mag);

  /** Dynamic shadows are a real caster when the tier asks for them, and nothing otherwise. */
  const isLit = (m) => !!(m && (m.isMeshToonMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.isMeshStandardMaterial));
  function applyShadows() {
    if (!ctx.lighting || !ctx.lighting.setShadows) return;
    const want = !!ctx.quality.shadows;
    // A baked, unlit stage cannot receive a shadow, so enabling the map would only cost frame
    // time. The setting then stays off and `shadowsUnsupported` says why.
    let litReceiver = false;
    stage.group.traverse((o) => {
      if (!o.isMesh || litReceiver) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (isLit(m)) litReceiver = true;
    });
    ctx.lighting.shadowsUnsupported = want && !litReceiver;
    ctx.lighting.setShadows(want && litReceiver, {
      bounds: stageData.view,
      casters: fighters.map((f) => f.group),
      receivers: [stage.group],
    });
  }
  applyShadows();

  let time = 0;
  let resultTimer = -1;
  let onResults = null;

  function rumble(strong, weak, ms) {
    try {
      if (!('getGamepads' in navigator)) return;
      const pads = navigator.getGamepads();
      for (let i = 0; i < pads.length; i++) {
        const p = pads[i];
        if (!p || !p.vibrationActuator) continue;
        const a = p.vibrationActuator;
        if (typeof a.playEffect === 'function') a.playEffect('dual-rumble', { startDelay: 0, duration: ms, strongMagnitude: strong, weakMagnitude: weak }).catch(() => {});
        else if (typeof a.pulse === 'function') a.pulse(Math.max(strong, weak), ms).catch(() => {});
      }
    } catch {}
  }

  /** Route simulation events to fx, HUD and audio. */
  function drain(events, view) {
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (fx.handle) fx.handle(e, view);
      if (hud.handle) hud.handle(e, view);
      switch (e.type) {
        case 'hit':
          if (e.attacker >= 0 && stats[e.attacker]) stats[e.attacker].damageDealt += e.damage || 0;
          if (stats[e.target]) stats[e.target].damageTaken += e.damage || 0;
          audio.play(e.heavy ? 'hit_heavy' : 'hit_light', { x: e.x, y: e.y, heavy: e.heavy });
          if (e.attacker === localSlot) { audio.play('hit_confirm', { x: e.x, y: e.y }); rumble(e.heavy ? 0.35 : 0.2, e.heavy ? 0.2 : 0.1, e.heavy ? 120 : 70); }
          if (e.target === localSlot) rumble(e.heavy ? 0.8 : 0.5, e.heavy ? 0.6 : 0.3, e.heavy ? 180 : 100);
          break;
        case 'ko':
          if (view && view.slots && view.slots[e.slot] && view.slots[e.slot].lastHitBy != null && stats[view.slots[e.slot].lastHitBy]) {
            stats[view.slots[e.slot].lastHitBy].kos++;
          }
          audio.play(e.cause === 'ringout' ? 'ko_ringout' : 'ko_health', { x: e.x, y: e.y, dirX: e.dirX, dirY: e.dirY, cause: e.cause });
          if (e.slot === localSlot) rumble(1.0, 0.8, 220);
          break;
        case 'stock_lost': audio.play('stock_lost', { x: e.x, y: e.y }); break;
        case 'eliminated':
          if (stats[e.slot]) stats[e.slot].eliminatedAt = e.t ?? 0;
          audio.play('eliminated', {});
          break;
        case 'respawn': audio.play('respawn', { x: e.x, y: e.y }); break;
        case 'jump': audio.play('jump', { x: e.x, y: e.y }); break;
        case 'dash':
          if (e.slot === localSlot) rumble(0.15, 0.4, 70);
          audio.play('jump', { x: e.x, y: e.y });
          break;
        case 'double_jump': audio.play('double_jump', { x: e.x, y: e.y }); break;
        case 'land': audio.play(e.speed > 9 ? 'land_hard' : 'land', { x: e.x, y: e.y, intensity: Math.min(1, (e.speed || 0) / 12) }); break;
        case 'pickup': audio.play('pickup', { x: e.x, y: e.y }); break;
        case 'spawn_item': audio.play('item_spawn', { x: e.x, y: e.y }); break;
        case 'item_use': audio.play('item_use_' + e.kind, { x: e.x, y: e.y, kind: e.kind }); break;
        case 'item_break': audio.play('item_break', {}); break;
        case 'charge_start': audio.play('charge_start', { duration: 1 }); break;
        case 'charge_ready': audio.play('charge_ready', {}); break;
        case 'charge_release': audio.play('charge_release', {}); break;
        case 'projectile_spawn': audio.play('projectile_release', { x: e.x, y: e.y }); break;
        case 'projectile_hit': audio.play('projectile_hit', { x: e.x, y: e.y }); break;
        case 'projectile_expire': audio.play('projectile_expire', { x: e.x, y: e.y }); break;
        case 'explosion': audio.play('explosion', { x: e.x, y: e.y }); break;
        case 'countdown':
          audio.play('countdown', {});
          // `hud.handle` owns these banners; only announce when no HUD event path exists.
          if (!hud.handle) hud.announce(String(e.n));
          break;
        case 'fight_start':
          audio.play('fight_start', {});
          if (!hud.handle) hud.announce('FIGHT!');
          break;
        case 'match_end':
          resultTimer = RESULT_DELAY;
          audio.play(e.draw ? 'match_draw' : 'match_end', {});
          if (!hud.handle) hud.announce(e.draw ? 'DRAW' : 'GAME!');
          break;
        default: break;
      }
    }
  }

  /** One rendered frame: pose the rigs, move the camera, advance fx and the HUD. */
  function frame(view, dt) {
    time += dt;
    for (let i = 0; i < view.slots.length; i++) {
      const vs = view.slots[i];
      const rig = fighters[i];
      if (!rig) continue;
      rig.group.position.x = vs.x;
      rig.group.position.y = vs.y;
      // Facing is mirrored once inside the rig (pivot scale.x from `extras.facing`,
      // or root scale.x on rigs that mirror themselves). Do NOT also mirror
      // `rig.group.scale.x` here: a second flip would cancel the first and the
      // fighter would never turn around, and assigning ±1 would clobber the rig's
      // fitted uniform scale. `s.facing` already tracks the direction they're walking.
      const p = mods.poseFor(vs);
      rig.setPose(p.pose, p.t, p.extras || {});
      rig.update(dt);
    }
    stage.update(dt, time);

    const focus = [];
    for (const vs of view.slots) {
      if (!vs.eliminated && vs.respawnTicks === 0) {
        focus.push({
          x: vs.x,
          y: vs.y,
          vx: vs.vx,
          vy: vs.vy,
          h: vs.h,
          alive: true,
          local: vs.slot === localSlot,
        });
      }
    }
    camera.update(focus, dt);
    scene.applyRect(camera.viewRect(), render.size.cssW / Math.max(1, render.size.cssH));
    scene.applyShake(camera.shake);

    if (fx.frame) fx.frame(view, dt);
    else fx.update(dt);
    if (fx.takeImpulse) {
      const im = fx.takeImpulse();
      if (im && im.any) camera.impulse(im.dx, im.dy, im.mag);
    }
    if (audio.setListener) audio.setListener({ x: scene.cameraInfo.x, y: scene.cameraInfo.y });

    hud.update(view, scene.cameraInfo);
    if (hud.tick) hud.tick(dt);

    if (resultTimer > 0) {
      resultTimer -= dt;
      if (resultTimer <= 0 && onResults) onResults();
    }
  }

  /** Results payload in the shape `ui` renders (#21). */
  function results(state, extra = {}) {
    const order = state.slots.slice().sort((a, b) => {
      if (a.eliminated !== b.eliminated) return a.eliminated ? 1 : -1;
      if (a.eliminated && b.eliminated) return (stats[b.slot].eliminatedAt || 0) - (stats[a.slot].eliminatedAt || 0);
      if (b.stocks !== a.stocks) return b.stocks - a.stocks;
      return b.health - a.health;
    });
    const place = new Map(order.map((sl, i) => [sl.slot, i + 1]));
    return {
      mode: extra.mode || 'offline',
      winner: state.winner ?? null,
      draw: state.winner == null,
      slots: state.slots.map((sl, i) => ({
        slot: sl.slot,
        fighterId: sl.fighterId,
        tag: tags[i],
        playerColor: colors[i],
        kind: slotInfos[i].kind,
        stocks: sl.stocks,
        health: sl.health,
        eliminated: sl.eliminated,
        kos: stats[i].kos,
        damageDealt: Math.round(stats[i].damageDealt),
        damageTaken: Math.round(stats[i].damageTaken),
        place: place.get(sl.slot) || 0,
        isLocal: sl.slot === localSlot,
      })),
      localSlot,
      // `ui` reads "spectating" as "the match is still running and you are out of it"; on the
      // post-match screen the local player being eliminated must not hide the winner.
      spectating: !!state.slots[localSlot] && state.slots[localSlot].spectator && state.phase !== 'over',
      canRematch: extra.canRematch !== false,
      status: 'finished',
    };
  }

  function teardown() {
    if (ctx.lighting && ctx.lighting.setShadows) ctx.lighting.setShadows(false, {});
    for (const rig of fighters) rig.dispose?.();
    stage.dispose?.();
    fx.dispose?.();
    if (hud.clear) hud.clear();
    if (audio.stopMusic) audio.stopMusic();
    ctx.onImpulse = null;
    ctx.stageData = null;
  }

  return {
    stageData, stage, camera, fx, fighters, tags, colors, localSlot, stats,
    drain, frame, results, teardown, applyShadows,
    set onResults(fn) { onResults = fn; },
    setViewport(w, h) {
      if (camera.setViewport) camera.setViewport(w, h);
      else if (camera.setAspect) camera.setAspect(w / Math.max(1, h));
    },
  };
}
