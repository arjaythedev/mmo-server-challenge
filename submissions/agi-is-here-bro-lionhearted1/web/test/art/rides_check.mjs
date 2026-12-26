// Rides on G-greenways: every venue's drop-off bay is reachable by car from every avenue, every drive stays on road
// cells, and no vehicle or rider jumps between frames.   node test/art/rides_check.mjs
import { readFileSync } from 'fs';
const { buildCity, AVES, VENUES, N, CELL, G } = await import('../../render/cityplan.js');
const { roadPath, rideState, rideEnd, onMainRoad, nearestRoad } = await import('../../render/rides.js');
const plan = buildCity(JSON.parse(readFileSync(new URL('../../assets/catalog.json', import.meta.url))));
const road = (x, y) => { if (x < 0 || y < 0 || x >= N * CELL || y >= N * CELL) return true; const g = plan.g(Math.floor(x / CELL), Math.floor(y / CELL)); return g === G.ROAD; };
let bad = 0, rides = 0, frames = 0; const fail = m => { if (bad++ < 10) console.log('FAIL', m); };
function check(from, to, wantStop) {
  const path = roadPath(plan, from, to); if (!path) return fail(`no path from ${from.x},${from.y}`);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i]; if (a.x !== b.x && a.y !== b.y) fail(`diagonal leg ${JSON.stringify([a, b])}`);
    const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 5);
    for (let k = 0; k <= n; k++) { const x = a.x + (b.x - a.x) * k / n, y = a.y + (b.y - a.y) * k / n; if (!road(x, y)) { fail(`off road at ${x | 0},${y | 0} going ${JSON.stringify(from)} -> ${JSON.stringify(to)}`); break; } }
  }
  const end = path[path.length - 1];
  if (wantStop && (end.x !== wantStop.x || end.y !== wantStop.y)) fail(`ride to ${JSON.stringify(to)} ends at ${end.x},${end.y}, not the bay`);
  const ride = { id: 1, mode: 'drive', type: 'sedan_red', from, path, startAt: 0 }, T = rideEnd(ride), dt = 1 / 30; let prev = null; rides++;
  for (let t = 0; t <= T + dt; t += dt) {
    const s = rideState(ride, t); frames++;
    if (prev) for (const k of ['vehicle', 'rider']) {
      const d = Math.hypot(s[k].x - prev[k].x, s[k].y - prev[k].y); if (d > 420 * dt + 1) { fail(`${k} jumps ${d | 0} units at ${prev.phase}->${s.phase}`); break; }
    }
    if ((s.phase === 'drive' || (s.phase === 'leave' && s.vehicle.alpha > 0.3)) && !road(s.vehicle.x, s.vehicle.y)) fail(`car off road (${s.phase}) at ${s.vehicle.x | 0},${s.vehicle.y | 0}`);
    prev = s;
  }
}
const starts = [];
for (const R of AVES) for (let t = 2; t < N - 2; t += 23) for (const k of [R.a, R.a + R.w - 1]) starts.push({ x: (k + 0.5) * CELL, y: (t + 0.5) * CELL }, { x: (t + 0.5) * CELL, y: (k + 0.5) * CELL });
for (const s of starts) if (!onMainRoad(plan, s.x, s.y)) fail(`sidewalk ${s.x},${s.y} not a pickup point`);
for (const v of VENUES) { for (const s of starts) check(s, { x: v.x + 60, y: v.y + 80 }, v.bay.stop); console.log(`ok   ${v.name}: reached from ${starts.length} pickups`); }
for (let i = 0; i < 400; i++) { const s = starts[(i * 37) % starts.length], to = { x: (i * 7919) % (N * CELL), y: (i * 104729) % (N * CELL) }; check(s, to, null); }
const nr = nearestRoad(4321, 1234); if (!onMainRoad(plan, nr.x, nr.y)) fail('nearestRoad is not on a road');
console.log(`${rides} rides, ${frames} frames checked, ${bad} problems`);
process.exit(bad ? 1 : 0);
