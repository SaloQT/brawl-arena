import { el, button } from '../dom.js';

export function createModeSelect(app) {
  return {
    build(data) {
      const panel = el('div', { class: 'bui-panel bui-panel--narrow' },
        el('div', { class: 'bui-h2', text: 'Choose a mode' }),
        el('div', { class: 'bui-note', text: 'Pick how you want to play.' }),
        button('Brawl - Classic', () => {
          app.set({ last: { mode: 'offline' } });
          app.go('fighter-select', { mode: 'offline' });
        }, { variant: 'primary', size: 'xl', autofocus: true }),
        button('Yoink! - Tail Tag', () => {
          app.set({ last: { mode: 'yoink' } });
          app.go('fighter-select', { mode: 'yoink' });
        }, { variant: 'primary', size: 'xl' }),
        el('div', { class: 'bui-foot' },
          button('Back', () => app.back()),
        ),
      );
      return { el: panel, primary: () => {}, back: () => false };
    },
  };
}
