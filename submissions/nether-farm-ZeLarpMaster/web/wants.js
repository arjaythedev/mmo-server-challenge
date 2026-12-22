// What the markets will want, and what can be planted for it. Plain numbers in, plain data out: no DOM, no game state.
// A crop takes three stages to ripen, so planting it now makes it ripe `growSecs(crop)` seconds from now, and a want can only be met
// when the crop is ripe and carried there before the want ends.
import { CROPS, WANT_TICKS } from './farm.js';
import { TICK_MS } from './world.js';

export const PERIOD_SECS = WANT_TICKS * TICK_MS / 1000;   // how long a market wants one crop: 180 s
export const WALK_PACES = 100;                            // paces a second
export const PLAN_REACH = 3100;                           // units: a market farther than this is not planted for
export const PLAN_PERIODS = 4;                            // periods looked at: the one running and the next three
export const PLAN_SLACK = 5;                              // seconds to spare at the market
export const PLAN_WAIT = 90;                              // a want that starts more than this long after the crop ripens is not planted for yet
export const PLAN_MAX_GROWING = 3;                        // growing crops of a kind at which the plan moves on to the next
export const growSecs = (crop) => 3 * CROPS[crop].stage;

// The crop to plant now. `p`: { secsLeft: seconds the running period still lasts, seeds: [5] seed counts, growing: [5] crops of each kind
// already growing, markets: [{ i, d, crops: [crop wanted in the running period, then the next ones] }] }.
// Returns { crop, market, d, from (seconds from now until the want starts, 0 when it is on), until, ripe } or null. The highest crop
// that meets a want wins; for it, the nearest market, then the earliest period.
export function wantPlan(p) {
  for (let c = 5; c >= 1; c--) {
    if (!(p.seeds[c - 1] > 0) || (p.growing && p.growing[c - 1] >= PLAN_MAX_GROWING)) continue;
    const ripe = growSecs(c);
    let best = null;
    for (const m of p.markets) {
      if (m.d > PLAN_REACH) continue;
      for (let j = 0; j < Math.min(PLAN_PERIODS, m.crops.length); j++) {
        if (m.crops[j] !== c) continue;
        const from = j === 0 ? 0 : p.secsLeft + (j - 1) * PERIOD_SECS, until = p.secsLeft + j * PERIOD_SECS;
        if (ripe + m.d / WALK_PACES + PLAN_SLACK > until || from > ripe + PLAN_WAIT) continue;
        if (!best || m.d < best.d - 1 || (Math.abs(m.d - best.d) <= 1 && from < best.from)) best = { crop: c, market: m.i, d: m.d, from, until, ripe };
        break;
      }
    }
    if (best) return best;
  }
  return null;
}

// A want as the player should see it. `w`: { crop, secsLeft, next: [crop, crop] } of a market; `have`: { held (the bag has the crop),
// growing (seconds until my growing crop of that kind ripens, or Infinity) }. A want that ends before that crop could ripen from now
// is `late`: `show` is the next one that can be met ({ crop, from }: seconds until it starts), or just the next one when none can.
export function wantView(w, have) {
  const meet = (crop, secs, h) => h.held || growSecs(crop) <= secs || h.growing <= secs;
  if (meet(w.crop, w.secsLeft, have)) return { ...w, late: false, show: null };
  const later = [w.crop, ...w.next];
  for (let j = 1; j < later.length; j++) {
    const crop = later[j];
    if (meet(crop, w.secsLeft + j * PERIOD_SECS, { held: false, growing: Infinity })) return { ...w, late: true, show: { crop, from: w.secsLeft + (j - 1) * PERIOD_SECS } };
  }
  return { ...w, late: true, show: { crop: w.next[0], from: w.secsLeft } };
}
