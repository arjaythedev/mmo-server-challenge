// City traffic: client-only scenery, never sent by the server and never blocking anyone.
// Cars drive straight along all fourteen avenues, edge to edge, right-hand traffic, two lanes each way. Everything is a
// pure function of the clock, so every player sees the same cars:
//   - one global light cycle (P s): east-west traffic owns the junctions in the first half, north-south in the second;
//   - avenues are ~60 cells apart (59 to 61) and cars do 5 cells/s, so a car that crosses one junction on green reaches the
//     next one about one cycle later, on green again (a green wave): cars never stop and never meet;
//   - each lane releases a platoon every cycle: up to SLOTS slots whose occupancy and vehicle type are hashed from
//     (lane, cycle, slot); each lane's start time is solved once so every junction crossing sits inside its green half.
// Only cars near the camera are drawn (a small sprite pool).
// Status cars (tier 2 exec, tier 3 unicorn, see rides.js) glow and twinkle.
//   const traffic = new Traffic(scene);  traffic.update(cam.worldView, nowSeconds, hotspot|null, overlayGraphics)
//   LANES, P, carsAt(t) are exported for test/art/traffic_sim.mjs
import { CELL_PX, hash2, AVES, N } from './cityplan.js';
import { FEST_R } from './festival.js';
import { K } from './assets.js';
import { tierOf, sparkle } from './rides.js';

export const P = 20;                     // light cycle: SPEED x P = 60 cells, the avenue spacing, so the green wave holds
const SPEED = 3, SLOTS = 3, SLOT_GAP = 1.4, START = -3, END = N + 3, RUN = (END - START) / SPEED, CAR = 3;                 // 3 cells/s = 75 units/s: under the server walking cap, so ride cars (RIDE_SPEED) can keep clear
const TYPES = [['sedan_red', 6], ['sedan_blue', 6], ['sedan_green', 4], ['sedan_grey', 6], ['hatch_orange', 4], ['hatch_teal', 4], ['taxi', 4],
  ['robotaxi', 3], ['van', 3], ['foodtruck', 2], ['bus', 2], ['limo', 1], ['scooter', 3], ['sports_red', 2], ['supercar_gold', 1]];
const TOTAL = TYPES.reduce((a, [, w]) => a + w, 0);
/** Times (s after the platoon leader enters) a car of this lane is inside each junction box, front in to tail out. */
function windows(ln) {
  const out = [], fwd = ln.dir === 'right' || ln.dir === 'down';
  for (const R of AVES) {
    const lo = R.a, hi = R.a + R.w;                              // box along the direction of travel, in cells
    const sIn = fwd ? lo - START : END - hi, sOut = (fwd ? hi - START : END - lo) + CAR;
    for (let i = 0; i < SLOTS; i++) out.push([sIn / SPEED + i * SLOT_GAP, sOut / SPEED + i * SLOT_GAP]);
  }
  return out;
}
/** Smallest start offset that puts every crossing inside the lane's green half with the widest margin. */
function solve(ln) {
  const w = windows(ln), g0 = ln.axis === 'h' ? 0 : P / 2;
  let best = 0, bestM = -Infinity;
  for (let k = 0; k < P * 20; k++) {
    const ph = k / 20; let m = Infinity;
    for (const [a, b] of w) { const s = ((a + ph - g0) % P + P) % P, e = s + (b - a); m = Math.min(m, s, P / 2 - e); }
    if (m > bestM + 1e-9) { bestM = m; best = ph; }
  }
  return { phase0: best, margin: bestM };
}
// lanes: right-hand traffic. Vertical: southbound on the west half (a+1, a+2), northbound on the east half.
// Horizontal: westbound on the north half (a+1, a+2), eastbound on the south half.
export const LANES = [];
for (const R of AVES) {
  const w = R.w;
  for (const [axis, line, dir] of [['h', R.a + 1, 'left'], ['h', R.a + 2, 'left'], ['h', R.a + w - 3, 'right'], ['h', R.a + w - 2, 'right'],
    ['v', R.a + 1, 'down'], ['v', R.a + 2, 'down'], ['v', R.a + w - 3, 'up'], ['v', R.a + w - 2, 'up']]) {
    const ln = { id: LANES.length, axis, line, dir }; Object.assign(ln, solve(ln)); LANES.push(ln);
  }
}
function vehicleType(h) { let r = h % TOTAL; for (const [n, w] of TYPES) { if (r < w) return n; r -= w; } return TYPES[0][0]; }
/** The cars of one lane at time t, optionally only those whose front is within [a0, a1] along the lane (art px). */
export function* laneCarsAt(ln, t, a0 = -Infinity, a1 = Infinity) {
  const fwd = ln.dir === 'right' || ln.dir === 'down', base = ln.phase0;
  let k0 = Math.floor((t - RUN - P * 2) / P), k1 = Math.floor(t / P);
  if (a0 > -Infinity) {                                      // only the cycles whose cars can be in [a0, a1] now
    const c0 = a0 / CELL_PX, c1 = a1 / CELL_PX, s0 = fwd ? c0 - START : END - c1, s1 = fwd ? c1 - START : END - c0;
    k0 = Math.max(k0, Math.floor((t - s1 / SPEED - base - SLOT_GAP * (SLOTS - 1)) / P) - 1); k1 = Math.min(k1, Math.ceil((t - s0 / SPEED - base) / P) + 1);
  }
  for (let k = k0; k <= k1; k++) for (let i = 0; i < SLOTS; i++) {
    const h = hash2(ln.id * 131 + i, k, 77); if (h % 100 >= 30) continue;              // ~30% of slots hold a car
    const s = (t - (k * P + ln.phase0 + i * SLOT_GAP)) * SPEED; if (s < 0 || s > END - START) continue;
    const type = vehicleType(h >>> 8), along = (fwd ? START + s : END - s) * CELL_PX, across = (ln.line + 0.5) * CELL_PX;
    if (along < a0 || along > a1) continue;
    yield ln.axis === 'h' ? { type, x: along, y: across, dir: ln.dir, lane: ln.id, s } : { type, x: across, y: along, dir: ln.dir, lane: ln.id, s };
  }
}
/** Every car on the road at time t (seconds): { type, x, y, dir, lane, s } in art px; x, y = front bumper on the lane centre. */
export function* carsAt(t) { for (const ln of LANES) yield* laneCarsAt(ln, t); }
export const TRAFFIC_SPEED = SPEED * CELL_PX;                 // art px per second
/** Bumper-to-bumper length of a vehicle along the road, art px. */
const LEN = { bus: 48, limo: 44, foodtruck: 34, van: 32, hatch_orange: 24, hatch_teal: 24, sports_red: 26, scooter: 14 };
export const carLen = type => LEN[type] || 28;
// Yielding (client-side, a pure function of the clock and the rides): a city car in a curb lane that comes up behind a
// ride car standing in that lane (a pickup, a drop-off) swings into the next lane over to pass it, then back.
// stops: [{ axis, line, dir, a0, a1, age, left }]  the standing ride cars, a0-a1 their extent along the lane (art px),
// age the seconds since each stopped and left the seconds until it pulls away. Only a car that would come up to it
// before it pulls away swings (one that was already ahead of it, or will not reach it in time, carries on as it was).
export const YIELD_ZONE = 40, REACH = 4;
const smooth = u => u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u);
export function yieldShift(c, stops) {
  let u = 0; if (!stops || !stops.length) return 0;
  const ln = LANES[c.lane], fwd = c.dir === 'right' || c.dir === 'down', len = carLen(c.type), front = ln.axis === 'h' ? c.x : c.y;
  for (const o of stops) {
    if (o.axis !== ln.axis || o.line !== ln.line || o.dir !== c.dir) continue;
    const d = fwd ? o.a0 - front : front - o.a1;                // gap from my front to its tail
    const e = fwd ? (front - len) - o.a1 : o.a0 - (front + len);  // how far my tail is past its front
    if (e - (o.age || 0) * TRAFFIC_SPEED > -0.01) continue;       // already ahead of it when it stopped: no swing
    if (o.left !== undefined && d - o.left * TRAFFIC_SPEED >= REACH) continue;   // it pulls away before we reach it
    let v = 0;
    if (e > 0) v = 1 - smooth(e / YIELD_ZONE);
    else if (d < YIELD_ZONE) v = d <= 8 ? 1 : smooth((YIELD_ZONE - d) / (YIELD_ZONE - 8));
    u = Math.max(u, v);
  }
  return u;
}
/** The way a yielding car swings: towards the next lane in its own direction (the curb lanes are a+1 and a+w-2). */
export const yieldSide = dir => dir === 'down' || dir === 'left' ? 1 : -1;
/** A city car's footprint (art px) at time t, with any yield shift: { x0, y0, x1, y1 }. */
export function carRect(c, stops) {
  const len = carLen(c.type), sh = yieldShift(c, stops) * CELL_PX * yieldSide(c.dir), w = 7;
  switch (c.dir) {
    case 'right': return { x0: c.x - len, x1: c.x, y0: c.y - w + sh, y1: c.y + w + sh };
    case 'left': return { x0: c.x, x1: c.x + len, y0: c.y - w + sh, y1: c.y + w + sh };
    case 'down': return { x0: c.x - w + sh, x1: c.x + w + sh, y0: c.y - len, y1: c.y };
    default: return { x0: c.x - w + sh, x1: c.x + w + sh, y0: c.y, y1: c.y + len };
  }
}

export class Traffic {
  constructor(scene) {
    this.scene = scene; this.pool = []; this.glows = []; this.meta = scene.cache.json.get('vehicles_meta') || {};
  }
  /** Every car on the road at time t (seconds): { type, x, y, dir, len } in art px; x, y = front bumper on the lane centre. */
  *cars(t) { yield* carsAt(t); }
  update(view, t, hot, g, stops = null) {                  // stops: standing ride cars to pass (rides.js rideStops)
    const tex = this.scene.textures; if (!tex.exists('vehicles')) return;
    const m = 48, fr = Math.floor(t * 8) % 2, hx = hot ? hot.x * K : 0, hy = hot ? hot.y * K : 0, hr = (FEST_R + 3) * CELL_PX;
    let n = 0;
    for (const c of this.cars(t)) {
      if (c.x < view.x - m || c.x > view.right + m || c.y < view.y - m || c.y > view.bottom + m) continue;
      let alpha = 1;
      if (hot) { const d = Math.hypot(c.x - hx, c.y - hy); if (d < hr) continue; alpha = Math.min(1, (d - hr) / 24); }
      const spr = this.pool[n] || (this.pool[n] = this.scene.add.image(0, 0, 'vehicles', `${c.type}_${c.dir}_0`));
      const glow = this.glows[n] || (this.glows[n] = this.scene.add.image(0, 0, 'glow').setBlendMode(Phaser.BlendModes.ADD)); n++;
      spr.setVisible(true).setAlpha(alpha).setFrame(`${c.type}_${c.dir}_${fr}`);
      const w = spr.width, h = spr.height;
      if (c.dir === 'right') spr.setOrigin(1, 1).setPosition(c.x + 1, c.y + 9);     // wheels on the lane's lower edge
      else if (c.dir === 'left') spr.setOrigin(0, 1).setPosition(c.x - 1, c.y + 9);
      else if (c.dir === 'down') spr.setOrigin(0.5, 1).setPosition(c.x, c.y);
      else spr.setOrigin(0.5, 0).setPosition(c.x, c.y);
      const sh = stops ? yieldShift(c, stops) * CELL_PX * yieldSide(c.dir) : 0;
      if (sh) { if (c.dir === 'right' || c.dir === 'left') spr.y += sh; else spr.x += sh; }
      spr.setDepth(spr.y + (spr.originY === 1 ? 0 : h) - 0.2); void w;
      const tier = tierOf(c.type), cx = spr.x + (0.5 - spr.originX) * w, cy = spr.y + (0.5 - spr.originY) * h;
      glow.setVisible(tier >= 2).setPosition(cx, cy + 2).setDepth(spr.depth - 0.1).setTint(tier >= 3 ? 0xfdbe53 : 0x76e4ff).setScale(c.dir === 'right' || c.dir === 'left' ? 1.6 : 0.9, c.dir === 'right' || c.dir === 'left' ? 0.8 : 1.4).setAlpha(alpha * (0.4 + 0.15 * Math.sin(t * 4)));
      if (tier >= 2 && g) sparkle(g, cx, cy - 4, t, c.x + c.y, tier >= 3);
    }
    for (let i = n; i < this.pool.length; i++) { this.pool[i].setVisible(false); this.glows[i].setVisible(false); }
  }
}

// Air traffic: aircraft crossing the sky on straight diagonal lines, edge to edge, high above everything.
// One departs every SKY_GAP seconds; its entry point, heading and type are hashed from its slot, so every player sees
// the same sky. Status aircraft (tier 2 / 3) glow and twinkle like status cars.
//   const sky = new AirTraffic(scene);  sky.update(cam.worldView, nowSeconds, overlayGraphics)
const SKY_GAP = 2.5, SKY_SPEED = 260, SKY_LIFT = 40, WORLD_PX = 400 * CELL_PX;
const SKY_TYPES = [['drone', 5], ['prop', 5], ['heli', 4], ['blimp', 2], ['heli_black', 2], ['jet', 3], ['jet_gold', 1]];
const SKY_TOTAL = SKY_TYPES.reduce((a, [, w]) => a + w, 0);
const DIAG = [[1, 1], [-1, 1], [-1, -1], [1, -1]], HEAD = [1, 3, 5, 7];    // SE, SW, NW, NE as rides.js headings
export function skyAt(t) {
  const out = [], life = WORLD_PX * 1.5 / (SKY_SPEED * K), k1 = Math.floor(t / SKY_GAP);
  for (let k = Math.floor((t - life) / SKY_GAP); k <= k1; k++) {
    const h = hash2(k, 9, 31), d = h % 4, [dx, dy] = DIAG[d], start = ((h >>> 4) % 1000) / 1000 * WORLD_PX;
    let r = (h >>> 14) % SKY_TOTAL, type = SKY_TYPES[0][0]; for (const [n, w] of SKY_TYPES) { if (r < w) { type = n; break; } r -= w; }
    const x0 = (h >>> 12) & 1 ? start : (dx > 0 ? -60 : WORLD_PX + 60), y0 = (h >>> 12) & 1 ? (dy > 0 ? -60 : WORLD_PX + 60) : start;
    const s = (t - k * SKY_GAP) * SKY_SPEED * K / Math.SQRT2; if (s < 0) continue;
    const x = x0 + dx * s, y = y0 + dy * s; if (x < -80 || y < -80 || x > WORLD_PX + 80 || y > WORLD_PX + 80) continue;
    out.push({ type, x, y, heading: HEAD[d], id: k });                    // art px
  }
  return out;
}
export class AirTraffic {
  constructor(scene) { this.scene = scene; this.pool = []; }
  update(view, t, g) {
    if (!this.scene.textures.exists('vehicles')) return;
    const spin = Math.floor(t * 12) % 2; let n = 0;
    for (const a of skyAt(t)) {
      if (a.x < view.x - 80 || a.x > view.right + 80 || a.y < view.y - 80 || a.y > view.bottom + 120) continue;
      const s = this.pool[n] || (this.pool[n] = { body: this.scene.add.image(0, 0, 'vehicles', 'jet_a0_0').setDepth(1e5 - 6),
        shadow: this.scene.add.image(0, 0, 'vehicles', 'jet_s0').setTint(0x1e1432).setAlpha(0.16).setDepth(-3e5),
        glow: this.scene.add.image(0, 0, 'glow').setBlendMode(Phaser.BlendModes.ADD).setDepth(1e5 - 6.1) }); n++;
      const tier = tierOf(a.type), x = a.x, y = a.y;
      s.body.setVisible(true).setFrame(`${a.type}_a${a.heading}_${spin}`).setPosition(x, y - SKY_LIFT);
      s.shadow.setVisible(true).setFrame(`${a.type}_s${a.heading}`).setPosition(x + 12, y - 2);
      s.glow.setVisible(tier >= 2).setPosition(x, y - SKY_LIFT).setTint(tier >= 3 ? 0xfdbe53 : 0x76e4ff).setScale(1.3).setAlpha(0.45 + 0.15 * Math.sin(t * 4));
      if (tier >= 2 && g) sparkle(g, x, y - SKY_LIFT, t, a.id, tier >= 3);
    }
    for (let i = n; i < this.pool.length; i++) { const s = this.pool[i]; s.body.setVisible(false); s.shadow.setVisible(false); s.glow.setVisible(false); }
  }
}
