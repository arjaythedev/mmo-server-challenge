// What a refusal from the server says to the player, when the feature that sent the frame doesn't explain it itself.

import type { RejectReason } from '../net/index.js';

const TEXT: Record<RejectReason, string> = {
  'not-now': 'Not now', 'too-far': 'Too far away', cooldown: 'Not ready yet', 'need-item': 'You have none of those', full: 'Your pouch is full',
  'no-ryo': 'Not enough ryo', 'too-fast': 'Slow down', 'bad-input': 'That did not work', owned: 'You have that already',
  'need-scrolls': 'Not enough scrolls', spirit: 'Spirits cannot do that', rooted: 'The vines hold you: no throws or jutsu',
  'use-too-soon': 'The fortune box needs a moment', 'not-here': 'You cannot go that way here', locked: 'You have not learnt that step yet', other: 'Refused',
};

export const rejectText = (r: RejectReason): string => TEXT[r];
