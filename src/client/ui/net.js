// Normalised view of the online room state. The plumbing is `net`'s; this only reads
// whatever `api.net` exposes (or what shell passes into `show()`), so the UI keeps
// working while the net module lands.

const NET_EVENTS = ['state', 'status', 'room', 'players', 'update', 'snapshot', 'open', 'close', 'error', 'ready'];

export function hasNet(api) {
  return !!(api && api.net);
}

export function readNet(api, data) {
  const live = safe(() => api?.net?.state?.()) || null;
  const src = live || data?.net || data?.room || null;
  const out = {
    available: hasNet(api) || !!src,
    status: 'offline',
    connected: false,
    inRoom: false,
    code: null,
    url: null,
    players: [],
    isHost: false,
    capacity: 8,
    full: false,
    error: null,
    ping: null,
    allReady: false,
    stageId: null,
  };
  if (!src) return out;
  if (typeof src === 'string') {
    out.status = src;
    out.connected = src === 'connected' || src === 'open' || src === 'ready';
    return out;
  }
  out.status = src.status || src.state || (src.connected ? 'connected' : 'offline');
  out.connected = src.connected ?? ['connected', 'open', 'ready', 'in-room'].includes(out.status);
  out.inRoom = !!(src.room || src.code || src.roomCode || src.inRoom) || (src.mode != null && src.mode !== 'none');
  const room = src.room || src;
  out.code = room.code ?? src.code ?? src.roomCode ?? null;
  out.url = room.url ?? src.url ?? src.shareUrl ?? null;
  out.capacity = room.capacity ?? room.maxPlayers ?? src.capacity ?? 8;
  out.error = src.error ?? room.error ?? null;
  out.ping = src.ping ?? src.latency ?? src.rttMs ?? null;
  out.stageId = room.stageId ?? src.stageId ?? null;
  out.gameMode = room.gameMode ?? src.gameMode ?? null;
  // shell's bridge maps `players` with isLocal/isHost, so prefer the top-level list.
  const players = src.players || room.players || [];
  out.players = players.map((p, i) => ({
    id: p.id ?? p.clientId ?? i,
    tag: p.tag ?? p.name ?? `P${i + 1}`,
    fighterId: p.fighterId ?? p.fighter ?? null,
    ready: !!(p.ready ?? p.isReady),
    isHost: !!(p.isHost ?? p.host),
    isLocal: !!(p.isLocal ?? p.self ?? p.isSelf),
    color: p.playerColor ?? p.color ?? null,
    spectator: !!p.spectator,
  }));
  const me = out.players.find((p) => p.isLocal);
  out.isHost = !!(room.isHost ?? src.isHost ?? (me && me.isHost) ?? (room.hostId != null && room.hostId === src.clientId));
  out.full = !!(room.full ?? src.full) || out.players.length >= out.capacity;
  out.allReady = out.players.length > 0 && out.players.every((p) => p.ready);
  return out;
}

export function subscribeNet(api, fn) {
  const net = api?.net;
  if (!net || typeof net.on !== 'function') return () => {};
  const offs = [];
  for (const ev of NET_EVENTS) {
    try {
      const off = net.on(ev, () => fn(ev));
      if (typeof off === 'function') offs.push(off);
    } catch { /* unknown event name: ignore */ }
  }
  return () => {
    for (const off of offs) {
      try {
        off();
      } catch { /* ignore */ }
    }
  };
}

/** Call a net method when the module is there, otherwise ask shell to do it. */
export function netCall(app, method, args, requestAction) {
  const net = app.api?.net;
  if (net && typeof net[method] === 'function') {
    try {
      const r = net[method](...args);
      if (r && typeof r.catch === 'function') r.catch((err) => app.setNetError?.(String(err?.message || err)));
      return true;
    } catch (err) {
      app.setNetError?.(String(err?.message || err));
      return false;
    }
  }
  app.emit('room-request', { action: requestAction || method, ...(args[0] && typeof args[0] === 'object' ? args[0] : { value: args[0] }) });
  return false;
}

function safe(fn) {
  try {
    return fn();
  } catch {
    return null;
  }
}

export function statusLabel(net) {
  if (net.error) return { tone: 'bad', text: `Connection problem: ${net.error}` };
  if (!net.available) return { tone: 'warn', text: 'Online rooms are not available in this build' };
  switch (net.status) {
    case 'connected':
    case 'open':
    case 'ready':
    case 'in-room':
      return { tone: 'ok', text: net.ping != null ? `Connected · ${Math.round(net.ping)} ms` : 'Connected' };
    case 'connecting':
    case 'opening':
      return { tone: 'warn', text: 'Connecting…' };
    case 'reconnecting':
      return { tone: 'warn', text: 'Reconnecting…' };
    case 'full':
      return { tone: 'bad', text: 'Room is full' };
    default:
      return { tone: 'bad', text: 'Offline — practice still works' };
  }
}
