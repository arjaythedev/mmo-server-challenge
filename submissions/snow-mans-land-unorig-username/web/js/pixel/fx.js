// Pixel effects over the world, drawn in whole art pixels into the low-resolution buffer: a wrap's gift box, a freeze's
// ice block, a topple's BONK and flying crown, a suit-up's puff of fur, a crowning's sparkle, and a win's confetti.
// Each lives a fixed time from its start and is then dropped. Pure apart from the canvas it is handed.
import { ROLE } from '../roles.js';
import { INK, teamRamp } from './palette.js';
import { drawText } from './font.js';

export const FX_MS = { wrap: 700, freeze: 900, topple: 1200, suit: 600, crown: 800, win: 2500 };
const CAP = 64; // a crowd's effects: the oldest go first
const WHITE = '#ffffff', GOLD = '#ffc83d', GOLD_HI = '#fff3b0', RED = '#d8343c', RED_DK = '#8e1f2a', ICE = '#a8eaff', ICE2 = '#4fb0e0', ICE_HI = '#eafcff', FUR = '#c8d6e2';

const R = (g, col, x, y, w = 1, h = 1) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
const star = (g, x, y) => { R(g, INK, x - 2, y, 5, 1); R(g, INK, x, y - 2, 1, 5); R(g, GOLD, x - 1, y, 3, 1); R(g, GOLD, x, y - 1, 1, 3); R(g, GOLD_HI, x, y); };
// three stars circling (x, y), a turn every `ms`
const orbit = (g, x, y, rx, t, ms = 700) => { for (let i = 0; i < 3; i++) { const a = (t / ms) * 2 * Math.PI + i * 2.09; star(g, Math.round(x + Math.cos(a) * rx), Math.round(y + Math.sin(a) * 2)); } };
// the bow's scale u (0..1 of its pop): 0 -> 1.25 at 60%, settling to 1
const bowScale = (u) => (u < 0.6 ? (u / 0.6) * 1.25 : u < 1 ? 1.25 - ((u - 0.6) / 0.4) * 0.25 : 1);

function wrap(g, x, y, t) {
  const top = y - 10, wob = t < 300 ? Math.round(Math.sin(t / 30)) : 0;
  R(g, INK, x - 6 + wob, top - 1, 13, 12);
  R(g, RED, x - 5 + wob, top, 11, 10); R(g, RED_DK, x + 3 + wob, top, 3, 10);
  R(g, GOLD, x - 1 + wob, top, 2, 10); R(g, GOLD, x - 5 + wob, top + 4, 11, 2);
  if (Math.floor(t / 250) % 3) { R(g, WHITE, x - 4 + wob, top + 1, 2, 2); R(g, WHITE, x + 2 + wob, top + 1, 2, 2); R(g, INK, x - 3 + wob, top + 2); R(g, INK, x + 3 + wob, top + 2); } // eyes peeking, blinking
  const b = Math.round(3 * bowScale(t / 250));
  if (b) { R(g, GOLD, x - b - 1 + wob, top - b, b, b); R(g, GOLD, x + 1 + wob, top - b, b, b); R(g, GOLD_HI, x + wob - 1, top - 2, 2, 2); }
  if (t > 150) orbit(g, x, top - 6, 9, t);
}

function freeze(g, x, y, t) {
  const h = Math.round(18 * Math.min(1, t / 200)), top = y - h, dx = Math.floor(t / 40) % 2; // forms in 200 ms, then shivers
  if (!h) return;
  g.globalAlpha = 0.6; R(g, ICE, x - 7 + dx, top, 15, h); g.globalAlpha = 1;
  R(g, ICE2, x - 8 + dx, top - 1, 17, 1); R(g, ICE2, x - 8 + dx, y, 17, 1); R(g, ICE2, x - 8 + dx, top, 1, h); R(g, ICE2, x + 8 + dx, top, 1, h);
  R(g, ICE_HI, x - 5 + dx, top + 2, 1, Math.max(0, h - 5)); R(g, ICE_HI, x - 4 + dx, top + 1, 3, 1);
  if (h === 18) for (let i = 0; i < 2; i++) { // breath puffs rising off the block
    const p = ((t - 200) / 500 + i / 2) % 1, s = 1 + Math.round(p * 2);
    g.globalAlpha = 1 - p; R(g, WHITE, Math.round(x + 9 + p * 5), Math.round(y - 14 - p * 8), s, s); g.globalAlpha = 1;
  }
}

function topple(g, x, y, t) {
  if (t < 350) { // the BONK burst: rays out from the head
    const r = 3 + Math.round(t / 40);
    for (let i = 0; i < 8; i++) { const a = (i / 8) * 2 * Math.PI; R(g, i % 2 ? WHITE : GOLD, Math.round(x + Math.cos(a) * r) - 1, Math.round(y - 14 + Math.sin(a) * r * 0.7) - 1, 2, 2); }
    drawText(g, 'BONK!', x, y - 30 - Math.round(t / 70), { color: GOLD, outline: INK, align: 'center' });
  }
  // the crown pops off, spins 2 turns on its way down and lands beside her
  const u = Math.min(1, t / 600), cx = Math.round(x - 12 * u), cy = Math.round(y - 18 + 16 * u - Math.sin(u * Math.PI) * 14);
  const w = u < 1 ? Math.max(1, Math.round(5 * Math.abs(Math.cos(u * 2 * 2 * Math.PI)))) : 5;
  R(g, INK, cx - Math.ceil(w / 2) - 1, cy - 4, w + 2, 5); R(g, GOLD, cx - Math.ceil(w / 2), cy - 3, w, 3);
  if (w >= 3) { R(g, GOLD, cx - Math.ceil(w / 2), cy - 4); R(g, GOLD, cx + Math.floor(w / 2) - 1, cy - 4); R(g, RED, cx, cy - 2); }
  if (t > 300) orbit(g, x, y - 12, 7, t, 500); // dizzy
}

function suit(g, x, y, t) { // a puff of fur bursting out
  const u = t / FX_MS.suit, r = 3 + u * 12;
  g.globalAlpha = 1 - u;
  for (let i = 0; i < 10; i++) { const a = (i / 10) * 2 * Math.PI, s = i % 3 ? 2 : 3; R(g, i % 2 ? WHITE : FUR, Math.round(x + Math.cos(a) * r) - 1, Math.round(y - 10 + Math.sin(a) * r * 0.8) - 1, s, s); }
  g.globalAlpha = 1;
}

function crown(g, x, y, t) { // sparkles twinkling up round the new Queen
  for (let i = 0; i < 4; i++) {
    const p = (t / FX_MS.crown + i / 4) % 1, sx = Math.round(x + Math.cos(i * 1.7) * 8), sy = Math.round(y - 10 - p * 14), on = (Math.floor(t / 80) + i) % 2;
    R(g, on ? WHITE : GOLD, sx, sy); if (on) { R(g, GOLD_HI, sx - 1, sy); R(g, GOLD_HI, sx + 1, sy); R(g, GOLD_HI, sx, sy - 1); R(g, GOLD_HI, sx, sy + 1); }
  }
}

function confetti(g, v, team, t) { // across the screen in the team's ramp, on a fixed golden-ratio spread so nothing random is made per frame
  const r = teamRamp(team & 3), cols = [r.dark, r.base, r.light, WHITE];
  g.globalAlpha = Math.min(1, (FX_MS.win - t) / 400);
  for (let i = 0; i < 90; i++) {
    const s = (i * 0.618034) % 1, x = Math.round(s * v.w + Math.sin(t / 300 + i) * 6), y = Math.round(((i * 0.382 * v.h) % v.h) + t * 0.06 * (1 + (i % 3)) - v.h * 0.5) % (v.h + 4);
    if (y >= 0) R(g, cols[i % 4], x, y, Math.floor(t / 120 + i) % 2 ? 2 : 1, 2);
  }
  g.globalAlpha = 1;
}

const DRAW = { wrap, freeze, topple, suit, crown };

export class Fx {
  constructor() { this.list = []; } // {kind, id?, team?, x, y, at}, oldest first
  add(e) {
    this.list.push(e);
    if (this.list.length > CAP) this.list.shift();
  }
  // A role change seen once: Elf to Yeti suits up, anything to Queen is crowned, Yeti to Elf was wrapped. The same flip
  // reported again while its effect shows adds nothing.
  flip(id, fromRole, toRole, x, y, now) {
    const kind = toRole === ROLE.QUEEN ? 'crown' : toRole === ROLE.YETI && fromRole === ROLE.ELF ? 'suit' : toRole === ROLE.ELF && fromRole === ROLE.YETI ? 'wrap' : null;
    if (!kind || this.list.some((e) => e.id === id && e.kind === kind && now - e.at < FX_MS[kind])) return;
    this.add({ kind, id, x, y, at: now });
  }
  hit(kind, x, y, now) { if (DRAW[kind]) this.add({ kind, x, y, at: now }); }
  win(team, now) { this.add({ kind: 'win', team, x: 0, y: 0, at: now }); }
  size() { return this.list.length; }
  // v: the buffer view {w, h, sx, sy}; effects past their time are dropped first
  draw(g, v, now) {
    this.list = this.list.filter((e) => now - e.at <= FX_MS[e.kind]);
    for (const e of this.list) {
      const t = now - e.at;
      if (e.kind === 'win') { confetti(g, v, e.team, t); continue; }
      const x = Math.round(v.sx(e.x)), y = Math.round(v.sy(e.y));
      if (x > -40 && x < v.w + 40 && y > -40 && y < v.h + 40) DRAW[e.kind](g, x, y, t);
    }
  }
}
