// The Ninja Adventure tile sheets (art/free/ninja, CC0) as the generator reads them: whole sheets, 16 px tiles and
// cuts, and the pack's 47-tile blob autotiles. Every blob in TilesetFloor and TilesetWater shares one layout: the
// tile for a cell of the blob's fill picked by which of its 8 neighbours lie outside it (BLOB below).

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Img, readPNG } from '../lib.mjs';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const NINJA = join(ROOT, 'art', 'free', 'ninja');
export const T = 16;

const sheets = new Map();
/** A sheet by its path under art/free/ninja (Backgrounds/Tilesets/ is the default folder). */
export function sheet(name) {
  if (!sheets.has(name)) sheets.set(name, readPNG(resolve(NINJA, name.endsWith('.png') ? name : `Backgrounds/Tilesets/${name}.png`)));
  return sheets.get(name);
}

/** A w x h px cut of a sheet at (x, y) px. */
export function cut(name, x, y, w, h) {
  const s = sheet(name), out = new Img(w, h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (s.inside(x + i, y + j)) {
    const o = ((y + j) * s.w + x + i) * 4, p = (j * w + i) * 4;
    out.d[p] = s.d[o]; out.d[p + 1] = s.d[o + 1]; out.d[p + 2] = s.d[o + 2]; out.d[p + 3] = s.d[o + 3];
  }
  return out;
}

/** One 16 px tile of a sheet, by tile column and row. */
export const tile = (name, tx, ty) => cut(name, tx * T, ty * T, T, T);

// Neighbour bits: a set bit means that neighbour lies outside the blob.
export const N = 1, E = 2, S = 4, W = 8, NE = 16, SE = 32, SW = 64, NW = 128;
export const DIRS = [[0, -1, N], [1, 0, E], [0, 1, S], [-1, 0, W], [1, -1, NE], [1, 1, SE], [-1, 1, SW], [-1, -1, NW]];

/** A diagonal counts only when both sides next to it are inside: the 256 masks fall into the blob's 47 tiles. */
export function reduce(m) {
  let r = m & 15;
  if (m & NE && !(m & (N | E))) r |= NE;
  if (m & SE && !(m & (S | E))) r |= SE;
  if (m & SW && !(m & (S | W))) r |= SW;
  if (m & NW && !(m & (N | W))) r |= NW;
  return r;
}

const LAYOUT = [
  [0, 0, N | W], [1, 0, N], [2, 0, N | E], [3, 0, N | W | E], [4, 0, N | W | SE], [5, 0, N | SE], [6, 0, N | SW], [7, 0, N | E | SW], [8, 0, N | SW | SE], [9, 0, NE | SW],
  [0, 1, W], [1, 1, 0], [2, 1, E], [3, 1, W | E], [4, 1, W | SE], [5, 1, SE], [6, 1, SW], [7, 1, E | SW], [8, 1, SW | SE], [9, 1, NW | SE],
  [0, 2, S | W], [1, 2, S], [2, 2, S | E], [3, 2, W | E | S], [4, 2, W | NE], [5, 2, NE], [6, 2, NW], [7, 2, E | NW], [8, 2, NW | NE], [9, 2, NW | NE | SW], [10, 2, NW | NE | SE],
  [0, 3, N | S | W], [1, 3, N | S], [2, 3, N | S | E], [3, 3, N | S | E | W], [4, 3, W | S | NE], [5, 3, S | NE], [6, 3, S | NW], [7, 3, E | S | NW], [8, 3, S | NW | NE], [9, 3, NW | SW | SE], [10, 3, NE | SW | SE],
  [4, 4, W | NE | SE], [5, 4, NE | SE], [6, 4, NW | SW], [7, 4, E | NW | SW], [8, 4, NW | NE | SW | SE],
];

/** Reduced neighbour mask -> [column, row] in a blob block. */
export const BLOB = new Map(LAYOUT.map(([c, r, m]) => [m, [c, r]]));
{
  const all = new Set();
  for (let m = 0; m < 256; m++) all.add(reduce(m));
  for (const m of all) if (!BLOB.has(m)) throw new Error(`blob layout has no tile for mask ${m}`);
  if (BLOB.size !== 47) throw new Error(`blob layout lists ${BLOB.size} tiles, not 47`);
}

/** The blob tile of a block at (bx, by) tiles for a reduced mask. */
export const blobTile = (name, bx, by, mask) => { const [c, r] = BLOB.get(mask); return tile(name, bx + c, by + r); };

/** The colours of a set of tiles, as packed RGB numbers. */
export function palette(tiles) {
  const s = new Set();
  for (const t of tiles) for (let i = 0; i < t.w * t.h; i++) if (t.d[i * 4 + 3]) s.add((t.d[i * 4] << 16) | (t.d[i * 4 + 1] << 8) | t.d[i * 4 + 2]);
  return s;
}

export const rgbAt = (img, i) => (img.d[i * 4] << 16) | (img.d[i * 4 + 1] << 8) | img.d[i * 4 + 2];

/** A copy of an image. */
export function copy(img) { const o = new Img(img.w, img.h); o.d.set(img.d); return o; }
