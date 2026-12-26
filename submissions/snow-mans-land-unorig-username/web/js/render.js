// Canvas2D renderer: snow ground, the nine rooftops, players by role, drop rings, the Yeti Pass, blizzard fog. Reads state, owns none.
import { TEAMS } from './ui.js';
import { ROLE, RULES, CROWD, markFor, namedIds, nearest, carryLook, sameRoof } from './roles.js';
import { ROOFTOPS } from './forecast.js';
import { propsIn, propSize, drawProp, drawGate, drawSleigh, sleighLift, sleighSpot, snowTile, TALL } from './pixel/scenery.js';
import { SNOW, teamRamp } from './pixel/palette.js';
import { sprite, spriteSize } from './pixel/sprites.js';
import { drawText, measure, GLYPH_H } from './pixel/font.js';

const PX_PER_UNIT = 3.2; // at 1080p (spec 7.4): the 150-unit fog circle fills the screen height
export const pxPerUnit = (h) => PX_PER_UNIT * (h / 1080);
const FOG_NEAR = 120, FOG_FAR = 150; // units
const SIZE = 10000;
const R = 8; // player radius in units
const IDLE = { pose: 'idle', facing: 1, bob: 0 }, OUT = { pose: 'out', facing: 1, bob: 0 }; // without an Animator
const FLASH_MS = 80; // a victim of your hit fills white this long (main.js sets flashAt)
const PASS_COLOR = '#7b4fc9'; // purple: no team, ring or threat colour is near it
const PREY = '#3ddc84', PREY_PIP = '#9cf2c0', DANGER = '#ff2a2a'; // no team is this green, mint or red
const WORD = { [ROLE.ELF]: 'wrap!', [ROLE.QUEEN]: 'freeze!', [ROLE.YETI]: 'topple!' }; // what your hit does to your prey
const size = (e) => R * (e.role === ROLE.YETI ? 1.6 : 1);
const overYou = (e, me) => Math.abs(e.x - me.x) < size(e) + size(me) && e.y - me.y < 2 * size(e) + size(me); // e in front: its hat reaches your feet
export const CELL = 16, CAP = 3; // units, one Elf across: a cell with over CAP sprites folds its plain ones into '+N'
const FADE = 0.35, PROP_FADE = 0.4, MARGIN = 40; // alpha of a sprite drawn over you; units past the screen edge still drawn (gift box, name)
const CALM = 50; // a crowd (over CROWD on screen) lasts until under CALM, so a count near CROWD doesn't flicker names and pips
const INK = '#12202b';
export const NAME_GAP = 40; // px at 1080p (scaled with h, so about 12.5 units at any size): no other name comes this close to your label

// Text on a solid plate, so it reads on any crowd and paint (pop-ups, throw tiers, YOU, the ping wait): a rounded pill
// in fill under a short ink shadow, with text in color, centred at x on baseline y, px tall (weight 800); edge: an
// outline colour or null. u: the font scale. Returns the pill's width.
export function plateText(g, text, x, y, px, u, fill = INK, color = '#fff', edge = null) {
  g.font = `800 ${Math.round(px)}px system-ui, sans-serif`; g.textAlign = 'center';
  const w = g.measureText(text).width + px * 1.2, h = px * 1.45, top = y - px * 1.05;
  g.fillStyle = 'rgba(18,32,43,0.35)'; pill(g, x - w / 2, top + 3 * u, w, h); g.fill();
  g.fillStyle = fill; pill(g, x - w / 2, top, w, h); g.fill();
  if (edge) { g.strokeStyle = edge; g.lineWidth = 2.5 * u; g.stroke(); }
  g.fillStyle = color; g.fillText(text, x, y);
  return w;
}
const pill = (g, x, y, w, h) => { g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, h, h / 2); else g.rect(x, y, w, h); };
// A pop-up's or tier label's alpha t ms after it shows: full for HOLD_MS, then gone over OUT_MS.
export const HOLD_MS = 1200, OUT_MS = 400;
export const popAlpha = (t) => (t < HOLD_MS ? 1 : Math.max(0, 1 - (t - HOLD_MS) / OUT_MS));
// Whether box (x0, y0)-(x1, y1) comes within gap of box a {x0, y0, x1, y1}.
export const nearBox = (a, x0, y0, x1, y1, gap) => x0 < a.x1 + gap && a.x0 - gap < x1 && y0 < a.y1 + gap && a.y0 - gap < y1;

// Per-frame buffers, reused so draw's own code allocates nothing per player (sort's work array aside).
const order = [], marks = [], looks = [], tops = [], named = new Set(), plus = [], byY = (a, b) => a.y - b.y;
const nameE = [], nameX = [], nameY = [], shown = []; // this frame's names (player, x, baseline), drawn after the world labels are placed
let tile = null, pat = null, patFor = null; // the snow tile and its pattern for the context it was made on
let crowd = false, meRef = null; // meRef: this frame's you, for person()
let kept = new Uint8Array(0), ci = new Int32Array(0), cn = ci, ck = ci, cs = ci, sumX = new Float64Array(0), sumY = sumX;
const F = { hide: new Uint8Array(0), nb: 0, bx: sumX, by: sumX, bn: ci };

// Heavy overlap: es in depth order (y ascending), keep[i] set for one that always draws (you, named, a threat outside a
// crowd or a Yeti one in it, a Queen, a fresh hit). In each world-aligned CELL x CELL cell over [x0, x1] x [y0, y1]
// with more than CAP sprites, the plain ones at the back fold until CAP show (keepers count, and never fold), unless
// that folds just one (a '+1' hides nothing). Returns F (buffers reused by the next call): hide[i] for a folded
// sprite, and nb badges, badge j at (bx[j], by[j]), the mean of its bn[j] folded sprites.
// shortcut: a pile on a cell edge splits across cells and folds late (16 on a corner never fold), upgrade to overlap
// clustering if ring screenshots show it.
export function fold(es, keep, x0, y0, x1, y1) {
  const c0 = Math.floor(x0 / CELL), r0 = Math.floor(y0 / CELL), cols = Math.floor(x1 / CELL) - c0 + 1;
  const rows = Math.floor(y1 / CELL) - r0 + 1, cells = cols * rows, n = es.length;
  if (cn.length < cells) {
    [cn, ck, cs] = [0, 0, 0].map(() => new Int32Array(cells));
    [sumX, sumY, F.bx, F.by] = [0, 0, 0, 0].map(() => new Float64Array(cells)); F.bn = new Int32Array(cells);
  }
  if (ci.length < n) { ci = new Int32Array(n * 2); F.hide = new Uint8Array(n * 2); }
  cn.fill(0, 0, cells); ck.fill(0, 0, cells); cs.fill(0, 0, cells); sumX.fill(0, 0, cells); sumY.fill(0, 0, cells);
  for (let i = 0; i < n; i++) {
    const c = Math.floor(es[i].x / CELL) - c0, r = Math.floor(es[i].y / CELL) - r0;
    ci[i] = c >= 0 && c < cols && r >= 0 && r < rows ? r * cols + c : -1;
    if (ci[i] >= 0) { cn[ci[i]]++; ck[ci[i]] += keep[i] ? 1 : 0; }
  }
  F.nb = 0;
  for (let i = 0; i < n; i++) {
    const c = ci[i];
    F.hide[i] = 0;
    if (c < 0 || keep[i]) continue;
    const folds = cn[c] - Math.max(CAP, ck[c]); // plain ones beyond what CAP leaves after the keepers
    if (folds < 2 || cs[c] >= folds) continue;
    F.hide[i] = 1; sumX[c] += es[i].x; sumY[c] += es[i].y;
    if (++cs[c] === folds) { F.bx[F.nb] = sumX[c] / folds; F.by[F.nb] = sumY[c] / folds; F.bn[F.nb++] = folds; }
  }
  return F;
}

// The rooftops Santa lands on, as snowy landing pads: a snow slab under the paint (under = true), then over it a dark
// eave with a snow lip, a dashed landing square and a ring of lights chasing round it, so a roof reads through any
// paint. z: px per art pixel; now (ms) drives the chase.
function rooftops(g, sx, sy, k, under, now, z) {
  for (const r of ROOFTOPS) {
    const X = Math.round(sx(r.x)), Y = Math.round(sy(r.y)), W = Math.round(r.w * k), i = Math.round(25 * k), e = 2 * z;
    if (under) { g.fillStyle = '#d8e2ea'; g.fillRect(X, Y, W, W); continue; }
    g.fillStyle = '#7f95a5'; g.fillRect(X, Y, W, e); g.fillRect(X, Y + W - e, W, e); g.fillRect(X, Y, e, W); g.fillRect(X + W - e, Y, e, W);
    g.fillStyle = SNOW[0]; g.fillRect(X + e, Y + e, W - 2 * e, z); // the snow lip under the top eave
    g.fillStyle = '#9fb2c0';
    const a = X + i, b = Y + i, s = W - 2 * i, step = 6 * z;
    for (let d = 0; d < s; d += step) { const l = Math.min(3 * z, s - d); g.fillRect(a + d, b, l, z); g.fillRect(a + d, b + s - z, l, z); g.fillRect(a, b + d, z, l); g.fillRect(a + s - z, b + d, z, l); }
    const n = 16, chase = Math.floor(now / 140); // lights evenly round the square, one in four lit, moving clockwise
    for (let j = 0; j < n; j++) {
      const t = (j / n) * 4, side = Math.floor(t), f = t - side, q = Math.round(f * s);
      const [lx, ly] = side === 0 ? [a + q, b] : side === 1 ? [a + s, b + q] : side === 2 ? [a + s - q, b + s] : [a, b + s - q];
      g.fillStyle = (j + n - (chase % n)) % 4 === 0 ? '#fff4b0' : '#f2b632';
      g.fillRect(lx - z, ly - z, 2 * z, 2 * z);
    }
  }
}

// Bulbs round a ring at (X, Y), Rp px across, z px each side of an art pixel. chase: Santa's ring, red and green with one
// in four lit and moving; otherwise all unlit grey (his next rooftop). One path per colour, so a few fills a frame.
function bulbs(g, X, Y, Rp, z, now, chase) {
  const n = Math.max(12, Math.round((2 * Math.PI * Rp) / (6 * z))), lit = Math.floor(now / 110);
  const colours = chase ? ['#d7303f', '#2fa84f', '#fff4b0'] : ['#7a8fa0'];
  colours.forEach((col, c) => {
    g.beginPath();
    for (let i = 0; i < n; i++) {
      if (chase && ((i + lit) % 4 === 0 ? 2 : i % 2) !== c) continue;
      const a = (i / n) * 2 * Math.PI;
      g.rect(Math.round(X + Math.cos(a) * Rp) - z, Math.round(Y + Math.sin(a) * Rp) - z, 2 * z, 2 * z);
    }
    g.fillStyle = col; g.fill();
  });
}

const flakes = Array.from({ length: 90 }, (_, i) => ({ a: (i * 97) % 360, d: 20 + ((i * 53) % 140), s: 0.5 + (i % 5) * 0.25 }));

const whites = new WeakMap(); // a sprite canvas -> its white silhouette, for the hit flash
function white(c, mk) {
  let w = whites.get(c);
  if (!w) {
    w = mk(); w.width = c.width; w.height = c.height;
    const x = w.getContext('2d');
    x.drawImage(c, 0, 0); x.globalCompositeOperation = 'source-in'; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    whites.set(c, w);
  }
  return w;
}

// The top of what person() draws for e with its feet at screen y: its sprite in pose, a snow cap (cap), a gift box
// (big: a Queen's own carrier's). So your label's box is known before anything is drawn.
export function headTop(e, y, r, z, pose, cap, big = false) {
  let top = Math.round(y + r * 0.8) - (spriteSize(e.role).h + pose.bob) * z;
  if (e.snowman && cap) top -= r * 0.32;
  if (e.gift) top -= r * (big ? 1.3 : 0.9) + r * 0.15;
  return top;
}

// One player at screen (x, y), k px per unit, z px per art pixel: a shadow, then its cached sprite in pose ({pose, facing,
// bob} from the Animator; the sprite shows the role, a frozen Elf's ice block, a toppled Queen), then a snow cap on an idle
// player and a gift box over a carrier. named: its name goes in nameE/X/Y, for draw() to place; flash: your hit just
// landed on them, so a white silhouette covers the sprite; look: carryLook's, for the gift box. Up on the roof (layer 1),
// a fainter shadow falls further below. mk: makeCanvas (no sprite without it); lift: art px of marker the name goes
// over. Returns the top of what it drew.
function person(g, x, y, k, e, named, flash, look, z, mk, pose, lift = 0) {
  const team = TEAMS[e.team & 3].color, r = size(e) * k;
  g.fillStyle = e.roof ? 'rgba(0,0,0,0.09)' : 'rgba(0,0,0,0.15)';
  g.beginPath(); g.ellipse(x, y + r * (e.roof ? 1.7 : 0.8), r * (e.roof ? 1.2 : 1), r * 0.45, 0, 0, 7); g.fill();
  const { w, h } = spriteSize(e.role), left = Math.round(x - (w * z) / 2);
  let top = Math.round(y + r * 0.8) - (h + pose.bob) * z; // feet on the shadow, a breath lifts it one art pixel
  if (mk) {
    const c = sprite(e.role, pose.pose, e.team & 3, pose.facing, mk);
    g.drawImage(c, left, top, w * z, h * z);
    if (flash) g.drawImage(white(c, mk), left, top, w * z, h * z);
  }
  g.lineWidth = z;
  if (e.snowman && (!crowd || e === meRef)) { // idle: a snow cap on the usual look; in a crowd only yours
    g.fillStyle = '#fff'; g.strokeStyle = '#8fa6b5';
    g.beginPath(); g.ellipse(x, top, r * 0.75, r * 0.32, 0, 0, 7); g.fill(); g.stroke();
    top -= r * 0.32;
  }
  if (e.gift) { // white box, team ribbon; to a Queen her carriers' boxes are big, glowing in her colour, and enemies' dim
    const mine = look === 'mine', b = r * (mine ? 1.3 : 0.9), gx = x - b / 2, gy = top - b - r * 0.15, a = g.globalAlpha;
    if (mine) { g.globalAlpha = a * 0.45; g.fillStyle = team; g.beginPath(); g.arc(x, gy + b / 2, b, 0, 7); g.fill(); g.globalAlpha = a; }
    else if (look === 'dim') g.globalAlpha = a * 0.35;
    g.fillStyle = '#fff'; g.fillRect(gx, gy, b, b);
    g.fillStyle = team; g.fillRect(x - b * 0.12, gy, b * 0.24, b); g.fillRect(gx, gy + b * 0.38, b, b * 0.24);
    if (mine) { g.strokeStyle = team; g.lineWidth = 2 * z; g.strokeRect(gx - z, gy - z, b + 2 * z, b + 2 * z); }
    g.strokeStyle = INK; g.lineWidth = z; g.strokeRect(gx, gy, b, b);
    g.globalAlpha = a;
    top = gy;
  }
  if (named && e.name) { nameE.push(e); nameX.push(Math.round(x)); nameY.push(Math.round(top - (1 + lift) * z)); }
  return top;
}

// Odd-width rows of art pixels centred on column x from row y down, as one path in one fill.
const rows = (g, color, x, y, ws, z) => { g.beginPath(); ws.forEach((w, i) => g.rect(x - ((w - 1) / 2) * z, y + i * z, w * z, z)); g.fillStyle = color; g.fill(); };
const CHEVRON = [7, 5, 3, 1], CHEVRON_EDGE = [9, 9, 7, 5, 3, 1], DIAMOND = [1, 3, 5, 7, 9, 7, 5, 3, 1], DIAMOND_IN = [1, 3, 5, 7, 5, 3, 1];

// Prey: a green arrow over the head, with word (what your hit does) over your nearest prey's. Threat: a red '!' diamond
// over the head, bobbing, and a red ring at the feet stepping in and out. In a crowd all but your nearest prey and threat
// get a pip over the head instead (mint for prey, red for threat). All on an ink edge and drawn over everyone, so the
// matchup reads before the team colour. top: the top of the sprite; r: its radius; t: ms.
function mark(g, x, y, top, r, m, z, pip, word, t) {
  x = Math.round(x);
  const b = Math.round(Math.sin(t / 160)) * z, threat = m === 'threat';
  if (pip) { const y0 = top - 5 * z; rows(g, INK, x, y0 - z, [5, 5, 5, 5, 5], z); rows(g, threat ? DANGER : PREY_PIP, x, y0, [3, 3, 3], z); return; }
  if (!threat) {
    const y0 = top - 6 * z + b;
    rows(g, INK, x, y0 - z, CHEVRON_EDGE, z); rows(g, PREY, x, y0, CHEVRON, z);
    if (word) drawText(g, word, x, y0 - (GLYPH_H + 3) * z, { scale: z, color: PREY, outline: INK, align: 'center' });
    return;
  }
  const on = Math.floor(t / 250) % 2;
  g.beginPath(); g.ellipse(x, Math.round(y + r * 0.8), Math.round(r * 1.3) + on * z, Math.round(r * 0.6) + on * z, 0, 0, 7);
  g.strokeStyle = INK; g.lineWidth = 3; g.stroke(); g.strokeStyle = DANGER; g.lineWidth = 1; g.stroke();
  const y0 = top - 11 * z + b;
  rows(g, INK, x, y0, DIAMOND, z); rows(g, DANGER, x, y0 + z, DIAMOND_IN, z);
  g.fillStyle = '#fff'; g.fillRect(x, y0 + 2 * z, z, 3 * z); g.fillRect(x, y0 + 6 * z, z, z);
}

// Your plate: 'YOU' in white on your colour in an ink box, with a pointer down to bottom, centred on column x.
function youPlate(g, x, bottom, team, z) {
  const { base, light } = teamRamp(team), W = 21, H = 11, l = x - 10 * z, t = bottom - (H + 2) * z;
  g.fillStyle = INK; g.fillRect(l + 8 * z, t + H * z, 5 * z, z); g.fillRect(l + 9 * z, t + (H + 1) * z, 3 * z, z);
  g.fillStyle = base; g.fillRect(l + 9 * z, t + H * z, 3 * z, z);
  g.fillStyle = INK; g.fillRect(l, t, W * z, H * z);
  g.fillStyle = light; g.fillRect(l + z, t + z, (W - 2) * z, z);
  g.fillStyle = base; g.fillRect(l + z, t + 2 * z, (W - 2) * z, (H - 3) * z);
  drawText(g, 'YOU', l + 2 * z, t + 2 * z, { scale: z, color: '#fff' });
}

// Whether a box (centre x, bottom y, w wide, h tall) overlaps any placed one {x, y, w, h} in the same form.
const hits = (placed, x, y, w, h) => placed.some((p) => Math.abs(p.x - x) < (p.w + w) / 2 && y - h < p.y && p.y - p.h < y);
// A label (centre x, baseline y, width w, lh tall above its baseline) moves by step until it is clear of every placed
// one {x, y, w, h} by gap px; it is then placed. Returns its y. Arrow labels, your label and ping labels share one list a frame.
export function placeLabel(placed, x, y, w, lh, step, gap = 0) {
  while (hits(placed, x, y + gap, w + 2 * gap, lh + 2 * gap)) y += step;
  placed.push({ x, y, w, h: lh });
  return y;
}
// placeLabel held on screen: the label steps by step while it stays inside [0, 0, W, H]; when it would leave it first,
// it goes to the nearest spot on screen clear of every placed box (clearSpot) instead. It is placed either way and its
// [x, y] returned; null when no spot is clear, so it is left out rather than drawn under a panel.
// gap: px kept clear of what is placed, so two plates never touch and read as one.
export function settle(placed, x, y, w, lh, step, W, H, gap = 0) {
  let at = y;
  const inside = (b) => b - lh >= 0 && b <= H && x - w / 2 >= 0 && x + w / 2 <= W;
  while (inside(at) && hits(placed, x, at + gap, w + 2 * gap, lh + 2 * gap)) at += step;
  if (inside(at)) { placed.push({ x, y: at, w, h: lh }); return [x, at]; }
  const spot = clearSpot(placed.map((p) => [p.x - p.w / 2, p.y - p.h, p.w, p.h]), [0, 0, W, H], w, lh, x - w / 2, y - lh, gap);
  if (!spot) return null;
  placed.push({ x: spot[0] + w / 2, y: spot[1] + lh, w, h: lh });
  return [spot[0] + w / 2, spot[1] + lh];
}

// The HUD's layout step: the top-left [x, y] nearest (x, y) (least |dx| + |dy|, ties to the earlier candidate) where a
// w x h piece lies inside bounds [l, t, r, b] and at least gap px clear of every rect [x, y, w, h]; null when there is
// none. slide: keep y, move only sideways. Candidates are the wanted spot and the spots flush against each rect's sides
// (plus gap), clamped into bounds: deterministic, and no allocation but the answer.
export function clearSpot(rects, bounds, w, h, x, y, gap = 0, slide = false) {
  const [l, t, r, b] = bounds, n = rects.length;
  if (w > r - l || h > b - t) return null;
  const side = (i, v, s, o) => (i < 0 ? v : i & 1 ? rects[i >> 1][o] + rects[i >> 1][o + 2] + gap : rects[i >> 1][o] - gap - s);
  let bx = 0, by = 0, cost = Infinity;
  for (let j = -1; j < (slide ? 0 : 2 * n); j++) {
    const py = Math.min(b - h, Math.max(t, side(j, y, h, 1)));
    for (let i = -1; i < 2 * n; i++) {
      const px = Math.min(r - w, Math.max(l, side(i, x, w, 0))), c = Math.abs(px - x) + Math.abs(py - y);
      if (c >= cost) continue;
      let clear = true;
      for (let k = 0; k < n && clear; k++) {
        const [rx, ry, rw, rh] = rects[k];
        clear = !(px < rx + rw + gap && rx - gap < px + w && py < ry + rh + gap && ry - gap < py + h);
      }
      if (clear) { bx = px; by = py; cost = c; }
    }
  }
  return cost < Infinity ? [bx, by] : null;
}

// Arrow on a circle around the screen centre, pointing at (tx, ty) screen coordinates. lab: its label {text, k, w} from
// hud.js, in pixel text, measured again only when its text or scale changes. goal: the one goal arrow (spec 14.9), 1.6x
// in white with a 3-px ink edge, pulsing 1.0-1.1 at 1 Hz, its label edged in white; any other arrow is 0.7x at alpha 0.55. Sizes are px
// at 1080p, scaled by h / 1080 (so in the pixel buffer, about 270 tall, a quarter of that). placed: this
// frame's triangles and labels, so arrows pointing the same way stack their labels instead of overprinting, and no label
// covers a triangle placed before it. The triangle moves out of what is placed (the HUD's panels, the screen's edge
// margin, the director plate and the labels so far) toward the centre, so no triangle lands on an earlier label.
function arrow(g, w, h, tx, ty, color, lab, placed, goal, time) {
  const cx = w / 2, cy = h / 2, dx = tx - cx, dy = ty - cy, d = Math.hypot(dx, dy) || 1, q = h / 1080; // px per 1080p px
  const box = 16 * (goal ? 1.76 : 0.7) * q + Math.max(1, 2 * q); // the triangle's half-size at the pulse's peak and its edge, so its label never moves with the pulse
  const rad = Math.min(w, h) * 0.42, ts = Math.max(1, Math.round(h / 270)), lh = (GLYPH_H + 2) * ts; // the art's pixel size; the label's height with its edge
  let x = cx + (dx / d) * rad, y = cy + (dy / d) * rad;
  for (let n = 0; n < 4; n++) { // out of each box it overlaps, by the shorter way toward the centre; it still points at its target
    const p = placed.find((q) => hits([q], x, y + box, 2 * box, 2 * box));
    if (!p) break;
    const mx = p.x < cx ? p.x + p.w / 2 + box + 2 * ts - x : p.x - p.w / 2 - box - 2 * ts - x, my = p.y - p.h / 2 < cy ? p.y + box + 2 * ts - y : p.y - p.h - box - 2 * ts - y; // 2 art pixels off it
    if (Math.abs(mx) < Math.abs(my)) x += mx; else y += my;
  }
  const sc = goal ? 1.6 * (1.05 - 0.05 * Math.cos((time / 1000) * 2 * Math.PI)) : 0.7;
  g.save();
  g.globalAlpha = goal ? 1 : 0.55;
  g.save(); g.translate(x, y); g.rotate(Math.atan2(dy, dx)); g.scale(sc * q, sc * q);
  g.fillStyle = goal ? '#fff' : color; g.strokeStyle = goal ? '#12202b' : '#fff'; g.lineWidth = Math.max(1, (goal ? 3 : 2) * q) / (sc * q); // at least one art pixel
  g.beginPath(); g.moveTo(16, 0); g.lineTo(-10, -11); g.lineTo(-10, 11); g.closePath(); g.fill(); g.stroke();
  g.restore();
  if (lab.k !== ts) { lab.k = ts; lab.w = measure(lab.text, ts) + 2 * ts; } // with its plate's margin
  // beside the triangle, inward, when it points sideways and the label ends short of your column; else over or under it,
  // held on screen (a wide label pushed inward along the arrow would cross the middle of the screen, where you are): a
  // sideways one away from the middle, stacking further away, an upward or downward one toward it
  const gap = Math.max(30 * q, box + 2 * q + ts), sideways = Math.abs(dy / d) < 0.5, side = sideways && gap + lab.w < Math.abs(x - cx) - 12 * ts;
  const lx = Math.round(side ? x - Math.sign(dx) * (gap + lab.w / 2) : Math.min(w - lab.w / 2 - ts, Math.max(lab.w / 2 + ts, x)));
  const away = sideways && !side ? (dy < 0 ? -1 : 1) : 0; // -1: above it
  const my = side ? y : away ? y + away * (gap + lh / 2) : y - Math.sign(dy) * (gap + lh / 2), step = away ? away * (lh + ts) : (y > cy ? -1 : 1) * (lh + ts);
  placed.push({ x, y: y + box, w: 2 * box, h: 2 * box }); // the triangle
  // centred on my, stacking by step; one that would stack off screen, or an up or down arrow's that would stack past the
  // middle row (down past you), tries the other way, then the screen's middle column
  // middle column; then the nearest clear spot on screen (settle), never under a panel; with none it is left out
  let ly = 0, at = lx, ok = false;
  const crosses = (ly) => !sideways && (y < cy ? ly - lh > cy : ly < cy);
  for (const [x, st] of [[lx, step], [lx, -step], [Math.round(cx), step], [Math.round(cx), -step]]) {
    ly = placeLabel(placed, x, Math.round(my + lh / 2), lab.w, lh, st, ts);
    at = x;
    if ((ok = ly <= h && ly - lh >= 0 && !crosses(ly))) break;
    placed.pop();
  }
  const spot = ok ? [at, ly] : settle(placed, lx, Math.round(my + lh / 2), lab.w, lh, step, w, h, ts);
  g.globalAlpha = 1;
  if (spot) { // the faint arrow's label in a mid slate at full strength, so it still reads on snow
    backing(g, spot[0] - lab.w / 2, spot[1] - lh, lab.w, lh);
    drawText(g, lab.text, spot[0], spot[1] - lh + ts, { scale: ts, color: goal ? INK : HINT, align: 'center' });
  }
  g.restore();
}

// A world label's backing: a snow plate under its pixel text, so it reads over paint, sprites and other marks.
const HINT = '#3d5163'; // a hint label's slate: over 7:1 on the snow plate
const backing = (g, x, y, w, h) => { g.fillStyle = SNOW[0]; g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };

// Team t's share of Santa's painted ring cells (share: cells by team), in whole percent; 0 with none painted.
export const ringPct = (share, t) => { const sum = share.reduce((a, b) => a + b, 0); return sum ? Math.round((100 * share[t]) / sum) : 0; };
// The lift-off label ("Santa lifts off m:ss", plus "(no sleigh this time)" when the lift loads none; built in hud.js, and
// measured again only when its text or scale changes) over the 4-team paint share bar, in pixel text and whole art
// pixels (ts px each): above the drop ring (X, Y, Rp in px) while the ring's top is on screen, else in the spot the HUD's
// layout kept for it (fixed: {x (centre), y (bottom)} from ringBox's size), else at the top centre, then moved down
// clear of placed (the HUD's panels, the TV edge and the labels so far). team: yours, whose share shows right of the
// bar in your colour, or null.
// The label's box: its width lw, height fh (with the share bar's ink frame), the block bk over its baseline, and where
// it wants to sit over the ring (lx, by).
function ringBox(w, X, Y, Rp, ts, ring, team) {
  const lab = ring.label, lh = (GLYPH_H + 2) * ts, bw = 60 * ts, bh = 3 * ts, bk = lh + 2 * ts + bh;
  if (lab.k !== ts) { lab.k = ts; lab.w = measure(lab.text, ts); }
  const pct = team == null ? '' : `${ringPct(ring.share, team & 3)}%`, pw = pct ? measure(pct, ts) + 3 * ts : 0;
  return { lab, bw, bh, bk, pct, lw: Math.max(lab.w, bw + 2 * pw) + 2 * ts, fh: bk + ts, lx: Math.round(Math.min(w * 0.75, Math.max(w * 0.25, X))), by: Math.round(Y - Rp - 2 * ts) };
}
// Whether the label fits over the ring's top on screen, clear of what is placed (your label and sprite, then the panels).
const overRing = (b, w, h, X, Y, Rp, placed) => b.by - b.bk >= 0 && Y - Rp < h && X > 0 && X < w && !hits(placed, b.lx, b.by + (b.fh - b.bk), b.lw, b.fh);
function ringLabel(g, w, h, X, Y, Rp, ts, ring, team, placed, fixed) {
  const b = ringBox(w, X, Y, Rp, ts, ring, team), { lab, bw, bh, bk, pct, lw, fh } = b, wide = placed.filter((p) => p.w >= w - 1); // wide: the edge margins
  let { lx, by } = b;
  const on = overRing(b, w, h, X, Y, Rp, placed); // room for it over the ring's top, clear of you (label and sprite) and the panels
  if (!on && fixed) { lx = fixed.x; by = fixed.y - ts; } // already in placed, as the HUD's cover
  else if (!on) { // the top centre, else the bottom centre: in the gap between the side panels there, else down from the top
    lx = Math.round(w / 2);
    const t0 = Math.max(0, ...wide.filter((p) => p.y - p.h <= 0).map((p) => p.y)) + bk + ts, b0 = Math.min(h, ...wide.filter((p) => p.y >= h).map((p) => p.y - p.h)) - ts;
    const rects = placed.filter((p) => p.w < w / 2).map((p) => [p.x - p.w / 2, p.y - p.h, p.w, p.h]); // the side panels; the wide margins set t0 and b0
    by = t0;
    for (const y of [t0, b0]) { // nearest the centre, 3 art pixels clear of the panels either side
      const at = clearSpot(rects, [0, 0, w, h], lw, bk, (w - lw) / 2, y - bk, 3 * ts, true);
      if (!at) continue;
      // centred in the free run between its neighbours on that row, so it never reads as one line with a panel's edge
      const row = rects.filter(([, ry, , rh]) => ry < y && y - bk < ry + rh);
      const L = Math.max(0, ...row.filter(([rx, , rw]) => rx + rw <= at[0]).map(([rx, , rw]) => rx + rw)), R = Math.min(w, ...row.filter(([rx]) => rx >= at[0] + lw).map(([rx]) => rx));
      const cx = Math.round((L + R) / 2);
      if (!hits(placed, cx, y + ts, lw, fh)) { lx = cx; by = y; break; }
    }
  }
  if (on || !fixed) {
    const spot = settle(placed, lx, by + ts, lw, fh, ts, w, h, ts);
    if (!spot) return;
    [lx, by] = [spot[0], spot[1] - ts];
  }
  backing(g, lx - lw / 2, by - bk, lw, fh); // down to the share bar's ink frame
  drawText(g, lab.text, lx, by - bk + ts, { scale: ts, color: INK, align: 'center' });
  const bx = lx - bw / 2, y = by - bh, sum = ring.share.reduce((a, b) => a + b, 0);
  g.fillStyle = INK; g.fillRect(bx - ts, y - ts, bw + 2 * ts, bh + 2 * ts);
  g.fillStyle = '#fff'; g.fillRect(bx, y, bw, bh);
  let at = bx;
  ring.share.forEach((n, i) => { if (sum) { const cw = Math.round((n / sum) * bw); g.fillStyle = TEAMS[i].color; g.fillRect(at, y, cw, bh); at += cw; } });
  if (pct) drawText(g, pct, bx + bw + 3 * ts, y + bh / 2 - 3.5 * ts, { scale: ts, color: TEAMS[team & 3].color, outline: '#fff' });
}

// The label on Santa's next ring when it is on screen: a repeat rooftop is the one the current ring is on.
export const nextLabel = (drop, next) => (sameRoof(drop, next) ? 'Santa lands here again' : "Santa's next rooftop");

// s: {w, h, cam: [x, y], self (with role, out), ents, drop: {x, y, r} | null, next: {x, y, r} | null, time (ms),
//     ring: {share: [4], label: {text}} | null, pass: {x, y, suits, refill ('m:ss' to its next refill), from (null: no lane), to} | null,
//     queen: {x, y} | null, overlays: [fn(g, view)], avoid: [{x (centre), y (bottom), w, h}] the HUD's panels and TV edge in px (optional),
//     lift: ms to Santa's next jump (optional; the sleigh lifts off in the last 2 s), makeCanvas: () => a canvas (optional; the snow tile),
//     goal: 'ring' | 'next' | 'queen' | null, labels: {ring, next, pass, queen} (arrow labels {text, k, w} or null),
//     poses: Map id -> {pose, facing, bob} from the Animator (optional; else idle, or out, facing right)}
export function draw(g, s) {
  const { w, h } = s, k = PX_PER_UNIT * (h / 1080), [cx, cy] = s.cam;
  meRef = s.self;
  const sx = (x) => w / 2 + (x - cx) * k, sy = (y) => h / 2 + (y - cy) * k;
  const z = Math.max(1, Math.round(k / 0.8)); // px per art pixel: 1 in the pixel buffer (about 0.8 px per unit)
  const me = s.self, poseOf = (e) => s.poses?.get(e.id) ?? (e.out ? OUT : IDLE);
  // your label (your name under a YOU plate) over your sprite, known up front, then the HUD's layout pass (s.layout, the
  // frame's one layout: its panels, director plate, banners and toast as boxes), so the world's labels, arrows and
  // names below are placed against all of it in this frame
  const fs = GLYPH_H * z;
  let you = null, yx = 0, ny = 0, yy = 0;
  if (me) {
    yx = Math.round(sx(me.x)); ny = Math.round(headTop(me, sy(me.y), size(me) * k, z, poseOf(me), true) - z); yy = ny - fs - 2 * z;
    const hw = (Math.max(measure(me.name || '', z), 21 * z) + 2 * z) / 2; // 21: the YOU plate
    const feet = Math.round(sy(me.y) + size(me) * k * 1.55) + 2 * z; // the foot of your white ring and its ink edge
    you = { x0: yx - hw, y0: yy - 13 * z, x1: yx + hw, y1: ny + z, y2: feet };
  }
  // the lift-off label: over Santa's ring when it fits there clear of you, else the HUD lays it out as a fixed piece (lift)
  const ts = Math.max(1, Math.round(h / 270)), rb = s.drop && s.ring?.label ? ringBox(w, sx(s.drop.x), sy(s.drop.y), s.drop.r * k, ts, s.ring, me?.team) : null;
  const youBoxes = you ? [{ x: yx, y: you.y2, w: you.x1 - you.x0, h: you.y2 - you.y0 }] : [];
  const lift = rb && !overRing(rb, w, h, sx(s.drop.x), sy(s.drop.y), s.drop.r * k, youBoxes) ? { w: rb.lw, h: rb.fh } : null;
  const cover = s.layout ? s.layout({ w, h, k, sx, sy, cam: s.cam, next: s.next, you, lift }) : []; // {x (centre), y (bottom), w, h}; lift: the spot kept for it
  g.fillStyle = '#58626b'; g.fillRect(0, 0, w, h); // beyond the world edge
  const x0 = sx(0), y0 = sy(0), x1 = sx(SIZE), y1 = sy(SIZE);
  const gx0 = Math.max(0, x0), gy0 = Math.max(0, y0), gx1 = Math.min(w, x1), gy1 = Math.min(h, y1);
  if (s.makeCanvas && (tile ??= snowTile(s.makeCanvas)) && patFor !== g) { pat = g.createPattern(tile, 'repeat'); patFor = g; }
  if (pat && patFor === g) { // the snow tile pinned to the world, so the ground moves with it
    const ox = Math.round(x0), oy = Math.round(y0);
    g.save(); g.translate(ox, oy); g.scale(z, z); g.fillStyle = pat;
    g.fillRect((gx0 - ox) / z, (gy0 - oy) / z, (gx1 - gx0) / z, (gy1 - gy0) / z); g.restore();
  } else { g.fillStyle = SNOW[0]; g.fillRect(gx0, gy0, gx1 - gx0, gy1 - gy0); }
  rooftops(g, sx, sy, k, true, s.time, z);
  if (s.paint) { // only the visible part of the 400 x 400 canvas (a 32000 px destination is slow to clip), cells as hard blocks
    const u = 25 * k, c0 = Math.max(0, Math.floor((-x0) / u)), r0 = Math.max(0, Math.floor((-y0) / u));
    const c1 = Math.min(400, Math.ceil((w - x0) / u)), r1 = Math.min(400, Math.ceil((h - y0) / u));
    if (c1 > c0 && r1 > r0) { g.imageSmoothingEnabled = false; g.drawImage(s.paint, c0, r0, c1 - c0, r1 - r0, x0 + c0 * u, y0 + r0 * u, (c1 - c0) * u, (r1 - r0) * u); }
  }
  const vx0 = cx - w / 2 / k - MARGIN, vx1 = cx + w / 2 / k + MARGIN, vy0 = cy - h / 2 / k - MARGIN, vy1 = cy + h / 2 / k + MARGIN; // the view in units
  const props = propsIn(vx0 - 40, vy0, vx1 + 40, vy1 + 60); // a cabin's half width past the sides, a pine's height below
  for (const p of props) if (!TALL.has(p.kind)) drawProp(g, p, sx(p.x), sy(p.y), s.time, z); // drifts lie on the paint
  rooftops(g, sx, sy, k, false, s.time, z);

  let sleigh = null;
  if (s.drop) { // Santa's ring: chasing bulbs on an ink band over a faint ink wash, the bulbs' red and green read on every team's paint
    const X = sx(s.drop.x), Y = sy(s.drop.y), Rp = s.drop.r * k;
    g.fillStyle = 'rgba(18,32,43,0.06)'; g.beginPath(); g.arc(X, Y, Rp, 0, 7); g.fill();
    g.lineWidth = 4 * z; g.strokeStyle = '#12202b'; g.stroke();
    bulbs(g, X, Y, Rp, z, s.time, true);
    const [ux, uy] = sleighSpot(s.drop, s.self ? s.self.x : cx, s.self ? s.self.y : cy);
    sleigh = [sx(ux), sy(uy), sleighLift(s.lift)];
    if (!sleigh[2]) drawSleigh(g, sleigh[0], sleigh[1], s.time, 0, z); // parked under the crowd; lifting, it flies over it
  }
  if (s.next) bulbs(g, sx(s.next.x), sy(s.next.y), s.next.r * k, z, s.time, false);
  if (s.pass) { // the stampede lane from the old drop to the new one (none on a repeat rooftop), and the gate on its 50-unit zone
    const p = s.pass, X = sx(p.x), Y = sy(p.y), u = 6 * k;
    if (p.from) {
      g.save(); g.setLineDash([6 * z, 4 * z]); g.lineWidth = z; g.strokeStyle = 'rgba(123,79,201,0.55)';
      g.beginPath(); g.moveTo(sx(p.from.x), sy(p.from.y)); g.lineTo(sx(p.to.x), sy(p.to.y)); g.stroke(); g.restore();
    }
    g.fillStyle = 'rgba(123,79,201,0.12)'; g.strokeStyle = PASS_COLOR; g.lineWidth = z;
    g.beginPath(); g.arc(X, Y, RULES.pass * k, 0, 7); g.fill(); g.stroke();
    drawGate(g, X, Y + u, z);
    drawText(g, `Yeti Pass: ${p.suits} suit${p.suits === 1 ? '' : 's'}${p.suits === 0 ? ` · refills ${p.refill}` : ''}`, Math.round(X), Math.round(Y + 2 * u + 2 * z),
      { scale: z, color: '#4a2a8a', outline: '#fff', align: 'center' });
  }

  // players on screen in depth order, you among them. In a crowd: fewer names (namedIds), and pips for all but your
  // nearest prey and threat. Heavy overlap folds into '+N' badges (fold), and a sprite in front of you that overlaps you
  // is drawn at FADE (its prey mark too, never a threat; a badge on you too), so the crowd can't hide you.
  order.length = 0;
  for (const e of s.ents) if (e.x > vx0 && e.x < vx1 && e.y > vy0 && e.y < vy1) order.push(e);
  crowd = crowd ? order.length >= CALM : order.length > CROWD;
  if (me) { namedIds(me, order, 6, crowd, named); order.push(me); } else named.clear();
  order.sort(byY);
  if (kept.length < order.length) kept = new Uint8Array(order.length * 2);
  let mi = Infinity, np = -1, npd = Infinity; // your place in depth order; your nearest prey's, and how far
  for (let i = 0; i < order.length; i++) { // the mark, then whether the sprite may fold
    const e = order[i], d = me ? Math.hypot(e.x - me.x, e.y - me.y) : 0, m = me && e !== me ? markFor(me, e, d) : null;
    if (e === me) mi = i;
    if (m === 'prey' && d < npd) { np = i; npd = d; }
    marks[i] = m;
    looks[i] = me && e !== me ? carryLook(me, e) : null;
    // threats never fold, but in a crowd a Yeti's threats are most Elves around: those fold all but the nearest (named);
    // nor do a Queen's own carriers
    kept[i] = e === me || (m === 'threat' && (!crowd || e.role === ROLE.YETI)) || e.role === ROLE.QUEEN || named.has(e.id) || looks[i] === 'mine' || s.time - e.flashAt < FLASH_MS ? 1 : 0;
  }
  const f = fold(order, kept, vx0, vy0, vx1, vy1);
  for (const p of props) { // tall props behind everyone, see-through over any player on screen so none can hide one
    if (!TALL.has(p.kind)) continue;
    const X = sx(p.x), Y = sy(p.y), { w: pw, h: ph } = propSize(p.kind), hw = (pw * z) / 2;
    if (hits(cover, X, Y, pw * z, ph * z)) continue; // half under a HUD plate, its stub would read as a stray mark
    const over = order.some((e) => { const ex = sx(e.x), ey = sy(e.y), r = size(e) * k; return ex + r > X - hw && ex - r < X + hw && ey + r > Y - ph * z && ey - 2 * r < Y; });
    if (over) g.globalAlpha = PROP_FADE;
    drawProp(g, p, X, Y, s.time, z);
    if (over) g.globalAlpha = 1;
  }
  nameE.length = nameX.length = nameY.length = 0;
  const pipOf = (e) => crowd && e.id !== nearest.prey && e.id !== nearest.threat;
  const markHeight = (i) => (!marks[i] ? 0 : pipOf(order[i]) ? 6 : marks[i] === 'threat' ? 12 : i === np ? 17 : 7); // mark() rows, and a gap
  for (let i = 0; i < order.length; i++) {
    const e = order[i];
    if (f.hide[i]) continue;
    if (e === me) { // a white ring at your feet
      const X = sx(me.x), Y = sy(me.y), r = size(me) * k;
      g.beginPath(); g.ellipse(X, Y + r * 0.8, r * 1.6, r * 0.75, 0, 0, 7);
      g.strokeStyle = '#12202b'; g.lineWidth = 2 * z; g.stroke(); g.strokeStyle = '#fff'; g.lineWidth = z; g.stroke();
      tops[i] = person(g, X, Y, k, me, false, false, null, z, s.makeCanvas, poseOf(me));
      continue;
    }
    const over = i > mi && overYou(e, me);
    if (over) g.globalAlpha = FADE;
    tops[i] = person(g, sx(e.x), sy(e.y), k, e, named.has(e.id), s.time - e.flashAt < FLASH_MS, looks[i], z, s.makeCanvas, poseOf(e), markHeight(i));
    if (over) g.globalAlpha = 1;
  }
  if (sleigh?.[2]) drawSleigh(g, sleigh[0], sleigh[1], s.time, sleigh[2], z);
  if (f.nb) { // ink plates with pixel text, over the crowd and under the marks
    const bh = (GLYPH_H + 2) * z;
    for (let j = 0; j < f.nb; j++) {
      const X = Math.round(sx(f.bx[j])), Y = Math.round(sy(f.by[j])), t = (plus[f.bn[j]] ??= `+${f.bn[j]}`), bw = measure(t, z) + 2 * z;
      const on = me && Math.abs(f.bx[j] - me.x) < 2 * size(me) && Math.abs(f.by[j] - me.y) < 2 * size(me); // on your body
      if (on) g.globalAlpha = FADE;
      const top = Y - Math.floor(bh / 2);
      g.fillStyle = INK; g.fillRect(X - Math.floor(bw / 2 - z) - z, top, bw, bh); // whole pixels, aligned as drawText centres
      drawText(g, t, X, top + z, { scale: z, color: '#fff', align: 'center' });
      if (on) g.globalAlpha = 1;
    }
  }
  for (let i = 0; i < order.length; i++) { // after everyone, so the crowd can't cover a mark
    const e = order[i], m = marks[i];
    if (!m || f.hide[i]) continue;
    const fade = m === 'prey' && i > mi && overYou(e, me);
    if (fade) g.globalAlpha = FADE;
    mark(g, sx(e.x), sy(e.y), tops[i], size(e) * k, m, z, pipOf(e), i === np && WORD[me.role], s.time);
    if (fade) g.globalAlpha = 1;
  }
  // blizzard: fog from FOG_NEAR to FOG_FAR units around the player, drifting flakes inside it
  const fx = sx(s.self ? s.self.x : cx), fy = sy(s.self ? s.self.y : cy);
  const fog = g.createRadialGradient(fx, fy, FOG_NEAR * k, fx, fy, FOG_FAR * k);
  fog.addColorStop(0, 'rgba(236,243,248,0)'); fog.addColorStop(1, 'rgba(236,243,248,1)');
  g.fillStyle = fog; g.fillRect(0, 0, w, h);
  g.fillStyle = '#ffffff';
  const t = s.time / 1000;
  for (const f of flakes) { // whole art pixels: big flakes 2 x 2, the rest 1
    const a = ((f.a + t * 12 * f.s) * Math.PI) / 180, d = (f.d + ((t * 30 * f.s) % 40)) * k, fz = (f.s > 1 ? 2 : 1) * z;
    g.fillRect(Math.round(fx + Math.cos(a) * d), Math.round(fy + Math.sin(a) * d - ((t * 60 * f.s) % 30)), fz, fz);
  }

  // markers on top of the fog: Queen halos out to the fog's edge, then, placed in priority order against everything
  // placed before them, the lift-off label, the next rooftop's label and the arrows to what is off screen; then names
  // your label first, then your label down to your feet (no world label lands on your sprite), then s.avoid (the
  // screen's edge margins) and the HUD's layout
  const avoid = s.avoid || [];
  const placed = you ? [{ x: yx, y: you.y1, w: you.x1 - you.x0, h: you.y1 - you.y0 }, ...youBoxes, ...avoid, ...cover] : [...avoid, ...cover]; // your label, then you down to your ring
  const px = s.self ? s.self.x : cx, py = s.self ? s.self.y : cy, view = h / 2 / k, pulse = Math.floor(s.time / 250) % 2; // a stepped pulse, as pixel art blinks
  for (const e of order) {
    if (e.role !== ROLE.QUEEN || e.out || Math.hypot(e.x - px, e.y - py) > FOG_FAR) continue;
    const X = sx(e.x), Y = sy(e.y);
    if (me && carryLook(me, e) === 'queen') { // carrying: your own Queen in a heavy ring of your colour on an ink band
      g.beginPath(); g.arc(X, Y, Math.round(R * k * (2.6 + 0.3 * pulse)), 0, 7);
      g.strokeStyle = INK; g.lineWidth = R * k * 0.6; g.stroke(); g.strokeStyle = TEAMS[e.team & 3].color; g.lineWidth = R * k * 0.35; g.stroke();
    }
    // gold halos are enemy Queens (the Yeti line says so); yours is in your colour
    g.strokeStyle = me && e.team === me.team ? TEAMS[e.team & 3].color : `rgba(255,200,40,${0.45 + 0.4 * pulse})`; g.lineWidth = Math.max(3, R * k * 0.35);
    g.beginPath(); g.arc(X, Y, Math.round(R * k * (1.8 + 0.35 * pulse)), 0, 7); g.stroke();
  }
  // the lift-off label first, and the arrows keep clear of it
  if (rb) ringLabel(g, w, h, sx(s.drop.x), sy(s.drop.y), s.drop.r * k, ts, s.ring, s.self?.team, placed, cover.lift);
  const lab = s.labels || {}, far = (p, r) => Math.hypot(p.x - px, p.y - py) > r; // arrow labels are in seconds, from hud.js
  // one arrow per place: a faint arrow whose target is within 300 units of the goal arrow's is left out
  const gp = s.goal === 'queen' ? s.queen : s.goal === 'next' ? s.next : s.goal === 'ring' ? s.drop : null;
  const shows = (p, kind) => s.goal === kind || !(gp && Math.hypot(p.x - gp.x, p.y - gp.y) <= 300);
  if (s.drop && lab.ring && far(s.drop, view) && shows(s.drop, 'ring')) arrow(g, w, h, sx(s.drop.x), sy(s.drop.y), '#12202b', lab.ring, placed, s.goal === 'ring', s.time);
  if (s.next) { // its arrow only when it is the goal
    if (!far(s.next, view)) { // on its plate, a pixel clear of every label before it
      const t = nextLabel(s.drop, s.next), nw = measure(t, z) + 2 * z, lh = (GLYPH_H + 4) * z;
      const at = settle(placed, Math.round(sx(s.next.x)), Math.round(sy(s.next.y) + (GLYPH_H / 2 + 2) * z), nw + 2 * z, lh, lh, w, h, z);
      if (at) {
        backing(g, at[0] - nw / 2, at[1] - lh + z, nw, (GLYPH_H + 2) * z);
        drawText(g, t, at[0], at[1] - lh + 2 * z, { scale: z, color: HINT, align: 'center' });
      }
    } else if (s.goal === 'next' && lab.next) arrow(g, w, h, sx(s.next.x), sy(s.next.y), '#7a8fa0', lab.next, placed, true, s.time);
  }
  // the gate fades into the fog from FOG_NEAR, well inside the screen's half height
  if (s.pass && lab.pass && far(s.pass, FOG_NEAR) && shows(s.pass, 'pass')) arrow(g, w, h, sx(s.pass.x), sy(s.pass.y), PASS_COLOR, lab.pass, placed, false, s.time);
  // her halo shows over the fog out to FOG_FAR, the arrow takes over past it
  if (s.queen && s.self && lab.queen && far(s.queen, FOG_FAR) && shows(s.queen, 'queen')) arrow(g, w, h, sx(s.queen.x), sy(s.queen.y), TEAMS[s.self.team & 3].color, lab.queen, placed, s.goal === 'queen', s.time);
  // names last of the labels: pixel text in ink on a white edge, its bottom at nameY, faded as the fog would have; none
  // within NAME_GAP px of your label, nor on anything placed (a name is the first thing to give way), nor on a name drawn
  // before it; then your label on top of them all
  const name = { scale: z, color: INK, outline: '#fff', align: 'center' };
  shown.length = 0;
  for (let j = 0; j < nameE.length; j++) {
    const e = nameE[j], hw = measure(e.name, z) / 2 + z, d = Math.hypot(e.x - px, e.y - py), a = Math.min(1, (FOG_FAR - d) / (FOG_FAR - FOG_NEAR));
    if (a <= 0 || (you && nearBox(you, nameX[j] - hw, nameY[j] - fs - z, nameX[j] + hw, nameY[j] + z, (NAME_GAP * k) / PX_PER_UNIT))) continue;
    if (hits(placed, nameX[j], nameY[j] + z, 2 * hw, fs + 2 * z) || hits(shown, nameX[j], nameY[j] + z, 2 * hw, fs + 2 * z)) continue;
    shown.push({ x: nameX[j], y: nameY[j] + z, w: 2 * hw, h: fs + 2 * z });
    if (a < 1) g.globalAlpha = a;
    drawText(g, e.name, nameX[j], nameY[j] - fs, name);
    if (a < 1) g.globalAlpha = 1;
  }
  if (me) {
    if (me.name) drawText(g, me.name, yx, ny - fs, name);
    youPlate(g, yx, yy, me.team & 3, z);
  }
  for (const fn of s.overlays || []) fn(g, { w, h, k, sx, sy, cam: s.cam, next: s.next, placed, you });
}
