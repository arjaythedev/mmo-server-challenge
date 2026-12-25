// The island's lay of the land, in cells: the coast, the five regions and the marsh, the water (sea, bays, lakes, the
// Leaf river), the volcano's lava fields, the ground of each region and the roads between the villages. Villages
// (villages.mjs) and props (nature.mjs) come after; the rings of shore ground and the fill fix-up last (finish()).

import { sites } from './shrines.mjs';
import { G, L, R, SHORE, WS, World, band, disc, fbm, fourwinds, h, spline } from './model.mjs';

const C = 199.5;
const toCell = ([x, y]) => [x / 25, y / 25];

/** Water or lava in a blob: a disc of radius r whose edge wanders with noise. */
function blob(w, cx, cy, r, seed, set) {
  const n = fbm(seed, 6, 2);
  for (const [x, y, d] of disc(cx, cy, r * 1.4)) if (d / r + (n(x, y) - 0.5) * 0.7 < 1) set(x, y);
}

export function island() {
  const w = new World(), fw = fourwinds(), coast = fbm(11, 40, 4), warp = fbm(12, 60, 3), patch = fbm(13, 14, 3), rough = fbm(17, 16, 3);
  const villages = fw.places.villages.map((v) => ({ ...v, c: toCell(v.centre), lairC: toCell(v.lair) }));
  const hidden = toCell(fw.places.hidden.centre), marsh = fw.yokai.marsh.map((v) => v / 25);

  // The coast: a rounded square, ragged by noise, with land kept round every lair and village.
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
    const r = ((Math.abs(x - C) / 190) ** 4 + (Math.abs(y - C) / 190) ** 4) ** 0.25;
    const west = x < 120 ? 0.035 : 0;
    if (r < 0.985 + (coast(x, y) - 0.5) * (0.12 + west)) w.region[w.i(x, y)] = R.HIDDEN;
  }
  for (const v of villages) for (const p of [v.c, v.lairC]) for (const [x, y] of disc(p[0], p[1], 13)) w.region[w.i(x, y)] = R.HIDDEN;

  // The regions: the Hidden Village's heart, the marsh's box, else the wind the cell lies toward.
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
    const i = w.i(x, y);
    if (w.region[i] === R.SEA) continue;
    const dx = x - C, dy = y - C, a = Math.atan2(dy, dx) + (warp(x, y) - 0.5) * 0.9, d = Math.hypot(dx, dy) + (warp(y, x) - 0.5) * 30 + (rough(x, y) - 0.5) * 22;
    const hw = (marsh[2] - marsh[0]) / 2, hh = (marsh[3] - marsh[1]) / 2, mx = (x - marsh[0] - hw) / hw, my = (y - marsh[1] - hh) / hh;
    if ((Math.abs(mx) ** 2.6 + Math.abs(my) ** 2.6) ** (1 / 2.6) + (rough(x, y) - 0.5) * 0.55 < 1.02) w.region[i] = R.MARSH;
    else if (d < 54) w.region[i] = R.HIDDEN;
    else { const k = Math.round(a / (Math.PI / 2)) & 3; w.region[i] = [R.LEAF, R.EMBER, R.TIDE, R.STORM][k]; }
  }

  // The sea, then its bays: Tide's harbour bay south-west of the village and a cove north of it.
  for (let i = 0; i < G * G; i++) if (w.region[i] === R.SEA) w.water[i] = WS.SEA;
  const sea = (x, y) => { const i = w.i(x, y); w.water[i] = WS.SEA; w.region[i] = R.SEA; };
  blob(w, 26, 232, 13, 21, sea);
  for (const [x, y] of band(spline([[8, 238], [20, 233], [30, 231]]), 6)) sea(x, y);
  blob(w, 18, 150, 9, 22, sea);

  // Lakes: a Water Step lake near every village, the river's spring, the marsh's pools and the Hidden Village's pond.
  const lake = (style) => (x, y) => { w.water[w.i(x, y)] = style; };
  const [tx, ty] = villages[1].c, [sx, sy] = villages[3].c, [lx, ly] = villages[2].c, [ex, ey] = villages[0].c;
  blob(w, tx + 3, ty - 34, 7, 31, lake(WS.SAND));
  blob(w, sx + 34, sy - 6, 10, 32, lake(WS.ICE));
  blob(w, sx - 64, sy - 1, 8, 33, lake(WS.ICE));
  blob(w, tx + 59, ty + 40, 6, 39, lake(WS.SAND));
  blob(w, tx + 3, ty + 70, 5, 30, lake(WS.SAND));
  blob(w, lx + 10, ly - 32, 6, 34, lake(WS.GRASS));
  blob(w, ex + 38, ey - 4, 6, 35, lake(WS.SAND));
  blob(w, hidden[0] + 14, hidden[1] + 13, 4, 36, lake(WS.GRASS));
  blob(w, 279, 116, 8, 37, lake(WS.GRASS));
  const pools = [[262, 262, 5], [296, 258, 3.5], [280, 290, 6], [295, 296, 4], [251, 296, 3.5], [264, 283, 5], [296, 272, 3]];
  pools.forEach(([x, y, r], k) => blob(w, x, y, r, 40 + k, lake(WS.PURPLE)));

  // The Leaf river: from the spring lake south past the village into the marsh.
  const river = spline([[280, 120], [292, 143], [285, 173], [294, 206], [279, 235], [262, 262]]);
  const wob = fbm(38, 10, 2);
  for (const [px, py] of river) for (const [x, y] of disc(px, py, 1.6 + wob(px, py) * 0.9)) if (w.region[w.i(x, y)] !== R.SEA) w.water[w.i(x, y)] = WS.GRASS;
  w.river = river;

  // The volcano: a caldera of lava west of the Ember village with a lava stream, and a field of pools to its east.
  const lava = (x, y) => { w.lava[w.i(x, y)] = 1; };
  blob(w, ex - 50, ey + 14, 9, 51, lava);
  for (const [x, y] of band(spline([[ex - 50, ey + 14], [ex - 60, ey + 26], [ex - 74, ey + 30]]), 1.6)) lava(x, y);
  blob(w, ex + 52, ey + 10, 5, 52, lava);
  blob(w, ex + 62, ey + 2, 3.5, 53, lava);
  blob(w, ex + 44, ey + 24, 4, 54, lava);
  w.volcano = [[ex - 50, ey + 14, 22], [ex + 54, ey + 12, 18]];

  ground(w, patch);
  roads(w, villages, hidden);
  w.villages = villages;
  w.hidden = hidden;
  w.fw = fw;
  return w;
}

/** Each region's ground with its patches, the beaches, and the volcanic rock round the lava. */
function ground(w, patch) {
  const coastD = distance(w, (i) => w.water[i] === WS.SEA, 12), p2 = fbm(14, 9, 2), sand = fbm(15, 5, 2);
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
    const i = w.i(x, y);
    if (w.region[i] === R.SEA) continue;
    const p = patch(x, y), q = p2(x, y);
    let g;
    switch (w.region[i]) {
      case R.STORM: g = p > 0.62 ? L.SNOWB : L.SNOW; break;
      case R.LEAF: g = p > 0.58 ? L.DGRASS : L.GRASS; break;
      case R.EMBER: g = p > 0.6 ? L.SAND : L.LSAND; break;
      case R.TIDE: g = q > 0.64 ? L.LSAND : p > 0.68 ? L.DGRASS : L.GRASS; break;
      case R.HIDDEN: g = p > 0.42 ? L.DGRASS : L.GRASS; break;
      default: g = p > 0.55 ? L.DMUD : L.MUD;
    }
    if (coastD[i] <= (w.region[i] === R.TIDE ? 6 : 3) + sand(x, y) * 5 && w.region[i] !== R.MARSH) g = coastD[i] <= 1 || w.region[i] !== R.STORM ? L.LSAND : g;
    w.land[i] = g;
  }
  const lavaD = distance(w, (i) => w.lava[i], 8), rock = fbm(16, 6, 2);
  for (let i = 0; i < G * G; i++) if (!w.water[i] && lavaD[i] <= 3 + rock(i % G, (i / G) | 0) * 5) w.land[i] = lavaD[i] <= 5 ? L.ROCK : L.SAND;
}

/** Steps (8-neighbour) from the cells `from` picks, up to max. */
export function distance(w, from, max) {
  const d = new Uint8Array(G * G).fill(255), q = [];
  for (let i = 0; i < G * G; i++) if (from(i)) { d[i] = 0; q.push(i); }
  for (let k = 0; k < q.length; k++) {
    const i = q[k], x = i % G, y = (i / G) | 0;
    if (d[i] >= max) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy, j = ny * G + nx;
      if (nx >= 0 && ny >= 0 && nx < G && ny < G && d[j] === 255) { d[j] = d[i] + 1; q.push(j); }
    }
  }
  return d;
}

/** The road ground of a region: its blob's path. */
export const PATH = { [R.STORM]: L.SNOWB, [R.LEAF]: L.DIRT, [R.EMBER]: L.SAND, [R.TIDE]: L.DIRT, [R.HIDDEN]: L.DIRT, [R.MARSH]: L.DMUD };

/** Paves cells as road in the region's path ground; where it meets water it notes a crossing for a bridge. */
export function pave(w, cells, crossings = w.crossings) {
  for (const [x, y] of cells) {
    const i = w.i(x, y);
    if (w.lava[i] || w.region[i] === R.SEA) continue;
    if (w.water[i]) { crossings?.push([x, y]); continue; }
    w.road[i] = 1;
    w.land[i] = PATH[w.region[i]] ?? L.DIRT;
  }
}

/** A straight plank bridge three cells wide across the water at (cx, cy), along whichever axis crosses it shorter. */
export function bridge(w, cx, cy) {
  const run = (dx, dy) => { let n = 0; for (let k = -8; k <= 8; k++) if (w.in(cx + dx * k, cy + dy * k) && w.water[w.i(cx + dx * k, cy + dy * k)]) n++; return n; };
  const alongX = run(1, 0) <= run(0, 1), [ax, ay] = alongX ? [1, 0] : [0, 1], [px, py] = [ay, ax];
  let lo = 0, hi = 0;
  for (let o = -1; o <= 1; o++) for (const dir of [1, -1]) {
    let k = 0;
    while (Math.abs(k) < 12 && w.in(cx + ax * k + px * o, cy + ay * k + py * o) && w.water[w.i(cx + ax * k + px * o, cy + ay * k + py * o)]) k += dir;
    if (dir > 0) hi = Math.max(hi, k); else lo = Math.min(lo, k);
  }
  for (let o = -1; o <= 1; o++) for (let k = lo; k <= hi; k++) {
    const x = cx + ax * k + px * o, y = cy + ay * k + py * o;
    if (!w.in(x, y)) continue;
    const i = w.i(x, y);
    w.road[i] = 1;
    if (k === lo || k === hi) { if (!w.water[i]) { w.land[i] = PATH[w.region[i]] ?? L.DIRT; continue; } }
    w.deck[i] = 1;
  }
}

/** Roads from the Hidden Village to each clan village, and round the island between neighbouring villages. */
function roads(w, villages, hidden) {
  const bend = (a, b, k) => {
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, nx = -(b[1] - a[1]), ny = b[0] - a[0], l = Math.hypot(nx, ny), s = (h(k, 3, 9) - 0.5) * 0.25;
    return [a, [mx + (nx / l) * s * l, my + (ny / l) * s * l], b];
  };
  const routes = [];
  villages.forEach((v, k) => routes.push(bend(hidden, v.c, k)));
  const ring = [villages[3], villages[2], villages[0], villages[1]];
  ring.forEach((v, k) => {
    const n = ring[(k + 1) % 4], m = [(v.c[0] + n.c[0]) / 2, (v.c[1] + n.c[1]) / 2], out = [m[0] + (m[0] - C) * 0.35, m[1] + (m[1] - C) * 0.35];
    routes.push([v.c, out, n.c]);
  });
  sites.forEach(([x, y], i) => {
    const [a, b] = sites[(i + 1) % sites.length];
    const path = [0, 0.25, 0.5, 0.75, 1].map((t, j) => {
      const sway = t === 0 || t === 1 ? 0 : (h(i, j, 45) - 0.5) * 0.12;
      return [x + t * (a - x) - sway * (b - y), y + t * (b - y) + sway * (a - x)];
    });
    routes.push(path);
  });
  w.crossings = [];
  for (const r of routes) pave(w, band(spline(r), 1.1));
  w.routes = routes;
  // One bridge per crossing (its cells grouped), and a footbridge over the river every 30 cells or so.
  const seen = new Set();
  for (const [x, y] of w.crossings) {
    if (seen.has(`${x},${y}`)) continue;
    const group = w.crossings.filter(([a, b]) => Math.abs(a - x) <= 3 && Math.abs(b - y) <= 3);
    group.forEach(([a, b]) => seen.add(`${a},${b}`));
    bridge(w, Math.round(group.reduce((s, p) => s + p[0], 0) / group.length), Math.round(group.reduce((s, p) => s + p[1], 0) / group.length));
  }
  for (let k = 40; k < w.river.length - 20; k += 60) { const [cx, cy] = w.river[k]; if (!w.deck[w.i(Math.round(cx), Math.round(cy))]) bridge(w, Math.round(cx), Math.round(cy)); }
}

/**
 * The last ground pass: each water's shore ground in a ring round it (its blob draws that ground on the shore), and
 * any fill ground next to a lower ground turned to its blob's base, so every edge has a frame to draw it.
 */
export function finish(w) {
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
    const i = w.i(x, y);
    if (!w.water[i] || w.deck[i]) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const nx = x + dx, ny = y + dy;
      if (!w.in(nx, ny) || Math.abs(dx) + Math.abs(dy) > 3) continue;
      const j = w.i(nx, ny);
      if (!w.water[j] && !w.lava[j] && !w.road[j]) w.land[j] = SHORE[w.water[i]];
    }
  }
  for (let i = 0; i < G * G; i++) if (w.lava[i]) {
    const x = i % G, y = (i / G) | 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (w.in(x + dx, y + dy) && !w.lava[w.i(x + dx, y + dy)] && !w.water[w.i(x + dx, y + dy)]) w.land[w.i(x + dx, y + dy)] = L.ROCK;
  }
  for (let pass = 0; pass < 3; pass++) {
    const next = w.land.slice();
    for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
      const i = w.i(x, y), g = w.land[i], base = BASE_OF[g];
      if (!base || w.water[i] || w.lava[i]) continue;
      let low = false;
      for (let dy = -1; dy <= 1 && !low; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (!w.in(nx, ny)) continue;
        const j = w.i(nx, ny);
        if (w.water[j] && !w.deck[j]) { if (SHORE[w.water[j]] !== g) { low = true; break; } continue; }
        if (w.lava[j]) { low = true; break; }
        if (w.land[j] && w.land[j] < g && w.land[j] !== g) { low = true; break; }
      }
      if (low) next[i] = base;
    }
    w.land.set(next);
  }
}

/** The base whose blob a fill ground belongs to. */
export const BASE_OF = { [L.DMUD]: L.MUD, [L.LSAND]: L.SAND, [L.LPINK]: L.PINK, [L.DIRT]: L.GRASS, [L.DDIRT]: L.DGRASS, [L.SNOW]: L.SNOWB };
