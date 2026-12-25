// KOs and bounties: the spirit leaving whoever fell, a banner when you knock someone out or are knocked out, the KO
// told to the rest of the game with names (combat:ko), and word when a bounty comes to hang over your head.

import type { Point } from '../../content/data.js';
import type { Context } from '../../core/context.js';
import { esc } from '../../core/dom.js';
import { ART, K, once, px } from './fx/draw.js';
import type { Kit } from './fx/stage.js';

export function installKo(ctx: Context, kit: Kit): void {
  const { bus, store, commands, ui } = ctx, me = store.state.player;
  const name = (id: number) => commands.run('ninjas.name', id) || 'a ninja';

  bus.on('net:ko', (k) => {
    const seen = commands.run('ninjas.at', k.victim), at: Point | null = seen ? [seen[0], seen[1]] : null;
    const mine = k.by === me.id, mineDown = k.victim === me.id, victimName = name(k.victim), byName = k.by ? name(k.by) : '';
    if (at) {
      const x = px(at[0]), y = px(at[1]);
      kit.stage.add({ ms: 5 * 110 + 300, air(g, t) { g.globalAlpha = Math.min(1, (850 - t) / 300); once(g, ART.spirit, t, 110, x, y - 10 * K - t * 0.03, K * 1.4); } });
      kit.fx.ring(x, y, 4, 22 * K, 0.6, '#e8f0ff', 2);
      kit.fx.emit(20, x, y - 8 * K, { colours: ['#ffffff', '#cfe0ff', '#8aa8e8'], speed: 30, lift: 50, gravity: -10, drag: 1, life: 1.2, size: 1, glow: true, twinkle: 9, floor: false });
      if (mine || mineDown) kit.jolt(at[0], at[1], mineDown ? 8 : 4);
    }
    if (mineDown) {
      ui.notify.banner('Knocked out', byName ? `${byName} got you. Your spirit drifts a while.` : 'Your spirit drifts a while.', 'alpha');
    }
    bus.emit('combat:ko', { victim: k.victim, by: k.by, victimName, byName, bounty: k.bounty, victimClan: k.victimClan, byClan: k.byClan, mine, me: mineDown, at });
  });

  /** Your own look as it was, to tell when a bounty starts or grows. */
  let wanted = false, bounty = 0;
  bus.on('net:look', ({ id, look }) => {
    if (id !== me.id) return;
    if (look.wanted && (!wanted || look.bounty > bounty)) {
      ui.notify.toast(`A bounty of <b>${esc(look.bounty)} ryo</b> hangs over you!`, 'gold');
      bus.emit('combat:wanted', { bounty: look.bounty });
    }
    wanted = look.wanted;
    bounty = look.bounty;
  });
}
