import { cream, gold, ink, leaf, mint, rect, red, type Pen } from './grove.js';
import { DURATION, grade, pose, wave, type Round } from './model.js';
import { blade, burst, sparkle, target } from './sprites.js';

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
  rect(g, x - 127, y, 254, 185, '#184744');
  rect(g, x - 123, y + 4, 246, 177, '#092833');
  for (const side of [-1, 1]) {
    for (const j of [y, y + 184]) {
      rect(g, x + side * 127 - 3, j - 3, 7, 7, gold);
      rect(g, x + side * 127 - 2, j - 2, 5, 5, '#277057');
    }
    leaf(g, x + side * 97, y + 16, side, 17, '#5cbf74');
    leaf(g, x + side * 97, y + 16, side, 10, mint);
  }
  rect(g, x - 103, y + 36, 206, 1, '#346257');
}

function card(g: Pen, r: Round, stage: Stage, best: number, record: boolean) {
  const { width: w, height: h } = g.canvas, cx = w / 2, y = h / 2 - 88;
  text(g, 'LEAF VILLAGE DOJO', cx, 19, 19, mint);
  text(g, 'PERSONAL BEST   ' + digits(best), cx, h - 15, 16, gold);
  panel(g, cx, y);
  if (stage === 'ready') {
    text(g, 'BAMBOO SLASH', cx, y + 20, 32, mint);
    for (const [i, kind] of (['bamboo', 'spirit', 'bomb'] as const).entries()) {
      const x = cx + (i - 1) * 76;
      target(g, kind, x, y + 66, i === 2 ? 0 : 0.2, 0);
      text(g, ['Slice', 'Free spirit', 'Avoid  -300'][i]!, x, y + 98, 16, [mint, gold, red][i]);
    }
    text(g, 'Swipe or drag through bamboo.', cx, y + 115);
    text(g, 'Chain cuts for up to 5x in 30 seconds.', cx, y + 128, 16, gold);
  } else {
    text(g, 'ROUND COMPLETE', cx, y + 20, 28, mint);
    const x = cx - 78;
    for (const [size, c] of [[48, '#542033'], [44, gold], [40, '#bf4036']] as const) {
      rect(g, x - size / 2, y + 69 - size / 2, size, size, c);
    }
    text(g, grade(r.score), x, y + 67, 48);
    sparkle(g, x - 21, y + 90, 4); sparkle(g, x + 20, y + 48, 4);
    text(g, record ? 'NEW PERSONAL BEST' : 'FINAL SCORE', cx + 31, y + 52, 16, gold);
    text(g, digits(r.score), cx + 31, y + 76, 44);
    const stats = [['Sliced', r.sliced], ['Spirits', r.freed], ['Best chain', r.longest + 'x'], ['Bombs', r.bombs]];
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
  for (let i = 0; i < 48; i++) {
    const t = i * 193 + time / 84, x = (t + Math.sin(t / 18) * 9) % w, y = 44 + (t * 1.3) % (h - 78);
    if (i % 5 === 0) leaf(g, x, y, Math.cos(t) > 0 ? 1 : -1, 7, '#92d369');
    else if (Math.sin(t / 5) > 0.93) sparkle(g, x, y, 2);
    else rect(g, x, y, 1, 1, cream);
  }
  if (stage === 'play' && ms >= 0) {
    g.save();
    g.beginPath(); g.rect(0, 38, w, h - 68); g.clip();
    for (const t of r.targets) {
      if (t.born > ms) continue;
      const p = pose(t, ms, w, h);
      target(g, t.kind, p.x, p.y, p.angle, time);
    }
    for (const cut of r.cuts) burst(g, cut, ms - cut.at);
    blade(g, r.trail, ms);
    for (const c of r.cuts) {
      const label = c.kind === 'bomb' ? 'BOOM  -300' : (c.combo > 1 ? c.combo + 'x  ' : '') + '+' + c.points;
      const x = Math.max(46, Math.min(w - 46, c.x)), y = Math.max(50, Math.min(h - 42, c.y - 20 - (ms - c.at) / 20));
      g.font = '20px m5x7';
      const width = g.measureText(label).width + 9;
      rect(g, x - width / 2, y - 9, width, 18, ink);
      text(g, label, x, y, 20, c.kind === 'bomb' ? red : c.kind === 'spirit' ? gold : mint);
    }
    g.restore();
  }
  rect(g, 0, 0, w, 38, ink);
  rect(g, 0, 36, w, 2, '#488267');
  rect(g, 0, h - 30, w, 30, ink);
  rect(g, 0, h - 30, w, 1, '#488267');
  if (stage !== 'play') { card(g, r, stage, best, record); return; }
  const left = Math.min(DURATION, Math.max(0, DURATION - ms)), bar = w < h ? 76 : 132;
  text(g, 'SCORE', 13, 10, 16, mint, 'left');
  text(g, digits(r.score), 13, 25, 26, cream, 'left');
  text(g, 'SPIRITS', w - 49, 10, 16, gold, 'right');
  text(g, String(r.freed), w - 49, 25, 24, cream, 'right');
  text(g, '0:' + String(Math.ceil(left / 1000)).padStart(2, '0'), cx, 14, 27, left <= 5000 ? red : cream);
  rect(g, cx - bar / 2, 27, bar, 4, '#265050');
  rect(g, cx - bar / 2, 27, bar * left / DURATION, 4, left <= 5000 ? red : mint);
  text(g, 'WAVE ' + wave(ms) + '/3', 12, h - 15, 16, cream, 'left');
  text(g, 'BEST CHAIN  ' + r.longest + 'x', cx, h - 15, 17, gold);
  text(g, r.sliced + ' CUTS', w - 12, h - 15, 16, cream, 'right');
  if (ms < 0) {
    rect(g, cx - 62, cy - 53, 124, 101, ink);
    text(g, 'GET READY', cx, cy - 31, 26, mint);
    text(g, String(Math.ceil(-ms / 600)), cx, cy + 10, 72);
  }
}
