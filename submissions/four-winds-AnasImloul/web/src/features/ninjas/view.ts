// How ninjas look: their outfit's sprite in the pose their flags say, a clan ring at their feet, a name tag in the
// clan's colour with their rank, a gold coin over a bounty, a spirit drifting after a KO, smoke hiding them from other
// clans, a red ring in a duel, and their pet trotting behind.

import { clanOf, rankName, spriteName } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import type { Frozen } from '../../core/store.js';
import { MODE } from '../../net/index.js';
import type { Painter } from '../../render/painter.js';
import { uiSheetPath, clanRing, drawChar, drawTurned, shadow, SPRITE_SCALE, type Pose } from '../../render/sprites.js';
import { UNIT } from '../../world/grid.js';
import { ninjaAt, type Ninja } from './model.js';
import { Pets } from './pets.js';

const WALK_MS = 140, ACT_MS = 260, HURT_MS = 180, K = SPRITE_SCALE;

export function installNinjaView(ctx: Context): void {
  const { render, store, game, effects, prefs, world } = ctx, me = store.state.player, ninjas = store.state.ninjas;
  const pets = new Pets();
  let puffAt = 0;

  const sight = (n: Frozen<Ninja>) => {
    if (n.flags.mode !== MODE.hidden) return 1;
    return n.id === me.id || n.flags.clan === me.clan ? 0.35 : 0.06;
  };

  /** Up on a roof: you by the layer you're on; others when the cell they stand in is roof alone. Where they draw. */
  const lifted = (n: Frozen<Ninja>, ux: number, uy: number, plane: number): { y: number; base: number } => {
    const y = uy * UNIT, up = n.id === me.id ? plane === 1 : (world.terrain.maskAt(Math.floor(ux / 25), Math.floor(uy / 25)) & 3) === 2;
    const roof = up ? world.terrain.roofAt(ux, uy) : null;
    return roof ? { y: y - roof.rise, base: Math.max(y, roof.base) } : { y, base: y };
  };

  const sprite = (n: Frozen<Ninja>) => spriteName(n.look ? game.outfits[n.look.outfit]?.sprite ?? clanOf(game, n.flags.clan).sprite : clanOf(game, n.flags.clan).sprite);

  const pose = (n: Frozen<Ninja>, now: number): [Pose, number] => {
    if (now - n.actedAt < ACT_MS) return ['throw', 0];
    if (now - n.movedAt < WALK_MS * 1.5) return ['walk', Math.floor(now / WALK_MS) % 4];
    return ['walk', 0];
  };

  const body = (g: Painter, n: Frozen<Ninja>, x: number, y: number, now: number) => {
    if (n.flags.mode === MODE.spirit) {
      const bob = Math.sin(now / 300 + n.id) * 3 * K;
      g.globalAlpha = 0.55;
      drawChar(g, 'Spirit', x, y - 4 * K + bob, n.flags.facing, 'walk', Math.floor(now / 220) % 4);
      g.globalAlpha = 1;
      return;
    }
    const [p, f] = pose(n, now), name = sprite(n), a = sight(n);
    g.globalAlpha = a;
    drawChar(g, name, x, y, n.flags.facing, p, f);
    if (now - n.hurtAt < HURT_MS) {
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = a * 0.75 * (1 - (now - n.hurtAt) / HURT_MS);
      drawChar(g, name, x, y, n.flags.facing, p, f);
      g.globalCompositeOperation = 'source-over';
    }
    g.globalAlpha = 1;
  };

  /** Rings and shadows on the ground under everyone. */
  render.add('ground', 30, (f) => {
    for (const n of ninjas.all.values()) {
      const [ux, uy] = ninjaAt(n, f.now), x = ux * UNIT, a = sight(n);
      if (n.flags.mode === MODE.spirit || lifted(n, ux, uy, f.plane).y !== uy * UNIT) continue;
      const y = uy * UNIT;
      shadow(f.g, x, y, 6 * K);
      if (a > 0.2) clanRing(f.g, x, y, 7 * K, clanOf(game, n.flags.clan).colour, n.id === me.id ? 0.95 : 0.7 * a);
      if (n.flags.mode === MODE.duel) {
        f.g.save();
        f.g.globalAlpha = 0.6 + 0.3 * Math.sin(f.now / 150);
        clanRing(f.g, x, y, 10 * K, '#ff4040');
        f.g.restore();
      }
    }
  });

  /** The ninjas and their pets, sorted with everything that stands. */
  render.add('sprites', 30, (f) => {
    for (const n of ninjas.all.values()) {
      const [ux, uy] = ninjaAt(n, f.now), x = ux * UNIT, { y, base } = lifted(n, ux, uy, f.plane);
      const pet = n.look && n.look.pet >= 0 ? game.pets[n.look.pet] : undefined;
      if (pet && n.flags.mode !== MODE.spirit && sight(n) > 0.2) {
        const p = pets.follow(n.id, ux, uy, n.flags.facing, f.now);
        f.sprites.push({ base: p.y * UNIT, paint: (g) => pets.draw(g, spriteName(pet.sprite), p, f.now) });
      }
      f.sprites.push({ base, paint: (g) => { if (y !== base) shadow(g, x, y, 6 * K); body(g, n, x, y, f.now); }, see: [x, y, 16 * K] });
      if (n.flags.mode === MODE.hidden && n.id !== me.id && n.flags.clan !== me.clan && f.now - puffAt > 120) {
        puffAt = f.now;
        effects.emit(1, x, y - 6 * K, { colours: ['#d8d8e0', '#9a9aa8'], speed: 6, lift: 8, life: 0.6, size: 1, alpha: 0.35 });
      }
      if (sight(n) < 0.2) continue;
      const head = y - 17 * K - (n.flags.mode === MODE.spirit ? 4 * K : 0), clan = clanOf(game, n.flags.clan), mine = n.id === me.id;
      const showName = mine ? prefs.get('ownName') : prefs.get('names');
      const rank = n.look ? n.look.rank : 0;
      f.labels.push({
        x, y: head, text: showName ? n.name || (mine ? me.name : '') : '', colour: clan.colour,
        title: showName && rank > 0 ? rankName(game, rank) : undefined, titleColour: rank === 3 ? '#ffd84a' : '#e8d9b0', mine,
      });
    }
  });

  render.update(90, () => pets.keep(ninjas.all));

  /** Bounty coins spinning over the wanted. */
  render.add('air', 30, (f) => {
    for (const n of ninjas.all.values()) {
      if (!n.look?.wanted || n.flags.mode === MODE.spirit || sight(n) < 0.2) continue;
      const [ux, uy] = ninjaAt(n, f.now), x = ux * UNIT, y = uy * UNIT - 26 * K + Math.sin(f.now / 200) * K;
      const spin = Math.abs(Math.cos(f.now / 260));
      f.g.save();
      f.g.translate(Math.round(x), Math.round(y));
      f.g.scale(Math.max(0.2, spin), 1);
      drawTurned(f.g, uiSheetPath('items/Treasure/GoldCoin.png'), 0, 0, 0, K);
      f.g.restore();
    }
  });
}
