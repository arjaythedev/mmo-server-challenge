// What the shrine sounds like: a gong when it rises, the clock ticking in the bell's last seconds, a lift as you step
// into the ring, and the bell when it's taken (with gold when it's yours).

import type { Cues } from '../../audio/cues.js';

export const CUES: Cues = {
  'shrine:rose': ({ x, y, first }) => (first ? { sound: 'gong', vol: 0.45 } : [{ sound: 'gong' }, { sound: 'bell', at: [x, y], vol: 0.5, delay: 0.7 }]),
  'shrine:countdown': ({ left }) => ({ sound: 'tick', vol: 0.55 + (5 - left) * 0.08, rate: 1 + (5 - left) * 0.06 }),
  'shrine:ring': ({ inside }) => (inside ? { sound: 'powerup', vol: 0.45, rate: 1.1 } : { sound: 'whoosh', vol: 0.25, rate: 1.3 }),
  'shrine:taken': ({ clan, mine }) => {
    if (mine) return [{ sound: 'bell' }, { sound: 'gold', delay: 0.5 }, { sound: 'bonus', delay: 1 }];
    if (clan < 0) return { sound: 'bell', vol: 0.7, rate: 0.85 };
    return [{ sound: 'bell' }, { sound: 'alert', vol: 0.4, delay: 0.5 }];
  },
};
