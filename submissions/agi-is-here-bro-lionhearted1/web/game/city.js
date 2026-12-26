// Which cells of the art's city are solid for our own character (soft walls) and where nobody spawns.
// web/test/city.mjs exports the same grid to data/city.txt for the server. The server never blocks movement:
// the bots and everyone's real position stay on the open map.
import { N, CELL } from '../render/cityplan.js';

const SOLID_PROPS = new Set(['fountain', 'statue']);

export function wallGrid(plan) {
  const g = new Uint8Array(N * N);
  for (const o of plan.objects) {
    if (o.k !== 'building' && !SOLID_PROPS.has(o.n)) continue;
    for (let y = o.y; y < o.y + o.h; y++) for (let x = o.x; x < o.x + o.w; x++) if (x >= 0 && y >= 0 && x < N && y < N) g[y * N + x] = 1;
  }
  return g;
}

/** Each wall cell's building, so Demo Day (which clears buildings) can open it up. */
export function wallOwners(plan) {
  const owner = new Map();
  for (const o of plan.objects) {
    if (o.k !== 'building' && !SOLID_PROPS.has(o.n)) continue;
    for (let y = o.y; y < o.y + o.h; y++) for (let x = o.x; x < o.x + o.w; x++) owner.set(y * N + x, o);
  }
  return owner;
}

export const cellOf = v => Math.min(N - 1, Math.max(0, Math.floor(v / CELL)));
export const toText = g => Array.from({ length: N }, (_, y) => Array.from(g.subarray(y * N, (y + 1) * N), v => v ? '1' : '0').join('')).join('\n') + '\n';
