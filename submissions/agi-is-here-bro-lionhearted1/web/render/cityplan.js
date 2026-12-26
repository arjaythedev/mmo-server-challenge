// The fixed city plan for map G-greenways (map/G-greenways/city_layout.json + city_plan.json): a 6 x 6 grid of
// districts between seven avenues, nine octagonal campus buildings, nine venue grounds and eighteen greenways.
// Pure and deterministic (integer maths + a seeded RNG), so every browser builds the identical city. No Phaser here:
// the minimap, the game and Node tools use it too.
//
// World: 400 x 400 cells of 25 units (16 art px). Avenues (cells, both axes): ring roads at 26 and 386 (8 wide:
// sidewalk, 2 lanes, planted median, 2 lanes, sidewalk), avenues at 87, 147, 207, 267, 327 (6 wide: sidewalk, 2 lanes,
// centre line, 2 lanes, sidewalk). Inside 26..394 they match the server's road layer; past it they run on as country
// roads to the map edge. Right-hand traffic: southbound and eastbound use the west and south halves.
// The only blocked cells are the nine campus footprints (plan.objects with k === 'building'), exactly city.txt.
export const N = 400, CELL = 25, CELL_PX = 16, CHUNK = 16;
export const G = { GRASS: 0, PAVE: 1, ROAD: 2, WATER: 3, BRIDGE: 4, RBRIDGE: 5, DIRT: 6, FIELD: 7, PLAZA: 8, STONES: 9, LOT: 10, FLOWERS: 11,
  ROOF: 12, MEDIAN: 13, BRICK: 14, TILE: 15, BIKE: 16, CORE: 17 };
// lane dashes on an edge, crosswalk bars, drop-off kerb, solid centre line on an edge
export const M = { DE: 1, DW: 2, DN: 4, DS: 8, XV: 16, XH: 32, BAY: 64, YE: 128, YW: 256, YN: 512, YS: 1024 };
export const AVES = [{ a: 26, w: 8 }, { a: 87, w: 6 }, { a: 147, w: 6 }, { a: 207, w: 6 }, { a: 267, w: 6 }, { a: 327, w: 6 }, { a: 386, w: 8 }];
export const CITY = [26, 394];                        // the server's road layer ends here; country roads beyond
const ROADISH = new Set([G.ROAD, G.RBRIDGE]), BLOCKING = new Set([G.ROAD, G.RBRIDGE, G.WATER, G.BRIDGE]);
const mid = c => (c + 0.5) * CELL;

function rng(seed) {                    // mulberry32: same sequence everywhere
  let a = seed >>> 0;
  const f = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  f.int = n => Math.floor(f() * n); f.pick = a => a[Math.floor(f() * a.length)]; f.chance = p => f() < p;
  return f;
}
export function hash2(x, y, seed = 0) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177); return (h ^ (h >>> 16)) >>> 0;
}

const NAMES = [
  'Unicorn Lawn', 'Lambda Greenway', 'Keynote Fields', 'Cloud Greenway', 'Convention Grounds', 'Open-Source Greenway',
  'Commons Greenway', 'Startup Alley', 'Refactor Greenway', 'Prompt University', 'Zen Greenway', 'Data Centre Campus',
  'Pitch Park', 'Async Greenway', 'Hackathon Green', 'Stack Greenway', 'Launch Plaza', 'Mesh Greenway',
  'Pixel Greenway', 'Tensor Heights', 'Syntax Greenway', 'Unicorn Row', 'Binary Greenway', 'Cache Valley',
  'Demo Commons', 'Cursor Greenway', 'Beta Park', 'Frontier Greenway', 'Expo Esplanade', 'Edge Greenway',
  'Bandwidth Greenway', 'Convention Centre', 'Lambda Greenway', 'Kernel Commons', 'Cloud Greenway', 'Latency Labs',
];
const THEMES = ['startup', 'university', 'datacentre', 'tensor', 'unicorn', 'cache', 'convention', 'kernel', 'latency'];
/** 36 districts, row by row: { id, name, kind: 'venue' | 'campus' | 'greenway', i, j, x0, y0, x1, y1 } in cells.
 *  id is the campus theme for campuses, else the kind. */
export const DISTRICTS = [];
for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) {
  const kind = i % 2 === 0 && j % 2 === 0 ? 'venue' : i % 2 && j % 2 ? 'campus' : 'greenway';
  DISTRICTS.push({ id: kind === 'campus' ? THEMES[(j >> 1) * 3 + (i >> 1)] : kind, name: NAMES[j * 6 + i], kind, i, j,
    x0: AVES[i].a + AVES[i].w, y0: AVES[j].a + AVES[j].w, x1: AVES[i + 1].a, y1: AVES[j + 1].a });
}
/** The nine venues: centre cell c (60, 180 or 300 on each axis), plaza c-18..c+17, core c-2..c+1, and a drop-off
 *  bay off the avenue south of the grounds. The car comes in up column c+2, stops at `stop` facing west (the rider
 *  steps out north onto the plaza) and leaves down column c-2. World units unless named in cells. */
export const VENUES = DISTRICTS.filter(d => d.kind === 'venue').map(d => {
  const cx = 60 + 60 * d.i, cy = 60 + 60 * d.j, road = d.j + 1, top = cy + 19;
  return { name: d.name, x: cx * CELL, y: cy * CELL, cx, cy, district: d,
    bay: { road, top, inCol: cx + 2, outCol: cx - 2, stop: { x: mid(cx), y: mid(top) } } };
});
const OCT_LO = [5100, 11100, 17075], OCT_HI = [6900, 12900, 18875], CHAMF = 540;   // campus footprints, in half units
/** Index (0-8, row by row) of the campus footprint holding this cell, or -1. Matches the server's city.txt exactly. */
export function inBuilding(x, y) {
  const X = 50 * x + 25, Y = 50 * y + 25;
  for (let a = 0; a < 3; a++) if (X > OCT_LO[a] && X <= OCT_HI[a]) for (let b = 0; b < 3; b++) if (Y > OCT_LO[b] && Y <= OCT_HI[b])
    if (Math.min(X - OCT_LO[a], OCT_HI[a] - X) + Math.min(Y - OCT_LO[b], OCT_HI[b] - Y) >= CHAMF) return b * 3 + a;
  return -1;
}

const CAMPUS = {
  startup: { first: [], fill: ['garage_3_red', 'garage_4_blue', 'garage_3_blue', 'garage_5_red', 'cafe_4_0', 'cafe_5_0', 'cafe_5_1', 'cafe_6_1', 'loft_5_2_red', 'loft_6_2_red', 'loft_6_3_red', 'loft_5_3_brown', 'shop_3_brown_0', 'shop_4_red_1'], roof: ['pot_tree_g', 'pot_tree_o', 'planter', 'bench', 'food_truck', 'bike_rack'] },
  university: { first: ['uni_library'], fill: ['uni_hall', 'uni_lab', 'uni_dorm', 'uni_dorm'], roof: ['tree_round', 'pot_tree_g', 'bench', 'planter'] },
  datacentre: { first: ['datacenter_12', 'datacenter_12'], fill: ['datacenter_10', 'datacenter_8', 'tech_office'], roof: ['solar', 'solar', 'chiller', 'chiller'] },
  tensor: { first: ['tower_7x7_glass', 'tower_6x6_glass'], fill: ['tower_4x4_glass', 'tower_5x5_glass', 'tower_5x6_glass', 'tower_4x6_glass', 'tower_6x5_red'], roof: ['pot_tree_g', 'planter', 'chiller'] },
  unicorn: { first: ['hype_exchange', 'vc_office', 'hotel'], fill: ['tower_5x5_glass', 'tower_6x6_glass', 'tower_7x5_red', 'tower_5x5_stone'], roof: ['pot_tree_o', 'planter', 'bench'] },
  cache: { first: ['datacenter_10'], fill: ['datacenter_12', 'datacenter_8', 'tech_office', 'tech_office'], roof: ['chiller', 'solar', 'chiller'] },
  convention: { first: ['convention_hall', 'convention_annex'], fill: ['tower_5x4_red', 'cafe_5_1', 'shop_4_red_1'], roof: ['pot_tree_g', 'planter', 'bench', 'food_truck'] },
  kernel: { first: ['city_hall', 'museum'], fill: ['tower_5x5_stone', 'tower_6x4_stone', 'tower_4x5_red', 'cafe_5_0'], roof: ['tree_round', 'pot_tree_g', 'bench'] },
  latency: { first: ['tech_office', 'uni_lab'], fill: ['datacenter_8', 'tech_office', 'uni_dorm'], roof: ['solar', 'chiller', 'pot_tree_g'] },
};

export class CityPlan {
  constructor(catalog) {
    this.cat = catalog; this.ground = new Uint8Array(N * N); this.mark = new Uint16Array(N * N); this.occ = new Uint8Array(N * N);
    this.fixed = new Uint8Array(N * N);   // 1 = roadway (never built on), 2 = sidewalk, 3 = median (props only when asked)
    this.objects = []; this.labels = []; this.strings = []; this.flags = []; this.chunks = new Map();
    this.cores = []; this.rings = []; this.doors = new Set(); this.venues = []; this.only = null;
    this.byTag = {};
    for (const [k, v] of Object.entries(catalog)) for (const t of v.tags || []) (this.byTag[t] ||= []).push(k);
  }
  // ---- primitives ----
  in(x, y) { return x >= 0 && y >= 0 && x < N && y < N; }
  g(x, y) { return this.in(x, y) ? this.ground[y * N + x] : G.GRASS; }
  set(x, y, v, fix = 0) { if (this.in(x, y)) { const i = y * N + x; this.ground[i] = v; this.fixed[i] = fix; } }
  fill(x0, y0, x1, y1, v, fix = 0) { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) this.set(x, y, v, fix); }
  /** Fill land only: never touches roads, sidewalks, water or campus roofs. */
  fillLand(x0, y0, x1, y1, v, on = null) {
    for (let y = Math.max(0, y0); y < Math.min(N, y1); y++) for (let x = Math.max(0, x0); x < Math.min(N, x1); x++) {
      const i = y * N + x, cur = this.ground[i];
      if (this.fixed[i] || BLOCKING.has(cur) || cur === G.ROOF || cur === G.CORE || (on && !on.includes(cur))) continue; this.ground[i] = v;
    }
  }
  addMark(x, y, m) { if (this.in(x, y)) this.mark[y * N + x] |= m; }
  free(x, y, w, h, walk = false) {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) {
      if (!this.in(i, j)) return false; const k = j * N + i, f = this.fixed[k];
      if (this.occ[k] || BLOCKING.has(this.ground[k]) || f === 1 || (f > 1 && !walk) || this.ground[k] === G.CORE) return false;
      if ((this.only != null) !== (this.ground[k] === G.ROOF) || (this.only != null && inBuilding(i, j) < 0)) return false;
    }
    return true;
  }
  put(name, x, y, extra, walk = false) {
    const s = this.cat[name]; if (!s) throw new Error('catalog has no ' + name);
    if (!this.free(x, y, s.w, s.h, walk)) return null;
    for (let j = y; j < y + s.h; j++) for (let i = x; i < x + s.w; i++) this.occ[j * N + i] = 1;
    const o = { n: name, x, y, w: s.w, h: s.h, k: s.kind, ...extra }; this.objects.push(o);
    if (s.label) this.labels.push({ text: s.label, x: x + s.w / 2, y: y + s.h, big: s.tags.includes('landmark') });
    return o;
  }
  block(x0, y0, x1, y1) { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (this.in(x, y)) this.occ[y * N + x] = 1; }

  // ---- placement helpers ----
  /** Pack whole buildings in rows, bottom-aligned; a building goes in only if its whole footprint is free. */
  rowPack(r, x0, y0, x1, y1, names, o = {}) {
    const gap = o.gap ?? 1, path = o.path ?? null; let y = y0;
    names = names.filter(n => this.cat[n]);
    for (;;) {
      const room = y1 - y - (path == null ? 0 : 1), fits = names.filter(n => this.cat[n].h <= room && this.cat[n].w <= x1 - x0);
      if (!fits.length) break;
      const H = this.cat[r.pick(fits)].h; let x = x0 + (o.inset ? r.int(2) : 0);
      for (;;) {
        let cand = fits.filter(n => this.cat[n].h <= H && this.cat[n].w <= x1 - x); if (!cand.length) break;
        const tall = cand.filter(n => this.cat[n].h >= H - 1); if (tall.length) cand = tall;
        const n = r.pick(cand), s = this.cat[n], ok = this.put(n, x, y + H - s.h);
        x += ok ? s.w + (typeof gap === 'function' ? gap(r) : gap) : 1;
      }
      if (path != null) this.fillLand(x0, y + H, x1, y + H + 1, path);
      y += H + (path == null ? 0 : 1) + (o.rowGap ?? 0);
    }
    return y;
  }
  scatter(r, x0, y0, x1, y1, density, names, ground = [G.GRASS, G.FLOWERS], pad = 1) {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      if (!ground.includes(this.g(x, y)) || !r.chance(density)) continue;
      const n = r.pick(names), s = this.cat[n];
      if (this.free(x - pad, y - pad, s.w + pad * 2, s.h + pad)) this.put(n, x, y);
    }
  }

  // ---- the plan ----
  build() {
    this.roads(); this.junctions(); this.bays();
    for (const d of DISTRICTS) {
      const r = rng(hash2(d.i, d.j, 2026));
      if (d.kind === 'venue') this.venue(r, d); else if (d.kind === 'campus') this.campus(r, d); else this.greenway(r, d);
      this.labels.push({ text: d.name, x: (d.x0 + d.x1) / 2, y: (d.y0 + d.y1) / 2, district: true, kind: d.kind });
    }
    this.outskirts(rng(12)); this.streetProps(rng(13));
    for (const o of this.objects) {                       // index by the chunk holding the ground point (footprint strips draw nothing)
      if (o.podium) continue;
      const k = Math.floor((o.x + o.w / 2) / CHUNK) + ',' + Math.floor((o.y + o.h - 1) / CHUNK);
      let l = this.chunks.get(k); if (!l) this.chunks.set(k, l = []); l.push(o);
    }
    return this;
  }
  roads() {
    for (const R of AVES) for (let t = 0; t < N; t++) for (let k = 0; k < R.w; k++) { this.roadCell(R, true, R.a + k, t, k, t); this.roadCell(R, false, t, R.a + k, k, t); }
  }
  roadCell(R, vert, x, y, k, t) {
    const i = y * N + x, side = k === 0 || k === R.w - 1, med = R.w === 8 && (k === 3 || k === 4);
    if (side) { this.ground[i] = t < CITY[0] || t >= CITY[1] ? G.DIRT : G.PAVE; this.fixed[i] = 2; this.mark[i] = 0; return; }
    if (med) { this.ground[i] = G.MEDIAN; this.fixed[i] = 3; this.mark[i] = 0; return; }
    this.ground[i] = G.ROAD; this.fixed[i] = 1;
    const first = k === 1 || k === R.w - 3, second = k === 2 || k === R.w - 2;      // dashes between the two lanes of each half
    let m = (first ? (vert ? M.DE : M.DS) : 0) | (second ? (vert ? M.DW : M.DN) : 0);
    if (R.w === 6 && k === 2) m |= vert ? M.YE : M.YS;                              // solid centre line
    if (R.w === 6 && k === 3) m |= vert ? M.YW : M.YN;
    this.mark[i] = m;
  }
  /** Junction boxes: plain asphalt, pavement corners, zebra crossings on the sidewalk lines. */
  junctions() {
    for (const V of AVES) for (const H of AVES) for (let ky = 0; ky < H.w; ky++) for (let kx = 0; kx < V.w; kx++) {
      const i = (H.a + ky) * N + V.a + kx, sx = kx === 0 || kx === V.w - 1, sy = ky === 0 || ky === H.w - 1;
      if (sx && sy) { this.ground[i] = G.PAVE; this.fixed[i] = 2; this.mark[i] = 0; continue; }
      this.ground[i] = G.ROAD; this.fixed[i] = 1; this.mark[i] = sy ? M.XV : sx ? M.XH : 0;
    }
  }
  bays() {
    for (const v of VENUES) {
      const c = v.cx, T = v.bay.top, a = AVES[v.bay.road].a;
      for (let x = c - 3; x <= c + 3; x++) this.set(x, T - 1, G.PAVE, 2);
      for (let y = T; y < a; y++) for (let x = c - 3; x <= c + 3; x++) {
        const dx = Math.abs(x - c);
        if (dx === 3) this.set(x, y, G.PAVE, 2); else if (y === T || dx === 2) this.set(x, y, G.ROAD, 1); else this.set(x, y, G.MEDIAN, 3);
      }
      for (const x of [c - 2, c + 2]) { this.set(x, a, G.ROAD, 1); this.mark[a * N + x] = 0; }
      for (let x = c - 1; x <= c + 1; x++) this.addMark(x, T, M.BAY);
    }
  }
  venue(r, d) {
    const v = VENUES.find(q => q.district === d), cx = v.cx, cy = v.cy, X0 = cx - 18, X1 = cx + 18, Y0 = cy - 18, Y1 = cy + 18;
    const put = (n, dx, dy, ...o) => this.put(n, cx + dx, cy + dy, ...o);
    this.fillLand(d.x0, d.y0, d.x1, d.y1, G.GRASS);
    for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) if (Math.min(x - X0, X1 - 1 - x) + Math.min(y - Y0, Y1 - 1 - y) >= 4) this.set(x, y, G.TILE);
    for (let k = -1; k <= 0; k++) { this.fillLand(cx + k, d.y0, cx + k + 1, Y0, G.BRICK); this.fillLand(d.x0, cy + k, X0, cy + k + 1, G.BRICK); this.fillLand(X1, cy + k, d.x1, cy + k + 1, G.BRICK); }
    this.fill(cx - 2, cy - 2, cx + 2, cy + 2, G.CORE); this.cores.push({ x: cx, y: cy });
    this.block(cx - 6, cy - 6, cx + 6, cy + 6);                                 // keep the Demo Day medallion clear
    put('pitch_stage', -3, -16);
    for (const bx of [-8, -4, 1, 5]) for (const by of [-10, -8]) put('bench', bx, by);
    const duel = [[cx - 12, cy + 1], [cx + 12, cy + 1]];
    for (const [x, y] of duel) { this.rings.push({ x: x * 16 + 8, y: y * 16 + 8, r: 38 }); this.block(x - 3, y - 3, x + 4, y + 4); }
    put('job_board', -14, 8); put('bench', -14, 12); put('info_sign', -10, 10);
    put('food_truck', 9, 8); put('picnic_table', 12, 9); put('picnic_table', 9, 12);
    put('dropoff_sign', 3, 17); put('bollard', -3, 18, null, true); put('bollard', 3, 16);
    const lamps = [[-12, -17], [-6, -17], [6, -17], [11, -17], [-12, 15], [-6, 15], [5, 15], [11, 15], [-17, -9], [-17, 6], [16, -9], [16, 6]].map(([x, y]) => [cx + x, cy + y]);
    for (const [x, y] of lamps) this.put('lamp', x, y);
    for (const k of [0, 2]) this.strings.push([lamps[k][0], lamps[k][1] + 1, lamps[k + 1][0], lamps[k + 1][1] + 1]);   // light strings over the audience
    for (const x of [-16, -14, 13, 15]) this.flags.push([cx + x, Y0 + 3]);
    for (const [x, y] of [[X0 + 2, Y0 + 2], [X1 - 3, Y0 + 2], [X0 + 2, Y1 - 3], [X1 - 3, Y1 - 3]]) this.put('pot_tree_g', x, y);
    this.scatter(r, d.x0, d.y0, d.x1, d.y1, 0.06, ['tree_round', 'tall_tree', 'tree_orange', 'bush', 'pine'], [G.GRASS], 1);
    this.labels.push({ text: v.name, x: cx, y: Y0 - 1, venue: true });
    this.venues.push({ name: v.name, x: v.x, y: v.y, plaza: [X0 * CELL, Y0 * CELL, X1 * CELL, Y1 * CELL], core: { x: v.x, y: v.y, r: 50 }, bay: v.bay,
      spots: { pitch: { x: mid(cx), y: mid(cy - 12) }, duel: duel.map(([x, y]) => ({ x: mid(x), y: mid(y) })), poach: { x: mid(cx - 13), y: mid(cy + 11) },
        demo: { x: v.x, y: v.y }, dropoff: v.bay.stop } });
  }
  campus(r, d) {
    const theme = CAMPUS[d.id], b = ((d.j - 1) >> 1) * 3 + ((d.i - 1) >> 1);
    this.fillLand(d.x0, d.y0, d.x1, d.y1, G.GRASS);
    let x0 = N, y0 = N, x1 = 0, y1 = 0;
    for (let y = d.y0; y < d.y1; y++) for (let x = d.x0; x < d.x1; x++) if (inBuilding(x, y) === b) {
      this.set(x, y, G.ROOF); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
    }
    const roof = (x, y) => this.g(x, y) === G.ROOF;
    for (let y = y0; y < y1; y++) {                         // the footprint as walls: one strip per row (drawn as ground)
      let x = x0; while (x < x1) { if (!roof(x, y)) { x++; continue; } let e = x; while (e < x1 && roof(e, y)) e++; this.objects.push({ n: 'podium', x, y, w: e - x, h: 1, k: 'building', podium: true }); x = e; }
    }
    const cx = (x0 + x1) >> 1;
    for (let y = d.y0; y < d.y1; y++) for (let x = d.x0; x < d.x1; x++) {
      if (!roof(x, y)) { let near = false; for (let j = -2; j <= 2 && !near; j++) for (let i = -2; i <= 2; i++) if (roof(x + i, y + j)) { near = true; break; } if (near) this.fillLand(x, y, x + 1, y + 1, G.PLAZA); continue; }
      let edge = !roof(x, y + 1) || !roof(x, y + 2);
      for (let j = -1; j <= 1 && !edge; j++) for (let i = -1; i <= 1; i++) if (!roof(x + i, y + j)) { edge = true; break; }
      if (edge) this.occ[y * N + x] = 1;
      if (!roof(x, y + 1) && Math.abs(x - cx + 0.5) < 2) this.doors.add(y * N + x);
    }
    const mx = (d.x0 + d.x1) >> 1, my = (d.y0 + d.y1) >> 1;
    for (const k of [mx - 1, mx]) { this.fillLand(k, d.y0, k + 1, d.y1, G.BRICK, [G.GRASS]); }
    for (const k of [my - 1, my]) { this.fillLand(d.x0, k, d.x1, k + 1, G.BRICK, [G.GRASS]); }
    this.only = G.ROOF;
    let row = y0 + 3;
    for (const n of theme.first) {                          // landmarks first, as high on the roof as they fit
      const s = this.cat[n]; let done = false;
      for (let y = row; y + s.h < y1 - 2 && !done; y++) for (let x = cx - (s.w >> 1), k = 0; k < 14 && !done; k++, x += k % 2 ? k : -k) if (this.put(n, x, y)) { done = true; row = y + s.h + 1; }
    }
    this.rowPack(r, x0 + 1, y0 + 2, x1 - 1, y1 - 2, theme.fill, { gap: r2 => 1 + r2.int(2), rowGap: 1 });
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      if (!roof(x, y) || this.occ[y * N + x] || !r.chance(0.05)) continue;
      const n = r.pick(theme.roof), s = this.cat[n]; if (this.free(x, y - 1, s.w, s.h + 1)) this.put(n, x, y);
    }
    this.only = null;
    this.scatter(r, d.x0, d.y0, d.x1, d.y1, 0.05, ['tree_round', 'tall_tree', 'bush', 'pot_tree_g'], [G.GRASS], 1);
    this.scatter(r, d.x0, d.y0, d.x1, d.y1, 0.03, ['bench', 'bike_rack', 'lamp', 'planter'], [G.PLAZA], 1);
  }
  greenway(r, d) {
    this.fillLand(d.x0, d.y0, d.x1, d.y1, G.GRASS);
    const mx = (d.x0 + d.x1) >> 1, my = (d.y0 + d.y1) >> 1;
    this.fillLand(mx + 1, d.y0, mx + 2, d.y1, G.BIKE); this.fillLand(d.x0, my + 1, d.x1, my + 2, G.BIKE);
    this.fillLand(mx - 1, d.y0, mx + 1, d.y1, G.BRICK); this.fillLand(d.x0, my - 1, d.x1, my + 1, G.BRICK);
    this.fillLand(mx - 3, my - 3, mx + 4, my + 4, G.TILE);
    this.put('planter', mx - 3, my - 4); this.put('planter', mx + 2, my - 4); this.put('info_sign', mx + 3, my + 3); this.put('pot_tree_o', mx - 3, my + 3);
    const quads = [[d.x0, d.y0, mx - 1, my - 1], [mx + 2, d.y0, d.x1, my - 1], [d.x0, my + 2, mx - 1, d.y1], [mx + 2, my + 2, d.x1, d.y1]];
    const pond = hash2(d.i, d.j, 5) % 4, kinds = ['orchard', 'meadow', 'garden', 'woods', 'picnic'];
    quads.forEach(([x0, y0, x1, y1], q) => {
      const kind = q === pond && hash2(d.i, d.j, 6) % 3 ? 'pond' : kinds[hash2(d.i * 7 + q, d.j, 8) % kinds.length];
      this[kind](r, x0 + 2, y0 + 2, x1 - 2, y1 - 2);
    });
    for (let k = d.y0 + 3; k < d.y1 - 3; k += 7) { this.put('lamp', mx - 2, k - 1); if (k % 2) this.put('bench', mx + 2, k); }
    for (let k = d.x0 + 3; k < d.x1 - 3; k += 7) { this.put('lamp', k, my - 3); if (k % 2) this.put('bench', k, my + 2); }
    for (const [x, y] of [[mx + 2, d.y0 + 1], [mx + 2, d.y1 - 2], [d.x0 + 1, my + 2], [d.x1 - 3, my + 2]]) this.put('bike_rack', x, y);
  }
  // greenway quadrant fillings
  pond(r, x0, y0, x1, y1) {          // a walkable fountain square: the server has no water here
    const cx = (x0 + x1) >> 1, cy = (y0 + y1) >> 1, rx = Math.max(3, ((x1 - x0) >> 1) - 4), ry = Math.max(3, ((y1 - y0) >> 1) - 5);
    const inside = (x, y, grow) => (x - cx) ** 2 * (ry + grow) ** 2 + (y - cy) ** 2 * (rx + grow) ** 2 <= (rx + grow) ** 2 * (ry + grow) ** 2;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      if (this.g(x, y) !== G.GRASS) continue;
      if (inside(x, y, -2)) this.ground[y * N + x] = G.TILE; else if (inside(x, y, 0)) this.ground[y * N + x] = G.STONES; else if (inside(x, y, 1)) this.ground[y * N + x] = G.FLOWERS;
    }
    this.put('planter', cx - 1, cy); this.put('planter', cx + 1, cy);
    for (const [dx, dy] of [[-rx + 2, 0], [rx - 3, 0], [0, -ry + 2], [0, ry - 2]]) this.put('bench', cx + dx, cy + dy);
    this.scatter(r, x0, y0, x1, y1, 0.08, ['tall_tree', 'tall_tree_o', 'bush', 'tree_round'], [G.GRASS], 1);
  }
  orchard(r, x0, y0, x1, y1) {
    const n = r.chance(0.5) ? 'tree_orange' : 'tree_round';
    for (let y = y0 + 1; y + 2 <= y1; y += 4) for (let x = x0 + 1; x < x1; x += 3) this.put((x + y) % 7 ? n : 'tree_round', x, y);
    this.scatter(r, x0, y0, x1, y1, 0.02, ['picnic_table', 'beehive'], [G.GRASS], 1);
  }
  meadow(r, x0, y0, x1, y1) {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (this.g(x, y) === G.GRASS && hash2(x >> 2, y >> 2, 11) % 3 === 0 && hash2(x, y, 12) % 4) this.ground[y * N + x] = G.FLOWERS;
    this.scatter(r, x0, y0, x1, y1, 0.03, ['tree_round', 'tall_tree', 'beehive', 'sprouts', 'boulder'], [G.GRASS, G.FLOWERS], 1);
  }
  garden(r, x0, y0, x1, y1) {
    for (let y = y0 + 1; y + 4 <= y1; y += 6) for (let x = x0 + 1; x + 7 <= x1; x += 9) {
      for (let j = y; j < y + 3; j++) for (let i = x; i < x + 6; i++) if (this.g(i, j) === G.GRASS) this.ground[j * N + i] = G.FIELD;
      this.put('plank_fence', x, y + 3); this.put('plank_fence', x + 3, y + 3);
    }
    this.scatter(r, x0, y0, x1, y1, 0.03, ['signpost', 'log', 'bush', 'tree_orange'], [G.GRASS], 1);
  }
  woods(r, x0, y0, x1, y1) {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const grove = hash2(x >> 3, y >> 3, 9) % 3 !== 0;
      if (this.g(x, y) === G.GRASS && r.chance(grove ? 0.3 : 0.04)) { const n = r.pick(['pine', 'pine_o', 'tall_tree', 'tall_tree_o', 'tree_round', 'bush', 'mushrooms']), s = this.cat[n]; if (this.free(x, y - 1, s.w, s.h + 1)) this.put(n, x, y); }
    }
  }
  picnic(r, x0, y0, x1, y1) {
    this.scatter(r, x0, y0, x1, y1, 0.025, ['picnic_table', 'picnic_table', 'bench'], [G.GRASS], 2);
    for (let x = x0; x < x1; x += 3) { this.put('tree_round', x, y0); this.put('tall_tree', x, y1 - 2); }
  }
  outskirts(r) {
    const zones = [[0, 0, N, CITY[0]], [0, CITY[1], N, N], [0, CITY[0], CITY[0], CITY[1]], [CITY[1], CITY[0], N, CITY[1]]];
    for (const [x0, y0, x1, y1] of zones) {
      for (let y = y0; y < y1; y += 12) for (let x = x0; x < x1; x += 12) {
        const h = hash2(x, y, 21) % 10, w = Math.min(12, x1 - x), hh = Math.min(12, y1 - y);
        if (h < 4) {                                                         // field with crop rows and a fence
          const fx0 = x + 1, fy0 = y + 1, fx1 = x + w - 1, fy1 = y + hh - 2;
          for (let j = fy0; j < fy1; j++) for (let i = fx0; i < fx1; i++) if (this.g(i, j) === G.GRASS && !this.fixed[j * N + i]) this.ground[j * N + i] = G.FIELD;
          for (let i = fx0; i + 3 <= fx1; i += 3) this.put('fence_h', i, fy1);
          if (h === 0) this.put('beehive', fx0, fy0 - 1);
        } else if (h < 8) {                                                  // forest
          for (let j = y; j < y + hh; j++) for (let i = x; i < x + w; i++) if (r.chance(0.45)) this.put(r.pick(['pine', 'pine', 'pine_o', 'tree_round', 'bush']), i, j);
        } else this.scatter(r, x, y, x + w, y + hh, 0.06, ['tree_round', 'bush', 'mushrooms', 'sprouts', 'boulder']);
      }
    }
  }
  /** Lamps and trees in rhythm along the sidewalks, trees and shrubs on the ring medians; never at junctions or driveways. */
  streetProps(r) {
    const nearJunction = t => AVES.some(R => t >= R.a - 2 && t < R.a + R.w + 2);
    for (const R of AVES) for (let t = CITY[0] + 4; t < CITY[1] - 4; t++) {
      if (nearJunction(t) || nearJunction(t - 1)) continue;
      const beat = (t - R.a) % 6;
      if (beat === 0) for (const side of [R.a, R.a + R.w - 1]) {
        const n = (t >> 1) % 3 ? 'tall_tree' : 'lamp';
        if (this.fixed[t * N + side] === 2 && this.fixed[(t - 1) * N + side] === 2) this.put(n, side, t - 1, null, true);
        if (this.fixed[side * N + t] === 2) this.put(side === R.a ? n : 'pot_tree_g', t, side === R.a ? side - 1 : side, null, true) || this.put('pot_tree_g', t, side, null, true);
      }
      if (beat === 3 && hash2(R.a, t, 3) % 4 === 0) for (const side of [R.a, R.a + R.w - 1]) {
        if (this.fixed[t * N + side] === 2) this.put(r.pick(['bin', 'hydrant']), side, t, null, true);
        if (this.fixed[side * N + t] === 2) this.put(r.pick(['bin', 'hydrant', 'bike_rack']), t, side, null, true);
      }
      if (R.w === 8 && t % 4 === 0) {
        const n = (t >> 2) % 2 ? 'tall_tree' : 'bush';
        if (this.fixed[t * N + R.a + 3] === 3) this.put(n, R.a + 3 + ((t >> 2) & 1), n === 'bush' ? t : t - 1, null, true);
        if (this.fixed[(R.a + 3) * N + t] === 3) this.put(n, t, R.a + 3 + (n === 'bush' ? 1 : 0), null, true);
      }
    }
    void r;
  }
}
export function buildCity(catalog) { return new CityPlan(catalog).build(); }
