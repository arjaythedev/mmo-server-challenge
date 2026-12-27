import type { Cues } from '../../audio/cues.js';

export const CUES: Cues = {
  'player:hurt': () => ({ sound: 'hurt' }),
  'player:spirit': () => ({ sound: 'spirit' }),
  'player:revived': () => ({ sound: 'heal', rate: 1.2 }),
  'player:ryo': ({ delta }) => (delta > 0 ? { sound: delta >= 100 ? 'gold' : 'coin' } : null),
  'player:scrolls': ({ delta }) => (delta > 0 ? { sound: 'bonus' } : null),
  'player:rank': () => ({ sound: 'rankup' }),
  'player:learnt': () => ({ sound: 'learn' }),
};
