// Stage select. Offline: pick the arena and start. Online: the host picks, everyone
// else sees the choice being made.
//
// An open room always owns the stage, whatever route opened this screen: while a room is
// open the picker can only set the room's stage, never start a local match.

import { el, button, setChildren } from '../dom.js';
import { STAGE_LIST, defaultStageId, stageById } from '../data.js';
import { buildMatchCfg, defaultBotFighters, STOCK_OPTIONS } from '../match.js';
import { netCall, readNet } from '../net.js';

export function createStageSelect(app) {
  return {
    build(data) {
      const s = app.settings();
      const net = readNet(app.api, data);
      const inRoom = () => readNet(app.api, data).inRoom;
      const mode = (data.mode === 'yoink' || (net.inRoom && net.gameMode === 'yoink')) ? 'yoink' : (net.inRoom || data.mode === 'online' ? 'online' : 'offline');
      const stageList = mode === 'yoink' ? STAGE_LIST.filter((st) => st.size === 'xl') : STAGE_LIST;
      const isHost = mode === 'offline' ? true : (net.inRoom ? net.isHost : data.isHost !== false);
      let selected = data.stageId || (net.inRoom && net.stageId) || s.last.stageId || defaultStageId();
      if (mode === 'yoink' && !stageList.find((st) => st.id === selected)) selected = stageList[0]?.id || selected;
      let stocks = data.stocks ?? s.last.stocks ?? 3;
      if (!stageById(selected)) selected = defaultStageId();

      const cards = new Map();
      const grid = el('div', { class: 'bui-cards bui-cards--stages' });
      for (const st of stageList) {
        const card = button('', () => select(st.id), { disabled: !isHost, aria: st.name });
        card.className = `bui-card ${st.id === selected ? 'is-sel' : ''}`;
        card.dataset.stage = st.id;
        setChildren(card,
          el('span', { class: 'bui-row bui-row--between' },
            el('span', { class: 'bui-card__name', text: st.name }),
            el('span', { class: 'bui-badge bui-badge--ok bui-card__sel', text: 'selected' }),
          ),
          el('span', { class: 'bui-row' },
            el('span', { class: `bui-badge ${st.size === 'xl' ? 'bui-badge--xl' : ''}`, text: st.size === 'xl' ? 'XL' : 'compact' }),
            el('span', { class: 'bui-card__tag', text: `${st.platforms?.length || 0} platforms` }),
          ),
          stageMap(st),
        );
        cards.set(st.id, card);
        grid.appendChild(card);
      }

      const detail = el('div', { class: 'bui-note' });
      const primaryBtn = button('', () => startOffline(), { variant: 'primary', size: 'xl', autofocus: true });
      const renderDetail = () => {
        const st = stageById(selected);
        detail.textContent = st
          ? `${st.name} · ${st.size === 'xl' ? 'XL arena: the camera follows the fight' : 'compact arena: fixed framing'} · ${st.platforms?.length || 0} platforms`
          : '';
        primaryBtn.textContent = `START FIGHT · ${st?.name || ''}`;
      };
      renderDetail();

      const applyToRoom = () => {
        app.emit('stage-picked', { stageId: selected });
        netCall(app, 'setStage', [selected], 'stage');
        if (!app.back()) app.go('lobby', {});
      };

      function select(id) {
        if (!isHost) return;
        selected = id;
        for (const [sid, card] of cards) {
          card.classList.toggle('is-sel', sid === id);
          card.setAttribute('aria-pressed', String(sid === id));
        }
        app.set({ last: { stageId: id } });
        renderDetail();
        // In a room the host's pick is the room's pick: apply it and go back to the room.
        if (mode === 'online') applyToRoom();
      }

      function startOffline() {
        if (inRoom()) {
          // A room opened while this screen was up: the room wins, never a local match.
          applyToRoom();
          return;
        }
        const cfg = buildMatchCfg({
          fighterId: data.fighterId || s.last.fighterId,
          stageId: selected,
          botFighterIds: data.bots || defaultBotFighters(data.fighterId || s.last.fighterId),
          stocks: stocks,
          botLevel: data.botLevel ?? s.last.botLevel,
        });
        app.set({ last: { stageId: selected, fighterId: cfg.fighterId, stocks } });
        app.emit('start-match', cfg);
      }

      const stockBtns = [];
      const stockRow = el('div', { class: 'bui-row' }, el('span', { class: 'bui-note', text: 'Stocks' }));
      for (const v of STOCK_OPTIONS) {
        const b = button(String(v), () => {
          stocks = v;
          for (const other of stockBtns) other.classList.toggle('is-on', other === b);
          app.set({ last: { stocks: v } });
        }, { size: 's' });
        b.classList.toggle('is-on', v === stocks);
        stockBtns.push(b);
        stockRow.appendChild(b);
      }
      const footer = [
        button('Back', () => app.back()),
        mode === 'online'
          ? el('span', {
            class: 'bui-note',
            text: isHost ? 'Pick a stage to set it for the room.' : 'The host is choosing the stage.',
          })
          : primaryBtn,
      ];

      const panel = el('div', { class: 'bui-panel bui-panel--wide' },
        el('div', { class: 'bui-row bui-row--between' },
          el('div', { class: 'bui-h2', text: mode === 'online' ? 'Stage (host picks)' : 'Choose a stage' }),
          el('div', { class: 'bui-hint', text: 'Esc / B to go back' }),
        ),
        !isHost ? el('div', { class: 'bui-note', text: 'Only the room host can change the stage. You can look around while you wait.' }) : null,
        grid,
        detail,
        el('div', { class: 'bui-foot' }, footer),
      );

      return {
        el: panel,
        primary: () => (mode === 'online' ? app.back() : primaryBtn.click()),
        back: () => false,
        onShow() {
          cards.get(selected)?.focus();
        },
      };
    },
  };
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svg(tag, attrs) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, String(v));
  return n;
}

/** Schematic of the real collision data: platforms, spawns and blast bounds. */
export function stageMap(stage) {
  const blast = stage.blast || { left: 0, right: 1000, top: 600, bottom: 0 };
  const view = stage.view || {};
  const minX = Math.min(blast.left, view.minX ?? blast.left);
  const maxX = Math.max(blast.right, view.maxX ?? blast.right);
  const minY = Math.min(blast.bottom, view.minY ?? blast.bottom);
  const maxY = Math.max(blast.top, view.maxY ?? blast.top);
  const w = Math.max(1, maxX - minX);
  const h = Math.max(1, maxY - minY);
  const root = svg('svg', {
    class: 'bui-map', viewBox: `${minX} ${-maxY} ${w} ${h}`, preserveAspectRatio: 'xMidYMid meet',
    role: 'img', 'aria-label': `${stage.name} layout`,
  });
  root.appendChild(svg('rect', {
    x: blast.left, y: -blast.top, width: Math.max(1, blast.right - blast.left), height: Math.max(1, blast.top - blast.bottom),
    fill: 'none', stroke: '#ff5a6e', 'stroke-width': Math.max(4, w * 0.004), 'stroke-dasharray': `${w * 0.02} ${w * 0.015}`,
  }));
  for (const p of stage.platforms || []) {
    root.appendChild(svg('rect', {
      x: p.x, y: -(p.y + (p.h || 0)), width: Math.max(1, p.w), height: Math.max(p.h || 0, Math.max(6, h * 0.012)),
      fill: p.oneWay ? '#4e8bff' : '#8fbf5a', opacity: p.oneWay ? 0.85 : 1,
    }));
  }
  for (const sp of stage.spawns || []) {
    root.appendChild(svg('circle', { cx: sp.x, cy: -sp.y, r: Math.max(6, w * 0.008), fill: '#ffd43b' }));
  }
  return root;
}
