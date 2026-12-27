// The way to the shrine at the edge of the screen when it's out of sight: a moon-gold arrow with how far it is, that
// beats faster as the bell nears. In sight, a moon bobs over the hall instead.

import type { Context } from '../../core/context.js';
import type { Painter } from '../../render/painter.js';
import { K, MOON_GOLD, px, short, standing } from './look.js';
import { bellLeft } from './model.js';

const EDGE = 46;

function moon(g: Painter, x: number, y: number, r: number): void {
  g.fillStyle = '#fff6d8';
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  g.fillStyle = 'rgb(210 190 140 / 0.7)';
  g.beginPath(); g.arc(x - r * 0.3, y - r * 0.2, r * 0.25, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.arc(x + r * 0.35, y + r * 0.3, r * 0.18, 0, Math.PI * 2); g.fill();
}

export function installArrow(ctx: Context): void {
  const { render, store } = ctx, s = store.state.shrine;

  render.overlay(60, (o) => {
    if (!s.known) return;
    const at = standing(ctx, o.now);
    if (!at) return;
    const g = o.g, w = innerWidth, h = innerHeight, sx = o.sx(px(s.x)), sy = o.sy(px(s.y));
    const left = bellLeft(s, o.now), hurry = left < 10_000, beat = 0.5 + 0.5 * Math.sin(o.now / (hurry ? 90 : 260));
    g.save();
    if (sx > 0 && sx < w && sy > 0 && sy < h) {
      const top = sy - (78 * K + 3 * Math.sin(o.now / 300)) * o.zoom;
      g.globalAlpha = 0.9;
      g.fillStyle = 'rgb(255 224 138 / 0.25)';
      g.beginPath(); g.arc(sx, top, 14 + 6 * beat, 0, Math.PI * 2); g.fill();
      moon(g, sx, top, 8 + beat * (hurry ? 3 : 1));
      g.restore();
      return;
    }
    const cx = w / 2, cy = h / 2, dx = sx - cx, dy = sy - cy;
    const t = Math.min((w / 2 - EDGE) / Math.abs(dx || 1e-6), (h / 2 - EDGE) / Math.abs(dy || 1e-6));
    const x = cx + dx * t, y = cy + dy * t, a = Math.atan2(dy, dx), r = 15 + beat * (hurry ? 4 : 2);
    g.globalAlpha = 0.92;
    g.fillStyle = 'rgb(20 14 10 / 0.75)';
    g.beginPath(); g.arc(x, y, r + 4, 0, Math.PI * 2); g.fill();
    g.strokeStyle = MOON_GOLD;
    g.lineWidth = 2;
    g.beginPath(); g.arc(x, y, r + 4, 0, Math.PI * 2); g.stroke();
    moon(g, x, y, r * 0.55);
    g.translate(x, y);
    g.rotate(a);
    g.fillStyle = MOON_GOLD;
    g.beginPath(); g.moveTo(r + 16, 0); g.lineTo(r + 5, -8); g.lineTo(r + 5, 8); g.closePath(); g.fill();
    g.rotate(-a);
    const d = Math.hypot(s.x - at[0], s.y - at[1]);
    g.font = '16px m5x7, monospace';
    g.textAlign = 'center';
    const ty = y > h / 2 ? -r - 10 : r + 18;
    g.fillStyle = 'rgb(14 9 8 / 0.9)';
    for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [0, 2]] as const) g.fillText(short(d), ox, ty + oy);
    g.fillStyle = hurry ? '#fff2b0' : MOON_GOLD;
    g.fillText(short(d), 0, ty);
    g.restore();
  });
}
