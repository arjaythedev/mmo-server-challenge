// The island's art over its data: each cell's ground tile, the cells whose tiles move, and the props bucketed by the
// chunk their foot is in (flat ones by every chunk they touch, since they are painted into the chunks).

import { CELL, GRID } from '../../../world/grid.js';
import { CHUNK } from '../../../world/terrain/kinds.js';
import type { Terrain } from '../../../world/terrain/map.js';
import type { ArtFiles, Prop, WorldArtFile } from './types.js';

const SPAN = CHUNK * CELL;
const key = (kx: number, ky: number) => ky * 1024 + kx;

export class TerrainArt {
  readonly world: WorldArtFile;
  readonly ground: HTMLImageElement;
  readonly sheet: HTMLImageElement;
  readonly cells: Uint16Array;
  /** Standing props by chunk of their foot. */
  readonly standing = new Map<number, Prop[]>();
  /** Flat props by every chunk they overlap. */
  readonly flat = new Map<number, Prop[]>();
  /** The tallest prop, in px: how far below the view a foot may be and still show. */
  readonly reach: number;

  constructor(readonly land: Terrain, f: ArtFiles) {
    this.world = f.world;
    this.ground = f.ground;
    this.sheet = f.props;
    this.cells = f.cells;
    let reach = 0;
    const p = f.world.props, kinds = f.world.kinds;
    for (let n = 0; n < p.length; n += 3) {
      const [name, sx, sy, w, h, ax, ay, frames, flat, sort] = kinds[p[n]!]!, fx = p[n + 1]!, fy = p[n + 2]!;
      const prop: Prop = { kind: p[n]!, name, x: fx - ax, y: fy - ay, w, h, sx, sy, frames, base: fy + sort, foot: [fx, fy] };
      reach = Math.max(reach, h);
      if (flat) {
        for (let ky = Math.floor(prop.y / SPAN); ky <= Math.floor((prop.y + h) / SPAN); ky++) for (let kx = Math.floor(prop.x / SPAN); kx <= Math.floor((prop.x + w) / SPAN); kx++) push(this.flat, key(kx, ky), prop);
      } else push(this.standing, key(Math.floor(fx / SPAN), Math.floor(fy / SPAN)), prop);
    }
    this.reach = reach;
  }

  /** The tile a cell shows at animation frame `frame`. */
  tileAt(cx: number, cy: number, frame: number): number {
    const t = cx < 0 || cy < 0 || cx >= GRID || cy >= GRID ? this.cells[0]! : this.cells[cy * GRID + cx]!;
    return t >= this.world.animStart ? t + (frame % this.world.frames) : t;
  }

  moves(t: number): boolean { return t >= this.world.animStart; }

  standingIn(kx: number, ky: number): readonly Prop[] { return this.standing.get(key(kx, ky)) ?? []; }

  flatIn(kx: number, ky: number): readonly Prop[] { return this.flat.get(key(kx, ky)) ?? []; }
}

function push<T>(m: Map<number, T[]>, k: number, v: T): void {
  const l = m.get(k);
  if (l) l.push(v);
  else m.set(k, [v]);
}
