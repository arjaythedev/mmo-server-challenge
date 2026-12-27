// The flags byte of STATE records and TICK_END, decoded (docs/FOUR-WINDS-PROTOCOL.md, "What every player record carries").

/** A player's mode: walking as normal, hidden in smoke, a spirit after a KO, or in a duel. */
export const MODE = { normal: 0, hidden: 1, spirit: 2, duel: 3 } as const;

export interface PlayerFlags {
  /** 0 down, 1 left, 2 right, 3 up. */
  facing: number;
  /** MODE. */
  mode: number;
  /** Throwing or casting this tick (the arm pose). */
  acting: boolean;
  /** Hurt this tick. */
  hurt: boolean;
  /** The player's clan, 0 to 3. */
  clan: number;
}

export const playerFlags = (f: number): PlayerFlags => ({ facing: f & 3, mode: (f >> 2) & 3, acting: !!((f >> 4) & 1), hurt: !!((f >> 5) & 1), clan: f >> 6 });

/** A player's look (S_LOOK): outfit, pet (-1 none), rank, whether a bounty hangs over them and how much, second jutsu learnt. */
export interface Look { outfit: number; pet: number; rank: number; wanted: boolean; bounty: number; second: boolean }

export const lookOf = (v: number): Look => {
  const wanted = ((v >>> 14) & 1) === 1;
  return { outfit: v & 0x7f, pet: ((v >>> 7) & 0x1f) - 1, rank: (v >>> 12) & 3, wanted, bounty: wanted ? ((v >>> 16) & 0xffff) * 10 : 0, second: ((v >>> 15) & 1) === 1 };
};
