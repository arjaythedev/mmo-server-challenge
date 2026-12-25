// The HUD's sounds (audio/cues.ts plays them): a soft click when a long cooldown is ready again.

import type { Cues } from '../../audio/cues.js';

export const CUES: Cues = {
  'hud:ready': ({ action }) => ({ sound: 'tick', vol: action === 'smoke' || action === 'second' ? 0.5 : 0.35, rate: action === 'jutsu' ? 1.25 : 1 }),
};
