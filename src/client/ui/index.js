// Brawl Arena Online — menus.
//
// createUi(root, ctx, api) -> { show(screen, data), hide(), on(event, fn) }
//
// Screens: lobby, fighter-select, stage-select, settings, pause, results.
// The UI owns the menu / mute / rematch keys (Esc / M / Enter by default, read from the
// active bindings) and emits intents; the app layer decides what they mean.

import { injectStyles } from './styles.js';
import { el, clear } from './dom.js';
import { createSettingsModel } from './settings-model.js';
import { menuKeys, muteKeys, readBindings, rematchKeys } from './bindings.js';
import { focusFirst, moveFocus, startPadNav } from './nav.js';
import { createLobby } from './screens/lobby.js';
import { createFighterSelect } from './screens/fighter-select.js';
import { createModeSelect } from './screens/mode-select.js';
import { createStageSelect } from './screens/stage-select.js';
import { createSettingsScreen } from './screens/settings.js';
import { createPause } from './screens/pause.js';
import { createResults } from './screens/results.js';

const SCREENS = {
  lobby: createLobby,
  'mode-select': createModeSelect,
  'fighter-select': createFighterSelect,
  'stage-select': createStageSelect,
  settings: createSettingsScreen,
  pause: createPause,
  results: createResults,
};

export function createUi(root, ctx = {}, api = {}) {
  injectStyles();
  const model = createSettingsModel(api);
  const handlers = new Map();
  const layer = el('div', { class: 'bui', role: 'dialog', 'aria-hidden': 'true' });
  (root || document.body).appendChild(layer);

  let current = null; // { name, data, screen }
  let prev = null; // one level of history for Back / Esc
  let stopPadNav = null;
  let audioUnlocked = false;

  const app = {
    ctx,
    api,
    model,
    layer,
    settings: () => model.get(),
    set: (patch) => model.set(patch),
    bindings: () => readBindings(api, model),
    emit,
    on,
    go,
    back,
    show: (name, data) => show(name, data, { keepPrev: false }),
    hide,
    sfx,
  };

  const screens = Object.fromEntries(
    Object.entries(SCREENS).map(([name, factory]) => [name, factory(app)]),
  );

  // ------------------------------------------------------------ events

  function on(type, fn) {
    if (typeof fn !== 'function') return () => {};
    if (!handlers.has(type)) handlers.set(type, new Set());
    handlers.get(type).add(fn);
    return () => handlers.get(type)?.delete(fn);
  }

  function emit(type, payload) {
    const set = handlers.get(type);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[ui] handler for "${type}" failed`, err);
      }
    }
  }

  // ------------------------------------------------------------ routing

  function teardown() {
    if (!current) return;
    stopPadNav?.();
    stopPadNav = null;
    try {
      current.screen.dispose?.();
    } catch (err) {
      console.warn('[ui] screen dispose failed', err);
    }
    current = null;
  }

  function show(name, data = {}, opts = {}) {
    const factory = screens[name];
    if (!factory) {
      console.warn(`[ui] unknown screen "${name}"`);
      return false;
    }
    if (!opts.keepPrev) prev = null;
    teardown();
    let built;
    try {
      built = factory.build(data || {});
    } catch (err) {
      console.error(`[ui] screen "${name}" failed to build`, err);
      built = {
        el: el('div', { class: 'bui-panel bui-panel--narrow' },
          el('div', { class: 'bui-h2', text: 'Something went wrong' }),
          el('div', { class: 'bui-note', text: String(err?.message || err) }),
          el('div', { class: 'bui-row' }, el('button', { class: 'bui-btn', type: 'button', onclick: () => go('lobby', {}) }, 'Back to lobby')),
        ),
      };
    }
    current = { name, data, screen: built };
    clear(layer);
    layer.appendChild(built.el);
    layer.classList.add('is-on');
    layer.setAttribute('aria-hidden', 'false');
    layer.dataset.screen = name;
    applyAccessibility();
    try {
      built.onShow?.();
    } catch (err) {
      console.error(`[ui] screen "${name}" onShow failed`, err);
    }
    if (!document.activeElement || !layer.contains(document.activeElement)) focusFirst(layer);
    stopPadNav = startPadNav(layer, {
      onBack: () => back(),
      onConfirm: () => current?.screen.primary?.(),
      isActive: () => !!current,
    });
    return true;
  }

  /** Navigate from inside the UI, remembering where Back should return to. */
  function go(name, data) {
    if (current) prev = { name: current.name, data: current.data };
    return show(name, data, { keepPrev: true });
  }

  function hide() {
    teardown();
    prev = null;
    clear(layer);
    layer.classList.remove('is-on');
    layer.setAttribute('aria-hidden', 'true');
    delete layer.dataset.screen;
  }

  function back() {
    if (!current) return false;
    if (current.screen.back && current.screen.back() === true) return true;
    if (prev) {
      const target = prev;
      prev = null;
      show(target.name, target.data, { keepPrev: false });
      return true;
    }
    if (current.name === 'settings') {
      const from = current.data?.from;
      show(from === 'pause' ? 'pause' : 'lobby', from === 'pause' ? { mode: app.settings().mode } : {}, { keepPrev: false });
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------ settings side effects

  function applyAccessibility() {
    const a = model.get().accessibility;
    layer.dataset.reduced = a.reducedMotion ? '1' : '0';
    layer.dataset.flash = a.flashes ? '1' : '0';
    layer.dataset.shake = a.screenShake ? '1' : '0';
  }

  function applyAudio() {
    const a = model.get().audio;
    try {
      api.audio?.setVolumes?.({ music: a.music, sfx: a.sfx });
    } catch (err) {
      console.warn('[ui] audio.setVolumes failed', err);
    }
    try {
      api.audio?.setMuted?.(!!a.muted);
    } catch (err) {
      console.warn('[ui] audio.setMuted failed', err);
    }
  }

  function sfx(name) {
    try {
      api.audio?.play?.(name);
    } catch { /* audio is optional */ }
  }

  function toggleMute() {
    const muted = !model.get().audio.muted;
    model.set({ audio: { muted } });
    applyAudio();
    emit('mute', { muted });
  }

  function unlockAudio() {
    if (audioUnlocked) return;
    audioUnlocked = true;
    try {
      api.audio?.unlock?.();
    } catch { /* audio is optional */ }
  }

  model.onChange((settings, changed) => {
    applyAccessibility();
    if (changed.some((p) => p.startsWith('audio'))) applyAudio();
    emit('settings', { settings, changed });
  });
  applyAccessibility();
  applyAudio();

  // ------------------------------------------------------------ keys

  function onKeyDown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target;
    const tag = target?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (menuKeys(api, model).includes(e.code)) {
      if (e.repeat) return;
      e.preventDefault();
      e.stopPropagation();
      unlockAudio();
      if (current) {
        if (!back()) current.screen.onEscape?.();
      } else {
        emit('menu', {});
      }
      return;
    }

    if (muteKeys(api, model).includes(e.code) && !typing) {
      if (e.repeat) return;
      e.preventDefault();
      unlockAudio();
      toggleMute();
      return;
    }

    const isRematch = rematchKeys(api, model).includes(e.code);
    if (!current) {
      if (isRematch && !typing && !e.repeat) {
        e.preventDefault();
        emit('rematch', { mode: 'offline' });
      }
      return;
    }

    if (typing) return;

    if (isRematch && !e.repeat) {
      const act = document.activeElement;
      if (act && layer.contains(act) && (act.tagName === 'BUTTON' || act.tagName === 'A')) return; // native activation
      e.preventDefault();
      current.screen.primary?.();
      return;
    }

    const b = readBindings(api, model);
    const dir = arrowDir(e.code)
      || (b.keys.left?.includes(e.code) ? 'left' : null)
      || (b.keys.right?.includes(e.code) ? 'right' : null)
      || (b.keys.up?.includes(e.code) ? 'up' : null)
      || (b.keys.down?.includes(e.code) ? 'down' : null);
    if (dir && moveFocus(layer, dir)) e.preventDefault();
  }

  function arrowDir(code) {
    switch (code) {
      case 'ArrowLeft': return 'left';
      case 'ArrowRight': return 'right';
      case 'ArrowUp': return 'up';
      case 'ArrowDown': return 'down';
      default: return null;
    }
  }

  function onPointerDown() {
    unlockAudio();
  }

  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('pointerdown', onPointerDown, true);

  return {
    show: (name, data) => show(name, data, { keepPrev: false }),
    hide,
    on,
    /** Current screen name, or null when the UI is hidden. */
    screen: () => current?.name || null,
    /** Live settings object (same object the app layer reads). */
    settings: () => model.get(),
    dispose() {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown, true);
      hide();
      layer.remove();
    },
  };
}
