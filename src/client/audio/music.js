// Background music: loops a single royalty-free track through the Web Audio bus.
const MUSIC_URL = '/audio/pixel-victory.mp3';

export function trackIds() {
  return ['bgm'];
}

export function createMusic(ctx, out) {
  const bus = ctx.createGain();
  bus.gain.value = 0;
  bus.connect(out);

  let buffer = null;
  let loading = null;
  let source = null;
  let trackId = null;
  let wantStart = false;

  async function load() {
    if (buffer) return buffer;
    if (loading) return loading;
    loading = (async () => {
      const res = await fetch(MUSIC_URL);
      if (!res.ok) throw new Error(`music fetch failed: ${res.status}`);
      const arr = await res.arrayBuffer();
      buffer = await ctx.decodeAudioData(arr.slice(0));
      return buffer;
    })().catch((err) => {
      console.warn('[audio] music load failed', err);
      loading = null;
      return null;
    });
    return loading;
  }

  function stopSource() {
    if (!source) return;
    try { source.onended = null; source.stop(); } catch { /* already stopped */ }
    try { source.disconnect(); } catch { /* ignore */ }
    source = null;
  }

  async function start(id) {
    trackId = id || 'bgm';
    wantStart = true;
    if (!buffer) await load();
    if (!wantStart || !buffer || source) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.connect(bus);
    try {
      src.start(0);
      source = src;
      bus.gain.cancelScheduledValues(ctx.currentTime);
      bus.gain.setTargetAtTime(1, ctx.currentTime, 0.08);
    } catch (err) {
      console.warn('[audio] music start failed', err);
    }
  }

  function stop() {
    wantStart = false;
    trackId = null;
    bus.gain.cancelScheduledValues(ctx.currentTime);
    bus.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
    stopSource();
  }

  return {
    start,
    stop,
    get trackId() { return trackId; },
    get playing() { return !!source; },
  };
}
