// What the war sounds like: a flag snapping as banners change hands, brighter when one of them is your clan's.

import type { Cues } from '../../audio/cues.js';

export const CUES: Cues = {
  'shrine:banners': ({ changed }) => (changed.length ? { sound: 'leaf', vol: 0.5, rate: 1.2 } : null),
};
