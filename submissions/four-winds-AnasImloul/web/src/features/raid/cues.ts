// What a raid sounds like: an alarm and a deep gong when an oni stirs, the gong again as it sets out, a boom and gold
// when it falls, a crash when it reaches the shrine.

import type { Cues } from '../../audio/cues.js';

export const CUES: Cues = {
  'raid:alert': ({ state, mine, struck }) => {
    switch (state) {
      case 'coming': return [{ sound: 'alert', vol: mine ? 1 : 0.7 }, { sound: 'gong', rate: 0.7, delay: 0.35 }];
      case 'marching': return [{ sound: 'gong', rate: 0.6 }, { sound: 'thunder', vol: 0.5, delay: 0.2 }];
      case 'fallen': return [{ sound: 'boom' }, { sound: struck ? 'gold' : 'bonus', delay: 0.35 }];
      case 'reached': return [{ sound: 'explosion', rate: 0.7 }, { sound: 'gong', rate: 0.5, vol: 0.7, delay: 0.3 }];
      default: return null;
    }
  },
};
