// The mark under the mouse: a small crosshair on the ground, and while the clan jutsu is ready a faint ring the size
// of its blast where it would land (held to its reach), in your clan's colour.

import { clanOf } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import { MODE } from '../../net/index.js';
import type { Aimer } from './aim.js';
import { disc, K, px, tint } from './fx/draw.js';
import { aimAt, ready } from './model.js';

export function installReticle(ctx: Context, aim: Aimer): void {
  const { render, store, game, input } = ctx, me = store.state.player, j = game.combat.jutsu;

  render.add('ground', 34, (f) => {
    if (input.touch || !me.joined || me.mode === MODE.spirit) return;
    const at = aim.pointer(f.now), from = aim.origin(f.now);
    if (!at || !from) return;
    const g = f.g, x = px(at[0]), y = px(at[1]), colour = clanOf(game, me.clan).colour;
    g.save();
    if (ready(me.cooldowns.jutsu, f.now)) {
      const land = aimAt(from, at, j.reach).point, lx = px(land[0]), ly = px(land[1]), pulse = 0.5 + 0.5 * Math.sin(f.now / 260);
      g.globalAlpha = 0.5 + 0.15 * pulse;
      disc(g, lx, ly, px(j.radius), tint(colour, 0.55), 1, tint(colour, 0.06 + 0.03 * pulse));
    }
    const s = 4 * K, gap = 1.5 * K;
    g.globalAlpha = 0.85;
    g.lineCap = 'square';
    for (const [w, c] of [[3, 'rgb(20 14 12 / 0.7)'], [1, '#fff4dc']] as const) {
      g.strokeStyle = c;
      g.lineWidth = w;
      g.beginPath();
      g.moveTo(x - s - gap, y); g.lineTo(x - gap, y);
      g.moveTo(x + gap, y); g.lineTo(x + s + gap, y);
      g.moveTo(x, y - s - gap); g.lineTo(x, y - gap);
      g.moveTo(x, y + gap); g.lineTo(x, y + s + gap);
      g.stroke();
    }
    g.restore();
  });
}
