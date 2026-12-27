import { uiSheetPath, sheet } from '../../render/sprites.js';
import { multiplier, pose, rank, ROUND, wave, type Kind, type Round } from './model.js';
import { cream, disc, gold, ink, lantern, rect, type Pen } from './scenery.js';

const red = '#ee4143', sky = '#76e2ed';
const digits = (n: number) => n.toLocaleString('en-US');

function text(g: Pen, value: string, x: number, y: number, size = 16, colour = cream, align: CanvasTextAlign = 'center') {
  g.font = size + 'px m5x7';
  g.textAlign = align;
  g.textBaseline = 'middle';
  g.fillStyle = ink;
  g.fillText(value, Math.round(x), Math.round(y) + 1);
  g.fillStyle = colour;
  g.fillText(value, Math.round(x), Math.round(y));
}

function sparkle(g: Pen, x: number, y: number, n: number) {
  rect(g, x - n, y, 2 * n + 1, 1, gold);
  rect(g, x, y - n, 1, 2 * n + 1, cream);
  rect(g, x - 1, y - 1, 3, 3, cream);
}

function board(g: Pen, kind: Kind, x: number, y: number, r: number) {
  const special = kind === 'gold', rim = special ? '#ffa521' : '#a2492d';
  disc(g, x, y + 2, r + 1, ink);
  disc(g, x, y + 2, r, '#703237');
  disc(g, x, y, r + 1, ink);
  disc(g, x, y, r, special ? cream : '#ffba64');
  disc(g, x, y + 1, r - 1, rim);
  if (kind === 'ally') {
    disc(g, x, y, r - 1, sky);
    disc(g, x, y, r - 3, '#254373');
    const ninja = sheet('char/NinjaBlue.png');
    if (ninja) g.drawImage(ninja, 0, 0, 16, 16, x - 14, y - 14, 28, 28);
    rect(g, x - 15, y + r - 7, 31, 12, ink);
    text(g, 'ALLY', x, y + r - 1, 16, sky);
    return;
  }
  for (const [i, colour] of [ink, cream, special ? '#d37320' : '#c02e3b', cream, special ? '#ffae18' : red].entries()) {
    disc(g, x, y, Math.round(r * [0.83, 0.77, 0.64, 0.47, 0.34][i]!), colour);
  }
  disc(g, x, y, 2, special ? cream : gold);
  for (const d of [-1, 1]) {
    const k = r - 2;
    rect(g, x + d * k - 1, y - 1, 2, 2, cream);
    rect(g, x - 1, y + d * k - 1, 2, 2, cream);
  }
  if (special) {
    sparkle(g, x + r - 2, y - r + 5, 4);
    sparkle(g, x - r + 1, y + r - 4, 3);
    rect(g, x - 10, y - r - 6, 21, 11, ink);
    text(g, '2X', x, y - r - 1, 16, gold);
  }
}

function frame(g: Pen, x: number, y: number, w: number, h: number) {
  rect(g, x - 3, y - 3, w + 6, h + 8, ink);
  rect(g, x - 1, y - 1, w + 2, h + 2, '#c27745');
  rect(g, x, y, w, h, '#2f2036');
  rect(g, x + 3, y + 3, w - 6, h - 6, '#20192f');
  for (const a of [x, x + w - 1]) for (const b of [y, y + h - 1]) {
    rect(g, a - 2, b - 2, 5, 5, gold);
    rect(g, a - 1, b - 1, 3, 3, '#a34739');
  }
}

export function paint(g: Pen, bg: HTMLCanvasElement, round: Round, ms: number, time: number,
  stage: 'ready' | 'play' | 'result', best: number, record: boolean, aim: [number, number] | null) {
  const { width: w, height: h } = bg, cx = w / 2, cy = h / 2, narrow = w < h;
  g.imageSmoothingEnabled = false;
  g.drawImage(bg, 0, 0);
  for (const side of [1, -1]) {
    const x = cx + side * (cx - 28) + Math.round(2 * Math.sin(time / 650));
    rect(g, x, 44, 1, 21, ink);
    lantern(g, x, 75);
  }
  for (let i = 0; i < 29; i++) {
    const t = time * 0.015 + i * 113;
    rect(g, (t * 1.4) % w, 52 + t % (h - 92) + 4 * Math.sin(t / 9), 2, 1, i % 2 ? '#ffaf76' : '#ffe59b');
  }
  const accuracy = (round.shots ? Math.round(100 * round.hits / round.shots) : 0) + '%';
  if (stage !== 'play') {
    if (stage === 'result' && record && time) {
      for (let i = 0; i < 50; i++) {
        const x = (i * 79 + Math.sin(time / 440 + i) * 7) % w;
        const y = 44 + (i * 53 + time * (0.024 + i % 4 * 0.006)) % (h - 78);
        rect(g, x, y, 1 + i % 3, 3 - i % 3, [gold, red, cream, sky][i % 4]!);
      }
    }
    text(g, 'HIDDEN VILLAGE DOJO', cx, 18, 18, gold);
    text(g, 'PERSONAL BEST   ' + digits(best), cx, h - 15, 16, gold);
    const result = stage === 'result', top = cy - 88;
    frame(g, cx - 127, top, 254, 184);
    text(g, result ? 'ROUND COMPLETE' : 'SHURIKEN MASTER', cx, top + 20, 32, gold);
    rect(g, cx - 102, top + 36, 205, 1, '#78414a');
    if (!result) {
      board(g, 'board', cx - 77, top + 64, 18);
      board(g, 'gold', cx, top + 64, 18);
      board(g, 'ally', cx + 77, top + 64, 18);
      text(g, 'Bullseye', cx - 77, top + 94);
      text(g, 'Double', cx, top + 94, 16, gold);
      text(g, 'Avoid  -250', cx + 77, top + 94, 16, sky);
      text(g, '30 seconds. Tap or click to throw.', cx, top + 110);
      text(g, 'Chain hits for up to 5x.', cx, top + 123, 16, gold);
    } else {
      const x = cx - 78, y = top + 70;
      disc(g, x, y, 26, '#b83b36'); disc(g, x, y, 24, gold); disc(g, x, y, 22, '#95273a');
      text(g, rank(round.score), x, y - 2, 48, cream);
      sparkle(g, x + 18, y - 18, 4); sparkle(g, x - 19, y + 16, 3);
      text(g, record ? 'NEW PERSONAL BEST' : 'FINAL SCORE', cx + 31, top + 52, 16, gold);
      text(g, digits(round.score), cx + 31, top + 77, 44);
      const stats = [['Accuracy', accuracy], ['Bullseyes', String(round.bulls)], ['Best combo', round.longest + 'x']];
      stats.forEach(([label, value], i) => {
        text(g, label, cx + (i - 1) * 76, top + 106, 16, '#efae91');
        text(g, value, cx + (i - 1) * 76, top + 121, 21);
      });
    }
    return;
  }
  const remaining = Math.max(0, ROUND - ms), danger = remaining <= 5000;
  const barW = narrow ? 78 : 134;
  text(g, 'SCORE', 14, 10, 16, gold, 'left');
  text(g, digits(round.score), 14, 25, 26, cream, 'left');
  text(g, 'COMBO', w - 50, 10, 16, gold, 'right');
  const expired = !round.combo && ms - round.expiredAt < 700;
  text(g, expired ? 'TIMEOUT' : round.combo + (round.combo === 1 ? ' HIT' : ' HITS'), w - 50, 25, 20, expired ? '#ff7460' : cream, 'right');
  text(g, '0:' + String(Math.min(30, Math.ceil(remaining / 1000))).padStart(2, '0'), cx, 14, 27, danger ? '#ff6653' : cream);
  rect(g, cx - barW / 2, 27, barW, 4, '#633348');
  rect(g, cx - barW / 2, 27, barW * Math.min(1, remaining / ROUND), 4, danger ? red : gold);
  text(g, 'WAVE ' + wave(Math.max(0, ms)) + '/3', 12, h - 15, 16, cream, 'left');
  text(g, multiplier(round.combo) + 'x  MULTIPLIER', cx, h - 15, 18, gold);
  text(g, accuracy + ' AIM', w - 12, h - 15, 16, cream, 'right');
  if (ms < 0) {
    frame(g, cx - 62, cy - 54, 124, 101);
    text(g, 'GET READY', cx, cy - 30, 25, gold);
    text(g, String(Math.ceil(-ms / 600)), cx, cy + 10, 72);
    return;
  }
  for (const t of round.targets) {
    const { x, y, r, left, hanging, anchor } = pose(t, ms, w, h);
    const line = y + r + 5;
    if (hanging) {
      for (let j = 44; j < y; j++) {
        const cord = anchor + (x - anchor) * (j - 44) / (y - 44);
        rect(g, cord, j, 2, 1, ink);
      }
      rect(g, x - 3, y + r, 7, 14, '#94243a');
      rect(g, x - 1, y + r, 3, 14, '#ff673b');
      rect(g, x - 3, y + r + 10, 7, 1, gold);
    } else {
      rect(g, x - 5, y, 11, r + 13, ink);
      rect(g, x - 3, y, 7, r + 13, '#94402e');
      rect(g, x - 2, y, 2, r + 13, '#cb7140');
    }
    board(g, t.kind, x, y, r);
    rect(g, x - r + 1, line, 2 * r - 1, 5, ink);
    rect(g, x - r + 2, line + 1, (2 * r - 3) * left / t.life, 2, left < 550 ? red : t.kind === 'ally' ? sky : gold);
  }
  if (aim) {
    for (const k of [-1, 1]) {
      rect(g, aim[0] + k * 5 - 2, aim[1] - 1, 5, 3, ink);
      rect(g, aim[0] - 1, aim[1] + k * 5 - 2, 3, 5, ink);
      rect(g, aim[0] + k * 5 - 1, aim[1], 3, 1, cream);
      rect(g, aim[0], aim[1] + k * 5 - 1, 1, 3, cream);
    }
  }
  for (const i of round.impacts) {
    const age = ms - i.at, c = i.points > 0 ? gold : '#ff7460';
    if (age < 110) {
      const f = age / 110, star = sheet(uiSheetPath('items/Projectile/Shuriken.png'));
      for (let j = 0; j < 12; j++) {
        const u = Math.max(0, f - j / 40);
        rect(g, cx + (i.x - cx) * u, h + (i.y - h) * u, 2, 2, j < 5 ? cream : gold);
      }
      if (star) {
        g.save();
        g.translate(Math.round(cx + (i.x - cx) * f), Math.round(h + (i.y - h) * f));
        g.rotate(Math.floor(f * 12) * Math.PI / 4);
        g.drawImage(star, -9, -9, 18, 18);
        g.restore();
      }
      continue;
    }
    if (age < 340) for (let k = 0; k < 12; k++) {
      const d = (age - 110) * (0.08 + k % 3 * 0.05);
      rect(g, i.x + Math.cos(k * 2.4) * d, i.y + Math.sin(k * 2.4) * d + d * d * 0.01, 3, 2, k % 2 ? c : cream);
    }
    const label = i.ally ? 'ALLY  -250' : !i.points ? 'MISS' : (i.bull ? 'BULLSEYE  ' : '') + '+' + i.points;
    const y = Math.max(55, Math.min(h - 40, i.y - age / 21));
    g.font = '20px m5x7';
    const width = g.measureText(label).width + 10;
    const x = Math.max(width / 2, Math.min(w - width / 2, i.x));
    rect(g, x - width / 2, y - 9, width, 18, ink);
    text(g, label, x, y, 20, c);
  }
}
