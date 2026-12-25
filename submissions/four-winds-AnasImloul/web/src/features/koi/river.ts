import { distance, laneX, spacing, type Round } from './model.js';

export type Pen = CanvasRenderingContext2D;
export const ink = '#062236', cream = '#fff6cc', gold = '#ffcc54', mint = '#78eeff', red = '#ff7260';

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

export function pearl(g: Pen, x: number, y: number, rare: boolean) {
  disc(g, x, y + 3, 13, '#084058');
  disc(g, x, y, 13, rare ? '#ab4a25' : '#22498d');
  disc(g, x, y, 11, rare ? '#ff8b21' : '#69a1eb');
  disc(g, x, y - 2, 9, rare ? gold : '#9df8ff');
  disc(g, x - 2, y - 4, 5, rare ? cream : '#ffffff');
  sparkle(g, x + 8, y - 8, 6, cream);
  if (rare) sparkle(g, x - 10, y + 7, 5, gold);
}

export function rock(g: Pen, x: number, y: number) {
  for (let i = -15; i <= 16; i++) {
    const a = Math.min(20, 33 - Math.abs(i) * 1.5);
    rect(g, x - a, y + i, a * 2, 1, Math.abs(i) > 13 ? mint : '#20acc2');
    const b = Math.floor(Math.min(17, 25 - Math.abs(i) * 1.2));
    rect(g, x - b, y + i, b * 2, 1, ink);
    if (i < -13 || i > 12) continue;
    rect(g, x - b + 2, y + i, b * 2 - 4, 1, i > 7 ? '#20334c' : '#405372');
    if (i < 6) rect(g, x - b + 2, y + i, 9 - i / 2, 1, i < -8 ? '#a1bdc8' : '#7288a2');
    if (i < -3) rect(g, x + 4, y + i, b - 6, 1, '#566987');
  }
  rect(g, x - 15, y - 3, 5, 2, '#91a5b7');
  rect(g, x + 10, y + 12, 8, 2, cream);
}

export function fish(g: Pen, x: number, y: number, t: number, turn: number) {
  const sway = Math.sin(t / 100);
  for (let i = 0; i < 13; i++) {
    const dx = x + sway * (4 + i / 2) - turn * 6;
    for (const d of [-1, 1]) {
      rect(g, dx + d * i * 0.64 - 3, y + 14 + i, 7, 1, ink);
      rect(g, dx + d * i * 0.64 - 2, y + 14 + i, 5, 1, i > 8 ? cream : '#ff7741');
      const b = x + d * (9 + i * 0.63);
      rect(g, b - 4, y - 6 + i, 9, 1, ink);
      rect(g, b - 3, y - 6 + i, 7, 1, i > 9 ? '#f99262' : cream);
    }
  }
  for (let i = -21; i <= 18; i++) {
    const b = Math.floor(Math.min(12, 5 + (i + 21) * 0.85, 14 - i * 0.55));
    const a = x + sway * Math.max(0, i) ** 2 / 85 - turn * i / 3;
    rect(g, a - b, y + i, b * 2 + 1, 1, ink);
    if (i === -21 || i === 18) continue;
    rect(g, a - b + 2, y + i, b * 2 - 3, 1, '#ffc79c');
    rect(g, a - b + 3, y + i, b * 2 - 6, 1, cream);
    if (i > -19 && i < -6) {
      const r = Math.min(7, 10 - Math.abs(i + 12));
      rect(g, a - r, y + i, r * 2, 1, '#ff4921');
    }
    if (i >= -3 && i < 7) rect(g, a - b + 2, y + i, b + (i < 3 ? 5 : 1), 1, '#ff5a23');
    if (i > 8 && i < 15) rect(g, a, y + i, b - 1, 1, '#e74220');
    if (i >= -13 && i <= -10) for (const d of [-1, 1]) rect(g, a + d * 9 - 1, y + i, 3, 1, ink);
  }
}

export function river(w: number, h: number) {
  const bg = document.createElement('canvas');
  bg.width = w; bg.height = h;
  const g = bg.getContext('2d')!;
  const water = g.createLinearGradient(0, 0, w, 0);
  water.addColorStop(0, '#42dabe'); water.addColorStop(0.25, '#1083a3');
  water.addColorStop(0.5, '#12618a'); water.addColorStop(0.75, '#1083a3'); water.addColorStop(1, '#42dabe');
  g.fillStyle = water; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 150; i++) {
    const x = (113 * i) % w, y = (73 * i) % h;
    rect(g, x, y, 5 + i % 17, 3, '#62eff71a');
    rect(g, x + 3, y - 2, 9, 2, '#62eff71a');
  }
  for (const side of [-1, 1]) {
    const edge = (d: number) => side < 0 ? d : w - d;
    const bank = w * 0.086;
    for (let i = 0; i < h; i += 5) {
      const size = bank + Math.sin(i / 14) * 5;
      for (const [extra, c] of [[7, mint], [4, '#144a58'], [0, '#257554'], [-6, '#63bb5a']] as const) {
        rect(g, edge(0), i, -side * (size + extra), 5, c);
      }
    }
    for (let i = 0; i < h; i += 17) {
      const x = edge(bank * (0.6 + Math.sin(i) * 0.35)), y = i + side * 7;
      disc(g, x, y + 3, 14, '#125748');
      disc(g, x, y, 13, '#36a15c');
      disc(g, x - 2, y - 3, 9, '#87d95f');
      if (i % 3) continue;
      for (let k = 0; k < 6; k++) {
        const a = x + Math.round(7 * Math.cos(k * Math.PI / 3)), b = y + Math.round(7 * Math.sin(k * Math.PI / 3));
        disc(g, a, b + 2, 5, '#dc4877'); disc(g, a, b, 5, '#ffb2cb');
      }
      disc(g, x, y, 5, gold); disc(g, x, y - 1, 3, cream);
    }
  }
  return bg;
}

export function stream(g: Pen, r: Round, ms: number, time: number) {
  const { width: w, height: h } = g.canvas, y = h - 78, x = laneX(w, r.lane);
  const flow = distance(Math.max(0, ms)) * (y - 38);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < h; j += 23) rect(g, laneX(w, i + 0.5), j + flow % 23, 1, 10, '#aaffff55');
  }
  for (let i = 0; i < 55; i++) {
    const a = w * 0.15 + (i * 127) % (w * 0.7), b = (i * 91 + flow * 0.65) % h;
    if (i % 7 === 0) sparkle(g, a, b, 4, mint);
    else rect(g, a, b, 2, 4 + i % 10, '#7effff66');
  }
  for (const row of r.course) {
    const py = Math.round(y + flow - distance(row.at) * (y - 38));
    if (py < 17) break;
    if (py > h - 10) continue;
    for (const lane of row.rocks) rock(g, laneX(w, lane), py);
    if (row.at > ms || r.feedback.lane !== row.pearl) pearl(g, laneX(w, row.pearl), py, row.gold);
  }
  const half = spacing(w) / 2;
  for (const d of [-1, 1]) {
    rect(g, laneX(w, r.target) + d * (half - 2), y - 13, 2, 26, gold);
    for (let i = 0; i < 16; i++) {
      const a = x + d * (14 + i * 0.7 + Math.sin(i + time / 90) * 2);
      rect(g, a, y + i * 3, 3, 2, i % 3 ? mint : cream);
    }
  }
  fish(g, x, y, time, Math.sign(r.target - r.lane));
}
