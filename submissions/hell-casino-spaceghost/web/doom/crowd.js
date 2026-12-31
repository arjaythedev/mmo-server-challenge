// STATE updates passengers in place. A tick can also contain a LEAVE,
// a fresh STATE for the same ID, or a first position long after INFO.
export function trackPeople(people) {
  let revision = 0, membership = [], moved = [];

  // Hell Casino keeps a slot in the low 16 bits and its generation in
  // the high bits. Check the entire ID before following a cached value.
  const slots = new Array(65536), ids = new Uint32Array(65536);
  function clear() {
    slots.fill(undefined);
    people.clear();
    membership = [];
    moved = [];
    ++revision;
  }

  function leave(id) {
    const slot = id & 65535;
    if (ids[slot] === id) slots[slot] = undefined;
    if (people.delete(id)) membership.push(id);
  }

  function arrive(id, x, y, slot) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return leave(id);
    let q = people.get(id);
    if (!q) {
      q = {};
      people.set(id, q);
    }
    ids[slot] = id;
    slots[slot] = q;
    if (q.x !== x || q.y !== y) move(q, id, x, y);
  }

  function move(q, id, x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return leave(id);
    if (q.x === undefined) membership.push(id);
    q.x = x;
    q.y = y;
    // Dense movement costs less as a linear walk than a lookup per ID.
    if (moved) {
      if (moved.length * 8 >= people.size) moved = null;
      else moved.push(id);
    }
  }

  // Most STATE rows repeat a known position. Keep the common path to
  // a direct slot check, without allocating a new object or queuing work.
  function state(id, x, y) {
    const slot = id & 65535, q = slots[slot];
    if (!q || ids[slot] !== id) arrive(id, x, y, slot);
    else if (q.x !== x || q.y !== y) move(q, id, x, y);
  }

  function take() {
    const delta = { revision: ++revision, membership, moved };
    membership = [];
    moved = [];
    return delta;
  }

  return { clear, leave, state, take };
}

// Keep the same renderer slot until LEAVE. Only changed positions and
// the first stationary tick after a run need to reach the native engine.
export function createCrowd(doom, mapPosition) {
  const capacity = doom._casino_capacity();
  const active = new Map(), free = [], passengers = [];
  // The full ID remains authoritative. Two generations can coexist
  // while a LEAVE is in flight, so keep active as the fallback.
  const bySlot = new Array(65536);
  const present = q => Number.isFinite(q?.x) && Number.isFinite(q.y);
  const pending = [];
  let serial = 0, originX, originY, revision, viewer, previous, overflow = false;

  function reconcile(people, own, self, ids) {
    // Drain departures before boarding anyone, even at capacity.
    let firstGap = passengers.length;
    for (const id of ids ?? active.keys()) {
      const actor = active.get(id);
      if (!actor) continue;
      const q = self && id !== own && people.get(id);
      if (present(q)) actor.source = q;
      else {
        doom._casino_peer(actor.slot, 0, 0, 0, 0);
        active.delete(id);
        if (bySlot[id & 65535] === actor) bySlot[id & 65535] = undefined;
        free.push(actor.slot);
        actor.source = null;
        firstGap = Math.min(firstGap, actor.index);
      }
    }
    // Preserve draw order and leave the unchanged prefix alone.
    if (firstGap < passengers.length) {
      let count = firstGap;
      for (let i = firstGap + 1; i < passengers.length; ++i) {
        const actor = passengers[i];
        if (!actor.source) continue;
        actor.index = count;
        passengers[count++] = actor;
      }
      passengers.length = count;
    }
    overflow = false;
    if (!self) return;
    for (const id of ids ?? people.keys()) {
      if (id === own || active.has(id)) continue;
      const source = people.get(id);
      if (!present(source)) continue;
      if (!free.length && serial >= capacity) {
        overflow = true;
        break;
      }
      const actor = {
        id, slot: free.length ? free.pop() : serial++, source,
        index: passengers.length, pending: false, moving: false,
        netX: undefined, netY: undefined, x: undefined, y: undefined,
      };
      active.set(id, actor);
      bySlot[id & 65535] = actor;
      passengers.push(actor);
    }
  }

  function collect(ids) {
    for (const id of ids) {
      const fast = bySlot[id & 65535];
      const actor = fast?.id === id ? fast : active.get(id);
      if (actor && !actor.pending) {
        actor.pending = true;
        pending.push(actor);
      }
    }
  }

  function sync({ people, own, self, origin, project, delta }) {
    // WebRTC replaces the people map's values. Read a full snapshot on
    // that path and whenever a stock feed has skipped a revision.
    const incremental = self && delta && viewer === own && delta.revision === revision + 1;
    revision = self ? delta?.revision : undefined;
    viewer = own;
    const ids = incremental && !overflow ? delta.membership : null;
    if (!ids || ids.length) reconcile(people, own, self, ids);
    if (!self) {
      previous = null;
      return;
    }
    // Crossing a salon boundary moves even stationary peers on screen.
    const rebase = !origin || origin.x !== originX || origin.y !== originY;
    originX = origin?.x;
    originY = origin?.y;
    // Also visit last tick's movers once more to settle their walk.
    const moved = ids && !rebase ? delta.moved : null;
    let updates = passengers;
    if (moved && previous) {
      collect(moved);
      collect(previous);
      updates = pending;
    }
    previous = moved;
    for (const actor of updates) {
      actor.pending = false;
      const q = actor.source;
      if (rebase || q.x !== actor.netX || q.y !== actor.netY) {
        const { x, y } = mapPosition(project(q, self, origin));
        actor.netX = q.x;
        actor.netY = q.y;
        if (x !== actor.x || y !== actor.y) {
          actor.moving = actor.x !== undefined;
          actor.x = x;
          actor.y = y;
          doom._casino_peer(actor.slot, x, y, 1, actor.id);
          continue;
        }
      }
      if (actor.moving) {
        doom._casino_peer(actor.slot, actor.x, actor.y, 1, actor.id);
        actor.moving = false;
      }
    }
    pending.length = 0;
  }
  return { sync, passengers, passenger: id => active.get(id) };
}
