// What the land shows at each castle stage, and how a new stage spreads: plain functions with no drawing, tested in dev/web-test/land.test.js.
// The client derives all of it from the total that everyone offered (game.restoration(): stage 0..8 and the works done after the eighth step);
// nothing comes from the server. art/land.js draws; view.js asks `look` where each thing stands.

// Each stage keeps the earlier ones. 0 bare earth; 1 rubble cleared, graves upright, roadside holes filled; 2 weeds in furrowed rows;
// 3 green sprigs; 4 moss; 5 clipped hedges; 6 pale roses; 7 lamps lit; 8 flowers round every altar.
export function landPlan(stage) {
  const s = stage | 0;
  return { tidy: s >= 1, rows: s >= 2, sprigs: s >= 3, moss: s >= 4, hedges: s >= 5, roses: s >= 6, lamps: s >= 7, flowers: s >= 8 };
}

// A landmark (by the hamlet's index 0..8) is mended once its first work is done, and stays so when the nine come round again.
export const mended = (landmark, works) => works > landmark;

// A thing of the land: shown from stage `min` on, and (rubble) only until stage `max`.
export const shown = (thing, stage) => stage >= (thing.min || 0) && (thing.max === undefined || stage <= thing.max);

// The moment a stage or a work rises: the new state spreads from where the player stands, over RING_MS, in an ellipse (the ground is seen
// from the side, so the ring is wider than tall). Things inside the ring are drawn new, outside old.
export const RING_MS = 3000;
export const RING_SQUASH = 0.62;
export const ringRadius = (elapsedMs, reach) => reach * Math.max(0, Math.min(1, elapsedMs / RING_MS));
export const ringDist = (dx, dy) => Math.hypot(dx, dy / RING_SQUASH);

// The state that applies at (x, y): `cur` is the settled state { stage, works }; `wave` (or null) is { x, y, t0, reach, from, to }.
export function look(cur, wave, x, y, now) {
  if (!wave) return cur;
  if (now - wave.t0 >= RING_MS) return wave.to;
  return ringDist(x - wave.x, y - wave.y) < ringRadius(now - wave.t0, wave.reach) ? wave.to : wave.from;
}
// How far the ring has to go to cover a view whose corners are at (cx, cy) +- (hw, hh) from the player at (px, py).
export function reachOf(px, py, x0, y0, x1, y1) {
  let m = 0;
  for (const x of [x0, x1]) for (const y of [y0, y1]) m = Math.max(m, ringDist(x - px, y - py));
  return m + 30;
}
export const sameState = (a, b) => a.stage === b.stage && a.works === b.works;
