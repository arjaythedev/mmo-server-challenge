export type Pen = CanvasRenderingContext2D;
export const ink = '#1b1429', cream = '#fff2c4', gold = '#ffcb54';

export function rect(g: Pen, x: number, y: number, w: number, h: number, colour: string): void {
  g.fillStyle = colour;
  g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

export function disc(g: Pen, x: number, y: number, r: number, colour: string): void {
  for (let j = -r; j <= r; j++) {
    const half = Math.floor(Math.sqrt((r + 0.3) ** 2 - j * j));
    rect(g, x - half, y + j, half * 2 + 1, 1, colour);
  }
}

function pagoda(g: Pen, x: number, y: number): void {
  const dark = '#432440';
  rect(g, x - 1, y - 79, 2, 78, dark);
  for (let i = 0; i < 4; i++) {
    const base = y - 51 + i * 14, size = 14 + i * 3;
    rect(g, x - size + 8, base, size * 2 - 16, 16, dark);
    for (let j = -size; j <= size; j++) {
      const t = Math.abs(j) / size, slope = (1 - t) ** 2 * 11 + (t > 0.8 ? 4 : 0);
      rect(g, x + j, base - slope, 1, slope + 3, dark);
    }
    for (let k = -1; k < 2; k++) rect(g, x + k * 4, base + 4, 2, 3, '#fc935a');
  }
  for (let i = 0; i < 4; i++) rect(g, x - 2, y - 74 + 3 * i, 5, 1, dark);
}

function pine(g: Pen, x: number, y: number, h: number, colour: string): void {
  rect(g, x - 1, y - h, 2, h, colour);
  for (let j = 0; j < h; j++) {
    const width = Math.floor((j + (j % 9) * 2) * 0.21);
    rect(g, x - width, y - h + j, width * 2 + 1, 1, colour);
  }
}

export function lantern(g: Pen, x: number, y: number): void {
  rect(g, x - 1, y + 9, 3, 11, '#b72f36');
  rect(g, x - 2, y + 13, 5, 2, gold);
  rect(g, x - 6, y - 12, 13, 25, ink);
  rect(g, x - 8, y - 9, 17, 19, ink);
  rect(g, x - 7, y - 8, 15, 17, '#bd2836');
  rect(g, x - 5, y - 9, 11, 19, '#f35436');
  for (let j = -7; j < 9; j += 4) {
    rect(g, x - 7, y + j, 15, 1, '#a02c39');
    rect(g, x - 5, y + j + 1, 10, 2, '#ff9738');
    rect(g, x - 3, y + j + 1, 5, 2, '#ffdb69');
  }
}

export function scenery(w: number, h: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d')!, mid = w / 2, horizon = Math.floor(h * 0.54);
  let seed = 457;
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const sky = ['#462858', '#713366', '#a44268', '#c95164', '#e9685c', '#f98156', '#ff995d', '#ffb762', '#ffcc75'];
  sky.forEach((c, i) => rect(g, 0, i * horizon / sky.length, w, h, c));
  disc(g, mid, horizon - 34, 33, '#ffcb76');
  disc(g, mid, horizon - 34, 29, '#ffed99');
  for (let i = 0; i < 16; i++) {
    const x = rand() * w, y = 44 + rand() * (horizon - 46);
    for (let j = 0; j < 4; j++) rect(g, x + rand() * 36 - 18, y + j * 2, rand() * 48 + 8, 2, y < horizon * 0.65 ? '#ef7a72' : '#ffbd70');
  }
  for (let i = 0; i < 3; i++) {
    const col = ['#b65563', '#814061', '#533052'][i]!;
    for (let x = 0; x < w; x++) {
      const y = horizon + 16 * i + Math.sin(x / 39 + i * 4) * 13 + Math.cos(x / 14 + i) * 6 + rand() * 2;
      rect(g, x, y, 1, h, col);
    }
  }
  pagoda(g, Math.round(w * 0.76), horizon + 26);
  for (let i = 0; i < 2; i++) {
    const c = i ? '#251d38' : '#392444';
    for (let x = 0; x < w; x += 3) {
      const y = horizon + 63 + i * 18 - 48 * ((x - mid) / mid) ** 2 + 5 * Math.sin(x / 21);
      rect(g, x, y, 4, h, c);
      pine(g, x, y, Math.round(8 + rand() * 24), c);
    }
  }
  rect(g, 0, h - 54, w, 54, ink);
  for (let x = 0; x < w; x += 38) {
    rect(g, x, h - 51, 36, 22, '#743040');
    rect(g, x, h - 50, 36, 2, '#be5540');
    rect(g, x + 3, h - 46, 30, 18, '#442037');
    rect(g, x + 9, h - 43, 19, 1, '#643041');
  }
  for (const y of [h - 73, h - 56]) {
    rect(g, 0, y, w, 6, ink);
    rect(g, 0, y + 1, w, 2, '#ae4238');
    rect(g, 0, y, w, 1, '#f18b4d');
  }
  for (let x = 8; x < w; x += 42) {
    rect(g, x, h - 79, 7, 29, ink);
    rect(g, x + 1, h - 76, 3, 23, '#9c3537');
    rect(g, x - 1, h - 79, 9, 3, '#ffaf53');
  }
  for (const side of [0, 1]) {
    g.save();
    if (side) { g.translate(w, 0); g.scale(-1, 1); }
    rect(g, 0, 0, 18, h, ink);
    rect(g, 3, 0, 12, h, '#6d2636');
    rect(g, 12, 0, 3, h, '#d35339');
    for (const y of [47, h - 69]) {
      rect(g, 0, y, 21, 12, ink);
      rect(g, 0, y + 2, 20, 2, '#d17b41');
      rect(g, 0, y + 8, 20, 1, '#d17b41');
    }
    for (let j = 0; j < 4; j++) rect(g, 0, 44 + j * 5, 47 - j * 8, 5, '#452034');
    g.restore();
  }
  rect(g, 0, 0, w, 42, ink);
  for (let x = 0; x < w; x += 14) {
    rect(g, x, 35, 12, 9, '#63263a');
    rect(g, x, 41, 12, 2, '#c24b3b');
  }
  rect(g, 0, 36, w, 3, '#88313b');
  rect(g, 0, 36, w, 1, '#e48847');
  rect(g, 0, h - 30, w, 30, ink);
  rect(g, 0, h - 30, w, 1, '#b75a43');
  return canvas;
}
