// The shop: outfits with live previews, pets, tools, food and scrolls, tab by tab. Every village has one and the Hidden
// Village too; its tea house opens on the food. You can browse anywhere and buy within reach of a shop. A purchase is
// confirmed by the PROFILE that follows it: then the coins fly.

import { clanOf, nearestPlace, ownsOutfit, type Place } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $, $$, esc } from '../../../core/dom.js';
import { ORDER } from '../../../core/interactions.js';
import type { ShopKind } from '../../../net/index.js';
import { icon, ICONS } from '../../../ui/icons.js';
import { num, priceOf, whereAmI, type Pending } from '../model.js';
import { flyCoins } from '../rewards.js';
import { ROWS, type ShopTab } from './rows.js';

declare module '../../../ui/panels.js' {
  interface GamePanels { shop: ShopTab }
}

declare module '../../../core/commands.js' {
  interface GameCommands {
    /** Opens the shop on a tab (outfits by default). */
    'shop.open': (tab?: ShopTab) => void;
  }
}

const SAY: Record<string, string> = {
  'no-ryo': 'Not enough ryo. Pull fortunes, take shrines and claim bounties.',
  owned: 'You have that already.',
  'too-far': 'Walk up to a shop to buy: every village has one, and the Hidden Village too.',
  full: 'Your pouch holds no more of that.',
  'need-scrolls': 'Not enough scrolls. Win shrines and drive off raids to earn them.',
};

export function installShop(ctx: Context): void {
  const { bus, server, store, game, ui, commands, interactions } = ctx, me = store.state.player;
  const list = $('#shop-list'), purse = $('#shop-purse'), where = $('#shop-where'), title = $('#shop-title');
  let tab: ShopTab = 'outfits', pending: (Pending & { from: DOMRect }) | null = null;

  const placeNear = (now: number): Place | null => {
    const p = whereAmI(ctx, now);
    if (!p) return null;
    return nearestPlace(game, 'shop', p[0], p[1], game.places.near) ?? nearestPlace(game, 'teahouse', p[0], p[1], game.places.near);
  };
  const placeName = (p: Place) => (p.kind === 'teahouse' ? 'The Tea House' : p.clan < 0 ? 'Hidden Village Shop' : `${clanOf(game, p.clan).name} Village Shop`);

  const header = () => {
    purse.innerHTML = `<span class="coin">${icon(ICONS.ryo, 16)} ${num(me.ryo)}</span> <span class="shop-scrolls">${icon(ICONS.scroll, 16)} ${me.scrolls}</span>`;
    const p = placeNear(performance.now());
    title.textContent = p ? placeName(p) : 'Shop';
    if (p) {
      where.textContent = p.kind === 'teahouse' ? 'Tea, rice and honey. Eat with 5 to 8.' : 'Welcome, ninja. Everything here is for sale.';
      where.className = 'here';
      return;
    }
    const at = whereAmI(ctx, performance.now()), s = at ? nearestPlace(game, 'shop', at[0], at[1]) : null;
    where.textContent = s ? `Just looking: walk to a shop to buy (nearest ${num(s.d)} away, ${s.clan < 0 ? 'the Hidden Village' : `${clanOf(game, s.clan).name} Village`}).` : 'Just looking.';
    where.className = 'far';
  };

  const draw = () => {
    const top = list.scrollTop;
    for (const b of $$('[data-tab]', $('#shop-tabs'))) b.classList.toggle('on', b.dataset['tab'] === tab);
    list.innerHTML = ROWS[tab](game, me);
    list.scrollTop = top;
    header();
  };

  ui.panels.register({
    id: 'shop',
    open: (arg, again) => { if (arg) tab = arg; if (!again) list.scrollTop = 0; draw(); },
    closes: (arg) => !arg || arg === tab,
    close: () => { pending = null; },
  });
  commands.register('shop.open', (t) => ui.panels.open('shop', t ?? 'outfits'));

  $('#shop-tabs').addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-tab]');
    if (!b) return;
    tab = b.dataset['tab'] as ShopTab;
    list.scrollTop = 0;
    draw();
    bus.emit('ui:switched', { id: 'shop' });
  });

  list.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button');
    if (!b || b.disabled) return;
    if (b.dataset['buy']) {
      const kind = b.dataset['buy'] as ShopKind, id = Number(b.dataset['id']), count = Number(b.dataset['count'] ?? 1);
      if (!placeNear(performance.now())) { ui.notify.toast(SAY['too-far']!, 'bad'); return; }
      pending = { kind, id, count, price: priceOf(game, kind, id, count), at: performance.now(), from: b.getBoundingClientRect() };
      server.buy(kind, id, count);
    } else if (b.dataset['wear']) {
      server.wear(Number(b.dataset['wear']), me.pet);
    } else if (b.dataset['petWear']) {
      server.wear(me.outfit, Number(b.dataset['petWear']));
    }
  });

  server.onReject('shop', (r) => {
    pending = null;
    const s = SAY[r];
    if (!s) return false;
    ui.notify.toast(s, 'bad');
    return true;
  });

  const bought = (p: Pending) => (p.kind === 'outfit' ? ownsOutfit(me.outfits, p.id) : p.kind === 'pet' ? ((me.pets >> p.id) & 1) === 1 : false);

  bus.on('player:profile', ({ first, was }) => {
    if (!first && pending && performance.now() - pending.at < 4000 && (me.ryo < was.ryo || me.scrolls < was.scrolls || me.learnt !== was.learnt || bought(pending))) {
      const p = pending;
      pending = null;
      flyCoins(p.from, purse.getBoundingClientRect(), Math.min(16, 4 + Math.floor(Math.log10(Math.max(1, p.price)) * 3)));
      bus.emit('economy:bought', { kind: p.kind, id: p.id, count: p.count, price: p.price });
    }
    if (ui.panels.isOpen('shop')) draw();
  });

  bus.on('economy:bought', ({ kind, id, count }) => {
    if (kind === 'scroll') return;
    if (kind === 'outfit' && (game.outfits[id]?.rarity ?? 0) >= 2) return;
    if (kind === 'pet' && (game.pets[id]?.rarity ?? 0) >= 2) return;
    const what = kind === 'outfit' ? 'a new outfit' : kind === 'pet' ? 'a new friend' : kind === 'tool' ? `${count} ${game.combat.tools[id]?.name ?? 'tools'}` : kind === 'food' ? `${count} ${game.food[id]?.name ?? 'food'}` : (game.scrolls[id]?.name ?? 'a scroll');
    ui.notify.toast(`Bought <b>${esc(what)}</b>${kind === 'outfit' ? `. ${ui.ctl('C', 'The wardrobe')} to wear it.` : '.'}`, 'gold');
  });

  for (const [kind, order, label] of [['shop', ORDER.shop, 'Shop'], ['teahouse', ORDER.teahouse, 'Tea house']] as const) {
    const near = (now: number) => { const p = whereAmI(ctx, now); return !!p && !!nearestPlace(game, kind, p[0], p[1], game.places.near); };
    interactions.add({
      order,
      prompt: (now) => (me.joined && near(now) ? { html: `${ui.ctl('F', 'Use')} ${label}` } : null),
      use: (now) => {
        if (!me.joined || !near(now)) return false;
        ui.panels.open('shop', kind === 'teahouse' ? 'food' : 'outfits');
        return true;
      },
    });
  }
}
