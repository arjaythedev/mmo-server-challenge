// What the shrine's views share: units to game px, the moon's colours, a clan's colour and where you stand.

import type { Point } from '../../content/data.js';
import { clanOf } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import { SPRITE_SCALE } from '../../render/sprites.js';
import { UNIT } from '../../world/grid.js';
import { glide } from '../../world/move.js';

export const K = SPRITE_SCALE;
export const px = (u: number): number => u * UNIT;

export const MOON = '#dfe8ff', MOON_GOLD = '#ffe08a', MOON_DEEP = '#8aa8e8';

/** A clan's colour, the moon's for nobody. */
export const colourOf = (ctx: Context, clan: number): string => (clan >= 0 ? clanOf(ctx.game, clan).colour : MOON);

/** Where you stand now (units), or null before you're in the world. */
export function standing(ctx: Context, now: number): Point | null {
  const me = ctx.store.state.player;
  if (!me.joined) return null;
  const p = ctx.commands.run('ninjas.at', me.id);
  return p ? [p[0], p[1]] : glide(ctx.store.state.movement, now);
}

/** A distance in units, short: 840, 2.3k. */
export const short = (d: number): string => (d >= 1000 ? `${(d / 1000).toFixed(1)}k` : String(Math.round(d)));
