// The paper and the ink of the interface: every panel is a printed shape (dark ink plate or bone paper) drawn on a canvas that
// sits behind real text and real buttons. Nothing here is a CSS border, radius, shadow or gradient.
//
//   box(el, opts)    put a printed plate behind an element and repaint it when the element changes size
//   installPieces()  the nine-slice pictures of buttons, tool blocks and the action disc, as CSS variables
//   fit, icon        sized canvases (device pixels)
import * as Ink from './ink.js';
import { uiScale } from './scale.js';

const { INK, PAPER, RED, rng, poly, ngon, hatch } = Ink;

let dpr = 1;
const tileSpeck = Ink.speckTile(128, 5, 0.0026);
const tilePaper = Ink.paperTile(160, 3);
const plates = [];

// Pixels behind one unit of the page: the screen's own density times the interface scale (the page is grown by a transform, so a
// canvas needs that many more pixels to stay crisp).
export const density = () => Math.min(4, Math.min(2, window.devicePixelRatio || 1) * uiScale());

// Size a canvas in page units, backed by device pixels, and return its context already scaled.
export function fit(cv, w, h) {
  dpr = density();
  cv.width = Math.ceil(w * dpr); cv.height = Math.ceil(h * dpr);
  cv.style.width = `${w}px`; cv.style.height = `${h}px`;
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  return c;
}

// A small canvas with a picture drawn by fn(ctx). It is kept (while it is in the page) to be drawn again when the scale changes.
const icons = [];
export function icon(w, h, fn) {
  const cv = document.createElement('canvas');
  fn(fit(cv, w, h));
  if (icons.length > 120) icons.splice(0, icons.length, ...icons.filter((i) => i.cv.isConnected));
  icons.push({ cv, w, h, fn });
  return cv;
}
// The scale or the screen's density changed: every picture made by icon() is drawn again at the new density.
export function redrawIcons() {
  const live = icons.filter((i) => i.cv.isConnected);
  icons.length = 0;
  for (const i of live) { i.fn(fit(i.cv, i.w, i.h)); icons.push(i); }
}

const hashStr = (s) => { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h >>> 0; };

// The plate's outline may run off the element's edge on the sides named in `bleed` (l, t, r, b), so that the plate looks cut off by the
// picture's edge and not like a card.
function rectPts(l, t, r, b, bleed) {
  const B = 40;
  if (bleed.includes('l')) l -= B;
  if (bleed.includes('t')) t -= B;
  if (bleed.includes('r')) r += B;
  if (bleed.includes('b')) b += B;
  return [[l, t], [r, t], [r, b], [l, b]];
}

function paint(p) {
  // A scrolling plate (the phone's market) is painted over its whole content; its own old picture must not count.
  p.cv.style.display = 'none';
  const el = p.el, w = el.offsetWidth, h = Math.max(el.offsetHeight, el.scrollHeight);
  p.cv.style.display = '';
  if (!w || !h || (w === p.w && h === p.h && p.painted === p.o.accent)) return;
  p.w = w; p.h = h; p.painted = p.o.accent;
  const c = fit(p.cv, w, h), o = p.o, bleed = o.bleed || '', seed = hashStr(el.id || 'plate') + (o.seed || 0), r = rng(seed), m = 2;
  const acc = o.accent ? 3.5 : 0;
  if (o.kind === 'ink') {
    c.save();
    poly(c, rectPts(m - 1, m - 1, w - m + 1, h - m + 1, bleed), rng(seed + 9), 1.5, 0.2, 7); c.fillStyle = PAPER; c.fill();
    c.restore();
    poly(c, rectPts(m + 2.2, m + 2.2, w - m - 2.2, h - m - 2.2, bleed), r, 1.3, 0.2, 7); c.fillStyle = o.color || Ink.TONE; c.fill();
    Ink.grain(c, w, h, tileSpeck);
    c.save(); c.strokeStyle = PAPER; c.lineWidth = 1.1; c.setLineDash([46, 5, 20, 4, 70, 6]);
    poly(c, rectPts(m + 8, m + 8, w - m - 8, h - m - 8, bleed), r, 0.5, 0, 8); c.stroke(); c.restore();
    return;
  }
  const rp = rectPts(m, m, w - m - acc, h - m - acc, bleed);
  if (acc) { c.save(); c.translate(acc, acc); poly(c, rp, rng(seed + 1), 1.0, 0.1, 8); c.fillStyle = o.accent; c.fill(); c.restore(); }
  poly(c, rp, r, 1.0, 0.12, 8); c.fillStyle = PAPER; c.fill();
  c.save(); c.clip(); c.fillStyle = c.createPattern(tilePaper, 'repeat'); c.fillRect(0, 0, w, h); c.restore();
  if (o.band) {
    c.save(); poly(c, rp, rng(seed + 2), 1.0, 0.12, 8); c.clip(); c.translate(1.5, 1);
    poly(c, [[m + 3, m + 3], [w - m - acc - 3, m + 3], [w - m - acc - 3, o.band.h], [m + 3, o.band.h + 2]], rng(seed + 6), 1.2, 0.1, 7);
    c.fillStyle = o.band.color; c.fill(); c.restore();
  }
  c.strokeStyle = INK; c.lineWidth = o.thick || 2.8; c.lineJoin = 'miter'; poly(c, rp, rng(seed + 2), 1.0, 0.12, 8); c.stroke();
  c.lineWidth = 0.9; poly(c, rectPts(m + 6, m + 6, w - m - acc - 6, h - m - acc - 6, bleed), rng(seed + 3), 0.35, 0, 9); c.stroke();
}

const observer = window.ResizeObserver ? new ResizeObserver(() => plates.forEach(paint)) : null;

// opts: kind 'ink' | 'paper', bleed 'ltrb', seed, color (ink), accent (a second plate under paper), band {h, color}, thick
export function box(el, opts = {}) {
  if (typeof el === 'string') el = document.querySelector(el);
  if (!el) return null;
  const cv = document.createElement('canvas');
  cv.className = 'bg';
  el.insertBefore(cv, el.firstChild);
  const p = { el, cv, o: { ...opts }, w: 0, h: 0 };
  plates.push(p);
  if (observer) observer.observe(el);
  paint(p);
  return p;
}

// Change what a plate looks like (its accent or band) and paint it again.
export function restyle(p, patch) {
  if (!p) return;
  Object.assign(p.o, patch);
  p.w = 0;
  paint(p);
}

export function repaintAll() { plates.forEach((p) => { p.w = 0; paint(p); }); }

// ------------------------------------------------------------ buttons and blocks
// A paper block with a knife-cut edge, as a nine-slice picture: `fill` the paper, `plate` an offset second plate (madder, for the
// main button), `off` hatched grey for a disabled one.
function buttonImage(fill, plate, off) {
  const S = 48, cv = document.createElement('canvas');
  cv.width = S * dpr; cv.height = S * dpr;
  const c = cv.getContext('2d');
  c.scale(dpr, dpr);
  const pts = [[3, 3], [S - 8, 3], [S - 8, S - 8], [3, S - 8]];
  if (plate) { c.save(); c.translate(4, 4); poly(c, pts, rng(5), 0.9, 0.12, 6); c.fillStyle = plate; c.fill(); c.restore(); }
  poly(c, pts, rng(plate ? 9 : off ? 11 : 13), 0.9, 0.12, 6); c.fillStyle = fill; c.fill();
  c.strokeStyle = INK; c.lineWidth = 2.6; poly(c, pts, rng(7), 0.9, 0.12, 6); c.stroke();
  if (off) { c.save(); c.clip(); c.fillStyle = INK; hatch(c, [0, 0, S, S], 0.7, 5, 0.9, rng(3), { dir: 1, ragged: 0.2 }); c.restore(); }
  return `url(${cv.toDataURL()})`;
}

// The block behind a tool or a seed, exactly its size; the chosen one has a madder frame.
function blockImage(w, h, sel) {
  const cv = document.createElement('canvas');
  cv.width = w * dpr; cv.height = h * dpr;
  const c = cv.getContext('2d');
  c.scale(dpr, dpr);
  const pts = [[2, 2], [w - 2, 2], [w - 2, h - 2], [2, h - 2]];
  poly(c, pts, rng(w * 7 + (sel ? 1 : 0)), 0.8, 0.1, 6); c.fillStyle = sel ? RED : PAPER; c.fill();
  c.strokeStyle = INK; c.lineWidth = 2.6; poly(c, pts, rng(3), 0.8, 0.1, 6); c.stroke();
  if (sel) {
    const ip = [[7, 7], [w - 7, 7], [w - 7, h - 7], [7, h - 7]];
    poly(c, ip, rng(4), 0.6, 0.1, 6); c.fillStyle = PAPER; c.fill(); c.lineWidth = 1.4; poly(c, ip, rng(5), 0.6, 0.1, 6); c.stroke();
  }
  return `url(${cv.toDataURL()})`;
}

// The round madder button of the phone.
function discImage(sz) {
  const cv = document.createElement('canvas');
  cv.width = sz * dpr; cv.height = sz * dpr;
  const c = cv.getContext('2d');
  c.scale(dpr, dpr);
  const m = sz / 2, pts = ngon(m, m, m - 4, m - 4, 16, rng(31), 0.025);
  poly(c, pts, rng(32), 1.1, 0.1, 6); c.fillStyle = RED; c.fill();
  c.strokeStyle = INK; c.lineWidth = 4; poly(c, pts, rng(33), 1.1, 0.1, 6); c.stroke();
  c.strokeStyle = PAPER; c.lineWidth = 1.6; poly(c, ngon(m, m, m - 11, m - 11, 16, rng(34), 0.02), rng(35), 0.6, 0, 7); c.stroke();
  return `url(${cv.toDataURL()})`;
}

// Set the pictures the stylesheet uses (--btn-*, --blk-*, --blks-*, --disc, --sl).
export function installPieces() {
  fit(document.createElement('canvas'), 1, 1);   // reads the device pixel ratio
  const root = document.documentElement.style;
  root.setProperty('--disc', discImage(104));
  for (const [w, h] of [[56, 52], [104, 52], [50, 50]]) {
    root.setProperty(`--blk-${w}`, blockImage(w, h, false));
    root.setProperty(`--blks-${w}`, blockImage(w, h, true));
  }
  root.setProperty('--sl', String(14 * dpr));
  root.setProperty('--btn-paper', buttonImage(PAPER));
  root.setProperty('--btn-mad', buttonImage(PAPER, RED));
  root.setProperty('--btn-off', buttonImage('#b9ad90', null, true));
}
