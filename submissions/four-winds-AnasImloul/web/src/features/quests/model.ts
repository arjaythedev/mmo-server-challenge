// The day's quests from your clan's elder, as QUESTS tells them: this feature is the one writer of store.state.quests.
// Each change says which quests moved on, which are done and which were handed in.

import type { Context } from '../../core/context.js';
import type { Point } from '../../content/data.js';
import type { QuestRecord } from '../../net/index.js';
import { glide } from '../../world/move.js';

export interface QuestsState { list: QuestRecord[]; known: boolean; resetAt: number }

declare module '../../core/store.js' {
  interface GameState { quests: QuestsState }
}

declare module '../../core/events.js' {
  interface GameEvents {
    /** The quests changed: indices that progressed, became done, were taken or handed in; first: the first QUESTS. */
    'quests:changed': { first: boolean; moved: number[]; done: number[]; taken: number[]; handed: number[] };
  }
}

export const initialQuests = (): QuestsState => ({ list: [], known: false, resetAt: 0 });

/** Where you stand now (units), or null before you're in the world. */
export function whereAmI({ store, commands }: Context, now: number): Point | null {
  const me = store.state.player;
  if (!me.joined) return null;
  return commands.run('ninjas.at', me.id) ?? glide(store.state.movement, now);
}

/** The elder of a clan's village. */
export const elderOf = (ctx: Context, clan: number): Point | null => ctx.game.places.villages.find((v) => v.clan === clan)?.elder ?? null;

/** The clan whose elder you stand by (within reach), or -1. */
export function elderNear(ctx: Context, now: number): number {
  const p = whereAmI(ctx, now);
  if (!p) return -1;
  for (const v of ctx.game.places.villages) if (Math.hypot(v.elder[0] - p[0], v.elder[1] - p[1]) <= ctx.game.places.near) return v.clan;
  return -1;
}

export function installQuestsModel({ bus, store }: Context): void {
  const s = store.own('quests');
  bus.on('net:quests', ({ quests, resetSeconds }) => {
    if (resetSeconds) s.resetAt = performance.now() + resetSeconds * 1000;
    const before = s.list, first = !s.known;
    const moved: number[] = [], done: number[] = [], taken: number[] = [], handed: number[] = [];
    quests.forEach((q, i) => {
      const b = before[i];
      if (!b || b.kind !== q.kind || first) return;
      if (q.progress > b.progress && q.state === 'active') moved.push(i);
      if (q.state === 'done' && b.state !== 'done') done.push(i);
      if (q.state === 'active' && b.state === 'offered') taken.push(i);
      if (q.state === 'handed-in' && b.state !== 'handed-in') handed.push(i);
    });
    s.list = quests;
    s.known = true;
    bus.emit('quests:changed', { first, moved, done, taken, handed });
  });
}
