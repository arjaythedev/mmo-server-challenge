// What village life sounds like: a startled chicken squawks.

import type { Cues } from '../../audio/cues.js';

export const CUES: Cues = {
  'feel:startled': ({ name, at }) => (name === 'Chicken' ? { sound: 'bird', at, vol: 0.45, rate: 1.5 } : null),
};
