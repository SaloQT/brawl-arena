// Lobby: the first screen. Offline practice is one click away and needs no account;
// the online room panel shows availability, connection status and the share link.

import { el, button, kbd } from '../dom.js';
import {
  ACTION_LIST, actionLabel, defaultFighterId, defaultStageId, fighterById, stageById,
} from '../data.js';
import { labelsFor } from '../bindings.js';
import { DROP_HINT } from '../hints.js';
import { buildMatchCfg, defaultBotFighters } from '../match.js';
import { readNet, subscribeNet, netCall, statusLabel } from '../net.js';

const LEGEND_ACTIONS = ['left', 'right', 'jump', 'down', 'attack', 'special', 'menu', 'mute'];

export function createLobby(app) {
  return {
    build(data) {
      const s = app.settings();
      let mode = s.last.mode || 'offline';
      const lastFighter = fighterById(s.last.fighterId || defaultFighterId());
      const lastStage = stageById(s.last.stageId || defaultStageId());
      const offline = app.offline !== false;

      const quickFight = () => {
        const cfg = buildMatchCfg({
          fighterId: lastFighter?.id,
          stageId: lastStage?.id,
          botFighterIds: defaultBotFighters(lastFighter?.id),
          stocks: s.last.stocks,
          botLevel: s.last.botLevel,
        });
        cfg.rules = cfg.rules || {};
        cfg.rules.mode = mode === 'yoink' ? 'yoink' : 'classic';
        if (mode === 'yoink') cfg.stageId = 'citadel';
        app.set({ last: { fighterId: cfg.fighterId, stageId: cfg.stageId, mode } });
        app.emit('start-match', cfg);
      };

      // While a room is open the lobby must not start a local match: the room owns the
      // stage and the match (qa's finding), so the practice column is held back.
      const inRoom = () => readNet(app.api, data).inRoom;
      const modeBtns = [];
      const modeRow = el('div', { class: 'bui-row' }, el('span', { class: 'bui-note', text: 'Mode' }));
      for (const m of ['offline', 'yoink']) {
        const label = m === 'yoink' ? 'Yoink!' : 'Brawl';
        const b = button(label, () => {
          mode = m;
          for (const other of modeBtns) other.classList.toggle('is-on', other === b);
          app.set({ last: { mode: m } });
        }, { size: 's' });
        b.classList.toggle('is-on', m === mode);
        modeBtns.push(b);
        modeRow.appendChild(b);
      }
      const practiceBtn = button('PLAY PRACTICE · 3 CPU OPPONENTS', () => app.go('fighter-select', { mode: 'offline' }), {
        variant: 'primary', size: 'xl', autofocus: true,
      });
      const quickBtn = button(`QUICK FIGHT · ${lastFighter?.name || 'Blaze'} on ${lastStage?.name || 'Battle Plains'}`, quickFight, {
        size: 'l',
      });
      const practiceStageBtn = button('Practice stage', () => app.go('stage-select', { mode }));
      const playNote = el('div', { class: 'bui-note' });
      const syncPlay = () => {
        const held = inRoom();
        for (const b of [practiceBtn, quickBtn, practiceStageBtn]) b.disabled = held;
        playNote.textContent = held
          ? 'You are in an online room — leave the room to play offline practice.'
          : 'Practice runs entirely in this browser: no account, no download, no internet connection needed.';
      };
      syncPlay();

      const play = el('div', { class: 'bui-col' },
        el('div', { class: 'bui-h2', text: 'Play' }),
        practiceBtn,
        quickBtn,
        playNote,
        el('div', { class: 'bui-row' },
          button('Settings', () => app.go('settings', { from: 'lobby' })),
          practiceStageBtn,
        ),
      );

      const netPanel = el('div', { class: 'bui-col' });
      const renderNet = () => {
        netPanel.replaceChildren(...onlinePanel(app, data));
        syncPlay();
      };
      renderNet();
      const offNet = subscribeNet(app.api, renderNet);
      app.setNetError = (msg) => {
        data.netError = msg;
        renderNet();
      };

      const legend = el('div', { class: 'bui-legend' }, ...legendRows(app));

      const panel = el('div', { class: 'bui-panel bui-panel--wide' },
        el('div', { class: 'bui-row bui-row--between' },
          el('div', null,
            el('h1', { class: 'bui-title', text: 'BRAWL ARENA' }),
            el('div', { class: 'bui-sub', text: readNet(app.api, data).available ? 'Online platform fighter' : 'Platform fighter' }),
          ),
          el('div', { class: 'bui-status' }, offline
            ? [el('span', { class: 'bui-dot bui-dot--ok' }), el('span', { text: 'Practice ready' })]
            : [el('span', { class: 'bui-dot bui-dot--warn' }), el('span', { text: 'Offline' })]),
        ),
        el('div', { class: 'bui-split' }, play, netPanel),
        el('div', { class: 'bui-col' },
          el('div', { class: 'bui-h3', text: 'Controls' }),
          legend,
          el('div', { class: 'bui-hint', text: DROP_HINT }),
        ),
      );

      return {
        el: panel,
        primary: () => {
          if (!inRoom()) app.go('fighter-select', { mode: 'offline' });
        },
        back: () => false,
        dispose() {
          offNet();
          app.setNetError = null;
        },
      };
    },
  };
}

function legendRows(app) {
  const b = app.bindings();
  const rows = [];
  for (const action of LEGEND_ACTIONS) {
    if (!ACTION_LIST.includes(action) && !b.keys[action]?.length) continue;
    const l = labelsFor(b, action);
    const chips = [...l.keys.slice(0, 3), ...l.pad.slice(0, 2)].map((t) => kbd(t));
    rows.push(el('span', { text: actionLabel(action) }));
    rows.push(el('span', { class: 'bui-keyrow' }, chips.length ? chips : el('span', { class: 'bui-note', text: 'unbound' })));
  }
  return rows;
}

function onlinePanel(app, data) {
  const net = readNet(app.api, data);
  if (!net.available) {
    return [el('div', { class: 'bui-note', text: 'Online rooms are available through the hosted game.' })];
  }
  const status = statusLabel(net);
  const s = app.settings();
  const out = [];

  out.push(el('div', { class: 'bui-row bui-row--between' },
    el('div', { class: 'bui-h2', text: 'Online room' }),
    el('div', { class: 'bui-status' },
      el('span', { class: `bui-dot bui-dot--${status.tone}` }),
      el('span', { text: status.text }),
    ),
  ));

  const nameInput = el('input', {
    class: 'bui-input bui-input--wide', maxlength: '12', placeholder: 'Your name', autocomplete: 'off',
    value: s.profile.name || '',
    oninput: (e) => app.set({ profile: { name: e.target.value.slice(0, 12) } }),
  });
  nameInput.setAttribute('aria-label', 'Your name');

  if (data.netError) {
    out.push(el('div', { class: 'bui-note', text: `Room error: ${data.netError}` }));
  }

  if (!net.inRoom) {
    const codeInput = el('input', {
      class: 'bui-input', maxlength: '8', placeholder: 'ROOM CODE', autocomplete: 'off',
      'aria-label': 'Room code',
    });
    codeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        join();
      }
    });
    const join = () => {
      const code = codeInput.value.trim().toUpperCase();
      if (!code) {
        codeInput.focus();
        return;
      }
      const profile = { name: nameInput.value.trim() || s.profile.name, fighterId: s.fighter };
      netCall(app, 'joinRoom', [code, profile], 'join');
    };
    out.push(el('div', { class: 'bui-row' },
      el('span', { class: 'bui-note', text: 'Name' }),
      nameInput,
    ));
    out.push(el('div', { class: 'bui-row' },
      button('Create private room', () => {
        const profile = { name: nameInput.value.trim() || s.profile.name, fighterId: s.fighter };
        netCall(app, 'createRoom', [profile], 'create');
      }, { variant: 'primary' }),
      codeInput,
      button('Join', join),
    ));
    out.push(el('div', { class: 'bui-note', text: 'Rooms hold up to 8 players and are joinable by code or link only.' }));
    return out;
  }

  // In a room.
  const availTone = net.full ? 'bad' : 'ok';
  const availText = net.full ? `FULL · ${net.players.length}/${net.capacity}` : `OPEN · ${net.players.length}/${net.capacity}`;
  const url = net.url || (net.code ? `${location.origin}${location.pathname}?room=${net.code}` : null);
  out.push(el('div', { class: 'bui-row bui-row--between' },
    el('div', { class: 'bui-row' },
      el('span', { class: 'bui-note', text: 'Room' }),
      el('strong', { class: 'bui-link', text: net.code || '—' }),
    ),
    el('span', { class: `bui-badge bui-badge--${availTone}`, text: availText }),
  ));
  if (url) {
    out.push(el('div', { class: 'bui-row' },
      el('span', { class: 'bui-link bui-grow', text: url }),
      button('Copy link', () => copyText(url), { size: 's' }),
    ));
  }
  if (net.inRoom && net.code) {
    const ipRow = el('div', { class: 'bui-row' }, el('span', { class: 'bui-note', text: 'LAN IP: loading...' }));
    out.push(ipRow);
    fetch('/ip').then((r) => r.json()).then((d) => {
      if (d && d.lan) {
        const url = `http://${d.lan}:5173?room=${net.code}`;
        ipRow.replaceChildren(
          el('span', { class: 'bui-link bui-grow', text: url }),
          button('Copy link', () => copyText(url), { size: 's' }),
        );
      } else {
        ipRow.textContent = 'LAN IP: unavailable';
      }
    }).catch(() => { ipRow.textContent = 'LAN IP: unavailable'; });
    const tunnelNote = el('div', { class: 'bui-note', text: 'External: starting tunnel...' });
    out.push(tunnelNote);
    const pollTunnel = () => {
      fetch('/tunnel').then((r) => r.json()).then((d) => {
        if (d && d.url) {
          tunnelNote.textContent = '';
          const row = el('div', { class: 'bui-row' },
            el('span', { class: 'bui-link bui-grow', text: d.url + '?room=' + net.code }),
            button('Copy link', () => copyText(d.url + '?room=' + net.code), { size: 's' }),
          );
          tunnelNote.appendChild(row);
        } else {
          setTimeout(pollTunnel, 1000);
        }
      }).catch(() => { tunnelNote.textContent = 'External: run "cloudflared tunnel --url http://localhost:8787" manually'; });
    };
    pollTunnel();
  }

  const rows = net.players.map((p) => el('tr', { class: p.isLocal ? 'is-local' : '' },
    el('td', null,
      el('span', { class: 'bui-swatch', style: { background: p.color || '#4e8bff' } }),
      p.tag,
      p.isLocal ? el('span', { class: 'bui-badge', text: 'you' }) : null,
    ),
    el('td', { text: p.fighterId ? (fighterById(p.fighterId)?.name || p.fighterId) : 'choosing…' }),
    el('td', null, p.isHost ? el('span', { class: 'bui-badge bui-badge--xl', text: 'host' }) : null),
    el('td', null, el('span', { class: `bui-badge bui-badge--${p.ready ? 'ok' : 'warn'}`, text: p.ready ? 'ready' : 'not ready' })),
  ));
  out.push(el('div', { class: 'bui-scroll' },
    el('table', { class: 'bui-table' },
      el('thead', null, el('tr', null,
        el('th', { text: 'Player' }), el('th', { text: 'Fighter' }), el('th', { text: '' }), el('th', { text: 'State' }))),
      el('tbody', null, rows.length ? rows : el('tr', null, el('td', { colSpan: '4', text: 'Waiting for players…' }))),
    ),
  ));

  const me = net.players.find((p) => p.isLocal);
  const actions = [];
  actions.push(button(me?.ready ? 'Unready' : 'Ready', () => netCall(app, 'setReady', [!(me?.ready)], 'ready'), {
    variant: me?.ready ? undefined : 'primary',
  }));
  actions.push(button('Change fighter', () => app.go('fighter-select', { mode: 'online' })));
  if (net.isHost) {
    actions.push(button('Choose stage', () => app.go('stage-select', { mode: 'online', isHost: true })));
    actions.push(button('Start match', () => app.emit('start-match', {
      mode: 'online', stageId: net.stageId, code: net.code,
    }), { variant: 'primary', disabled: !net.allReady }));
  } else {
    actions.push(el('span', { class: 'bui-note', text: 'The host picks the stage and starts the match.' }));
  }
  actions.push(button('Leave room', () => netCall(app, 'leaveRoom', [], 'leave'), { variant: 'danger', size: 's' }));
  out.push(el('div', { class: 'bui-row' }, actions));
  return out;
}

function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
      return;
    }
  } catch { /* fall through */ }
  fallbackCopy(text);
}

function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } catch { /* nothing else to try */ }
  ta.remove();
}
