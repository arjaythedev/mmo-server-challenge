// What talking sounds like: a soft voice for lines nearby, a bubble pop for emotes, a horn call for a rally, and the
// bounty news. Raid sounds are handled by the raid feature.

import type { Cues } from '../../audio/cues.js';

export const CUES: Cues = {
  'social:line': ({ channel, mine }) => {
    if (mine) return { sound: 'tick', vol: 0.35, rate: 1.4 };
    if (channel === 'say') return { sound: 'voice', vol: 0.45, rate: 0.9 + Math.random() * 0.3 };
    return { sound: channel === 'clan' ? 'voice2' : 'tick', vol: 0.35 };
  },
  'social:emote': ({ at, mine }) => (mine ? { sound: 'bubble', vol: 0.8 } : at ? { sound: 'bubble', at, vol: 0.7 } : null),
  'social:rally': ({ mine }) => [{ sound: 'alert', vol: mine ? 0.7 : 1 }, { sound: 'gong', vol: 0.35, rate: 1.5, delay: 0.15 }],
  'social:slow': ({ what }) => (what === 'emote' ? null : { sound: 'tick', vol: 0.4, rate: 0.8 }),
  'social:news': ({ kind }) => {
    switch (kind) {
      case 'raid-begins':
      case 'village-reached':
      case 'oni-falls': return null;
      case 'bounty-claimed': return { sound: 'gold', vol: 0.7 };
      case 'bounty-raised': return { sound: 'coin', vol: 0.5 };
      case 'duel-begins': return null;
      default: return null;
    }
  },
};
