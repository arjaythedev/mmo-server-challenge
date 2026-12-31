// Run with node checks/roster.mjs. This uses the browser's real receiver and
// slot allocator, with a small instrumented substitute for the WASM boundary.
import assert from "node:assert/strict";
import { createCrowd, trackPeople } from "../web/doom/crowd.js";

function table(capacity) {
  let projections = 0;
  const people = new Map(), wire = trackPeople(people);
  const slots = new Map(), calls = [];
  const stage = createCrowd({
    _casino_capacity: () => capacity,
    _casino_peer(slot, x, y, live, id) {
      assert(slot >= 0 && slot < capacity);
      const had = slots.get(slot);
      if (live) {
        assert(!had || had.id === id, "A live passenger lost their slot");
        slots.set(slot, { id, x, y });
        calls.push([id, x, y]);
      } else {
        assert(had, "Repeated departure");
        slots.delete(slot);
        calls.push([had.id]);
      }
    },
  }, q => ({ x: Math.round(q.x), y: Math.round(q.y) }));
  const floor = {
    people, self: { x: 0, y: 0 }, own: 0, origin: { x: 0, y: 0 },
    project(q) {
      ++projections;
      return { x: q.x - floor.origin.x, y: q.y - floor.origin.y };
    },
  };
  function sync(mode = "stock") {
    projections = calls.length = 0;
    const delta = mode === "stock" ? wire.take() : undefined;
    stage.sync({ ...floor, delta });
    const expected = new Set();
    if (floor.self) {
      for (const [id, q] of people) {
        if (id !== floor.own && Number.isFinite(q.x) && Number.isFinite(q.y)) expected.add(id);
      }
    }
    assert.equal(stage.passengers.length, Math.min(expected.size, capacity));
    assert.equal(slots.size, stage.passengers.length);
    for (const { id, slot } of stage.passengers) {
      assert(expected.delete(id), "Unknown or duplicate passenger " + id);
      const q = people.get(id);
      assert.deepEqual(slots.get(slot), {
        id, x: Math.round(q.x - floor.origin.x), y: Math.round(q.y - floor.origin.y)
      });
    }
    return calls;
  }
  return { wire, people, stage, sync, floor, projections: () => projections };
}

// Many peers, only one of whom moves. Tick changes can coalesce. The walk
// should settle exactly once, even when two positions project to one pixel.
{
  const { wire, people, sync, floor, projections } = table(512);
  for (let id = 0; id < 256; ++id) wire.state(id, id, id);
  assert.equal(sync().length, 255);
  assert.equal(sync().length, 0);
  assert.equal(projections(), 0);
  assert.equal(sync().length, 0);
  people.set(300, { name: "Grace" });
  assert.equal(sync().length, 0);
  wire.state(300, 4, 2);
  assert.deepEqual(sync(), [[300, 4, 2]]);
  assert.equal(people.get(300).name, "Grace");
  wire.state(300, 8, 8);
  wire.state(300, 5, 5);
  wire.state(300, 5, 5);
  assert.deepEqual(sync(), [[300, 5, 5]]);
  assert.equal(projections(), 1);
  wire.state(300, 5.1, 5.1);
  assert.deepEqual(sync(), [[300, 5, 5]]);
  assert.deepEqual(sync(), []);
  wire.state(300, 9, 7);
  assert.deepEqual(sync(), [[300, 9, 7]]);
  assert.deepEqual(sync(), [[300, 9, 7]]);
  assert.deepEqual(sync(), []);
  wire.leave(300);
  wire.state(300, 10, 12);
  assert.deepEqual(sync(), [[300, 10, 12]]);
  wire.leave(300);
  wire.leave(300);
  assert.deepEqual(sync(), [[300]]);
  floor.origin.x += 400;
  assert.equal(sync().length, 255);
  assert.equal(sync().length, 255);
  assert.equal(sync().length, 0);
  wire.leave(1);
  wire.state(4, 5, 20);
  wire.state(301, 7, 6);
  wire.take(); // The next consumer missed an entire notice.
  assert.equal(sync().length, 3);
  assert.equal(sync().length, 1);
  floor.self = null;
  assert.equal(sync().length, 255);
  floor.self = { x: 0, y: 0 };
  floor.own = 301;
  assert.equal(sync().length, 255);
  floor.own = 0;
  assert.equal(sync().length, 2);
}

// A full deck can replace everyone on the same tick, even if new STATEs
// precede LEAVEs. Overflow must not strand anyone after a slot opens.
{
  const { wire, people, sync } = table(3);
  for (let id = 1; id <= 3; ++id) wire.state(id, id, id);
  sync();
  for (let id = 4; id <= 6; ++id) wire.state(id, id, id);
  for (let id = 1; id <= 3; ++id) wire.leave(id);
  assert.equal(sync().length, 6);
  wire.state(7, 7, 7);
  assert.deepEqual(sync(), []);
  wire.leave(6);
  assert.deepEqual(sync(), [[6], [7, 7, 7]]);
  wire.state(7, NaN, 0);
  assert.deepEqual(sync(), [[7]]);
  // WebRTC transmits snapshots and replaces objects, even for the same ID.
  people.set(4, { x: 0, y: -2 });
  assert.deepEqual(sync("rtc"), [[4, 0, -2]]);
  people.set(4, { x: 3, y: 6 });
  assert.deepEqual(sync("rtc"), [[4, 3, 6]]);
  assert.deepEqual(sync("rtc"), [[4, 3, 6]]);
  people.clear();
  assert.equal(sync("rtc").length, 2);
}

// IDs can reuse the same slot. Old and new generations can both be present
// until LEAVE. A full reset must discard references even if the ID repeats.
{
  const { wire, people, sync } = table(8);
  const low = 21, high = 0xffff0000 + low;
  people.set(low, { name: "First" });
  wire.state(low, 1, 2);
  wire.state(high, 3, 4);
  wire.state(low, -1, -2);
  assert.deepEqual(sync(), [[low, -1, -2], [high, 3, 4]]);
  assert.equal(people.get(low).name, "First");
  wire.leave(high);
  wire.state(low, -2, -3);
  assert.deepEqual(sync(), [[high], [low, -2, -3]]);
  const gone = people.get(low);
  wire.clear();
  assert.deepEqual(sync(), [[low]]);
  wire.state(low, 1, 2);
  assert.deepEqual(sync(), [[low, 1, 2]]);
  assert.notEqual(people.get(low), gone);
}

// A LEAVE for an older generation must not evict its replacement. Exercise
// sparse mover lists with overlapping low bits and multiple holes, including
// a cancellation followed by a new position in the same network tick.
{
  const { wire, stage, sync, floor } = table(96);
  const id = n => n * 65536 + 65535;
  const ids = Array.from({ length: 64 }, (_, i) => 300 + i);
  ids.splice(6, 0, id(1), id(32768), id(65535));
  for (const key of ids) wire.state(key, key % 100, 1);
  sync();
  const old = new Map(stage.passengers.map(q => [q.id, q]));
  function check(expected) {
    sync();
    assert.deepEqual(stage.passengers.map(q => q.id), expected);
    for (const q of stage.passengers) {
      assert.equal(stage.passenger(q.id), q);
      if (old.has(q.id)) assert.equal(q, old.get(q.id));
    }
    for (const key of old.keys()) {
      if (!expected.includes(key)) assert.equal(stage.passenger(key), undefined);
    }
  }
  check(ids);
  const hidden = new Set([id(1), 300, 307, 359, 363]);
  for (const key of hidden) wire.leave(key);
  wire.state(id(32768), -7, -19);
  wire.state(id(65535), 37, 55);
  wire.state(id(2), 80, 90);
  const live = ids.filter(key => !hidden.has(key)).concat(id(2));
  check(live);
  wire.leave(id(65535));
  wire.state(id(65535), 38, 56);
  wire.state(id(32768), -8, -20);
  check(live);
  wire.state(id(2), Infinity, 1);
  wire.leave(id(1));
  wire.state(id(3), 7, 14);
  check(live.slice(0, -1).concat(id(3)));
  floor.self = null;
  check([]);
  assert.equal(stage.passenger(id(3)), undefined);
}

// Reproducible interleaving of quiet frames, movement, churn, skipped events
// and steps across a salon boundary. Check every occupied slot on every tick.
{
  const { wire, people, sync, floor } = table(160);
  let seed = 0x50d81a3;
  const draw = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
  for (let tick = 0; tick < 1200; ++tick) {
    for (let i = draw(tick % 7 ? 10 : 160); i > 0; --i) {
      const id = 1 + draw(150);
      switch (draw(10)) {
        case 0: case 1: wire.leave(id); break;
        case 2: if (!people.has(id)) people.set(id, { name: "Guest" }); break;
        default: wire.state(id, draw(4000) / 10, draw(4000) / 10);
      }
    }
    if (draw(70) === 0) floor.origin.y = 400 - floor.origin.y;
    if (draw(40) === 0) wire.take();
    sync();
  }
}

console.log("Passenger updates, snapshots and slot reuse passed.");
