// Each cell's ground tile, composed from the pack's blobs: its ground's fill, then the frames of the higher grounds
// beside it (each a blob's base with the blob's fill cut out, see frame()), or a water, lava or plank tile. Equal
// compositions share one tile; tiles that move (water ripples, lava) get FRAMES tiles in a row.

import { Img } from '../lib.mjs';
import { BLOB, DIRS, copy, palette, reduce, rgbAt, tile as cutTile } from './art.mjs';
import { BASE_OF } from './island.mjs';
import { G, L, SHORE, WS, fbm, h } from './model.mjs';

export const FRAMES = 4;
const FLOOR = 'TilesetFloor', WATER = 'TilesetWater', VOLC = 'TilesetVolcano';

/** The TilesetFloor blob each base ground heads. */
const BLOCK = { [L.SAND]: [0, 0], [L.PINK]: [11, 0], [L.GRASS]: [0, 7], [L.DGRASS]: [11, 7], [L.SNOWB]: [0, 14], [L.MUD]: [11, 14] };
const FILL_OF = Object.fromEntries(Object.entries(BASE_OF).map(([f, b]) => [b, +f]));
/** Water looks: their TilesetWater blob and the frames of their ripples. */
const WBLOCK = { [WS.SEA]: [0, 0], [WS.SAND]: [0, 0], [WS.GRASS]: [0, 6], [WS.ICE]: [13, 0], [WS.PURPLE]: [13, 6] };
const RIPPLE = { [WS.SEA]: 'Water Ripples/SpriteSheet16x16', [WS.SAND]: 'Water Ripples/SpriteSheet16x16', [WS.GRASS]: 'Water Ripples/SpriteSheet16x16', [WS.PURPLE]: 'Water Ripples/SpriteSheetPurple' };

const memo = new Map();
const once = (key, make) => { if (!memo.has(key)) memo.set(key, make()); return memo.get(key); };
/** A sheet's tile, the same image every time it is asked for (so equal compositions share a key). */
const tile = (name, x, y) => once(`t${name}:${x},${y}`, () => cutTile(name, x, y));

/** A ground's tile variants as [tile, weight]. */
function variants(g) {
  return once(`v${g}`, () => {
    if (g === L.ROCK) return [[tile(VOLC, 12, 0), 1]];
    const base = BLOCK[g], fillOf = BLOCK[BASE_OF[g]];
    if (fillOf) return [[tile(FLOOR, fillOf[0] + 1, fillOf[1] + 1), 150], [tile(FLOOR, fillOf[0], fillOf[1] + 4), 1], [tile(FLOOR, fillOf[0] + 1, fillOf[1] + 4), 1]];
    const plain = tile(FLOOR, base[0], base[1] + 5), own = palette([plain]), out = [[plain, 30]];
    for (const [c, r] of [[1, 5], [2, 5], [3, 5], [4, 5], [2, 4], [3, 4]]) {
      const t = tile(FLOOR, base[0] + c, base[1] + r);
      let mine = 0;
      for (let i = 0; i < 256; i++) if (t.d[i * 4 + 3] && own.has(rgbAt(t, i))) mine++;
      if (mine >= 230) out.push([t, 2]);
    }
    return out;
  });
}

const pick = (list, x, y, seed) => {
  const total = list.reduce((s, [, w]) => s + w, 0);
  let u = h(x, y, seed) * total;
  for (const [t, w] of list) if ((u -= w) < 0) return t;
  return list[0][0];
};

/** A base ground's blob tile with the blob's fill cut out: the base's edge, to lay over any lower ground. */
function frame(g, mask) {
  return once(`f${g}.${mask}`, () => {
    const [bx, by] = BLOCK[g], [c, r] = BLOB.get(mask), t = copy(tile(FLOOR, bx + c, by + r)), fill = tile(FLOOR, bx + 1, by + 1);
    const fp = fillPal(g), bp = basePal(g);
    for (let i = 0; i < 256; i++) {
      const k = rgbAt(t, i), inFill = fp.has(k), inBase = bp.has(k);
      if ((inFill && !inBase) || (inFill && inBase && rgbAt(fill, i) === k)) t.d[i * 4 + 3] = 0;
    }
    return t;
  });
}
const fillPal = (g) => once(`fp${g}`, () => palette(variants(FILL_OF[g]).map(([t]) => t)));
const basePal = (g) => once(`bp${g}`, () => palette(variants(g).map(([t]) => t)));

/** The blob tile itself (fill and base both), for a fill ground beside its own base. */
const native = (g, mask) => once(`n${g}.${mask}`, () => { const [bx, by] = BLOCK[g], [c, r] = BLOB.get(mask); return tile(FLOOR, bx + c, by + r); });

/** A water tile: the look's blob for the mask, open water varied, rippling in some cells (frame f of FRAMES). */
function water(style, mask, x, y, f) {
  const [bx, by] = WBLOCK[style];
  if (mask) return [once(`w${style}.${mask}`, () => { const [c, r] = BLOB.get(mask); return tile(WATER, bx + c, by + r); }), false];
  const u = h(x, y, 61);
  if (style !== WS.ICE && u < 0.06) return [tile(`Backgrounds/Animated/${RIPPLE[style]}.png`, f, 0), true];
  const extra = style === WS.ICE ? [] : style === WS.PURPLE ? [] : style === WS.SEA ? [2] : [1, 2, 3, 4];
  if (extra.length && u < 0.12) return [tile(WATER, 11, extra[Math.floor(h(x, y, 62) * extra.length)]), false];
  return [tile(WATER, bx + 1, by + 1), false];
}

/** Volcanic rock: one of the pack's nine cobble tiles. */
const rock = (x, y) => { const r9 = Math.floor(h(x, y, 72) * 9); return tile(VOLC, 12 + (r9 % 3), Math.floor(r9 / 3)); };

const heat = fbm(73, 12), eddy = fbm(74, 7);
const magma = [0x982639, 0xc93129, 0xee4020, 0xff681f, 0xffac27, 0xffe569];

// Repeat the flow across an 8 x 6 patch, blending opposite edges over one tile.
function seamless(sample, x, y) {
  const row = (v) => x >= 16 ? sample(x, v) : sample(x, v) * (x / 16) + sample(x + 128, v) * (1 - x / 16);
  return y >= 16 ? row(y) : row(y) * (y / 16) + row(y + 96) * (1 - y / 16);
}

function lava(mask, x, y, f) {
  x %= 8;
  y %= 6;
  return once(`lava:${mask}:${x},${y}:${f}`, () => lavaTile(mask, x, y, f));
}

function lavaTile(mask, x, y, f) {
  const [c, r] = BLOB.get(mask), shore = tile(WATER, c, r), stone = rock(x, y);
  const phase = (f + Math.floor(h(x, y, 72) * FRAMES)) % FRAMES;
  const bubbles = h(x, y, 71) < 0.24 ? tile(VOLC, phase, 8) : null;
  const out = new Img(16, 16), angle = f * 2 * Math.PI / FRAMES;
  for (let i = 0; i < 256; i++) {
    const k = rgbAt(shore, i), u = i % 16, v = i >> 4;
    let colour;
    if (k === 0xffcb8d || k === 0xffad5d) colour = rgbAt(stone, i);
    else if (k === 0x965340) colour = 0x482733;
    else if (k === 0xd78b4a) colour = 0x853028;
    else if (k === 0xffffff) colour = 0xffef86;
    else {
      const px = x * 16 + u, py = y * 16 + v;
      const flow = seamless((a, b) => eddy(a, b * 1.6), px, py);
      const t = seamless((a, b) => heat(a + 7 * flow, b * 1.7 + 4 * flow), px, py) + 0.04 * Math.sin(angle + flow * 9);
      colour = magma[t < 0.3 ? 0 : t < 0.42 ? 1 : t < 0.54 ? 2 : t < 0.64 ? 3 : t < 0.73 ? 4 : 5];
      if (bubbles && rgbAt(bubbles, i) === 0xe46d3a) colour = v < 9 ? 0xffef86 : 0xff9726;
    }
    out.set(u, v, [colour >> 16, (colour >> 8) & 255, colour & 255, 255]);
  }
  return out;
}

/** Planks over water, by which sides more planks continue (a 4-neighbour mask, bit set = planks there). */
function plank(m) {
  const n = m & 1, e = m & 2, s = m & 4, wv = m & 8;
  if ((n || s) && !(e || wv)) return tile(WATER, 3, 12 + (n && s ? 1 : n ? 2 : 0));
  if (!(n || s) && (e || wv)) return tile(WATER, e && wv ? 1 : e ? 0 : 2, 15);
  if (!(n || s || e || wv)) return tile(WATER, 3, 15);
  return tile(WATER, e && wv ? 1 : e ? 0 : 2, 12 + (n && s ? 1 : n ? 2 : 0));
}

/** A cell's layers, as images to stack: [images, moves] for each of FRAMES frames when it moves. */
export function layers(w, x, y, f = 0) {
  const i = w.i(x, y), out = [];
  let moves = false;
  if (w.lava[i]) return [[lava(blobMask(w, x, y, (j) => w.lava[j]), x, y, f)], true];
  if (w.deck[i] && !w.water[i]) return [[pick(variants(w.land[i]), x, y, 51 + w.land[i]), plank(deckMask(w, x, y))], false];
  if (w.water[i]) {
    const style = w.water[i], [t, m] = water(style, blobMask(w, x, y, (j) => w.water[j] === style || (w.water[j] && w.deck[j])), x, y, f);
    out.push(t);
    moves = m;
    if (w.deck[i]) out.push(plank(deckMask(w, x, y)));
    return [out, moves];
  }
  const g = w.land[i];
  out.push(g === L.ROCK ? rock(x, y) : pick(variants(g), x, y, 51 + g));
  const higher = new Set();
  for (const [dx, dy] of DIRS) {
    const nx = x + dx, ny = y + dy;
    if (!w.in(nx, ny)) continue;
    const j = w.i(nx, ny), t = w.water[j] || w.lava[j] ? 0 : w.land[j];
    if (t > g && BLOCK[t]) higher.add(t);
  }
  for (const t of [...higher].sort((a, b) => a - b)) {
    const mask = blobMask(w, x, y, (j) => !w.water[j] && !w.lava[j] && w.land[j] < t);
    if (!mask) continue;
    if (FILL_OF[t] === g && out.length === 1) out[0] = native(t, mask);
    else out.push(frame(t, mask));
  }
  return [out, moves];
}

/** The reduced blob mask of a cell: a bit for each neighbour that `inside` says lies outside its blob (off the map counts as inside). */
function blobMask(w, x, y, inside) {
  let m = 0;
  for (const [dx, dy, bit] of DIRS) { const nx = x + dx, ny = y + dy; if (w.in(nx, ny) && !inside(w.i(nx, ny))) m |= bit; }
  return reduce(m);
}

function deckMask(w, x, y) {
  let m = 0;
  [[0, -1, 1], [1, 0, 2], [0, 1, 4], [-1, 0, 8]].forEach(([dx, dy, b]) => { if (w.in(x + dx, y + dy) && w.deck[w.i(x + dx, y + dy)]) m |= b; });
  return m;
}

/** Every cell's tile: the atlas of distinct tiles (still ones first, then the moving ones, FRAMES each) and an index per cell. */
export function compose(w) {
  const still = new Map(), moving = new Map(), cellKey = new Array(G * G);
  const keyOf = (imgs) => imgs.map((t) => t.key ?? (t.key = `#${keyCount++}`)).join('+');
  let keyCount = 0;
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
    const [imgs, moves] = layers(w, x, y, 0);
    if (!moves) { const k = keyOf(imgs); if (!still.has(k)) still.set(k, flat(imgs)); cellKey[y * G + x] = ['s', k]; continue; }
    const frames = [imgs];
    for (let f = 1; f < FRAMES; f++) frames.push(layers(w, x, y, f)[0]);
    const k = frames.map(keyOf).join('|');
    if (!moving.has(k)) moving.set(k, frames.map(flat));
    cellKey[y * G + x] = ['m', k];
  }
  const tiles = [...still.values()], start = tiles.length, at = new Map([...still.keys()].map((k, n) => [`s${k}`, n]));
  for (const [k, fr] of moving) { at.set(`m${k}`, tiles.length); tiles.push(...fr); }
  const index = new Uint16Array(G * G);
  for (let i = 0; i < G * G; i++) index[i] = at.get(cellKey[i][0] + cellKey[i][1]);
  return { tiles, index, animStart: start };
}

function flat(imgs) {
  const t = new Img(16, 16);
  for (const im of imgs) t.draw(im, 0, 0);
  return t;
}
