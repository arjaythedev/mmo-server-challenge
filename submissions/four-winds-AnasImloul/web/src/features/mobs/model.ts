// The yokai and oni near you, from MOBS: where each is (glided between frames), which way it faces, its health, and
// when it was last struck. This feature is the one writer of store.state.mobs.

import type { Point } from '../../content/data.js';
import type { Context } from '../../core/context.js';
import type { Frozen } from '../../core/store.js';
import { TICK_MS } from '../../core/time.js';
import { ONI_KIND } from '../../net/index.js';
import { ninjaAt } from '../ninjas/index.js';
import { spreadYokai, type Spread } from './spread.js';

export interface Mob {
  spread?: Spread;
  id: number; kind: number; from: Point; to: Point; at: number; dur: number; facing: number; hpPct: number;
  seen: number; movedAt: number; hitAt: number;
}

export interface MobsState { all: Map<number, Mob> }

declare module '../../core/store.js' {
  interface GameState { mobs: MobsState }
}

declare module '../../core/events.js' {
  interface GameEvents {
    /** A yokai or oni left: died (it was struck down) or walked out of view. */
    'mobs:gone': { id: number; kind: number; x: number; y: number; died: boolean };
    'mobs:seen': { id: number; kind: number };
  }
}

/** Whether a kind is an oni (and then its boss id is kind - ONI_KIND). */
export const isOni = (kind: number): boolean => kind >= ONI_KIND;

export const initialMobs = (): MobsState => ({ all: new Map() });

export const mobAt = (m: { readonly from: Readonly<Point>; readonly to: Readonly<Point>; readonly at: number; readonly dur: number }, now: number): Point => {
  const t = Math.min(1, (now - m.at) / m.dur);
  return [m.from[0] + (m.to[0] - m.from[0]) * t, m.from[1] + (m.to[1] - m.from[1]) * t];
};

export function drawnMobAt(m: Frozen<Mob>, now: number): Point {
  const p = mobAt(m, now);
  if (m.spread) { p[0] += m.spread.dx; p[1] += m.spread.dy; }
  return p;
}

export function installMobs({ bus, store, render, game }: Context): void {
  const s = store.own('mobs');

  let last = 0;
  render.update(91, (now) => {
    const dt = now - last;
    last = now;
    if (!s.all.size) return;
    const me = store.state.ninjas.all.get(store.state.player.id);
    const player = me && ninjaAt(me, now), blend = 1 - Math.exp(-dt / 55);
    let occupied = 0;
    for (const m of s.all.values()) if (m.spread) occupied |= 1 << m.spread.slot;
    for (const m of s.all.values()) {
      if (isOni(m.kind)) continue;
      if (!player) { delete m.spread; continue; }
      const [x, y] = mobAt(m, now);
      spreadYokai(m, x - player[0], y - player[1], occupied, blend, game.combat.shuriken.hit_radius);
      if (m.spread) occupied |= 1 << m.spread.slot;
    }
  });

  bus.on('net:mobs', ({ mobs }) => {
    const now = performance.now();
    for (const r of mobs) {
      const m = s.all.get(r.id);
      if (!m) {
        s.all.set(r.id, { id: r.id, kind: r.kind, from: [r.x, r.y], to: [r.x, r.y], at: now, dur: TICK_MS, facing: r.facing, hpPct: r.hpPct, seen: now, movedAt: 0, hitAt: 0 });
        bus.emit('mobs:seen', { id: r.id, kind: r.kind });
        continue;
      }
      const shown = mobAt(m, now), far = Math.hypot(r.x - shown[0], r.y - shown[1]) > 300;
      if (r.x !== m.to[0] || r.y !== m.to[1]) m.movedAt = now;
      if (r.hpPct < m.hpPct) m.hitAt = now;
      Object.assign(m, { from: far ? [r.x, r.y] : shown, to: [r.x, r.y], at: now, dur: Math.min(4 * TICK_MS, Math.max(TICK_MS, now - m.seen)), facing: r.facing, hpPct: r.hpPct, seen: now });
    }
  });

  bus.on('net:hit', ({ target, hpPct }) => {
    const m = s.all.get(target);
    if (m) { m.hitAt = performance.now(); m.hpPct = hpPct; }
  });

  bus.on('net:mob-gone', ({ ids }) => {
    const now = performance.now();
    for (const id of ids) {
      const m = s.all.get(id);
      if (!m) continue;
      s.all.delete(id);
      const [x, y] = drawnMobAt(m, now);
      bus.emit('mobs:gone', { id, kind: m.kind, x, y, died: m.hpPct === 0 || now - m.hitAt < 600 });
    }
  });
}
