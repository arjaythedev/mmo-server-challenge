// Draws the island: the ground in chunks of CHUNK x CHUNK cells painted once into offscreen canvases (the ground tiles
// and the flat details), the moving tiles (water ripples, lava) drawn over them each frame, and the standing props
// handed back for the caller's sprite pass, sorted there by their base with everyone else.

import { offscreen } from '../../../render/painter.js';
import type { Painter } from '../../../render/painter.js';
import type { Sprite } from '../../../render/renderer.js';
import { CELL, GRID } from '../../../world/grid.js';
import { CHUNK } from '../../../world/terrain/kinds.js';
import type { TerrainArt } from './art.js';
import type { View } from './types.js';

const SPAN = CHUNK * CELL, KEEP = 48;

interface Chunk { canvas: HTMLCanvasElement; moving: number[] }

export class TerrainPainter {
  private readonly chunks = new Map<number, Chunk>();

  constructor(readonly terrain: TerrainArt) {}

  /** One ground tile at (x, y) world px. */
  private tile(g: Painter, t: number, x: number, y: number): void {
    const cols = this.terrain.world.cols;
    g.drawImage(this.terrain.ground, (t % cols) * CELL, Math.floor(t / cols) * CELL, CELL, CELL, x, y, CELL, CELL);
  }

  /** A chunk's canvas, painted on first use; the least recently used are dropped past KEEP. */
  private chunk(kx: number, ky: number): Chunk {
    const k = ky * 1024 + kx, had = this.chunks.get(k);
    if (had) { this.chunks.delete(k); this.chunks.set(k, had); return had; }
    const { canvas, g } = offscreen(SPAN, SPAN), moving: number[] = [], t = this.terrain;
    g.imageSmoothingEnabled = false;
    for (let y = 0; y < CHUNK; y++) for (let x = 0; x < CHUNK; x++) {
      const cx = kx * CHUNK + x, cy = ky * CHUNK + y;
      if (cx >= GRID || cy >= GRID) continue;
      const tile = t.cells[cy * GRID + cx]!;
      if (t.moves(tile)) moving.push(cy * GRID + cx);
      this.tile(g, tile, x * CELL, y * CELL);
    }
    for (const p of t.flatIn(kx, ky)) g.drawImage(t.sheet, p.sx, p.sy, p.w, p.h, p.x - kx * SPAN, p.y - ky * SPAN, p.w, p.h);
    const c = { canvas, moving };
    this.chunks.set(k, c);
    if (this.chunks.size > KEEP) this.chunks.delete(this.chunks.keys().next().value!);
    return c;
  }

  /**
   * Draws the ground under view {x, y, w, h} (world px) at animation step `frame`, and returns the standing props
   * that may show in it, for the caller to sort with its own sprites.
   */
  draw(g: Painter, view: View, frame: number): Sprite[] {
    const t = this.terrain, step = Math.floor(frame / 2);
    const kx0 = Math.max(0, Math.floor(view.x / SPAN)), ky0 = Math.max(0, Math.floor(view.y / SPAN));
    const kx1 = Math.min(Math.ceil(GRID / CHUNK) - 1, Math.floor((view.x + view.w) / SPAN)), ky1 = Math.min(Math.ceil(GRID / CHUNK) - 1, Math.floor((view.y + view.h) / SPAN));
    for (let ky = ky0; ky <= ky1; ky++) for (let kx = kx0; kx <= kx1; kx++) {
      const c = this.chunk(kx, ky);
      g.drawImage(c.canvas, kx * SPAN, ky * SPAN);
      for (const i of c.moving) {
        const cx = i % GRID, cy = (i / GRID) | 0, x = cx * CELL, y = cy * CELL;
        if (x + CELL < view.x || y + CELL < view.y || x > view.x + view.w || y > view.y + view.h) continue;
        this.tile(g, t.tileAt(cx, cy, step), x, y);
      }
    }
    const out: Sprite[] = [], below = Math.floor((view.y + view.h + t.reach) / SPAN);
    for (let ky = Math.max(0, ky0 - 1); ky <= below; ky++) for (let kx = Math.max(0, kx0 - 1); kx <= kx1 + 1; kx++) {
      for (const p of t.standingIn(kx, ky)) {
        if (p.x + p.w < view.x || p.y + p.h < view.y || p.x > view.x + view.w || p.y > view.y + view.h) continue;
        out.push({ base: p.base, img: t.sheet, x: p.x, y: p.y, sx: p.sx + (p.frames > 1 ? (step % p.frames) * p.w : 0), sy: p.sy, sw: p.w, sh: p.h, name: p.name });
      }
    }
    return out;
  }
}
