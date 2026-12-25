// What fighting sounds like: throws whoosh, jutsu crackle in their element, blasts boom, blows land and KOs ring out.

import type { Cues } from '../../audio/cues.js';

/** The element's own sound: fire, water, leaf or thunder. */
const ELEMENT: Record<string, string> = { fire: 'fire', water: 'water', leaf: 'leaf', thunder: 'thunder' };

export const CUES: Cues = {
  'combat:cast': ({ kind, element, at, mine }) => {
    const vol = mine ? 1 : 0.7;
    switch (kind) {
      case 'shuriken': return { sound: 'throw', at, vol };
      case 'kunai': return { sound: 'kunai', at, vol };
      case 'bomb': case 'caltrops': case 'dynamite': return { sound: 'launch', at, vol };
      case 'jutsu': return { sound: 'whoosh', at, vol, rate: 0.9 };
      case 'second': return [{ sound: ELEMENT[element] ?? 'spirit', at, vol }, { sound: 'powerup', at, vol: vol * 0.5 }];
      case 'smoke': return { sound: 'smoke', at, vol };
      default: return null;
    }
  },
  'combat:blast': ({ kind, element, at, big }) => {
    if (kind === 'caltrops') return { sound: 'bounce', at, vol: 0.6, rate: 1.3 };
    if (kind === 'jutsu') return [{ sound: ELEMENT[element] ?? 'impact', at }, { sound: 'impact', at, vol: 0.6 }];
    return big ? [{ sound: 'boom', at }, { sound: 'explosion', at, rate: 0.85 }] : { sound: 'explosion', at };
  },
  'combat:hit': ({ kind, at, onMe, mine, big }) => {
    if (kind === 'heal') return { sound: 'heal', vol: 0.5, rate: 1.3 };
    if (onMe) return { sound: 'hurt', vol: big ? 1 : 0.8 };
    if (mine) return { sound: 'hit', at, rate: big ? 0.8 : 1.1, vol: big ? 1 : 0.8 };
    return { sound: 'impact', at, vol: 0.45 };
  },
  'combat:ko': ({ at, mine, me, bounty }) => {
    if (mine) return [{ sound: 'ko' }, { sound: bounty > 0 ? 'gold' : 'bonus', delay: 0.25 }];
    if (me) return { sound: 'ko', rate: 0.8 };
    return at ? { sound: 'ko', at, vol: 0.6 } : null;
  },
  'combat:wanted': () => ({ sound: 'alert', vol: 0.7 }),
  'combat:refused': () => ({ sound: 'tick', vol: 0.4, rate: 0.8 }),
};
