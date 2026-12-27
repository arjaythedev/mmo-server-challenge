// Your clan as it changes: the pick on first join (or keeping the one the winds gave you) and a change at the dojo.

import type { Context } from '../../core/context.js';
import { glide } from '../../world/move.js';
import type { Point } from '../../content/data.js';

declare module '../../core/events.js' {
  interface GameEvents {
    /** You chose a clan on the pick screen (sent, not yet confirmed). */
    'clan:chosen': { clan: number };
    /** Your clan changed (a pick or a dojo change confirmed by PROFILE). */
    'clan:changed': { clan: number; was: number };
    /** The pick screen should open: your first profile came without a picked clan. */
    'clan:ask': { clan: number };
  }
}

/** Where you stand now (units), or null before you're in the world. */
export function whereAmI({ store, commands }: Context, now: number): Point | null {
  const me = store.state.player;
  if (!me.joined) return null;
  return commands.run('ninjas.at', me.id) ?? glide(store.state.movement, now);
}

/** How many ninjas of each clan you can see (you included). */
export function clanCounts({ store }: Context): number[] {
  const out = [0, 0, 0, 0];
  for (const n of store.state.ninjas.all.values()) out[n.flags.clan & 3]!++;
  return out;
}

export function installClanModel({ bus, store }: Context): void {
  const me = store.state.player;
  bus.on('player:profile', ({ first, was }) => {
    if (first) { if (!me.picked) bus.emit('clan:ask', { clan: me.clan }); return; }
    if (me.clan !== was.clan) bus.emit('clan:changed', { clan: me.clan, was: was.clan });
  });
}
