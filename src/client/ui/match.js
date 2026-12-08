// Building the offline match configuration the app layer consumes.

import { FIGHTER_LIST, defaultFighterId, defaultStageId } from './data.js';

/** Three CPU opponents: the rest of the roster, topped up if the roster is small. */
export function defaultBotFighters(humanFighterId) {
  const others = FIGHTER_LIST.map((f) => f.id).filter((id) => id !== humanFighterId);
  const out = others.slice(0, 3);
  while (out.length < 3) out.push(FIGHTER_LIST[out.length % Math.max(1, FIGHTER_LIST.length)]?.id || humanFighterId);
  return out;
}

export function botFighterAt(index, currentId, humanFighterId) {
  const ids = FIGHTER_LIST.map((f) => f.id);
  if (!ids.length) return currentId;
  const start = Math.max(0, ids.indexOf(currentId));
  return ids[(start + 1) % ids.length];
}

export const BOT_LEVELS = [
  { value: 1, label: 'Easy' },
  { value: 2, label: 'Normal' },
  { value: 3, label: 'Hard' },
];

export const STOCK_OPTIONS = [1, 2, 3, 5, 10];

export function buildMatchCfg({ fighterId, stageId, botFighterIds, stocks, botLevel }) {
  const human = fighterId || defaultFighterId();
  const bots = (botFighterIds && botFighterIds.length ? botFighterIds : defaultBotFighters(human)).slice(0, 3);
  return {
    mode: 'offline',
    fighterId: human,
    stageId: stageId || defaultStageId(),
    slots: [
      { fighterId: human, kind: 'human' },
      ...bots.map((id) => ({ fighterId: id, kind: 'bot', level: botLevel ?? 2 })),
    ],
    rules: { stocks: stocks ?? 3 },
  };
}

