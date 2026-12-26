// Rides: a player calls a flight from anywhere, or a car while standing on a main road (an avenue).
// Display only: the game decides who may ride, and when; this module turns a ride into an animation and tells the
// game where the rider is at any moment. No Phaser at module level, so the game (or Node) can import the maths.
//
// A ride: { id: playerId, mode: 'fly' | 'drive', type (vehicle, see vehicleFor), from: {x, y} (where the player stands),
//           path: [{x, y}, ...] (fly: [destination]; drive: roadPath(plan, from, to)), startAt: seconds, rank }
// Fly:   the aircraft drops in beside you, you hop in, it takes off, flies a straight line (usually diagonal),
//        lands, you hop out, it flies off.
// Drive: the car pulls up in the lane, (aura cars open their door), you get in, it drives the avenues in straight
//        lines, stops, you get out onto the pavement, it drives off.
//   rideState(ride, t) -> { phase, done, droppedOff, vehicle: { x, y, alt, heading (0-7, fly) | dir (drive), door, alpha },
//                           rider: { x, y, visible, dir, hop, walking } }          world units
//   rideEnd(ride) -> seconds when it is over;  vehicleFor(mode, rank, look) -> type;  auraFor(ride) -> null | 'cyan' | 'gold'
//   configureVehicles({ cars, planes, tiers })   which rank gets which vehicle (see VEHICLES below)
//   configureRides({ flySpeed, driveSpeed })   world units/s, default and max 100 (the server's walking cap)
//   onMainRoad(plan, x, y) -> boolean (pickups only);  roadPath(plan, from, to) -> lane points along the avenues, ending
//   in the venue's drop-off bay when `to` is on a venue's grounds (else at the lane point nearest `to`; plan is unused);
//   nearestRoad(x, y) -> the closest avenue sidewalk point
//   const layer = new RideLayer(scene); layer.update(rides, t, overlayGraphics)   draws vehicles, shadows, auras, dust
import { CELL, N, AVES, VENUES, DISTRICTS, G, inBuilding } from './cityplan.js';
import { K } from './assets.js';
import { planDriveSteps, partAt, stopOf, standAt, setRideCarSpeed } from './ridesim.js';

/** Keep vehicle animation moving forward through jitter in the server tick arrivals. */
export function smoothVehicleTime(previous, target, dt) {
  if (previous == null || target - previous > 1) return target;
  const error = target - (previous + dt);
  // Track small clock errors gradually so packet jitter doesn't visibly change vehicle speed.
  const rate = 1 + Math.max(-0.05, Math.min(0.05, error));
  // Limit extrapolation when the server clock stops advancing.
  return Math.max(previous, Math.min(target + 0.1, previous + dt * rate));
}

export const MAX_RIDE_SPEED = 100;                // world units/s: the server's walking cap, never exceeded
export let FLY_SPEED = MAX_RIDE_SPEED, DRIVE_SPEED = MAX_RIDE_SPEED;
/** Ride speeds in world units/s, clamped to MAX_RIDE_SPEED. City traffic runs at 75 units/s so ride cars can keep clear of it. */
export function configureRides({ flySpeed, driveSpeed } = {}) {
  const lim = v => Math.min(MAX_RIDE_SPEED, Math.max(20, v));
  if (flySpeed > 0) FLY_SPEED = lim(flySpeed);
  if (driveSpeed > 0) { DRIVE_SPEED = lim(driveSpeed); setRideCarSpeed(DRIVE_SPEED); }
}
const FLY = { arrive: 1.6, board: 0.8, takeoff: 1.2, land: 1.6, exit: 0.8, depart: 1.6 };
const DRIVE = { arrive: 1.4, open: 0.35, board: 0.6, close: 0.25, exit: 0.6, leave: 1.4 };
const PARK = 18;              // the aircraft sets down this far north of you (world units)
// Who rides what: editable from the game's config with configureVehicles({ cars, planes, tiers }).
//   cars[rank], planes[rank]   the cars / aircraft a player of that rank may get (their look picks one)
//   tiers   vehicle type -> status tier 0-3: 2 = cyan aura, 3 = gold aura; aura cars open their doors and aura
//           aircraft fold out boarding stairs
// Cars: scooter hatch_orange hatch_teal sedan_red sedan_blue sedan_green sedan_grey taxi van foodtruck bus robotaxi
//       sports_red limo supercar_gold.  Aircraft: drone prop heli blimp heli_black jet jet_gold.
export const VEHICLES = {
  cars: [['scooter', 'hatch_orange', 'hatch_teal'], ['sedan_red', 'sedan_blue', 'sedan_green', 'sedan_grey'], ['taxi', 'van', 'sedan_grey'],
    ['robotaxi', 'sports_red'], ['supercar_gold', 'limo']],
  planes: [['drone'], ['prop', 'drone'], ['heli', 'prop', 'blimp'], ['jet', 'heli_black'], ['jet_gold']],
  tiers: { scooter: 0, hatch_orange: 0, hatch_teal: 0, sedan_red: 1, sedan_blue: 1, sedan_green: 1, sedan_grey: 1, taxi: 1, van: 1,
    foodtruck: 1, bus: 1, robotaxi: 2, sports_red: 2, limo: 3, supercar_gold: 3,
    drone: 0, prop: 1, heli: 1, blimp: 1, heli_black: 2, jet: 2, jet_gold: 3 },
};
export function configureVehicles(cfg = {}) { for (const k of Object.keys(VEHICLES)) if (cfg[k]) VEHICLES[k] = k === 'tiers' ? { ...VEHICLES.tiers, ...cfg.tiers } : cfg[k]; }
export const tierOf = type => VEHICLES.tiers[type] ?? 0;

/** The vehicle a player of this rank gets (look picks among a rank's cars). */
export function vehicleFor(mode, rank = 0, look = 0) {
  const list = mode === 'fly' ? VEHICLES.planes : VEHICLES.cars, r = Math.max(0, Math.min(list.length - 1, rank | 0));
  return list[r][(look >>> 0) % list[r].length];
}
/** Status glow by the vehicle's tier: 2 cyan, 3 gold. */
export function auraFor(ride) {
  const lvl = tierOf(ride.type); return lvl >= 3 ? 'gold' : lvl >= 2 ? 'cyan' : null;
}

// ---- roads: G-greenways' fourteen avenues (cityplan AVES), edge to edge; each is a sidewalk, two lanes each way, a
// sidewalk (the 8-wide ring roads also have a planted median). Cars keep to the curb lane: southbound column a + 1,
// northbound a + w - 2, westbound row a + 1, eastbound a + w - 2. A ride to a venue ends in the venue's drop-off bay
// (VENUES[i].bay): it comes west along the avenue south of the venue, turns north into the bay, stops at the plaza's
// south edge, and leaves by the bay's west lane.
const cell = v => Math.floor(v / CELL), mid = c => (c + 0.5) * CELL;
const LANE = { down: R => R.a + 1, up: R => R.a + R.w - 2, left: R => R.a + 1, right: R => R.a + R.w - 2 };
const inRoad = (R, c) => c >= R.a && c < R.a + R.w;
/** Avenues under a cell: { v, h } (either can be null). */
function roadsAt(cx, cy) {
  if (cx < 0 || cy < 0 || cx >= N || cy >= N) return { v: null, h: null };
  return { v: AVES.find(R => inRoad(R, cx)) || null, h: AVES.find(R => inRoad(R, cy)) || null };
}
export function onMainRoad(plan, x, y) { const r = roadsAt(cell(x), cell(y)); return !!(r.v || r.h); }
const venueAt = p => VENUES.find(v => Math.abs(p.x - v.x) <= 27 * CELL && Math.abs(p.y - v.y) <= 27 * CELL);
const lim = c => Math.max(1, Math.min(N - 2, c));
/** Lane points from a pickup on an avenue to `to`: along the roads with right-angle turns at junctions; to a venue's
 *  drop-off bay when `to` is on a venue's grounds, else to the lane point nearest `to`. */
export function roadPath(plan, from, to) {
  const r = roadsAt(cell(from.x), cell(from.y)); if (!r.v && !r.h) return null;
  const v = venueAt(to);
  let goal;                                                       // { axis, R, at (cell along the road), dir (or null) }
  if (v) { const H = AVES[v.bay.road]; goal = { axis: 'v', R: AVES[AVES.findIndex(R => R.a > v.cx)], at: LANE.left(H), then: H }; }
  else {
    let best = null;
    for (const R of AVES) for (const axis of ['v', 'h']) {
      const across = axis === 'v' ? to.x : to.y, along = lim(cell(axis === 'v' ? to.y : to.x)), d = Math.abs(across - mid(R.a + R.w / 2 - 0.5));
      if (!best || d < best.d) best = { axis, R, at: along, d };
    }
    goal = best;
  }
  let bestPath = null;
  for (const axis of ['v', 'h']) {
    const S = r[axis]; if (!S) continue;
    const pts = route(axis, S, from, goal); if (!pts) continue;
    if (v) bayTail(pts, v);
    const len = pts.reduce((s, p, i) => i ? s + Math.abs(p.x - pts[i - 1].x) + Math.abs(p.y - pts[i - 1].y) : 0, 0);
    if (!bestPath || len < bestPath.len) bestPath = { pts, len };
  }
  return bestPath && bestPath.pts.filter((p, i, a) => !i || Math.hypot(p.x - a[i - 1].x, p.y - a[i - 1].y) >= 1);
}
// legs: [{ axis, R, to (cell along) }]; each leg's lane comes from its direction; corners where consecutive lanes cross
function route(axis, S, from, goal) {
  const pos = { x: cell(from.x), y: cell(from.y) }, legs = [];
  const centre = R => R.a + R.w / 2;
  if (axis === goal.axis && S === goal.R) legs.push({ axis, R: S, to: goal.at });
  else if (axis !== goal.axis) legs.push({ axis, R: S, to: centre(goal.R) }, { axis: goal.axis, R: goal.R, to: goal.at });
  else {                                                          // parallel roads: cross over on the perpendicular road nearest the goal
    const along = goal.at, X = AVES.reduce((b, R) => Math.abs(centre(R) - along) < Math.abs(centre(b) - along) ? R : b);
    legs.push({ axis, R: S, to: centre(X) }, { axis: axis === 'v' ? 'h' : 'v', R: X, to: centre(goal.R) }, { axis: goal.axis, R: goal.R, to: goal.at });
  }
  if (goal.then) legs.push({ axis: 'h', R: goal.then, to: null, dir: 'left' });
  // directions: from where the car is along each leg
  let cur = axis === 'v' ? pos.y : pos.x;
  for (let i = 0; i < legs.length; i++) {
    const L = legs[i], next = legs[i + 1];
    if (!L.dir) L.dir = L.axis === 'v' ? (L.to >= cur ? 'down' : 'up') : (L.to >= cur ? 'right' : 'left');
    L.lane = LANE[L.dir](L.R);
    cur = next ? L.lane : 0;
    if (next) next.from = L.lane;
  }
  const pts = [];
  const P = (L, along) => L.axis === 'v' ? { x: mid(L.lane), y: mid(along) } : { x: mid(along), y: mid(L.lane) };
  pts.push(legs[0].axis === 'v' ? { x: mid(legs[0].lane), y: from.y } : { x: from.x, y: mid(legs[0].lane) });
  for (let i = 0; i < legs.length; i++) {
    const L = legs[i], next = legs[i + 1];
    if (next) pts.push(P(L, next.lane)); else if (L.to != null) pts.push(P(L, L.to));
  }
  return pts;
}
/** Into the bay from the westbound lane: north up the bay's east lane, west along its top row to the stop. */
function bayTail(pts, v) {
  const b = v.bay, last = pts[pts.length - 1];
  if (last.x < mid(b.inCol)) pts.push({ x: mid(b.inCol) + 6 * CELL, y: last.y });   // (never: the goal road is east of the venue)
  pts.push({ x: mid(b.inCol), y: last.y }, { x: mid(b.inCol), y: mid(b.top) }, { ...b.stop });
}
/** After a drop-off in a bay: out by the bay's west lane and away west along the avenue. Null if `end` is no bay stop. */
function bayExit(end) {
  const v = VENUES.find(q => Math.abs(q.bay.stop.x - end.x) < 1 && Math.abs(q.bay.stop.y - end.y) < 1); if (!v) return null;
  const row = mid(LANE.left(AVES[v.bay.road]));
  return [{ ...end }, { x: mid(v.bay.outCol), y: end.y }, { x: mid(v.bay.outCol), y: row }, { x: mid(v.bay.outCol) - 8 * CELL, y: row }];
}
/** The nearest point on an avenue's sidewalk (for "walk to the road" hints and demos). */
export function nearestRoad(x, y) {
  let best = null; const cx = lim(cell(x)), cy = lim(cell(y));
  for (const R of AVES) for (const k of [R.a, R.a + R.w - 1]) for (const [px, py] of [[k, cy], [cx, k]]) {
    const p = { x: mid(px), y: mid(py) }, d = Math.hypot(p.x - x, p.y - y); if (!best || d < best.d) best = { ...p, d };
  }
  return { x: best.x, y: best.y };
}
/** Where a ride to a spot picked on the map really ends, so the map can show it before the player confirms:
 *  { x, y, name, venue, snapped } in world units.
 *  - on a venue's grounds: a car stops in the venue's drop-off bay, a flight lands on its plaza;
 *  - anywhere else a car stops at the kerb of the nearest avenue and you step onto the sidewalk (this point);
 *  - a flight lands on the spot itself, unless it is inside a building or on water: then on the nearest sidewalk.
 *  Pass the result's x, y as the ride's `to` (roadPath ends a car ride at the same kerb). */
export function dropPoint(plan, to, mode = 'drive') {
  const v = venueAt(to);
  if (v) return mode === 'fly' ? { x: v.x, y: v.y, name: v.name, venue: v, snapped: true }
    : { x: v.bay.stop.x, y: v.bay.stop.y, name: v.name, venue: v, snapped: true };
  const cx = lim(cell(to.x)), cy = lim(cell(to.y)), solid = inBuilding(cx, cy) >= 0 || plan.g(cx, cy) === G.WATER;
  if (mode === 'fly' && !solid) return { x: to.x, y: to.y, name: nearName(to), venue: null, snapped: false };
  const p = nearestRoad(to.x, to.y); return { ...p, name: nearName(p), venue: null, snapped: true };
}
function nearName(p) {                                           // "near <district>" for the map's label
  let best = null; for (const d of DISTRICTS) { if (d.kind !== 'campus' && d.kind !== 'venue') continue;
    const dd = Math.hypot((d.x0 + d.x1) / 2 * CELL - p.x, (d.y0 + d.y1) / 2 * CELL - p.y); if (!best || dd < best.d) best = { d: dd, n: d.name }; }
  return best && best.d < 45 * CELL ? `near ${best.n}` : 'main road';
}

// ---- timelines ----
const ease = u => u * u * (3 - 2 * u), lerp = (a, b, u) => a + (b - a) * u, clamp01 = u => Math.max(0, Math.min(1, u));
const heading8 = (dx, dy) => ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8;
const dir4 = (dx, dy) => Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
/** Works on a car ride's plan for up to `budget` tries (see ridesim.js) and says whether it is ready. Call it each frame
 *  for the rides on screen so a hard plan is spread over a few frames; anything that needs the plan at once finishes it. */
export function ridePlanStep(ride, budget = 4) {
  if (rideReady(ride)) return true;
  const g = planGen(ride);
  for (let i = 0; i < budget; i++) { const r = g.next(); if (r.done) { ride._pl = r.value; return true; } }
  return false;
}
/** Works on the plans of the car rides that are not ready yet for about `ms` milliseconds (call it once a frame). */
export function ridesPlanFor(rides, ms = 4) {
  const t0 = performance.now();
  for (const r of rides || []) while (!rideReady(r)) { ridePlanStep(r, 1); if (performance.now() - t0 > ms) return; }
}
export const rideReady = ride => !!(ride._tl || ride._pl || ride.mode !== 'drive');
function planGen(ride) {
  if (ride._gen) return ride._gen;
  const p = ride.path.length > 1 ? ride.path : [ride.path[0], { x: ride.path[0].x + 1, y: ride.path[0].y }];
  const door = tierOf(ride.type) >= 2, out = bayExit(p[p.length - 1]);
  return (ride._gen = planDriveSteps({ pathPx: p.map(q => ({ x: q.x * K, y: q.y * K })), bayOut: out && out.map(q => ({ x: q.x * K, y: q.y * K })), startAt: ride.startAt, type: ride.type, door, from: { x: ride.from.x * K, y: ride.from.y * K } }));
}
function plan_(ride) {
  if (ride._tl) return ride._tl;
  const tl = [];
  let t = ride.startAt; const add = (name, d) => { tl.push({ name, t0: t, t1: t + d }); t += d; };
  if (ride.mode === 'fly') {
    const a = ride.from, b = ride.path[ride.path.length - 1], dist = Math.hypot(b.x - a.x, b.y - a.y);
    add('arrive', FLY.arrive); add('board', FLY.board); add('takeoff', FLY.takeoff); add('cruise', Math.max(0.5, 1.5 * dist / FLY_SPEED));   // smoothstep peaks at 1.5x the mean speed
    add('land', FLY.land); add('exit', FLY.exit); add('depart', FLY.depart);
    ride._tl = { tl, a, b, h: heading8(b.x - a.x, b.y - a.y) };
  } else {                                                       // the car drives in the city traffic (ridesim.js)
    while (!ridePlanStep(ride, 64));
    const pl = ride._pl, door = tierOf(ride.type) >= 2;
    t = ride.startAt; add('arrive', pl.tBoard - t); add('open', door ? DRIVE.open : 0); add('board', pl.board ?? DRIVE.board); add('close', door ? DRIVE.close : 0);
    add('drive', pl.tExit - t); add('open2', door ? DRIVE.open : 0); add('exit', DRIVE.exit); add('close2', door ? DRIVE.close : 0); add('leave', pl.tEnd - t);
    ride._tl = { tl, pl, A: { x: pl.A.x / K, y: pl.A.y / K }, E: { x: pl.E.x / K, y: pl.E.y / K } };
  }
  return ride._tl;
}
export function rideEnd(ride) { const p = plan_(ride); return p.tl[p.tl.length - 1].t1; }
/** When a ride picks you up, drops you off and ends (seconds, same clock as startAt). For trip screens such as the HypePad's Surge app. */
export function rideTimes(ride) {
  const tl = plan_(ride).tl, at = n => (tl.find(p => p.name === n) || tl[0]).t0;
  return { pickup: at('board'), dropoff: at('exit'), end: tl[tl.length - 1].t1 };
}

export function rideState(ride, t) {
  const P = plan_(ride), ph = P.tl.find(p => t < p.t1) || P.tl[P.tl.length - 1], u = clamp01((t - ph.t0) / ((ph.t1 - ph.t0) || 1)), done = t >= rideEnd(ride);
  const walking = ph.name === 'board' || ph.name === 'exit';
  const droppedOff = ph.name === 'depart' || ph.name === 'close2' || ph.name === 'leave';
  if (ride.mode === 'fly') {
    const { a, b, h } = P, A = { x: a.x, y: a.y - PARK }, B = { x: b.x, y: b.y - PARK };
    const v = { x: A.x, y: A.y, alt: 0, heading: h, alpha: 1 }, r = { x: a.x, y: a.y, visible: true, dir: 'up', hop: 0, walking };
    switch (ph.name) {
      case 'arrive': v.alt = 1 - ease(u); break;
      case 'board': r.x = lerp(a.x, A.x, u); r.y = lerp(a.y, A.y + 6, u); r.hop = Math.sin(u * Math.PI) * 6; r.visible = u < 0.95; break;
      case 'takeoff': v.alt = ease(u); r.visible = false; break;
      case 'cruise': { const e = ease(u); v.x = lerp(A.x, B.x, e); v.y = lerp(A.y, B.y, e); v.alt = 1; r.visible = false; break; }
      case 'land': Object.assign(v, B, { alt: 1 - ease(u) }); r.visible = false; break;
      case 'exit': Object.assign(v, B); r.x = lerp(B.x, b.x, u); r.y = lerp(B.y + 6, b.y, u); r.hop = Math.sin(u * Math.PI) * 6; r.dir = 'down'; break;
      default: { const off = [[1, 0], [0.7, 0.7], [0, 1], [-0.7, 0.7], [-1, 0], [-0.7, -0.7], [0, -1], [0.7, -0.7]][h];        // depart
        Object.assign(v, { x: B.x + off[0] * 220 * u * u, y: B.y + off[1] * 220 * u * u, alt: ease(u), alpha: 1 - u }); r.x = b.x; r.y = b.y; r.dir = 'down'; }
    }
    if (ph.name === 'takeoff' || ph.name === 'cruise' || ph.name === 'land') { r.x = v.x; r.y = v.y + 6; }   // aboard: where boarding ended, so the rider never jumps
    return { phase: ph.name, done, droppedOff, vehicle: v, rider: r };
  }
  const pl = P.pl, side = { right: [0, 1], left: [0, -1], down: [-1, 0], up: [1, 0] };   // pavement is on the right
  const d0 = pl.arrive.track.segs[0].dir, d1 = pl.dirE, A = P.A, end = P.E, door = tierOf(ride.type) >= 2;
  const out = { x: end.x + side[d1][0] * 50, y: end.y + side[d1][1] * 50 };
  const W = q => ({ x: q.x / K, y: q.y / K, dir: q.dir, stopped: !q.moving });
  const v = { x: A.x, y: A.y, dir: d0, door: false, alpha: 1, stopped: true }, r = { x: ride.from.x, y: ride.from.y, visible: true, dir: d0, hop: 0, walking };
  switch (ph.name) {
    case 'arrive': {
      const q = partAt(pl.arrive, t), L = pl.arrive.track.len; Object.assign(v, W(q));
      v.alpha = t < pl.tSpawn ? 0 : L > 1 ? clamp01(q.s / (0.6 * L)) : clamp01((t - pl.tSpawn) / 0.4); break;
    }
    case 'open': case 'close': v.door = true; break;
    case 'board': v.door = door; r.x = lerp(ride.from.x, A.x, u); r.y = lerp(ride.from.y, A.y, u); r.dir = dir4(A.x - ride.from.x, A.y - ride.from.y); r.visible = u < 0.9; break;
    case 'drive': Object.assign(v, W(partAt(pl.drive, t))); r.visible = false; break;
    case 'open2': Object.assign(v, end, { dir: d1, door: true }); r.visible = false; break;
    case 'close2': Object.assign(v, end, { dir: d1, door: true }); Object.assign(r, out, { dir: 'down' }); break;
    case 'exit': Object.assign(v, end, { dir: d1, door }); r.x = lerp(end.x, out.x, u); r.y = lerp(end.y, out.y, u); r.dir = dir4(side[d1][0], side[d1][1]); break;
    default: {
      const q = partAt(pl.leave, t), L = pl.leave.track.len; Object.assign(v, W(q), { alpha: L > 1 ? clamp01((L - q.s) / (0.4 * L)) : 1 - u });
      r.x = out.x; r.y = out.y; r.dir = 'down';
    }
  }
  if (ph.name === 'drive' || ph.name === 'open2') { r.x = v.x; r.y = v.y; }
  return { phase: ph.name, done, droppedOff, vehicle: v, rider: r };
}
/** Ride cars standing in a lane at time t (pickups, drop-offs, waits at a light), for Traffic.update(..., stops):
 *  city cars coming up behind swing round them. [{ axis, line, dir, a0, a1, age }] in art px. */
export function rideStops(rides, t) {
  const out = [];
  for (const ride of rides || []) {
    if (ride.mode !== 'drive' || t < ride.startAt || !rideReady(ride) || t >= rideEnd(ride)) continue;
    const pl = plan_(ride).pl, w = standAt(pl, t); if (!w || t < pl.tSpawn) continue;
    out.push(stopOf({ segs: [{ a: w, b: w, d: 0, s0: 0, dir: w.dir }] }, 0, pl.len, t - w.tA, w.tB - t));
  }
  return out;
}
/** How a planned car ride went against the traffic (for tests): { waits, touched, tSpawn, tEnd }. */
export function rideReport(ride) { const p = plan_(ride); return p.pl ? { touched: p.pl.touched, safe: p.pl.safe, tSpawn: p.pl.tSpawn, tEnd: p.pl.tEnd } : null; }

// ---- drawing ----
const LIFT = 24, AURA = { cyan: 0x76e4ff, gold: 0xfdbe53 };
export class RideLayer {
  constructor(scene) { this.scene = scene; this.pool = new Map(); this.popped = new Set(); }
  update(rides, t, g) {
    const sc = this.scene; if (!sc.textures.exists('vehicles')) return;
    const seen = new Set(), spin = Math.floor(t * 12) % 2, fr = Math.floor(t * 8) % 2;
    for (const ride of rides) {
      if (!rideReady(ride)) continue;                           // still planning (ridePlanStep): the car is on its way
      const st = rideState(ride, t); if (st.done || t < ride.startAt) continue; seen.add(ride.id);
      let s = this.pool.get(ride.id);
      if (!s) { s = { body: sc.add.image(0, 0, 'vehicles', 'sedan_red_right_0'), shadow: sc.add.image(0, 0, 'vehicles', 'jet_s0').setTint(0x1e1432), glow: sc.add.image(0, 0, 'glow').setBlendMode(Phaser.BlendModes.ADD), stairs: sc.add.graphics() }; this.pool.set(ride.id, s); }
      const v = st.vehicle, x = v.x * K, y = v.y * K, aura = auraFor(ride);
      if (ride.mode === 'fly') {
        const lift = (v.alt || 0) * LIFT, high = v.alt > 0.05;
        s.body.setFrame(`${ride.type}_a${v.heading}_${spin}`).setOrigin(0.5).setPosition(x, y - 6 - lift).setAlpha(v.alpha).setDepth(high ? 1e5 - 5 : y + 2);
        s.shadow.setVisible(true).setFrame(`${ride.type}_s${v.heading}`).setPosition(x + 2 + lift * 0.3, y - 3).setAlpha((0.3 - v.alt * 0.12) * v.alpha).setDepth(high ? -3e5 : y + 1);
        if (['arrive', 'takeoff', 'land', 'depart'].includes(st.phase) && v.alt < 0.6) {          // rotor wash: a dust ring on the ground
          const k = 1 - v.alt / 0.6, rr = 10 + (t * 30) % 8;
          g.lineStyle(1, 0xe9d4d0, 0.5 * k).strokeEllipse(x, y - 3, rr * 2, rr); g.lineStyle(1, 0xffffff, 0.3 * k).strokeEllipse(x, y - 3, rr * 2 + 10, rr + 5);
        }
        const st8 = s.stairs.clear();
        if (tierOf(ride.type) >= 2 && (st.phase === 'board' || st.phase === 'exit')) {   // boarding stairs fold out towards the rider
          st8.setDepth(s.body.depth + 0.5).fillStyle(0x3f2631, 1).fillRect(x - 3, y - 2, 7, 9).fillStyle(0xc0cbdc, 1).fillRect(x - 2, y - 1, 5, 7).fillStyle(0x8b9bb4, 1);
          for (let k = 0; k < 3; k++) st8.fillRect(x - 2, y + k * 2, 5, 1);
        }
        s.glow.setVisible(!!aura).setPosition(x, y - 6 - lift).setDepth(s.body.depth - 0.1).setTint(AURA[aura] || 0xffffff).setScale(1.3).setAlpha((0.45 + 0.15 * Math.sin(t * 4)) * v.alpha);
      } else {
        const frame = v.door && this.scene.textures.get('vehicles').has(`${ride.type}_${v.dir}_door`) ? `${ride.type}_${v.dir}_door` : `${ride.type}_${v.dir}_${!v.stopped && (st.phase === 'drive' || st.phase === 'arrive' || st.phase === 'leave') ? fr : 0}`;
        s.body.setFrame(frame).setAlpha(v.alpha); s.shadow.setVisible(false); s.stairs.clear();
        if (v.dir === 'right' || v.dir === 'left') s.body.setOrigin(0.5, 1).setPosition(x, y + 9);
        else s.body.setOrigin(0.5, 0.5).setPosition(x, y);
        s.body.setDepth(s.body.y + (s.body.originY === 1 ? 0 : s.body.height / 2));
        s.glow.setVisible(!!aura).setPosition(x, y + 2).setDepth(s.body.depth - 0.1).setTint(AURA[aura] || 0xffffff).setScale(1.6, 0.8).setAlpha((0.4 + 0.15 * Math.sin(t * 4)) * v.alpha);
      }
      if (aura) sparkle(g, x, ride.mode === 'fly' ? y - 6 - (v.alt || 0) * LIFT : y - 4, t, ride.id, aura === 'gold');
      const moment = st.phase === 'board' ? 'in' : st.phase === 'exit' ? 'out' : null, key = `${ride.id}|${ride.startAt}|${moment}`;
      if (aura && moment && !this.popped.has(key)) { this.popped.add(key); this.auraPop(x, y - 26, aura, ride.id === this.scene._me); }
    }
    for (const [id, s] of this.pool) if (!seen.has(id)) { s.body.destroy(); s.shadow.destroy(); s.glow.destroy(); s.stairs.destroy(); this.pool.delete(id); }
  }
}
/** "+100 AURA" / "+1000 AURA", the meme: the words slam in huge with a tilt, light rays spin behind them, sparks burst,
 *  then it holds, floats up and fades. */
RideLayer.prototype.auraPop = function (x, y, aura, mine) {
  const sc = this.scene, gold = aura === 'gold', txt = gold ? '+1000 AURA' : '+100 AURA', col = gold ? 0xfdbe53 : 0x76e4ff;
  const rays = sc.add.graphics();
  for (let i = 0; i < 12; i++) {                                   // a sunburst behind the words
    const a0 = i * Math.PI / 6, a1 = a0 + Math.PI / 14;
    rays.fillStyle(i % 2 ? col : 0xffffff, i % 2 ? 0.55 : 0.3).fillTriangle(0, 0, Math.cos(a0) * 30, Math.sin(a0) * 30, Math.cos(a1) * 30, Math.sin(a1) * 30);
  }
  const parts = [rays];
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [1, -1], [-1, 1], [0, 2], [1, 2], [-1, 2]])   // thick dark outline
    parts.push(sc.add.bitmapText(dx, dy, 'pixel', txt).setOrigin(0.5).setTint(0x3f2631));
  parts.push(sc.add.bitmapText(0, 0, 'pixel', txt).setOrigin(0.5).setTint(0xffffff));
  const shine = sc.add.bitmapText(0, -1, 'pixel', txt).setOrigin(0.5).setTint(col).setAlpha(0.55); parts.push(shine);
  const c = sc.add.container(x, y, parts).setDepth(1e5 + 3).setScale(4).setAlpha(0).setAngle(-12);
  sc.tweens.add({ targets: c, scale: 2, alpha: 1, angle: 4, duration: 180, ease: 'Back.easeOut',
    onComplete: () => sc.tweens.add({ targets: c, angle: 0, duration: 260, ease: 'Elastic.easeOut' }) });
  sc.tweens.add({ targets: rays, angle: 90, duration: 1600 });
  sc.tweens.add({ targets: shine, alpha: 0.1, yoyo: true, repeat: 3, duration: 160 });
  sc.tweens.add({ targets: c, y: y - 26, alpha: 0, scale: 1.6, delay: 1100, duration: 700, ease: 'Sine.easeIn', onComplete: () => c.destroy() });
  for (let i = 0; i < (gold ? 18 : 10); i++) {                     // sparks
    const a = Math.random() * 6.283, d = 18 + Math.random() * 26, p = sc.add.rectangle(x, y, 2, 2, i % 3 ? col : 0xffffff).setDepth(1e5 + 2);
    sc.tweens.add({ targets: p, x: x + Math.cos(a) * d, y: y + Math.sin(a) * d * 0.7 - 6, alpha: 0, duration: 600 + Math.random() * 300, ease: 'Cubic.easeOut', onComplete: () => p.destroy() });
  }
  if (this.popped.size > 200) this.popped.clear();
};
/** A few twinkling pixels around a status vehicle (gold ones also leave a short trail). */
export function sparkle(g, x, y, t, seed, gold) {
  for (let i = 0; i < (gold ? 3 : 2); i++) {
    const a = (t * 2.2 + i * 2.1 + seed) % 6.283, r = 12 + 3 * Math.sin(t * 3 + i), sx = Math.round(x + Math.cos(a) * r), sy = Math.round(y + Math.sin(a) * r * 0.5);
    if (Math.floor(t * 6 + i + seed) % 3 === 0) continue;
    g.fillStyle(gold ? 0xfdbe53 : 0x76e4ff, 1).fillRect(sx, sy, 1, 1).fillStyle(0xffffff, 0.8).fillRect(sx - 1, sy, 3, 1).fillRect(sx, sy - 1, 1, 3);
  }
}
