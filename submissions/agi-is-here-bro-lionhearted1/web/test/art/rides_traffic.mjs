// Ride cars in city traffic: a ride car never touches a city car (and a city car swinging round a standing ride car
// never touches another), ride cars only enter junctions on their green, and every ride ends.
//   node test/art/rides_traffic.mjs [rides]
import { readFileSync } from 'fs';
globalThis.Phaser = globalThis.Phaser || { BlendModes: {} };
const { buildCity, AVES, VENUES, N, CELL, CELL_PX } = await import('../../render/cityplan.js');
const { roadPath, rideState, rideEnd, rideStops, rideReport } = await import('../../render/rides.js');
const { carsAt, laneCarsAt, LANES, carRect, carLen, yieldShift } = await import('../../render/traffic.js');
const { green } = await import('../../render/ridesim.js');
const plan = buildCity(JSON.parse(readFileSync(new URL('../../assets/catalog.json', import.meta.url))));
const K = CELL_PX / CELL, n = +(process.argv[2] || 120), LEN = { bus: 48, limo: 44, foodtruck: 34, van: 32, hatch_orange: 24, hatch_teal: 24, sports_red: 26, scooter: 14 };
const hit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const box = AVES.flatMap(V => AVES.map(H => ({ x0: V.a * CELL_PX, x1: (V.a + V.w) * CELL_PX, y0: H.a * CELL_PX, y1: (H.a + H.w) * CELL_PX })));
const starts = []; for (const R of AVES) for (let t = 5; t < N - 5; t += 17) for (const k of [R.a, R.a + R.w - 1]) starts.push({ x: (k + 0.5) * CELL, y: (t + 0.5) * CELL }, { x: (t + 0.5) * CELL, y: (k + 0.5) * CELL });
const types = ['sedan_red', 'bus', 'limo', 'scooter', 'supercar_gold', 'van'];
let msMax = 0; const waits = []; let unsafe = 0, touches = 0, swings = 0, reds = 0, frames = 0, total = 0, slow = 0, ms = 0, worstWait = 0; const fails = [];
for (let i = 0; i < n; i++) {
  const from = starts[(i * 53) % starts.length], to = i % 4 === 0 ? { x: VENUES[i % VENUES.length].x + 40, y: VENUES[i % VENUES.length].y + 60 } : { x: (i * 7919 % 380 + 10) * CELL, y: (i * 104729 % 380 + 10) * CELL };
  const path = roadPath(plan, from, to); if (!path) continue;
  const ride = { id: i, mode: 'drive', type: types[i % types.length], from, path, startAt: 1e6 + i * 37.3, rank: 2 };
  const c0 = performance.now(), T = rideEnd(ride), dm = performance.now() - c0; ms += dm; msMax = Math.max(msMax, dm); waits.push(rideReport(ride).tSpawn - ride.startAt);
  const rep = rideReport(ride); if (!rep.safe) { unsafe++; console.log("unsafe plan", i); } worstWait = Math.max(worstWait, rep.tSpawn - ride.startAt); total += T - ride.startAt;
  const len = LEN[ride.type] || 28; let prev = null, inBox = false;
  for (let t = ride.startAt; t <= T; t += 0.05) {
    const st = rideState(ride, t), v = st.vehicle; frames++; if (v.alpha < 0.3) continue;
    const x = v.x * K, y = v.y * K, hz = v.dir === 'left' || v.dir === 'right', me = hz ? { x0: x - len / 2, x1: x + len / 2, y0: y - 7, y1: y + 7 } : { x0: x - 7, x1: x + 7, y0: y - len / 2, y1: y + len / 2 };
    const stops = rideStops([ride], t), near = [];
    for (const ln of LANES) { const a0 = (ln.axis === 'h' ? me.x0 : me.y0) - 90, a1 = (ln.axis === 'h' ? me.x1 : me.y1) + 90, lat = (ln.line + 0.5) * CELL_PX, c = ln.axis === 'h' ? (me.y0 + me.y1) / 2 : (me.x0 + me.x1) / 2;
      if (Math.abs(lat - c) > 40) continue; for (const car of laneCarsAt(ln, t, a0, a1)) near.push({ car, r: carRect(car, stops), y: stops.length ? 1 : 0 }); }
    for (const o of near) if (hit(o.r, me)) { touches++; if (fails.length < 400) fails.push(`ride ${i} ${st.phase} touches ${o.car.type} at ${x | 0},${y | 0} t+${(t - ride.startAt).toFixed(2)}`); break; }
    if (stops.length) for (const a of near) for (const b of near) if (a !== b && hit(a.r, b.r)) { swings++; if (fails.length < 400) fails.push(`ride ${i} ${st.phase} t+${(t - ride.startAt).toFixed(2)} swing: ${a.car.type}@${a.car.x|0},${a.car.y|0} ${a.car.dir} sh${yieldShift(a.car, stops).toFixed(2)} vs ${b.car.type}@${b.car.x|0},${b.car.y|0} ${b.car.dir} sh${yieldShift(b.car, stops).toFixed(2)}`); break; }
    const nowIn = box.some(b => hit(b, me));
    if (nowIn && !inBox && prev && st.phase === 'drive') { const ax = hz ? 'h' : 'v'; if (green(ax, t) <= 0 && green(prev.ax, t) <= 0) reds++; }
    inBox = nowIn; prev = { ax: hz ? 'h' : 'v' };
  }
  if (T - ride.startAt > 300) slow++;
}
for (const f of fails) console.log('FAIL', f);
console.log(`${n} rides, ${frames} frames: touches ${touches}, swing clashes ${swings}, red-light entries ${reds}, rides over 5 min ${slow}, plans with no fully safe option ${unsafe}`);
console.log(`average ride ${(total / n).toFixed(1)} s, longest wait for a gap before appearing ${worstWait.toFixed(1)} s, planning ${(ms / n).toFixed(1)} ms a ride (slowest ${msMax.toFixed(0)} ms)`);
waits.sort((a, b) => a - b); console.log(`wait before the car appears: half under ${waits[waits.length >> 1].toFixed(1)} s, 9 in 10 under ${waits[Math.floor(waits.length * 0.9)].toFixed(1)} s`);
process.exit(touches || swings || reds || slow ? 1 : 0);
