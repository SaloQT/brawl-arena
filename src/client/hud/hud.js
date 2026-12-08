// In-match HUD.
//
// createHud(root, ctx) -> { update(view, cameraInfo), announce(text), dispose(), ... }
//
// Layout (all screen-space, all anchored to the viewport — never to the camera):
//   bottom      player panels, one per fighter: marker glyph (shape + slot number
//               + colour), tag, fighter name, health as a number AND a bar with
//               quarter ticks (hatched when low), stocks as pips AND "xN"
//   above heads tag + numbered marker + mini health bar, constant pixel size
//   edges       off-screen indicators: arrow + numbered marker for fighters
//               outside the view, clamped to a safe frame clear of the panels,
//               minimap, ticker and banner
//   top-right   minimap with a view rectangle (XL stages)
//   top-left    connection badge, then the stock / KO ticker
//   upper mid   announcement banner (at most two lines, no full-screen flash)
//   centre      spectator plate and match results plate
//   left        practice overlay: input history, attack stages, hitboxes,
//               hurtboxes, blast boundaries
//
// Camera motion: the HUD projects world-anchored elements with a *steady* rect
// (cameraInfo.hudRect, else viewRect, else x/y/zoom) and ignores shake, impulse
// and offset fields entirely, so nothing rides a camera jolt. Screen-anchored
// elements do not read the camera at all. Marker and text sizes are in pixels,
// so they stay legible at the minimum camera scale.
//
// Additive API beyond the contract's three methods (docs/CONTRACT.md lists the
// full surface; `shell` wires all of it):
//   handle(event, view)      feed drained sim events (`ko`, `stock_lost`,
//                            `eliminated`, `match_end`, `countdown`,
//                            `fight_start`)
//   setOptions({reducedMotion, shake, flash, minimap, hudScale})
//   setStage(stageData)      stage data for the minimap and blast boundaries
//   setData(FIGHTERS, ITEMS) or setData({ FIGHTERS, STAGES, ITEMS })
//   setPractice({enabled, inputHistory, boxes, stages, blast, slots})
//   pushInput(slot, frame)   record an InputFrame for the practice input history
//   setConnection({state, ping, room, players, detail})
//   showResults(data) / hideResults()
//   setSpectator({active, watching})
//   clear()                  drop transient state between matches
//
// View-model fields the HUD reads beyond the contract minimum: `slot.move` and
// `slot.actionStage` (the simulation's move id and stage), `slot.invulnTicks`
// as a fallback for `invuln`, `view.rules`, `view.stageId`, `view.inputs`, and
// `projectiles[].r`. Stock lines come from `stock_lost.stocks` when present.
//
// One stock loss produces exactly one banner entry and one ticker line however
// it reaches the HUD: `ko` records the cause, `stock_lost` (or `eliminated`, or
// a view delta for a shell that forwards no events) emits the line, and all
// three are deduplicated per slot. The banner shows the two newest entries; the
// ticker draws six lines and collapses the rest into "+N earlier".

import {
  PLAYER_COLORS,
  PLAYER_SHAPES,
  UI,
  clamp,
  drawMarker,
  drawText,
  fitText,
  hatchPattern,
  measureText,
  num,
  roundRect,
  healthColor,
} from './theme.js';
import { steadyRect, worldToScreen } from './projection.js';
import {
  bannerRect,
  centrePlate,
  connectionRect,
  indicatorPos,
  minimapRect,
  panelLayout,
  safeFrame,
  tickerRect,
} from './layout.js';
import {
  createInputHistory,
  drawAttackStages,
  drawBlastBounds,
  drawBoxes,
  drawInputHistory,
  drawProjectiles,
  practiceLegend,
} from './practice.js';
import { artHeight, resolveMove, stageOf } from './attackStage.js';

const BANNER_TTL = 2.6;
const TICKER_TTL = 7;
const MAX_BANNER = 2;
// Every stock loss is kept (one per slot at most in a burst), but only this many
// ticker lines are drawn; the rest collapse into a "+N earlier" line so a
// scramble stays readable without dropping information.
const MAX_TICKER = 8;
const TICKER_LINES = 6;

function nowSec() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() / 1000 : 0;
}

function prefersReducedMotion() {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function createHud(root, ctx = {}) {
  const doc = typeof document !== 'undefined' ? document : null;
  if (!doc) throw new Error('createHud needs a DOM document');
  const host = root || doc.body.appendChild(doc.createElement('div'));
  const settings = ctx.settings || {};

  const canvas = doc.createElement('canvas');
  canvas.setAttribute('data-hud', 'brawl');
  canvas.style.cssText =
    'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:5;display:block';
  host.appendChild(canvas);
  const g = canvas.getContext('2d');

  // Settings may arrive as a plain object, as `{ get() }` (shell's api.settings)
  // or under the agreed `accessibility { reducedMotion, screenShake, flashes }`
  // shape; all three are accepted.
  function readSettings() {
    let s = settings;
    if (s && typeof s.get === 'function') {
      try {
        s = s.get() || {};
      } catch {
        s = {};
      }
    }
    const a = (s && s.accessibility) || {};
    return {
      reducedMotion: s.reducedMotion ?? a.reducedMotion,
      shake: s.shake ?? s.screenShake ?? a.screenShake ?? a.shake,
      flash: s.flash ?? s.flashes ?? a.flashes ?? a.flash,
      minimap: s.minimap ?? s.hudMinimap,
      hudScale: s.hudScale,
    };
  }

  const initial = readSettings();
  const opts = {
    reducedMotion: initial.reducedMotion ?? prefersReducedMotion(),
    shake: initial.shake ?? true,
    flash: initial.flash ?? true,
    minimap: initial.minimap ?? true,
    hudScale: num(initial.hudScale, 1),
  };
  let settingsSub = null;
  if (settings && typeof settings.onChange === 'function') {
    settingsSub = settings.onChange(() => setOptions(readSettings()));
  }

  let vw = 0;
  let vh = 0;
  let dpr = 1;
  let lastNow = nowSec();
  let time = 0;

  let data = ctx.data || null;
  let stage = ctx.stageData || ctx.stage || null;
  let lastView = null;
  let lastCamera = null;
  let lastTick = -1;

  const prevSlots = new Map();
  const lastStockLine = new Map(); // slot -> { stocks, t } of the last announced loss
  const pendingCause = new Map(); // slot -> { cause, t } from a `ko` awaiting `stock_lost`
  const banner = [];
  const ticker = [];
  const inputHistory = new Map();
  let connection = null;
  let spectator = null;
  let results = null;
  let practice = {
    enabled: false,
    inputHistory: true,
    boxes: true,
    stages: true,
    blast: true,
    slots: 'local',
  };

  // ---------------------------------------------------------------- utilities

  function fightersMap() {
    const f = (data && (data.FIGHTERS || data.fighters)) || {};
    return f;
  }

  function stageFor(view) {
    if (stage) return stage;
    if (view && view.stage) return view.stage;
    const stages = (data && (data.STAGES || data.stages)) || null;
    const id = view && (view.stageId || (view.state && view.state.stageId));
    if (stages && id && stages[id]) return stages[id];
    return null;
  }

  function slotInfo(slot, index) {
    const n = typeof slot.slot === 'number' ? slot.slot : index;
    const fighters = fightersMap();
    const fighter = fighters[slot.fighterId] || null;
    return {
      n,
      label: String(n + 1),
      color: slot.playerColor || PLAYER_COLORS[n % PLAYER_COLORS.length],
      shape: PLAYER_SHAPES[n % PLAYER_SHAPES.length],
      tag: slot.tag || `P${n + 1}`,
      name: (fighter && fighter.name) || slot.fighterId || '',
      fighter,
    };
  }

  function startHealth(view) {
    const rules = (view && view.rules) || {};
    return num(rules.startHealth, 100) || 100;
  }

  function maxStocks(view) {
    const rules = (view && view.rules) || {};
    return Math.max(1, num(rules.stocks, 3));
  }

  // ------------------------------------------------------------- announcements

  function pushBanner(entry) {
    const e = {
      kind: 'info',
      title: '',
      sub: '',
      slot: null,
      color: null,
      born: time,
      ttl: BANNER_TTL,
      ...entry,
    };
    banner.push(e);
    while (banner.length > 6) banner.shift();
    return e;
  }

  function pushTicker(entry) {
    ticker.push({ born: time, ttl: TICKER_TTL, ...entry });
    while (ticker.length > MAX_TICKER) ticker.shift();
  }

  /**
   * One stock loss / KO line, deduplicated per slot so that a `ko`, a
   * `stock_lost` and an `eliminated` for the same loss — or a view delta that
   * arrives after the events — produce exactly one banner entry and one ticker
   * line. The remaining-stock count comes from the event when it carries one
   * (`stock_lost.stocks`), never from state that may be a tick stale.
   */
  function emitStockLine(view, slotIndex, meta = {}) {
    const slot = view && view.slots && view.slots[slotIndex];
    if (!slot) return false;
    const info = slotInfo(slot, slotIndex);
    const count = meta.stocks != null ? Math.max(0, num(meta.stocks, 0)) : Math.max(0, num(slot.stocks, 0));
    const prev = lastStockLine.get(info.n);
    if (prev && (time - prev.t < 0.25 || (time - prev.t < 1.0 && prev.stocks === count))) return false;
    lastStockLine.set(info.n, { stocks: count, t: time });
    const left = count > 0 ? `${count} stock${count === 1 ? '' : 's'} left` : 'eliminated';
    const cause = meta.cause === 'ringout' ? 'ring-out' : meta.cause === 'health' ? 'health KO' : 'KO';
    const who = slot.isLocal ? `YOU (${info.tag})` : info.tag;
    pushBanner({
      kind: count > 0 ? 'ko' : 'elim',
      slot: info,
      title: `${who} — ${cause}`,
      sub: left,
      color: info.color,
      ttl: count > 0 ? BANNER_TTL : BANNER_TTL + 1.2,
    });
    pushTicker({ slot: info, text: `${who} ${cause}`, sub: left, color: info.color });
    return true;
  }

  function announce(text, meta = {}) {
    if (text == null || text === '') return;
    pushBanner({
      kind: meta.kind || 'info',
      title: String(text),
      sub: meta.sub || '',
      slot: meta.slot ?? null,
      color: meta.color || null,
      ttl: num(meta.ttl, BANNER_TTL),
    });
  }

  function handle(event, view = lastView) {
    if (!event || !event.type) return;
    const slots = (view && view.slots) || [];
    const indexOf = (s) => slots.findIndex((x, i) => (typeof x.slot === 'number' ? x.slot : i) === s);
    switch (event.type) {
      case 'ko': {
        // `ko` carries the cause and position; the line itself waits for
        // `stock_lost`, which carries the authoritative remaining-stock count.
        const i = indexOf(event.slot);
        if (i >= 0) pendingCause.set(event.slot, { cause: event.cause, t: time });
        break;
      }
      case 'stock_lost': {
        const i = indexOf(event.slot);
        if (i < 0) break;
        const pend = pendingCause.get(event.slot);
        pendingCause.delete(event.slot);
        emitStockLine(view, i, {
          cause: pend && time - pend.t < 1.0 ? pend.cause : undefined,
          stocks: event.stocks,
        });
        break;
      }
      case 'eliminated': {
        const i = indexOf(event.slot);
        if (i < 0) break;
        const pend = pendingCause.get(event.slot);
        pendingCause.delete(event.slot);
        emitStockLine(view, i, { cause: pend && time - pend.t < 1.0 ? pend.cause : undefined });
        break;
      }
      case 'match_end':
        announce(event.winner == null ? 'DRAW' : 'MATCH OVER', {
          kind: 'system',
          sub: event.winner == null ? 'simultaneous final-stock KOs' : '',
          ttl: BANNER_TTL + 1.5,
        });
        break;
      case 'countdown':
        if (event.n != null) announce(String(event.n), { kind: 'system', ttl: 0.9 });
        break;
      case 'fight_start':
        announce('FIGHT!', { kind: 'system', ttl: 1.4 });
        break;
      case 'final2_start':
        announce('FINAL 2!', { kind: 'system', sub: '60s sudden death timer', ttl: 2.0 });
        break;
      case 'final2_countdown':
        if (event.n != null && event.n > 0) {
          announce(String(event.n), { kind: 'system', ttl: 0.9 });
          if (event.n <= 30 && typeof document !== 'undefined') {
              let f = host.querySelector('.bui-final2-flash');
              if (!f) {
                f = document.createElement('div');
                f.className = 'bui-final2-flash';
                f.style.position = 'absolute';
                f.style.inset = '0';
                f.style.pointerEvents = 'none';
                f.style.background = 'rgba(255,60,60,0.22)';
                f.style.opacity = '0';
                f.style.zIndex = '5';
                host.style.position = host.style.position || 'relative';
                host.appendChild(f);
              }
              f.style.transition = 'none';
              f.style.opacity = '0.22';
              // fade out over the second
              setTimeout(() => { f.style.transition = 'opacity 850ms ease-out'; f.style.opacity = '0'; }, 30);
            }

        }
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------------ sizing

  function resize() {
    const w = host.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 960);
    const h = host.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 540);
    const ratio = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    if (w === vw && h === vh && ratio === dpr) return;
    vw = Math.max(1, w);
    vh = Math.max(1, h);
    dpr = ratio;
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
  }

  const onResize = () => resize();
  if (typeof window !== 'undefined') window.addEventListener('resize', onResize);
  let observer = null;
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(onResize);
    observer.observe(host);
  }
  let motionQuery = null;
  const onMotion = () => {
    if (settings.reducedMotion == null) opts.reducedMotion = prefersReducedMotion();
  };
  if (typeof window !== 'undefined' && window.matchMedia) {
    try {
      motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      if (motionQuery.addEventListener) motionQuery.addEventListener('change', onMotion);
      else if (motionQuery.addListener) motionQuery.addListener(onMotion);
    } catch {
      motionQuery = null;
    }
  }
  resize();

  // ------------------------------------------------------------------ drawing

  function drawPanels(view, slots, scale) {
    const layout = panelLayout(slots.length, vw, vh);
    const max = maxStocks(view);
    const base = startHealth(view);
    const hatch = hatchPattern(g, 'rgba(11,13,26,0.55)');
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const p = layout.panels[i];
      if (!slot || !p) continue;
      const info = slotInfo(slot, i);
      const out = !!slot.eliminated || num(slot.stocks, 0) <= 0;
      const hp = clamp(num(slot.health, base), 0, base);
      const hp01 = base > 0 ? hp / base : 0;
      const low = !out && hp01 <= 0.25;

      g.save();
      g.globalAlpha = out ? 0.6 : 1;
      roundRect(g, p.x, p.y, p.w, p.h, 10);
      g.fillStyle = UI.plate;
      g.fill();
      // Player colour strip; identity is also carried by the glyph and the tag.
      g.fillStyle = info.color;
      roundRect(g, p.x + 8, p.y + 3, p.w - 16, 3, 1.5);
      g.fill();
      g.lineWidth = slot.isLocal ? 2.5 : 1;
      g.strokeStyle = slot.isLocal ? info.color : UI.line;
      roundRect(g, p.x, p.y, p.w, p.h, 10);
      g.stroke();

      // Row 1: numbered marker + tag (+ held item).
      drawMarker(g, p.x + 17, p.y + 20, 9, info.color, info.shape, info.label, { plate: false });
      const tagX = p.x + 31;
      const tagMax = p.w - 38;
      const item = slot.heldItem ? String(slot.heldItem).toUpperCase() : '';
      const itemW = item ? measureText(g, item, 9, 800) + 6 : 0;
      const tag = fitText(g, slot.isLocal ? `${info.tag} (YOU)` : info.tag, tagMax - itemW, 11, 700);
      drawText(g, tag, tagX, p.y + 17, { size: 11, weight: 700, strokeWidth: 0 });
      if (item) {
        drawText(g, item, p.x + p.w - 8, p.y + 17, {
          size: 9, weight: 800, align: 'right', color: UI.accent, strokeWidth: 0,
        });
      }

      // Row 2: health number + stocks (pips and count).
      const hpText = out ? 'OUT' : `${Math.round(hp)}%`;
      drawText(g, hpText, p.x + 9, p.y + 38, {
        size: out ? 15 : 19,
        weight: 900,
        color: out ? UI.dim : healthColor(hp01),
        strokeWidth: 3,
      });
      const stocks = Math.max(0, num(slot.stocks, 0));
      const pipR = 4;
      const pipGap = 11;
      const countText = `x${stocks}`;
      const countW = measureText(g, countText, 11, 800);
      const countX = p.x + p.w - 8;
      drawText(g, countText, countX, p.y + 38, {
        size: 11, weight: 800, align: 'right', color: UI.ink, strokeWidth: 0,
      });
      const pipX0 = countX - countW - 8 - (max - 1) * pipGap;
      for (let k = 0; k < max; k++) {
        const cx = pipX0 + k * pipGap;
        const cy = p.y + 34;
        g.beginPath();
        g.arc(cx, cy, pipR, 0, Math.PI * 2);
        if (k < stocks) {
          g.fillStyle = info.color;
          g.fill();
          g.lineWidth = 1;
          g.strokeStyle = '#ffffff';
          g.stroke();
        } else {
          g.setLineDash([2, 2]);
          g.lineWidth = 1;
          g.strokeStyle = UI.dim;
          g.stroke();
          g.setLineDash([]);
        }
      }

      // Row 3: health bar with quarter ticks; hatched when low.
      const bx = p.x + 9;
      const by = p.y + 43;
      const bw = p.w - 18;
      const bh = 5;
      g.fillStyle = 'rgba(255,255,255,0.14)';
      g.fillRect(bx, by, bw, bh);
      g.fillStyle = out ? 'rgba(255,255,255,0.25)' : healthColor(hp01);
      g.fillRect(bx, by, Math.max(1, bw * hp01), bh);
      if (low && hatch) {
        g.fillStyle = hatch;
        g.fillRect(bx, by, Math.max(1, bw * hp01), bh);
      }
      g.fillStyle = 'rgba(8,10,22,0.85)';
      for (let q = 1; q < 4; q++) g.fillRect(bx + (bw * q) / 4 - 0.5, by, 1, bh);
      if (low) {
        // LOW lives on the bar's own row, below the stock count's baseline, so
        // it can never overprint the "xN" text (verify-client #138).
        drawText(g, 'LOW', bx + bw, by + bh, {
          size: 9, weight: 900, align: 'right', color: UI.accent, strokeWidth: 3,
        });
      }
      if (out && hatch) {
        g.save();
        roundRect(g, p.x, p.y, p.w, p.h, 10);
        g.clip();
        g.fillStyle = hatch;
        g.globalAlpha = 0.25;
        g.fillRect(p.x, p.y, p.w, p.h);
        g.restore();
      }
      g.restore();
    }
    return layout;
  }

  function headAnchor(view, slot, fighter, rect) {
    return worldToScreen(rect, num(slot.x), num(slot.y) + artHeight(fighter) + 18, vw, vh);
  }

  function drawWorldMarkers(view, slots, rect) {
    const base = startHealth(view);
    const placed = [];
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (!slot) continue;
      if (slot.eliminated || num(slot.stocks, 0) <= 0) {
        const info = slotInfo(slot, i);
        const head = headAnchor(view, slot, info.fighter, rect);
        g.save();
        g.font = 'bold 12px sans-serif';
        g.fillStyle = 'rgba(255,255,255,0.75)';
        g.textAlign = 'center';
        g.fillText('OUT', head.sx, head.sy - 10);
        g.restore();
        continue;
      }
      const info = slotInfo(slot, i);
      const head = headAnchor(view, slot, info.fighter, rect);
      if (head.sx < -60 || head.sx > vw + 60 || head.sy < -40 || head.sy > vh + 40) continue;
      const hp01 = clamp(num(slot.health, base) / (base || 1), 0, 1);
      const tagW = Math.min(96, measureText(g, info.tag, 11, 700));
      const totalW = 20 + tagW;
      const x = Math.round(head.sx - totalW / 2);
      let y = Math.round(head.sy - 22);
      // Keep markers from stacking on top of each other in a scramble: lift a
      // marker until it clears the ones already placed (bounded, so it cannot
      // run off the top of the screen).
      for (let pass = 0; pass < 8; pass++) {
        let hit = false;
        for (const p of placed) {
          if (x - 3 < p.x + p.w + 3 && x + totalW + 3 > p.x - 3 && y - 3 < p.y + 26 && y + 26 > p.y - 3) {
            y = p.y - 29;
            hit = true;
          }
        }
        if (!hit) break;
      }
      placed.push({ x, y, w: totalW });
      g.save();
      roundRect(g, x - 3, y - 3, totalW + 6, 26, 6);
      if (slot.isLocal) {
        const grad = g.createLinearGradient(x - 3, y - 3, x - 3 + totalW + 6, y - 3 + 26);
        const t = 0.5 + 0.5 * Math.sin(view.tick * 0.09);
        grad.addColorStop(0, `rgba(255, 224, 102, ${0.16 + 0.12 * t})`);
        grad.addColorStop(1, `rgba(255, 224, 102, ${0.05 + 0.08 * (1 - t)})`);
        g.fillStyle = grad;
      } else {
        g.fillStyle = UI.plateSoft;
      }
      g.fill();
      drawMarker(g, x + 9, y + 9, 8, info.color, info.shape, info.label, { plate: false });
      if (slot.hasTail) {
        // Tail hangs off the back and glows to stand out.
        g.save();
        g.globalAlpha = 0.85;
        g.strokeStyle = '#ffd43b';
        g.lineWidth = 3;
        g.beginPath();
        g.moveTo(x + 9, y + 9);
        g.quadraticCurveTo(x - 6, y + 18, x - 12, y + 26);
        g.stroke();
        g.restore();
        g.save();
        g.globalAlpha = 0.25 + 0.15 * Math.sin(view.tick * 0.2);
        g.strokeStyle = '#ffd43b';
        g.lineWidth = 2;
        g.beginPath();
        g.arc(x + 9, y + 9, 16, 0, Math.PI * 2);
        g.stroke();
        g.restore();
      }
      drawText(g, fitText(g, info.tag, 96, 11, 700), x + 21, y + 13, { size: 11, weight: 700, strokeWidth: 0, color: slot.isLocal ? '#ffe066' : UI.ink });
      // Mini health bar: length, quarter ticks and a hatch when low.
      const bw = totalW;
      g.fillStyle = 'rgba(255,255,255,0.18)';
      g.fillRect(x, y + 18, bw, 4);
      g.fillStyle = healthColor(hp01);
      g.fillRect(x, y + 18, Math.max(1, bw * hp01), 4);
      if (hp01 <= 0.25) {
        const hatch = hatchPattern(g, 'rgba(11,13,26,0.6)');
        if (hatch) {
          g.fillStyle = hatch;
          g.fillRect(x, y + 18, Math.max(1, bw * hp01), 4);
        }
      }
      g.fillStyle = 'rgba(8,10,22,0.85)';
      // Respawn platform: a fading slab under a hovering (shielded) fighter.
      if (slot.action === 'respawn' && (slot.actionTotal || 0) > 0) {
        const feet = worldToScreen(rect, num(slot.x, 0), num(slot.y, 0), vw, vh);
        const remain = (slot.actionTotal - (slot.actionTick || 0)) / Math.max(1, slot.actionTotal || 1);
        g.save();
        g.globalAlpha = 0.35 + 0.45 * remain;
        g.fillStyle = 'rgba(180,200,255,0.5)';
        g.fillRect(feet.sx - 26, feet.sy - 6, 52, 8);
        g.strokeStyle = 'rgba(255,255,255,0.8)';
        g.lineWidth = 1;
        g.strokeRect(feet.sx - 26, feet.sy - 6, 52, 8);
        g.restore();
      }
      // Respawn timer above a hovering fighter.
      if (slot.action === 'respawn' && (slot.actionTotal || 0) > 0) {
        const remain = Math.max(0, (slot.actionTotal || 0) - (slot.actionTick || 0));
        g.save();
        g.font = 'bold 11px sans-serif';
        g.fillStyle = '#ffffff';
        g.textAlign = 'center';
        g.fillText(Math.ceil(remain / 60) + 's', x + 9, y - 20);
        g.restore();
      }
      // Recovery hint: show JUMP when an air jump is still available.
      if (slot.isLocal && !slot.onGround && (slot.jumpsLeft || 0) > 0) {
        g.save();
        g.font = 'bold 10px sans-serif';
        g.fillStyle = '#ffe066';
        g.textAlign = 'center';
        g.fillText('JUMP', x + 9, y - 26);
        g.restore();
      }
      // Persistent self-indicator arrow above the local fighter.
      if (slot.isLocal) {
        g.save();
        g.fillStyle = info.color;
        g.strokeStyle = '#ffffff';
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(x + 9, y - 6);
        g.lineTo(x + 4, y - 14);
        g.lineTo(x + 14, y - 14);
        g.closePath();
        g.fill();
        g.stroke();
        g.restore();
      }
      // Input-buffer cue: show queued jump/attack near the feet.
      if (slot.isLocal && ((slot.jumpBufferTicks || 0) > 0 || (slot.attackBufferTicks || 0) > 0)) {
        const feet = worldToScreen(rect, num(slot.x, 0), num(slot.y, 0), vw, vh);
        g.save();
        g.font = 'bold 10px sans-serif';
        g.fillStyle = '#ffffff';
        g.textAlign = 'center';
        g.fillText((slot.jumpBufferTicks || 0) > 0 ? 'J' : 'A', feet.sx, feet.sy - 12);
        g.restore();
      }
      for (let q = 1; q < 4; q++) g.fillRect(x + (bw * q) / 4 - 0.5, y + 18, 1, 4);
      // Invulnerable blink ring after dropping from respawn.
      if (slot.invuln && slot.action !== 'respawn') {
        const ip = 0.5 + 0.5 * Math.sin(view.tick * 0.25 + (slot.slot || 0));
        g.save();
        g.globalAlpha = 0.45;
        g.strokeStyle = info.color;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(x + 9, y + 9, 12 + ip * 4, 0, Math.PI * 2);
        g.stroke();
        g.restore();
      }
      // Flash the local player's tag plate at match start to draw the eye.
      if (slot.isLocal && view.phase === 'fight' && view.tick < 300) {
        g.save();
        g.globalAlpha = 0.35 + 0.35 * Math.sin(view.tick * 0.35);
        g.strokeStyle = info.color;
        g.lineWidth = 2;
        roundRect(g, x - 4, y - 4, totalW + 8, 28, 7);
        g.stroke();
        g.restore();
      }
      if (slot.isLocal && view.phase === 'fight' && view.tick < 300) {
        const pulse = 0.5 + 0.5 * Math.sin(view.tick * 0.2);
        g.save();
        g.globalAlpha = 0.75 - pulse * 0.25;
        g.strokeStyle = info.color;
        g.lineWidth = 3;
        g.beginPath();
        g.arc(x + 9, y + 9, 14 + pulse * 5, 0, Math.PI * 2);
        g.stroke();
        g.restore();
      }
      g.restore();
    }
    // Loose tails on the ground.
    if (view && view.mode === 'yoink' && view.yoinkTails) {
      for (const t of view.yoinkTails) {
        if (t.holder !== -1) continue;
        const c = worldToScreen(rect, num(t.x, 0), num(t.y, 0), vw, vh);
        g.save();
        g.fillStyle = '#ffd43b';
        g.beginPath();
        g.arc(c.sx, c.sy, 8, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = '#ffffff';
        g.lineWidth = 1.5;
        g.stroke();
        g.restore();
      }
    }

  }

  function drawIndicators(view, slots, rect, avoid) {
    const frame = safeFrame(vw, vh, avoid.blockHeight);
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (!slot || slot.eliminated || num(slot.stocks, 0) <= 0) continue;
      const info = slotInfo(slot, i);
      const p = worldToScreen(rect, num(slot.x), num(slot.y) + 24, vw, vh);
      const inside = p.sx >= 0 && p.sx <= vw && p.sy >= 0 && p.sy <= vh;
      if (inside) continue;
      const pos = indicatorPos(p.sx, p.sy, frame, avoid.rects);
      g.save();
      g.translate(pos.x, pos.y);
      // Arrow pointing at the fighter, drawn in the player colour with a white
      // edge; the numbered glyph beside it carries identity without colour.
      g.save();
      g.rotate(pos.angle);
      g.beginPath();
      g.moveTo(19, 0);
      g.lineTo(4, -10);
      g.lineTo(4, 10);
      g.closePath();
      g.fillStyle = info.color;
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = '#ffffff';
      g.stroke();
      g.restore();
      drawMarker(g, -4, 0, 9, info.color, info.shape, info.label);
      g.restore();
    }
  }

  function minimapBox(stageData) {
    if (!opts.minimap || !stageData) return null;
    const isXl = stageData.size === 'xl' || stageData.big === 1;
    if (!isXl) return null;
    const bounds = stageData.view || stageData.blast;
    if (!bounds) return null;
    return minimapRect(
      {
        minX: num(bounds.minX ?? bounds.left, 0),
        maxX: num(bounds.maxX ?? bounds.right, 1),
        minY: num(bounds.minY ?? bounds.bottom, 0),
        maxY: num(bounds.maxY ?? bounds.top, 1),
      },
      vw,
      vh,
    );
  }

  function drawMinimap(view, slots, stageData, rect, box) {
    if (!box) return;
    const bounds = stageData.view || stageData.blast;
    const minX = num(bounds.minX ?? bounds.left, 0);
    const maxX = num(bounds.maxX ?? bounds.right, 1);
    const minY = num(bounds.minY ?? bounds.bottom, 0);
    const maxY = num(bounds.maxY ?? bounds.top, 1);
    const k = box.w / Math.max(1, maxX - minX);
    const ky = box.h / Math.max(1, maxY - minY);
    const toX = (x) => box.x + (x - minX) * k;
    const toY = (y) => box.y + (maxY - y) * ky;

    g.save();
    roundRect(g, box.x - box.pad, box.y - box.pad, box.w + box.pad * 2, box.h + box.pad * 2, 8);
    g.fillStyle = UI.plate;
    g.fill();
    g.strokeStyle = UI.line;
    g.lineWidth = 1;
    g.stroke();

    const platforms = stageData.platforms || [];
    for (const p of platforms) {
      const px = toX(num(p.x));
      const py = toY(num(p.y) + num(p.h, 12));
      const pw = Math.max(2, num(p.w) * k);
      // Thickness comes from the collision rect, so a ground body stays a thick
      // bar even when every platform is one-way; `main` only changes the tone.
      const ph = Math.max(2, num(p.h, 12) * ky);
      g.fillStyle = p.main ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.55)';
      g.fillRect(px, py, pw, ph);
    }

    // View rectangle.
    const vx0 = clamp(toX(rect.left), box.x, box.x + box.w);
    const vx1 = clamp(toX(rect.right), box.x, box.x + box.w);
    const vy0 = clamp(toY(rect.top), box.y, box.y + box.h);
    const vy1 = clamp(toY(rect.bottom), box.y, box.y + box.h);
    g.fillStyle = 'rgba(255,255,255,0.10)';
    g.fillRect(vx0, vy0, Math.max(1, vx1 - vx0), Math.max(1, vy1 - vy0));
    g.strokeStyle = '#ffffff';
    g.lineWidth = 1.5;
    g.strokeRect(vx0, vy0, Math.max(1, vx1 - vx0), Math.max(1, vy1 - vy0));

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (!slot || slot.eliminated || num(slot.stocks, 0) <= 0) continue;
      const info = slotInfo(slot, i);
      const mx = clamp(toX(num(slot.x)), box.x + 3, box.x + box.w - 3);
      const my = clamp(toY(num(slot.y) + 24), box.y + 3, box.y + box.h - 3);
      drawMarker(g, mx, my, slot.isLocal ? 5 : 4, info.color, info.shape, null, { plate: true });
      if (slot.isLocal) {
        g.beginPath();
        g.arc(mx, my, 8, 0, Math.PI * 2);
        g.strokeStyle = '#ffffff';
        g.lineWidth = 1.5;
        g.stroke();
      }
    }
    g.restore();
  }

  /**
   * Connection plate geometry and text. The rect is always derived here from
   * the measured label, so a caller only has to pass `{ state, label?, color?,
   * room?, ping? }` — `shell` cannot build a rect, and does not need to.
   */
  function connectionInfo() {
    if (!connection) return null;
    const r = connectionRect();
    const state = String(connection.state || 'offline');
    const derived =
      state === 'online'
        ? `ONLINE${connection.room ? ` · ${connection.room}` : ''}${connection.ping != null ? ` · ${Math.round(connection.ping)} ms` : ''}`
        : state === 'reconnecting'
          ? 'RECONNECTING…'
          : state === 'connecting'
            ? 'CONNECTING…'
            : state === 'error'
              ? 'CONNECTION LOST'
              : 'OFFLINE';
    const label = typeof connection.label === 'string' && connection.label ? connection.label : derived;
    const derivedColor =
      state === 'online' ? UI.ok : state === 'offline' ? UI.dim : state === 'error' ? UI.danger : UI.warn;
    const color = typeof connection.color === 'string' && connection.color ? connection.color : derivedColor;
    const w = Math.min(Math.max(60, vw - 24), measureText(g, label, 11, 800) + 30);
    return { rect: { x: r.x, y: r.y, w, h: r.h }, label, state, color };
  }

  function drawConnection(info) {
    if (!info) return;
    const r = info.rect;
    const { label, state, color } = info;
    g.save();
    roundRect(g, r.x, r.y, r.w, r.h, 11);
    g.fillStyle = UI.plate;
    g.fill();
    // Status glyph: shape differs per state (dot / ring / cross), not colour only.
    g.beginPath();
    if (state === 'online') {
      g.arc(r.x + 12, r.y + r.h / 2, 4, 0, Math.PI * 2);
      g.fillStyle = color;
      g.fill();
    } else if (state === 'offline') {
      g.arc(r.x + 12, r.y + r.h / 2, 4, 0, Math.PI * 2);
      g.strokeStyle = color;
      g.lineWidth = 1.5;
      g.stroke();
    } else if (state === 'error') {
      g.moveTo(r.x + 8, r.y + r.h / 2 - 4);
      g.lineTo(r.x + 16, r.y + r.h / 2 + 4);
      g.moveTo(r.x + 16, r.y + r.h / 2 - 4);
      g.lineTo(r.x + 8, r.y + r.h / 2 + 4);
      g.strokeStyle = color;
      g.lineWidth = 2;
      g.stroke();
    } else {
      g.setLineDash([2, 2]);
      g.arc(r.x + 12, r.y + r.h / 2, 4, 0, Math.PI * 2);
      g.strokeStyle = color;
      g.lineWidth = 2;
      g.stroke();
      g.setLineDash([]);
    }
    drawText(g, label, r.x + 22, r.y + r.h / 2 + 0.5, {
      size: 11, weight: 800, baseline: 'middle', strokeWidth: 0, color: UI.ink,
    });
    g.restore();
  }

  /** Drop expired ticker entries and return the plate they occupy, or null. */
  function tickerPlate() {
    for (let i = ticker.length - 1; i >= 0; i--) {
      if (time - ticker[i].born > ticker[i].ttl) ticker.splice(i, 1);
    }
    if (ticker.length === 0) return null;
    const r = tickerRect(vw);
    const lines = Math.min(ticker.length, TICKER_LINES) + (ticker.length > TICKER_LINES ? 1 : 0);
    return { x: r.x, y: r.y, w: r.w, h: lines * (r.h + 3) };
  }

  function drawTicker(plate) {
    if (!plate) return;
    const r = tickerRect(vw);
    let y = r.y;
    const start = Math.max(0, ticker.length - TICKER_LINES);
    if (start > 0) {
      drawText(g, `+${start} earlier`, r.x + 8, y + r.h / 2 + 0.5, {
        size: 10, weight: 800, baseline: 'middle', color: UI.dim, strokeWidth: 0,
      });
      y += r.h + 3;
    }
    for (let i = start; i < ticker.length; i++) {
      const e = ticker[i];
      const age = time - e.born;
      const fade = opts.reducedMotion ? 1 : clamp((e.ttl - age) / 0.4, 0, 1);
      const w = Math.min(r.w, measureText(g, `${e.text} · ${e.sub}`, 11, 700) + 34);
      g.save();
      g.globalAlpha = fade;
      roundRect(g, r.x, y, w, r.h, 6);
      g.fillStyle = UI.plateSoft;
      g.fill();
      if (e.slot) drawMarker(g, r.x + 11, y + r.h / 2, 7, e.slot.color, e.slot.shape, e.slot.label, { plate: false });
      drawText(g, fitText(g, `${e.text} · ${e.sub}`, r.w - 26, 11, 700), r.x + 23, y + r.h / 2 + 0.5, {
        size: 11, weight: 700, baseline: 'middle', strokeWidth: 0,
      });
      g.restore();
      y += r.h + 3;
    }
  }

  /** Drop expired banners and return the plate they occupy, or null. */
  function bannerPlate(avoidRects) {
    for (let i = banner.length - 1; i >= 0; i--) {
      if (time - banner[i].born > banner[i].ttl) banner.splice(i, 1);
    }
    if (banner.length === 0) return null;
    const r = bannerRect(vw, vh, avoidRects);
    return { x: r.x, y: r.y, w: r.w, h: Math.min(banner.length, MAX_BANNER) * 30 + 10 };
  }

  function drawBanner(plate) {
    if (!plate) return;
    const visible = banner.slice(-MAX_BANNER);
    const r = plate;
    const lineH = 30;
    const h = plate.h;
    g.save();
    roundRect(g, r.x, r.y, r.w, h, 12);
    g.fillStyle = UI.plate;
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = UI.line;
    g.stroke();
    // A KO gets one short border pulse in the player's colour — a plate outline,
    // never a full-screen flash, and only when flashes are allowed. Several
    // simultaneous KOs therefore cannot strobe the screen.
    const newest = visible[visible.length - 1];
    if (
      opts.flash &&
      !opts.reducedMotion &&
      newest &&
      (newest.kind === 'ko' || newest.kind === 'elim') &&
      time - newest.born < 0.3
    ) {
      g.save();
      g.lineWidth = 3;
      g.strokeStyle = newest.color || UI.accent;
      g.globalAlpha = clamp(1 - (time - newest.born) / 0.3, 0, 1);
      roundRect(g, r.x, r.y, r.w, h, 12);
      g.stroke();
      g.restore();
    }
    for (let i = 0; i < visible.length; i++) {
      const e = visible[visible.length - 1 - i];
      const age = time - e.born;
      const remain = e.ttl - age;
      const fade = opts.reducedMotion ? clamp(remain / 0.6, 0, 1) : clamp(remain / 0.35, 0, 1);
      const ly = r.y + 6 + i * lineH;
      g.save();
      g.globalAlpha = fade;
      // Pop-in scale only when motion and shake are both allowed; never a flash.
      let scale = 1;
      if (!opts.reducedMotion && opts.shake && age < 0.18) scale = 1 + (0.18 - age) * 0.9;
      const cx = r.x + r.w / 2;
      g.translate(cx, ly + lineH / 2);
      g.scale(scale, scale);
      g.translate(-cx, -(ly + lineH / 2));
      let tx = r.x + 12;
      if (e.slot) {
        drawMarker(g, r.x + 20, ly + lineH / 2, 10, e.slot.color, e.slot.shape, e.slot.label, { plate: false });
        tx = r.x + 36;
      }
      const titleSize = e.kind === 'system' ? 20 : 15;
      const titleW = measureText(g, e.title, titleSize, 900);
      const subW = e.sub ? measureText(g, e.sub, 12, 700) + 10 : 0;
      const startX = Math.max(tx, Math.round(r.x + (r.w - (titleW + subW + (tx - r.x))) / 2));
      drawText(g, e.title, startX, ly + lineH / 2 + 1, {
        size: titleSize, weight: 900, baseline: 'middle',
        color: e.kind === 'system' ? UI.accent : UI.ink, strokeWidth: 3,
      });
      if (e.sub) {
        drawText(g, e.sub, startX + titleW + 10, ly + lineH / 2 + 1, {
          size: 12, weight: 700, baseline: 'middle', color: UI.dim, strokeWidth: 3,
        });
      }
      g.restore();
    }
    g.restore();
  }

  function drawSpectator(view, slots, layout) {
    const local = slots.find((s) => s && s.isLocal);
    const active = spectator ? !!spectator.active : !!(local && (local.eliminated || num(local.stocks, 0) <= 0));
    if (!active) return null;
    const text = spectator && spectator.watching
      ? `SPECTATING · watching ${spectator.watching}`
      : 'SPECTATING · you were eliminated';
    const w = Math.min(vw - 24, measureText(g, text, 14, 800) + 28);
    const h = 30;
    const x = Math.round((vw - w) / 2);
    const y = Math.max(8, vh - layout.blockHeight - h - 10);
    g.save();
    roundRect(g, x, y, w, h, 8);
    g.fillStyle = UI.plate;
    g.fill();
    g.strokeStyle = UI.line;
    g.lineWidth = 1;
    g.stroke();
    drawText(g, text, x + w / 2, y + h / 2 + 1, {
      size: 14, weight: 800, align: 'center', baseline: 'middle', strokeWidth: 0,
    });
    g.restore();
    return { x, y, w, h };
  }

  function drawResults() {
    if (!results) return null;
    const rows = results.rows || [];
    const rowH = 24;
    const h = 74 + rows.length * rowH + 34;
    const w = Math.min(vw - 24, 420);
    const r = centrePlate(vw, vh, w, h);
    g.save();
    roundRect(g, r.x, r.y, r.w, r.h, 14);
    g.fillStyle = 'rgba(8,10,22,0.92)';
    g.fill();
    g.strokeStyle = UI.line;
    g.lineWidth = 1.5;
    g.stroke();
    drawText(g, results.title || 'MATCH RESULTS', r.x + r.w / 2, r.y + 28, {
      size: 20, weight: 900, align: 'center', color: UI.accent, strokeWidth: 0,
    });
    if (results.subtitle) {
      drawText(g, results.subtitle, r.x + r.w / 2, r.y + 48, {
        size: 12, weight: 700, align: 'center', color: UI.dim, strokeWidth: 0,
      });
    }
    let y = r.y + 62;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const info = row.slotInfo || {
        n: i,
        label: String(i + 1),
        color: row.color || PLAYER_COLORS[i % PLAYER_COLORS.length],
        shape: PLAYER_SHAPES[i % PLAYER_SHAPES.length],
      };
      if (row.isLocal) {
        g.fillStyle = 'rgba(255,255,255,0.08)';
        g.fillRect(r.x + 10, y, r.w - 20, rowH - 2);
      }
      drawText(g, String(row.place ?? i + 1), r.x + 26, y + rowH / 2 + 1, {
        size: 13, weight: 900, align: 'center', baseline: 'middle', strokeWidth: 0,
      });
      drawMarker(g, r.x + 52, y + rowH / 2, 9, info.color, info.shape, info.label, { plate: false });
      drawText(g, fitText(g, row.tag || `P${info.n + 1}`, r.w - 190, 13, 700), r.x + 68, y + rowH / 2 + 1, {
        size: 13, weight: 700, baseline: 'middle', strokeWidth: 0,
      });
      const right = row.status || (row.stocks != null ? `${row.stocks} stock${row.stocks === 1 ? '' : 's'}` : '');
      drawText(g, right, r.x + r.w - 18, y + rowH / 2 + 1, {
        size: 12, weight: 700, align: 'right', baseline: 'middle', color: UI.dim, strokeWidth: 0,
      });
      y += rowH;
    }
    if (results.hint) {
      drawText(g, results.hint, r.x + r.w / 2, r.y + r.h - 14, {
        size: 12, weight: 800, align: 'center', color: UI.ink, strokeWidth: 0,
      });
    }
    g.restore();
    return r;
  }

  function drawPractice(view, slots, rect, layout) {
    if (!practice.enabled) return null;
    const env = {
      rect,
      vw,
      vh,
      view,
      fighters: fightersMap(),
      items: (data && (data.ITEMS || data.items)) || null,
      stage: stageFor(view),
    };
    if (practice.blast) drawBlastBounds(g, env);
    if (practice.boxes) {
      drawBoxes(g, env);
      drawProjectiles(g, env);
    }
    if (practice.stages) drawAttackStages(g, env);
    let plate = null;
    if (practice.inputHistory) {
      const which = practice.slots === 'all' ? slots.map((_, i) => i) : [slots.findIndex((s) => s && s.isLocal)];
      let y = Math.max(96, Math.round(vh * 0.32));
      for (const idx of which) {
        if (idx < 0) continue;
        const hist = inputHistory.get(idx);
        if (!hist) continue;
        const info = slotInfo(slots[idx], idx);
        const drawn = drawInputHistory(g, env, hist, { x: 12, y });
        drawMarker(g, 12 + drawn.w - 14, y + 10, 7, info.color, info.shape, info.label, { plate: false });
        plate = drawn;
        y += drawn.h + 6;
      }
      practiceLegend(g, 12, y + 4);
    }
    return plate;
  }

  function draw(view, cameraInfo) {
    resize();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, vw, vh);
    if (!view) return;
    const slots = Array.isArray(view.slots) ? view.slots : [];
    const rect = steadyRect(cameraInfo || view.camera || null);
    const stageData = stageFor(view);

    // Screen-anchored plates are measured first so off-screen indicators can be
    // kept clear of them, then drawn last so nothing world-anchored covers them.
    const layout = panelLayout(slots.length, vw, vh);
    const avoid = { blockHeight: layout.blockHeight, rects: [] };
    const mini = minimapBox(stageData);
    if (mini) {
      avoid.rects.push({
        x: mini.x - mini.pad,
        y: mini.y - mini.pad,
        w: mini.w + mini.pad * 2,
        h: mini.h + mini.pad * 2,
      });
    }
    const conn = connectionInfo();
    if (conn) avoid.rects.push(conn.rect);
    const tick = tickerPlate();
    if (tick) avoid.rects.push(tick);
    const ban = bannerPlate(avoid.rects);
    if (ban) avoid.rects.push(ban);

    drawPractice(view, slots, rect, layout);
    drawWorldMarkers(view, slots, rect);
    if (view && view.mode === 'yoink') {
      const r = view.yoinkScores ? view.yoinkScores.red : 0;
      const b = view.yoinkScores ? view.yoinkScores.blue : 0;
      const t = Math.ceil((view.yoinkTimer || 0) / 60);
      g.save();
      g.font = 'bold 16px sans-serif';
      g.fillStyle = '#ffffff';
      g.textAlign = 'center';
      g.fillText(`YOINK!  RED ${Math.floor(r)}/${500} - ${Math.floor(b)}/${500} BLUE   ${t}s`, vw / 2, 28);
      g.restore();
    }
    drawIndicators(view, slots, rect, avoid);
    drawPanels(view, slots, opts.hudScale);
    if (mini) drawMinimap(view, slots, stageData, rect, mini);
    drawConnection(conn);
    drawTicker(tick);
    drawBanner(ban);
    drawSpectator(view, slots, layout);
    drawResults();
  }

  // ------------------------------------------------------------------ update

  function recordInputs(view) {
    const inputs = view && view.inputs;
    if (!inputs) return;
    for (let i = 0; i < inputs.length; i++) {
      const frame = inputs[i];
      if (!frame) continue;
      let hist = inputHistory.get(i);
      if (!hist) {
        hist = createInputHistory();
        inputHistory.set(i, hist);
      }
      hist.push(frame);
    }
  }

  function trackSlots(view) {
    const slots = Array.isArray(view.slots) ? view.slots : [];
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (!slot) continue;
      const key = typeof slot.slot === 'number' ? slot.slot : i;
      const stocks = num(slot.stocks, 0);
      const prev = prevSlots.get(key);
      if (prev && stocks < prev.stocks) {
        // A view delta is the fallback path for a shell that does not forward
        // events; `emitStockLine` dedupes it against any line the events made.
        const pend = pendingCause.get(key);
        pendingCause.delete(key);
        emitStockLine(view, i, { cause: pend && time - pend.t < 1.0 ? pend.cause : undefined, stocks });
      }
      prevSlots.set(key, { stocks, eliminated: !!slot.eliminated });
    }
  }

  function update(view, cameraInfo) {
    const now = nowSec();
    const dt = Math.max(0, Math.min(0.25, now - lastNow));
    lastNow = now;
    time += dt;
    lastView = view || lastView;
    if (cameraInfo) lastCamera = cameraInfo;
    if (view) {
      const tick = num(view.tick, -1);
      if (tick !== lastTick) {
        lastTick = tick;
        recordInputs(view);
      }
      trackSlots(view);
    }
    draw(view || lastView, cameraInfo || lastCamera);
  }

  // --------------------------------------------------------------- public API

  function setOptions(partial) {
    if (!partial) return;
    const src = partial.accessibility ? { ...partial, ...partial.accessibility } : partial;
    const map = {
      reducedMotion: src.reducedMotion,
      shake: src.shake ?? src.screenShake,
      flash: src.flash ?? src.flashes,
      minimap: src.minimap ?? src.hudMinimap,
    };
    for (const k of Object.keys(map)) {
      if (map[k] != null) opts[k] = !!map[k];
    }
    if (src.hudScale != null) opts.hudScale = clamp(num(src.hudScale, 1), 0.75, 1.5);
  }

  function pushInput(slot, frame) {
    let hist = inputHistory.get(slot);
    if (!hist) {
      hist = createInputHistory();
      inputHistory.set(slot, hist);
    }
    hist.push(frame);
  }

  function clear() {
    banner.length = 0;
    ticker.length = 0;
    prevSlots.clear();
    lastStockLine.clear();
    pendingCause.clear();
    inputHistory.clear();
    results = null;
    spectator = null;
  }

  function dispose() {
    if (typeof window !== 'undefined') window.removeEventListener('resize', onResize);
    if (observer) observer.disconnect();
    if (motionQuery) {
      if (motionQuery.removeEventListener) motionQuery.removeEventListener('change', onMotion);
      else if (motionQuery.removeListener) motionQuery.removeListener(onMotion);
    }
    if (typeof settingsSub === 'function') {
      try {
        settingsSub();
      } catch {
        /* settings store already gone */
      }
    }
    settingsSub = null;
    if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  return {
    update,
    announce,
    handle,
    dispose,
    // additive
    setOptions,
    getOptions: () => ({ ...opts }),
    setStage(s) {
      stage = s || null;
    },
    setData(d, items) {
      if (!d) {
        data = null;
        return;
      }
      const base = data || {};
      if (d.FIGHTERS || d.STAGES || d.ITEMS || d.fighters || d.stages || d.items) {
        // setData({ FIGHTERS, STAGES, ITEMS })
        data = { ...base, ...d };
      } else {
        // setData(FIGHTERS, ITEMS) — the shape shell wires at boot
        data = { ...base, FIGHTERS: d, ITEMS: items || base.ITEMS || null };
      }
    },
    setPractice(p) {
      practice = { ...practice, ...(p || {}) };
    },
    pushInput,
    setConnection(c) {
      connection = c || null;
    },
    showResults(r) {
      results = r || null;
    },
    hideResults() {
      results = null;
    },
    setSpectator(s) {
      spectator = s || null;
    },
    clear,
    /** Introspection for tests and for `shell`'s wiring. */
    debug: () => ({ vw, vh, dpr, time, banner: banner.length, ticker: ticker.length, opts: { ...opts } }),
  };
}

export { createInputHistory, resolveMove, stageOf };
export { panelLayout, minimapRect, safeFrame, indicatorPos, bannerRect } from './layout.js';
export { steadyRect, worldToScreen, screenToWorld } from './projection.js';
export { PLAYER_COLORS, PLAYER_SHAPES } from './theme.js';
