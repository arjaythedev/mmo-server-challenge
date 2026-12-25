// Changing clan at the Hidden Village's dojo: F there opens the sensei's panel with the four clans; the server allows
// it once per hour. When PROFILE confirms a change, a banner says whom you fight for now.

import { clanOf } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $, esc } from '../../../core/dom.js';
import { mmss } from '../../../core/time.js';
import { ORDER } from '../../../core/interactions.js';
import { ClanCards } from '../cards/cards.js';
import { whereAmI } from '../model.js';

declare module '../../../ui/panels.js' {
  interface GamePanels { 'clan-change': void }
}

declare module '../../../core/commands.js' {
  interface GameCommands {
    /** Opens the dojo's clan change (it only works within reach of the Hidden Village's dojo). */
    'clan.change': () => void;
  }
}

export function installChange(ctx: Context): void {
  const { bus, server, store, game, render, ui, commands, interactions } = ctx, me = store.state.player;
  const go = $<HTMLButtonElement>('#clan-change-go');
  const reset = $('#clan-reset');
  const label = () => {
    const c = clanOf(game, cards.selected);
    go.disabled = cards.isMine;
    go.innerHTML = cards.isMine ? `You are ${esc(c.name)}` : `Join the <b style="color: ${c.colour}">${esc(c.name)}</b>`;
  };
  const cards = new ClanCards(ctx, $('#clan-change-cards'), label);
  const atDojo = (now: number) => {
    const p = whereAmI(ctx, now), d = game.places.hidden.dojo;
    return !!p && Math.hypot(p[0] - d[0], p[1] - d[1]) <= game.places.near;
  };

  ui.panels.register({ id: 'clan-change', open: () => { cards.reset(me.clan); label(); } });
  commands.register('clan.change', () => ui.panels.toggle('clan-change'));

  go.addEventListener('click', () => {
    if (cards.isMine) return;
    if (!atDojo(performance.now())) { ui.notify.toast('Stand by the sensei in the Hidden Village dojo to change clan.', 'bad'); return; }
    server.pickClan(cards.selected);
    bus.emit('clan:chosen', { clan: cards.selected });
  });

  server.onReject('clan', (reason) => {
    if (reason === 'not-now') { ui.notify.toast('Finish your duel or wait for the next hourly reset.', 'bad'); return true; }
    if (reason === 'too-far') { ui.notify.toast('Walk up to the sensei in the Hidden Village dojo.', 'bad'); return true; }
    return false;
  });

  bus.on('clan:changed', ({ clan }) => {
    const c = clanOf(game, clan);
    if (ui.panels.isOpen('clan-change')) ui.panels.close();
    ui.notify.banner(`You fight for ${c.name} now`, `Hunt ${esc(clanOf(game, c.beats).name)}. Your village: ${esc(c.name)} Village.`);
  });

  interactions.add({
    order: ORDER.dojo,
    prompt: (now) => {
      if (!me.joined || !atDojo(now)) return null;
      return { html: `${ui.ctl('F', 'Use')} Visit the dojo` };
    },
    use: (now) => {
      if (!me.joined || !atDojo(now)) return false;
      ui.panels.open('clan-change');
      return true;
    },
  });

  render.onFrame(93, (now) => {
    if (!ui.panels.isOpen('clan-change')) return;
    const until = store.state.quests.resetAt;
    const text = until ? 'Reset in ' + mmss(Math.max(0, until - now)) : '';
    if (reset.textContent !== text) reset.textContent = text;
    cards.draw(now);
  });
}
