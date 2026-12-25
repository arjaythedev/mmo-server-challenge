// What the purse sounds like: the fortune box rattling, slips by rarity (the rarer, the louder), coins for purchases,
// a bite for food.

import type { Cues } from '../../audio/cues.js';

export const CUES: Cues = {
  'economy:pull': () => ({ sound: 'fortune', vol: 0.7 }),
  'economy:fortune': ({ outcome }) => {
    switch (outcome) {
      case 0: return { sound: 'coin', vol: 0.5 };
      case 1: return { sound: 'coin', vol: 0.7, rate: 1.15 };
      case 2: return [{ sound: 'coin' }, { sound: 'bonus', vol: 0.6, delay: 0.1 }];
      case 3: return [{ sound: 'gold' }, { sound: 'bonus', delay: 0.12 }];
      case 4: return [{ sound: 'bell' }, { sound: 'gold', delay: 0.1 }, { sound: 'powerup', delay: 0.3 }];
      default: return [{ sound: 'gong' }, { sound: 'gold', delay: 0.15 }, { sound: 'powerup', delay: 0.35 }, { sound: 'bell', delay: 0.7, rate: 1.2 }];
    }
  },
  'economy:token': () => ({ sound: 'rankup', vol: 0.8, delay: 0.4 }),
  'economy:bought': ({ kind }) => (kind === 'scroll' ? null : [{ sound: 'buy' }, { sound: 'coin', delay: 0.25, vol: 0.6 }]),
  'economy:ate': ({ food }) => (food === 3 ? { sound: 'bubble' } : { sound: 'heal', rate: 1.1, vol: 0.7 }),
  'economy:worn': () => ({ sound: 'powerup', vol: 0.6 }),
};
