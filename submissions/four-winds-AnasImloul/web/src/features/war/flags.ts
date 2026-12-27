// The war on the ground: at the heart of each region, the banner of the clan that holds it flaps on a tall pole over
// a stone footing, and bursts into the new colour when it changes hands.

import { regionCentre } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import type { Painter } from '../../render/painter.js';
import { SPRITE_SCALE } from '../../render/sprites.js';
import { UNIT } from '../../world/grid.js';

/** The pack's animated flags (4 frames of 16 px), by clan, and a white one for a region nobody holds. */
export interface FlagArt { clans: readonly HTMLImageElement[]; none: HTMLImageElement }

const K = SPRITE_SCALE, FRAME_MS = 140, POLE = 30;

function flag(g: Painter, img: HTMLImageElement, x: number, y: number, frame: number): void {
  g.fillStyle = '#6c6672';
  g.fillRect(Math.round(x - 5 * K), Math.round(y - 3 * K), 10 * K, 4 * K);
  g.fillStyle = '#8e8794';
  g.fillRect(Math.round(x - 4 * K), Math.round(y - 4 * K), 8 * K, 2 * K);
  g.fillStyle = '#4a2e1c';
  g.fillRect(Math.round(x - K), Math.round(y - POLE * K), 2 * K, POLE * K);
  g.fillStyle = '#e0b46c';
  g.fillRect(Math.round(x - K), Math.round(y - (POLE + 2) * K), 2 * K, 2 * K);
  g.drawImage(img, (frame & 3) * 16, 0, 16, 16, Math.round(x + K), Math.round(y - (POLE - 1) * K), 16 * K, 16 * K);
}

export function installFlags(ctx: Context, art: FlagArt): void {
  const { bus, render, store, effects, game } = ctx, s = store.state.shrine;

  render.add('sprites', 32, (f) => {
    const v = f.view, m = 40 * K;
    s.banners.forEach((c, r) => {
      const [ux, uy] = regionCentre(r), x = ux * UNIT, y = uy * UNIT;
      if (x < v.x - m || x > v.x + v.w + m || y < v.y - m || y > v.y + v.h + m) return;
      const img = c >= 0 ? art.clans[c & 3] ?? art.none : art.none, frame = Math.floor(f.now / FRAME_MS) + r;
      f.sprites.push({ base: y, paint: (g) => flag(g, img, x, y, frame) });
    });
  });

  bus.on('shrine:banners', ({ changed }) => {
    for (const r of changed) {
      const c = s.banners[r] ?? -1, [ux, uy] = regionCentre(r), x = ux * UNIT, y = uy * UNIT - (POLE - 6) * K;
      const colour = c >= 0 ? game.clans[c & 3]?.colour ?? '#ffffff' : '#ffffff';
      effects.ring(x, y, 2 * K, 24 * K, 0.8, colour, 2);
      effects.emit(24, x, y, { colours: [colour, '#ffffff'], speed: 50, lift: 30, gravity: 60, life: 1.4, size: K, twinkle: 8, floor: false });
    }
  });
}
