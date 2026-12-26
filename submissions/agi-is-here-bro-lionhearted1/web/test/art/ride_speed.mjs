// Fastest rider move per 50 ms tick for drive and fly rides; the server allows 5 units per tick (100 units/s).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { buildCity, N, CELL, AVES, VENUES } = await import('../../render/cityplan.js');
const { roadPath, rideState, rideEnd, ridePlanStep, configureRides } = await import('../../render/rides.js');
configureRides({ flySpeed: 100 });
const plan = buildCity(JSON.parse(readFileSync(new URL('../../assets/catalog.json', import.meta.url))));
const starts = []; for (const R of AVES) for (let t = 5; t < N - 5; t += 23) starts.push({ x: (R.a + 0.5) * CELL, y: (t + 0.5) * CELL });
const worst = { drive: 0, fly: 0 }, byPhase = {};
for (let i = 0; i < 60; i++) {
  const from = starts[(i * 53) % starts.length], to = i % 3 ? { x: (i * 7919 % 380 + 10) * CELL, y: (i * 104729 % 380 + 10) * CELL } : { x: VENUES[i % VENUES.length].x, y: VENUES[i % VENUES.length].y };
  for (const mode of ['drive', 'fly']) {
    const ride = { id: i, mode, type: mode === 'fly' ? 'jet' : 'sedan_red', from, to, path: mode === 'drive' ? roadPath(plan, from, to) : [from, to], startAt: 1e6 + i * 41, rank: 2 };
    if (mode === 'drive' && !ride.path) continue;
    while (!ridePlanStep(ride, 8)) { /* Plan in batches before the first render. */ }
    let prev = null, droppedOff = false; const end = rideEnd(ride);
    for (let t = ride.startAt; t <= end; t += 0.05) {
      const st = rideState(ride, t), r = { ...st.rider, phase: st.phase };
      if (st.phase === 'exit') assert.ok(r.walking && !st.droppedOff);
      if (droppedOff) assert.ok(st.droppedOff);
      if (st.droppedOff) {
        assert.ok(r.visible && !r.walking);
        if (droppedOff) assert.deepEqual([r.x, r.y], [prev.x, prev.y]);
        droppedOff = true;
      }
      if (prev) { const d = Math.hypot(r.x - prev.x, r.y - prev.y), k = mode + ':' + (prev.phase === st.phase ? st.phase : prev.phase + '>' + st.phase); worst[mode] = Math.max(worst[mode], d); byPhase[k] = Math.max(byPhase[k] || 0, d); }
      prev = r;
    }
    assert.ok(droppedOff, "the rider exits before the vehicle finishes");
  }
}
console.log(Object.entries(byPhase).map(([k, v]) => `${k} ${v.toFixed(2)}`).join('  '));
console.log(`max rider step per 50 ms tick: drive ${worst.drive.toFixed(2)}, fly ${worst.fly.toFixed(2)} (limit 5)`);
