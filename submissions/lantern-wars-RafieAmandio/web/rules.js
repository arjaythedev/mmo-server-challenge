// Lantern Wars shared rules: everything the client and the server must compute the same way.
// The server ports this file exactly (see ../docs/EXTENSIONS.md, "Shared rules"). Runs in the
// browser and in Node (gen-terrain.mjs writes ../terrain.txt from buildMap()).
//
//   hash / u01        integer hash, u32 wrapping math (Rust: u32 wrapping_mul, >>)
//   buildMap()        tiles, braziers, props; tile = one 25-unit terrain cell, 400 x 400
//   hollowPos()       every Hollow's position at a tick, from the seed and the hotspot path
//   hollowReach()     how close a Hollow must be to catch a player
//   judge()           the beat: perfect / good / miss
//   points()          catch score
//   HotspotPath       the core hotspot path (docs/CORE.md), terrain-aware

export const SEED = 0x4c414e54; // "LANT": the map seed; fixed, the map never changes
export const N = 400, CELL = 25, WORLD = 10000;
export const BANK_R = 55; // a brazier's stone plaza reaches about 53 units
export const G = 16, GN = 25; // brazier grid: one brazier per 16 x 16 tiles (400 units), 25 x 25 of them

// ------------------------------------------------------------------ hash
export function mix(x) {
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}
// a, b, c are i32 (reinterpreted as u32). Result u32.
export function hash(a, b, c) { return mix((a | 0) ^ mix((b | 0) ^ mix((c | 0) ^ SEED))); }
export function u01(a, b, c) { return hash(a, b, c) / 4294967296; }

// ------------------------------------------------------------------ map
export const K = { GRASS: 0, ROAD: 1, PLAZA: 2, WATER: 3, BRIDGE: 4, RUIN: 5, GRAVE: 6, MIST: 7, MEADOW: 8, RUNE: 9 };
export const F = { FOREST: 0, VILLAGE: 1, RUINS: 2, GRAVEYARD: 3, LAKE: 4, MIST: 5, MEADOW: 6 };
export const P = { NONE: 0, BRAZIER: 1, COTTAGE: 2, OAK: 3, PINE: 4, DEADTREE: 5, GRAVE: 6, PILLAR: 7, WALL: 8, GIANT_TREE: 9, BELL_TOWER: 10, HOUSE: 11, INN: 12, CHAPEL: 13, GRAVEYARD: 14, ARCH: 15, FEST_BRAZIER: 16, STALL: 17, LANTERN_POST: 18, BANNER: 19, WELL: 20 };
// buildings take up ground: their footprint cells are solid (terrain.txt '0'). 2 x 2 ones grow back and left
// from the anchor cell (i, j): (i, j), (i-1, j), (i, j-1), (i-1, j-1). The arch is walked through.
export const FOOT = { [P.COTTAGE]: 1, [P.HOUSE]: 2, [P.INN]: 2, [P.CHAPEL]: 2, [P.GRAVEYARD]: 1, [P.GIANT_TREE]: 2, [P.BELL_TOWER]: 2 };
export const FEATURE_NAME = ['Forest', 'Village', 'Ruins', 'Graveyard', 'Mirror lake', 'Mist field', 'Meadow'];

// brazier site of grid cell (gx, gy): a tile 4..11 inside its 16 x 16 cell
export function siteTile(gx, gy) {
  return [gx * G + 4 + Math.floor(u01(gx, gy, 1) * 8), gy * G + 4 + Math.floor(u01(gx, gy, 2) * 8)];
}
// brazier in world units (tile centre)
export function brazier(gx, gy) { const [i, j] = siteTile(gx, gy); return [(i + 0.5) * CELL, (j + 0.5) * CELL]; }
// the brazier nearest to (x, y): only the 3 x 3 grid cells around it can hold it
export function nearestBrazier(x, y) {
  const gx = Math.floor(x / (G * CELL)), gy = Math.floor(y / (G * CELL));
  let best = null, bd = Infinity;
  for (let a = gx - 1; a <= gx + 1; a++) for (let b = gy - 1; b <= gy + 1; b++) {
    if (a < 0 || b < 0 || a >= GN || b >= GN) continue;
    const [bx, by] = brazier(a, b), d = Math.hypot(bx - x, by - y);
    if (d < bd) { bd = d; best = [bx, by, d]; }
  }
  // the festival brazier on the centre of each of the nine squares counts as a brazier too
  for (const q of SQUARES) { const d = Math.hypot(q.x - x, q.y - y); if (d < bd) { bd = d; best = [q.x, q.y, d]; } }
  return best;
}

export function feature(gx, gy) {
  const r = u01(gx, gy, 3);
  return r < 0.22 ? F.VILLAGE : r < 0.34 ? F.RUINS : r < 0.46 ? F.GRAVEYARD : r < 0.60 ? F.LAKE : r < 0.72 ? F.MIST : r < 0.82 ? F.MEADOW : F.FOREST;
}
// 1 = giant dead tree, 2 = bell tower (about 1 in 12 cells each), 0 = none
export function landmark(gx, gy) { const r = u01(gx, gy, 4); return r < 0.08 ? 1 : r < 0.16 ? 2 : 0; }


// ------------------------------------------------------------------ the nine festival squares
// The hotspot lands only on 9 plots of 4 x 4 cells (terrain '3'), centred on x, y in {1500, 4500, 7500}: one
// 3,000-unit jump apart, so the crowd runs straight along x or y. Each plot is the middle of a 12 x 12 cell paved
// square with its own name and look. Nothing blocks on a square, in the 3 cells round it, or in a LANE: every cell
// within 450 units of the lines x or y = 1500, 4500, 7500. Villages, woods and water live in the blocks between lanes.
export const PLAZAS = { size: 300, hot: 100, clear: 75, lane: 450, lines: [1500, 4500, 7500] };
// one per plot, row by row. tall = the landmark on its far corner (walk-over art, like everything on a square)
export const SQUARES = [
  { name: 'Old Bell Square', look: 'bell', tall: P.BELL_TOWER },
  { name: 'Lantern Market', look: 'market' },
  { name: 'Gravesong Yard', look: 'graves', tall: P.GRAVEYARD },
  { name: 'Crooked Tree Court', look: 'tree', tall: P.GIANT_TREE },
  { name: 'Spirit Crown', look: 'crown' },
  { name: 'Ember Chapel', look: 'chapel', tall: P.CHAPEL },
  { name: 'Three Wells', look: 'wells' },
  { name: 'Archway Fair', look: 'arches' },
  { name: 'Mothlight Stones', look: 'stones' },
].map((s, n) => ({ ...s, n, x: PLAZAS.lines[n % 3], y: PLAZAS.lines[Math.floor(n / 3)] }));
// the square whose paving (or its edge) holds (x, y), or null
export const squareAt = (x, y, r = 300) => SQUARES.find(s => Math.abs(s.x - x) <= r && Math.abs(s.y - y) <= r) || null;
const clampI = (v, a, b) => v < a ? a : v > b ? b : v;
// a square's paving and decoration, in tiles from its top corner (S x S)
export function squareLayout(s, S) {
  const c = S / 2, deco = [[c - 1, c - 1, P.FEST_BRAZIER]], posts = [], rune = [], L = s.look; // the brazier is drawn on the centre corner (the bank point)
  const tile = (r, a) => [clampI(Math.floor(c + Math.cos(a) * r), 0, S - 1), clampI(Math.floor(c + Math.sin(a) * r), 0, S - 1)];
  const ring = (r, m, t, ph = 0) => { for (let k = 0; k < m; k++) { const [i, j] = tile(r, ph + k / m * Math.PI * 2); deco.push([i, j, t]); if (t === P.LANTERN_POST) posts.push([i, j]); } };
  const H = Math.PI / 4, runes = (a, b) => { for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) { const d = Math.hypot(i + 0.5 - c, j + 0.5 - c); if (d >= a && d < b) rune.push([i, j]); } };
  if (s.tall) deco.push([1, 1, s.tall]);
  if (L === 'bell') { ring(5.5, 8, P.LANTERN_POST, H / 2); ring(4.2, 3, P.STALL, 0.4); ring(4.6, 4, P.BANNER, H); runes(1.6, 2.6); }
  if (L === 'market') { ring(5.6, 10, P.LANTERN_POST, 0.2); ring(4.4, 10, P.STALL, 0.5); ring(3, 2, P.BANNER, H); }
  if (L === 'graves') { ring(5.4, 4, P.LANTERN_POST, H); ring(4.4, 11, P.GRAVE, 0.2); ring(5.4, 4, P.DEADTREE, 0.3); }
  if (L === 'tree') { ring(5.5, 6, P.LANTERN_POST, 0.3); ring(4.4, 4, P.DEADTREE, 0.9); ring(3.6, 2, P.WELL, 2.2); }
  if (L === 'crown') { ring(5.6, 12, P.LANTERN_POST, H / 3); ring(4.6, 8, P.BANNER, H / 2); runes(1.6, 2.6); runes(3.9, 4.7); }
  if (L === 'chapel') { ring(5.4, 5, P.LANTERN_POST, 0.7); ring(4.5, 8, P.PILLAR, 0.2); ring(3.4, 2, P.BANNER, 0.9); }
  if (L === 'wells') { ring(3.8, 3, P.WELL, 0.5); ring(5.5, 7, P.LANTERN_POST, 0.2); ring(4.8, 2, P.STALL, 1.4); }
  if (L === 'arches') { deco.push([c - 1, 1, P.ARCH], [c - 1, S - 1, P.ARCH], [1, c, P.ARCH], [S - 1, c, P.ARCH]); ring(5.6, 4, P.LANTERN_POST, H); ring(4, 6, P.STALL, 0.3); }
  if (L === 'stones') { ring(5, 12, P.PILLAR, 0.1); ring(5.6, 3, P.LANTERN_POST, 0.9); runes(3, 3.9); }
  const seen = new Set();
  return { rune, posts, extra: L === 'market' || L === 'crown', deco: deco.filter(([i, j]) => { const k = i * S + j; if (seen.has(k)) return false; seen.add(k); return true; }) };
}
// paving by look: mostly stone, broken up by the square's own ground
const PAVE = { graves: [K.GRAVE, 0.55], tree: [K.MEADOW, 0.35], chapel: [K.RUIN, 0.65], wells: [K.MEADOW, 0.5], stones: [K.MIST, 0.6] };
// village blocks round a brazier: [di, dj, building] by corner; houses share walls so nothing blocked stands alone
const VILLAGE = [
  [[-3, -3, P.INN], [-5, -3, P.HOUSE], [-3, -5, P.COTTAGE]], [[4, -3, P.HOUSE], [6, -3, P.HOUSE], [4, -5, P.COTTAGE]],
  [[-3, 4, P.HOUSE], [-5, 4, P.HOUSE], [-3, 5, P.COTTAGE]], [[4, 4, P.HOUSE], [6, 4, P.INN], [4, 5, P.COTTAGE]],
];
const riverA = x => 120 + 28 * Math.sin(x / 37) + 8 * Math.sin(x / 11); // y of river A at tile x: stays between the lanes
const riverB = y => 240 + 28 * Math.sin(y / 41) + 8 * Math.sin(y / 13); // x of river B at tile y
export function buildMap() {
  const kind = new Uint8Array(N * N), solid = new Uint8Array(N * N), prop = new Uint8Array(N * N), feat = new Uint8Array(GN * GN), mark = new Uint8Array(GN * GN);
  const at = (i, j) => j * N + i, inside = (i, j) => i >= 0 && j >= 0 && i < N && j < N;
  const sites = [];
  for (let gy = 0; gy < GN; gy++) for (let gx = 0; gx < GN; gx++) {
    feat[gy * GN + gx] = feature(gx, gy); mark[gy * GN + gx] = landmark(gx, gy);
    sites.push(siteTile(gx, gy));
  }
  const siteOf = (gx, gy) => sites[gy * GN + gx];

  // zones: 3 = hotspot plot, 2 = the paving round it, 1 = lane or clear band (never blocked), 0 = the blocks between lanes
  const zone = new Uint8Array(N * N), S = PLAZAS.size / CELL, HS = PLAZAS.hot / CELL, band = PLAZAS.clear / CELL;
  const lineD = i => Math.min(...PLAZAS.lines.map(l => Math.abs((i + 0.5) * CELL - l))); // units from the nearest lane line
  const LD = Float32Array.from({ length: N }, (_, i) => lineD(i)), laneD = (i, j) => Math.min(LD[i], LD[j]);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) if (laneD(i, j) < PLAZAS.lane) zone[at(i, j)] = 1;
  const box = (s, n, v) => { const x0 = s.x / CELL - n / 2, y0 = s.y / CELL - n / 2; for (let j = y0; j < y0 + n; j++) for (let i = x0; i < x0 + n; i++) zone[at(i, j)] = Math.max(zone[at(i, j)], v); };
  for (const s of SQUARES) { box(s, S + 2 * band, 1); box(s, S, 2); box(s, HS, 3); }
  const land = (i, j) => inside(i, j) && zone[at(i, j)] === 0;

  // ground: soft-edged patches round each brazier, by feature
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const gx = Math.floor(i / G), gy = Math.floor(j / G), f = feat[gy * GN + gx], [si, sj] = siteOf(gx, gy), r = u01(i, j, 10);
    const d = Math.hypot(i - si, j - sj) + 1.5 * Math.sin(i * 0.9 + j * 0.4) + r;
    kind[at(i, j)] = f === F.RUINS && d < 7 && r < 0.55 ? K.RUIN : f === F.GRAVEYARD && d < 8 && r < 0.7 ? K.GRAVE : f === F.MIST && d < 9 ? K.MIST
      : r < (f === F.MEADOW ? 0.4 : zone[at(i, j)] ? 0.16 : 0.03) ? K.MEADOW : K.GRASS;
  }
  // water stays in the blocks; where a river or lake meets a lane it sinks into the mist and comes up on the far side
  const wet = (i, j) => { if (inside(i, j)) kind[at(i, j)] = land(i, j) ? K.WATER : K.MIST; };
  for (let gy = 0; gy < GN; gy++) for (let gx = 0; gx < GN; gx++) {
    if (feat[gy * GN + gx] !== F.LAKE) continue; // a mirror lake beside the brazier, never within 3 tiles of it
    const [si, sj] = siteOf(gx, gy), a = u01(gx, gy, 11) * Math.PI * 2, ci = si + Math.round(Math.cos(a) * 7), cj = sj + Math.round(Math.sin(a) * 7);
    const rx = 3.5 + u01(gx, gy, 12) * 3.5, ry = 2.5 + u01(gx, gy, 13) * 2.5;
    for (let j = Math.floor(cj - ry); j <= Math.ceil(cj + ry); j++) for (let i = Math.floor(ci - rx); i <= Math.ceil(ci + rx); i++)
      if (((i - ci) / rx) ** 2 + ((j - cj) / ry) ** 2 <= 1 && Math.hypot(i - si, j - sj) >= 3.5) wet(i, j);
  }
  for (let q = 0; q < N; q++) {
    const y = riverA(q), x = riverB(q);
    for (let d = -2; d <= 2; d++) { const j = Math.round(y) + d, i = Math.round(x) + d; if (Math.abs(j - y) < 1.4) wet(q, j); if (Math.abs(i - x) < 1.4) wet(i, q); }
  }
  // country paths between neighbouring braziers (85% of links), 2 tiles wide; over water they are bridges
  const road = (i, j) => { if (!inside(i, j)) return; const p = at(i, j); kind[p] = kind[p] === K.WATER || kind[p] === K.BRIDGE ? K.BRIDGE : K.ROAD; };
  const link = (a, b, salt) => {
    const n = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])), wide = Math.abs(b[1] - a[1]) > Math.abs(b[0] - a[0]);
    for (let s = 0; s <= n; s++) {
      const t = s / n, w = Math.sin(t * Math.PI) * (u01(salt, n, 14) * 3 - 1.5);
      const i = Math.round(a[0] + (b[0] - a[0]) * t + (wide ? w : 0)), j = Math.round(a[1] + (b[1] - a[1]) * t + (wide ? 0 : w));
      road(i, j); wide ? road(i + 1, j) : road(i, j + 1);
    }
  };
  for (let gy = 0; gy < GN; gy++) for (let gx = 0; gx < GN; gx++) {
    if (gx + 1 < GN && u01(gx, gy, 5) < 0.85) link(siteOf(gx, gy), siteOf(gx + 1, gy), gy * GN + gx);
    if (gy + 1 < GN && u01(gx, gy, 6) < 0.85) link(siteOf(gx, gy), siteOf(gx, gy + 1), gy * GN + gx + 7777);
  }
  // the festival road: 4 tiles of paving down the middle of every lane, as wide as a hotspot plot
  for (const l of PLAZAS.lines) for (let q = 0; q < N; q++) for (let d = -2; d < 2; d++) { const c = l / CELL + d; kind[at(q, c)] = kind[at(c, q)] = u01(q, c, 65) < 0.12 ? K.MEADOW : K.ROAD; }
  // a 3 x 3 stone pad under every brazier
  for (const [si, sj] of sites) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if (inside(si + di, sj + dj)) kind[at(si + di, sj + dj)] = K.PLAZA;

  // no puddles of one tile: a lone blocked cell makes walkers jitter
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) if (kind[at(i, j)] === K.WATER && ![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => inside(i + a, j + b) && kind[at(i + a, j + b)] === K.WATER)) kind[at(i, j)] = K.MIST;

  // props. Solid ones only in the blocks between lanes, off the roads and the water
  const soft = k => k === K.GRASS || k >= K.RUIN && k !== K.RUNE;
  const nearRoad = (i, j) => { for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { if (!inside(i + di, j + dj)) continue; const k = kind[at(i + di, j + dj)]; if (k === K.ROAD || k === K.PLAZA || k === K.BRIDGE || k === K.WATER) return true; } return false; };
  const place = (i, j, t) => {
    const n = FOOT[t] || 1, cells = [];
    for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) cells.push([i - a, j - b]);
    if (!cells.every(([x, y]) => land(x, y) && soft(kind[at(x, y)]) && !nearRoad(x, y) && !prop[at(x, y)] && !solid[at(x, y)])) return false;
    // a cottage only joins a block that is already there
    if (t === P.COTTAGE && !cells.some(([x, y]) => [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => inside(x + a, y + b) && solid[at(x + a, y + b)]))) return false;
    prop[at(i, j)] = t; for (const [x, y] of cells) solid[at(x, y)] = 1;
    return true;
  };
  const deco = (i, j, t) => { if (inside(i, j) && zone[at(i, j)] < 2 && soft(kind[at(i, j)]) && !nearRoad(i, j) && !prop[at(i, j)] && !solid[at(i, j)]) { prop[at(i, j)] = t; return true; } return false; };
  for (const [si, sj] of sites) prop[at(si, sj)] = P.BRAZIER;
  for (let gy = 0; gy < GN; gy++) for (let gx = 0; gx < GN; gx++) {
    const [si, sj] = siteOf(gx, gy), f = feat[gy * GN + gx], lm = mark[gy * GN + gx];
    if (lm) place(si + 4, sj - 4, lm === 1 ? P.GIANT_TREE : P.BELL_TOWER);
    if (f === F.VILLAGE) {
      const skip = Math.floor(u01(gx, gy, 40) * 5); let built = 0; // one corner in most villages is a green
      VILLAGE.forEach((block, c) => { if (c !== skip) for (const [di, dj, t] of block) if (place(si + di, sj + dj, t)) built++; });
      deco(si + 2, sj + 3, P.WELL) || deco(si - 2, sj + 3, P.WELL);
      if (built < 3) for (const [di, dj, t] of [[-3, -3, P.STALL], [4, -3, P.STALL], [-3, 4, P.STALL], [3, 5, P.STALL], [-5, 0, P.LANTERN_POST], [5, 1, P.LANTERN_POST], [0, -5, P.BANNER]]) deco(si + di, sj + dj, t); // on a lane: a market camp, all walk-over
    }
    if (f === F.RUINS) { place(si - 4, sj + 4, P.CHAPEL) || place(si + 5, sj - 3, P.CHAPEL); deco(si + 4, sj + 3, P.ARCH); for (let k = 0; k < 4; k++) deco(si - 6 + k, sj - 4, P.WALL); }
    if (f === F.GRAVEYARD) for (const [di, dj] of [[-3, -4], [4, 3], [-3, 4]]) {
      if (!place(si + di, sj + dj, P.GRAVEYARD)) continue;
      if (place(si + di + 1, sj + dj, P.GRAVEYARD) || place(si + di - 1, sj + dj, P.GRAVEYARD)) break; // a pair or nothing
      prop[at(si + di, sj + dj)] = 0; solid[at(si + di, sj + dj)] = 0;
    }
  }
  // small places on the old 600-unit lattice: spirit spots, shrines, broken squares and camps (value-1 ground, nothing solid)
  for (let b = 0; b < 16; b++) for (let a = 0; a < 16; a++) {
    if (a % 5 === 2 && b % 5 === 2) continue; // the nine squares
    const ci = 12 + 24 * a, cj = 12 + 24 * b, r = u01(a, b, 66);
    let clear = true; for (let j = -3; j < 3 && clear; j++) for (let i = -3; i < 3; i++) if (solid[at(ci + i, cj + j)] || kind[at(ci + i, cj + j)] === K.WATER || kind[at(ci + i, cj + j)] === K.BRIDGE || prop[at(ci + i, cj + j)] === P.BRAZIER) { clear = false; break; }
    if (!clear) continue;
    const spot = (i, j, t) => { prop[at(ci + i, cj + j)] = t; };
    for (let j = -3; j < 3; j++) for (let i = -3; i < 3; i++) {
      const d = Math.hypot(i + 0.5, j + 0.5), p = at(ci + i, cj + j); prop[p] = 0;
      if (r < 0.35) { if (d >= 1.5 && d < 2.6) kind[p] = K.RUNE; else if (d < 1.5) kind[p] = K.MIST; }   // spirit spot: a rune ring round a pool of mist
      else if (r < 0.6) { if (d < 2.9) kind[p] = u01(ci + i, cj + j, 67) < 0.6 ? K.RUIN : K.MEADOW; }       // shrine
      else if (r < 0.8) { if (u01(ci + i, cj + j, 67) < 0.75) kind[p] = u01(ci + i, cj + j, 68) < 0.5 ? K.RUIN : K.PLAZA; } // broken square
      else if (d < 2.9) kind[p] = K.ROAD;                                                                       // camp
    }
    if (r < 0.35) { spot(-3, -3, P.PILLAR); spot(2, -3, P.PILLAR); spot(-3, 2, P.PILLAR); spot(2, 2, P.PILLAR); }
    else if (r < 0.6) { spot(-1, -1, r < 0.47 ? P.WELL : P.ARCH); spot(-3, 0, P.LANTERN_POST); spot(2, -1, P.LANTERN_POST); }
    else if (r < 0.8) { spot(-3, -3, P.PILLAR); spot(1, -3, P.WALL); spot(2, -3, P.WALL); spot(-3, 1, P.PILLAR); spot(2, 2, P.GRAVE); }
    else { spot(-2, -2, P.STALL); spot(1, -2, P.LANTERN_POST); spot(-2, 1, P.BANNER); if (r > 0.9) spot(1, 1, P.STALL); }
  }
  // lamps along the festival road, either side, every 10 tiles
  for (const l of PLAZAS.lines) for (let q = 5; q < N; q += 10) for (const d of [-4, 3]) for (const [i, j] of [[q, l / CELL + d], [l / CELL + d, q]]) if (zone[at(i, j)] === 1 && laneD(i, j) > 75 && kind[at(i, j)] !== K.ROAD && !prop[at(i, j)]) prop[at(i, j)] = P.LANTERN_POST;
  // the squares: paved, named, dressed
  const festivals = SQUARES.map(s => {
    const x0 = s.x / CELL - S / 2, y0 = s.y / CELL - S / 2, lay = squareLayout(s, S), [other, share] = PAVE[s.look] || [K.PLAZA, 0];
    for (let j = -band; j < S + band; j++) for (let i = -band; i < S + band; i++) {
      const p = at(x0 + i, y0 + j), core = zone[p] >= 2;
      if (prop[p] !== P.BRAZIER || core) prop[p] = 0;
      if (core) kind[p] = zone[p] === 2 && u01(x0 + i, y0 + j, 62) < share ? other : K.PLAZA;
      else if (kind[p] !== K.ROAD && kind[p] !== K.PLAZA) kind[p] = K.MEADOW;
    }
    for (const [i, j] of lay.rune) kind[at(x0 + i, y0 + j)] = K.RUNE;
    for (const [i, j, t] of lay.deco) prop[at(x0 + i, y0 + j)] = t;
    return { ...s, x0, y0, S, extra: lay.extra, posts: lay.posts.map(([i, j]) => [x0 + i, y0 + j]) };
  });
  // a grid brazier that lands on a square's paving still burns there (it is a bank point too)
  for (const [si, sj] of sites) if (zone[at(si, sj)] === 2) prop[at(si, sj)] = P.BRAZIER;

  // trees and scattered stones: thick woods in forest cells, few trees near a lane line so the way stays open
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const p = at(i, j);
    if (prop[p] || solid[p] || zone[p] > 1 || !soft(kind[p]) || nearRoad(i, j)) continue;
    const gx = Math.floor(i / G), gy = Math.floor(j / G), f = feat[gy * GN + gx], [si, sj] = siteOf(gx, gy);
    const d = Math.hypot(i - si, j - sj), r = u01(i, j, 20), r2 = u01(i, j, 21), ld = laneD(i, j);
    if (d < 2.5 || ld < 200) continue;
    let crowd = false; // keep buildings and small places clear around them
    for (let dj = -1; dj <= 1 && !crowd; dj++) for (let di = -1; di <= 1; di++) { if (!inside(i + di, j + dj)) continue; const qp = at(i + di, j + dj), q = prop[qp]; if (solid[qp] || q >= P.GIANT_TREE || kind[qp] === K.RUNE) { crowd = true; break; } }
    if (crowd) continue;
    if (f === F.GRAVEYARD && d < 7) { if ((i + j) % 2 === 0) prop[p] = r < 0.55 ? P.GRAVE : r < 0.62 ? P.DEADTREE : P.NONE; continue; }
    if (f === F.RUINS && d < 7) { prop[p] = r < 0.1 ? P.PILLAR : r < 0.15 ? P.WALL : r < 0.21 ? P.OAK : P.NONE; continue; }
    const wood = Math.sin(i / 9 + 2 * Math.sin(j / 23)) + Math.sin(j / 8 + 1.5 * Math.sin(i / 19)); // groves that ignore cell borders
    let dens = f === F.FOREST ? 0.45 : f === F.VILLAGE ? 0.05 : f === F.MEADOW ? 0.04 : f === F.MIST ? 0.08 : 0.1;
    if (f !== F.VILLAGE && wood > 0.9) dens = 0.42;
    if (ld < PLAZAS.lane) dens *= 0.3;
    if (r < dens) prop[p] = f === F.MIST || f === F.GRAVEYARD ? (r2 < 0.6 ? P.DEADTREE : P.PINE) : r2 < 0.35 ? P.OAK : P.PINE;
  }
  // flood from the first square: an open cell walled in by water or houses becomes part of the water
  const seen = new Uint8Array(N * N), q = [at(60, 60)]; seen[q[0]] = 1;
  for (let h = 0; h < q.length; h++) for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const i = q[h] % N + a, j = Math.floor(q[h] / N) + b, p = at(i, j); if (inside(i, j) && !seen[p] && !solid[p] && kind[p] !== K.WATER) { seen[p] = 1; q.push(p); } }
  for (let p = 0; p < N * N; p++) if (!seen[p] && !solid[p]) { kind[p] = K.WATER; prop[p] = 0; }
  return { kind, solid, prop, feat, mark, sites, zone, festivals };
}

// where the hotspot goes on this map, for a seed: the core's HotspotPath over the '3' cells
export function valleyPath(seed, m) {
  const cell = v => clampI(Math.floor(v / CELL), 0, N - 1), hot = [];
  for (let p = 0; p < N * N; p++) if (m.zone[p] === 3) hot.push([(p % N + 0.5) * CELL, (Math.floor(p / N) + 0.5) * CELL]);
  return new HotspotPath(seed, (x, y) => m.zone[cell(y) * N + cell(x)] === 3,
    (x, y) => hot.reduce((b, c) => { const d = Math.hypot(c[0] - x, c[1] - y); return d < b[2] ? [...c, d] : b; }, [x, y, Infinity]).slice(0, 2));
}

// ------------------------------------------------------------------ the Lost
// Players who never sent a game message (team bits 0 in the flags byte) sleepwalk with dim lanterns. Walk within
// LOST_R and one follows your light (client-side); bring it to a brazier for LOST_PTS. The server judges one
// message (LOST take / deliver, docs/EXTENSIONS.md).
export const LOST_R = 40, LOST_TAKE_R = 60, LOST_MAX = 3, LOST_PTS = 5, LOST_MIN_TRAVEL = 150, LOST_TTL = 3600, LOST_MIN_TICKS = 100;
// cell blocked for walking (terrain.txt '0'): water, and building footprints
export const blocked = k => k === K.WATER;
export const blockedCell = (m, p) => m.kind[p] === K.WATER || m.solid[p] === 1;
// terrain.txt cell value: 0 blocked, 1 open (layer 0), 3 hotspot plot (layers 0 and 1)
export const terrainCell = (m, p) => blockedCell(m, p) ? 0 : m.zone[p] === 3 ? 3 : 1;
export const TERRAIN_HEADER = ['free 3', 'hotspot 2'];

// ------------------------------------------------------------------ Hollows
// 72 Hollows. Every one walks legs of LEG ticks between seeded waypoints, eased (smoothstep).
//  k = 0..7   hunters: waypoints scattered 60..300 units around the hotspot of the period the
//             waypoint's tick falls in, so they converge on the Great Spirit and, in the last leg
//             of a period, sweep to the next spot (known 200 ticks early from the lantern trail).
//  k = 8..71  patrollers: one per 1,250 x 1,250 region (8 x 8), waypoints in an 800 x 800 box at its
//             centre, legs of PATROL_LEG ticks: a slow drift (about 30 to 45 units/s, under half player speed).
export const HOLLOWS = 72, HUNTERS = 8, LEG = 200, PATROL_LEG = 300;
export function hollowWaypoint(k, L, hot) {
  if (k < HUNTERS) {
    const h = hot(Math.floor(L * LEG / 1200));
    if (!h) return null;
    const a = u01(k, L, 9) * Math.PI * 2, r = 60 + u01(k, L, 8) * 240;
    return [h[0] + Math.cos(a) * r, h[1] + Math.sin(a) * r];
  }
  const q = k - HUNTERS, rx = q % 8, ry = Math.floor(q / 8);
  return [rx * 1250 + 225 + u01(k, L, 8) * 800, ry * 1250 + 225 + u01(k, L, 9) * 800];
}
// hot(period) -> [x, y] of the hotspot in that period, or null if not known (then the hunter is skipped)
export function hollowPos(k, tick, hot) {
  const leg = k < HUNTERS ? LEG : PATROL_LEG, off = k < HUNTERS ? 0 : Math.floor(u01(k, 0, 7) * PATROL_LEG);
  const t = tick + off, L = Math.floor(t / leg), f = (t % leg) / leg, s = f * f * (3 - 2 * f);
  const a = hollowWaypoint(k, L, hot), b = hollowWaypoint(k, L + 1, hot);
  if (!a || !b) return null;
  return [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s];
}
// a Hollow catches a player when closer than this: brighter (more carried) lanterns are noticed further.
// Hushed players and players with nothing carried are never caught. Safe within SAFE units of a brazier or any beacon.
export const SAFE = 60, STUN_TICKS = 60, FLARE_R = 50;
// dropped loot: lasts 600 ticks, picked up within 15 units; the dropper must wait 100 ticks first
export const GRACE_TICKS = 100; // after a Hollow takes your spirits, none can notice or catch you for this long
export const LOOT_TICKS = 600, LOOT_R = 15, LOOT_OWNER_LOCK = 100;
// the chase: a Hollow that sees a lit lantern (not hushed, not at a fire or beacon) within SIGHT units
// leaves its path and goes for it at CHASE_SPEED (the player walks 5 a tick, so you can outrun it if you
// keep moving). It gives up past GIVEUP units, when you hush, reach safety, or after CHASE_TICKS; then it
// drifts back to its path at RETURN_SPEED and cannot notice anyone for NOTICE_COOLDOWN ticks.
export const SIGHT = 170, GIVEUP = 290, CHASE_SPEED = 4.2, CHASE_SPEED_LADEN = 4.6, CHASE_TICKS = 300, RETURN_SPEED = 4.8, NOTICE_COOLDOWN = 100;
export function chaseSpeed(carried) { return carried >= 5 ? CHASE_SPEED_LADEN : CHASE_SPEED; }
export function hollowReach(carried, hushed) { return hushed || carried <= 0 ? 0 : 12 + 3 * Math.min(carried, 10); }

// ------------------------------------------------------------------ the beat
// A wisp's beat: phase = (tick + wisp) % period; the beat is at phase 0. release is in quarter ticks.
// dist = ticks from the nearest beat; perfect <= 1, good <= 3, else miss.
export const BEAT = 20, PRACTICE_BEAT = 40;
export function judge(releaseQ, wisp, period = BEAT) {
  const P4 = period * 4, d = (((releaseQ + wisp * 4) % P4) + P4) % P4, dist = Math.min(d, P4 - d) / 4;
  return dist <= 1 ? 2 : dist <= 3 ? 1 : 0; // 2 perfect, 1 good, 0 miss
}
export const RARITY_POINTS = [1, 2, 4, 8, 20, 50];
// ------------------------------------------------------------------ the night's three acts (from the tick alone, zero bytes)
// nights are tick-aligned: night = floor(tick / NIGHT_TICKS). Act 0 dusk (first 20%): only every third patroller
// walks. Act 1 the witching hour: every Hollow walks, spirits score x2. Act 2 the chorus before dawn (last 20%):
// the Great Spirit itself can be caught on its shared beat (AIM wisp 255) within CHORUS_R of the hotspot,
// worth more the more players stand there.
export const NIGHT_TICKS = 36000, ACT_MUL = [1, 2, 1], CHORUS_R = 160, CHORUS_WISP = 255;
export function actOf(tick) { const f = (((tick % NIGHT_TICKS) + NIGHT_TICKS) % NIGHT_TICKS) / NIGHT_TICKS; return f < 0.2 ? 0 : f < 0.8 ? 1 : 2; }
export function hollowAwake(k, act) { return act > 0 || (k >= HUNTERS && k % 3 === 0); }
// ------------------------------------------------------------------ village requests (zero bytes)
// Every village (feature F.VILLAGE) wants one spirit rarity tonight, from (gx, gy, night). Spirits of that rarity
// banked at that village's own brazier score double (the extra = their carried points again).
export const WANT_W = [0.3, 0.3, 0.25, 0.15];
export function villageWant(gx, gy, night) { const r = u01(gx * 131 + night, gy * 71 + night, 91); let a = 0; for (let i = 0; i < WANT_W.length; i++) if (r < (a += WANT_W[i])) return i; return 0; }
// the bank at (x, y) (already within BANK_R of a brazier): the village there and the extra points, or null
export function requestBonus(feat, x, y, night, carried) {
  const b = nearestBrazier(x, y); if (!b || b[2] >= BANK_R) return null;
  const gx = Math.floor(b[0] / (G * CELL)), gy = Math.floor(b[1] / (G * CELL));
  if (feat[gy * GN + gx] !== F.VILLAGE) return null;
  const want = villageWant(gx, gy, night), extra = carried.reduce((n, s) => n + (s.oc === want ? s.pts : 0), 0);
  return { gx, gy, want, extra };
}
// gathered = players within CHORUS_R of the hotspot (the catcher included)
export function chorusPoints(verdict, gathered) { return verdict ? Math.round(3 * (verdict === 2 ? 2 : 1) * Math.min(3, 1 + 0.1 * Math.max(0, gathered - 1))) : 0; }
// streak = perfects in a row before this catch. inner = within 100 units of the hotspot. first = First Light active.
export function points(outcome, verdict, streak, inner, first, act = 0) {
  if (!verdict) return 0;
  const mul = Math.min(3, 1 + 0.25 * streak);
  return Math.round(RARITY_POINTS[outcome] * (verdict === 2 ? 2 : 1) * mul * (inner ? 1.5 : 1) * (first ? 2 : 1) * ACT_MUL[act]);
}

// ------------------------------------------------------------------ the core hotspot path (docs/CORE.md)
// Used by the mock to show the lantern trail; the real server sends TRAIL instead.
export class HotspotPath {
  // allowed(x, y): may the hotspot land here? snap(x, y): the nearest allowed cell's centre, for when 1,000 draws miss
  constructor(seed, allowed, snap = (x, y) => [x, y]) {
    this.snap = snap;
    this.s = BigInt.asUintN(64, BigInt(seed)); this.ok = allowed; this.k = 0;
    for (let n = 0; n < 1000; n++) { const u = this.f(), v = this.f(); this.x = 500 + 9000 * u; this.y = 500 + 9000 * v; if (this.ok(this.x, this.y)) return; }
    [this.x, this.y] = snap(this.x, this.y);
  }
  f() {
    this.s = BigInt.asUintN(64, this.s + 0x9E3779B97F4A7C15n);
    let z = this.s;
    z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xBF58476D1CE4E5B9n);
    z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94D049BB133111EBn);
    z = z ^ (z >> 31n);
    return Number(z >> 11n) * 2 ** -53;
  }
  advance() {
    const fold = v => { let t = ((v - 500) % 18000 + 18000) % 18000; if (t > 9000) t = 18000 - t; return 500 + t; };
    const x0 = this.x, y0 = this.y; this.k++;
    for (let n = 0; n < 1000; n++) { const a = 2 * Math.PI * this.f(); this.x = fold(x0 + Math.cos(a) * 3000); this.y = fold(y0 + Math.sin(a) * 3000); if (this.ok(this.x, this.y)) return; }
    [this.x, this.y] = this.snap(this.x, this.y);
  }
  at(k) { while (this.k < k) this.advance(); return [this.x, this.y]; }
}
