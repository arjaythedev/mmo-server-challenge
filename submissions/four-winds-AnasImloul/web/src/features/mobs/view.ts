// How yokai and oni look: yokai from their monster sheets, walking when they move and flashing when struck; oni as
// giants (the dragon in segments), with their health over their heads; a puff of smoke where one falls.

import { spriteName } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import type { Frozen } from '../../core/store.js';
import { ONI_KIND } from '../../net/index.js';
import { drawDragon, drawOni, DragonTrail, oniActionMs, type OniAction } from '../../render/oni.js';
import type { Label } from '../../render/renderer.js';
import type { Painter } from '../../render/painter.js';
import { drawMonster, drawStrip, shadow, SPRITE_SCALE } from '../../render/sprites.js';
import { UNIT } from '../../world/grid.js';
import { ninjaAt } from '../ninjas/index.js';
import { drawnMobAt, isOni, type Mob } from './model.js';

const K = SPRITE_SCALE, HIT_MS = 160;
interface Puff { x: number; y: number; t0: number; big: boolean }

export function installMobView({ render, store, game, bus }: Context): void {
  const mobs = store.state.mobs, trails = new Map<number, DragonTrail>(), actions = new Map<number, { action: OniAction; t0: number }>(), puffs: Puff[] = [];

  const yokai = (g: Painter, m: Frozen<Mob>, x: number, y: number, now: number, alpha: number) => {
    const kind = game.yokai.kinds[m.kind], moving = now - m.movedAt < 200;
    if (!kind) return;
    const name = spriteName(kind.sprite), frame = moving ? Math.floor(now / 160) : Math.floor(now / 400) % 2;
    g.globalAlpha = alpha;
    drawMonster(g, name, x, y, m.facing, frame);
    if (now - m.hitAt < HIT_MS) {
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.8 * alpha;
      drawMonster(g, name, x, y, m.facing, frame);
      g.globalCompositeOperation = 'source-over';
    }
    g.globalAlpha = 1;
  };

  const oni = (g: Painter, labels: Label[], m: Frozen<Mob>, x: number, y: number, now: number) => {
    const boss = game.oni.bosses[m.kind - ONI_KIND];
    if (!boss) return;
    const name = spriteName(boss.sprite);
    let height: number;
    if (name.startsWith('Dragon')) {
      let t = trails.get(m.id);
      if (!t) trails.set(m.id, (t = new DragonTrail()));
      t.push(x, y);
      height = drawDragon(g, name, x, y, t, now);
    } else {
      let a = actions.get(m.id);
      const want: OniAction = now - m.hitAt < 300 ? 'hit' : now - m.movedAt < 250 ? 'walk' : 'idle';
      if (!a || (a.action !== want && (a.action === 'idle' || a.action === 'walk' || now - a.t0 > oniActionMs(name, a.action)))) actions.set(m.id, (a = { action: want, t0: now }));
      height = drawOni(g, name, x, y, a.action, now, a.t0);
    }
    labels.push({ x, y: y - height - 10 * K, text: boss.name, colour: '#ff8a6a' });
    labels.push({ x, y: y - height - 6 * K, bar: m.hpPct });
  };

  render.add('ground', 32, (f) => {
    for (const m of mobs.all.values()) {
      const [ux, uy] = drawnMobAt(m, f.now);
      shadow(f.g, ux * UNIT, uy * UNIT, isOni(m.kind) ? 22 * K : 6 * K);
    }
  });

  render.add('sprites', 32, (f) => {
    const me = store.state.ninjas.all.get(store.state.player.id), player = me && ninjaAt(me, f.now);
    for (const m of mobs.all.values()) {
      const [ux, uy] = drawnMobAt(m, f.now), x = ux * UNIT, y = uy * UNIT, big = isOni(m.kind);
      let base = y, alpha = 1, barY = y - 18 * K;
      if (m.spread && player && uy >= player[1]) {
        const d = Math.hypot(ux - player[0], uy - player[1]);
        const overlap = Math.max(0, Math.min(1, (22 - d) / 12));
        if (d <= 12) base = player[1] * UNIT - 0.01;
        alpha = 1 - 0.6 * Math.max(0, 1 - Math.abs(d - 12) / (d < 12 ? 2 : 10));
        barY -= (y - player[1] * UNIT) * overlap;
      }
      f.sprites.push({ base, paint: (g) => (big ? oni(g, f.labels, m, x, y, f.now) : yokai(g, m, x, y, f.now, alpha)) });
      if (!big && m.hpPct < 100) f.labels.push({ x, y: barY, bar: m.hpPct, alpha });
    }
  });

  bus.on('mobs:gone', ({ id, kind, x, y, died }) => {
    trails.delete(id);
    actions.delete(id);
    if (died) puffs.push({ x: x * UNIT, y: y * UNIT, t0: performance.now(), big: isOni(kind) });
  });

  render.add('air', 20, (f) => {
    for (let i = puffs.length - 1; i >= 0; i--) {
      const p = puffs[i]!, n = Math.floor((f.now - p.t0) / 70);
      if (n >= 6) { puffs.splice(i, 1); continue; }
      drawStrip(f.g, 'fx/Smoke/Smoke/SpriteSheet.png', 32, n, p.x, p.y - 8 * K, p.big ? K * 3 : K);
    }
  });

}
