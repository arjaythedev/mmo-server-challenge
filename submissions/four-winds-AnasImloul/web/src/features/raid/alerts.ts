// What a raid says as it goes: the oni stirring at its lair, setting out, falling or reaching the shrine, each a
// banner (louder when it's your village) and a cue (raid:alert). The raid's ending flares at the shrine.

import type { Point } from '../../content/data.js';
import type { Context } from '../../core/context.js';
import { esc } from '../../core/dom.js';
import type { RaidState } from '../../net/index.js';
import { UNIT } from '../../world/grid.js';
import { bossName, villageOf } from './art.js';

declare module '../../core/events.js' {
  interface GameEvents {
    /** A raid moment worth a sound: mine when it's your village; at: where it happened, if known. */
    'raid:alert': { state: RaidState; mine: boolean; struck: boolean; at: Point | null };
  }
}

export function installAlerts(ctx: Context): void {
  const { bus, store, game, ui, effects, render } = ctx, r = store.state.raid, me = store.state.player;

  bus.on('raid:changed', ({ was }) => {
    if (!r.state || !me.joined) return;
    if (was === null && (r.state === 'fallen' || r.state === 'reached')) return;
    const boss = esc(bossName(game, r.boss)), v = villageOf(game, r.clan), mine = r.clan === me.clan, village = `the <b style="color:${v.colour}">${esc(v.name)}</b> village`;
    const oni = store.state.mobs.all.get(r.oni), at: Point | null = oni ? [oni.to[0], oni.to[1]] : null;
    switch (r.state) {
      case 'coming':
        ui.notify.banner(`${bossName(game, r.boss)} stirs!`, mine ? `It will march on <b>YOUR</b> village. Get home and guard the shrine!` : `It will march on ${village}. Defenders share its chest.`, 'alpha');
        break;
      case 'marching':
        ui.notify.banner('The oni marches!', mine ? `${boss} heads for your shrine. Stop it!` : `${boss} heads for ${village}'s shrine`, 'alpha');
        break;
      case 'fallen':
        ui.notify.banner('Oni defeated!', r.struck ? `<b>${game.oni.chest_scrolls} scrolls</b> and your share of the ryo` : `${boss} fell before ${village}`, 'gold');
        if (at) {
          const x = at[0] * UNIT, y = at[1] * UNIT;
          effects.pillar(x, y, 120, 26, 1.2, '#ffd84a');
          effects.ring(x, y, 6, 80, 1, '#fff2b0', 3);
          effects.emit(50, x, y - 12, { colours: ['#ffd84a', '#fff2b0', '#ffffff', '#ff9a3a'], speed: 90, lift: 90, gravity: 80, life: 1.4, size: 1, glow: true, twinkle: 10 });
          render.jolt(at[0], at[1], 6);
        }
        break;
      case 'reached': {
        ui.notify.banner('The shrine is lost!', `${boss} broke through the defenses at ${village}.`, 'alpha');
        const x = v.shrine[0] * UNIT, y = v.shrine[1] * UNIT;
        effects.ring(x, y, 8, 90, 1.1, '#ff5a3a', 4);
        effects.emit(40, x, y - 8, { colours: ['#ff5a3a', '#7a2a1e', '#2c1c19'], speed: 70, lift: 60, gravity: 60, life: 1.3, size: 1 });
        render.jolt(v.shrine[0], v.shrine[1], 8);
        break;
      }
    }
    bus.emit('raid:alert', { state: r.state, mine, struck: r.struck, at: r.state === 'reached' ? [v.shrine[0], v.shrine[1]] : at });
  });
}
