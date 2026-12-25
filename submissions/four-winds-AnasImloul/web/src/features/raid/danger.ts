import type { Context } from '../../core/context.js';
import { MODE } from '../../net/index.js';
import { UNIT } from '../../world/grid.js';
import { mobAt } from '../mobs/index.js';

export function installDanger({ game, store, render, prefs }: Context, bar: HTMLElement): void {
  const raid = store.state.raid, reach = game.oni.reach * UNIT;
  let danger = false;
  render.add('ground', 33, ({ g, me, now }) => {
    const mob = raid.state === 'marching' && store.state.mobs.all.get(raid.oni);
    const active = mob && mob.hpPct && store.state.player.mode !== MODE.spirit;
    if (!active) {
      if (danger) { danger = false; bar.classList.remove('in-range'); }
      return;
    }
    const pos = mobAt(mob, now), x = pos[0] * UNIT, y = pos[1] * UNIT;
    const inside = Math.hypot(me[0] - x, me[1] - y) <= reach;
    if (inside !== danger) bar.classList.toggle('in-range', danger = inside);
    g.save();
    g.translate(x, y);
    g.beginPath();
    g.arc(0, 0, reach, 0, Math.PI * 2);
    g.fillStyle = inside ? '#ff302f61' : '#f139352e';
    g.fill();
    g.strokeStyle = '#601824';
    g.lineWidth = 2.5;
    g.stroke();
    g.strokeStyle = inside ? '#ffec9b' : '#ff825d';
    g.lineWidth = 1;
    g.stroke();
    const offset = prefs.calm() ? 0 : Math.round(1.5 * Math.sin(now / 170));
    for (let i = 0; i < 8; i++) {
      g.fillStyle = '#6d1824';
      g.fillRect(-2, reach + 2 + offset, 4, 4);
      g.fillStyle = inside ? '#fff1aa' : '#ff8561';
      g.fillRect(-1, reach + 3 + offset, 2, 2);
      g.rotate(Math.PI / 4);
    }
    g.restore();
  });
}
