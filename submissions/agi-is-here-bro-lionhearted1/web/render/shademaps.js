// World maps for the city shaders (render/shaders.js). Pure and deterministic: no Phaser, no DOM, so the shadow worker
// (render/shadework.js) and Node tests can use it too.
//
//   heights(plan, cat, S)  -> Float32Array S*S   how tall each spot is, in cells (S texels across the 400-cell city)
//   shadow(H, S, sun)      -> Uint8Array S*S     255 lit .. 0 in shadow: a ray from every texel towards the sun, marched
//                                                over the height field (soft edges from how close each ray passes)
//   statics(plan, cat, H, S) -> Uint8Array 400*400*4   R lamp and window light at night, G water, B ambient occlusion, A 255
//   sunAt(f)               -> where the sun or moon is and the colours, f = time of day 0..1 (0 = morning)
import { N, G } from './cityplan.js';

const TOWER = /tower/, TALL = /landmark|loft|hotel/;
/** Height of a catalog object in cells (rough 3/4-view heights: houses ~1.5, towers 4-6). */
function objHeight(n, s) {
  const tags = (s.tags || []).join(' ');
  if (s.kind === 'building') return TOWER.test(tags) ? 0.6 * s.h : TALL.test(tags) ? 0.5 * s.h : 0.48 * s.h;
  if (/lamp|power_pole/.test(n)) return 2.2;
  if (/dropoff_sign|signpost|stop_sign|info_sign/.test(n)) return 1.3;
  if (/statue|fest_gate|tent|bus_stop|job_board/.test(n)) return 1.5;
  if (/stage|booth|food_truck|car_|kiosk|chiller|fountain|solar/.test(n)) return 1.0;
  if (/bench|fence|planter|barrier|bike_rack|picnic|log|boulder|bin|hydrant|bollard|beehive|pot_tree/.test(n)) return 0.45;
  return 0.6;
}

export function heights(plan, cat, S) {
  const r = S / N, H = new Float32Array(S * S);
  const fill = (x0, y0, x1, y1, h) => {
    const a = Math.max(0, Math.floor(x0 * r)), b = Math.min(S, Math.ceil(x1 * r)), c = Math.max(0, Math.floor(y0 * r)), d = Math.min(S, Math.ceil(y1 * r));
    for (let y = c; y < d; y++) for (let x = a; x < b; x++) if (H[y * S + x] < h) H[y * S + x] = h;
  };
  const dome = (cx, cy, rad, h) => {                       // round crowns: tallest in the middle
    const R = rad * r, x0 = Math.max(0, Math.floor(cx * r - R)), x1 = Math.min(S - 1, Math.ceil(cx * r + R)), y0 = Math.max(0, Math.floor(cy * r - R)), y1 = Math.min(S - 1, Math.ceil(cy * r + R));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x + 0.5 - cx * r, y + 0.5 - cy * r) / Math.max(R, 0.5); if (d >= 1) continue;
      const v = h * Math.sqrt(1 - d * d); if (H[y * S + x] < v) H[y * S + x] = v;
    }
  };
  const roof = (x, y) => x >= 0 && y >= 0 && x < N && y < N && plan.ground[y * N + x] === G.ROOF;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++)                            // campus grounds: lawn, with a low wall round the edge
    if (roof(x, y) && (!roof(x - 1, y) || !roof(x + 1, y) || !roof(x, y - 1) || !roof(x, y + 1))) fill(x, y, x + 1, y + 1, 0.5);
  for (const o of plan.objects) {
    const s = cat[o.n]; if (!s || o.podium) continue;                                // footprint strips: ground level
    if (s.kind === 'tree') {
      if (/sprouts|mushrooms/.test(o.n)) continue;
      if (o.h >= 2) dome(o.x + 0.5, o.y + 0.75, 0.62, /tall/.test(o.n) ? 2.4 : 2.0);
      else dome(o.x + 0.5, o.y + 0.5, 0.46, /bush/.test(o.n) ? 0.6 : 1.1);
    } else if (/lamp|power_pole|sign/.test(o.n)) dome(o.x + 0.5, o.y + o.h - 0.25, 0.2, objHeight(o.n, s));   // thin poles: thin shadows
    else fill(o.x, o.y, o.x + o.w, o.y + o.h, objHeight(o.n, s));
  }
  return H;
}

const HMAX = 7;
/** Soft shadows by marching each texel's ray towards the light over the height field. sun = { dx, dy, el } (dx, dy:
 *  unit direction towards the light on the ground plane, y down; el: elevation in radians). maxCells caps how long a
 *  shadow can get (low sun). */
export function shadow(H, S, sun, { maxCells = 14, soft = 7 } = {}) {
  const r = S / N, out = new Uint8Array(S * S), tanE = Math.tan(Math.max(0.05, sun.el)), dx = sun.dx, dy = sun.dy;
  const steps = Math.ceil(maxCells * r);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const hp = H[y * S + x]; let vis = 1;
    for (let i = 1; i <= steps; i++) {
      const qx = (x + 0.5 + dx * i) | 0, qy = (y + 0.5 + dy * i) | 0; if (qx < 0 || qy < 0 || qx >= S || qy >= S) break;
      const t = i / r, z = hp + t * tanE; if (z > HMAX) break;
      const v = soft * (z - H[qy * S + qx]) / t; if (v < vis) { vis = v; if (vis <= 0) break; }
    }
    out[y * S + x] = vis <= 0 ? 0 : Math.round(vis * 255);
  }
  return out;
}

/** Night light (lamps, windows, campus fronts), water, ambient occlusion and height, one texel per cell. */
export function statics(plan, cat, H, S) {
  const L = new Float32Array(N * N), out = new Uint8Array(N * N * 4);
  const lamp = (cx, cy, R, k) => {
    for (let y = Math.max(0, Math.floor(cy - R)); y <= Math.min(N - 1, Math.ceil(cy + R)); y++) for (let x = Math.max(0, Math.floor(cx - R)); x <= Math.min(N - 1, Math.ceil(cx + R)); x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / R; if (d < 1) L[y * N + x] += k * (1 - d) * (1 - d);
    }
  };
  for (const o of plan.objects) {
    const s = cat[o.n]; if (!s) continue;
    if (/lamp/.test(o.n)) lamp(o.x + 0.5, o.y + o.h - 0.2, 4.2, 0.95);
    if (s.lights) for (const [lx, ly, w, h] of s.lights) lamp((o.x * 16 + lx + w / 2) / 16, (o.y * 16 + ly + h) / 16 + 0.7, 2.2, 0.32);
  }
  for (let y = 0; y < N - 1; y++) for (let x = 0; x < N; x++) {                      // campus gates: a lamp on each pillar of the long south wall
    const wall = x => plan.ground[y * N + x] === G.ROOF && plan.ground[(y + 1) * N + x] !== G.ROOF;
    if (!wall(x) || (x > 0 && wall(x - 1))) continue;
    let e = x; while (e < N && wall(e)) e++;
    if (e - x >= 8) { const c = (x + e) >> 1; lamp(c - 1.7, y + 1.2, 2.4, 0.45); lamp(c + 1.7, y + 1.2, 2.4, 0.45); }
  }
  const r = S / N, h = (x, y) => (x < 0 || y < 0 || x >= N || y >= N) ? 0 : H[Math.floor((y + 0.5) * r) * S + Math.floor((x + 0.5) * r)];
  const D = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, hp = h(x, y); let occ = 0;
    for (const [ax, ay] of D) for (const d of [1, 2]) occ += Math.max(0, Math.min(1, (h(x + ax * d, y + ay * d) - hp) / (d * 1.5))) / d;
    const g = plan.ground[i];
    out[i * 4] = Math.min(255, Math.round(L[i] * 255));
    out[i * 4 + 1] = g === G.WATER ? 255 : 0;
    out[i * 4 + 2] = Math.round(255 * (1 - 0.5 * Math.min(1, occ / 4)));
    out[i * 4 + 3] = Math.min(255, Math.round(hp * 20));                  // A: height (cells x 20), for High's sun-facing edges
  }
  return out;
}

// ---- time of day ----
// One day = 0..1: 0 morning, 0.27 noon, 0.55 evening, golden hour to 0.65, dusk to 0.72, night to 0.9, dawn to 1.
const KEYS = [   // f, ambient rgb, sun rgb (multiplied by its strength), lamps 0..1, golden 0..1
  [0.00, [0.66, 0.62, 0.70], [0.50, 0.40, 0.30], 0.15, 0.55],
  [0.08, [0.64, 0.66, 0.76], [0.42, 0.38, 0.28], 0.00, 0.10],
  [0.27, [0.63, 0.67, 0.78], [0.42, 0.38, 0.27], 0.00, 0.00],
  [0.50, [0.64, 0.66, 0.74], [0.44, 0.37, 0.25], 0.00, 0.15],
  [0.60, [0.66, 0.58, 0.58], [0.52, 0.34, 0.18], 0.10, 1.00],
  [0.67, [0.55, 0.52, 0.66], [0.25, 0.14, 0.10], 0.70, 0.60],
  [0.72, [0.50, 0.53, 0.72], [0.10, 0.11, 0.16], 1.00, 0.00],
  [0.90, [0.50, 0.53, 0.72], [0.10, 0.11, 0.16], 1.00, 0.00],
  [0.95, [0.60, 0.55, 0.68], [0.30, 0.20, 0.18], 0.60, 0.40],
  [1.00, [0.66, 0.62, 0.70], [0.50, 0.40, 0.30], 0.15, 0.55],
];
const lerp = (a, b, t) => a + (b - a) * t, lerp3 = (a, b, t) => a.map((v, i) => lerp(v, b[i], t));
/** Light at time of day f. The sun crosses from upper right (morning, shadows down-left) over the top (noon, short
 *  shadows straight down) to upper left (evening, long shadows down-right). At night the moon does the same, dimly. */
export function sunAt(f) {
  f = ((f % 1) + 1) % 1;
  let k = 0; while (KEYS[k + 1][0] < f) k++;
  const [f0, a0, s0, l0, g0] = KEYS[k], [f1, a1, s1, l1, g1] = KEYS[k + 1], t = (f - f0) / Math.max(1e-6, f1 - f0);
  // the sun is up from dawn (0.93) to sunset (0.67); the moon from 0.67 to 0.93. p = 0..1 across its sky
  const day = f < 0.67 || f >= 0.93, p = day ? ((f + 0.07) % 1) / 0.74 : (f - 0.67) / 0.26;
  const az = (25 + 130 * p) * Math.PI / 180;                       // angle of the light from +x, counter-clockwise (screen up)
  const el = (day ? 6 + 52 * Math.sin(Math.PI * p) : 22 + 16 * Math.sin(Math.PI * p)) * Math.PI / 180;
  return { f, amb: lerp3(a0, a1, t), sun: lerp3(s0, s1, t), lamps: lerp(l0, l1, t), golden: lerp(g0, g1, t),
    dx: Math.cos(az), dy: -Math.sin(az), el, moon: !day };
}
