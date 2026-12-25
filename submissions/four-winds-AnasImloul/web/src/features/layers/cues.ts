// What the layers sound like: a hop up onto the roofs, a bounce landing back down, a splash onto water, a hiss of lava.

import type { Cues } from '../../audio/cues.js';

export const CUES: Cues = {
  'layers:climbed': ({ up }) => (up ? { sound: 'jump' } : { sound: 'bounce', rate: 0.9 }),
  'layers:stepped': ({ layer, from }) => {
    if (layer === 2) return { sound: 'splash' };
    if (layer === 3) return { sound: 'lava' };
    if (from === 2) return { sound: 'splash', vol: 0.5, rate: 1.3 };
    return null;
  },
};
