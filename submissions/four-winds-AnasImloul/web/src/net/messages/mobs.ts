// Yokai and oni (docs/FOUR-WINDS-PROTOCOL.md): where those near you are each tick, which left, and the raids.

import type { Connection } from '../connection.js';

const S = { MOBS: 0xad, MOB_GONE: 0xae, RAID: 0xb0 } as const;

/** One yokai or oni in a MOBS frame. kind < 100: a yokai kind; 100 + boss id: an oni. */
export interface MobRecord { id: number; kind: number; x: number; y: number; facing: number; hpPct: number }

/** Where a raid stands. */
export type RaidState = 'coming' | 'marching' | 'fallen' | 'reached';
const RAIDS: RaidState[] = ['coming', 'marching', 'fallen', 'reached'];

/** The kind that marks an oni: 100 + its boss id. */
export const ONI_KIND = 100;

declare module '../../core/events.js' {
  interface GameEvents {
    'net:mobs': { tick: number; mobs: MobRecord[] };
    'net:mob-gone': { ids: number[] };
    /** A raid: its state, the boss, the village's clan, the oni's id and hp, and ticks until it starts. */
    'net:raid': { state: RaidState; boss: number; clan: number; oni: number; hpPct: number; ticks: number };
  }
}

export function mobs(net: Connection) {
  net.on(S.MOBS, 'net:mobs', (r) => ({
    tick: r.u32(),
    mobs: r.list(r.u16(), () => ({ id: r.u32(), kind: r.u8(), x: r.f32(), y: r.f32(), facing: r.u8(), hpPct: r.u8() })),
  }));
  net.on(S.MOB_GONE, 'net:mob-gone', (r) => ({ ids: r.list(r.u16(), () => r.u32()) }));
  net.on(S.RAID, 'net:raid', (r) => ({ state: RAIDS[r.u8()] ?? 'coming', boss: r.u8(), clan: r.u8(), oni: r.u32(), hpPct: r.u8(), ticks: r.u16() }));
  return {};
}
