// Connection hub: WebSocket accept, session tokens, room registry, the fixed-rate tick
// loop and the per-connection outbound queue with its explicit slow-client policy.

import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';

import { resolveConfig } from './config.js';
import { Room, SampleRing } from './room.js';
import {
  C2S,
  CLOSE,
  ERR,
  LIMITS,
  PROTOCOL_VERSION,
  S2C,
  decode,
  encode,
  makeRoomCode,
  sanitizeName,
} from '../src/client/net/protocol.js';

const MAX_ROOM_CODE_ATTEMPTS = 200;

/**
 * One client socket. The outbound queue is capped in three ways:
 *  - snapshots coalesce (only the newest unsent snapshot is kept),
 *  - events are never dropped silently: past `maxPendingEvents` the server stops
 *    sending and asks the client to resync, which replays the event tail,
 *  - a socket that stays above the high-water mark is closed with CLOSE.SLOW_CLIENT.
 */
class Conn {
  constructor(ws, id, cfg, now) {
    this.ws = ws;
    this.id = id;
    this.cfg = cfg;
    this.now = now;
    this.player = null;
    this.closed = false;
    this.queue = [];
    this.heldSnap = null;
    this.pendingEvents = [];
    this.pendingEventTick = -1;
    this.needsResync = false;
    this.stallSince = 0;
    this.windowStart = now();
    this.windowCount = 0;
    this.stats = {
      sent: 0,
      bytesSent: 0,
      received: 0,
      snapCoalesced: 0,
      stalls: 0,
      eventOverflows: 0,
      resyncRequests: 0,
      closedReason: null,
    };
  }

  get buffered() {
    return this.ws.bufferedAmount;
  }

  sendRaw(encoded, kind) {
    if (this.closed || this.ws.readyState !== 1) return;
    switch (kind) {
      case 'snap':
        if (this.needsResync) return;
        if (this.heldSnap) this.stats.snapCoalesced++;
        this.heldSnap = encoded;
        break;
      case 'events':
        if (this.needsResync) return;
        this.pendingEvents.push(encoded);
        if (this.pendingEvents.length > this.cfg.maxPendingEvents) {
          this.pendingEvents.length = 0;
          this.needsResync = true;
          this.stats.eventOverflows++;
          this.queue.push(encode({ t: S2C.RESYNC, reason: 'queue_overflow' }));
        }
        break;
      default:
        this.queue.push(encoded);
    }
    this.flush();
  }

  send(obj, kind = 'control') {
    this.sendRaw(encode(obj), kind);
  }

  flush() {
    if (this.closed || this.ws.readyState !== 1) return;
    if (this.buffered > this.cfg.outHighWaterBytes) {
      if (!this.stallSince) {
        this.stallSince = this.now();
        this.stats.stalls++;
      }
      return;
    }
    this.stallSince = 0;
    if (this.queue.length) {
      const batch = this.queue;
      this.queue = [];
      for (const data of batch) this.#write(data);
    }
    if (this.pendingEvents.length) {
      const batch = this.pendingEvents;
      this.pendingEvents = [];
      for (const data of batch) this.#write(data);
    }
    if (this.heldSnap) {
      const data = this.heldSnap;
      this.heldSnap = null;
      this.#write(data);
    }
  }

  #write(data) {
    this.ws.send(data);
    this.stats.sent++;
    this.stats.bytesSent += data.length;
  }

  /** Called from the tick loop: drains what a previously stalled socket can now take. */
  pump() {
    if (this.closed) return;
    if (this.buffered <= this.cfg.outHighWaterBytes) this.flush();
    else if (this.stallSince && this.now() - this.stallSince > this.cfg.slowClientTimeoutMs) {
      this.close(CLOSE.SLOW_CLIENT, 'Client could not keep up with the room.');
    }
  }

  /** The client asked for a fresh snapshot: lift the resync hold. */
  clearResync() {
    this.needsResync = false;
    this.stats.resyncRequests++;
  }

  close(code, reason) {
    if (this.closed) return;
    this.closed = true;
    this.stats.closedReason = reason;
    try {
      this.ws.close(code, reason);
    } catch {
      /* already gone */
    }
  }

  countInbound() {
    const t = this.now();
    if (t - this.windowStart >= 1000) {
      this.windowStart = t;
      this.windowCount = 0;
    }
    this.windowCount++;
    return this.windowCount <= this.cfg.maxMessagesPerSecond;
  }
}

/**
 * @param {object} [opts]
 * @param {object} [opts.sim]  src/sim/index.js (loaded lazily when omitted)
 * @param {object} [opts.data] { FIGHTERS, STAGES }
 * @param {object} [opts.bots] src/sim/bots.js
 */
export function createRoomServer(opts = {}) {
  const cfg = resolveConfig(opts);
  if (opts.logger !== undefined) cfg.logger = opts.logger;
  const now = opts.now || (() => performance.now());
  const rand = opts.rand || Math.random;
  const listeners = new Map();

  let sim = opts.sim || null;
  let data = opts.data || null;
  let bots = opts.bots || null;
  let ready = null;

  const conns = new Map();
  const players = new Map();
  const sessions = new Map();
  const rooms = new Map();
  let nextConnId = 1;
  let nextPlayerId = 1;
  let httpServer = null;
  let wss = null;
  let loopTimer = null;
  let running = false;
  let nextTickAt = 0;

  const serverStats = {
    ticks: 0,
    skippedTicks: 0,
    loopMs: new SampleRing(1024),
    connections: 0,
    roomsCreated: 0,
    roomsDeleted: 0,
  };

  function emit(event, payload) {
    const fns = listeners.get(event);
    if (fns) for (const fn of fns) fn(payload);
  }

  async function ensureDeps() {
    if (ready) return ready;
    ready = (async () => {
      if (!sim) sim = await import('../src/sim/index.js');
      if (!data) {
        try {
          const [f, s] = await Promise.all([
            import('../src/sim/data/fighters.js'),
            import('../src/sim/data/stages.js'),
          ]);
          data = { FIGHTERS: f.FIGHTERS, STAGES: s.STAGES };
        } catch {
          data = null;
        }
      }
      if (!bots) {
        try {
          bots = await import('../src/sim/bots.js');
        } catch {
          bots = null;
        }
      }
    })();
    return ready;
  }

  function newRoomCode() {
    for (let i = 0; i < MAX_ROOM_CODE_ATTEMPTS; i++) {
      const code = makeRoomCode(rand);
      if (!rooms.has(code)) return code;
    }
    throw new Error('could not allocate a room code');
  }

  function createRoom() {
    const code = newRoomCode();
    const room = new Room({ code, sim, bots, data, cfg, now, rand });
    rooms.set(code, room);
    serverStats.roomsCreated++;
    emit('room', room);
    return room;
  }

  function deleteRoom(room) {
    if (!rooms.has(room.code)) return;
    rooms.delete(room.code);
    serverStats.roomsDeleted++;
    for (const p of room.players.values()) {
      p.roomCode = null;
      const wasConn = p.conn;
      p.conn = null;
      // Drop stale disconnected sessions; keep connected sockets so they can rejoin.
      if (!wasConn) {
        if (p.token) sessions.delete(p.token);
        players.delete(p.id);
      }
    }
    emit('room_closed', room);
  }

  function sendError(conn, code, message, ref) {
    conn.send({ t: S2C.ERROR, code, message, ref: ref || null });
  }

  function leaveRoom(player, { intentional = true } = {}) {
    const room = player.roomCode ? rooms.get(player.roomCode) : null;
    player.roomCode = null;
    if (!room) return;
    room.removePlayer(player.id);
    if (intentional) player.slot = -1;
    if (room.players.size === 0) deleteRoom(room);
  }

  function attach(player, conn) {
    conn.player = player;
    player.conn = conn;
  }

  function handleHello(conn, msg) {
    const token = typeof msg.token === 'string' ? msg.token.slice(0, 64) : null;
    let player = token ? players.get(sessions.get(token)) : null;
    if (player && player.roomCode && rooms.has(player.roomCode)) {
      const old = player.conn;
      if (old && old !== conn) old.close(CLOSE.REPLACED, 'Session reconnected from another socket.');
      attach(player, conn);
      const room = rooms.get(player.roomCode);
      conn.send({
        t: S2C.WELCOME,
        protocol: PROTOCOL_VERSION,
        clientId: player.id,
        token: player.token,
        serverTime: now(),
        maxPlayers: cfg.maxPlayers,
        tickHz: cfg.tickHz,
        resumed: true,
        roomCode: player.roomCode,
      });
      room.markReconnected(player, conn);
      return;
    }
    if (token) sessions.delete(token);
    const id = `p${nextPlayerId++}`;
    player = {
      id,
      token: crypto.randomBytes(16).toString('hex'),
      name: sanitizeName(msg.name),
      fighterId: typeof msg.fighterId === 'string' ? msg.fighterId : 'blaze',
      color: 0,
      ready: false,
      slot: -1,
      spectator: false,
      connected: true,
      replacedByBot: false,
      eliminated: false,
      disconnectedTick: -1,
      roomCode: null,
      conn: null,
    };
    players.set(id, player);
    sessions.set(player.token, id);
    attach(player, conn);
    conn.send({
      t: S2C.WELCOME,
      protocol: PROTOCOL_VERSION,
      clientId: player.id,
      token: player.token,
      serverTime: now(),
      maxPlayers: cfg.maxPlayers,
      tickHz: cfg.tickHz,
      resumed: false,
      roomCode: null,
    });
  }

  function handleJoin(conn, player, msg, create) {
    if (player.roomCode) leaveRoom(player);
    let room;
    if (create) {
      room = createRoom();
    } else {
      const code = String(msg.code || '').toUpperCase().trim();
      room = rooms.get(code);
      if (!room) {
        sendError(conn, ERR.ROOM_NOT_FOUND, `No room with code "${code}".`, msg.t);
        return;
      }
    }
    if (msg.name) player.name = sanitizeName(msg.name);
    if (typeof msg.fighterId === 'string') player.fighterId = msg.fighterId;
    const res = room.addPlayer(player, { spectator: false });
    if (!res.ok) {
      sendError(conn, res.error.code, res.error.message, msg.t);
      if (create && room.players.size === 0) deleteRoom(room);
      return;
    }
    player.roomCode = room.code;
    conn.send({ t: S2C.JOINED, code: room.code, spectator: player.spectator, hostId: room.hostId });
  }

  function onMessage(conn, data, isBinary) {
    if (isBinary) {
      sendError(conn, ERR.PROTOCOL, 'Text frames only.');
      return;
    }
    if (data.length > LIMITS.MAX_MESSAGE_BYTES) {
      conn.close(CLOSE.PROTOCOL, 'Message too large.');
      return;
    }
    conn.stats.received++;
    if (!conn.countInbound()) {
      conn.close(CLOSE.RATE_LIMIT, 'Too many messages.');
      return;
    }
    const msg = decode(data);
    if (!msg) {
      sendError(conn, ERR.PROTOCOL, 'Malformed message.');
      return;
    }
    if (msg.t === C2S.HELLO) {
      if (conn.player) {
        sendError(conn, ERR.BAD_REQUEST, 'Already introduced.', msg.t);
        return;
      }
      handleHello(conn, msg);
      return;
    }
    if (msg.t === C2S.PING) {
      conn.send({ t: S2C.PONG, id: msg.id ?? 0, cts: msg.cts ?? 0, sts: now() });
      return;
    }
    const player = conn.player;
    if (!player) {
      conn.close(CLOSE.PROTOCOL, 'Send hello first.');
      return;
    }
    if (msg.t === C2S.CREATE_ROOM) {
      handleJoin(conn, player, msg, true);
      return;
    }
    if (msg.t === C2S.JOIN_ROOM) {
      handleJoin(conn, player, msg, false);
      return;
    }
    if (msg.t === C2S.LEAVE_ROOM) {
      leaveRoom(player);
      conn.send({ t: S2C.LEFT, code: null });
      return;
    }
    if (msg.t === C2S.RESYNC) conn.clearResync();
    const room = player.roomCode ? rooms.get(player.roomCode) : null;
    if (!room) {
      if (msg.t !== C2S.PING) sendError(conn, ERR.NOT_IN_ROOM, 'Join a room first.', msg.t);
      return;
    }
    let err = null;
    try {
      err = room.handle(player, msg);
    } catch (e) {
      err = { code: ERR.SERVER_ERROR, message: 'The room failed to handle that message.' };
      if (cfg.logger) cfg.logger(`[server] room ${room.code} failed on ${msg.t}: ${e && e.stack ? e.stack : e}`);
    }
    if (err) sendError(conn, err.code, err.message, msg.t);
  }

  function onClose(conn) {
    conn.closed = true;
    conns.delete(conn.id);
    const player = conn.player;
    if (!player) return;
    if (player.conn !== conn) return; // superseded by a reconnect
    player.conn = null;
    const room = player.roomCode ? rooms.get(player.roomCode) : null;
    if (!room) {
      // No room to keep this player for; drop session to avoid unbounded growth.
      player.roomCode = null;
      if (player.token) sessions.delete(player.token);
      players.delete(player.id);
      return;
    }
    room.markDisconnected(player.id);
    if (room.players.size === 0) deleteRoom(room);
  }

  // -------------------------------------------------------------- tick loop

  function stepAll() {
    const t0 = now();
    for (const room of rooms.values()) room.tick();
    for (const conn of conns.values()) conn.pump();
    serverStats.ticks++;
    serverStats.loopMs.push(now() - t0);
  }

  function loop() {
    if (!running) return;
    const t = now();
    let steps = 0;
    while (t >= nextTickAt && steps < cfg.maxCatchUpTicks) {
      stepAll();
      nextTickAt += cfg.tickMs;
      steps++;
    }
    if (t - nextTickAt > cfg.tickMs) {
      // Bounded catch-up: rather than spiral, skip the ticks we cannot afford and keep
      // the wall clock aligned. The room never simulates more than maxCatchUpTicks here.
      const skipped = Math.floor((t - nextTickAt) / cfg.tickMs);
      nextTickAt += skipped * cfg.tickMs;
      serverStats.skippedTicks += skipped;
    }
    const delay = Math.max(0, nextTickAt - now());
    loopTimer = setTimeout(loop, delay);
    if (loopTimer.unref) loopTimer.unref();
  }

  // -------------------------------------------------------------- http

  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.glb': 'model/gltf-binary',
    '.ktx2': 'image/ktx2',
    '.wasm': 'application/wasm',
  };

  function statsSnapshot() {
    return {
      now: now(),
      tickHz: cfg.tickHz,
      snapshotEvery: cfg.snapshotEvery,
      maxPlayers: cfg.maxPlayers,
      server: {
        ticks: serverStats.ticks,
        skippedTicks: serverStats.skippedTicks,
        loopMs: serverStats.loopMs.summary(),
        connections: conns.size,
        roomsCreated: serverStats.roomsCreated,
        roomsDeleted: serverStats.roomsDeleted,
      },
      rooms: [...rooms.values()].map((r) => r.describe()),
      connections: [...conns.values()].map((c) => ({
        id: c.id,
        playerId: c.player ? c.player.id : null,
        room: c.player ? c.player.roomCode : null,
        buffered: c.buffered,
        queued: c.queue.length + c.pendingEvents.length + (c.heldSnap ? 1 : 0),
        needsResync: c.needsResync,
        ...c.stats,
      })),
    };
  }

  function serveStatic(req, res, pathname) {
    const root = path.resolve(cfg.staticDir);
    let rel = decodeURIComponent(pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.resolve(root, '.' + rel);
    if (!file.startsWith(root)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
        return;
      }
      res.writeHead(200, {
        'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-cache',
      });
      res.end(buf);
    });
  }

  let tunnelUrl = null;
  let tunnelPromise = null;
  async function startTunnel() {
    if (tunnelUrl) return tunnelUrl;
    if (tunnelPromise) return null;
    tunnelPromise = (async () => {
      try {
        const localtunnel = (await import('localtunnel')).default;
        const tunnel = await localtunnel({ port: cfg.port });
        tunnelUrl = tunnel.url;
        tunnel.on('close', () => { tunnelUrl = null; tunnelPromise = null; });
      } catch { tunnelUrl = null; tunnelPromise = null; }
    })();
    return null;
  }
  function onRequest(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, rooms: rooms.size }));
      return;
    }
    if (url.pathname === '/stats') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(statsSnapshot()));
      return;
    }
    if (url.pathname === '/ip') {
      const nets = os.networkInterfaces();
      const ips = [];
      for (const name of Object.keys(nets)) for (const net of nets[name] || []) {
        if (net.family === 'IPv4' && !net.internal) ips.push(net.address);
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ lan: ips[0] || '127.0.0.1', all: ips }));
      return;
    }
    if (url.pathname === '/tunnel') {
      if (!tunnelUrl) startTunnel();
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ url: tunnelUrl, starting: !tunnelUrl }));
      return;
    }
    if (url.pathname === '/tunnel') {
      if (!tunnelUrl) { startTunnel(); }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ url: tunnelUrl, starting: !tunnelUrl }));
      return;
    }
    if (cfg.staticDir) {
      serveStatic(req, res, url.pathname);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
  }

  // -------------------------------------------------------------- lifecycle

  async function listen(port = cfg.port, host = cfg.host) {
    await ensureDeps();
    httpServer = http.createServer(onRequest);
    wss = new WebSocketServer({ server: httpServer, maxPayload: LIMITS.MAX_MESSAGE_BYTES });
    wss.on('connection', (ws) => {
      const conn = new Conn(ws, nextConnId++, cfg, now);
      conns.set(conn.id, conn);
      serverStats.connections++;
      ws.on('message', (data, isBinary) => onMessage(conn, data, isBinary));
      ws.on('close', () => onClose(conn));
      ws.on('error', () => onClose(conn));
      emit('connection', conn);
    });
    await new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, host, resolve);
    });
    const addr = httpServer.address();
    cfg.port = typeof addr === 'object' && addr ? addr.port : port;
    running = true;
    nextTickAt = now();
    loop();
    emit('listening', { port: cfg.port, host });
    return { port: cfg.port, host };
  }

  async function close() {
    running = false;
    clearTimeout(loopTimer);
    loopTimer = null;
    for (const conn of conns.values()) conn.close(CLOSE.SERVER_SHUTDOWN, 'Server shutting down.');
    if (wss) await new Promise((r) => wss.close(r));
    if (httpServer) await new Promise((r) => httpServer.close(r));
    wss = null;
    httpServer = null;
    rooms.clear();
    conns.clear();
  }

  return {
    cfg,
    listen,
    close,
    rooms,
    conns,
    stats: statsSnapshot,
    get sim() {
      return sim;
    },
    get data() {
      return data;
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event).delete(fn);
    },
    /** Test hook: drive the loop by hand instead of on a timer. */
    step(n = 1) {
      for (let i = 0; i < n; i++) stepAll();
    },
  };
}
