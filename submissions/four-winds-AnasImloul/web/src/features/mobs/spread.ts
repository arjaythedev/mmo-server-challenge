import type { Point } from '../../content/data.js';

const STEP = Math.PI / 3, CLEARANCE = 22;
const directions = Array.from({ length: 6 }, (_, i) => [Math.cos(i * STEP), Math.sin(i * STEP)] as Point);

export interface Spread { slot: number; dx: number; dy: number }

function chooseSlot(id: number, x: number, y: number, occupied: number): number {
  const side = id % 2 ? 3 : 0;
  if (Math.abs(x) + Math.abs(y) < 1) {
    for (const slot of [side, 3 - side, 4, 5, 1, 2]) if (!(occupied & (1 << slot))) return slot;
  }
  const first = (Math.round(Math.atan2(y, x) / STEP) + 6) % 6;
  for (const offset of [0, 1, 5, 2, 4, 3]) {
    const slot = (first + offset) % 6;
    if (!(occupied & (1 << slot))) return slot;
  }
  return id % 6;
}

export function spreadYokai(m: { id: number; spread?: Spread }, dx: number, dy: number, occupied: number, blend: number, limit: number): void {
  if (!m.spread && dx * dx + dy * dy >= CLEARANCE * CLEARANCE) return;
  const s = m.spread ??= { slot: chooseSlot(m.id, dx, dy, occupied), dx: 0, dy: 0 };
  const [sx, sy] = directions[s.slot]!, distance = Math.hypot(dx, dy);
  const push = Math.max(0, Math.min(limit, CLEARANCE - distance));
  // Blend the approach direction into a stable slot as the two centres coincide.
  const slotWeight = push * Math.max(0, 1 - distance / limit);
  const radialWeight = push / Math.max(limit, distance);
  s.dx += (sx * slotWeight + dx * radialWeight - s.dx) * blend;
  s.dy += (sy * slotWeight + dy * radialWeight - s.dy) * blend;
  if (!push && Math.abs(s.dx) + Math.abs(s.dy) < 0.1) delete m.spread;
}
