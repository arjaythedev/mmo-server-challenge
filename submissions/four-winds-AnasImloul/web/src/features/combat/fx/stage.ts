// What fighting puts on screen for a while: shows (a flight, a blast, a zone) drawn on the ground or in the air until
// they end, and things that happen later (a fuse burning down). Everything here runs on the renderer's clock.

import type { Fx } from '../../../render/fx.js';
import type { Painter } from '../../../render/painter.js';
import type { Frame, Renderer } from '../../../render/renderer.js';

export interface Show {
  /** When it starts (performance.now() ms) and how long it lasts. */
  t0: number; ms: number;
  /** Drawn on the ground (under who stands there) and in the air (over them); t is ms since it started. */
  ground?(g: Painter, t: number, f: Frame): void;
  air?(g: Painter, t: number, f: Frame): void;
  /** Set to end it early. */
  done?: boolean;
}

/** What every effect is drawn with: the stage, the particles, a shake (world units) and the clans' colours. */
export interface Kit { stage: Stage; fx: Fx; jolt(x: number, y: number, amp: number): void; colour(element: string): string }

export class Stage {
  private shows: Show[] = [];
  private timers: { at: number; fn: () => void }[] = [];

  constructor(render: Renderer) {
    render.update(60, (now) => {
      for (let i = this.timers.length - 1; i >= 0; i--) {
        const t = this.timers[i]!;
        if (t.at > now) continue;
        this.timers.splice(i, 1);
        try { t.fn(); } catch (e) { console.error('combat timer:', e); }
      }
      this.shows = this.shows.filter((s) => !s.done && now - s.t0 < s.ms);
    });
    render.add('ground', 36, (f) => this.paint(f, 'ground'));
    render.add('air', 35, (f) => this.paint(f, 'air'));
  }

  /** Puts a show on, starting `delay` ms from now. */
  add(s: Omit<Show, 't0'>, delay = 0): Show {
    const show = { ...s, t0: performance.now() + delay } as Show;
    this.shows.push(show);
    return show;
  }

  /** Runs fn in `ms`. */
  later(ms: number, fn: () => void): void { this.timers.push({ at: performance.now() + ms, fn }); }

  private paint(f: Frame, layer: 'ground' | 'air'): void {
    for (const s of this.shows) {
      const t = f.now - s.t0, draw = s[layer];
      if (!draw || s.done || t < 0 || t > s.ms) continue;
      f.g.save();
      try { draw.call(s, f.g, t, f); } finally { f.g.restore(); }
    }
  }
}
