// THROWN, animated: what left someone's hands, flying from where they are drawn and landing where the server put it.
// Fuses burn down on our clock and go off with their blast; the clan jutsu lands after its telegraph.

import type { Point } from '../../content/data.js';
import type { Context } from '../../core/context.js';
import { TICK_MS } from '../../core/time.js';
import { explosion, fuse, jutsu } from './fx/blasts.js';
import { ICON, K, px } from './fx/draw.js';
import { Flights, kunai, toss, volley } from './fx/projectiles.js';
import type { Kit } from './fx/stage.js';
import { caltrops, chainStrike, fireTrail, healingRain, rootingGrove, smoke } from './fx/zones.js';
import { elementOf } from './model.js';

/** Where each Storm caster's chain lightning last struck, so the next HIT of it jumps on from there. */
export class Chains {
  private readonly last = new Map<number, { at: Point; t: number }>();

  start(from: number, at: Point): void { this.last.set(from, { at, t: performance.now() }); }

  /** The point the chain jumps from to reach `to`, and moves it on; null when no chain of `from` is crackling. */
  next(from: number, to: Point): Point | null {
    const c = this.last.get(from), now = performance.now();
    if (!c || now - c.t > 1200) return null;
    const was = c.at;
    this.last.set(from, { at: to, t: now });
    return was;
  }
}

/** How far a drawn ninja may be from where the server says it threw and still be where the throw starts. */
const NEAR = 60;

export function installThrown(ctx: Context, kit: Kit, flights: Flights, chains: Chains): void {
  const { bus, store, game, commands } = ctx, me = store.state.player, c = game.combat;
  const tool = (i: number) => c.tools[i] ?? { radius: 40, reach: 60, fuse: 20, ticks: 100, speed: 20, range: 200 };

  bus.on('net:thrown', (t) => {
    const o: Point = [t.x, t.y], seen = commands.run('ninjas.at', t.from);
    const hand: Point = seen && Math.hypot(seen[0] - o[0], seen[1] - o[1]) < NEAR ? [seen[0], seen[1]] : o;
    const dx = Math.cos(t.aim), dy = Math.sin(t.aim), land: Point = [o[0] + dx * t.dist, o[1] + dy * t.dist];
    const element = elementOf(game.clans, t.element), colour = kit.colour(element), mine = t.from === me.id;
    const seed = (t.from * 2654435761 + Math.floor(performance.now())) >>> 0;
    const blast = (kind: typeof t.kind, at: Point, big: boolean) => bus.emit('combat:blast', { kind, element, at, big, mine });
    const flourish = () => {
      const x = px(hand[0]), y = px(hand[1]);
      kit.fx.ring(x, y, 2, 14 * K, 0.4, colour, 2);
      kit.fx.emit(12, x, y - 8 * K, { colours: ['#ffffff', colour], speed: 30, lift: 40, gravity: 40, life: 0.5, size: 1, glow: true });
    };

    switch (t.kind) {
      case 'shuriken': volley(kit.stage, flights, t.from, hand, t.aim, c.shuriken); break;
      case 'kunai': kunai(kit.stage, flights, t.from, hand, t.aim, tool(2).speed ?? 26, t.dist || (tool(2).range ?? 220)); break;
      case 'bomb': {
        const b = tool(0), ms = (b.fuse ?? 16) * TICK_MS, fly = Math.min(ms - 100, 320);
        toss(kit.stage, ICON.bomb, hand, land, fly, 1.5);
        fuse(kit, ICON.bomb, land, b.radius ?? 45, ms - fly, fly);
        kit.stage.later(ms, () => { explosion(kit, land, b.radius ?? 45); blast('bomb', land, false); });
        break;
      }
      case 'caltrops': {
        const z = tool(1), fly = 300;
        toss(kit.stage, ICON.caltrop, hand, land, fly, 3);
        caltrops(kit, land, z.radius ?? 40, (z.ticks ?? 120) * TICK_MS - fly, fly, seed);
        kit.stage.later(fly, () => blast('caltrops', land, false));
        break;
      }
      case 'dynamite': {
        const d = tool(3), ms = (d.fuse ?? 60) * TICK_MS, fly = 260;
        toss(kit.stage, ICON.crate, hand, land, fly, 0.4);
        fuse(kit, ICON.crate, land, d.radius ?? 70, ms - fly, fly);
        kit.stage.later(ms, () => { explosion(kit, land, d.radius ?? 70, true); blast('dynamite', land, true); });
        break;
      }
      case 'jutsu': {
        const delay = c.jutsu.delay * TICK_MS;
        flourish();
        jutsu(kit, element, land, c.jutsu.radius, delay, seed);
        kit.stage.later(delay, () => blast('jutsu', land, false));
        break;
      }
      case 'second': {
        const s = c.second;
        flourish();
        if (element === 'fire') fireTrail(kit, hand, t.aim, t.dist || s.fire_trail.length, s.fire_trail.width, s.fire_trail.ticks * TICK_MS, seed);
        else if (element === 'water') healingRain(kit, land, s.healing_rain.radius, s.healing_rain.ticks * TICK_MS, seed);
        else if (element === 'leaf') rootingGrove(kit, land, s.rooting_grove.radius, s.rooting_grove.ticks * TICK_MS, seed);
        else if (element === 'thunder') { chainStrike(kit, hand, land, seed); chains.start(t.from, land); kit.jolt(land[0], land[1], 2); }
        break;
      }
      case 'smoke': smoke(kit, hand); break;
    }
    bus.emit('combat:cast', { kind: t.kind, element, at: hand, mine });
  });
}
