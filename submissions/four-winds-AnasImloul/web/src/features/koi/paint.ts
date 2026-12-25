import { cream, gold, ink, sparkle, mint, rect, red, pearl, rock, fish, stream, type Pen } from './river.js';
import { DURATION, grade, wave, type Round } from './model.js';

const digits = (n: number) => n.toLocaleString('en-US');
export type Stage = 'ready' | 'play' | 'result';

function text(g: Pen, value: string, x: number, y: number, size = 16, colour = cream, align: CanvasTextAlign = 'center') {
  g.font = size + 'px m5x7';
  g.textAlign = align;
  g.textBaseline = 'middle';
  g.fillStyle = ink;
  g.fillText(value, Math.round(x), Math.round(y) + 1);
  g.fillStyle = colour;
  g.fillText(value, Math.round(x), Math.round(y));
}

function panel(g: Pen, x: number, y: number) {
  rect(g, x - 131, y - 4, 262, 196, ink);
  rect(g, x - 128, y - 1, 256, 187, '#e8b65f');
  rect(g, x - 127, y, 254, 185, '#349596');
  rect(g, x - 123, y + 4, 246, 177, '#0b3145');
  for (const side of [-1, 1]) {
    for (const j of [y, y + 184]) {
      rect(g, x + side * 127 - 3, j - 3, 7, 7, gold);
      rect(g, x + side * 127 - 2, j - 2, 5, 5, '#257573');
    }
    sparkle(g, x + side * 108, y + 20, 10, gold);
  }
  rect(g, x - 103, y + 36, 206, 1, '#397186');
}

function card(g: Pen, r: Round, stage: Stage, best: number, record: boolean) {
  const { width: w, height: h } = g.canvas, cx = w / 2, y = h / 2 - 88;
  text(g, 'TIDE VILLAGE DOJO', cx, 19, 19, mint);
  text(g, 'PERSONAL BEST   ' + digits(best), cx, h - 15, 16, gold);
  panel(g, cx, y);
  if (stage === 'ready') {
    text(g, 'KOI RUSH', cx, y + 20, 32, mint);
    pearl(g, cx - 74, y + 71, true);
    fish(g, cx, y + 69, 0, 0);
    rock(g, cx + 74, y + 71);
    text(g, 'Collect pearls. Dodge rocks.', cx, y + 109);
    text(g, 'Tap a lane or use the arrow keys.', cx, y + 127, 16, gold);
  } else {
    text(g, 'ROUND COMPLETE', cx, y + 20, 28, mint);
    const x = cx - 78;
    for (const [size, c] of [[48, '#542033'], [44, gold], [40, '#bf4036']] as const) {
      rect(g, x - size / 2, y + 69 - size / 2, size, size, c);
    }
    text(g, grade(r.score), x, y + 67, 48);
    sparkle(g, x - 21, y + 90, 6, cream); sparkle(g, x + 20, y + 48, 6, cream);
    text(g, record ? 'NEW PERSONAL BEST' : 'FINAL SCORE', cx + 31, y + 52, 16, gold);
    text(g, digits(r.score), cx + 31, y + 76, 44);
    const stats = [['Pearls', r.pearls], ['Gold', r.gold], ['Best chain', r.longest], ['Crashes', r.crashes]];
    stats.forEach(([label, value], i) => {
      text(g, String(label), cx + (i - 1.5) * 58, y + 106, 16, mint);
      text(g, String(value), cx + (i - 1.5) * 58, y + 123, 22);
    });
  }
}

export function paint(g: Pen, bg: HTMLCanvasElement, r: Round, ms: number, time: number, stage: Stage, best: number, record: boolean) {
  const w = bg.width, h = bg.height, cx = w / 2, cy = h / 2;
  g.imageSmoothingEnabled = false;
  g.drawImage(bg, 0, 0);
  if (stage === 'play') {
    stream(g, r, ms, time);
    const f = r.feedback, age = ms - f.at;
    if (age >= 0 && age < 450) {
      const label = f.points > 0 ? '+' + f.points : f.points < 0 ? '-250' : 'MISS';
      const x = cx + (f.lane - 2) * Math.round(w / 7), y = h - 46 + age / 90;
      rect(g, x - 25, y - 10, 50, 20, ink);
      text(g, label, x, y, 20, f.points > 0 ? gold : red);
    }
  }
  rect(g, 0, 0, w, 38, ink);
  rect(g, 0, 36, w, 2, '#479692');
  rect(g, 0, h - 30, w, 30, ink);
  rect(g, 0, h - 30, w, 1, '#479692');
  if (stage !== 'play') { card(g, r, stage, best, record); return; }
  const left = Math.min(DURATION, Math.max(0, DURATION - ms)), bar = w < h ? 76 : 132;
  text(g, 'SCORE', 13, 10, 16, mint, 'left');
  text(g, digits(r.score), 13, 25, 26, cream, 'left');
  text(g, 'CHAIN', w - 49, 10, 16, gold, 'right');
  text(g, String(r.chain), w - 49, 25, 24, cream, 'right');
  text(g, '0:' + String(Math.ceil(left / 1000)).padStart(2, '0'), cx, 14, 27, left <= 5000 ? red : cream);
  rect(g, cx - bar / 2, 27, bar, 4, '#255263');
  rect(g, cx - bar / 2, 27, bar * left / DURATION, 4, left <= 5000 ? red : mint);
  text(g, 'WAVE ' + wave(ms) + '/3', 12, h - 15, 16, cream, 'left');
  text(g, 'PEARLS  ' + r.pearls, cx, h - 15, 17, gold);
  text(g, r.crashes + ' CRASHES', w - 12, h - 15, 16, cream, 'right');
  if (ms < 0) {
    rect(g, cx - 62, cy - 53, 124, 101, ink);
    text(g, 'GET READY', cx, cy - 31, 26, mint);
    text(g, String(Math.ceil(-ms / 600)), cx, cy + 10, 72);
  }
}
