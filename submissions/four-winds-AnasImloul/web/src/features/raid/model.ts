// The oni raid as the client knows it: its state, the boss, the village it marches on, the oni's id and health, and
// when it starts. This feature is the one writer of store.state.raid.

import type { Context } from '../../core/context.js';
import { TICK_MS } from '../../core/time.js';
import type { RaidState } from '../../net/index.js';

export interface RaidInfo {
  /** null: no raid heard of. */
  state: RaidState | null;
  boss: number; clan: number; oni: number; hpPct: number;
  /** When it starts marching (ms), while it is coming. */
  startsAt: number;
  /** When the last word came (ms). */
  at: number;
  /** Whether you struck this raid's oni (a share of the chest if it falls). */
  struck: boolean;
}

declare module '../../core/store.js' {
  interface GameState { raid: RaidInfo }
}

declare module '../../core/events.js' {
  interface GameEvents {
    /** A raid's state changed (was: the state before). */
    'raid:changed': { was: RaidState | null };
  }
}

export const initialRaid = (): RaidInfo => ({ state: null, boss: 0, clan: 0, oni: 0, hpPct: 100, startsAt: 0, at: 0, struck: false });

/** Whether a raid is under way or about to be. */
export const raidOn = (r: { readonly state: RaidState | null }): boolean => r.state === 'coming' || r.state === 'marching';

export function installRaid({ bus, store }: Context): void {
  const r = store.own('raid'), me = store.state.player;
  bus.on('net:raid', (m) => {
    const was = r.state, now = performance.now();
    if (m.oni !== r.oni || (!raidOn(r) && raidOn(m))) r.struck = false;
    Object.assign(r, { state: m.state, boss: m.boss, clan: m.clan, oni: m.oni, hpPct: m.hpPct, startsAt: now + m.ticks * TICK_MS, at: now });
    if (was !== m.state) bus.emit('raid:changed', { was });
  });
  bus.on('net:hit', ({ target, from, hpPct }) => {
    if (!r.oni || target !== r.oni) return;
    r.hpPct = hpPct;
    if (from === me.id) r.struck = true;
  });
}
