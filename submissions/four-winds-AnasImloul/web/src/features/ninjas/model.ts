// The ninjas in view: where each is (glided between the server's words), their flags, names and looks, and where
// their pets trot. You are in it too, under your own id, so everyone draws the same way. This feature is the one
// writer of store.state.ninjas.

import type { Point } from '../../content/data.js';
import type { Context } from '../../core/context.js';
import { TICK_MS } from '../../core/time.js';
import type { Look, PlayerFlags } from '../../net/index.js';

export interface Ninja {
  id: number; name: string;
  /** Drawn gliding from `from` to `to`, starting at `at`, over `dur` ms. */
  from: Point; to: Point; at: number; dur: number;
  flags: PlayerFlags;
  look: Look | null;
  /** When it last moved (for the walk cycle) and when the throw pose last began. */
  movedAt: number; actedAt: number; hurtAt: number;
  /** When the last STATE about it came (ms). */
  seen: number;
}

export interface NinjasState { all: Map<number, Ninja> }

declare module '../../core/store.js' {
  interface GameState { ninjas: NinjasState }
}

declare module '../../core/events.js' {
  interface GameEvents {
    /** A ninja came into view (or you, once in the world). */
    'ninjas:entered': { id: number };
    'ninjas:left': { id: number };
    /** A ninja started throwing or casting (the arm pose), seen from STATE. */
    'ninjas:acted': { id: number };
  }
}

declare module '../../core/commands.js' {
  interface GameCommands {
    /** Where a ninja (you included) is drawn now, or null when not in view. */
    'ninjas.at': (id: number) => Point | null;
    /** A ninja's name as known, or a stand-in. */
    'ninjas.name': (id: number) => string;
    /** A ninja's clan when in view, else null. */
    'ninjas.clan': (id: number) => number | null;
  }
}

export const initialNinjas = (): NinjasState => ({ all: new Map() });

const FAR = 400;

export function installNinjas({ bus, store, commands }: Context): void {
  const s = store.own('ninjas'), me = store.state.player, mv = store.state.movement, names = new Map<number, string>(), looks = new Map<number, Look>();

  const make = (id: number, x: number, y: number, flags: PlayerFlags, now: number): Ninja => ({
    id, name: names.get(id) ?? '', from: [x, y], to: [x, y], at: now, dur: TICK_MS, flags, look: looks.get(id) ?? null,
    movedAt: 0, actedAt: 0, hurtAt: 0, seen: now,
  });

  const place = (n: Ninja, x: number, y: number, flags: PlayerFlags, now: number) => {
    const shown = ninjaAt(n, now), far = Math.hypot(x - shown[0], y - shown[1]) > FAR;
    if (x !== n.to[0] || y !== n.to[1]) n.movedAt = now;
    if (flags.acting && !n.flags.acting) { n.actedAt = now; bus.emit('ninjas:acted', { id: n.id }); }
    if (flags.hurt && !n.flags.hurt) n.hurtAt = now;
    n.dur = Math.min(4 * TICK_MS, Math.max(TICK_MS, now - n.seen));
    n.from = far ? [x, y] : shown;
    n.to = [x, y];
    n.at = now;
    n.flags = flags;
    n.seen = now;
  };

  bus.on('net:state', ({ recs }) => {
    const now = performance.now();
    for (const r of recs) {
      if (r.id === me.id) continue;
      const n = s.all.get(r.id);
      if (n) place(n, r.x, r.y, r.flags, now);
      else { s.all.set(r.id, make(r.id, r.x, r.y, r.flags, now)); bus.emit('ninjas:entered', { id: r.id }); }
    }
  });

  bus.on('net:tick', (m) => {
    const now = performance.now();
    let n = s.all.get(me.id);
    if (!n) { n = make(me.id, m.x, m.y, m.flags, now); n.name = me.name; s.all.set(me.id, n); bus.emit('ninjas:entered', { id: me.id }); }
    if (m.flags.acting && !n.flags.acting) { n.actedAt = now; bus.emit('ninjas:acted', { id: me.id }); }
    if (m.flags.hurt && !n.flags.hurt) n.hurtAt = now;
    n.flags = { ...m.flags, facing: mv.facing };
    n.seen = now;
  });

  /** You are drawn where you walk (predicted), not where the server last had you. */
  bus.on('me:moved', () => {
    const n = s.all.get(me.id);
    if (!n) return;
    Object.assign(n, { from: mv.from, to: mv.to, at: mv.at, dur: TICK_MS });
    if (mv.dir[0] || mv.dir[1]) n.movedAt = performance.now();
  });

  bus.on('net:leave', ({ ids }) => { for (const id of ids) if (s.all.delete(id)) bus.emit('ninjas:left', { id }); });
  bus.on('net:info', ({ id, name }) => { names.set(id, name); const n = s.all.get(id); if (n) n.name = name; });
  bus.on('net:welcome', ({ id, name }) => names.set(id, name));
  bus.on('net:look', ({ id, look }) => { looks.set(id, look); const n = s.all.get(id); if (n) n.look = look; });

  commands.register('ninjas.at', (id) => { const n = s.all.get(id); return n ? ninjaAt(n, performance.now()) : null; });
  commands.register('ninjas.name', (id) => names.get(id) || (id === me.id ? me.name : `Ninja ${id}`));
  commands.register('ninjas.clan', (id) => (id === me.id ? me.clan : s.all.get(id)?.flags.clan ?? null));
}

/** Where a ninja is drawn at `now`: its glide, over the time its last two updates were apart. */
export const ninjaAt = (n: { readonly from: Readonly<Point>; readonly to: Readonly<Point>; readonly at: number; readonly dur: number }, now: number): Point => {
  const t = Math.min(1, (now - n.at) / n.dur);
  return [n.from[0] + (n.to[0] - n.from[0]) * t, n.from[1] + (n.to[1] - n.from[1]) * t];
};
