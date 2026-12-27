import type { Point } from '../../content/data.js';
import type { Context } from '../../core/context.js';
import { ORDER } from '../../core/interactions.js';
import { UNIT } from '../../world/grid.js';
import { climbable, compass, FOOT, lockedAhead, nearestCell, ROOF, WATER } from './model.js';

declare module '../../core/events.js' {
  interface GameEvents {
    /** You climbed: up onto the rooftops or down from them, at (x, y) in world units. */
    'layers:climbed': { up: boolean; at: Point };
  }
}

/** How often the hints look around again, in ms. */
const LOOK_MS = 250;

export function installClimb(ctx: Context): void {
  const { interactions, store, world, commands, ui, effects, game, bus } = ctx, me = store.state.player, mv = store.state.movement;
  const mask = () => world.terrain.mask;
  const spot = () => (me.joined && mv.auth ? mv.auth : null);

  /** Climbs so far: once you've found a few shrines yourself, the climbing hint stops pointing them out. */
  let climbs = 0;
  const scroll = (layer: number) => game.scrolls.find((s) => s.unlocks_layer === layer);

  interactions.add({
    order: ORDER.climb,
    prompt() {
      const s = spot();
      if (!s || !climbable(mask(), s.x, s.y)) return null;
      if (s.layer === FOOT) return { html: `${ui.ctl('F', 'Use')} Climb onto the shrine roof` };
      if (s.layer === ROOF) return { html: `${ui.ctl('F', 'Use')} Climb down` };
      return null;
    },
    use() {
      const s = spot();
      if (!s || !climbable(mask(), s.x, s.y) || (s.layer !== FOOT && s.layer !== ROOF)) return false;
      const up = s.layer === FOOT;
      if (!commands.run('move.layer', up ? ROOF : FOOT, 150)) return true;
      const x = s.x * UNIT, y = s.y * UNIT;
      effects.emit(10, x, y, { colours: ['#d8c8a8', '#b8a07a', '#8a7658'], speed: 28, lift: 14, gravity: 40, life: 0.5, size: 1, alpha: 0.8 });
      effects.ring(x, y, 2, 14, 0.35, '#e8dcc0', 1);
      climbs++;
      bus.emit('layers:climbed', { up, at: [s.x, s.y] });
      return true;
    },
  });

  let lookedAt = -LOOK_MS, ahead: number | null = null, platform: Point | null = null;
  const look = (now: number) => {
    if (now - lookedAt < LOOK_MS) return;
    lookedAt = now;
    const s = spot();
    ahead = platform = null;
    if (!s) return;
    if (s.layer === FOOT) {
      ahead = lockedAhead(mask(), s.x, s.y, mv.dir[0], mv.dir[1], world.usable);
      platform = climbs >= 3 || climbable(mask(), s.x, s.y) ? null : nearestCell(mask(), s.x, s.y, 4, (m) => (m & 3) === 3);
    }
  };

  interactions.add({
    order: ORDER.climb + 1,
    prompt(now) {
      look(now);
      if (ahead === null) return null;
      const sc = scroll(ahead), what = ahead === WATER ? 'walk on water' : 'cross the lava';
      return { html: `To ${what}, learn the <b>${sc?.name ?? 'step'}</b> at a village dojo (${sc?.cost ?? 5} scrolls)`, advice: true };
    },
  });

  interactions.add({
    order: ORDER.climb + 2,
    prompt(now) {
      look(now);
      const s = spot();
      if (!s) return null;
      if (s.layer === FOOT && platform) return { html: `Climb the shrine roof to the ${compass(s.x, s.y, platform[0], platform[1])}`, advice: true };
      return null;
    },
  });
}
