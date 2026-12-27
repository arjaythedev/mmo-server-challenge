// Why the server refused a client frame: REJECT's reason code by name (docs/FOUR-WINDS-PROTOCOL.md, "Refusals", and
// the core reasons of the repo's docs/PROTOCOL.md). A code with no name here is 'other'.

const REASONS = {
  1: 'not-now', 2: 'too-far', 3: 'cooldown', 4: 'need-item', 5: 'full', 6: 'no-ryo', 7: 'too-fast', 8: 'bad-input',
  9: 'owned', 10: 'need-scrolls', 11: 'spirit', 12: 'rooted', 15: 'use-too-soon', 16: 'not-here', 17: 'locked',
} as const;

export type RejectReason = (typeof REASONS)[keyof typeof REASONS] | 'other';

export const reasonOf = (code: number): RejectReason => REASONS[code as keyof typeof REASONS] ?? 'other';
