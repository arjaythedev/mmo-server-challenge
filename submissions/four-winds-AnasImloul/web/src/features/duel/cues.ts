// What duels sound like: a gong when a challenge comes or a fight begins, coins for bets, a fanfare for the winner.

import type { Cues } from '../../audio/cues.js';

export const CUES: Cues = {
  'duel:picking': () => ({ sound: 'open' }),
  'duel:sent': () => ({ sound: 'accept', vol: 0.6 }),
  'duel:asked': () => [{ sound: 'alert', vol: 0.8 }, { sound: 'gong', vol: 0.5, delay: 0.2 }],
  'duel:lapsed': () => ({ sound: 'cancel', vol: 0.5 }),
  'duel:started': ({ mine }) => [{ sound: 'gong', vol: mine ? 1 : 0.7 }, { sound: 'kunai', vol: 0.6, delay: 0.35 }],
  'duel:bet': () => ({ sound: 'coin' }),
  'duel:ended': ({ mine, won, lost, winner }) => {
    if (mine && winner === 0) return { sound: 'bell', vol: 0.7 };
    if (won > 0 || (mine && lost === 0)) return [{ sound: 'bonus' }, { sound: 'gold', delay: 0.3 }];
    if (lost > 0) return { sound: 'cancel', vol: 0.7, rate: 0.8 };
    return { sound: 'bell', vol: 0.5 };
  },
  'duel:refused': () => ({ sound: 'cancel' }),
};
