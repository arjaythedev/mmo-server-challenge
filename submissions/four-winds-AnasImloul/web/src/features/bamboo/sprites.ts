import { cream, disc, gold, ink, leaf, mint, rect, red, type Pen } from './grove.js';
import type { Cut, Kind, Trail } from './model.js';

export function sparkle(g: Pen, x: number, y: number, r: number) {
  rect(g, x - r, y, r * 2 + 1, 1, gold);
  rect(g, x, y - r, 1, r * 2 + 1, cream);
  rect(g, x - 1, y - 1, 3, 3, cream);
}

function spirit(g: Pen, y: number) {
  disc(g, 0, y, 9, ink);
  disc(g, 0, y, 8, '#52decd');
  disc(g, 0, y - 1, 7, '#ecffff');
  for (const x of [-4, 2]) {
    rect(g, x, y - 3, 2, 4, '#14415a');
    rect(g, x - 1, y + 2, 3, 1, '#ff997c');
  }
  rect(g, -1, y + 1, 2, 1, ink);
  rect(g, -4, y - 10, 4, 3, '#ecffff');
  leaf(g, 0, y - 14, 1, 7, '#4fca7a');
  leaf(g, 0, y - 14, -1, 5, mint);
}

function bomb(g: Pen, time: number) {
  rect(g, -5, -19, 11, 6, ink);
  for (let i = 0; i < 10; i++) rect(g, i, -19 - 4 * Math.sin(i / 5), 2, 2, '#c76b37');
  sparkle(g, 10, -23, Math.floor(time / 85) % 2 ? 3 : 6);
  disc(g, 0, 0, 17, '#ff533e');
  disc(g, 0, 0, 16, '#240e25');
  disc(g, 0, -2, 13, '#493249');
  disc(g, 2, 0, 12, '#251e36');
  rect(g, -10, -10, 6, 2, '#997789');
  rect(g, -12, -8, 3, 3, '#997789');
  disc(g, 0, -1, 8, red);
  rect(g, -5, 4, 11, 5, red);
  for (const x of [-5, 2]) rect(g, x, -3, 4, 4, ink);
  for (const x of [-3, 0, 3]) rect(g, x, 6, 1, 3, ink);
  rect(g, -1, 2, 3, 2, ink);
}

function stalk(g: Pen, rare: boolean, half: number) {
  const edge = rare ? '#743327' : '#124333', low = rare ? '#db6127' : '#29924b';
  const base = rare ? '#ffa42d' : '#80d341', light = rare ? '#fff399' : '#dafa77';
  const top = half > 0 ? 0 : -22, end = half < 0 ? 0 : 22;
  rect(g, -12, top, 25, end - top, ink);
  rect(g, -10, top, 21, end - top, edge);
  rect(g, -9, top, 17, end - top, low);
  rect(g, -8, top, 11, end - top, base);
  rect(g, -6, top, 3, end - top, light);
  rect(g, 4, top, 1, end - top, base);
  for (const y of [-13, 11]) {
    if (y < top || y > end) continue;
    rect(g, -13, y, 27, 5, ink);
    rect(g, -11, y + 1, 23, 3, low);
    rect(g, -10, y + 1, 19, 1, light);
  }
  rect(g, -10, end - 2, 21, 3, ink);
  rect(g, -11, top - 2, 23, 6, ink);
  rect(g, -9, top - 1, 19, 4, light);
  rect(g, -6, top, 13, 2, edge);
  if (half <= 0) {
    leaf(g, 10, -14, 1, 14, edge);
    leaf(g, 10, -15, 1, 13, light);
    leaf(g, 11, -11, 1, 8, base);
  }
  if (half < 0) rect(g, -10, -3, 21, 3, cream);
  if (rare && !half) spirit(g, 1);
}

export function target(g: Pen, kind: Kind, x: number, y: number, angle: number, time: number) {
  g.save();
  g.translate(Math.round(x), Math.round(y));
  g.rotate(Math.round(angle * 16) / 16);
  if (kind === 'bomb') bomb(g, time);
  else {
    stalk(g, kind === 'spirit', 0);
    if (kind === 'spirit') {
      sparkle(g, -16, -16, 4);
      sparkle(g, 16, 12, 3);
    }
  }
  g.restore();
}

export function burst(g: Pen, cut: Cut, age: number) {
  const t = age / 660, boom = cut.kind === 'bomb', rare = cut.kind === 'spirit';
  g.save();
  g.translate(Math.round(cut.x), Math.round(cut.y));
  g.globalAlpha = Math.min(1, (1 - t) * 3);
  if (boom && t < 0.4) {
    disc(g, 0, 0, Math.round(12 + t * 57), red);
    disc(g, 0, 0, Math.round(10 + t * 39), gold);
    disc(g, 0, 0, 9, cream);
  }
  if (!boom) {
    for (const sign of [-1, 1]) {
      g.save();
      g.rotate(cut.angle);
      g.translate(sign * t * 55, 190 * t * t - 90 * t + sign * t * 18);
      g.rotate(sign * t * 4);
      stalk(g, rare, sign);
      g.restore();
    }
    if (rare) spirit(g, -t * 76);
  }
  for (let k = 0; k < 15; k++) {
    const d = t * (44 + (k % 4) * 21), x = Math.cos(2.4 * k) * d, y = Math.sin(2.4 * k) * d + 45 * t * t;
    if (k % 3 === 0 && !boom) leaf(g, x, y, k % 2 ? -1 : 1, 7, rare ? gold : mint);
    else rect(g, x, y, 3, 2, k % 2 ? cream : boom ? red : gold);
  }
  g.restore();
}

export function blade(g: Pen, trail: Trail[], ms: number) {
  g.lineCap = 'round';
  for (const width of [9, 4, 2]) {
    g.strokeStyle = width === 9 ? '#1fbfb985' : width === 4 ? '#88fff4' : '#ffffff';
    for (let i = 1; i < trail.length; i++) {
      const a = trail[i - 1]!, b = trail[i]!;
      if (b.start) continue;
      g.lineWidth = Math.max(0.5, width * (1 - (ms - b.at) / 145));
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
    }
  }
}
