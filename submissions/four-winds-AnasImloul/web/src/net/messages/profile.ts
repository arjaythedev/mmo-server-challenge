// You as the server keeps you: resuming a ninja, picking a clan, your profile, vitals and cooldowns, everyone's looks
// and the rewards you get (docs/FOUR-WINDS-PROTOCOL.md).

import type { Connection } from '../connection.js';
import { lookOf, type Look } from '../flags.js';

const C = { RESUME: 0xa0, CLAN: 0xa1 } as const;
const S = { PROFILE: 0xa0, VITALS: 0xa1, COOLDOWNS: 0xa2, LOOK: 0xa3, REWARD: 0xaf } as const;
/** The client frames by the intent they carry. */
export const PROFILE_INTENTS = { resume: C.RESUME, clan: C.CLAN } as const;

/** Everything the server keeps of you. */
export interface Profile {
  token: string; clan: number; picked: boolean; hp: number; hpMax: number; ryo: number; scrolls: number; merit: number; rank: number;
  /** Bit 0 Water Step, 1 Ember Step, 2 second jutsu. */
  learnt: number;
  /** Outfits owned (bit per outfit id, as a bigint: there are more than 32). */
  outfits: bigint; pets: number; outfit: number;
  /** -1 for none. */
  pet: number;
  tools: number[]; food: number[]; kos: number; shrines: number; streak: number;
}

/** What a REWARD is for. */
export type RewardKind = 'ryo' | 'scrolls' | 'food' | 'tool' | 'outfit' | 'fortune' | 'merit' | 'quest' | 'other';
const REWARDS: RewardKind[] = ['ryo', 'scrolls', 'food', 'tool', 'outfit', 'fortune', 'merit', 'quest'];

/** Ticks left on each cooldown. */
export interface Cooldowns { throw: number; jutsu: number; second: number; smoke: number; tool: number }

declare module '../../core/events.js' {
  interface GameEvents {
    'net:profile': Profile;
    /** Your hp and mode (MODE), with ticks left as a spirit and hidden. */
    'net:vitals': { hp: number; mode: number; spiritTicks: number; hiddenTicks: number };
    'net:cooldowns': Cooldowns;
    /** Someone's look: another player's, or (with your id) yours. */
    'net:look': { id: number; look: Look };
    /** Something came your way: kind, which one (food, tool, outfit, fortune outcome, quest), and how much. */
    'net:reward': { kind: RewardKind; id: number; amount: number };
  }
}

export function profile(net: Connection) {
  net.name(PROFILE_INTENTS);

  net.on(S.PROFILE, 'net:profile', (r) => {
    const token = r.u64().toString(), clan = r.u8(), picked = !!r.u8(), hp = r.u8(), hpMax = r.u8(), ryo = Number(r.u64()), scrolls = r.u16(), merit = r.u32();
    const rank = r.u8(), learnt = r.u8(), outfits = r.u64(), pets = r.u32(), outfit = r.u8(), petByte = r.u8();
    const tools = [r.u8(), r.u8(), r.u8(), r.u8()], food = [r.u8(), r.u8(), r.u8(), r.u8()];
    return { token, clan, picked, hp, hpMax, ryo, scrolls, merit, rank, learnt, outfits, pets, outfit, pet: petByte === 255 ? -1 : petByte, tools, food, kos: r.u32(), shrines: r.u32(), streak: r.u16() };
  });
  net.on(S.VITALS, 'net:vitals', (r) => ({ hp: r.u8(), mode: r.u8(), spiritTicks: r.u16(), hiddenTicks: r.u8() }));
  net.on(S.COOLDOWNS, 'net:cooldowns', (r) => ({ throw: r.u16(), jutsu: r.u16(), second: r.u16(), smoke: r.u16(), tool: r.u16() }));
  net.on(S.LOOK, 'net:look', (r) => ({ id: r.u32(), look: lookOf(r.u32()) }));
  net.on(S.REWARD, 'net:reward', (r) => ({ kind: REWARDS[r.u8()] ?? 'other', id: r.u8(), amount: r.u32() }));

  return {
    /** Takes up the ninja kept under `token()` (the one PROFILE last gave; '0' for a new one), sent before HELLO. */
    resume: (token: () => string): void => net.beforeHello(() => net.frame(C.RESUME).u64(token())),
    /** Joins a clan (0 Ember, 1 Tide, 2 Leaf, 3 Storm). */
    pickClan: (clan: number): void => net.send(net.frame(C.CLAN).u8(clan)),
  };
}
