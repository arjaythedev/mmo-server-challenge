import type { Cues } from '../../audio/cues.js';

export const CUES: Cues = {
  'clan:chosen': () => ({ sound: 'accept' }),
  'clan:changed': () => [{ sound: 'gong' }, { sound: 'powerup', delay: 0.3, vol: 0.6 }],
};
