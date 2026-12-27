// The music's rules, as pure functions: which mood a place and moment calls for (a spirit hears the quiet theme, a
// marching oni near you the raid theme, then the shrine, a village, the marsh, the wild), with margins so walking
// along a border doesn't flip the music back and forth.

import type { Point } from '../../content/data.js';

export type Mood = 'village' | 'wild' | 'shrine' | 'raid' | 'marsh' | 'quiet';

export interface Where {
  joined: boolean; spirit: boolean;
  /** Where you are, in world units. */
  at: Readonly<Point>;
  /** A marching raid: the oni (null when it isn't in view) and the shrine it heads for. */
  raid: { oni: Readonly<Point> | null; village: Readonly<Point> } | null;
  /** The Moon Shrine, if known; live: its meter is coming (you're within its reach). */
  shrine: { at: Readonly<Point>; reach: number; live: boolean } | null;
  /** The village squares (the four clans' and the Hidden Village). */
  villages: readonly Readonly<Point>[];
  /** The Yokai Marsh: x0, y0, x1, y1. */
  marsh: readonly [number, number, number, number];
}

/** Distances that pull a mood in, and how much farther you must go for it to let go. */
export const RAID_NEAR = 1500, VILLAGE_NEAR = 450, LET_GO = 1.3;

const near = (a: Readonly<Point>, b: Readonly<Point>, r: number) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= r;

/** The mood for where you are, given the one playing now (it holds on a little longer past its edge). */
export function moodAt(w: Where, now: Mood | null): Mood {
  if (!w.joined || w.spirit) return 'quiet';
  const k = (m: Mood) => (now === m ? LET_GO : 1);
  if (w.raid && ((w.raid.oni && near(w.at, w.raid.oni, RAID_NEAR * k('raid'))) || near(w.at, w.raid.village, RAID_NEAR * k('raid')))) return 'raid';
  if (w.shrine && (w.shrine.live || near(w.at, w.shrine.at, w.shrine.reach * k('shrine')))) return 'shrine';
  if (w.villages.some((v) => near(w.at, v, VILLAGE_NEAR * k('village')))) return 'village';
  const [x0, y0, x1, y1] = w.marsh, m = now === 'marsh' ? 150 : 0;
  if (w.at[0] >= x0 - m && w.at[0] <= x1 + m && w.at[1] >= y0 - m && w.at[1] <= y1 + m) return 'marsh';
  return 'wild';
}

/** How long a new mood must hold before the music changes to it, in ms: danger and death at once, the rest calmly. */
export const settleMs = (m: Mood): number => (m === 'raid' || m === 'quiet' ? 300 : m === 'shrine' ? 900 : 2000);

/** The weather's mix where you stand, 0 to 1 each: snow in the north, petals in the east, ash in the south, rain over
 * the marsh, a few leaves blowing anywhere else. */
export interface Mix { snow: number; petals: number; ash: number; rain: number; leaves: number }

const ramp = (v: number) => Math.min(1, Math.max(0, v));

export function weatherAt([x, y]: Readonly<Point>, marsh: readonly [number, number, number, number]): Mix {
  const [x0, y0, x1, y1] = marsh;
  const dx = Math.max(x0 - x, 0, x - x1), dy = Math.max(y0 - y, 0, y - y1);
  const rain = ramp(1 - Math.hypot(dx, dy) / 300);
  const snow = ramp((2700 - y) / 500), ash = ramp((y - 7300) / 500), petals = ramp((x - 7300) / 500) * (1 - rain);
  return { snow, petals, ash, rain, leaves: 0.3 * (1 - Math.max(snow, petals, ash, rain)) };
}
