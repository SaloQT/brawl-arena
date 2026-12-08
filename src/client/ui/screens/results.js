// Results: placements, a clear path to a rematch, and the spectator state that follows
// an elimination while the match plays on.

import { el, button } from '../dom.js';
import { fighterById } from '../data.js';
import { netCall, readNet } from '../net.js';

export function createResults(app) {
  return {
    build(data) {
      const mode = data.mode === 'online' ? 'online' : 'offline';
      const spectating = !!data.spectating;
      const slots = (data.slots || []).slice();
      const localSlot = data.localSlot ?? slots.find((s) => s.isLocal)?.slot ?? null;
      const canRematch = data.canRematch !== false && !spectating;

      const ordered = slots.slice().sort((a, b) => {
        const pa = a.place ?? (a.eliminated ? 99 : 0);
        const pb = b.place ?? (b.eliminated ? 99 : 0);
        if (pa !== pb) return pa - pb;
        return (b.stocks || 0) - (a.stocks || 0);
      });

      const winner = data.draw
        ? null
        : slots.find((s) => s.slot === data.winner) || ordered.find((s) => !s.eliminated) || null;

      const leader = ordered.find((s) => !s.eliminated) || null;
      const banner = data.draw
        ? 'DRAW — final stocks fell together'
        : spectating
          ? (leader ? `${leader.tag || `P${(leader.slot ?? 0) + 1}`} leads` : 'Match in progress')
          : winner
            ? (yoink ? `${data.winnerTeam || 'Team'} team wins` : `${winner.tag || `P${(winner.slot ?? 0) + 1}`} wins`)
            : 'Match over';

      const rows = ordered.map((s, i) => {
        const isLocal = s.slot === localSlot || s.isLocal;
        const fighter = fighterById(s.fighterId);
        return el('tr', { class: `${isLocal ? 'is-local' : ''} ${s.eliminated ? 'is-out' : ''}`.trim() },
          el('td', { text: s.place != null ? `#${s.place}` : `#${i + 1}` }),
          el('td', null,
            el('span', { class: 'bui-swatch', style: { background: s.playerColor || '#4e8bff' } }),
            el('span', { text: s.tag || `P${(s.slot ?? i) + 1}` }),
            isLocal ? el('span', { class: 'bui-badge', text: 'you' }) : null,
            s.kind === 'bot' ? el('span', { class: 'bui-badge', text: 'CPU' }) : null,
          ),
          el('td', { text: fighter?.name || s.fighterId || '—' }),
          el('td', null, s.eliminated
            ? el('span', { class: 'bui-badge bui-badge--bad', text: 'out' })
            : el('span', { class: 'bui-badge bui-badge--ok', text: `${s.stocks ?? 0} left` })),
          el('td', { text: s.kos != null ? String(s.kos) : '—' }),
          el('td', { text: s.damageDealt != null ? `${Math.round(s.damageDealt)}%` : '—' }),
          el('td', { text: s.health != null ? `${Math.round(s.health)}%` : '—' }),
        );
      });

      const table = el('table', { class: 'bui-table' },
        el('thead', null, el('tr', null,
          el('th', { text: 'Place' }),
          el('th', { text: 'Player' }),
          el('th', { text: 'Fighter' }),
          el('th', { text: 'Stocks' }),
          el('th', { text: 'KOs' }),
          el('th', { text: 'Damage' }),
          el('th', { text: 'Health' }),
        )),
        el('tbody', null, rows),
      );

      const rematch = () => {
        app.hide();
        app.emit('rematch', { mode });
      };

      const actions = [];
      actions.push(button(mode === 'online' ? 'Rematch (ask the room)' : 'Rematch', rematch, {
        variant: 'primary', size: 'xl', autofocus: true, disabled: !canRematch,
      }));
      if (mode === 'online') {
        const net = readNet(app.api);
        if (net.isHost) {
          actions.push(button('Back to lobby / change map', () => {
            netCall(app, 'backToLobby', [], 'backToLobby');
            app.emit('quit', { to: 'lobby', mode });
          }, { size: 's' }));
        }
      }
      actions.push(button('Change fighter', () => {
        app.emit('quit', { to: 'fighter-select', mode });
        if (mode === 'offline') app.go('fighter-select', { mode });
      }));
      actions.push(button('Lobby', () => {
        app.emit('quit', { to: 'lobby', mode });
        if (mode === 'offline') app.go('lobby', {});
      }, { variant: 'ghost' }));

      const panel = el('div', { class: 'bui-panel' },
        el('div', { class: 'bui-h2', text: spectating ? 'Spectating' : 'Results' }),
        el('div', { class: 'bui-winner', text: banner }),
        data.status ? el('div', { class: 'bui-note', text: data.status }) : null,
        el('div', { class: 'bui-scroll' }, table),
        spectating
          ? el('div', { class: 'bui-note', text: 'You are out of this match — watching the rest of it. The standings update as fighters fall.' })
          : null,
        el('div', { class: 'bui-foot' }, actions),
        mode === 'offline' && !spectating
          ? el('div', { class: 'bui-hint', text: 'Enter is a quick rematch.' })
          : null,
      );

      return {
        el: panel,
        primary: () => {
          if (canRematch) rematch();
        },
        back: () => false,
      };
    },
  };
}
