// The Moon Shrine as the client knows it: where it stands (the core hotspot), the period and when its bell rings, the
// capture meter when you're near, who took the last one, the banners over the island and the season. This feature
// is the one writer of store.state.shrine.

import type { Context } from '../../core/context.js';
import { TICK_MS } from '../../core/time.js';

/** Ticks in a shrine's period: the hotspot moves every 60 s (the repo's docs/CORE.md). */
export const PERIOD_TICKS = 1200;

export interface ShrineState {
  /** Where the shrine stands, its ring's radius, and whether it has been heard of yet. */
  x: number; y: number; radius: number; known: boolean;
  /** The period (k: ticks [1200k, 1200(k + 1))) and when its bell rings (performance.now() ms). */
  period: number; bellAt: number;
  /** The meter, near the ring: points and standing ninjas per clan, the leader (-1 none), when it last came (ms). */
  points: number[]; standing: number[]; leader: number; meterAt: number;
  /** The last bell: who took it (-1 nobody) and the region. */
  last: { clan: number; region: number } | null;
  /** The clan flying over each of the 16 regions (-1 none). */
  banners: number[];
  season: { shrines: number[]; kos: number[]; kages: string[] };
}

declare module '../../core/store.js' {
  interface GameState { shrine: ShrineState }
}

declare module '../../core/events.js' {
  interface GameEvents {
    /** A new shrine rose at (x, y): the hotspot moved (first: the one there when you joined). */
    'shrine:rose': { x: number; y: number; first: boolean };
    /** The meter changed; near: whether you're within its reach. */
    'shrine:meter': void;
    /** The bell rang: who took the shrine, the region, and what you got. */
    'shrine:taken': { clan: number; region: number; ryo: number; scrolls: number; mine: boolean };
    'shrine:banners': { changed: number[] };
    'shrine:season': void;
    /** The bell's last seconds (5 to 1), told once each by the meter. */
    'shrine:countdown': { left: number };
    /** You stepped into (or out of) the ring. */
    'shrine:ring': { inside: boolean };
  }
}

export const initialShrine = (): ShrineState => ({
  x: 5000, y: 5000, radius: 200, known: false, period: 0, bellAt: 0, points: [0, 0, 0, 0], standing: [0, 0, 0, 0], leader: -1, meterAt: -Infinity,
  last: null, banners: Array(16).fill(-1), season: { shrines: [0, 0, 0, 0], kos: [0, 0, 0, 0], kages: ['', '', '', ''] },
});

/** Whether the meter is fresh: it comes twice a second only while you're near the ring. */
export const meterLive = (s: { readonly meterAt: number }, now: number): boolean => now - s.meterAt < 1500;

const COMPASS = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'] as const;

/** The compass point a step of (dx, dy) heads to (y grows southward). */
export const compass = (dx: number, dy: number): string => COMPASS[Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) & 7]!;

/** Ms until the bell rings. */
export const bellLeft = (s: { readonly bellAt: number }, now: number): number => Math.max(0, s.bellAt - now);

/** Each clan's share of the meter's points (0 to 1), all zero when nobody has any. */
export function shares(points: readonly number[]): number[] {
  const total = points.reduce((a, b) => a + b, 0);
  return points.map((p) => (total > 0 ? p / total : 0));
}

/** Whether a point (units) stands inside the ring. */
export const inRing = (s: { readonly x: number; readonly y: number; readonly radius: number }, at: readonly number[]): boolean =>
  Math.hypot(at[0]! - s.x, at[1]! - s.y) <= s.radius;

export function installShrine({ bus, store }: Context): void {
  const s = store.own('shrine'), me = store.state.player;

  /** The bell rings on the period's last tick; the server tick comes with every TICK_END. */
  bus.on('net:tick', ({ tick }) => {
    const left = PERIOD_TICKS - (tick % PERIOD_TICKS);
    s.period = Math.floor(tick / PERIOD_TICKS);
    s.bellAt = performance.now() + left * TICK_MS;
  });

  bus.on('net:hotspot', ({ x, y, radius }) => {
    const first = !s.known;
    if (s.known && x === s.x && y === s.y) return;
    Object.assign(s, { x, y, radius, known: true, meterAt: -Infinity, points: [0, 0, 0, 0], standing: [0, 0, 0, 0], leader: -1 });
    bus.emit('shrine:rose', { x, y, first });
  });

  bus.on('net:shrine', (m) => {
    Object.assign(s, { points: m.points, standing: m.standing, leader: m.leader, meterAt: performance.now() });
    bus.emit('shrine:meter');
  });

  bus.on('net:taken', (m) => {
    s.last = { clan: m.clan, region: m.region };
    bus.emit('shrine:taken', { clan: m.clan, region: m.region, ryo: m.ryo, scrolls: m.scrolls, mine: m.clan === me.clan && m.clan >= 0 });
  });

  /** The first word on the banners is how things stand, not a change of hands. */
  let heard = false;
  bus.on('net:banners', ({ regions }) => {
    const changed = regions.flatMap((c, i) => (c !== s.banners[i] ? [i] : []));
    s.banners = regions;
    if (!heard) { heard = true; bus.emit('shrine:banners', { changed: [] }); return; }
    if (changed.length) bus.emit('shrine:banners', { changed });
  });

  bus.on('net:season', (m) => { s.season = m; bus.emit('shrine:season'); });
}
