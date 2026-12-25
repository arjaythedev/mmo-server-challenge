// The map's chart (web/src/features/map/chart.png): the island in miniature at two pixels a cell, every ground tile
// and standing thing shrunk eight times, each clan's lands washed in its colour and edged with it, and the villages
// marked by a ring in their clan's colour (the Hidden Village's in white).

import { Img, rgba } from '../lib.mjs';
import { sites } from './shrines.mjs';
import { G, R } from './model.mjs';

const K = 2, S = 16 / K;

/** The mean colour of a k x k block of an image at (x, y), with the share of it that is opaque. */
function mean(img, x, y, k) {
  const s = [0, 0, 0];
  let n = 0;
  for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) {
    if (!img.inside(x + i, y + j)) continue;
    const o = ((y + j) * img.w + x + i) * 4;
    if (img.d[o + 3] < 128) continue;
    s[0] += img.d[o]; s[1] += img.d[o + 1]; s[2] += img.d[o + 2]; n++;
  }
  return n ? [Math.round(s[0] / n), Math.round(s[1] / n), Math.round(s[2] / n), n / (k * k)] : [0, 0, 0, 0];
}

const mix = (a, b, t) => [0, 1, 2].map((c) => Math.round(a[c] * (1 - t) + b[c] * t));

export function chart(w, ground, sheet) {
  const img = new Img(G * K, G * K);
  for (let i = 0; i < G * G; i++) {
    const t = ground.tiles[ground.index[i]], cx = i % G, cy = (i / G) | 0;
    for (let j = 0; j < K; j++) for (let q = 0; q < K; q++) { const [r, g, b] = mean(t, q * S, j * S, S); img.set(cx * K + q, cy * K + j, [r, g, b, 255]); }
  }
  const byName = new Map(sheet.kinds.map((k) => [k.name, k]));
  for (const p of [...w.props].sort((a, b) => a.y - b.y)) {
    const k = byName.get(p.k);
    if (k.flat) continue;
    const x0 = p.x - k.ax, y0 = p.y - k.ay;
    for (let y = 0; y < k.h; y += S) for (let x = 0; x < k.w; x += S) {
      const [r, g, b, a] = mean(sheet.img, k.x + x, k.y + y, S);
      if (a >= 0.5) img.set(Math.floor((x0 + x + S / 2) / S), Math.floor((y0 + y + S / 2) / S), [r, g, b, 255]);
    }
  }
  const colours = w.fw.clans.map((c) => rgba(c.colour));
  for (let cy = 0; cy < G; cy++) for (let cx = 0; cx < G; cx++) {
    const reg = w.region[w.i(cx, cy)];
    if (reg > R.STORM) continue;
    const edge = [[1, 0], [0, 1], [-1, 0], [0, -1]].some(([dx, dy]) => w.in(cx + dx, cy + dy) && w.region[w.i(cx + dx, cy + dy)] !== reg && w.region[w.i(cx + dx, cy + dy)] !== R.SEA);
    for (let j = 0; j < K; j++) for (let q = 0; q < K; q++) {
      const x = cx * K + q, y = cy * K + j, here = img.get(x, y);
      img.set(x, y, [...mix(here, colours[reg], edge ? 0.75 : 0.16), 255]);
    }
  }
  const ring = (vx, vy, c) => {
    for (let a = 0; a < 360; a += 2) for (const r of [9, 10]) img.set(Math.round(vx * K + Math.cos((a * Math.PI) / 180) * r), Math.round(vy * K + Math.sin((a * Math.PI) / 180) * r), [...c.slice(0, 3), 255]);
  };
  w.villages.forEach((v, k) => ring(v.centre[0] / 25, v.centre[1] / 25, colours[k]));
  ring(w.hidden[0], w.hidden[1], [255, 255, 255]);
  for (const [cx, cy] of sites) {
    for (let y = -8; y <= 8; y++) for (let x = -8; x <= 8; x++) {
      const d = x * x + y * y;
      if (d > 64) continue;
      const moon = d <= 25 && (x - 2) ** 2 + (y + 2) ** 2 > 16;
      img.set(cx * K + 1 + x, cy * K + 1 + y, moon ? '#fff1b1' : d > 49 ? '#e9b75e' : '#373446');
    }
  }
  return img;
}
