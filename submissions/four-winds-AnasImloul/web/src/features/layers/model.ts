// Shrine platforms allow both walking and climbing. Water and lava require scrolls.

import type { Point } from '../../content/data.js';
import { maskOf } from '../../world/move.js';

export const FOOT = 0, ROOF = 1, WATER = 2, LAVA = 3;
const CELL_UNITS = 25;

/** Whether a cell lets you climb between the ground and the rooftops. */
export const climbable = (mask: Uint8Array, x: number, y: number): boolean => ((maskOf(mask, x, y) ?? 0) & 3) === 3;

/** The nearest cell centre within `cells` of (x, y) whose mask passes `test`, or null. */
export function nearestCell(mask: Uint8Array, x: number, y: number, cells: number, test: (m: number) => boolean): Point | null {
  const cx = Math.floor(x / CELL_UNITS), cy = Math.floor(y / CELL_UNITS);
  let best: Point | null = null, bestD = Infinity;
  for (let dy = -cells; dy <= cells; dy++) for (let dx = -cells; dx <= cells; dx++) {
    const px = (cx + dx + 0.5) * CELL_UNITS, py = (cy + dy + 0.5) * CELL_UNITS;
    if (px < 0 || py < 0 || px > 10000 || py > 10000 || !test(maskOf(mask, px, py) ?? 0)) continue;
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; best = [px, py]; }
  }
  return best;
}

/** The locked layer (water or lava) just ahead as you walk toward (dx, dy), where the ground stops; null if none. */
export function lockedAhead(mask: Uint8Array, x: number, y: number, dx: number, dy: number, usable: (l: number) => boolean): number | null {
  if (!dx && !dy) return null;
  const ax = x + dx * 20, ay = y + dy * 20, m = maskOf(mask, ax, ay) ?? 0;
  if (m & 1) return null;
  for (const l of [WATER, LAVA]) if ((m >> l) & 1 && !usable(l)) return l;
  return null;
}

/** A compass word for the way from (x, y) to (tx, ty). */
export function compass(x: number, y: number, tx: number, ty: number): string {
  const dirs = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'];
  return dirs[((Math.round(Math.atan2(ty - y, tx - x) / (Math.PI / 4)) % 8) + 8) % 8]!;
}
