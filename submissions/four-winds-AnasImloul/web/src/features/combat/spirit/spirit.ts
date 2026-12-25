// While you're a spirit after a KO: the world drained of colour behind a cold vignette, a countdown to taking form
// again, and a flourish of light where you stand when you do.

import type { Context } from '../../../core/context.js';
import { maybe } from '../../../core/dom.js';
import { TICK_MS } from '../../../core/time.js';
import { MODE } from '../../../net/index.js';
import type { Aimer } from '../aim.js';
import { ART, K, once, px } from '../fx/draw.js';
import type { Kit } from '../fx/stage.js';

const BACK_MS = 700;

export function installSpirit(ctx: Context, kit: Kit, aim: Aimer): void {
  const { bus, store, render, game } = ctx, me = store.state.player;
  const el = maybe('#spirit'), secs = maybe('#spirit-secs'), line = maybe('#spirit-line');
  if (!el || !secs || !line) return;
  let until = 0, by = '', shown = -1, leaving = 0;

  const show = () => {
    leaving = 0;
    el.classList.remove('spirit-back');
    until = me.spiritUntil || performance.now() + game.combat.spirit_ticks * TICK_MS;
    line.textContent = by ? `${by} knocked you out. You take form again soon` : 'You take form again soon';
    shown = -1;
    el.hidden = false;
  };

  bus.on('combat:ko', (k) => { if (k.me) { by = k.byName; if (!el.hidden) line.textContent = `${by} knocked you out. You take form again soon`; } });
  bus.on('player:spirit', show);
  bus.on('player:vitals', () => { if (me.mode === MODE.spirit && me.spiritUntil) until = me.spiritUntil; });

  bus.on('player:revived', () => {
    by = '';
    if (!el.hidden) {
      el.classList.add('spirit-back');
      leaving = performance.now() + BACK_MS;
    }
    const at = aim.origin(performance.now());
    if (!at) return;
    const x = px(at[0]), y = px(at[1]);
    kit.fx.ring(x, y, 2, 26 * K, 0.7, '#fff6c8', 3);
    kit.fx.pillar(x, y, 60 * K, 14 * K, 0.7, '#fff2b0');
    kit.fx.emit(30, x, y - 8 * K, { colours: ['#ffffff', '#fff2b0', '#ffd84a'], speed: 40, lift: 70, gravity: 30, life: 1, size: 1, glow: true, twinkle: 12, floor: false });
    kit.stage.add({ ms: 4 * 90, ground(g, t) { g.globalCompositeOperation = 'lighter'; once(g, ART.circle, t, 90, x, y, K * 2); } });
  });

  render.onFrame(40, (now) => {
    if (el.hidden) return;
    if (leaving) {
      if (now >= leaving) { el.hidden = true; el.classList.remove('spirit-back'); leaving = 0; }
      return;
    }
    if (me.mode !== MODE.spirit && me.joined) { el.hidden = true; return; }
    const s = Math.max(0, Math.ceil((until - now) / 1000));
    if (s !== shown) { shown = s; secs.textContent = String(s); }
  });

  if (me.mode === MODE.spirit) show();
}
