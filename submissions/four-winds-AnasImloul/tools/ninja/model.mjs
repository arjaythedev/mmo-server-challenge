// The world's cell model: what the generator fills in and every later step reads. One cell is 25 units and one 16 px
// tile. Coordinates here are in cells unless a name says units.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hash2, noise } from '../lib.mjs';
import { ROOT } from './art.mjs';

export const G = 400, U = 25;

/** Regions: the four clans in fourwinds.json order, the Hidden Village, the Yokai Marsh and the sea. */
export const R = { EMBER: 0, TIDE: 1, LEAF: 2, STORM: 3, HIDDEN: 4, MARSH: 5, SEA: 6 };

/**
 * Land grounds, by priority: where two meet, the higher one's edge (its blob's frame) is drawn into the lower one's
 * cell. A ground with a frame is a blob's base; the rest are a blob's fill, drawn only beside their own base or
 * higher grounds (see fixFills).
 */
export const L = { NONE: 0, ROCK: 1, DMUD: 2, MUD: 3, LSAND: 4, SAND: 5, LPINK: 6, PINK: 7, DIRT: 8, GRASS: 9, DDIRT: 10, DGRASS: 11, SNOW: 12, SNOWB: 13 };

/** Water looks: which TilesetWater blob a water cell is drawn from (its shore ground in brackets). */
export const WS = { NONE: 0, SEA: 1, SAND: 2, GRASS: 3, ICE: 4, PURPLE: 5 };
/** The ground every water look's blob draws on its shore, so the cells around it must be that ground. */
export const SHORE = { [WS.SEA]: L.LSAND, [WS.SAND]: L.LSAND, [WS.GRASS]: L.GRASS, [WS.ICE]: L.SNOW, [WS.PURPLE]: L.MUD };

export const fourwinds = () => JSON.parse(readFileSync(join(ROOT, 'data', 'fourwinds.json'), 'utf8'));

export class World {
  constructor() {
    const n = G * G;
    this.region = new Uint8Array(n).fill(R.SEA);
    this.land = new Uint8Array(n);
    this.water = new Uint8Array(n);
    this.lava = new Uint8Array(n);
    /** Planks over water: docks and bridges, walked on foot. */
    this.deck = new Uint8Array(n);
    /** Roads and plazas (kept clear of props). */
    this.road = new Uint8Array(n);
    /** Building footprints: 1 + the building's index. */
    this.roof = new Int32Array(n);
    /** Cells no prop may stand on: spots, lairs, plazas, doors. */
    this.clear = new Uint8Array(n);
    /** Cells a prop already takes. */
    this.taken = new Uint8Array(n);
    this.buildings = [];
    /** Props: { k: kind name, x, y } in world px (16 a cell), the foot of the sprite. */
    this.props = [];
    this.labels = [];
  }

  in(x, y) { return x >= 0 && y >= 0 && x < G && y < G; }
  i(x, y) { return y * G + x; }
  isWater(x, y) { return !this.in(x, y) || (this.water[y * G + x] && !this.deck[y * G + x]); }
  isLand(x, y) { return this.in(x, y) && !this.water[y * G + x] && !this.lava[y * G + x]; }
  /** Open ground on foot: land, no building, no deck. */
  open(x, y) { const i = y * G + x; return this.isLand(x, y) && !this.roof[i]; }
}

/** Fractal value noise in [0, 1). */
export function fbm(seed, cell, octaves = 3) {
  const ns = Array.from({ length: octaves }, (_, k) => noise(seed + k * 101, cell / 2 ** k));
  return (x, y) => { let s = 0, w = 0, a = 1; for (const f of ns) { s += f(x, y) * a; w += a; a /= 2; } return s / w; };
}

export const h = (x, y, s) => hash2(x, y, s);

/** Every cell in a disc, as [x, y, distance]. */
export function* disc(cx, cy, r) {
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
    const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
    if (d <= r && x >= 0 && y >= 0 && x < G && y < G) yield [x, y, d];
  }
}

/** Points along a smooth path through the control points (Catmull-Rom), about every half cell. */
export function spline(pts) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    const steps = Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) * 2);
    for (let s = 0; s < steps; s++) {
      const t = s / steps, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** Cells within r of a path, each once. */
export function band(path, r) {
  const seen = new Set(), out = [];
  for (const [px, py] of path) for (const [x, y] of disc(px, py, r)) { const k = y * G + x; if (!seen.has(k)) { seen.add(k); out.push([x, y]); } }
  return out;
}
