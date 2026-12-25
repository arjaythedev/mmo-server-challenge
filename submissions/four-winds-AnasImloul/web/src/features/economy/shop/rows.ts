// The shop's rows, tab by tab: what each thing is, what it does, what it costs and what you can do with it now.

import { clanOf, ownsOutfit, spriteName, type Game } from '../../../content/fourwinds.js';
import { esc } from '../../../core/dom.js';
import type { Frozen } from '../../../core/store.js';
import type { PlayerState } from '../../player/index.js';
import { charName } from '../../../render/sprites.js';
import { icon, ICONS, itemIcon } from '../../../ui/icons.js';
import { charCanvas, petCanvas } from '../previews.js';
import { blocker, num, pretty, priceOf, rarityTag } from '../model.js';
import type { ShopKind } from '../../../net/index.js';

export type ShopTab = 'outfits' | 'pets' | 'tools' | 'food' | 'scrolls';

const BOOK: Record<string, string> = { fire: 'BookFire', water: 'BookIce', leaf: 'BookPlant', thunder: 'BookThunder' };

const WHY: Record<string, string> = { 'no-ryo': 'Not enough ryo', 'need-scrolls': 'Not enough scrolls', full: 'Pouch full', owned: 'Owned' };

const price = (n: number, scrolls = false): string =>
  n === 0 ? '<span class="shop-free">Free</span>' : `<span class="coin">${icon(scrolls ? ICONS.scroll : ICONS.ryo, 14)} ${num(n)}</span>`;

function buy(g: Game, me: Frozen<PlayerState>, kind: ShopKind, id: number, count = 1, label = 'Buy'): string {
  const why = blocker(g, me, kind, id, count);
  return `<button type="button" class="wbtn shop-buy" data-buy="${kind}" data-id="${id}" data-count="${count}"${why ? ` disabled title="${WHY[why] ?? ''}"` : ''}>${label}</button>`;
}

const item = (kind: string, id: number, art: string, name: string, desc: string, cost: string, act: string, cls = ''): string =>
  `<div class="shop-item ${cls}" data-kind="${kind}" data-id="${id}"><span class="shop-art">${art}</span><span class="shop-text"><b>${name}</b><small>${desc}</small></span><span class="shop-cost">${cost}</span><span class="shop-act">${act}</span></div>`;

export function outfitRows(g: Game, me: Frozen<PlayerState>): string {
  return g.outfits.map((o) => {
    const owned = ownsOutfit(me.outfits, o.id), worn = me.outfit === o.id, clan = o.clan !== undefined ? clanOf(g, o.clan) : null;
    const desc = clan ? `<span style="color: ${clan.colour}">${esc(clan.name)} clan's own</span>` : rarityTag(o.rarity);
    const theirs = clan && o.clan !== me.clan && !owned;
    const act = worn ? '<span class="shop-tag">Worn</span>' : owned ? `<button type="button" class="wbtn shop-wear" data-wear="${o.id}">Wear</button>`
      : theirs ? `<span class="shop-tag">${esc(clan.name)} only</span>` : buy(g, me, 'outfit', o.id);
    return item('outfit', o.id, charCanvas(charName(spriteName(o.sprite)), 32), esc(pretty(o.sprite)), desc, owned || theirs ? '' : price(o.price), act, `r${o.rarity} ${owned ? 'owned' : ''} ${worn ? 'worn' : ''}`);
  }).join('');
}

export function petRows(g: Game, me: Frozen<PlayerState>): string {
  return g.pets.map((p) => {
    const owned = ((me.pets >> p.id) & 1) === 1, with_ = me.pet === p.id;
    const act = with_ ? `<button type="button" class="wbtn shop-wear" data-pet-wear="-1">Send home</button>` : owned ? `<button type="button" class="wbtn shop-wear" data-pet-wear="${p.id}">Take along</button>` : buy(g, me, 'pet', p.id);
    return item('pet', p.id, petCanvas(spriteName(p.sprite), 32), esc(pretty(p.sprite)), `${rarityTag(p.rarity)} · follows you everywhere`, owned ? '' : price(p.price), act, `r${p.rarity} ${owned ? 'owned' : ''}`);
  }).join('');
}

function toolText(t: Game['combat']['tools'][number]): string {
  if (t.damage_per_sec) return `${t.damage_per_sec} dmg/s spikes for ${Math.round((t.ticks ?? 0) / 20)} s`;
  if (t.fuse && t.radius) return `${t.damage} dmg blast, ${(t.fuse / 20).toFixed(1)} s fuse`;
  return `${t.damage ?? 0} dmg, flies far and fast`;
}

export function toolRows(g: Game, me: Frozen<PlayerState>): string {
  return g.combat.tools.map((t) => {
    const n = me.tools[t.id] ?? 0;
    return item('tool', t.id, itemIcon(t.icon, 32), `${esc(t.name)} <kbd>${t.id + 1}</kbd>`, `${toolText(t)} · have ${n}/${g.combat.max_tools}`, price(priceOf(g, 'tool', t.id)), `${buy(g, me, 'tool', t.id)}${buy(g, me, 'tool', t.id, 5, 'x5')}`);
  }).join('');
}

function foodText(f: Game['food'][number]): string {
  const parts: string[] = [];
  if (f.heal) parts.push(`heals ${f.heal}`);
  if (f.haste && f.haste_ticks) parts.push(`cooldowns ${Math.round((1 - f.haste) * 100)}% faster for ${Math.round(f.haste_ticks / 20)} s`);
  if (f.ryo_max) parts.push(`a slip with up to ${f.ryo_max} ryo`);
  if (f.regen_per_sec && f.regen_ticks) parts.push(`+${f.regen_per_sec} hp/s for ${Math.round(f.regen_ticks / 20)} s`);
  return parts.join(', ');
}

export function foodRows(g: Game, me: Frozen<PlayerState>): string {
  return g.food.map((f) => {
    const n = me.food[f.id] ?? 0;
    return item('food', f.id, itemIcon(f.icon, 32), `${esc(f.name)} <kbd>${f.id + 5}</kbd>`, `${foodText(f)} · have ${n}/${g.max_food}`, price(priceOf(g, 'food', f.id)), `${buy(g, me, 'food', f.id)}${buy(g, me, 'food', f.id, 5, 'x5')}`);
  }).join('');
}

export function scrollRows(g: Game, me: Frozen<PlayerState>): string {
  const second = clanOf(g, me.clan).second;
  return g.scrolls.map((s) => {
    const learnt = ((me.learnt >> s.id) & 1) === 1;
    const desc = s.unlocks_layer === 2 ? 'Walk on lakes and rivers' : s.unlocks_layer === 3 ? 'Cross the volcano\'s lava fields' : `Your clan's second jutsu: ${esc(second)} (R)`;
    const book = s.unlocks_layer === 2 ? 'BookIce' : s.unlocks_layer === 3 ? 'BookFire' : BOOK[clanOf(g, me.clan).element] ?? 'BookLight';
    return item('scroll', s.id, icon(`skill/Spell/${book}.png`, 32), esc(s.name), desc, learnt ? '' : price(s.cost, true), learnt ? '<span class="shop-tag">Learnt</span>' : buy(g, me, 'scroll', s.id, 1, 'Learn'), learnt ? 'owned' : '');
  }).join('');
}

export const ROWS: Record<ShopTab, (g: Game, me: Frozen<PlayerState>) => string> = { outfits: outfitRows, pets: petRows, tools: toolRows, food: foodRows, scrolls: scrollRows };
