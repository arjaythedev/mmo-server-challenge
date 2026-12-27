/** A plain picture of the island, one pixel a cell: land by region, water, lava, roofs. */

import { GRID } from '../grid.js';

const LAND = [[226, 168, 110], [128, 172, 96], [104, 164, 72], [232, 232, 240], [88, 140, 64], [140, 116, 104], [96, 184, 214]];

export function minimap(t: { readonly mask: Uint8Array; readonly region: Uint8Array }, ctx: CanvasRenderingContext2D): ImageData {
  const img = ctx.createImageData(GRID, GRID);
  for (let i = 0; i < GRID * GRID; i++) {
    const m = t.mask[i]!, c = m === 4 ? [96, 184, 214] : m === 8 ? [240, 120, 60] : m === 2 || m === 3 ? [150, 90, 60] : LAND[t.region[i]!] ?? LAND[0]!;
    img.data.set([c[0]!, c[1]!, c[2]!, 255], i * 4);
  }
  return img;
}
