import { crossDoor } from "./arena/portals.js";

// Each v1 salon spans 400 protocol units. Preserve human scale at the tables and unfold the outer decks.
function stretch(value, rate, outer) {
  const d = Math.abs(value);
  return (
    Math.sign(value) *
    (d <= 80 ? d * rate : 80 * rate + ((d - 80) * (outer - 80 * rate)) / 120)
  );
}
function unstretch(value, rate, outer) {
  const d = Math.abs(value);
  return (
    Math.sign(value) *
    (d <= 80 * rate
      ? d / rate
      : 80 + ((d - 80 * rate) * 120) / (outer - 80 * rate))
  );
}
export function salonCenter(p) {
  return {
    x: Math.min(24, Math.max(0, Math.floor(p.x / 400))) * 400 + 200,
    y: Math.min(24, Math.max(0, Math.floor(p.y / 400))) * 400 + 200,
  };
}

export function toMap(p, c, rtc) {
  const dx = p.x - c.x,
    dy = p.y - c.y;
  return rtc
    ? { x: 2 * dx, y: -165 - 2 * dy }
    : {
        x: stretch(dx, 5.65, 2700),
        y: -165 - stretch(dy, 2.2, dy < 0 ? 3909 : 3579),
      };
}
export function fromMap(p, c, rtc) {
  const dy = -165 - p.y;
  return rtc
    ? { x: c.x + p.x / 2, y: c.y + dy / 2 }
    : {
        x: c.x + unstretch(p.x, 5.65, 2700),
        y: c.y + unstretch(dy, 2.2, dy < 0 ? 3909 : 3579),
      };
}

// The v1 server repeats the last MOVE. Bound a held key even if the page
// stalls during a door transition. This only schedules a stop. Once the
// server confirms it, a still-held key can continue from the actual pose.
export function strideLimit(nav, doors, p, dx, dy) {
  if (!dx && !dy) return 0;
  const c = salonCenter(p);
  let a = toMap(p, c, false);
  // No straight path through a 400-unit square exceeds 114 strides.
  for (let i = 1; i <= 114; i++) {
    p = { x: Math.fround(p.x + 5 * dx), y: Math.fround(p.y + 5 * dy) };
    const end = salonCenter(p);
    if (end.x !== c.x || end.y !== c.y) return Math.max(1, i - 1);
    const b = toMap(p, c, false);
    if (!nav.visible(a, b)) return Math.max(1, i - 1);
    if (doors.some(door => crossDoor(a, b, door))) return i;
    a = b;
  }
  return 114;
}

// Manual movement in the stock v1 world. Each nonzero MOVE advances five
// units, even when only the component parallel to a wall survives.
export function deckStride(nav, p, dx, dy) {
  if (!dx && !dy) return [0, 0];
  const c = salonCenter(p);
  const a = toMap(p, c, false);
  const floor = nav.onDeck(a.x, a.y);
  const to = fromMap({ x: a.x + dx * 32, y: a.y + dy * 32 }, c, false);
  const nx = to.x - p.x, ny = to.y - p.y;

  function attempt(x, y) {
    const length = Math.hypot(x, y);
    if (!length) return;
    x /= length;
    y /= length;
    const next = { x: Math.fround(p.x + 5 * x), y: Math.fround(p.y + 5 * y) };
    const end = salonCenter(next);
    if (end.x !== c.x) return;
    const step = toMap(next, end, false);
    if (end.y === c.y) {
      if (nav.visible(floor, step)) return [x, y];
    } else {
      // A single tick can cross into the next copy of MAP01.
      const seam = end.y < c.y ? 3744 : -3744;
      if (Math.abs(step.x) < 224 &&
          nav.visible(floor, { x: step.x, y: seam }) &&
          nav.visible({ x: step.x, y: -seam }, step)) return [x, y];
    }
  }

  const straight = attempt(nx, ny);
  if (straight) return straight;
  if (a.x !== floor.x || a.y !== floor.y) {
    // The server keeps the last input during a stalled frame. If the true
    // position has overshot into a solid cell, walk back to the same patch
    // of floor that onDeck shows us. Never test visibility from inside a wall.
    const back = fromMap(floor, c, false);
    const x = back.x - p.x, y = back.y - p.y;
    const length = Math.hypot(x, y);
    // On the stretched outer decks a stride can overshoot the whole
    // cell. Find a legal landing on the same patch before moving.
    if (length < 5) {
      const angle = Math.atan2(y, x);
      for (let i = 0; i < 32; ++i) {
        const turn = angle + (i & 1 ? i + 1 : -i) * Math.PI / 32;
        const recovery = attempt(Math.cos(turn), Math.sin(turn));
        if (recovery) return recovery;
      }
    }
    return length ? [x / length, y / length] : [0, 0];
  }
  if (nx && ny) return attempt(nx, 0) || attempt(0, ny) || [0, 0];
  return [0, 0];
}

// A stop can be right on the edge of a platform. Being within five
// units of it does not guarantee that we can step up. From outside its
// cell, take one full stride towards the stop. If the stride would carry
// us out through a side, spend the remaining distance walking inwards.
export function platformStride(p, cart) {
  const x = Math.floor(cart.x / 25) * 25, y = Math.floor(cart.y / 25) * 25;
  const dx = cart.x - p.x, dy = cart.y - p.y;
  const d = Math.hypot(dx, dy);
  if (d === 0 || d > 5) return;
  const sx = dx / d, sy = dy / d;
  const clamp = (v, a) => Math.min(a + 24.99, Math.max(a + .01, v));
  if (p.x < x || p.x >= x + 25) {
    const along = (clamp(p.y + 5 * sy, y) - p.y) / 5;
    if (Math.abs(along) >= Math.abs(sy)) return [sx, sy];
    return [Math.sign(dx) * Math.sqrt(1 - along * along), along];
  }
  if (p.y < y || p.y >= y + 25) {
    const along = (clamp(p.x + 5 * sx, x) - p.x) / 5;
    if (Math.abs(along) >= Math.abs(sx)) return [sx, sy];
    return [along, Math.sign(dy) * Math.sqrt(1 - along * along)];
  }
}
