import { cream, gold, ink, bolt, mint, rect, red, colours, drum, disc, type Pen } from './taiko.js';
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
  rect(g, x - 127, y, 254, 185, '#664699');
  rect(g, x - 123, y + 4, 246, 177, '#231b47');
  for (const side of [-1, 1]) {
    for (const j of [y, y + 184]) {
      rect(g, x + side * 127 - 3, j - 3, 7, 7, gold);
      rect(g, x + side * 127 - 2, j - 2, 5, 5, '#824fba');
    }
    bolt(g, x + side * 108, y + 20, 10, gold);
  }
  rect(g, x - 103, y + 36, 206, 1, '#61518f');
}

function card(g: Pen, r: Round, stage: Stage, best: number, record: boolean) {
  const { width: w, height: h } = g.canvas, cx = w / 2, y = h / 2 - 88;
  text(g, 'STORM VILLAGE DOJO', cx, 19, 19, mint);
  text(g, 'PERSONAL BEST   ' + digits(best), cx, h - 15, 16, gold);
  panel(g, cx, y);
  if (stage === 'ready') {
    text(g, 'THUNDER DRUMS', cx, y + 20, 32, mint);
    for (let lane = 0; lane < 2; lane++) {
      const x = cx + (lane ? 48 : -48);
      drum(g, x, y + 68, lane, 0);
      text(g, lane ? 'J' : 'F', x, y + 67, 29, colours[lane]);
    }
    text(g, 'Tap each drum when the bolt lands.', cx, y + 120);
    text(g, 'Use F and J or the arrow keys.', cx, y + 133, 16, gold);
  } else {
    text(g, 'ROUND COMPLETE', cx, y + 20, 28, mint);
    const x = cx - 78;
    for (const [size, c] of [[48, '#542033'], [44, gold], [40, '#bf4036']] as const) {
      rect(g, x - size / 2, y + 69 - size / 2, size, size, c);
    }
    text(g, grade(r.score), x, y + 67, 48);
    bolt(g, x - 21, y + 90, 6, cream); bolt(g, x + 20, y + 48, 6, cream);
    text(g, record ? 'NEW PERSONAL BEST' : 'FINAL SCORE', cx + 31, y + 52, 16, gold);
    text(g, digits(r.score), cx + 31, y + 76, 44);
    const stats = [['Perfect', r.perfect], ['Good', r.good], ['Best chain', r.longest], ['Misses', r.misses]];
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
  for (let i = 0; i < 65; i++) {
    const y = (i * 73 + time / 6) % h;
    const x = (w + i * 139 - y / 4) % w;
    rect(g, x, y, 1, 4, '#dfdbff88');
  }
  if (stage === 'play') {
    for (let lane = 0; lane < 2; lane++) {
      const x = cx + (lane ? 1 : -1) * (w > h ? 74 : 52), y = h - 78, c = colours[lane];
      const f = r.feedback[lane], age = ms - f.at;
      rect(g, x - 33, 38, 67, y - 38, '#0f0b2abf');
      for (const side of [-1, 1]) rect(g, x + side * 33, 38, 1, y - 38, c);
      const speed = (y - 38) / (w > h ? 1050 : 1400);
      for (let i = 0; i < 4; i++) {
        const line = y - (500 * i + (500 - ms % 500) % 500) * speed;
        if (line > 38) rect(g, x - 32, line, 65, 1, '#ae9ce058');
      }
      drum(g, x, y, lane, time && f.label !== 'MISS' ? Math.max(0, 1 - age / 250) : 0);
      text(g, lane ? 'J' : 'F', x, y, 30, c);
      for (const note of r.notes) {
        const py = Math.round(y - (note.at - ms) * speed);
        if (py < 20) break;
        if (note.lane !== lane) continue;
        rect(g, x - 4, py - 27, 9, 22, c + '66');
        disc(g, x, py, 16, ink);
        disc(g, x, py, 14, c);
        disc(g, x, py, 11, lane ? '#264d98' : '#aa264a');
        bolt(g, x, py, 9, cream);
      }
      if (age < 340) {
        rect(g, x - 31, y + 22, 63, 17, ink);
        text(g, f.label, x, y + 30, 18, f.label === 'MISS' ? red : gold);
      }
    }
  }
  rect(g, 0, 0, w, 38, ink);
  rect(g, 0, 36, w, 2, '#795bb3');
  rect(g, 0, h - 30, w, 30, ink);
  rect(g, 0, h - 30, w, 1, '#795bb3');
  if (stage !== 'play') { card(g, r, stage, best, record); return; }
  const left = Math.min(DURATION, Math.max(0, DURATION - ms)), bar = w < h ? 76 : 132;
  text(g, 'SCORE', 13, 10, 16, mint, 'left');
  text(g, digits(r.score), 13, 25, 26, cream, 'left');
  text(g, 'CHAIN', w - 49, 10, 16, gold, 'right');
  text(g, String(r.chain), w - 49, 25, 24, cream, 'right');
  text(g, '0:' + String(Math.ceil(left / 1000)).padStart(2, '0'), cx, 14, 27, left <= 5000 ? red : cream);
  rect(g, cx - bar / 2, 27, bar, 4, '#433375');
  rect(g, cx - bar / 2, 27, bar * left / DURATION, 4, left <= 5000 ? red : mint);
  text(g, 'WAVE ' + wave(ms) + '/3', 12, h - 15, 16, cream, 'left');
  text(g, 'PERFECT  ' + r.perfect, cx, h - 15, 17, gold);
  text(g, r.misses + ' MISSED', w - 12, h - 15, 16, cream, 'right');
  if (ms < 0) {
    rect(g, cx - 62, cy - 53, 124, 101, ink);
    text(g, 'GET READY', cx, cy - 31, 26, mint);
    text(g, String(Math.ceil(-ms / 600)), cx, cy + 10, 72);
  }
}
