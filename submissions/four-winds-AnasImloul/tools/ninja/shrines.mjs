import { Img } from '../lib.mjs';

export const sites = [
  [76, 82], [196, 82], [316, 82], [316, 202],
  [316, 322], [196, 322], [76, 322], [76, 202],
];

// Allow for any point inside a 3 × 3 landing patch and the full extent of the obstacle cell.
export function reserved(x, y) {
  return sites.some(([a, b], i) => {
    const [c, d] = sites[(i + 1) % sites.length];
    const dx = Math.max(0, Math.abs(x - a) - 2), dy = Math.max(0, Math.abs(y - b) - 2);
    if (dx * dx + dy * dy <= 18 ** 2) return true;
    return x >= Math.min(a, c) - 14 && x <= Math.max(a, c) + 14 &&
           y >= Math.min(b, d) - 14 && y <= Math.max(b, d) + 14;
  });
}

export function shrines(w) {
  for (const [cx, cy] of sites) {
    const x = cx * 16 + 8, y = cy * 16 + 8;
    w.props = w.props.filter(p => Math.hypot(p.x - x, p.y - y) > 160);
    w.props.push({ k: 'moon', x, y: y + 80 });
    for (const side of [-1, 1]) {
      w.props.push({ k: 'statue_monk', x: x + side * 72, y: y - 46 });
      w.props.push({ k: 'banner_white', x: x + side * 96, y: y + 8 });
      w.props.push({ k: 'statue_orb', x: x + side * 72, y: y + 64 });
    }
  }
}

export function moonCourt() {
  const img = new Img(160, 160);
  const ink = '#373446', slate = '#686980', light = '#adb0c0', gold = '#e9b75e', pearl = '#fff1b1';
  const rect = (x, y, w, h, c) => img.rect(x + 80, y + 80, w, h, c);
  for (let y = -76; y <= 76; y++) for (let x = -76; x <= 76; x++) {
    const d = Math.max(Math.abs(x), Math.abs(y), (Math.abs(x) + Math.abs(y)) * 0.71);
    if (d > 75 || (d > 67 && Math.min(Math.abs(x), Math.abs(y)) > 12)) continue;
    const seam = (x + (Math.floor(y / 8) % 2) * 8) % 16 === 0;
    const stone = Math.sin(Math.floor((x + (Math.floor(y / 8) % 2) * 8) / 16) * 73 + Math.floor(y / 8) * 11);
    const c = d > 66 || d < 60 ? seam || y % 8 === 0 ? slate : (y + 79) % 8 === 0 ? '#bcbcc6' : stone > 0 ? '#9998ab' : '#908fa4'
      : d > 65 || d < 61 ? gold : ink;
    rect(x, y, 1, 1, c);
  }
  for (const i of [-1, 1]) for (const j of [-1, 1]) {
    const x = i * 44, y = j * 44;
    for (let n = -7; n <= 7; n++) {
      const r = 7 - Math.abs(n);
      rect(x - r, y + n, r * 2 + 1, 1, ink);
      if (r > 1) rect(x - r + 2, y + n, r * 2 - 3, 1, gold);
    }
    rect(x - 1, y - 2, 3, 5, pearl);
  }
  rect(-25, -40, 50, 65, ink);
  rect(-23, 8, 46, 14, '#793f42');
  for (const x of [-21, -16, 13, 18]) rect(x, 8, 3, 14, '#ce6950');
  for (let n = 0; n < 5; n++) {
    rect(-11 - n, 8 + n * 4, 22 + n * 2, 4, ink);
    rect(-10 - n, 8 + n * 4, 20 + n * 2, 2, light);
  }
  rect(-25, -40, 50, 48, gold);
  rect(-24, -39, 48, 46, ink);
  for (let y = -38; y < 6; y += 4) rect(-23, y, 46, 3, '#4d526f');
  for (let y = -14; y <= 14; y++) for (let x = -14; x <= 14; x++) {
    if (x*x + y*y <= 196 && (x-5)**2 + (y+4)**2 > 144) rect(x, y-16, 1, 1, y < 4 ? pearl : gold);
  }
  rect(4, -26, 2, 10, pearl);
  rect(1, -22, 8, 2, pearl);
  return img;
}
