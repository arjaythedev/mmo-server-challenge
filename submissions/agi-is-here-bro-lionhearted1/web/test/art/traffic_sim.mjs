// 10-minute traffic simulation: no two cars from crossing directions inside one junction box at once, no car jumps,
// and no car runs into the one ahead in its lane.   node test/art/traffic_sim.mjs [minutes] [hz]
globalThis.Phaser = globalThis.Phaser || { BlendModes: {} };
const { LANES, P, carsAt } = await import('../../render/traffic.js');
const { AVES, CELL_PX } = await import('../../render/cityplan.js');
const mins = +(process.argv[2] || 10), hz = +(process.argv[3] || 20), CAR = 3 * CELL_PX;
console.log(`lanes ${LANES.length}, cycle ${P} s, worst green margin ${Math.min(...LANES.map(l => l.margin)).toFixed(2)} s`);
const box = (v) => AVES.findIndex(R => v >= R.a * CELL_PX && v < (R.a + R.w) * CELL_PX);
let conflicts = 0, jumps = 0, bumps = 0, cars = 0, maxSeen = 0; const last = new Map();
for (let f = 0; f < mins * 60 * hz; f++) {
  const t = 1e6 + f / hz, now = new Map(), inBox = new Map(), lanes = new Map();
  for (const c of carsAt(t)) {
    const key = `${c.lane}:${Math.round((t - c.s / 5) * 1000)}`; now.set(key, c); cars++;
    const fwd = c.dir === 'right' || c.dir === 'down', tail = fwd ? -CAR : CAR;
    for (const along of [0, tail]) {                                   // front bumper and tail
      const ax = c.dir === 'left' || c.dir === 'right', p = (ax ? c.x : c.y) + along, q = ax ? c.y : c.x;
      const i = box(p), j = box(q); if (i < 0 || j < 0) continue;
      const k = ax ? `${i},${j}` : `${j},${i}`, o = inBox.get(k);
      if (o !== undefined && o !== ax) conflicts++; inBox.set(k, ax);
    }
    const l = lanes.get(c.lane) || []; l.push(fwd ? (c.dir === 'down' ? c.y : c.x) : -(c.dir === 'up' ? c.y : c.x)); lanes.set(c.lane, l);
  }
  for (const l of lanes.values()) { l.sort((a, b) => a - b); for (let i = 1; i < l.length; i++) if (l[i] - l[i - 1] < CAR + 4) bumps++; }
  for (const [k, c] of now) { const p = last.get(k); if (p && Math.hypot(c.x - p.x, c.y - p.y) > 5 * CELL_PX / hz + 1) jumps++; }
  maxSeen = Math.max(maxSeen, now.size); last.clear(); for (const [k, c] of now) last.set(k, c);
}
console.log(`${mins} min at ${hz} Hz: ${cars} car-frames, up to ${maxSeen} cars at once, junction conflicts ${conflicts}, jumps ${jumps}, bumper-to-bumper ${bumps}`);
process.exit(conflicts || jumps || bumps ? 1 : 0);
