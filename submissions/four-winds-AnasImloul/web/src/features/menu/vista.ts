// The right side of the main page: the isle around your hero, drawn from the game's own frame while the menu is open.

import { maybe } from '../../core/dom.js';
import { painterOf } from '../../render/painter.js';

export class Vista {
  private looping = false;

  constructor(private readonly root: HTMLElement, private readonly scene: () => HTMLCanvasElement) {}

  /** Keeps drawing until the menu closes; does nothing if it already is. */
  start(): void { if (!this.looping) this.live(); }

  private live(): void {
    this.looping = !this.root.hidden;
    if (!this.looping) return;
    requestAnimationFrame(() => this.live());
    const c = maybe<HTMLCanvasElement>('.vista canvas', this.root);
    if (!c) return;
    const src = this.scene(), dpr = devicePixelRatio || 1, w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const z = 3 * dpr, sw = w / z, sh = h / z, g = painterOf(c);
    g.imageSmoothingEnabled = false;
    g.fillStyle = '#06080d';
    g.fillRect(0, 0, w, h);
    if (src.width) g.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, w, h);
  }
}
