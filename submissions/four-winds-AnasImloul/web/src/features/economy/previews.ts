// Live previews for the shop and the wardrobe: every <canvas data-char> in a panel shows that character walking and
// turning, every <canvas data-pet> that animal trotting, so you see an outfit move before you buy it.

import type { Context } from '../../core/context.js';
import { $$ } from '../../core/dom.js';
import { painterOf } from '../../render/painter.js';
import { drawAnimal, drawChar } from '../../render/sprites.js';

/** A character's canvas: `data-char` its sprite name; optional `data-pet` an animal beside it. */
export const charCanvas = (name: string, size = 32, pet = ''): string =>
  `<canvas class="eco-pv" width="${size}" height="${size}" data-char="${name}"${pet ? ` data-pet="${pet}"` : ''}></canvas>`;
export const petCanvas = (name: string, size = 32): string => `<canvas class="eco-pv" width="${size}" height="${size}" data-pet="${name}"></canvas>`;

/** Draws the previews inside `root` each frame while `shown()` holds. */
export function animatePreviews({ render, prefs }: Context, root: HTMLElement, shown: () => boolean): void {
  render.onFrame(94, (now) => {
    if (!shown()) return;
    if (prefs.calm()) now = 0;
    for (const cv of $$<HTMLCanvasElement>('canvas[data-char], canvas[data-pet]', root)) {
      const rect = cv.getBoundingClientRect();
      if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) continue;
      const g = painterOf(cv), w = cv.width, h = cv.height, k = Math.max(1, Math.floor(Math.min(w, h) / 16) - (cv.dataset['char'] && cv.dataset['pet'] ? 1 : 0));
      const hover = cv.closest(':hover') !== null, beat = Math.floor(now / (hover ? 100 : 170));
      g.imageSmoothingEnabled = false;
      g.clearRect(0, 0, w, h);
      g.fillStyle = 'rgb(0 0 0 / 0.25)';
      const char = cv.dataset['char'], pet = cv.dataset['pet'];
      if (char) {
        const facing = [0, 2, 3, 1][Math.floor(now / 1600) % 4]!, cx = pet ? w * 0.42 : w / 2, foot = h - 2;
        g.beginPath();
        g.ellipse(cx, foot - 1, 6 * k, 2 * k, 0, 0, Math.PI * 2);
        g.fill();
        drawChar(g, char, cx, foot, hover ? 0 : facing, hover && beat % 10 === 0 ? 'throw' : 'walk', beat, k);
        if (pet) drawAnimal(g, pet, w * 0.8, foot, Math.floor(now / 1600) % 2 === 1, beat, Math.max(1, k - 1));
      } else if (pet) {
        const right = Math.floor(now / 2000) % 2 === 1, x = w / 2 + Math.sin(now / 600) * w * 0.12;
        g.beginPath();
        g.ellipse(x, h - 3, 6 * k, 2 * k, 0, 0, Math.PI * 2);
        g.fill();
        drawAnimal(g, pet, x, h - 2 - (beat % 4 === 0 ? k : 0), right, beat, k);
      }
    }
  });
}
