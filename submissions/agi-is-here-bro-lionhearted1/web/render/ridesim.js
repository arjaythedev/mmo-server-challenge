// Ride cars in city traffic (rides.js, mode 'drive'). A pure, deterministic plan of one ride against the city traffic
// (traffic.js), so every player, and the server if it imports this, sees the same car do the same thing:
//   - it waits for a gap before it comes into the lane, and stops for the pickup and the drop-off only where the car
//     behind can swing round it (city cars yield to a standing ride car, see traffic.js yieldShift);
//   - it keeps a gap behind the car in front and never drives into it;
//   - it only enters a junction on its own green, with time to clear it, and only when its way across (a left turn
//     crosses the oncoming lanes) is free for the whole crossing;
//   - if the drop-off spot is taken (inside a junction, or no safe moment), it stops a little further on.
// Ride cars plan against the city traffic only; two players' ride cars do not see each other.
//   planDrive(ride) -> { arrive, drive, leave: { track, t0, ss }, tSpawn, tBoard, tDrive, tExit, tLeave, tEnd, A, E, ... }
// Everything here is in art px (traffic.js units); rides.js turns it back into world units.
import { CELL, CELL_PX, AVES } from './cityplan.js';
import { LANES, P, laneCarsAt, carRect, yieldShift, TRAFFIC_SPEED } from './traffic.js';

const K = CELL_PX / CELL;
export const DT = 0.05;
let V = 100 * K;                                   // ride car top speed, art px/s (rides.js configureRides)
export const setRideCarSpeed = u => { V = u * K; };
const MAX_TRIES = 400, GAP = 8, HALF = 7, ARRIVE = 160 * K, LEAVE = 200 * K, MAX_WAIT = 25, DRIFT = 14 * CELL_PX;
const DOOR = { open: 0.35, board: 0.6, close: 0.25, exit: 0.6 };
const LEN = { bus: 48, limo: 44, foodtruck: 34, van: 32, hatch_orange: 24, hatch_teal: 24, sports_red: 26, scooter: 14 };
const lenOf = type => LEN[type] || 28;

// ---- geometry ----
const dir4 = (dx, dy) => Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
const UNIT = { right: [1, 0], left: [-1, 0], down: [0, 1], up: [0, -1] };
export function makeTrack(pts) {
  const segs = []; let len = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], d = Math.abs(b.x - a.x) + Math.abs(b.y - a.y); if (d < 0.01) continue;
    segs.push({ a, b, d, s0: len, dir: dir4(b.x - a.x, b.y - a.y) }); len += d;
  }
  if (!segs.length) segs.push({ a: pts[0], b: pts[0], d: 0, s0: 0, dir: 'right' });
  return { pts, segs, len };
}
export function at(tr, s) {
  let g = tr.segs[0];
  for (const q of tr.segs) { g = q; if (s <= q.s0 + q.d) break; }
  const u = g.d ? Math.max(0, Math.min(1, (s - g.s0) / g.d)) : 0;
  return { x: g.a.x + (g.b.x - g.a.x) * u, y: g.a.y + (g.b.y - g.a.y) * u, dir: g.dir };
}
function rectAt(tr, s, len, ahead = 0) {
  const p = at(tr, s), h = len / 2;
  switch (p.dir) {
    case 'right': return { x0: p.x - h, x1: p.x + h + ahead, y0: p.y - HALF, y1: p.y + HALF };
    case 'left': return { x0: p.x - h - ahead, x1: p.x + h, y0: p.y - HALF, y1: p.y + HALF };
    case 'down': return { x0: p.x - HALF, x1: p.x + HALF, y0: p.y - h, y1: p.y + h + ahead };
    default: return { x0: p.x - HALF, x1: p.x + HALF, y0: p.y - h - ahead, y1: p.y + h };
  }
}
/** The strip just ahead of the car's front bumper, for keeping a gap to the car in front (not the cars behind). */
function aheadRect(tr, s, len, ahead) {
  const p = at(tr, s), h = len / 2;
  switch (p.dir) {
    case 'right': return { x0: p.x + h - 2, x1: p.x + h + ahead, y0: p.y - HALF, y1: p.y + HALF };
    case 'left': return { x0: p.x - h - ahead, x1: p.x - h + 2, y0: p.y - HALF, y1: p.y + HALF };
    case 'down': return { x0: p.x - HALF, x1: p.x + HALF, y0: p.y + h - 2, y1: p.y + h + ahead };
    default: return { x0: p.x - HALF, x1: p.x + HALF, y0: p.y - h - ahead, y1: p.y - h + 2 };
  }
}
const grow = (r, m) => ({ x0: r.x0 - m, x1: r.x1 + m, y0: r.y0 - m, y1: r.y1 + m });
const hit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

// ---- the road network ----
const BOXES = []; for (const V_ of AVES) for (const H of AVES)
  BOXES.push({ id: BOXES.length, x0: V_.a * CELL_PX, x1: (V_.a + V_.w) * CELL_PX, y0: H.a * CELL_PX, y1: (H.a + H.w) * CELL_PX });
const boxesOf = r => BOXES.filter(b => hit(r, b));
let BY_ = null;                                                   // lanes by line, built on first use (traffic.js and
const lanesBy = () => {                                          // rides.js import each other, so not at load time)
  if (!BY_) { BY_ = { h: new Map(), v: new Map() }; for (const ln of LANES) BY_[ln.axis].set(ln.line, ln); }
  return BY_;
};
/** Lanes whose band (one cell, plus one either side for yielding cars) crosses the rect. */
function lanesNear(r) {
  const out = [], BY = lanesBy();
  for (let l = Math.floor(r.y0 / CELL_PX) - 1; l <= Math.floor(r.y1 / CELL_PX) + 1; l++) { const ln = BY.h.get(l); if (ln) out.push(ln); }
  for (let l = Math.floor(r.x0 / CELL_PX) - 1; l <= Math.floor(r.x1 / CELL_PX) + 1; l++) { const ln = BY.v.get(l); if (ln) out.push(ln); }
  return out;
}
/** Traffic lanes the rect is in (no margin): the zones it must be allowed into. */
function lanesIn(r) {
  const out = [], BY = lanesBy();
  for (let l = Math.floor(r.y0 / CELL_PX); l <= Math.floor((r.y1 - 0.01) / CELL_PX); l++) if (BY.h.has(l)) out.push('h' + l);
  for (let l = Math.floor(r.x0 / CELL_PX); l <= Math.floor((r.x1 - 0.01) / CELL_PX); l++) if (BY.v.has(l)) out.push('v' + l);
  return out;
}
/** City cars near a rect at time t (with the yield shifts that `stops` cause). */
function carsNear(r, t, stops) {
  const out = [];
  for (const ln of lanesNear(r)) {
    const [a0, a1] = ln.axis === 'h' ? [r.x0 - 60, r.x1 + 60] : [r.y0 - 60, r.y1 + 60];
    for (const c of laneCarsAt(ln, t, a0, a1)) out.push({ c, r: carRect(c, stops) });
  }
  return out;
}
const blockedBy = (r, t, stops) => carsNear(r, t, stops).some(o => hit(r, o.r));
const span = (a, b) => ({ x0: Math.min(a.x0, b.x0) - 2, x1: Math.max(a.x1, b.x1) + 2, y0: Math.min(a.y0, b.y0) - 2, y1: Math.max(a.y1, b.y1) + 2 });
/** How far (up to adv) the car at s may move at time t without coming within GAP of the car in front. */
function follow(tr, s, len, adv, t) {
  if (adv <= 0) return 0;
  const far = aheadRect(tr, s + adv, len, GAP), pool = carsNear(span(aheadRect(tr, s, len, GAP), far), t, null), bl = r => pool.some(o => hit(r, o.r));
  if (!bl(far)) return adv;
  let lo = 0, hi = adv; for (let i = 0; i < 8; i++) { const m = (lo + hi) / 2; if (bl(aheadRect(tr, s + m, len, GAP))) hi = m; else lo = m; }
  return lo;
}
/** The ride car as a standing obstacle that city cars yield to. */
function stopOf(tr, s, len, age = 0, left = undefined) {
  const p = at(tr, s), axis = p.dir === 'left' || p.dir === 'right' ? 'h' : 'v', line = Math.floor((axis === 'h' ? p.y : p.x) / CELL_PX);
  const c = axis === 'h' ? p.x : p.y; return { axis, line, dir: p.dir, a0: c - len / 2, a1: c + len / 2, age, left };
}
export const green = (axis, t) => { const ph = ((t - (axis === 'h' ? 0 : P / 2)) % P + P) % P; return ph < P / 2 ? P / 2 - ph : 0; };   // seconds of green left

// ---- one car along a track ----
// The car moves at V unless the car in front is within GAP, waits at a junction's edge until it may cross, and waits
// before coming into a lane until nothing will run into it. Returns the s of every DT tick from t0 until it reaches
// the end (or `stopAt(s, t)` says it may stop there), and how many times something touched it.
function* driveG(tr, t0, len, { held0 = null, stopAt = null, maxT = 240, standFrom = null, safe = true } = {}) {
  let s = 0, t = t0, standT = standFrom; const ss = [0]; let held = held0 || new Set(), waited = 0, touched = 0, sWait = -1;
  const zonesOf = r => { const z = new Set(boxesOf(r).map(b => 'b' + b.id)); for (const l of lanesIn(r)) z.add(l); return z; };
  if (!held0) held = new Set();
  for (let n = 0; n < maxT / DT; n++) {
    if (n % 80 === 79) yield 0;                                 // a breather for planDriveSteps
    if (s >= tr.len - 0.01 && !stopAt) break;
    if (stopAt && s >= tr.len - 0.01) break;
    if (stopAt && stopAt(s, t)) break;
    let adv = Math.min(V * DT, tr.len - s);
    // the car in front
    adv = follow(tr, s, len, adv, t + DT);
    // junctions and lanes we are not in yet
    if (adv > 0) {
      const now = zonesOf(rectAt(tr, s, len)), next = zonesOf(rectAt(tr, s + adv, len)), inBox = [...now].some(z => z[0] === 'b');
      const fresh = [...next].filter(z => !now.has(z) && !held.has(z) && !(inBox && z[0] !== 'b'));
      if (fresh.length) {
        const forced = waited > MAX_WAIT;
        if (forced || mayEnter(tr, s, t, len, fresh)) for (const z of fresh) held.add(z);
        else {                                                   // pull up to the edge and wait
          let lo = 0, hi = adv; for (let i = 0; i < 8; i++) { const m = (lo + hi) / 2; const z = zonesOf(rectAt(tr, s + m, len)); if (fresh.some(f => z.has(f))) hi = m; else lo = m; }
          adv = lo;
        }
      }
      for (const z of held) if (!next.has(z) && !now.has(z)) held.delete(z);
    }
    if (adv >= 0.01 && standT !== null) {                       // pulling away: was that stand fair to the cars behind?
      if (safe && !standSafe(tr, s, len, standT, t)) return { ss, t1: t, s1: s, touched, held, fail: true };
      standT = null;
    } else if (adv < 0.01 && standT === null) standT = t;
    s += adv; t += DT; ss.push(s);
    if (adv < 0.01) { if (s === sWait) waited += DT; else { sWait = s; waited = 0; } } else { waited = 0; sWait = -1; }
    if (adv >= 0.01 && blockedBy(rectAt(tr, s, len), t, null)) touched++;    // standing: see standSafe
  }
  return { ss, t1: t0 + (ss.length - 1) * DT, s1: s, touched, held, standT };
}
const run = g => { for (;;) { const r = g.next(); if (r.done) return r.value; } };
const drive = (...a) => run(driveG(...a));
/** May the car at s (time t) go into these zones now? A junction needs its own green with time to get across, and the
 *  crossing (or the merge into a lane) must stay clear of every city car for the whole manoeuvre. */
function mayEnter(tr, s, t, len, zones) {
  const boxes = zones.filter(z => z[0] === 'b').map(z => BOXES[+z.slice(1)]);
  let s1 = s, t1 = t; const lim = t + 6;
  for (const b of boxes) {                                       // light: on green, with time to cross the box
    const p = at(tr, s + 1), axis = p.dir === 'left' || p.dir === 'right' ? 'h' : 'v';
    if (green(axis, t) <= 0) return false;
    void b;
  }
  // dry run: full speed, following the car in front, until we are clear of the box (or 1.5 s into a lane)
  const inZone = r => boxes.some(b => hit(r, b));
  let started = false;
  for (let n = 0; n < 160 && t1 < lim; n++) {
    let adv = Math.min(V * DT, tr.len - s1);
    adv = follow(tr, s1, len, adv, t1 + DT);
    s1 += adv; t1 += DT;
    const r = rectAt(tr, s1, len);
    if (blockedBy(grow(r, 4), t1, adv < 0.01 ? [stopOf(tr, s1, len)] : null)) return false;   // 4 px spare: half a tick
    if (boxes.length) {
      if (inZone(r)) { started = true; if (adv < 0.01) return false; }       // never stand inside a junction
      else if (started || s1 >= tr.len - 0.01) {
        const axis0 = at(tr, s + 1).dir; const ax = axis0 === 'left' || axis0 === 'right' ? 'h' : 'v';
        return green(ax, t) - (t1 - t) >= 0.1;                   // out with a little green to spare
      }
    } else if (t1 - t >= 1.5) return true;
  }
  return !boxes.length;
}
/** Standing at p (heading dir) from tA until tB: does every city car coming up behind (and only those that reach it
 *  before it pulls away) swing round it without touching it or anything in the next lane, and is every one of them
 *  done swinging when it pulls away? */
function standSafe(tr, s, len, tA, tB) {
  const me = rectAt(tr, s, len), zone = { x0: me.x0 - 80, x1: me.x1 + 80, y0: me.y0 - 24, y1: me.y1 + 24 };
  if (boxesOf(me).length) return false;                          // never stand in a junction
  for (let tt = tA; tt <= tB + 1e-6; tt += DT) {
    const st = [stopOf(tr, s, len, tt - tA, tB - tt)], near = carsNear(zone, tt, st);
    for (const a of near) {
      if (hit(a.r, me)) return false;
      const y = yieldShift(a.c, st); if (!y) continue;
      if (tB - tt < DT / 2 && y > 0) return false;               // still swinging as we pull away
      for (const b of near) if (b !== a && hit(a.r, b.r)) return false;
    }
  }
  return true;
}
/** Quick check before choosing to stand here: standing from t for at least `dur`. */
const mayStand = (tr, s, t, len, dur) => standSafe(tr, s, len, t, t + dur);
/** The stretches of a part where the car stands still: [{ i0, i1 }] tick indices. */
function stands(part) {
  const out = []; let i0 = 0;
  for (let i = 1; i <= part.ss.length; i++) if (i === part.ss.length || Math.abs(part.ss[i] - part.ss[i - 1]) > 0.01) { if (i - 1 > i0) out.push({ i0, i1: i - 1 }); i0 = i; }
  return out;
}
/** Every stand inside a part (not the ones at its ends, which the plan joins to the stops before and after) is safe. */
function midStandsSafe(part, len, skipFirst, skipLast) {
  const st = stands(part);
  for (const w of st) {
    if (skipFirst && w.i0 === 0) continue; if (skipLast && w.i1 === part.ss.length - 1) continue;
    if (!standSafe(part.track, part.ss[w.i0], len, part.t0 + w.i0 * DT, part.t0 + w.i1 * DT)) return false;
  }
  return true;
}
const lead = part => { const w = stands(part)[0]; return w && w.i0 === 0 ? w.i1 * DT : 0; };            // seconds standing at the start
const tail = part => { const st = stands(part), w = st[st.length - 1]; return w && w.i1 === part.ss.length - 1 ? (w.i1 - w.i0) * DT : 0; };
/** How far to run on from p in direction d (at least `dist`) so a car of this length ends clear of every junction. */
function clearRun(p, d, dist, len) {
  const [ux, uy] = UNIT[d], hz = d === 'left' || d === 'right';
  for (let k = dist; k < dist + 400; k += 2) {
    const x = p.x + ux * k, y = p.y + uy * k, r = hz ? { x0: x - len / 2, x1: x + len / 2, y0: y - HALF, y1: y + HALF } : { x0: x - HALF, x1: x + HALF, y0: y - len / 2, y1: y + len / 2 };
    if (!boxesOf(r).length) return k;
  }
  return dist;
}
const boxAround = p => BOXES.find(b => p.x >= b.x0 && p.x < b.x1 && p.y >= b.y0 && p.y < b.y1);

// ---- a whole ride ----
/** pathPx: the lane points (art px) from the pickup to the drop-off; bayOut: the bay's exit points (art px) or null.
 *  Tries spawn moments, then how long to wait at the pickup and at the drop-off, until every stand is safe for the city
 *  cars coming up behind and nothing touches the ride car (a few dozen tries at most; the first try if none is). */
export function planDrive(opts) { return run(planDriveSteps(opts)); }
/** The same plan, one try at a time (it yields between tries), so a client can spread the work over a few frames.
 *  The plan does not depend on how the work is spread. */
export function* planDriveSteps({ pathPx, bayOut, startAt, type, door, from = null }) {
  const len = lenOf(type), exitDur = (door ? DOOR.open + DOOR.close : 0) + DOOR.exit;
  // pickup: not inside a junction; the car comes from ARRIVE behind, fading in, once nothing will hit it
  const first = makeTrack(pathPx), d0 = first.segs[0].dir, [ux, uy] = UNIT[d0];
  let A = { ...pathPx[0] }; const bA = boxAround(A);
  if (bA) A = d0 === 'right' ? { ...A, x: bA.x0 - len / 2 - 2 } : d0 === 'left' ? { ...A, x: bA.x1 + len / 2 + 2 } : d0 === 'down' ? { ...A, y: bA.y0 - len / 2 - 2 } : { ...A, y: bA.y1 + len / 2 + 2 };
  let back = ARRIVE; for (const b of BOXES) {                    // don't appear inside a junction behind the pickup
    for (let k = 0; k <= back; k += 4) { const q = { x: A.x - ux * k, y: A.y - uy * k }; if (q.x > b.x0 - len && q.x < b.x1 + len && q.y > b.y0 - len && q.y < b.y1 + len) { back = Math.max(0, k - len); break; } }
  }
  const arrive = makeTrack([{ x: A.x - ux * back, y: A.y - uy * back }, A]);
  const board = Math.max(DOOR.board, from ? Math.hypot(from.x - A.x, from.y - A.y) / V : 0), dur = (door ? DOOR.open + DOOR.close : 0) + board;   // walk to the car at ride speed
  // the drive: from the pickup along the lanes; past the drop-off point (clear of junctions) if it may not stop there
  const pts = [A, ...pathPx.slice(1)], last = pts[pts.length - 1], pre = pts[pts.length - 2] || A;
  const dE = dir4(last.x - pre.x, last.y - pre.y), [ex, ey] = UNIT[dE];
  const drift = clearRun(last, dE, DRIFT, len), track = makeTrack(bayOut ? pts : [...pts, { x: last.x + ex * drift, y: last.y + ey * drift }]);
  const sE = bayOut ? track.len : track.len - drift, held0 = new Set(lanesIn(rectAt(track, 0, len)));
  const stopAt = bayOut ? null : (s, t) => s >= sE - 0.01 && mayStand(track, s, t, len, exitDur);
  const leaveOf = E => {
    if (bayOut) return makeTrack([{ x: E.x, y: E.y }, ...bayOut.slice(1)]);
    const k = clearRun(E, dE, LEAVE, len); return makeTrack([{ x: E.x, y: E.y }, { x: E.x + ex * k, y: E.y + ey * k }]);
  };
  let firstTry = null, tries = 0;
  const build = (tSpawn, arr, tDrive, run, tLeave, lv, leave, safe) => {
    const tBoard = arr.t1, tExit = run.t1, E = at(track, run.s1);
    const parts = { arrive: { track: arrive, t0: tSpawn, ss: arr.ss }, drive: { track, t0: tDrive, ss: run.ss }, leave: { track: leave, t0: tLeave, ss: lv.ss } };
    const tStop = tExit - tail(parts.drive), list = [];
    const addMid = (part, skipFirst, skipLast) => { for (const w of stands(part)) {
      if ((skipFirst && w.i0 === 0) || (skipLast && w.i1 === part.ss.length - 1)) continue;
      const p = at(part.track, part.ss[w.i0]); list.push({ ...p, tA: part.t0 + w.i0 * DT, tB: part.t0 + w.i1 * DT }); } };
    addMid(parts.arrive, false, true);
    list.push({ ...at(arrive, arrive.len), tA: tBoard, tB: tDrive + lead(parts.drive) });
    addMid(parts.drive, true, true);
    if (!bayOut) list.push({ ...at(track, run.s1), tA: tStop, tB: tLeave + lead(parts.leave) });
    addMid(parts.leave, true, false);
    return { len, A, E, dirE: dE, board, tSpawn, tBoard, tDrive, tExit, tStop, tLeave, tEnd: lv.t1, ...parts, stands: list,
      touched: arr.touched + run.touched + lv.touched, safe, tries };
  };
  const leaveHeld = leave => { const r1 = rectAt(leave, 0, len); return new Set([...lanesIn(r1), ...boxesOf(r1).map(b => 'b' + b.id)]); };
  const r0 = rectAt(arrive, 0, len), aHeld = lanesIn(r0);
  for (let j = 0; j < 128 && tries < MAX_TRIES; j++) {           // when the car comes: a moment at first, then later cycles
    const ts = startAt + (j < 10 ? j * DT : 0.5 + (j - 10) * 0.35);
    if (blockedBy(r0, ts, null) || !mayEnter(arrive, 0, ts, len, aHeld)) continue;
    const arr = yield* driveG(arrive, ts, len, { held0: new Set(aHeld) }); tries++; yield tries;
    if (arr.fail || arr.touched || !mayStand(arrive, arrive.len, arr.t1, len, dur)) continue;
    const tBoard = arr.t1;
    let lastFail = -1;
    for (let w = 0; w <= 3 && tries < MAX_TRIES; w += 0.25) {   // how long to wait at the pickup
      const tDrive = tBoard + dur + w, run = yield* driveG(track, tDrive, len, { held0, stopAt, standFrom: tBoard }); tries++; yield tries;
      if (!firstTry) {                                           // in case nothing is fully fair: the first whole drive
        const full = run.fail ? yield* driveG(track, tDrive, len, { held0, stopAt, safe: false }) : run, lf = leaveOf(at(track, full.s1));
        firstTry = build(ts, arr, tDrive, full, full.t1 + exitDur, yield* driveG(lf, full.t1 + exitDur, len, { held0: leaveHeld(lf), safe: false }), lf, false);
      }
      if (run.fail && Math.abs(run.t1 - lastFail) < 0.01) break;  // the same stand fails whenever we leave: come later
      if (run.fail) lastFail = run.t1;
      if (run.fail || run.touched) continue;
      const E = at(track, run.s1), leave = leaveOf(E), tL0 = run.t1 + exitDur;
      const tStop = run.standT !== null ? run.standT : run.t1;
      for (let w2 = 0; w2 <= 4; w2 += 0.25) {                    // and at the drop-off
        const tLeave = tL0 + w2, lv = yield* driveG(leave, tLeave, len, { held0: leaveHeld(leave), standFrom: bayOut ? null : tStop }); tries++; yield tries;
        if (lv.fail || lv.touched) continue;
        return build(ts, arr, tDrive, run, tLeave, lv, leave, true);
      }
    }
  }
  if (firstTry) return firstTry;
  // no moment to come in at all (should not happen): drive anyway
  const arr = drive(arrive, startAt, len, { safe: false }), tD = arr.t1 + dur, run = drive(track, tD, len, { held0, stopAt, safe: false }), leave = leaveOf(at(track, run.s1));
  return build(startAt, arr, tD, run, run.t1 + exitDur, drive(leave, run.t1 + exitDur, len, { safe: false }), leave, false);
}
/** The ride car's stand at time t, if it is standing: { x, y, dir, tA, tB }. */
export function standAt(pl, t) { return pl.stands.find(w => t >= w.tA - 1e-6 && t <= w.tB + 1e-6) || null; }
/** Where a planned part is at time t: { x, y, dir, s, moving }. */
export function partAt(part, t) {
  const f = (t - part.t0) / DT, i = Math.max(0, Math.min(part.ss.length - 1, Math.floor(f))), j = Math.min(part.ss.length - 1, i + 1), u = Math.max(0, Math.min(1, f - i));
  const s = part.ss[i] + (part.ss[j] - part.ss[i]) * u, p = at(part.track, s);
  return { ...p, s, moving: f >= 0 && f < part.ss.length - 1 && part.ss[j] - part.ss[i] > 0.01 };
}
export { stopOf, TRAFFIC_SPEED };
