import { toMap, salonCenter } from "../../web/coordinates.js";

function project(deck, q, self, origin = salonCenter(self)) {
  const p = toMap(q, origin, false);
  const s = deck.nav.onDeck(p.x, p.y);
  return { x: s.x / deck.units, z: -s.y / deck.units };
}
const mapPosition = (deck, q) => ({ x: Math.round(q.x * deck.units), y: Math.round(-q.z * deck.units) });
const point = id => ({ x: 4893 + id * 941 % 215, y: 4893 + id * 311 % 215 });

// Reuse packet payloads. IDs 1..moving alternate between two positions.
// Replace 'turn' slots at the end of the list or scatter them by stride.
export function trace(size, moving, turn, ticks, stride = 1) {
  const ids = Array.from({ length: size }, (_, i) => i + 1);
  const frames = [];
  let next = size + 1;
  for (let tick = 0; tick < ticks; ++tick) {
    const leave = [], states = [];
    // With a coprime stride, every stationary slot is reused once per
    // circuit. Change the generation and keep the server's low 16 bits.
    for (let i = 0; i < turn; ++i) {
      const index = stride === 1 ? size - turn + i : moving + (tick * turn + i) * stride % (size - moving);
      leave.push(ids[index]);
      ids[index] = stride === 1 ? next++ : ids[index] + 65536;
    }
    for (let start = 0; start < size; start += 105) {
      const count = Math.min(105, size - start);
      const b = new DataView(new ArrayBuffer(6 + 13 * count));
      b.setUint32(0, tick, true);
      b.setUint16(4, count, true);
      for (let i = 0; i < count; ++i) {
        const id = ids[start + i], p = point(id), k = 6 + 13 * i;
        b.setUint32(k, id, true);
        b.setFloat32(k + 4, p.x + (id <= moving && tick % 2 === 0 ? 1 : 0), true);
        b.setFloat32(k + 8, p.y, true);
      }
      states.push(b);
    }
    frames.push({ leave, states });
  }
  return frames;
}

export function run(deck, { createCrowd, trackPeople }, size, frames) {
  let writes = 0, removals = 0, sum = 0;
  const stage = createCrowd({
    _casino_capacity: () => 65536,
    _casino_peer(slot, x, y, live, id) {
      writes += live;
      removals += 1 - live;
      // Compare requests regardless of the order of independent slots.
      const h = Math.imul(35, slot) ^ Math.imul(23, x) ^ Math.imul(11, y) ^ id;
      sum = (sum + Math.imul(h, h ^ (h >>> 13))) | 0;
    },
  }, q => mapPosition(deck, q));
  const people = new Map(), feed = trackPeople?.(people);
  const self = { x: 5000, y: 5000 };
  const floor = { people, self, own: 0, origin: salonCenter(self), project: (q, p, origin) => project(deck, q, p, origin) };
  for (let id = 1; id <= size; ++id) people.set(id, point(id));
  stage.sync(floor);

  const times = [];
  const start = typeof process === "undefined" ? null : process.cpuUsage();
  for (const { leave, states } of frames) {
    const now = performance.now();
    for (const id of leave) {
      if (feed) feed.leave(id);
      else people.delete(id);
    }
    for (const b of states) {
      const count = b.getUint16(4, true);
      for (let i = 0; i < count; ++i) {
        const k = 6 + 13 * i, id = b.getUint32(k, true);
        const x = b.getFloat32(k + 4, true), y = b.getFloat32(k + 8, true);
        if (feed) feed.state(id, x, y);
        else {
          let guest = people.get(id);
          if (!guest) people.set(id, guest = {});
          guest.x = x;
          guest.y = y;
        }
      }
    }
    if (feed) floor.delta = feed.take();
    stage.sync(floor);
    times.push((performance.now() - now) * 1000);
  }
  const cpu = start && process.cpuUsage(start);
  if (stage.passengers.length !== size) throw Error("Unexpected passenger count");
  times.sort((a, b) => a - b);
  const percentile = p => Math.round(times[Math.floor(p * times.length)]);
  return {
    median: percentile(0.5), p95: percentile(0.95),
    cpu: cpu && Math.round((cpu.user + cpu.system) / times.length),
    checks: [writes, removals, sum],
  };
}
