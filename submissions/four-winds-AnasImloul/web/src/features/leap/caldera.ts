import { distance, type Round } from './model.js';

export type Pen = CanvasRenderingContext2D;
export const ink = '#210f21', cream = '#fff6cc', gold = '#ffcc54', mint = '#ffb466', red = '#ff7260';

export function rect(g: Pen, x: number, y: number, w: number, h: number, colour: string) {
  g.fillStyle = colour;
  g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

export function disc(g: Pen, x: number, y: number, r: number, colour: string) {
  for (let j = -r; j <= r; j++) {
    const half = Math.floor(Math.sqrt((r + 0.3) ** 2 - j * j));
    rect(g, x - half, y + j, half * 2 + 1, 1, colour);
  }
}

export function sparkle(g: Pen, x: number, y: number, size: number, c: string) {
  for (let i = -size; i <= size; i++) {
    const a = Math.round(size * 0.62 * (1 - Math.abs(i / size)) ** 3);
    rect(g, x - a, y + i, a * 2 + 1, 1, c);
  }
}

export function ring(g: Pen, x: number, y: number, high: boolean) {
  const c = high ? '#6fffea' : gold;
  for (let i = -15; i <= 15; i++) {
    for (let j = -15; j <= 15; j++) {
      const r = i * i + j * j;
      if (r > 225 || r < 64) continue;
      rect(g, x + i, y + j, 1, 1, r > 190 || r < 90 ? ink : i + j < -7 ? cream : c);
    }
  }
  sparkle(g, x, y, 6, c);
  sparkle(g, x + 10, y - 10, 5, cream);
}

export function ninja(g: Pen, x: number, y: number, t: number, air: boolean) {
  const stride = air ? 1 : Math.sin(t / 60);
  const a = Math.round(stride * 7);
  for (const d of [-1, 1]) {
    const foot = x - 5 + d * a, bottom = y - (d * stride > 0 ? 0 : 5);
    rect(g, foot, y - 13, 9, bottom - y + 13, ink);
    rect(g, foot, bottom - 4, 12, 4, ink);
    rect(g, foot + 2, bottom - 6, 6, 2, '#8791af');
  }
  const b = y - (air ? 0 : Math.round(Math.abs(stride) * 2));
  rect(g, x - 10, b - 22, 21, 14, ink);
  rect(g, x - 6, b - 20, 13, 9, '#414067');
  rect(g, x - 9, b - 13, 19, 3, '#cc3444');
  rect(g, x + 7, b - 20, 12, 8, ink);
  rect(g, x + 13, b - 19, 5, 5, '#f4ae6e');
  rect(g, x - 15, b - 19, 11, 8, ink);
  rect(g, x - 14, b - 18, 5, 5, '#697392');
  for (let i = 0; i < 32; i++) {
    const v = b - 24 - i / 5 + Math.sin(i / 5 - t / 90) * 3;
    rect(g, x - 8 - i, v, 1, 7 - Math.floor(i / 8), '#b81735');
    rect(g, x - 8 - i, v, 1, 3, '#ff4637');
  }
  disc(g, x + 2, b - 31, 14, ink);
  rect(g, x - 10, b - 38, 25, 16, ink);
  rect(g, x - 7, b - 41, 18, 5, '#414067');
  rect(g, x - 4, b - 42, 10, 2, '#777099');
  rect(g, x - 11, b - 36, 27, 4, '#e32b36');
  rect(g, x + 2, b - 36, 10, 4, cream);
  rect(g, x, b - 31, 14, 6, '#ffbe7d');
  for (const dx of [4, 11]) rect(g, x + dx, b - 31, 2, 5, ink);
  rect(g, x - 7, b - 24, 21, 4, '#e02a31');
}

export function caldera(w: number, h: number) {
  const bg = document.createElement('canvas');
  bg.width = w; bg.height = h;
  const g = bg.getContext('2d')!, ground = h - 78;
  const sky = g.createLinearGradient(0, 38, 0, ground);
  sky.addColorStop(0, '#54204a'); sky.addColorStop(0.52, '#e95645'); sky.addColorStop(1, '#ffc364');
  g.fillStyle = sky; g.fillRect(0, 0, w, h);
  const sun = Math.round(w * 0.72), top = Math.round(ground * 0.52);
  disc(g, sun, top, 48, '#ff954d');
  disc(g, sun, top, 42, '#ffdf84');
  disc(g, sun, top, 38, '#fff3ae');
  for (let i = 0; i < 24; i++) {
    const x = (113 * i) % w, y = 44 + (37 * i) % (ground - 60);
    for (let j = 0; j < 4; j++) rect(g, x + j * 7, y - j * 2, 72 - j * 19, 2, y < top ? '#9d354b' : '#fc8455');
  }
  for (let i = 0; i < w; i++) {
    const y = Math.floor(ground - 22 - Math.abs(Math.sin(i / 55)) * 40 + Math.sin(i / 6) * 3);
    rect(g, i, y, 1, h - y, '#a73644');
  }
  const peak = Math.round(w * 0.45);
  for (let j = 0; j < ground - top; j++) {
    const a = 19 + j * 1.4 + Math.sin(j / 5) * 3;
    rect(g, peak - a, top + j, a * 2, 1, '#60203b');
    for (const d of [-1, 1]) {
      const x = peak + d * (a * 0.61 + Math.sin(j / 4) * 4);
      rect(g, x - 3, top + j, 7, 1, '#eb3b2a'); rect(g, x, top + j, 2, 1, gold);
    }
  }
  rect(g, peak - 19, top, 38, 4, '#ff9635');
  for (const x of [18, w - 45]) {
    const y = ground - 77;
    for (let i = 0; i < 10; i++) {
      const radius = 30 + i * 5;
      rect(g, x - radius, ground - 8 + i * 4, radius * 2, h - ground, '#431d35');
    }
    rect(g, x - 1, y - 20, 3, 92, ink);
    for (let i = 0; i < 3; i++) {
      const b = y + i * 22, a = 25 + i * 6;
      rect(g, x - a + 10, b, a * 2 - 20, 28, ink);
      for (let j = -a + 14; j < a - 11; j += 6) rect(g, x + j, b + 10, 3, 7, '#ff783a');
      for (let j = -a; j <= a; j++) rect(g, x + j, b + 7 * Math.sin(Math.abs(j / a) * 2.7), 1, 4, ink);
    }
  }
  return bg;
}

export function run(g: Pen, r: Round, ms: number, t: number) {
  const { width: w, height: h } = g.canvas, y = h - 78, x = Math.round(w * 0.24);
  const scroll = distance(Math.max(0, ms));
  rect(g, 0, y + 27, w, 24, '#f2411a');
  for (let i = 0; i < w; i += 4) {
    const a = y + 27 + Math.sin(i / 11 + t / 160) * 3;
    rect(g, i, a, 4, 8, '#ff8720'); rect(g, i, a, 4, 3, '#ffe367');
    rect(g, i, a + 12 + Math.sin(i / 8) * 3, 4, 2, '#ff9e23');
  }
  for (let i = 0; i < 70; i++) {
    const px = (i * 193 + w - (t / 45) % w) % w, py = y + 26 - (t / 19 + i * 113) % y;
    rect(g, px, py, 2, i % 4 ? 2 : 4, i % 3 ? gold : '#ff632f');
  }
  const ledge = (left: number, right: number) => {
    const width = right - left;
    if (left > w || right < 0) return;
    rect(g, left, y, width, 49, ink);
    for (let i = 1; i < width - 8; i += 18) {
      rect(g, left + i, y + 5, Math.min(16, width - i), 12, '#5d3043');
      rect(g, left + i, y + 6, Math.min(13, width - i), 3, '#97504a');
      rect(g, left + i, y + 19, Math.min(16, width - i), 9 + i % 13, '#3f2338');
    }
    rect(g, left, y, width, 5, '#c65139');
    rect(g, left, y, width, 2, mint);
  };
  let start = -180;
  for (const gap of r.gaps) {
    const a = distance(gap.at), b = distance(gap.end);
    ledge(x + start - scroll, x + a - scroll);
    const px = x + (a + b) / 2 - scroll;
    if (!gap.taken && px > -16 && px < w + 16) ring(g, px, y - (gap.high ? 120 : 81), gap.high);
    start = b;
    if (x + a - scroll > w) break;
  }
  ledge(x + start - scroll, w + 1);
  if (r.height > -65) ninja(g, x, y - Math.round(r.height), t, r.height > 0);
}
