// Water and lava under your feet: a splash or a burst of embers as you step on (and a hop when you climb), ripples or
// sparks trailing you while you walk there, and why the server refused a layer switch.

import type { Context } from '../../core/context.js';
import { UNIT } from '../../world/grid.js';
import { allows, glide } from '../../world/move.js';
import { LAVA, ROOF, WATER } from './model.js';

declare module '../../core/events.js' {
  interface GameEvents {
    /** You stepped onto another layer (from movement's me:layer): for its sound. */
    'layers:stepped': { layer: number; from: number };
  }
}

const TRAIL_MS = 200;

export function installSteps(ctx: Context): void {
  const { bus, store, render, effects, server, world, game, ui } = ctx, mv = store.state.movement, me = store.state.player;

  bus.on('me:layer', ({ layer, from, x, y }) => {
    const px = x * UNIT, py = y * UNIT;
    if (layer === WATER) {
      effects.ring(px, py, 3, 22, 0.6, '#d8f4ff', 2);
      effects.emit(14, px, py, { colours: ['#ffffff', '#bfe8ff', '#6ab8e8'], speed: 34, lift: 40, gravity: 120, life: 0.6, size: 1 });
    } else if (layer === LAVA) {
      effects.flash(px, py, 26, 0.35, 'rgb(255 140 40 / 0.6)');
      effects.emit(18, px, py, { colours: ['#ffe27a', '#ff9a3a', '#e8401f'], speed: 30, lift: 55, gravity: 30, life: 0.9, size: 1, glow: true, twinkle: 8 });
    }
    if (layer !== ROOF && from !== ROOF && layer === from) return;
    bus.emit('layers:stepped', { layer, from });
  });

  let trailAt = 0, was: [number, number] = [0, 0];
  render.update(70, (now) => {
    const l = mv.auth?.layer ?? 0;
    if (!me.joined || (l !== WATER && l !== LAVA) || now - trailAt < TRAIL_MS) return;
    trailAt = now;
    const [x, y] = glide(mv, now), moved = Math.hypot(x - was[0], y - was[1]) > 1;
    was = [x, y];
    const px = x * UNIT, py = y * UNIT;
    if (l === WATER) effects.ring(px, py + 1, 2, moved ? 14 : 9, moved ? 0.7 : 1.1, 'rgb(220 245 255 / 0.8)', 1);
    else effects.emit(moved ? 3 : 1, px, py, { colours: ['#ffe27a', '#ff9a3a', '#c8301f'], speed: 10, lift: 30, gravity: -5, life: 0.8, size: 1, glow: true, twinkle: 6 });
  });

  const scroll = (layer: number) => game.scrolls.find((s) => s.unlocks_layer === layer);
  server.onReject('layer', (reason) => {
    const a = mv.auth;
    if (reason === 'not-here') {
      ui.notify.toast('Move onto the moon emblem at a shrine to climb.', 'bad');
      return true;
    }
    if (reason === 'locked') {
      const lava = a ? allows(world.terrain.mask, a.x, a.y, LAVA) === 1 && allows(world.terrain.mask, a.x, a.y, WATER) === 0 : false;
      const sc = scroll(lava ? LAVA : WATER);
      ui.notify.toast(`Locked: learn the <b>${sc?.name ?? 'step'}</b> at any village dojo for ${sc?.cost ?? 5} scrolls.`, 'bad');
      return true;
    }
    return false;
  });
}
