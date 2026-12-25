// The clan pick on a first join: the four clans as cards, 1-4 or the arrows (or a gamepad's d-pad) to choose, Enter
// (or A) to join, Esc (or B) to keep the clan the winds gave you. While it's up the game's keys wait.

import { clanOf } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $, esc } from '../../../core/dom.js';
import type { PadKey } from '../../../input/types.js';
import { ClanCards } from '../cards/cards.js';

export function installPick(ctx: Context): void {
  const { bus, server, store, game, render, ui, input } = ctx, me = store.state.player;
  const el = $('#clanpick'), keep = $<HTMLButtonElement>('#clanpick-keep'), go = $<HTMLButtonElement>('#clanpick-go');
  const label = () => {
    const c = clanOf(game, cards.selected);
    go.innerHTML = `Join the <b style="color: ${c.colour}">${esc(c.name)}</b>`;
  };
  const cards = new ClanCards(ctx, $('#clanpick-cards'), label);
  let countsAt = 0;

  const open = (clan: number) => {
    cards.reset(clan);
    const c = clanOf(game, clan);
    keep.innerHTML = `Keep the wind that found me (<b style="color: ${c.colour}">${esc(c.name)}</b>)`;
    label();
    el.hidden = false;
    go.focus();
    input.grab(keys);
  };
  const close = () => { el.hidden = true; input.grab(null); };
  const pick = () => {
    const c = cards.selected;
    close();
    server.pickClan(c);
    bus.emit('clan:chosen', { clan: c });
    if (c !== me.clan) return;
    const clan = clanOf(game, c);
    ui.notify.banner(`${clan.name} clan`, `Your village waits in the ${clan.id === 0 ? 'south' : clan.id === 1 ? 'west' : clan.id === 2 ? 'east' : 'north'}. Hunt ${esc(clanOf(game, clan.beats).name)}.`);
  };
  const keepIt = () => {
    close();
    const c = clanOf(game, me.clan);
    ui.notify.toast(`You run with the <b style="color: ${c.colour}">${esc(c.name)}</b>. Change clan at the Hidden Village's dojo.`);
  };

  function keys(e: KeyboardEvent | PadKey): void {
    const n = Number(e.key);
    if (n >= 1 && n <= 4) cards.select(n - 1);
    else if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'ArrowUp') cards.step(-1);
    else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'ArrowDown') cards.step(1);
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
    else if (e.key === 'Escape') keepIt();
  }

  go.addEventListener('click', pick);
  keep.addEventListener('click', keepIt);
  bus.on('clan:ask', ({ clan }) => open(clan));

  render.onFrame(92, (now) => {
    if (el.hidden) return;
    cards.draw(now);
    if (now - countsAt > 500) { cards.counts(); countsAt = now; }
  });
}
