// Pictures of the generated world for checking it by eye (art/test/, gitignored): the whole island at one pixel a
// tile's average colour, and close-ups drawn exactly as the client draws them (ground tiles, flat decor, then the
// standing props sorted by their base).

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Img, writePNG } from '../lib.mjs';
import { ROOT } from './art.mjs';
import { G } from './model.mjs';

export const TEST = join(ROOT, 'art', 'test', 'ninja');

/** Each tile's mean colour. */
export function means(tiles) {
  return tiles.map((t) => {
    const s = [0, 0, 0];
    for (let i = 0; i < 256; i++) for (let c = 0; c < 3; c++) s[c] += t.d[i * 4 + c];
    return s.map((v) => Math.round(v / 256));
  });
}

/** The whole island, k pixels a cell, each cell its tile's mean colour. */
export function overview(g, k = 2) {
  const m = means(g.tiles), img = new Img(G * k, G * k);
  for (let i = 0; i < G * G; i++) img.rect((i % G) * k, ((i / G) | 0) * k, k, k, [...m[g.index[i]], 255]);
  return img;
}

/**
 * The world from cell (cx, cy), w x h cells, as the client draws it at frame f, scaled by k. `sprites` is the prop
 * atlas ({ img, kinds }) and `props` the placed props.
 */
export function closeup(g, sprites, props, cx, cy, w, h, f = 0, k = 1) {
  const img = new Img(w * 16, h * 16), x0 = cx * 16, y0 = cy * 16;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (cx + x >= G || cy + y >= G) continue;
    let t = g.index[(cy + y) * G + cx + x];
    if (t >= g.animStart) t += f;
    img.draw(g.tiles[t], x * 16, y * 16);
  }
  const blit = (p) => {
    const kd = sprites.kinds[p.k], fr = kd.frames > 1 ? f % kd.frames : 0;
    const sx = kd.x + fr * kd.w, px = p.x - kd.ax - x0, py = p.y - kd.ay - y0;
    if (px > img.w || py > img.h || px + kd.w < 0 || py + kd.h < 0) return;
    for (let j = 0; j < kd.h; j++) for (let i = 0; i < kd.w; i++) {
      const o = ((kd.y + j) * sprites.img.w + sx + i) * 4;
      if (sprites.img.d[o + 3]) img.blend(px + i, py + j, [sprites.img.d[o], sprites.img.d[o + 1], sprites.img.d[o + 2], sprites.img.d[o + 3]]);
    }
  };
  const near = props.filter((p) => p.x > x0 - 200 && p.x < x0 + w * 16 + 200 && p.y > y0 - 50 && p.y < y0 + h * 16 + 250);
  for (const p of near) if (sprites.kinds[p.k].flat) blit(p);
  for (const p of near.filter((p) => !sprites.kinds[p.k].flat).sort((a, b) => a.y + sprites.kinds[a.k].sort - (b.y + sprites.kinds[b.k].sort))) blit(p);
  return k > 1 ? img.scaled(k) : img;
}

export function save(name, img) {
  mkdirSync(TEST, { recursive: true });
  writePNG(join(TEST, name), img);
  return join(TEST, name);
}
