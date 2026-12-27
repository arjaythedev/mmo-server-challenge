// Pets, all on this side: each trots after its owner, a little behind, faster the farther it has fallen back.

import type { Painter } from '../../render/painter.js';
import { drawAnimal, SPRITE_SCALE } from '../../render/sprites.js';
import { UNIT } from '../../world/grid.js';

/** How far behind its owner, and to one side, a pet keeps (units): clear of the owner's sprite. */
const BEHIND = 20, ASIDE = 18;
/** Where a pet is (units), when it last moved and which way it looks. */
export interface PetSpot { x: number; y: number; at: number; moved: number; right: boolean }

export class Pets {
  private readonly spots = new Map<number, PetSpot>();

  /** Moves the pet of ninja `id` (at x, y facing `facing`) toward its spot behind them, framerate-independent. */
  follow(id: number, x: number, y: number, facing: number, now: number): PetSpot {
    const [bx, by] = [[0, -1], [1, 0], [-1, 0], [0, 1]][facing] ?? [0, -1], tx = x + bx! * BEHIND - by! * ASIDE, ty = y + by! * BEHIND + bx! * ASIDE + 2;
    let p = this.spots.get(id);
    if (!p) this.spots.set(id, (p = { x: tx, y: ty, at: now, moved: 0, right: false }));
    const dt = Math.min(0.1, (now - p.at) / 1000), dx = tx - p.x, dy = ty - p.y, d = Math.hypot(dx, dy);
    p.at = now;
    if (d > 300) Object.assign(p, { x: tx, y: ty });
    else if (d > 4) {
      const k = Math.min(1, dt * (3 + d / 12));
      p.x += dx * k;
      p.y += dy * k;
      p.moved = now;
      if (Math.abs(dx) > 1) p.right = dx > 0;
    }
    return p;
  }

  /** Forgets the pets of ninjas no longer in view. */
  keep(ids: ReadonlyMap<number, unknown>): void { for (const id of this.spots.keys()) if (!ids.has(id)) this.spots.delete(id); }

  draw(g: Painter, sprite: string, p: PetSpot, now: number): void {
    const moving = now - p.moved < 150, hop = moving ? Math.abs(Math.sin(now / 90)) * SPRITE_SCALE : 0;
    drawAnimal(g, sprite, p.x * UNIT, p.y * UNIT - hop, p.right, moving ? Math.floor(now / 160) : 0);
  }
}
