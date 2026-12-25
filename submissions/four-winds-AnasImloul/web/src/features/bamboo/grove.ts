export type Pen = CanvasRenderingContext2D;
export const ink = '#081d2b', cream = '#fff6cc', gold = '#ffcc54', mint = '#a4f198', red = '#ff7260';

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

export function leaf(g: Pen, x: number, y: number, dir: number, size: number, c: string) {
  for (let i = 0; i < size; i++) {
    const half = Math.floor(Math.sin(i / size * Math.PI) * size * 0.17);
    rect(g, x + dir * i, y + Math.floor(i * i / size * 0.65) - half, 1, 1 + 2 * half, c);
  }
}

function gate(g: Pen, x: number, y: number) {
  const dark = '#254047', wood = '#a34a38', lit = '#fb9963';
  for (const sign of [-1, 1]) {
    const a = x + sign * 36;
    rect(g, a - 5, y - 78, 11, 80, dark);
    rect(g, a - 4, y - 78, 7, 68, wood);
    rect(g, a - 3, y - 78, 2, 68, lit);
    rect(g, a - 7, y - 9, 15, 11, dark);
  }
  rect(g, x - 51, y - 66, 103, 7, dark);
  rect(g, x - 51, y - 66, 103, 4, wood);
  rect(g, x - 51, y - 66, 103, 1, lit);
  rect(g, x - 5, y - 79, 11, 16, dark);
  rect(g, x - 3, y - 77, 7, 12, '#ffc477');
  for (let i = -62; i <= 62; i++) {
    const rise = Math.round(7 * (i / 62) ** 6);
    rect(g, x + i, y - 84 - rise, 1, 6, '#183945');
    rect(g, x + i, y - 85 - rise, 1, 1, '#7f9475');
    if (Math.abs(i) < 56) rect(g, x + i, y - 78 - rise, 1, 5, wood);
    if (Math.abs(i) > 31) continue;
    const top = y - 42 - Math.round((i / 32) ** 2 * 11);
    rect(g, x + i, top, 1, 2, dark);
    if (i % 12 === 0) {
      rect(g, x + i, top + 2, 3, 5, '#ffe8aa');
      rect(g, x + i - 1, top + 7, 3, 4, '#ffe8aa');
    }
  }
}

export function grove(w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d')!, cx = w / 2, bank = Math.round(h * 0.71);
  let seed = 92;
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const sky = ['#155263', '#206978', '#30848a', '#49a098', '#69b6a2', '#91cea8', '#b6dfaf', '#deedb9'];
  sky.forEach((c, i) => rect(g, 0, i * bank / sky.length, w, h, c));
  const moon = Math.round(h * 0.345);
  disc(g, cx, moon, 39, '#87c8a9');
  disc(g, cx, moon, 35, '#b8e3ae');
  disc(g, cx, moon, 32, '#fff3bc');
  for (let i = 0; i < 32; i++) {
    const y = bank * (0.32 + rand() * 0.54), x = rand() * w;
    rect(g, x, y, 15 + rand() * 60, 1 + rand() * 2, '#c6e7b4');
  }
  for (let j = 0; j < 3; j++) {
    const c = ['#64ad94', '#428d83', '#286a6b'][j]!;
    for (let x = 0; x < w; x++) {
      const y = bank - 37 + j * 15 - 60 * Math.abs(x / cx - 1) + Math.sin(x / 23 + j) * 9 + Math.cos(x / 11) * 5 + rand() * 3;
      rect(g, x, y, 1, h, c);
    }
  }
  for (const side of [0, 1]) {
    g.save();
    if (side) { g.translate(w, 0); g.scale(-1, 1); }
    for (let layer = 0; layer < 3; layer++) {
      const c = ['#367e78', '#1b5459', '#103c48'][layer]!;
      const end = cx * (0.68 - layer * 0.17);
      for (let x = 0; x < end; x += 6 + rand() * 15) {
        const width = 3 + layer * 2, lean = (rand() - 0.55) * 0.26;
        for (let y = 0; y < bank; y++) {
          const left = x + (bank - y) * lean;
          rect(g, left, y, width, 1, c);
          if (y % 29 === 0) rect(g, left - 1, y, width + 2, 2, c);
          if (y % 45 === 0) for (let k = -2; k <= 2; k++) leaf(g, left, y + k * 3, k > 0 ? 1 : -1, 8 + Math.floor(rand() * 13), c);
        }
      }
    }
    for (let i = 0; i < 72; i++) {
      const x = rand() * cx * 0.95;
      disc(g, x, 26 + rand() * 26 + 40 * (1 - x / cx) ** 3, 5 + Math.floor(rand() * 12), '#153f47');
    }
    g.restore();
  }
  gate(g, cx, bank - 2);
  rect(g, 0, bank, w, h - bank, '#215866');
  for (let y = bank; y < h; y += 2) {
    const k = (y - bank) / (h - bank);
    rect(g, cx - 58 - k * 80 + rand() * 9, y, 108 + k * 160 + rand() * 10, 2, k < 0.35 ? '#5dafa0' : '#368785');
    rect(g, cx - rand() * 19 - k * 14, y, 12 + rand() * 27, 1, k < 0.45 ? '#ffe19a' : '#87caa7');
    for (let i = 0; i < 4; i++) rect(g, rand() * w, y, rand() * 34, 1, '#286977');
  }
  for (const side of [0, 1]) {
    g.save();
    if (side) { g.translate(w, 0); g.scale(-1, 1); }
    for (let x = 0; x < cx * 0.83; x += 6) {
      const y = bank + 13 - 19 * x / cx;
      disc(g, x, y, 7 + Math.floor(rand() * 7), '#133744');
      disc(g, x, y - 6, 6, '#1d5052');
      rect(g, x, y - 12, 6, 1, '#84b472');
    }
    for (let j = 0; j < 4; j++) {
      const lean = [0.09, -0.07, 0.13, -0.12][j]!, size = 8 + j * 2;
      for (let y = 0; y < h; y++) {
        const x = [56, 35, 7, 14][j]! + (h - y) * lean;
        rect(g, x, y, size, 1, ink);
        rect(g, x + 2, y, size - 5, 1, '#124344');
        rect(g, x + size - 3, y, 2, 1, '#3c7955');
        if ((y + j * 17) % 46 === 0) {
          rect(g, x - 1, y, size + 2, 4, ink);
          rect(g, x, y, size, 1, '#6ba561');
        }
      }
    }
    for (let i = 0; i < 60; i++) {
      const x = rand() * cx * 0.75;
      const y = i < 30 ? 42 + (1 - x / cx) * rand() * 35 : h - 40 - rand() * 8;
      leaf(g, x, y, rand() < 0.5 ? 1 : -1, 12 + Math.floor(rand() * 23), ink);
    }
    for (let i = 0; i < 42; i++) {
      const x = rand() * cx, y = h - 26 - (1 - x / cx) * 28;
      disc(g, x, y, 6 + Math.floor(rand() * 12), ink);
      leaf(g, x, y - 13, 1, 12, '#23705a');
    }
    g.restore();
  }
  return canvas;
}
