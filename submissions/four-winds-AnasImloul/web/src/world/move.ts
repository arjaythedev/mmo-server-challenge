import type { Point } from '../content/data.js';
import { TICK_MS } from '../core/time.js';
import { GRID } from './grid.js';

export const STEP = 5, SIZE = 10000;

const clamp = (v: number) => Math.min(SIZE, Math.max(0, v));
export const cellOf = (v: number) => Math.min(GRID - 1, Math.max(0, Math.floor(v / 25)));
export const maskOf = (mask: Uint8Array, x: number, y: number) => mask[cellOf(y) * GRID + cellOf(x)];
export const allows = (mask: Uint8Array, x: number, y: number, layer: number) => (maskOf(mask, x, y) >> layer) & 1;

/** Where a glide from `from` to `to`, started at `at`, has got to by `now`: a tick takes it all the way. */
export function glide(g: { readonly from: Readonly<Point>; readonly to: Readonly<Point>; readonly at: number }, now: number): Point {
  const t = Math.min(1, (now - g.at) / TICK_MS);
  return [g.from[0] + (g.to[0] - g.from[0]) * t, g.from[1] + (g.to[1] - g.from[1]) * t];
}

/** The core movement rule on a layer (docs/CORE.md -> Terrain): slide along walls, stop in corners. */
export function step(mask: Uint8Array, x: number, y: number, dx: number, dy: number, layer: number): Point {
  const tx = clamp(x + STEP * dx), ty = clamp(y + STEP * dy);
  if (allows(mask, tx, ty, layer)) return [tx, ty];
  if (dx && allows(mask, tx, y, layer)) return [tx, y];
  if (dy && allows(mask, x, ty, layer)) return [x, ty];
  return [x, y];
}

/**
 * The layer to walk on toward (dx, dy) between on foot, water and lava: it stays unless the next step needs another
 * that this cell allows too. The rooftops are climbed and left on purpose, so walking never takes you up or down. The
 * caller checks whether the player may use the layer.
 */
export function wantLayer(mask: Uint8Array, x: number, y: number, dx: number, dy: number, layer: number) {
  if ((!dx && !dy) || layer === 1) return layer;
  const tx = clamp(x + STEP * dx), ty = clamp(y + STEP * dy);
  if (allows(mask, tx, ty, layer)) return layer;
  const both = maskOf(mask, x, y) & maskOf(mask, tx, ty);
  for (const l of [0, 2, 3]) if (l !== layer && (both >> l) & 1) return l;
  return layer;
}
