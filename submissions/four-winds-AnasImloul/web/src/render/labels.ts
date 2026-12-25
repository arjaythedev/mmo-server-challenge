// Words over the world: the names, titles and speech that sprites leave in frame.labels, health bars, and numbers that
// float up and fade (damage, starlight found).

import { UNIT } from '../world/grid.js';
import { healthBar } from './sprites.js';
import { faded, type Renderer } from './renderer.js';
import { bubble, label, labelPx } from './worldtext.js';

/**
 * Words that float up from (x, y) in world units and fade. Their owner may set the scale over their life (t, 0 to 1;
 * by default from size) and whether they show at all (asked each frame; by default always).
 */
export interface Floater { x: number; y: number; text: string; colour: string; t0: number; lift?: number; size?: number; scale?: (t: number) => number; shown?: () => boolean }

const FLOAT_MS = 900;

export class Floaters {
  private readonly list: Floater[] = [];

  /** A number or word that floats up from (x, y) in world units. */
  add(f: Floater): void { this.list.push(f); }

  install(render: Renderer): void {
    render.add('air', 70, (f) => {
      for (const l of f.labels) if (l.bar !== undefined) { const bar = l.bar; faded(f.g, l.alpha ?? 1, () => healthBar(f.g, l.x, l.y, bar)); }
    });
    render.overlay(0, ({ g, dpr, sx, sy, frame }) => {
      const lp = labelPx(dpr);
      for (const l of frame.labels) {
        if (!l.text && !l.chat) continue;
        const x = sx(l.x), y = sy(l.y);
        g.globalAlpha = l.alpha ?? 1;
        if (l.text) label(g, l.text, x, y, l.colour ?? (l.pet ? '#c8f0a8' : l.mine ? '#ffe29a' : '#f1e6cc'));
        if (l.title) label(g, l.title, x, y - 11 * lp, l.titleColour ?? '#d6ab6a');
        if (l.chat) bubble(g, l.chat, x, y - (l.title ? 20 : l.text ? 9 : 0) * lp);
        g.globalAlpha = 1;
      }
    });
    render.overlay(10, ({ g, now, zoom, sx, sy }) => {
      for (let i = this.list.length - 1; i >= 0; i--) {
        const f = this.list[i]!, t = (now - f.t0) / FLOAT_MS;
        if (t >= 1) { this.list.splice(i, 1); continue; }
        if (f.shown && !f.shown()) continue;
        const x = sx(f.x * UNIT), y = sy(f.y * UNIT) - (f.lift ?? 30) * zoom - t * 28;
        g.globalAlpha = 1 - t * t;
        label(g, f.text, x, y, f.colour, f.scale ? f.scale(t) : (f.size ?? 15) >= 19 ? 2 : 1);
        g.globalAlpha = 1;
      }
    });
  }
}
