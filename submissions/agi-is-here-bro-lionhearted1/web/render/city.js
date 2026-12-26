// Draws the fixed city plan (cityplan.js) in Phaser, chunk by chunk around the camera; far chunks are destroyed.
// A chunk = 16 x 16 cells (256 art px): one canvas texture for the ground, plus y-sorted sprites for every building,
// tree and prop whose ground point lies in it, with their idle effects (window lights, smoke, fans, tickers...).
import { N, G, M, CHUNK, CELL_PX, hash2 } from './cityplan.js';
import { WindowLights, swayDx, addSteam, flicker } from './ambient.js';

const CPX = CHUNK * CELL_PX, NCH = N / CHUNK;
const C = { curb: '#c0cbdc', kerb: '#8b9bb4', dash: '#e9d4d0', line: '#fdbe53', zebra: '#e9d4d0', water: '#4f749c', deep: '#3d5782', ripple: '#638bb6', foam: '#c0cbdc',
  plank: '#bd6c4a', plankHi: '#eaa56c', gap: '#763b36', ol: '#3f2631', rail: '#8b9bb4', lily: '#479f4a', lilyHi: '#84c669',
  terra: '#cf8254', terraHi: '#eaa56c', mortar: '#bd6c4a', brickEdge: '#97695a', bike: '#5a6988', tileA: '#e9d4d0', tileB: '#fec99c', grout: '#c19c94',
  ring: '#c34b35', ringOl: '#7a3123', gold: '#e38628', goldHi: '#fdbe53', red: '#e84537',
  brick: '#bd6c4a', brickLine: '#97695a', cornice: '#eaa56c' };
const TICKER = '$GPUX +12.4%   $HYPE -3.1%   $WRAP +40.0%   $AGI +99.9%   $SYNRG -7.7%   $PIVOT +0.1%   '; // parody tickers
const PATHY = new Set([G.BRICK, G.BIKE, G.TILE, G.CORE, G.PLAZA, G.PAVE]), WATERY = new Set([G.WATER, G.BRIDGE, G.RBRIDGE]), ROADISH = new Set([G.ROAD, G.RBRIDGE]), DIRTY = new Set([G.DIRT, G.FIELD]);

const pick = (plan, x, y) => plan.cores.find(c => Math.abs(x + 0.5 - c.x) <= 2 && Math.abs(y + 0.5 - c.y) <= 2);
/** Paint one cell of ground into a 2D canvas context at (px, py). */
function paintCell(ctx, src, F, plan, x, y, px, py) {
  const g = plan.g(x, y), h = hash2(x, y, 1), stamp = n => { const f = F(n); ctx.drawImage(src, f.cutX, f.cutY, 16, 16, px, py, 16, 16); };
  const rect = (c, a, b, w, hh) => { ctx.fillStyle = c; ctx.fillRect(px + a, py + b, w, hh); };
  const is = (dx, dy, k) => plan.g(x + dx, y + dy) === k;
  switch (g) {
    case G.GRASS: stamp(h % 37 === 0 ? 'grass_2' : h % 4 === 0 ? 'grass_1' : 'grass_0'); break;
    case G.FLOWERS: stamp('grass_2'); break;
    case G.PAVE: {                                   // warm sidewalk slabs with a terracotta inlay now and then
      stamp(h % 11 === 0 ? 'plaza_1' : 'plaza_0');
      if ((x * 5 + y * 3) % 7 === 0) { rect(C.terra, 6, 7, 4, 2); rect(C.terra, 7, 6, 2, 4); rect(C.terraHi, 7, 6, 1, 1); }
      break;
    }
    case G.PLAZA: stamp(h % 9 === 0 ? 'plaza_1' : 'plaza_0'); break;
    case G.STONES: stamp('stones'); break;
    case G.DIRT: case G.FIELD: {
      const n = DIRTY.has(plan.g(x, y - 1)), s = DIRTY.has(plan.g(x, y + 1)), w = DIRTY.has(plan.g(x - 1, y)), e = DIRTY.has(plan.g(x + 1, y));
      const k = (!n ? 't' : !s ? 'b' : '') + (!w ? 'l' : !e ? 'r' : ''); stamp('dirt_' + (k || 'c'));
      if (g === G.FIELD && n && s && w && e && y % 2 === 0) stamp('sprout');
      break;
    }
    case G.WATER: case G.BRIDGE: {
      rect(C.water, 0, 0, 16, 16);
      for (let k = 0; k < 2; k++) { const r = hash2(x, y, 7 + k); rect(C.ripple, r % 12, (r >> 4) % 14, 3 + (r >> 8) % 3, 1); }
      if (h % 3 === 0) rect(C.deep, (h >> 5) % 13, (h >> 9) % 13, 2, 2);
      if (g === G.WATER && h % 7 === 0) { const a = (h >> 3) % 10 + 1, b = (h >> 7) % 10 + 2; rect(C.lily, a, b, 4, 3); rect(C.lilyHi, a + 1, b, 2, 1); rect(C.water, a + 3, b + 1, 1, 1); }
      const land = (dx, dy) => !WATERY.has(plan.g(x + dx, y + dy));
      if (land(0, -1)) { rect(C.foam, 0, 0, 16, 1); rect(C.deep, 0, 1, 16, 1); }
      if (land(0, 1)) { rect(C.deep, 0, 14, 16, 1); rect(C.foam, 0, 15, 16, 1); }
      if (land(-1, 0)) { rect(C.foam, 0, 0, 1, 16); rect(C.deep, 1, 0, 1, 16); }
      if (land(1, 0)) { rect(C.deep, 14, 0, 1, 16); rect(C.foam, 15, 0, 1, 16); }
      if (g === G.BRIDGE) {                       // wooden planks across the direction of travel, rails along the water
        const ns = WATERY.has(plan.g(x - 1, y)) || WATERY.has(plan.g(x + 1, y));   // water to the sides: walking north-south
        rect(C.plank, 0, 0, 16, 16);
        for (let k = 0; k < 16; k += 4) ns ? rect(C.gap, 0, k, 16, 1) : rect(C.gap, k, 0, 1, 16);
        const wet = (dx, dy) => plan.g(x + dx, y + dy) === G.WATER;
        if (wet(-1, 0)) { rect(C.ol, 0, 0, 2, 16); rect(C.plankHi, 2, 0, 1, 16); }
        if (wet(1, 0)) { rect(C.plankHi, 13, 0, 1, 16); rect(C.ol, 14, 0, 2, 16); }
        if (wet(0, -1)) { rect(C.ol, 0, 0, 16, 2); rect(C.plankHi, 0, 2, 16, 1); }
        if (wet(0, 1)) { rect(C.plankHi, 0, 13, 16, 1); rect(C.ol, 0, 14, 16, 2); }
      }
      break;
    }
    case G.ROAD: case G.RBRIDGE: case G.LOT: {
      stamp(h % 23 === 0 ? 'asphalt_1' : 'asphalt');
      if (g !== G.LOT) {
        const edge = (dx, dy) => { const n = plan.g(x + dx, y + dy); return !ROADISH.has(n); }, wet = (dx, dy) => plan.g(x + dx, y + dy) === G.WATER;
        for (const [dx, dy, a, b, w, hh, ra, rb, rw, rh] of [[0, -1, 0, 0, 16, 1, 0, 0, 16, 2], [0, 1, 0, 15, 16, 1, 0, 14, 16, 2], [-1, 0, 0, 0, 1, 16, 0, 0, 2, 16], [1, 0, 15, 0, 1, 16, 14, 0, 2, 16]]) {
          if (wet(dx, dy)) { rect(C.rail, ra, rb, rw, rh); rect(C.ol, a, b, w, hh); } else if (edge(dx, dy)) rect(C.curb, a, b, w, hh);
        }
      }
      const m = plan.mark[y * N + x];
      if (m) {
        const gx = x * 16, gy = y * 16;
        for (let k = 0; k < 16; k++) {
          if (((gy + k) % 10) < 5) { if (m & M.DE) rect(C.dash, 15, k, 1, 1); if (m & M.DW) rect(C.dash, 0, k, 1, 1); }
          if (((gx + k) % 10) < 5) { if (m & M.DS) rect(C.dash, k, 15, 1, 1); if (m & M.DN) rect(C.dash, k, 0, 1, 1); }
        }
        if (m & M.YE) rect(C.line, 15, 0, 1, 16); if (m & M.YW) rect(C.line, 0, 0, 1, 16);
        if (m & M.YS) rect(C.line, 0, 15, 16, 1); if (m & M.YN) rect(C.line, 0, 0, 16, 1);
        if (m & M.XH) for (let k = 1; k < 16; k += 4) rect(C.zebra, 0, k, 16, 2);
        if (m & M.XV) for (let k = 1; k < 16; k += 4) rect(C.zebra, k, 0, 2, 16);
        if (m & M.BAY) { rect(C.line, 0, 0, 16, 2); for (let k = (gx % 6); k < 16; k += 6) rect(C.line, k, 3, 2, 2); }
      }
      break;
    }
    case G.MEDIAN: {                                 // planted median / traffic island with a raised kerb
      stamp(h % 3 ? 'grass_0' : 'grass_1');
      const road = (dx, dy) => ROADISH.has(plan.g(x + dx, y + dy));
      if (road(0, -1)) { rect(C.curb, 0, 0, 16, 2); rect(C.kerb, 0, 2, 16, 1); }
      if (road(0, 1)) { rect(C.kerb, 0, 13, 16, 1); rect(C.curb, 0, 14, 16, 2); }
      if (road(-1, 0)) { rect(C.curb, 0, 0, 2, 16); rect(C.kerb, 2, 0, 1, 16); }
      if (road(1, 0)) { rect(C.kerb, 13, 0, 1, 16); rect(C.curb, 14, 0, 2, 16); }
      break;
    }
    case G.BRICK: {                                  // terracotta brick path, running bond
      rect(C.terra, 0, 0, 16, 16);
      for (let r = 0; r < 4; r++) {
        rect(C.mortar, 0, r * 4 + 3, 16, 1);
        for (let j = ((r + y * 4) % 2) * 4; j < 16; j += 8) rect(C.mortar, j, r * 4, 1, 3);
        if (hash2(x, y * 4 + r, 4) % 3 === 0) rect(C.terraHi, (h >> r) % 12 + 1, r * 4, 3, 1);
      }
      const off = (dx, dy) => !PATHY.has(plan.g(x + dx, y + dy));
      if (off(0, -1)) rect(C.brickEdge, 0, 0, 16, 1); if (off(0, 1)) rect(C.brickEdge, 0, 15, 16, 1);
      if (off(-1, 0)) rect(C.brickEdge, 0, 0, 1, 16); if (off(1, 0)) rect(C.brickEdge, 15, 0, 1, 16);
      break;
    }
    case G.BIKE: {                                   // painted bike lane with a little bike every few cells
      rect(C.bike, 0, 0, 16, 16);
      const vert = is(0, -1, G.BIKE) || is(0, 1, G.BIKE);
      for (let k = 0; k < 16; k += 4) vert ? (is(-1, 0, G.BIKE) || rect(C.zebra, 0, k, 1, 2), is(1, 0, G.BIKE) || rect(C.zebra, 15, k, 1, 2))
        : (is(0, -1, G.BIKE) || rect(C.zebra, k, 0, 2, 1), is(0, 1, G.BIKE) || rect(C.zebra, k, 15, 2, 1));
      if ((vert ? y : x) % 6 === 0) {
        for (const [a, b] of [[3, 8], [9, 8]]) { rect(C.zebra, a, b, 4, 1); rect(C.zebra, a, b + 3, 4, 1); rect(C.zebra, a - 1, b + 1, 1, 2); rect(C.zebra, a + 4, b + 1, 1, 2); }
        rect(C.zebra, 6, 6, 1, 3); rect(C.zebra, 7, 6, 4, 1); rect(C.zebra, 10, 6, 1, 2);
      }
      break;
    }
    case G.TILE: case G.CORE: {                      // venue plaza: warm checker tiles, the Demo Day medallion, duel rings
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) rect((x * 2 + i + y * 2 + j) % 2 ? C.tileA : C.tileB, i * 8, j * 8, 8, 8);
      rect(C.grout, 0, 0, 16, 1); rect(C.grout, 0, 0, 1, 16);
      const edge = (dx, dy) => { const n = plan.g(x + dx, y + dy); return n !== G.TILE && n !== G.CORE; };
      if (edge(0, -1)) rect(C.brickEdge, 0, 0, 16, 1); if (edge(0, 1)) rect(C.brickEdge, 0, 15, 16, 1);
      if (edge(-1, 0)) rect(C.brickEdge, 0, 0, 1, 16); if (edge(1, 0)) rect(C.brickEdge, 15, 0, 1, 16);
      const core = pick(plan, x, y);
      if (core) medallion(ctx, px, py, x * 16 - core.x * 16, y * 16 - core.y * 16);
      for (const r of plan.rings) {
        if (Math.abs(r.x - x * 16 - 8) > r.r + 9 || Math.abs(r.y - y * 16 - 8) > r.r + 9) continue;
        for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) {
          const d = Math.hypot(x * 16 + i + 0.5 - r.x, y * 16 + j + 0.5 - r.y);
          if (d > r.r - 3 && d <= r.r) rect(d > r.r - 1 ? C.ringOl : C.ring, i, j, 1, 1); else if (d > r.r - 8 && d <= r.r - 6 && ((i + j) & 3) === 0) rect(C.ring, i, j, 1, 1);
        }
      }
      break;
    }
    case G.ROOF: grounds(ctx, plan, x, y, px, py, rect, stamp, h); break;
    default: stamp('grass_0');
  }
}
/** The Demo Day spot: a round terracotta and gold medallion with a compass star (dx, dy: pixel offset of the cell from its centre). */
function medallion(ctx, px, py, dx, dy) {
  for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) {
    const X = dx + i + 0.5, Y = dy + j + 0.5, d = Math.hypot(X, Y), ax = Math.abs(X), ay = Math.abs(Y); let c = null;
    if (d > 31) continue;
    if (d > 29) c = C.ol; else if (d > 26) c = C.terra; else if (d > 25) c = C.gold;
    else if (ax + ay * 4 < 22 || ay + ax * 4 < 22) c = ax < 1.5 || ay < 1.5 ? C.goldHi : C.gold;
    else if (ax + ay < 12) c = C.terraHi; else if (d > 19 && d <= 21) c = C.terra; else c = C.tileA;
    if (d < 4) c = C.red;
    ctx.fillStyle = c; ctx.fillRect(px + i, py + j, 1, 1);
  }
}
/** Campus footprint cells: one ground-level lawn (every campus building stands on it) behind a low brick wall with an
 *  iron railing; the closed gate sits mid-south. The whole footprint stays blocked (the server's city.txt), so the wall
 *  shows where the grounds start without a raised deck or a second storey. */
function grounds(ctx, plan, x, y, px, py, rect, stamp, h) {
  const R = (dx, dy) => plan.g(x + dx, y + dy) === G.ROOF, D = (dx, dy) => plan.doors.has((y + dy) * N + x + dx);
  stamp(h % 37 === 0 ? 'grass_2' : h % 4 === 0 ? 'grass_1' : 'grass_0');
  if (!R(-1, 0)) { rect(C.ol, 0, 0, 1, 16); rect(C.cornice, 1, 0, 2, 16); rect(C.brickLine, 3, 0, 1, 16); }
  if (!R(1, 0)) { rect(C.brickLine, 12, 0, 1, 16); rect(C.cornice, 13, 0, 2, 16); rect(C.ol, 15, 0, 1, 16); }
  if (!R(0, -1)) { rect(C.ol, 0, 0, 16, 1); rect(C.cornice, 0, 1, 16, 2); rect(C.brickLine, 0, 3, 16, 1); }
  if (R(0, 1)) return;
  if (D(0, 0)) {                                     // the gate: iron bars with gold tips between two brick pillars
    for (let k = 1; k < 16; k += 3) { rect(C.ol, k, 1, 1, 14); rect(C.goldHi, k, 0, 1, 1); }
    rect(C.ol, 0, 2, 16, 1); rect(C.ol, 0, 9, 16, 1); rect(C.ol, 0, 15, 16, 1);
    const pillar = a => { rect(C.ol, a, 0, 5, 16); rect(C.brick, a + 1, 2, 3, 13); rect(C.brickLine, a + 1, 6, 3, 1); rect(C.brickLine, a + 1, 10, 3, 1); rect(C.cornice, a + 1, 1, 3, 1); };
    if (!D(-1, 0)) pillar(0); if (!D(1, 0)) pillar(11);
    return;
  }
  rect(C.ol, 0, 3, 16, 1);                           // railing: top rail and posts, then the low wall under it
  for (let k = (x & 1) * 2 + 1; k < 16; k += 4) { rect(C.ol, k, 3, 1, 5); rect(C.goldHi, k, 2, 1, 1); }
  rect(C.ol, 0, 8, 16, 1); rect(C.cornice, 0, 9, 16, 2);
  rect(C.brick, 0, 11, 16, 4); rect(C.brickLine, 0, 13, 16, 1);
  for (let k = (x & 1) * 4 + 2; k < 16; k += 8) { rect(C.brickLine, k, 11, 1, 2); rect(C.brickLine, (k + 4) % 16, 14, 1, 1); }
  rect(C.ol, 0, 15, 16, 1);
  if (!R(-1, 0)) rect(C.ol, 0, 3, 1, 13); if (!R(1, 0)) rect(C.ol, 15, 3, 1, 13);
}

/** Per-building idle effects drawn with one small Graphics each (only for buildings that have them). */
const FX = {
  laptop(g, o, t) { const x = (o.w >> 1) * 16 + 4, y = (o.h - 1) * 16 + 8; g.fillStyle(0x6b4428).fillRect(x - 1, y + 4, 10, 2);
    g.fillStyle(0x76e4ff, 0.6 + 0.4 * flicker(t, o.x)).fillRect(x + 2, y, 5, 3); g.fillStyle(0xfdbe53, Math.sin(t * 3 + o.y) > 0.9 ? 0.4 : 1).fillRect(x + 7, y - 6, 1, 1); },
  wifi(g, o, t) { if (Math.floor(t * 1.2 + o.x) % 3 === 0) return; const x = 6, y = 4;
    g.fillStyle(0x76e4ff).fillRect(x + 2, y + 4, 1, 1).fillRect(x + 1, y + 2, 3, 1).fillRect(x, y, 5, 1); },
  ticker(g, o, t) {                     // the Hype Exchange's giant ticker board on the roof front (text scrolls on top)
    const x0 = 6, x1 = o.w * 16 - 6, y0 = 31, y1 = 45; g.fillStyle(0x262b44).fillRect(x0, y0, x1 - x0, y1 - y0);
    g.fillStyle(0x3f2631).fillRect(x0 - 1, y0 - 1, x1 - x0 + 2, 1).fillRect(x0 - 1, y1, x1 - x0 + 2, 1).fillRect(x0 - 1, y0, 1, y1 - y0).fillRect(x1, y0, 1, y1 - y0);
    if (Math.floor(t * 2) % 2) g.fillStyle(0xe84537).fillRect(x1 - 4, y0 + 2, 2, 2);   // LIVE dot
  },
  fans(g, o, t) {
    const n = Math.max(2, o.w >> 2);
    for (let i = 0; i < n; i++) {
      const cx = Math.round((i + 0.5) * o.w * 16 / n), cy = 14, a = t * 8 + i;
      g.fillStyle(0x3f2631).fillCircle(cx, cy, 5); g.fillStyle(0x8b9bb4).fillCircle(cx, cy, 4);
      g.lineStyle(1, 0x3f2631).lineBetween(cx - Math.cos(a) * 3, cy - Math.sin(a) * 3, cx + Math.cos(a) * 3, cy + Math.sin(a) * 3);
    }
  },
  leds(g, o, t) { for (let i = 0; i < 6; i++) if (hash2(i, Math.floor(t * 4 + i), o.x) % 3) g.fillStyle(i % 3 ? 0x84c669 : 0x00c6f4).fillRect(6 + i * 3, (o.h - 1) * 16 + 4, 1, 1); },
  fan(g, o, t) { const a = t * 9 + o.x; g.lineStyle(1, 0x3f2631).lineBetween(16 - Math.cos(a) * 5, 12 - Math.sin(a) * 3, 16 + Math.cos(a) * 5, 12 + Math.sin(a) * 3); },
};

class Chunk {
  constructor(r, cx, cy) {
    const sc = r.scene, plan = r.plan; this.r = r; this.cx = cx; this.cy = cy; this.items = []; this.groups = []; this.sway = []; this.lights = []; this.anim = []; this.tickers = [];
    this.key = `ground_${cx}_${cy}`;
    const tex = sc.textures.createCanvas(this.key, CPX, CPX), ctx = tex.getContext(); ctx.imageSmoothingEnabled = false;
    const src = sc.textures.get('atlas').getSourceImage(), F = n => sc.textures.getFrame('atlas', n);
    for (let y = 0; y < CHUNK; y++) for (let x = 0; x < CHUNK; x++) paintCell(ctx, src, F, plan, cx * CHUNK + x, cy * CHUNK + y, x * 16, y * 16);
    tex.refresh(); this.items.push(sc.add.image(cx * CPX, cy * CPX, this.key).setOrigin(0).setDepth(-1e6));
    for (const o of plan.chunks.get(cx + ',' + cy) || []) this.addObject(o);
    this.flagsG = null; this.stringsG = null;
    const inChunk = (x, y) => Math.floor(x / CHUNK) === cx && Math.floor(y / CHUNK) === cy;
    this.flags = plan.flags.filter(([x, y]) => inChunk(x, y)); this.strings = plan.strings.filter(([x, y]) => inChunk(x, y));
    if (this.flags.length) this.flagsG = this.track(sc.add.graphics());
    if (this.strings.length) this.stringsG = this.track(sc.add.graphics().setDepth(5e4));
  }
  track(go) { this.items.push(go); return go; }
  addObject(o) {
    const sc = this.r.scene, s = this.r.cat[o.n], bx = (o.x + o.w / 2) * 16, by = (o.y + o.h) * 16, left = o.x * 16, top = o.y * 16, grp = { o, parts: [], hidden: false };
    const D = by - 1;                    // sort one pixel above the ground line: someone on the doorstep stands in front
    const part = go => { grp.parts.push(go); this.items.push(go); return go; };
    if (s.kind === 'building') part(sc.add.rectangle(left + o.w * 16, top + 7, 5, o.h * 16 - 7, 0x1e1432, 0.16).setOrigin(0).setDepth(D - 0.6));
    else part(sc.add.image(bx + 1, by - 1, 'shadow').setScale(Math.max(0.8, o.w * 16 / 14), 1).setAlpha(0.25).setDepth(D - 0.6));
    if (s.sway) {                        // trunk stays, crown sways (two sub-frames made by addSwayFrames)
      part(sc.add.image(bx, by, 'atlas', o.n + '#low').setOrigin(0.5, 1).setDepth(D));
      const crown = part(sc.add.image(bx, by - (o.h * 16 - s.sway), 'atlas', o.n + '#top').setOrigin(0.5, 1).setDepth(D + 0.01));
      this.sway.push({ s: crown, x: bx, cx: o.x, cy: o.y });
    } else part(sc.add.image(bx, by, 'atlas', o.n).setOrigin(0.5, 1).setDepth(D));
    if (s.lights) { const l = new WindowLights(sc, left, top, s.lights, o.x, o.y, D + 0.1); part(l.g); this.lights.push(l); }
    if (s.smoke) part(addSteam(sc, left + s.smoke[0], top + s.smoke[1], D + 0.2));
    for (const f of s.fx || []) {
      if (f === 'steam') part(addSteam(sc, left + o.w * 8, top + 6, D + 0.2, 0xffffff));
      else if (f === 'fountain') part(sc.add.particles(bx, top + 14, 'puff', { lifespan: 900, frequency: 60, speedY: { min: -26, max: -18 }, speedX: { min: -7, max: 7 },
        gravityY: 46, alpha: { start: 0.9, end: 0.2 }, tint: [0xc0cbdc, 0x76e4ff, 0xffffff] }).setDepth(D + 0.2));
      else if (FX[f]) { const g = part(sc.add.graphics({ x: left, y: top }).setDepth(D + 0.15)); this.anim.push({ g, o, fn: FX[f] }); }
      if (f === 'ticker') {               // scrolling quotes in the pixel font, clipped to the board
        const txt = part(sc.add.dynamicBitmapText(left + 7, top + 34, 'mini', TICKER + TICKER).setSize(o.w * 16 - 16, 10).setDepth(D + 0.2));
        this.tickers.push(txt);
      }
    }
    grp.main = grp.parts.filter(p => p.type === 'Image' && p.texture.key === 'atlas'); grp.fade = 1;
    this.groups.push(grp);
    if (this.r.hide && this.r.hide(o)) { grp.hidden = true; for (const p of grp.parts) p.type === 'ParticleEmitter' ? p.setVisible(false) : p.setAlpha(0); }
  }
  applyHide(fn, tween) {
    for (const grp of this.groups) {
      const h = !!(fn && fn(grp.o)); if (h === grp.hidden) continue; grp.hidden = h;
      for (const p of grp.parts) {
        if (p.type === 'ParticleEmitter') { p.setVisible(!h); continue; }
        const to = h ? 0 : (p.type === 'Rectangle' ? 0.16 : p.texture?.key === 'shadow' ? 0.25 : 1);
        if (tween) this.r.scene.tweens.add({ targets: p, alpha: to, duration: 450, delay: h ? 0 : 250 }); else p.setAlpha(to);
      }
    }
  }
  update(t, focus) {
    if (focus) for (const grp of this.groups) {        // see-through: fade a building while you stand behind it
      const o = grp.o; if (grp.hidden || o.h * 16 < 14) continue;      // buildings, trees, lamps, trucks...: anything you can walk behind
      const behind = focus.x > o.x * 16 + 1 && focus.x < (o.x + o.w) * 16 - 1 && focus.y > o.y * 16 + 4 && focus.y < (o.y + o.h) * 16 - 1;
      const to = behind ? (o.k === 'building' ? 0.45 : 0.5) : 1; if (grp.fade === to) continue;
      grp.fade += Math.sign(to - grp.fade) * Math.min(Math.abs(to - grp.fade), 0.08); for (const p of grp.main) p.setAlpha(grp.fade);
    }
    for (const w of this.sway) w.s.x = w.x + swayDx(t, w.cx, w.cy);
    for (const l of this.lights) l.update(t);
    for (const a of this.anim) { a.g.clear(); a.fn(a.g, a.o, t); }
    for (const k of this.tickers) { const w = k.getTextBounds().local.width / 2; k.scrollX = Math.floor((t * 18) % w); }
    if (this.flagsG) { const g = this.flagsG.clear();
      for (const [x, y] of this.flags) { const px = x * 16 + 8, py = y * 16 + 14; g.setDepth(py);
        g.fillStyle(0x3f2631).fillRect(px, py - 30, 1, 30); const cols = [0xe84537, 0x009adc, 0xfdbe53, 0x479f4a], c = cols[(x >> 2) % 4];
        for (let i = 0; i < 9; i++) g.fillStyle(c).fillRect(px + 1 + i, py - 29 + Math.round(Math.sin(t * 4 + i * 0.7 + x) * 1.2), 1, 6); } }
    if (this.stringsG) { const g = this.stringsG.clear();
      for (const [x0, y0, x1, y1] of this.strings) {
        const ax = x0 * 16 + 8, ay = (y0 - 1) * 16 + 3, bx = x1 * 16 + 8, by = (y1 - 1) * 16 + 3, n = Math.max(4, Math.round(Math.hypot(bx - ax, by - ay) / 5));
        for (let i = 0; i <= n; i++) { const k = i / n, sag = Math.sin(k * Math.PI) * 6, x = Math.round(ax + (bx - ax) * k), y = Math.round(ay + (by - ay) * k + sag);
          g.fillStyle(0x3f2631, 0.7).fillRect(x, y, 1, 1);
          if (i % 2 === 0 && i > 0 && i < n) { const on = hash2(i, Math.floor(t * 2 + i), x0) % 5; g.fillStyle([0xfdbe53, 0xff706d, 0x76e4ff, 0xfdbe53, 0x84c669][on], 1).fillRect(x, y + 1, 1, 1); } }
      } }
  }
  destroy() { for (const i of this.items) i.destroy(); this.r.scene.textures.remove(this.key); }
}

export class CityRenderer {
  constructor(scene, plan) { this.scene = scene; this.plan = plan; this.cat = plan.cat; this.live = new Map(); this.hide = null; }
  /** Keep the chunks that touch the camera view plus one chunk of margin (tall sprites, wide halls). */
  update(view, t) {
    const x0 = Math.max(0, Math.floor(view.x / CPX) - 1), x1 = Math.min(NCH - 1, Math.floor(view.right / CPX) + 1);
    const y0 = Math.max(0, Math.floor(view.y / CPX) - 1), y1 = Math.min(NCH - 1, Math.floor(view.bottom / CPX) + 1);
    const want = [], mx = view.centerX / CPX - 0.5, my = view.centerY / CPX - 0.5;
    for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) if (!this.live.has(cx + ',' + cy)) want.push([(cx - mx) ** 2 + (cy - my) ** 2, cx, cy]);
    want.sort((a, b) => a[0] - b[0]);                     // nearest first, within a time budget (no hitch when teleporting)
    const t0 = performance.now();
    for (const [, cx, cy] of want) { this.live.set(cx + ',' + cy, new Chunk(this, cx, cy)); if (performance.now() - t0 > 8) break; }
    for (const [k, c] of this.live) {
      if (c.cx < x0 - 1 || c.cx > x1 + 1 || c.cy < y0 - 1 || c.cy > y1 + 1) { c.destroy(); this.live.delete(k); } else c.update(t, this.focus);
    }
  }
  /** Where your own character stands (art px), so buildings you are behind turn see-through. */
  setFocus(x, y) { this.focus = x == null ? null : { x, y }; }
  /** fn(object) -> true hides it (Demo Day ground); objects fade out/in. */
  setHide(fn) { this.hide = fn; for (const c of this.live.values()) c.applyHide(fn, true); }
}
