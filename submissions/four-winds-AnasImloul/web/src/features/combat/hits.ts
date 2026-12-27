// HIT, shown: a number floating off whoever was struck (red on you, gold from you, green for a heal), a slash across
// them, sparks in the striker's element, the view jolting when it's you or a heavy blow, and Storm's chain jumping on.

import type { Point } from '../../content/data.js';
import type { Context } from '../../core/context.js';
import type { HitKind } from '../../net/index.js';
import { ART, K, once, px, type Art } from './fx/draw.js';
import type { Flights } from './fx/projectiles.js';
import type { Kit } from './fx/stage.js';
import { chainJump } from './fx/zones.js';
import { drawnMobAt } from '../mobs/index.js';
import { elementOf, isBig } from './model.js';
import type { Chains } from './thrown.js';

const SLASH: Partial<Record<HitKind, Art>> = { shuriken: ART.cut, tool: ART.cutX, yokai: ART.claw, oni: ART.claw };
const SPARK: Record<string, string[]> = {
  fire: ['#fff0a0', '#ffa040', '#e8553f'], water: ['#e8f6ff', '#8fd0ff', '#3f8de8'],
  leaf: ['#d8f8a0', '#5fbf4a', '#2e7a2a'], thunder: ['#ffffff', '#fff4a0', '#f0c53a'], '': ['#ffffff', '#ffd0a0', '#c04030'],
};

export function installHits(ctx: Context, kit: Kit, flights: Flights, chains: Chains): void {
  const { bus, store, game, commands, floaters } = ctx, me = store.state.player, c = game.combat;
  const base = { jutsu: c.jutsu.damage, second: Math.max(c.second.chain_lightning.damage, c.second.fire_trail.damage_per_sec), shuriken: c.shuriken.damage };

  /** Where a player or a mob is drawn now, in units. */
  const where = (id: number, now: number): Point | null => {
    const n = commands.run('ninjas.at', id);
    if (n) return [n[0], n[1]];
    const m = store.state.mobs.all.get(id);
    return m ? drawnMobAt(m, now) : null;
  };

  bus.on('net:hit', (h) => {
    const now = performance.now(), at = where(h.target, now);
    if (!at) return;
    const onMe = h.target === me.id, mine = h.from === me.id, heal = h.kind === 'heal';
    const big = !heal && isBig(h.kind, h.dmg, base), x = px(at[0]), y = px(at[1]);
    if (h.kind === 'shuriken' || (h.kind === 'tool' && h.dmg >= 30)) flights.strike(h.from, at, now);

    if (heal) {
      if (h.dmg > 0) floaters.add({ x: at[0], y: at[1], text: `+${h.dmg}`, colour: '#8ff08a', t0: now, size: 15 });
      kit.fx.emit(6, x, y - 6 * K, { colours: ['#eaffd8', '#93e07a', '#4fbf6a'], speed: 10, lift: 40, gravity: -4, life: 0.9, size: 1, glow: true, twinkle: 12, floor: false });
    } else {
      const text = big && !onMe ? `${h.dmg}!` : `${h.dmg}`;
      const colour = onMe ? '#ff5a4a' : mine ? (big ? '#ffd84a' : '#fff6e0') : '#d8ccb8';
      const jitter = (Math.random() - 0.5) * 8;
      if (h.dmg > 0) floaters.add({ x: at[0] + jitter, y: at[1], text, colour, t0: now, size: big || onMe ? 20 : 15, lift: big ? 36 : 30 });
      const slash = SLASH[h.kind];
      if (slash) {
        const turn = Math.random() < 0.5;
        kit.stage.add({
          ms: 4 * 55,
          air(g, t) {
            g.translate(x, y - 8 * K);
            if (turn) g.scale(-1, 1);
            g.globalCompositeOperation = 'lighter';
            once(g, slash, t, 55, 0, 0, big ? K * 1.3 : K);
          },
        });
      }
      const element = h.kind === 'jutsu' || h.kind === 'second' ? elementOf(game.clans, h.element) : '';
      kit.fx.emit(big ? 16 : 8, x, y - 8 * K, { colours: SPARK[element] ?? SPARK['']!, speed: big ? 90 : 60, lift: 40, gravity: 160, life: 0.45, size: 1, glow: true });
      if (big) kit.fx.flash(x, y - 8 * K, 16 * K, 0.2, '#fff0c0');
      if (onMe) kit.jolt(at[0], at[1], Math.min(7, 2 + h.dmg / 10));
      else if (mine && big) kit.jolt(at[0], at[1], 2);
      if (h.kind === 'second' && elementOf(game.clans, h.element) === 'thunder') {
        const from = chains.next(h.from, at);
        if (from) chainJump(kit, from, at, h.target);
      }
    }
    if (heal ? onMe : onMe || mine || big) bus.emit('combat:hit', { kind: h.kind, at, onMe, mine, big });
  });
}
