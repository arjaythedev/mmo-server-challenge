import type { Cues } from '../../audio/cues.js';

export const CUES: Cues = {
  'quests:changed': ({ done, handed, taken, moved }) => {
    if (handed.length) return [{ sound: 'gold' }, { sound: 'rankup', delay: 0.2 }];
    if (done.length) return [{ sound: 'bell' }, { sound: 'bonus', delay: 0.15 }];
    if (taken.length) return { sound: 'accept' };
    if (moved.length) return { sound: 'tick', vol: 0.6, rate: 1.3 };
    return null;
  },
  'quests:greet': () => ({ sound: 'voice', vol: 0.6 }),
};
