// Placeholder sprites drawn in code, in the moonlit palette, until the real ones are generated.
// Each is { img, ax, ay } (anchor = the pixel that stands on the ground). Seeded, so they never change.
const INK = '#0d142e', STONE = ['#2e3150', '#3e4266', '#575a79', '#727597', '#8e93b3'];
const BARK = ['#1e1828', '#2e2434', '#43384a', '#5e5266'];

function sprite(w, h, ax, ay, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d');
  const px = (a, b, col, ww = 1, hh = 1) => { x.fillStyle = col; x.fillRect(Math.round(a), Math.round(b), ww, hh); };
  draw(px, x);
  outline(c);
  return { img: c, ax, ay };
}
// 1-pixel ink outline around every opaque pixel, like the generated sprites have
function outline(c) {
  const x = c.getContext('2d'), d = x.getImageData(0, 0, c.width, c.height), a = d.data, w = c.width, h = c.height, o = new Uint8ClampedArray(a);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const p = (j * w + i) * 4;
    if (a[p + 3]) continue;
    const n = (di, dj) => { const ii = i + di, jj = j + dj; return ii >= 0 && jj >= 0 && ii < w && jj < h && a[(jj * w + ii) * 4 + 3] > 0; };
    if (n(1, 0) || n(-1, 0) || n(0, 1) || n(0, -1)) { o[p] = 13; o[p + 1] = 20; o[p + 2] = 46; o[p + 3] = 255; }
  }
  x.putImageData(new ImageData(o, w, h), 0, 0);
}
function rng(s) { return () => ((s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x6b43a9b5 | 0) >>> 0) / 4294967296; }

function branches(px, r, x, y, len, ang, w, depth) {
  for (let i = 0; i < len; i++) {
    x += Math.cos(ang); y += Math.sin(ang);
    for (let k = 0; k < w; k++) px(x + k - w / 2, y, k === 0 ? BARK[3] : k === w - 1 ? BARK[1] : BARK[2]);
    ang += (r() - 0.5) * 0.25;
    if (depth > 0 && r() < 0.09 && i > 3) branches(px, r, x, y, len * 0.55, ang + (r() < 0.5 ? -0.8 : 0.8), Math.max(1, w - 1), depth - 1);
  }
}

export function makeArt() {
  const A = {};
  A.grave = sprite(11, 14, 5, 13, px => {
    px(2, 3, STONE[2], 7, 10); px(3, 2, STONE[2], 5, 1); px(4, 1, STONE[3], 3, 1);
    px(2, 3, STONE[3], 1, 10); px(8, 3, STONE[1], 1, 10);
    px(5, 4, STONE[0], 1, 5); px(4, 5, STONE[0], 3, 1);
    px(1, 12, '#2a3a2e', 9, 2);
  });
  A.pillar = sprite(12, 28, 6, 27, px => {
    px(3, 6, STONE[2], 6, 20); px(3, 6, STONE[3], 1, 20); px(8, 6, STONE[1], 1, 20);
    px(2, 24, STONE[1], 8, 3); px(2, 24, STONE[2], 8, 1);
    px(3, 4, STONE[2], 2, 2); px(5, 3, STONE[3], 2, 3); px(7, 5, STONE[2], 1, 1);
    for (let y = 10; y < 24; y += 5) px(4, y, STONE[1], 4, 1);
  });
  A.wall = sprite(28, 18, 14, 17, px => {
    const tops = [6, 5, 5, 7, 9, 8, 10, 12, 11, 13, 9, 8, 8, 10, 12, 14];
    for (let i = 0; i < 26; i++) { const t = tops[(i / 2) | 0] ?? 12; px(i + 1, t, STONE[i % 7 === 0 ? 1 : 2], 1, 16 - t); px(i + 1, t, STONE[3]); }
    for (let y = 9; y < 16; y += 3) for (let i = (y % 2) * 3; i < 26; i += 6) px(i + 1, y, STONE[1], 1, 1);
  });
  A.deadtree = sprite(26, 34, 13, 33, (px) => { const r = rng(7); branches(px, r, 13, 33, 14, -Math.PI / 2, 3, 2); branches(px, r, 13, 22, 10, -Math.PI / 2 - 0.6, 2, 1); branches(px, r, 13, 20, 10, -Math.PI / 2 + 0.7, 2, 1); });
  // a Hollow: a tall ragged shadow with two pale eyes; eyes kept separate so they can glow above the fog
  return A;
}
