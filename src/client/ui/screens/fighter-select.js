// Fighter select: roster cards on the left, a live 3D rig preview with the fighter's
// signature motion on the right, CPU opponents and rules underneath.

import { el, button, setChildren } from '../dom.js';
import {
  FIGHTER_LIST, defaultFighterId, defaultStageId, fighterBlurb, fighterById, fighterMeters, moveLabel, stageById,
} from '../data.js';
import { BOT_LEVELS, STOCK_OPTIONS, botFighterAt, buildMatchCfg, defaultBotFighters } from '../match.js';
import { createPreview, signatureMoveId } from '../preview.js';
import { netCall } from '../net.js';

export function createFighterSelect(app) {
  return {
    build(data) {
      const mode = data.mode === 'online' ? 'online' : (data.mode === 'yoink' ? 'yoink' : 'offline');
      const s = app.settings();
      const taken = data.taken || {};
      let selected = data.selected || s.last.fighterId || defaultFighterId();
      if (mode === 'online' && taken[selected] && !taken[selected].includes('you')) {
        selected = FIGHTER_LIST.find((f) => !taken[f.id])?.id || selected;
      }
      const bots = (data.bots && data.bots.length ? data.bots.slice() : defaultBotFighters(selected));
      let level = data.botLevel ?? s.last.botLevel ?? 2;
      let stocks = data.stocks ?? s.last.stocks ?? 3;

      const previewHost = el('div', { class: 'bui-prev' });
      const phaseEl = el('span', { class: 'bui-prev__phase', text: '' });
      const capEl = el('span', { text: '' });
      previewHost.appendChild(el('div', { class: 'bui-prev__cap' }, phaseEl, capEl));
      const previewNote = el('div', { class: 'bui-note' });
      let preview = null;

      const cards = new Map();
      const captionFor = (f) => (f ? `${f.name} · ${moveLabel(signatureMoveId(f))}` : '');
      const cardGrid = el('div', { class: 'bui-cards bui-cards--fighters' });
      for (const f of FIGHTER_LIST) {
        const holders = taken[f.id] || [];
        const locked = mode === 'online' && holders.length > 0 && !holders.includes('you');
        const card = button('', () => select(f.id), {
          disabled: locked,
          aria: `${f.name}${locked ? ' (taken)' : ''}`,
        });
        card.className = `bui-card ${f.id === selected ? 'is-sel' : ''}`;
        card.dataset.fighter = f.id;
        setChildren(card,
          el('span', { class: 'bui-row bui-row--between' },
            el('span', { class: 'bui-card__name', text: f.name }),
            el('span', { class: 'bui-badge bui-badge--ok bui-card__sel', text: 'selected' }),
          ),
          el('span', { class: 'bui-card__tag', text: fighterBlurb(f) }),
          ...fighterMeters(f).map((m) => el('span', { class: 'bui-meter' },
            el('span', { text: m.label }),
            el('span', { class: 'bui-meter__track' }, el('span', { class: 'bui-meter__fill', style: { width: `${Math.round(m.value * 100)}%` } })),
          )),
          locked ? el('span', { class: 'bui-badge bui-badge--warn', text: `taken by ${holders[0]}` }) : null,
        );
        cards.set(f.id, card);
        cardGrid.appendChild(card);
      }

      const botRow = el('div', { class: 'bui-row' });
      const renderBots = () => {
        setChildren(botRow, el('span', { class: 'bui-note', text: 'CPU opponents' }), ...bots.map((id, i) => {
          const b = button(`CPU ${i + 1}: ${fighterById(id)?.name || id}`, () => {
            bots[i] = botFighterAt(i, id, selected);
            renderBots();
          }, { size: 's' });
          b.setAttribute('aria-label', `CPU ${i + 1} fighter: ${fighterById(id)?.name || id}. Click to change.`);
          return b;
        }));
      };

      const seg = (label, options, current, onPick) => {
        const wrap = el('div', { class: 'bui-row' }, el('span', { class: 'bui-note', text: label }));
        const buttons = options.map((o) => {
          const b = button(o.label, () => {
            onPick(o.value);
            for (const other of buttons) other.classList.toggle('is-on', other === b);
          }, { size: 's' });
          b.classList.toggle('is-on', o.value === current);
          b.setAttribute('aria-pressed', String(o.value === current));
          return b;
        });
        wrap.appendChild(el('span', { class: 'bui-seg' }, buttons));
        return wrap;
      };

      renderBots();

      const rules = el('div', { class: 'bui-col' },
        botRow,
        seg('CPU level', BOT_LEVELS, level, (v) => { level = v; }),
        seg('Stocks', STOCK_OPTIONS.map((v) => ({ value: v, label: String(v) })), stocks, (v) => { stocks = v; }),
      );

      function select(id) {
        const before = selected;
        selected = id;
        for (const [fid, card] of cards) {
          card.classList.toggle('is-sel', fid === id);
          card.setAttribute('aria-pressed', String(fid === id));
        }
        const f = fighterById(id);
        capEl.textContent = captionFor(f);
        if (preview) preview.setFighter(id);
        app.set({ last: { fighterId: id } });
        if (mode === 'offline') {
          // A CPU opponent holding this fighter swaps to the one the player just left.
          const fresh = defaultBotFighters(id);
          let swapped = false;
          for (let i = 0; i < bots.length; i++) {
            if (bots[i] !== id) continue;
            if (!swapped && before !== id && !bots.includes(before)) {
              bots[i] = before;
              swapped = true;
            } else {
              bots[i] = fresh.find((cand) => cand !== id && !bots.includes(cand)) || fresh[i] || id;
            }
          }
          renderBots();
        }
        if (mode === 'online') {
          app.emit('fighter-picked', { fighterId: id });
          netCall(app, 'setFighter', [id], 'setFighter');
        }
      }

      const lastStage = stageById(s.last.stageId || defaultStageId());
      const startNow = () => {
        const cfg = buildMatchCfg({ fighterId: selected, stageId: mode === 'yoink' ? 'citadel' : lastStage?.id, botFighterIds: bots, stocks, botLevel: level });
        cfg.rules = cfg.rules || {};
        cfg.rules.mode = mode === 'yoink' ? 'yoink' : 'classic';
        app.set({ last: { fighterId: selected, stageId: cfg.stageId, stocks, botLevel: level } });
        app.emit('start-match', cfg);
      };

      const footer = mode === 'online'
        ? [
          button('Back', () => app.back()),
          button(`Ready with ${fighterById(selected)?.name || 'fighter'}`, () => {
            app.emit('fighter-picked', { fighterId: selected });
            netCall(app, 'setFighter', [selected], 'setFighter');
            netCall(app, 'setReady', [true], 'ready');
            if (!app.back()) app.go('lobby', {});
          }, { variant: 'primary', size: 'l' }),
        ]
        : [
          button('Back', () => app.back()),
          button(`Fight now on ${lastStage?.name || 'Battle Plains'}`, startNow, { size: 'l' }),
          button('Next: choose stage', () => {
            app.set({ last: { fighterId: selected, stocks, botLevel: level } });
            app.go('stage-select', { mode, fighterId: selected, bots: bots.slice(), botLevel: level, stocks });
          }, { variant: 'primary', size: 'l', autofocus: true }),
        ];

      const panel = el('div', { class: 'bui-panel bui-panel--wide' },
        el('div', { class: 'bui-row bui-row--between' },
          el('div', { class: 'bui-h2', text: mode === 'online' ? 'Choose your fighter' : 'Choose your fighter' }),
          el('div', { class: 'bui-hint', text: 'Arrow keys / D-pad to move, Enter / A to confirm, Esc / B to go back' }),
        ),
        el('div', { class: 'bui-split' },
          el('div', { class: 'bui-col' }, cardGrid, mode === 'offline' ? rules : null),
          el('div', { class: 'bui-col' }, previewHost, previewNote,
            el('div', { class: 'bui-hint', text: 'The preview plays the move this fighter is known for: watch the windup before the hit.' })),
        ),
        el('div', { class: 'bui-foot' }, footer),
      );

      return {
        el: panel,
        primary: () => {
          const btn = panel.querySelector('[data-autofocus="1"]') || panel.querySelector('.bui-btn--primary');
          btn?.click();
        },
        back: () => false,
        onShow() {
          preview = createPreview({
            host: previewHost,
            app,
            onPhase: (p) => { phaseEl.textContent = p === 'placeholder' ? 'Rig unavailable' : p; },
          });
          if (!preview.available) {
            previewNote.textContent = 'Fighter rig not loaded yet — showing a stand-in. The match itself is unaffected.';
          }
          const f = fighterById(selected);
          capEl.textContent = captionFor(f);
          preview.setFighter(selected);
          preview.start();
          const first = cards.get(selected);
          first?.focus();
        },
        dispose() {
          preview?.dispose();
          preview = null;
        },
      };
    },
  };
}
