// The snow village around the players: a world-anchored dithered snow tile, props (pines, cabins, snowmen, lamp posts,
// drifts) placed from a hash of their 200-unit cell so every client sees the same village, Santa's sleigh and the Yeti
// Pass gate. All art is rows of palette letters drawn as runs of z x z blocks ('.' is empty).
import { ROOFTOPS } from '../forecast.js';
import { INK, SNOW } from './palette.js';

const CELL = 200, CELLS = 50, CLEAR = 120; // units; tall props keep CLEAR from every rooftop pad's edge
export const TALL = new Set(['pine', 'cabin', 'snowman', 'lamp']);

const hash = (a, b) => {
  let h = Math.imul(a, 0x27d4eb2d) ^ Math.imul(b, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
};
const nearPad = (x, y) => ROOFTOPS.some((r) => Math.hypot(Math.max(r.x - x, 0, x - r.x - r.w), Math.max(r.y - y, 0, y - r.y - r.w)) < CLEAR);

// Props of every cell touching [x0, x1] x [y0, y1]: one in every third cell (a diagonal lattice, so any 1000-unit square
// holds 8 or 9), at a hashed spot and kind; a tall one near a rooftop becomes a drift.
export function propsIn(x0, y0, x1, y1) {
  const out = [], c1 = Math.min(CELLS - 1, Math.floor(x1 / CELL)), r1 = Math.min(CELLS - 1, Math.floor(y1 / CELL));
  for (let r = Math.max(0, Math.floor(y0 / CELL)); r <= r1; r++) for (let c = Math.max(0, Math.floor(x0 / CELL)); c <= c1; c++) {
    if ((c + 2 * r) % 3) continue;
    const h = hash(c, r), x = c * CELL + 20 + (h % 160), y = r * CELL + 20 + ((h >>> 8) % 160), roll = (h >>> 16) % 100;
    const kind = roll < 35 ? 'pine' : roll < 55 ? 'drift' : roll < 70 ? 'snowman' : roll < 82 ? 'cabin' : 'lamp';
    out.push({ kind: kind !== 'drift' && nearPad(x, y) ? 'drift' : kind, x, y });
  }
  return out;
}

const ART = {
  pine: ['......s......', '.....sgs.....', '....sgggs....', '.....gGg.....', '....sgggs....', '...sggGggs...', '....gggGg....',
    '...sgggggs...', '..sggGggggs..', '...ggggGgg...', '..sgggggggs..', '.sgggGgggggs.', '..gggggggGg..', '.sgggggggggs.',
    'sggGgggggGggs', '.ggggggggggg.', '.....ttt.....', '.....ttt.....'],
  cabin: ['...........cc...', '...ssssssssccs..', '..ssssssssssss..', '.ssssssssssssss.', 'ssssssssssssssss', 'rrrrrrrrrrrrrrrr',
    '.wwwwwwwwwwwwww.', '.wyywwwwwwwwyyw.', '.wyywwwddwwwyyw.', '.wllwwwddwwwllw.', '.wwwwwwddwwwwww.', '.llllllllllllll.', 'ssssssssssssssss'],
  snowman: ['..kkkkk..', '..kkkkk..', '.kkkkkkk.', '..sssss..', '.ssksksS.', '.sssssoo.', '..sssss..', '.rrrrrrr.', '.sssssSs.',
    'sssssssSS', 'ssssksssS', 'ssssssssS', 'ssssksssS', '.sssssSS.'],
  lamp: ['.YYY.', 'YyyyY', '.kkk.', ...Array(13).fill('..k..'), '.kkk.', 'kkkkk'],
  drift: ['....sssss.....', '..sssssssss...', '.sssssssssssS.', 'SSSSSSSSSSSSSS'],
  gate: ['.ssssssssssssssssss.', 'kPPPPPPPPPPPPPPPPPPk', 'kPWWPPPPPPPPPPPPWWPk', 'kPPPPPPPPPPPPPPPPPPk', ...Array(10).fill('.kHIIk........kHIIk.'),
    'kkHIIkk......kkHIIkk', 'ssssssss....ssssssss'],
  sleigh: ['.....RRW........', '....RRRR........', '....SSSS........', '...WWWWW..rr....', 'rrrRRRRRrrrr....', 'rrrrrrrrrrrr....',
    'GGGGGGGGGGGG....', '.rrrrrrrrrr.....', '..k.....k.......', 'GGGGGGGGGGGGG...'],
  deer: ['......n.n.', '......nnn.', '.......bbo', '......bbb.', '.bbbbbbb..', 'bbbbbbbb..', '.bbbbbbb..', '.b.b..b.b.', '.b.b..b.b.', '.k.k..k.k.'],
  gallop: ['......n.n.', '......nnn.', '.......bbo', '......bbb.', '.bbbbbbb..', 'bbbbbbbb..', '.bbbbbbb..', 'b..b.b..b.', 'b...b...b.', 'k...k...k.'],
};
const PAL = {
  s: SNOW[0], S: SNOW[2], g: '#2f6b4f', G: '#1f4a37', t: '#6b4a2b', k: INK, r: '#8b2f2f', w: '#7a4a2a', l: '#4e2e1a', y: '#ffd86b',
  d: '#3d2a24', c: '#5b4a44', o: '#f08a24', Y: '#fff1a8', P: '#7b4fc9', W: '#ffffff', H: '#eafcff', I: '#a8eaff', R: '#e0303f',
  n: '#c9a46a', b: '#8a5a34',
};
const SLEIGH = { ...PAL, r: '#c8202f', G: '#ffd447', S: '#f5c9a4' };
// art size in art pixels {w, h}
export const propSize = (kind) => ({ w: ART[kind][0].length, h: ART[kind].length });

function art(g, rows, pal, left, top, z) {
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y];
    for (let x = 0; x < row.length;) {
      let e = x + 1;
      while (e < row.length && row[e] === row[x]) e++;
      const col = pal[row[x]];
      if (col) { g.fillStyle = col; g.fillRect(left + x * z, top + y * z, (e - x) * z, z); }
      x = e;
    }
  }
}
const shadow = (g, x, y, w, z) => { g.fillStyle = 'rgba(40,60,80,0.18)'; g.fillRect(Math.round(x - w / 2), Math.round(y - z), Math.round(w), 2 * z); };

// One prop with its base centred at screen (sx, sy); now (ms) flickers windows and lamps, puffs smoke, twinkles drifts;
// z: screen px per art pixel. Keeps the caller's globalAlpha.
export function drawProp(g, prop, sx, sy, now, z = 1) {
  const rows = ART[prop.kind], w = rows[0].length * z, left = Math.round(sx - w / 2), top = Math.round(sy) - rows.length * z;
  const seed = (prop.x * 7 + prop.y * 13) % 997; // so neighbours don't flicker in step
  let pal = PAL;
  if (prop.kind === 'cabin') pal = { ...PAL, y: (now / 700 + seed) % 5 < 1 ? '#ffc240' : PAL.y };
  else if (prop.kind === 'lamp') pal = { ...PAL, Y: (now / 90 + seed) % 23 < 2 ? null : PAL.Y };
  if (TALL.has(prop.kind)) shadow(g, sx, sy, w + 2 * z, z);
  art(g, rows, pal, left, top, z);
  if (prop.kind === 'cabin') { // three puffs rising from the chimney and drifting off
    g.fillStyle = '#dfe7ee';
    for (let i = 0; i < 3; i++) {
      const t = ((now / 900 + seed + i / 3) % 1), s = (t < 0.5 ? 2 : 3) * z;
      g.fillRect(left + 11 * z + Math.round(t * 6) * z, top - Math.round(t * 14) * z - s, s, s);
    }
  } else if (prop.kind === 'drift' && (now / 400 + seed) % 6 < 1) { g.fillStyle = '#ffffff'; g.fillRect(left + 6 * z, top - z, z, z); }
}

// The gate on the Yeti Pass, its base centred at (sx, sy).
export const drawGate = (g, sx, sy, z = 1) => art(g, ART.gate, PAL, Math.round(sx - 10 * z), Math.round(sy) - 16 * z, z);

// How far up Santa's sleigh is, 0 parked to 1 gone: it lifts off over the last 2 s (ms: to the jump; undefined: parked).
// Where the sleigh parks: on the pad at the ring's centre, slid out along the radius toward you (px, py) so it stays within
// 60 units of you while you are within the ring plus 60. The fog clears only inside 120 units and the sleigh climbs about
// 90 units over its lift-off, so a base any farther out leaves the sleigh in the fog.
export function sleighSpot(drop, px, py) {
  const dx = px - drop.x, dy = py - drop.y, d = Math.hypot(dx, dy), t = Math.min(drop.r, Math.max(0, d - 60));
  return t ? [drop.x + (dx / d) * t, drop.y + (dy / d) * t] : [drop.x, drop.y];
}

export const sleighLift = (ms) => (ms == null || ms >= 2000 ? 0 : 1 - Math.max(0, ms) / 2000);

// Santa's sleigh and two reindeer (the lead one red-nosed) parked with their base centred at (sx, sy); lift from
// sleighLift raises them up and forward, their shadow left on the snow, the reindeer galloping.
export function drawSleigh(g, sx, sy, now, lift, z = 1) {
  const x = Math.round(sx - 20 * z), y = Math.round(sy), up = Math.round(lift * lift * 60) * z, fwd = Math.round(lift * 30) * z;
  shadow(g, sx, sy, 40 * z * (1 - lift * 0.5), z);
  const legs = lift > 0 && Math.floor(now / 110) % 2 ? ART.gallop : ART.deer, top = y - up - 10 * z;
  art(g, ART.sleigh, SLEIGH, x + fwd, top, z);
  g.fillStyle = '#ffd447'; g.fillRect(x + fwd + 12 * z, top + 5 * z, 18 * z, z); // the harness
  art(g, legs, { ...PAL, o: INK }, x + fwd + 18 * z, top, z);
  art(g, legs, { ...PAL, o: '#ff2a2a' }, x + fwd + 30 * z, top, z);
}

// A 32 x 32 tile of snow: ordered-dither shading in soft drifts (tileable), specks and sparkle. makeCanvas: () => a canvas.
export function snowTile(makeCanvas) {
  const c = makeCanvas(), g = c.getContext('2d'), T = 32, B = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  c.width = c.height = T;
  g.fillStyle = SNOW[0]; g.fillRect(0, 0, T, T);
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
    const v = 0.5 + 0.3 * Math.sin((2 * Math.PI * x) / T) * Math.cos((4 * Math.PI * y) / T) + 0.2 * Math.sin((2 * Math.PI * (x + y)) / T);
    if (v * 16 > B[(y % 4) * 4 + (x % 4)] + 6) { g.fillStyle = SNOW[1]; g.fillRect(x, y, 1, 1); }
    const h = hash(x, y) % 97;
    if (h === 0) { g.fillStyle = SNOW[2]; g.fillRect(x, y, 1, 1); } else if (h === 1) { g.fillStyle = '#ffffff'; g.fillRect(x, y, 1, 1); }
  }
  return c;
}
