// Where you aim: the pointer while it's fresh (a mouse a few seconds, a tap the moment it throws), else the nearest
// foe in reach (another clan's ninja that can be seen, or a yokai or oni), else the way you're walking or facing.

import type { Point } from '../../content/data.js';
import type { Context } from '../../core/context.js';
import { MODE } from '../../net/index.js';
import { glide } from '../../world/move.js';
import { mobAt } from '../mobs/index.js';
import { ninjaAt } from '../ninjas/index.js';
import { aimAlong, aimAt, facingAngle, MOUSE_AIM_MS, nearest, TAP_AIM_MS, type Aim } from './model.js';

export interface Aimer {
  /** Where you are drawn now (units), or null before you're in the world. */
  origin(now: number): Point | null;
  /** The world point under a fresh pointer (units), or null. */
  pointer(now: number): Point | null;
  /** Aim something with this reach: toward `foes` (false for a jutsu aimed at friends) and, lacking all, `idle` ahead. */
  solve(reach: number, now: number, o?: { foes?: boolean; idle?: number }): Aim | null;
}

export function aimer({ store, commands, render, input }: Context): Aimer {
  const me = store.state.player, mv = store.state.movement;

  const origin = (now: number): Point | null => {
    if (!me.joined) return null;
    const p = commands.run('ninjas.at', me.id);
    return p ? [p[0], p[1]] : glide(mv, now);
  };

  const pointer = (now: number): Point | null => {
    const a = input.aim;
    if (!a || now - a.at > (input.touch ? TAP_AIM_MS : MOUSE_AIM_MS)) return null;
    return render.toWorld(a.x, a.y);
  };

  function* foes(now: number): Generator<Point> {
    const duel = store.state.duel;
    if (duel?.mine) {
      const fight = duel.fights.get(duel.mine);
      if (fight) {
        const foe = store.state.ninjas.all.get(fight.a === me.id ? fight.b : fight.a);
        if (foe && foe.flags.mode !== MODE.spirit && foe.flags.mode !== MODE.hidden) yield ninjaAt(foe, now);
      }
      return;
    }
    for (const n of store.state.ninjas.all.values()) {
      if (n.id === me.id || n.flags.clan === me.clan || n.flags.mode === MODE.duel || n.flags.mode === MODE.spirit || n.flags.mode === MODE.hidden) continue;
      yield ninjaAt(n, now);
    }
    for (const m of store.state.mobs.all.values()) if (m.hpPct > 0) yield mobAt(m, now);
  }

  return {
    origin,
    pointer,
    solve(reach, now, o = {}) {
      const from = origin(now);
      if (!from) return null;
      const at = pointer(now);
      if (at) return aimAt(from, at, reach);
      const heading = mv.aim ?? facingAngle(mv.facing);
      if (o.foes !== false) {
        const foe = nearest(from, foes(now), reach * 1.1, heading);
        if (foe) return aimAt(from, foe, reach);
      }
      return aimAlong(from, heading, Math.min(reach, o.idle ?? reach * 0.6));
    },
  };
}
