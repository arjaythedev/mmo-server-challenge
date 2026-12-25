// The menu's sounds (audio/cues.ts plays them).

import type { Cues } from '../../audio/cues.js';

export const CUES: Cues = {
  'menu:chose': () => ({ sound: 'open' }),
  'menu:closed': () => ({ sound: 'cancel', vol: 0.6 }),
  'menu:stepped': () => ({ sound: 'tick', vol: 0.5 }),
};
