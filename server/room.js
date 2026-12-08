// One authoritative room: lobby, then a fixed-rate simulation match.
//
// The room owns every decision the spec calls authoritative — stage, movement, hits,
// health, stocks, projectile outcomes, item claims and the match result — because the
// only thing a client may send is a sequence of held-input frames.

import {
  C2S,
  S2C,
  ERR,
  LIMITS,
  NO_HELD,
  noFrame,
  normaliseHeld,
  packHeld,
  parseInputMessage,
} from '../src/client/net/protocol.js';

const LOBBY = 'lobby';
const MATCH = 'match';
const OVER = 'over';

/** Ring buffer of recent samples, enough for percentiles without unbounded growth. */
class SampleRing {
  constructor(capacity = 512) {
    this.capacity = capacity;
    this.values = new Float64Array(capacity);
    this.count = 0;
    this.next = 0;
  }
  push(v) {
    this.values[this.next] = v;
    this.next = (this.next + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }
  summary() {
    if (!this.count) return { n: 0, mean: 0, p50: 0, p95: 0, p99: 0, max: 0 };
    const arr = Array.from(this.values.subarray(0, this.count)).sort((a, b) => a - b);
    const at = (q) => arr[Math.min(arr.length - 1, Math.floor(q * arr.length))];
    let sum = 0;
    for (const v of arr) sum += v;
    return {
      n: this.count,
      mean: +(sum / arr.length).toFixed(4),
      p50: +at(0.5).toFixed(4),
      p95: +at(0.95).toFixed(4),
      p99: +at(0.99).toFixed(4),
      max: +arr[arr.length - 1].toFixed(4),
    };
  }
}

export class Room {
  /**
   * @param {object} o
   * @param {string} o.code
   * @param {object} o.sim      src/sim/index.js module
   * @param {object|null} o.bots src/sim/bots.js module (optional)
   * @param {object|null} o.data { FIGHTERS, STAGES } (optional; relaxes validation when absent)
   * @param {object} o.cfg
   * @param {() => number} o.now
   * @param {() => number} o.rand
   */
  constructor({ code, sim, bots, data, cfg, now, rand }) {
    this.code = code;
    this.sim = sim;
    this.bots = bots || null;
    this.data = data || null;
    this.cfg = cfg;
    this.now = now;
    this.rand = rand;

    this.mode = LOBBY;
    this.stageId = this.#defaultStage();
    this.hostId = null;
    /** @type {Map<string, any>} playerId -> player */
    this.players = new Map();
    /** @type {Array<{fighterId:string}>} */
    this.botSlots = [];
    this.match = null;
    this.lastMatchStart = null;
    this.lastActivity = now();
    this.rematchVotes = new Set();

    this.stats = {
      ticks: 0,
      tickMs: new SampleRing(1024),
      inputDrops: 0,
      inputSkips: 0,
      resyncs: 0,
      botReplacements: 0,
      eventsSent: 0,
      snapshotsSent: 0,
    };
  }

  // ---------------------------------------------------------------- lobby

  #defaultStage() {
    const stages = this.data && this.data.STAGES;
    if (stages) {
      const ids = Object.keys(stages);
      if (ids.includes('plains')) return 'plains';
      if (ids.length) return ids[0];
    }
    return 'plains';
  }

  #validFighter(id) {
    const fighters = this.data && this.data.FIGHTERS;
    if (!fighters) return typeof id === 'string' && id.length > 0 && id.length <= 24;
    return Object.prototype.hasOwnProperty.call(fighters, id);
  }

  #validStage(id) {
    const stages = this.data && this.data.STAGES;
    if (!stages) return typeof id === 'string' && id.length > 0 && id.length <= 24;
    return Object.prototype.hasOwnProperty.call(stages, id);
  }

  /** Humans in the room that occupy a slot (everyone who is not a pure spectator). */
  #competitors() {
    return [...this.players.values()].filter((p) => !p.spectator);
  }

  #occupancy() {
    return this.#competitors().length + this.botSlots.length;
  }

  #totalSeats() {
    return this.players.size + this.botSlots.length;
  }

  #pickColor() {
    const used = new Set();
    for (const p of this.players.values()) used.add(p.color);
    for (let i = 0; i < 8; i++) if (!used.has(i)) return i;
    return this.players.size % 8;
  }

  /**
   * Seat a player. `spectator` is forced when the room is already playing.
   * Returns `{ ok: true, player }` or `{ ok: false, error }`.
   */
  addPlayer(player, { spectator = false } = {}) {
    if (this.#totalSeats() >= this.cfg.maxPlayers) {
      return {
        ok: false,
        error: {
          code: ERR.ROOM_FULL,
          message: `Room ${this.code} is full (${this.cfg.maxPlayers}/${this.cfg.maxPlayers}). Try again when someone leaves.`,
        },
      };
    }
    const joiningMidMatch = this.mode !== LOBBY;
    player.spectator = spectator || joiningMidMatch;
    player.color = this.#pickColor();
    player.ready = false;
    player.eliminated = false;
    player.slot = -1;
    player.connected = true;
    player.replacedByBot = false;
    player.disconnectedTick = -1;
    if (!this.#validFighter(player.fighterId)) player.fighterId = this.#defaultFighter();
    this.players.set(player.id, player);
    if (!this.hostId || !this.players.get(this.hostId) || !this.players.get(this.hostId).connected) {
      this.hostId = player.id;
    }
    this.lastActivity = this.now();
    this.broadcastRoomState();
    if (this.mode !== LOBBY && this.lastMatchStart && player.conn) {
      // A spectator who joins mid-match needs the match metadata before the snapshots
      // make sense; the snapshots themselves follow from the next broadcast.
      player.conn.sendRaw(JSON.stringify(this.lastMatchStart), 'control');
    }
    return { ok: true, player };
  }

  #defaultFighter() {
    const fighters = this.data && this.data.FIGHTERS;
    if (fighters) {
      const ids = Object.keys(fighters);
      if (ids.length) return ids[0];
    }
    return 'blaze';
  }

  removePlayer(playerId) {
    const player = this.players.get(playerId);
    if (!player) return;
    this.players.delete(playerId);
    this.rematchVotes.delete(playerId);
    if (this.match) {
      // The slot keeps running on the player's last held input until the grace period
      // expires, then a bot takes it over so the match can finish.
      const info = this.match.slotInfo[player.slot];
      if (info && info.kind === 'human') {
        info.playerId = null;
        info.name = `${info.name} (gone)`;
      }
    }
    if (this.hostId === playerId) {
      const next = [...this.players.values()].find((p) => p.connected);
      this.hostId = next ? next.id : null;
    }
    this.lastActivity = this.now();
    this.broadcastRoomState();
  }

  /** A player's socket dropped. The seat is kept so they can reconnect. */
  markDisconnected(playerId) {
    const player = this.players.get(playerId);
    if (!player) return;
    player.connected = false;
    player.conn = null;
    player.disconnectedTick = this.match ? this.match.state.tick : -1;
    if (this.hostId === playerId) {
      const next = [...this.players.values()].find((p) => p.connected);
      if (next) this.hostId = next.id;
    }
    this.broadcastRoomState();
  }

  /** A player reattached with their session token. */
  markReconnected(player, conn) {
    player.conn = conn;
    player.connected = true;
    player.disconnectedTick = -1;
    if (player.replacedByBot && this.match) {
      // The bot already owns the slot; the player watches until the next match.
      player.spectator = true;
      player.replacedByBot = false;
    }
    this.lastActivity = this.now();
    this.broadcastRoomState();
    if (this.match) this.sendFullSnapshot(player);
  }

  isEmpty() {
    for (const p of this.players.values()) if (p.connected) return false;
    return true;
  }

  roomState() {
    const m = this.match;
    return {
      t: S2C.ROOM_STATE,
      code: this.code,
      mode: this.mode,
      hostId: this.hostId,
      stageId: this.stageId,
      maxPlayers: this.cfg.maxPlayers,
      occupancy: this.#occupancy(),
      canStart: this.mode === LOBBY && this.#occupancy() >= 2,
      rules: { stocks: this.gameMode === 'yoink' ? 999 : this.cfg.stocks, startHealth: this.cfg.startHealth, mode: this.gameMode },
      rematchVotes: [...this.rematchVotes],
      result: m ? m.result : null,
      tick: m ? m.state.tick : 0,
      players: [...this.players.values()].map((p) => {
        const s = m && p.slot >= 0 ? m.state.slots[p.slot] : null;
        return {
          id: p.id,
          // `playerId` mirrors `id` so a consumer holding `match_start` slots can join them
          // to the lobby roster without guessing the field name.
          playerId: p.id,
          name: p.name,
          fighterId: p.fighterId,
          color: p.color,
          ready: p.ready,
          slot: p.slot,
          spectator: p.spectator,
          connected: p.connected,
          replacedByBot: p.replacedByBot,
          stocks: s ? s.stocks : null,
          health: s ? s.health : null,
          eliminated: s ? !!s.eliminated : false,
        };
      }),
      bots: this.botSlots.map((b, i) => ({ slot: i, fighterId: b.fighterId })),
    };
  }

  broadcastRoomState() {
    const encoded = JSON.stringify(this.roomState());
    for (const p of this.players.values()) {
      if (p.conn) p.conn.sendRaw(encoded, 'state');
    }
  }

  // ---------------------------------------------------------------- messages

  /** @returns {null|{code:string,message:string}} an error to send back, if any */
  handle(player, msg) {
    this.lastActivity = this.now();
    switch (msg.t) {
      case C2S.SET_FIGHTER: {
        if (this.mode !== LOBBY) return this.#wrongPhase();
        if (!this.#validFighter(msg.fighterId)) {
          return { code: ERR.BAD_FIGHTER, message: `Unknown fighter "${msg.fighterId}".` };
        }
        player.fighterId = msg.fighterId;
        this.broadcastRoomState();
        return null;
      }
      case C2S.SET_STAGE: {
        if (this.mode !== LOBBY) return this.#wrongPhase();
        if (player.id !== this.hostId) {
          return { code: ERR.NOT_HOST, message: 'Only the room host can pick the stage.' };
        }
        if (!this.#validStage(msg.stageId)) {
          return { code: ERR.BAD_STAGE, message: `Unknown stage "${msg.stageId}".` };
        }
        this.stageId = msg.stageId;
        this.broadcastRoomState();
        return null;
      }
      case C2S.SET_MODE: {
        if (this.mode !== LOBBY) return this.#wrongPhase();
        if (player.id !== this.hostId) return { code: ERR.NOT_HOST, message: 'Only the host can change mode.' };
        this.gameMode = msg.mode === 'yoink' ? 'yoink' : 'classic';
        this.broadcastRoomState();
        return null;
      }
      case C2S.SET_READY: {
        if (this.mode !== LOBBY) return this.#wrongPhase();
        player.ready = !!msg.ready;
        this.broadcastRoomState();
        return null;
      }
      case C2S.ADD_BOT: {
        if (this.mode !== LOBBY) return this.#wrongPhase();
        if (player.id !== this.hostId) {
          return { code: ERR.NOT_HOST, message: 'Only the room host can add CPU fighters.' };
        }
        if (this.#totalSeats() >= this.cfg.maxPlayers) {
          return {
            code: ERR.ROOM_FULL,
            message: `Room ${this.code} is full (${this.cfg.maxPlayers}/${this.cfg.maxPlayers}).`,
          };
        }
        const fighterId = this.#validFighter(msg.fighterId) ? msg.fighterId : this.#defaultFighter();
        this.botSlots.push({ fighterId });
        this.broadcastRoomState();
        return null;
      }
      case C2S.REMOVE_BOT: {
        if (this.mode !== LOBBY) return this.#wrongPhase();
        if (player.id !== this.hostId) {
          return { code: ERR.NOT_HOST, message: 'Only the room host can remove CPU fighters.' };
        }
        const idx = Number(msg.index);
        if (Number.isInteger(idx) && idx >= 0 && idx < this.botSlots.length) {
          this.botSlots.splice(idx, 1);
          this.broadcastRoomState();
        }
        return null;
      }
      case C2S.START_MATCH: {
        if (this.mode !== LOBBY) return this.#wrongPhase();
        if (player.id !== this.hostId) {
          return { code: ERR.NOT_HOST, message: 'Only the room host can start the match.' };
        }
        if (this.#occupancy() < 2) {
          return { code: ERR.TOO_FEW_PLAYERS, message: 'A match needs at least two fighters.' };
        }
        this.startMatch();
        return null;
      }
      case C2S.REMATCH: {
        if (this.mode !== OVER) return this.#wrongPhase();
        this.rematchVotes.add(player.id);
        const humans = [...this.players.values()].filter((p) => p.connected && !p.spectator);
        if (player.id === this.hostId || humans.every((p) => this.rematchVotes.has(p.id))) {
          this.startMatch();
        } else {
          this.broadcastRoomState();
        }
        return null;
      }
      case C2S.BACK_TO_LOBBY: {
        if (this.mode !== OVER) return this.#wrongPhase();
        if (player.id !== this.hostId) {
          return { code: ERR.NOT_HOST, message: 'Only the room host can return to the lobby.' };
        }
        this.mode = LOBBY;
        this.match = null;
        this.lastMatchStart = null;
        this.rematchVotes.clear();
        for (const p of this.players.values()) { p.ready = false; p.slot = -1; p.eliminated = false; }
        this.broadcastRoomState();
        return null;
      }
      case C2S.INPUT: {
        if (this.mode !== MATCH || !this.match) return null;
        if (player.slot < 0) return null;
        const frames = parseInputMessage(msg);
        if (!frames) return { code: ERR.BAD_REQUEST, message: 'Malformed input message.' };
        this.#queueInputs(player.slot, frames);
        return null;
      }
      case C2S.RESYNC: {
        if (this.match) {
          this.stats.resyncs++;
          this.sendFullSnapshot(player);
        }
        return null;
      }
      default:
        return { code: ERR.BAD_REQUEST, message: `Unknown message type "${msg.t}".` };
    }
  }

  #wrongPhase() {
    return { code: ERR.WRONG_PHASE, message: `Not available while the room is in "${this.mode}".` };
  }

  // ---------------------------------------------------------------- match

  startMatch() {
    // Reset transient flags so rematch doesn't leave players stuck as spectators.
    for (const p of this.players.values()) {
      if (p.connected) {
        p.spectator = false;
        p.replacedByBot = false;
      }
    }
    const competitors = this.#competitors();
    const slotInfo = [];
    let slot = 0;
    for (const p of competitors) {
      p.slot = slot;
      p.eliminated = false;
      p.replacedByBot = false;
      slotInfo.push({
        slot,
        kind: 'human',
        playerId: p.id,
        name: p.name,
        color: p.color,
        fighterId: p.fighterId,
      });
      slot++;
    }
    for (const b of this.botSlots) {
      slotInfo.push({
        slot,
        kind: 'bot',
        playerId: null,
        name: `CPU ${slot - competitors.length + 1}`,
        color: slot % 8,
        fighterId: b.fighterId,
      });
      slot++;
    }

    const seed = (this.rand() * 0x7fffffff) | 0;
    const cfg = {
      seed,
      stageId: this.stageId,
      rules: { stocks: this.cfg.stocks, startHealth: this.cfg.startHealth },
      slots: slotInfo.map((s) => ({ fighterId: s.fighterId, kind: s.kind })),
    };
    const state = this.sim.createMatch(cfg);
    state.events.length = 0;

    const n = slotInfo.length;
    this.match = {
      state,
      seed,
      slotInfo,
      ack: new Array(n).fill(-1),
      held: new Array(n).fill(null).map(() => ({ ...NO_HELD })),
      pending: new Array(n).fill(null).map(() => []),
      skip: [],
      bots: new Map(),
      eventLog: [],
      eventSeq: 0,
      inputLog: [],
      ticksSinceSnapshot: 0,
      result: null,
      overAt: 0,
    };
    for (const info of slotInfo) {
      if (info.kind === 'bot') this.#makeBot(info.slot);
    }
    for (const p of this.players.values()) {
      if (p.spectator) p.slot = -1;
    }

    this.mode = MATCH;
    this.rematchVotes.clear();
    this.lastActivity = this.now();

    const start = {
      t: S2C.MATCH_START,
      ts: this.now(),
      tick: state.tick,
      tickHz: this.cfg.tickHz,
      snapshotEvery: this.cfg.snapshotEvery,
      seed,
      stageId: this.stageId,
      rules: cfg.rules,
      slots: slotInfo,
    };
    const encoded = JSON.stringify(start);
    this.lastMatchStart = start;
    for (const p of this.players.values()) if (p.conn) p.conn.sendRaw(encoded, 'control');
    this.broadcastRoomState();
    // Give clients an immediate full snapshot so prediction/reconciliation is ready
    // without waiting for the next periodic snapshot (important on rematch).
    this.#broadcastSnapshot(true);
    this.match.ticksSinceSnapshot = 0;
  }

  #makeBot(slot) {
    if (!this.bots || !this.bots.createBot) return null;
    // Derived from the match seed so a replay of the same match reproduces the same bots.
    const bot = this.bots.createBot(slot, this.cfg.botLevel, (this.match.seed * 31 + slot * 7919) | 0);
    this.match.bots.set(slot, bot);
    return bot;
  }

  #queueInputs(slot, frames) {
    const m = this.match;
    const q = m.pending[slot];
    for (const f of frames) {
      if (f.seq <= m.ack[slot]) continue; // already applied; a duplicate after resync
      if (q.length && f.seq <= q[q.length - 1].seq) continue; // out-of-order or repeated
      // Reject implausibly far-ahead seqs (stale in-flight inputs from before rematch
      // can poison ack and make the server ignore all real inputs => rubber-banding).
      const maxSeq = (q.length ? q[q.length - 1].seq : m.ack[slot]) + 120;
      if (f.seq > maxSeq) continue;
      q.push(f);
    }
    while (q.length > this.cfg.maxPendingInputs) {
      // The client is sending faster than the room can apply. Drop the oldest frames and
      // tell the client exactly which sequence numbers never reached the simulation, so
      // it can drop them from its replay buffer instead of replaying a lie.
      const dropped = q.shift();
      this.stats.inputDrops++;
      const last = m.skip[m.skip.length - 1];
      if (last && last[1] + 1 === dropped.seq) last[1] = dropped.seq;
      else m.skip.push([dropped.seq, dropped.seq]);
    }
  }

  /** Advance the room by exactly one authoritative tick. */
  tick() {
    const m = this.match;
    if (this.mode !== MATCH || !m) return;
    const t0 = this.now();

    const inputs = new Array(m.slotInfo.length);
    const logged = new Array(m.slotInfo.length);
    for (let slot = 0; slot < m.slotInfo.length; slot++) {
      const info = m.slotInfo[slot];
      if (info.kind === 'human') {
        const q = m.pending[slot];
        if (q.length) {
          const next = q.shift();
          m.ack[slot] = next.seq;
          m.held[slot] = next.held;
        }
        // Held state only: the simulation derives the edges, so a repeated frame (no new
        // input this tick) never re-fires a press.
        inputs[slot] = { ...m.held[slot] };
      } else {
        const bot = m.bots.get(slot);
        let frame = null;
        if (bot && typeof bot.think === 'function') {
          try {
            frame = bot.think(m.state);
          } catch (err) {
            frame = null;
            this.#warn('bot think failed', err);
          }
        }
        if (!frame || typeof frame !== 'object') frame = noFrame();
        m.held[slot] = normaliseHeld(frame);
        inputs[slot] = frame;
      }
      logged[slot] = packHeld(m.held[slot]);
    }

    this.sim.step(m.state, inputs);
    m.inputLog.push(logged);
    // Bounded: only the ticks since the last snapshot are ever sent, and a room with no
    // connected clients would otherwise grow this without limit.
    while (m.inputLog.length > Math.max(1, this.cfg.snapshotEvery)) m.inputLog.shift();
    m.ticksSinceSnapshot++;

    // Events go out on the tick they happen, with a stable id for deduplication. Ids are a
    // per-match counter, not tick*64+index, so a tick with more than 64 events cannot collide.
    const evs = m.state.events;
    if (evs.length) {
      const out = [];
      for (let i = 0; i < evs.length; i++) {
        const ev = evs[i];
        const withId = { id: ++m.eventSeq, ...ev };
        out.push(withId);
        m.eventLog.push(withId);
      }
      evs.length = 0;
      while (m.eventLog.length > LIMITS.EVENT_LOG) m.eventLog.shift();
      this.stats.eventsSent += out.length;
      const msg = { t: S2C.EVENTS, ts: this.now(), tick: m.state.tick, ev: out };
      const encoded = JSON.stringify(msg);
      for (const p of this.players.values()) if (p.conn) p.conn.sendRaw(encoded, 'events');
    }

    if (m.state.phase === 'over') {
      this.#finishMatch();
    } else if (m.ticksSinceSnapshot >= this.cfg.snapshotEvery) {
      this.#broadcastSnapshot(false);
    }

    this.#checkDisconnects();
    this.stats.ticks++;
    this.stats.tickMs.push(this.now() - t0);
  }

  #finishMatch() {
    const m = this.match;
    this.mode = OVER;
    m.result = {
      winner: m.state.winner ?? null,
      tick: m.state.tick,
      slots: m.slotInfo.map((info) => {
        const s = m.state.slots[info.slot];
        return {
          slot: info.slot,
          name: info.name,
          fighterId: info.fighterId,
          kind: info.kind,
          stocks: s.stocks,
          eliminated: !!s.eliminated,
        };
      }),
    };
    m.overAt = this.now();
    for (const p of this.players.values()) {
      if (p.slot >= 0) p.eliminated = !!m.state.slots[p.slot].eliminated;
    }
    this.#broadcastSnapshot(false);
    const end = { t: S2C.MATCH_END, ts: this.now(), ...m.result };
    const encoded = JSON.stringify(end);
    for (const p of this.players.values()) if (p.conn) p.conn.sendRaw(encoded, 'control');
    this.broadcastRoomState();
  }

  #broadcastSnapshot(full) {
    const m = this.match;
    if (!m) return;
    const encoded = JSON.stringify(this.#snapshotMessage(full, null));
    this.stats.snapshotsSent++;
    for (const p of this.players.values()) if (p.conn) p.conn.sendRaw(encoded, 'snap');
    // Skipped input ranges are reported once; a client that misses them learns the
    // authoritative ack from the next snapshot anyway.
    m.skip.length = 0;
  }

  #snapshotMessage(full, sinceEventId) {
    const m = this.match;
    const msg = {
      t: S2C.SNAP,
      ts: this.now(),
      tick: m.state.tick,
      ack: m.ack.slice(),
      hash: this.sim.stateHash(m.state),
      s: this.sim.snapshot(m.state),
      // One entry per tick, oldest first, ending at `tick`.
      in: m.inputLog,
      skip: m.skip.length ? m.skip.slice() : undefined,
    };
    if (full) {
      msg.full = true;
      msg.ev = sinceEventId == null ? m.eventLog.slice(-LIMITS.MAX_EVENTS_PER_MESSAGE) : m.eventLog.filter((e) => e.id > sinceEventId);
    }
    return msg;
  }

  /** A fresh, complete snapshot for one player (reconnect, resync, hidden tab). */
  sendFullSnapshot(player, sinceEventId = null) {
    const m = this.match;
    if (!m || !player.conn) return;
    const encoded = JSON.stringify(this.#snapshotMessage(true, sinceEventId));
    player.conn.sendRaw(encoded, 'control');
  }

  #checkDisconnects() {
    const m = this.match;
    if (!m) return;
    for (const p of this.players.values()) {
      if (p.connected || p.slot < 0 || p.replacedByBot) continue;
      const info = m.slotInfo[p.slot];
      if (!info || info.kind !== 'human') continue;
      if (m.state.tick - p.disconnectedTick < this.cfg.disconnectGraceTicks) continue;
      // Grace period over: a bot takes the seat so the match can finish. The player can
      // still reconnect and watch; they are seated again on the next match.
      info.kind = 'bot';
      info.playerId = null;
      info.name = `${info.name} (CPU)`;
      p.replacedByBot = true;
      m.pending[p.slot].length = 0;
      this.#makeBot(p.slot);
      this.stats.botReplacements++;
      this.broadcastRoomState();
    }
  }

  #warn(msg, err) {
    if (this.cfg.logger) this.cfg.logger(`[room ${this.code}] ${msg}: ${err && err.message ? err.message : err}`);
  }

  /** Everything the harness and the /stats endpoint need. */
  describe() {
    const m = this.match;
    return {
      code: this.code,
      mode: this.mode,
      stageId: this.stageId,
      hostId: this.hostId,
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        slot: p.slot,
        spectator: p.spectator,
        connected: p.connected,
        fighterId: p.fighterId,
        color: p.color,
      })),
      bots: this.botSlots.length,
      tick: m ? m.state.tick : 0,
      phase: m ? m.state.phase : null,
      result: m ? m.result : null,
      stats: {
        ticks: this.stats.ticks,
        tickMs: this.stats.tickMs.summary(),
        inputDrops: this.stats.inputDrops,
        resyncs: this.stats.resyncs,
        botReplacements: this.stats.botReplacements,
        eventsSent: this.stats.eventsSent,
        snapshotsSent: this.stats.snapshotsSent,
      },
    };
  }
}

export { LOBBY, MATCH, OVER, SampleRing };
