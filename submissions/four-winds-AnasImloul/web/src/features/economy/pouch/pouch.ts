// The pouch (I): tools and food with their keys and counts (click food to eat it), the arts you learnt, your rank and
// the merit to the next, and what you've done. Also the eat0..eat3 commands (keys 5 to 8).

import { clanOf, nextRank, rankName } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $, esc, maybe, replay } from '../../../core/dom.js';
import { icon, ICONS, itemIcon } from '../../../ui/icons.js';
import { num } from '../model.js';

declare module '../../../ui/panels.js' {
  interface GamePanels { pouch: void }
}

declare module '../../../core/commands.js' {
  interface GameCommands {
    /** Opens or closes the pouch. */
    pouch: () => void;
    eat0: () => void;
    eat1: () => void;
    eat2: () => void;
    eat3: () => void;
  }
}

const EAT_SAY: Record<string, string> = {
  'need-item': 'None of that left. The tea house in the Hidden Village sells more.',
  spirit: 'Spirits cannot eat. You take form again soon.',
  full: 'You are full of health already.',
  cooldown: 'Still chewing.',
  'not-now': 'Food is disabled during duels.',
};

export function installPouch({ bus, server, store, game, ui, commands }: Context): void {
  const me = store.state.player;
  const tools = $('#pouch-tools'), food = $('#pouch-food'), arts = $('#pouch-arts'), rank = $('#pouch-rank'), totals = $('#pouch-totals');

  const fill = () => {
    tools.innerHTML = game.combat.tools.map((t) => {
      const n = me.tools[t.id] ?? 0;
      return `<div class="pouch-slot${n ? '' : ' empty'}" title="${esc(t.name)}"><kbd>${t.id + 1}</kbd>${itemIcon(t.icon, 24)}<span class="pouch-n">${n}</span><small>${esc(t.name)}</small></div>`;
    }).join('');
    food.innerHTML = game.food.map((f) => {
      const n = me.food[f.id] ?? 0;
      return `<button type="button" class="pouch-slot${n ? '' : ' empty'}" data-eat="${f.id}" title="Eat ${esc(f.name)}"${n ? '' : ' disabled'}><kbd>${f.id + 5}</kbd>${itemIcon(f.icon, 24)}<span class="pouch-n">${n}</span><small>${esc(f.name)}</small></button>`;
    }).join('');
    const second = clanOf(game, me.clan).second;
    arts.innerHTML = game.scrolls.map((s) => {
      const have = ((me.learnt >> s.id) & 1) === 1;
      const what = s.id === 2 ? `${esc(s.name)}: ${esc(second)}` : esc(s.name);
      return `<div class="pouch-art${have ? '' : ' no'}">${icon(have ? 'items/Symbol/Upgrade.png' : ICONS.letter, 16)}<span>${what}</span><small>${have ? 'learnt' : `${s.cost} scrolls at a shop`}</small></div>`;
    }).join('') + `<div class="pouch-art">${icon(ICONS.scroll, 16)}<span>${me.scrolls} scroll${me.scrolls === 1 ? '' : 's'} to spend</span></div>`;
    const next = nextRank(game, me.merit), from = game.ranks[me.rank]?.merit ?? 0;
    const pct = next ? Math.max(0, Math.min(100, ((me.merit - from) / Math.max(1, (next.rank.merit ?? 0) - from)) * 100)) : 100;
    rank.innerHTML = `<b>${esc(rankName(game, me.rank))}</b> · ${num(me.merit)} merit
      <div class="pouch-bar"><i style="width: ${pct}%"></i></div>
      <small>${next ? `${num(next.need)} merit to ${esc(next.rank.name)}` : me.rank >= 3 ? 'Kage of your clan this season' : 'Top merit in your clan this season makes you Kage'}</small>`;
    totals.innerHTML = [
      ['Ryo', `<span class="coin">${icon(ICONS.ryo, 14)} ${num(me.ryo)}</span>`], ['Fortune box', num(me.balance)],
      ['Knockouts', num(me.kos)], ['Shrines taken', num(me.shrines)], ['Best streak', num(me.streak)],
    ].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  };

  ui.panels.register({ id: 'pouch', open: fill });
  commands.register('pouch', () => ui.panels.toggle('pouch'));
  $('#pouch-shop').addEventListener('click', () => ui.panels.open('shop', 'tools'));
  $('#pouch-wardrobe').addEventListener('click', () => ui.panels.open('wardrobe'));

  const eat = (i: number) => () => {
    const f = game.food[i];
    if (!f) return;
    if (store.state.duel?.mine) { ui.notify.toast('Food is disabled during duels.', 'bad'); return; }
    if (!(me.food[i] ?? 0)) { ui.notify.toast(`No ${esc(f.name)} left. The tea house in the Hidden Village sells more.`, 'bad'); return; }
    server.eat(i);
  };
  commands.register('eat0', eat(0));
  commands.register('eat1', eat(1));
  commands.register('eat2', eat(2));
  commands.register('eat3', eat(3));
  food.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('[data-eat]');
    if (b && !b.disabled) eat(Number(b.dataset['eat']))();
  });

  server.onReject('eat', (r) => {
    const s = EAT_SAY[r];
    if (!s) return false;
    ui.notify.toast(s, 'bad');
    return true;
  });

  let was = [...me.food];
  bus.on('player:profile', ({ first }) => {
    if (ui.panels.isOpen('pouch')) fill();
    const before = was;
    was = [...me.food];
    if (!first) me.food.forEach((n, i) => { if (n < (before[i] ?? 0)) bus.emit('economy:ate', { food: i }); });
  });
  bus.on('economy:ate', ({ food: i }) => {
    const f = game.food[i];
    if (f) ui.notify.toast(`${itemIcon(f.icon, 16)} ${esc(f.name)}: ${f.heal ? `+${f.heal} hp` : f.haste ? 'quick hands' : f.regen_per_sec ? 'warm and mending' : 'tasty'}`);
    const slot = maybe(`#pouch-food [data-eat="${i}"]`);
    if (slot) replay(slot, 'gulp');
  });
}
