// Browser / Node client for the authoritative room server.
//
// Contract surface (`createNetClient(url, opts)`):
//   connect(), createRoom(), joinRoom(code), leaveRoom(), setReady(bool),
//   setFighter(id), setStage(id), addBot(fighterId), removeBot(index),
//   startMatch(), rematch(), requestResync(), update(dtMs), sample(), state(),
//   on(event, fn), off(event, fn), metrics(), close()
//
// The client predicts the local fighter's movement and action startup, reconciles every
// snapshot by restoring acknowledged state and replaying pending inputs, interpolates
// everything else from a bounded snapshot buffer, and takes all irreversible feedback
// (hits, knockback, stocks, item claims, results) from deduplicated server events.
//
// Everything is injectable (WebSocket, sim, clock, input poller) so tools/netlab can
// drive this exact code with Node `ws` clients.

import { C2S, S2C, TICK_HZ, decode, encode, isSnapshot, normaliseHeld } from './protocol.js';
import { ServerClock } from './clock.js';
import { SnapshotBuffer, interpolateList, interpolateSlot } from './interpolation.js';
import { EventDeduper } from './events.js';
import { Predictor } from './prediction.js';
import { Ring } from './metrics.js';

const DEFAULT_MAX_CATCH_UP = 5;
const DEFAULT_RECONNECT_ATTEMPTS = 12;

export function createNetClient(url, opts = {}) {
  const now = opts.now || (() => performance.now());
  const WS = opts.WebSocket || globalThis.WebSocket;
  const rand = opts.rand || Math.random;
  const pollInput = opts.pollInput || (() => ({ mx: 0, my: 0, jump: 0, attack: 0, special: 0 }));
  const maxCatchUp = opts.maxCatchUpTicks ?? DEFAULT_MAX_CATCH_UP;
  const maxReconnectAttempts = opts.maxReconnectAttempts ?? DEFAULT_RECONNECT_ATTEMPTS;
  const pingIntervalMs = opts.pingIntervalMs ?? 1000;
  /**
   * How many snapshots back to reconcile against. Reconciling against a slightly older
   * snapshot costs a few extra replayed ticks but lets the replay use the recorded remote
   * inputs for the ticks in between instead of extrapolating one stale frame. 0 disables
   * it (reconcile against the newest snapshot, pure extrapolation).
   */
  const replayHorizon = opts.replayHorizon ?? 2;

  let sim = opts.sim || null;
  let ws = null;
  let pingTimer = null;
  let reconnectTimer = null;
  let pingId = 0;
  let intentionalClose = false;
  let reconnectAttempts = 0;
  let acc = 0;
  let lastSample = null;
  let lastSampledSeq = 0;
  let awaitingFull = true;
  /** seq -> poll timestamp, for input-to-local-pose latency */
  const poseStamps = new Map();

  const listeners = new Map();
  const clock = new ServerClock(now);
  const buffer = new SnapshotBuffer(opts.snapshotBufferSize ?? 32);
  const deduper = new EventDeduper(opts.eventDedupeSize ?? 8192);
  let predictor = null;

  /**
   * The snapshot to reconcile against: `replayHorizon` snapshots behind the newest one,
   * so the replay covers ticks whose remote inputs have already been recorded.
   */
  function pickReconcileTarget() {
    const items = buffer.items;
    if (!items.length) return null;
    const idx = Math.max(0, items.length - 1 - replayHorizon);
    return items[idx].snap;
  }

  const metrics = {
    inputToPoseMs: new Ring(4096),
    inputToHitMs: new Ring(1024),
    hitTicksFromStart: new Ring(1024),
    correctionPx: new Ring(4096),
    reconcileCostMs: new Ring(1024),
    hitRenderedVsAuthPx: new Ring(1024),
    hitEventOffsetPx: new Ring(1024),
    snapshotGapMs: new Ring(2048),
    renderAheadTicks: new Ring(4096),
    counts: {
      snaps: 0,
      fullSnaps: 0,
      events: 0,
      eventsDeduped: 0,
      reconciles: 0,
      resyncs: 0,
      reconnects: 0,
      hashChecks: 0,
      hashMismatch: 0,
      snapshotHashChecks: 0,
      snapshotHashMismatch: 0,
      hits: 0,
      hitDisagreements: 0,
      largeCorrections: 0,
      inputFrames: 0,
      droppedTicks: 0,
    },
    lastSnapshotAt: 0,
  };

  const st = {
    status: 'idle',
    clientId: null,
    token: opts.token || null,
    room: null,
    match: null,
    localSlot: -1,
    spectator: false,
    lastError: null,
    roomCode: null,
  };

  let pendingRequest = null;
  let connectPromise = null;

  // ------------------------------------------------------------- plumbing

  function emit(event, payload) {
    const fns = listeners.get(event);
    if (fns) for (const fn of [...fns]) fn(payload);
  }

  function send(msg) {
    if (!ws || ws.readyState !== 1) return false;
    ws.send(encode(msg));
    return true;
  }

  function setPending(ref, resolve, reject, timeoutMs = 8000) {
    if (pendingRequest) pendingRequest.reject(new Error('superseded by another request'));
    const timer = setTimeout(() => {
      if (pendingRequest && pendingRequest.ref === ref) {
        pendingRequest = null;
        reject(new Error(`no reply to "${ref}"`));
      }
    }, timeoutMs);
    pendingRequest = { ref, resolve, reject, timer };
  }

  function settlePending(msg) {
    if (!pendingRequest) return false;
    if (msg.t === S2C.ERROR) {
      if (pendingRequest.ref && msg.ref && msg.ref !== pendingRequest.ref) return false;
      const p = pendingRequest;
      pendingRequest = null;
      clearTimeout(p.timer);
      const err = new Error(msg.message || 'request failed');
      err.code = msg.code;
      p.reject(err);
      return true;
    }
    if (msg.t === S2C.JOINED) {
      const p = pendingRequest;
      pendingRequest = null;
      clearTimeout(p.timer);
      p.resolve(msg);
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------- inbound

  function onWelcome(msg) {
    const hadSession = !!(st.room || st.match);
    st.clientId = msg.clientId;
    st.token = msg.token;
    st.status = 'open';
    reconnectAttempts = 0;
    if (msg.resumed) {
      metrics.counts.reconnects++;
      clock.reset();
      buffer.clear();
      awaitingFull = true;
    } else if (hadSession) {
      // Server lost our session (e.g. restart). Drop stale room/match state.
      st.room = null;
      st.roomCode = null;
      st.match = null;
      st.localSlot = -1;
      st.spectator = false;
      st.lastError = null;
      predictor = null;
      buffer.clear();
      deduper.clear();
      clock.reset();
      awaitingFull = true;
      acc = 0;
      lastSampledSeq = 0;
      poseStamps.clear();
      emit('session_reset', msg);
      emit('left', { code: null, reason: 'server_restart' });
    }
    emit('welcome', msg);
  }

  function onRoomState(msg) {
    st.room = msg;
    st.roomCode = msg.code;
    const me = msg.players.find((p) => p.id === st.clientId);
    if (me) {
      st.spectator = !!me.spectator;
      if (msg.mode === 'lobby') st.localSlot = -1;
    }
    emit('room_state', msg);
  }

  function onMatchStart(msg) {
    st.match = {
      tickHz: msg.tickHz || TICK_HZ,
      tickMs: 1000 / (msg.tickHz || TICK_HZ),
      snapshotEvery: msg.snapshotEvery || 2,
      seed: msg.seed,
      stageId: msg.stageId,
      rules: msg.rules,
      slots: msg.slots,
    };
    const mine = msg.slots.find((s) => s.playerId === st.clientId);
    st.localSlot = mine ? mine.slot : -1;
    st.spectator = !mine;
    predictor = new Predictor(sim, { now, ...(opts.prediction || {}) });
    buffer.clear();
    deduper.clear();
    clock.reset();
    awaitingFull = true;
    acc = 0;
    lastSampledSeq = 0;
    poseStamps.clear();
    emit('match_start', msg);
  }

  function onSnapshot(msg) {
    metrics.counts.snaps++;
    const recv = now();
    if (metrics.lastSnapshotAt) metrics.snapshotGapMs.push(recv - metrics.lastSnapshotAt);
    metrics.lastSnapshotAt = recv;
    clock.onSnapshot(msg.ts, msg.tick, st.match ? st.match.tickMs : 1000 / TICK_HZ);
    buffer.push(msg, recv);

    if (msg.full) {
      metrics.counts.fullSnaps++;
      awaitingFull = false;
      if (predictor) {
        if (!predictor.ready || !st.match) {
          predictor.hardReset(msg.s, st.localSlot);
        } else {
          // A fresh snapshot after a reconnect or a hidden tab: keep the sequence
          // counter, drop frames the server may never have applied, start clean.
          predictor.dropPending();
          predictor.hardResetKeepSeq(msg.s, st.localSlot);
        }
      }
      if (Array.isArray(msg.ev) && msg.ev.length) deliverEvents(msg.ev, msg.tick);
    } else if (awaitingFull) {
      // First snapshot of a match (or the first after a resync request).
      awaitingFull = false;
      if (predictor && !predictor.ready) predictor.hardReset(msg.s, st.localSlot);
    } else if (predictor) {
      const target = pickReconcileTarget();
      const res = target ? predictor.reconcile(target) : null;
      if (res) {
        metrics.counts.reconciles++;
        metrics.correctionPx.push(res.correctionPx);
        metrics.reconcileCostMs.push(res.costMs);
        if (res.correctionPx > 24) metrics.counts.largeCorrections++;
        if (res.hashOk !== null) {
          metrics.counts.hashChecks++;
          if (!res.hashOk) metrics.counts.hashMismatch++;
        }
        if (res.snapshotHashOk !== null) {
          metrics.counts.snapshotHashChecks++;
          if (!res.snapshotHashOk) metrics.counts.snapshotHashMismatch++;
        }
      }
    }
    emit('snap', msg);
  }

  function deliverEvents(events, tick) {
    const fresh = deduper.filter(events);
    metrics.counts.eventsDeduped += events.length - fresh.length;
    if (!fresh.length) return;
    metrics.counts.events += fresh.length;
    for (const ev of fresh) {
      if (ev.type === 'hit') onHitEvent(ev);
    }
    emit('events', { tick, ev: fresh });
  }

  function onHitEvent(ev) {
    metrics.counts.hits++;
    if (st.localSlot >= 0 && ev.attacker === st.localSlot && predictor && predictor.attackStartAt) {
      // Only attribute a hit to an attack that is plausibly still running: a predicted
      // attack the server never applied must not be charged to a later, real one.
      const age = now() - predictor.attackStartAt;
      if (age >= 0 && age <= 600) {
        metrics.inputToHitMs.push(age);
        // How much of that was the move's own startup/active window rather than the network.
        metrics.hitTicksFromStart.push(ev.t - predictor.attackStartTick);
      }
    }
    // How far is the pose the player is looking at from the authoritative pose the server
    // confirmed the hit against? Both are measured at the feet, so this is directly the
    // "delayed remote pose disagrees with a server-confirmed hit" distance. The event's
    // own x/y is the hurtbox centre, so it is only used as a staleness cross-check.
    const target = ev.target;
    const latest = buffer.latest();
    if (lastSample && latest && target >= 0 && target < lastSample.slots.length && target < latest.s.slots.length) {
      const rendered = lastSample.slots[target];
      const auth = latest.s.slots[target];
      if (rendered && auth) {
        const d = Math.hypot((rendered.x ?? 0) - (auth.x ?? 0), (rendered.y ?? 0) - (auth.y ?? 0));
        metrics.hitRenderedVsAuthPx.push(d);
        if (d > 24) metrics.counts.hitDisagreements++;
        metrics.hitEventOffsetPx.push(Math.hypot((ev.x ?? 0) - (auth.x ?? 0), (ev.y ?? 0) - (auth.y ?? 0)));
      }
    }
  }

  function onMessage(raw) {
    const msg = decode(typeof raw === 'string' ? raw : String(raw));
    if (!msg) return;
    if (settlePending(msg)) {
      if (msg.t === S2C.ERROR) {
        st.lastError = { code: msg.code, message: msg.message };
        emit('error', msg);
        return;
      }
      if (msg.t === S2C.JOINED) {
        st.roomCode = msg.code;
        st.spectator = !!msg.spectator;
        emit('joined', msg);
        return;
      }
    }
    switch (msg.t) {
      case S2C.WELCOME:
        onWelcome(msg);
        break;
      case S2C.ROOM_STATE:
        onRoomState(msg);
        break;
      case S2C.MATCH_START:
        onMatchStart(msg);
        break;
      case S2C.SNAP:
        if (isSnapshot(msg)) onSnapshot(msg);
        break;
      case S2C.EVENTS:
        if (Array.isArray(msg.ev)) deliverEvents(msg.ev, msg.tick);
        break;
      case S2C.MATCH_END:
        emit('match_end', msg);
        break;
      case S2C.PONG:
        clock.onPong(msg.cts, msg.sts);
        break;
      case S2C.RESYNC:
        metrics.counts.resyncs++;
        awaitingFull = true;
        buffer.clear();
        clock.reset();
        send({ t: C2S.RESYNC });
        emit('resync', msg);
        break;
      case S2C.ERROR:
        st.lastError = { code: msg.code, message: msg.message };
        emit('error', msg);
        break;
      case S2C.LEFT:
        st.room = null;
        st.roomCode = null;
        st.match = null;
        st.localSlot = -1;
        predictor = null;
        buffer.clear();
        emit('left', msg);
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------- socket

  function openSocket() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const socket = new WS(url);
      ws = socket;
      st.status = 'connecting';
      socket.onopen = () => {
        send({ t: C2S.HELLO, token: st.token, name: opts.name, fighterId: opts.fighterId });
        clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          send({ t: C2S.PING, id: ++pingId, cts: now() });
        }, pingIntervalMs);
        if (pingTimer.unref) pingTimer.unref();
      };
      socket.onmessage = (ev) => {
        const data = ev && 'data' in ev ? ev.data : ev;
        if (!settled) {
          const msg = decode(typeof data === 'string' ? data : String(data));
          if (msg && msg.t === S2C.WELCOME) {
            settled = true;
            resolve(msg);
          }
        }
        onMessage(data);
      };
      socket.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error('websocket error'));
        }
      };
      socket.onclose = (ev) => {
        clearInterval(pingTimer);
        pingTimer = null;
        if (ws === socket) ws = null;
        if (!settled) {
          settled = true;
          reject(new Error('websocket closed before welcome'));
        }
        st.status = intentionalClose ? 'closed' : 'reconnecting';
        emit('close', { code: ev && ev.code, reason: ev && ev.reason, intentional: intentionalClose });
        if (!intentionalClose) scheduleReconnect();
      };
    });
  }

  function scheduleReconnect() {
    if (reconnectAttempts >= maxReconnectAttempts) {
      st.status = 'closed';
      emit('reconnect_failed', { attempts: reconnectAttempts });
      return;
    }
    const delay = Math.min(4000, 250 * 2 ** reconnectAttempts) * (0.75 + rand() * 0.5);
    reconnectAttempts++;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      if (intentionalClose) return;
      openSocket().catch(() => {
        /* onclose already scheduled the next attempt */
      });
    }, delay);
    if (reconnectTimer.unref) reconnectTimer.unref();
  }

  async function ensureSim() {
    if (sim) return sim;
    sim = await import('../../sim/index.js');
    return sim;
  }

  // ------------------------------------------------------------- public API

  async function connect() {
    if (connectPromise) return connectPromise;
    intentionalClose = false;
    connectPromise = (async () => {
      await ensureSim();
      const welcome = await openSocket();
      return welcome;
    })();
    try {
      return await connectPromise;
    } catch (err) {
      connectPromise = null;
      throw err;
    }
  }

  function request(ref, msg) {
    return new Promise((resolve, reject) => {
      setPending(ref, resolve, reject);
      if (!send(msg)) {
        if (pendingRequest) {
          clearTimeout(pendingRequest.timer);
          pendingRequest = null;
        }
        reject(new Error('not connected'));
      }
    });
  }

  async function createRoom(extra = {}) {
    if (extra.name != null) opts.name = extra.name;
    if (extra.fighterId != null) opts.fighterId = extra.fighterId;
    await connect();
    return request(C2S.CREATE_ROOM, {
      t: C2S.CREATE_ROOM,
      name: extra.name ?? opts.name,
      fighterId: extra.fighterId ?? opts.fighterId,
    });
  }

  async function joinRoom(code, extra = {}) {
    if (extra.name != null) opts.name = extra.name;
    if (extra.fighterId != null) opts.fighterId = extra.fighterId;
    await connect();
    return request(C2S.JOIN_ROOM, {
      t: C2S.JOIN_ROOM,
      code: String(code || '').toUpperCase(),
      name: extra.name ?? opts.name,
      fighterId: extra.fighterId ?? opts.fighterId,
    });
  }

  function leaveRoom() {
    send({ t: C2S.LEAVE_ROOM });
    st.room = null;
    st.roomCode = null;
    st.match = null;
    st.localSlot = -1;
    predictor = null;
    buffer.clear();
    return true;
  }

  function backToLobby() {
    return send({ t: C2S.BACK_TO_LOBBY });
  }

  function setReady(ready = true) {
    return send({ t: C2S.SET_READY, ready: !!ready });
  }

  function setFighter(fighterId) {
    return send({ t: C2S.SET_FIGHTER, fighterId });
  }

  function setStage(stageId) {
    return send({ t: C2S.SET_STAGE, stageId });
  }

  function setMode(mode) {
    return send({ t: C2S.SET_MODE, mode });
  }

  function addBot(fighterId) {
    return send({ t: C2S.ADD_BOT, fighterId });
  }

  function removeBot(index) {
    return send({ t: C2S.REMOVE_BOT, index });
  }

  function startMatch() {
    return send({ t: C2S.START_MATCH });
  }

  function rematch() {
    return send({ t: C2S.REMATCH });
  }

  function requestResync() {
    awaitingFull = true;
    buffer.clear();
    clock.reset();
    return send({ t: C2S.RESYNC });
  }

  /** Fixed-step the local simulation and send this frame's inputs. */
  function update(dtMs) {
    if (!st.match || !predictor || !predictor.ready) return 0;
    predictor.decay(dtMs);
    // A spectator predicts nothing and sends nothing.
    if (st.localSlot < 0) return 0;
    const tickMs = st.match.tickMs;
    acc += Math.min(Math.max(dtMs, 0), 250);
    let steps = 0;
    const frames = [];
    while (acc >= tickMs && steps < maxCatchUp) {
      acc -= tickMs;
      steps++;
      const t0 = now();
      const held = normaliseHeld(pollInput());
      const seq = predictor.pushInput(held, t0);
      poseStamps.set(seq, t0);
      metrics.counts.inputFrames++;
      frames.push([seq, held.mx, held.my, held.jump, held.attack, held.special]);
    }
    if (steps === maxCatchUp && acc >= tickMs) {
      // Bounded catch-up: drop the backlog instead of spiralling.
      metrics.counts.droppedTicks += Math.floor(acc / tickMs);
      acc = 0;
    }
    if (frames.length) send({ t: C2S.INPUT, frames });
    if (poseStamps.size > 512) {
      for (const key of poseStamps.keys()) {
        if (key < lastSampledSeq) poseStamps.delete(key);
        if (poseStamps.size <= 256) break;
      }
    }
    return steps;
  }

  /** Render state: predicted local fighter, interpolated everything else. */
  function sample() {
    if (!st.match) return null;
    const latest = buffer.latest();
    if (!latest) return null;
    const delay = clock.interpDelayTicks();
    const renderTick = clock.tickNow() - delay;
    const pair = buffer.sample(renderTick);
    const a = pair ? pair.a : latest;
    const b = pair ? pair.b : null;
    const alpha = pair ? pair.alpha : 0;
    metrics.renderAheadTicks.push(renderTick - latest.tick);

    const aSlots = a.s.slots;
    const bSlots = b ? b.s.slots : null;
    const slots = new Array(aSlots.length);
    for (let i = 0; i < aSlots.length; i++) {
      const isLocal = i === st.localSlot && predictor && predictor.ready;
      if (isLocal) {
        const p = predictor.state.slots[i];
        const auth = latest.s.slots[i];
        slots[i] = {
          ...p,
          x: p.x + predictor.offset.x,
          y: p.y + predictor.offset.y,
          // Irreversible or server-decided fields always come from the newest snapshot.
          health: auth.health,
          stocks: auth.stocks,
          eliminated: auth.eliminated,
          spectator: auth.spectator,
          heldItem: auth.heldItem,
          itemAmmo: auth.itemAmmo,
          invulnTicks: auth.invulnTicks,
          respawnTicks: auth.respawnTicks,
          team: auth.team || null,
          hasTail: (latest.s.yoinkTails || []).some((t) => t.holder === i),
          isLocal: true,
        };
      } else {
        const s = interpolateSlot(aSlots[i], bSlots ? bSlots[i] : null, alpha);
        if (s) { s.isLocal = false; s.team = aSlots[i].team || null; s.hasTail = (latest.s.yoinkTails || []).some((t) => t.holder === aSlots[i].slot); }
        slots[i] = s;
      }
    }

    const out = {
      tick: renderTick,
      alpha,
      phase: latest.s.phase,
      mode: latest.s.mode || 'classic',
      yoinkTimer: latest.s.yoinkTimer,
      yoinkScores: latest.s.yoinkScores,
      yoinkTails: latest.s.yoinkTails,
      winner: latest.s.winner ?? null,
      slots,
      projectiles: interpolateList(a.s.projectiles, b ? b.s.projectiles : null, alpha),
      items: interpolateList(a.s.items, b ? b.s.items : null, alpha),
      localSlot: st.localSlot,
      snapshotTick: latest.tick,
      interpDelayTicks: delay,
      serverTime: clock.serverTime(),
    };

    // Input-to-local-pose: from the poll that produced the frame to the first sample
    // that contains it.
    if (predictor) {
      const upto = predictor.lastSeq;
      if (upto > lastSampledSeq) {
        const t = now();
        for (let seq = lastSampledSeq + 1; seq <= upto; seq++) {
          const stamp = poseStamps.get(seq);
          if (stamp !== undefined) {
            metrics.inputToPoseMs.push(t - stamp);
            poseStamps.delete(seq);
          }
        }
        lastSampledSeq = upto;
      }
    }

    lastSample = out;
    return out;
  }

  function state() {
    const room = st.room;
    const latest = buffer.latest();
    const mySlot = st.localSlot >= 0 && latest ? latest.s.slots[st.localSlot] : null;
    const eliminated = !!(mySlot && mySlot.eliminated);
    return {
      status: st.status,
      connected: st.status === 'open',
      clientId: st.clientId,
      token: st.token,
      roomCode: st.roomCode,
      room,
      mode: room ? room.mode : 'none',
      phase: room ? room.mode : 'none',
      stageId: room ? room.stageId : null,
      hostId: room ? room.hostId : null,
      isHost: !!room && room.hostId === st.clientId,
      players: room ? room.players : [],
      match: st.match,
      localSlot: st.localSlot,
      spectator: st.spectator,
      /** True once the local fighter is out of the match but the room keeps running. */
      eliminated,
      /** Spectating because we joined late, or because we were eliminated. */
      spectating: st.spectator || eliminated,
      rttMs: clock.rttMs,
      lastError: st.lastError,
      hasPrediction: !!(predictor && predictor.ready),
    };
  }

  function metricsSummary() {
    return {
      counts: { ...metrics.counts },
      inputToPoseMs: metrics.inputToPoseMs.summary(),
      inputToHitMs: metrics.inputToHitMs.summary(),
      hitTicksFromStart: metrics.hitTicksFromStart.summary(),
      correctionPx: metrics.correctionPx.summary(),
      reconcileCostMs: metrics.reconcileCostMs.summary(),
      hitRenderedVsAuthPx: metrics.hitRenderedVsAuthPx.summary(),
      hitEventOffsetPx: metrics.hitEventOffsetPx.summary(),
      snapshotGapMs: metrics.snapshotGapMs.summary(),
      renderAheadTicks: metrics.renderAheadTicks.summary(),
      restoreCostMs: predictor ? predictor.restoreCostMs.summary() : null,
      replayCostMs: predictor ? predictor.replayCostMs.summary() : null,
      rttMs: clock.rttMs,
    };
  }

  function on(event, fn) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return () => listeners.get(event).delete(fn);
  }

  function off(event, fn) {
    const fns = listeners.get(event);
    if (fns) fns.delete(fn);
  }

  function close() {
    intentionalClose = true;
    clearTimeout(reconnectTimer);
    clearInterval(pingTimer);
    if (ws) {
      try {
        ws.close(1000, 'client closed');
      } catch {
        /* already gone */
      }
    }
    ws = null;
    st.status = 'closed';
  }

  /** Test hook: kill the socket without an intentional close, so auto-reconnect runs. */
  function dropSocketForTest() {
    const socket = ws;
    ws = null;
    if (!socket) return;
    try {
      socket.close(4009, 'test drop');
    } catch {
      /* already gone */
    }
  }

  /** Hidden tabs stop rendering and polling; ask for a fresh snapshot on return. */
  function visibilityChanged(hidden) {
    if (hidden) return;
    requestResync();
  }

  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => visibilityChanged(document.hidden));
  }

  return {
    url,
    connect,
    close,
    createRoom,
    joinRoom,
    leaveRoom,
    backToLobby,
    setReady,
    setFighter,
    setStage,
    setMode,
    addBot,
    removeBot,
    startMatch,
    rematch,
    requestResync,
    update,
    sample,
    state,
    metrics: metricsSummary,
    on,
    off,
    visibilityChanged,
    /** Escape hatch for the harness: the raw metric rings. */
    rawMetrics: metrics,
    /** Escape hatch for the harness: the live socket (or its impairment wrapper). */
    get socket() {
      return ws;
    },
    dropSocketForTest,
    get predictor() {
      return predictor;
    },
    get clock() {
      return clock;
    },
    get buffer() {
      return buffer;
    },
  };
}
