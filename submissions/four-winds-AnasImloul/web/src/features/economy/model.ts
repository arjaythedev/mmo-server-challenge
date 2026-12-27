// The purse's rules the views share: the fortune table (names, rarities, rewards), what a thing in the shop costs and
// whether you can have it, and the pending purchase a PROFILE confirms.

import type { Context } from '../../core/context.js';
import { ownsOutfit, spriteName, type Game } from '../../content/fourwinds.js';
import type { ShopKind } from '../../net/index.js';
import { glide } from '../../world/move.js';
import type { Point } from '../../content/data.js';

/** The core's reward per fortune outcome, common to mythic. */
export const FORTUNE_RYO = [1, 5, 25, 100, 1000, 10000] as const;
export const RARITY = ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Mythic'] as const;
/** An outfit's or pet's rarity name, in its tier's colour. */
export const rarityTag = (r: number): string => `<span class="rar rar-${r}">${RARITY[r] ?? ''}</span>`;
/** How long the fortune box needs between pulls (the core's USE rate), ms. */
export const PULL_MS = 1000;

declare module '../../core/events.js' {
  interface GameEvents {
    /** You shook the fortune box. */
    'economy:pull': void;
    /** A fortune came out: its outcome (0 common to 5 mythic) and the ryo it gave. */
    'economy:fortune': { outcome: number; ryo: number; pulls: number };
    /** An outfit token: a new outfit is yours. */
    'economy:token': { outfit: number; fromFortune: boolean };
    /** A purchase went through. */
    'economy:bought': { kind: ShopKind; id: number; count: number; price: number };
    /** You ate something. */
    'economy:ate': { food: number };
    /** You changed outfit or pet. */
    'economy:worn': void;
  }
}

/** A sprite name spelt out for people: 'NinjaMageBlack' is 'Ninja Mage Black'. */
export const pretty = (path: string): string => spriteName(path).replace(/([a-z])([A-Z0-9])/g, '$1 $2');

/** The price in ryo, or in scrolls for a scroll; count of them. */
export function priceOf(g: Game, kind: ShopKind, id: number, count = 1): number {
  switch (kind) {
    case 'outfit': return g.outfits[id]?.price ?? 0;
    case 'pet': return g.pets[id]?.price ?? 0;
    case 'tool': return (g.combat.tools[id]?.price ?? 0) * count;
    case 'food': return (g.food[id]?.price ?? 0) * count;
    case 'scroll': return g.scrolls[id]?.cost ?? 0;
  }
}

/** The player fields the shop reads. */
export interface Purse { ryo: number; scrolls: number; learnt: number; outfits: bigint; pets: number; tools: readonly number[]; food: readonly number[] }

/** Why you can't buy it now, or null when you can. */
export function blocker(g: Game, p: Purse, kind: ShopKind, id: number, count = 1): 'owned' | 'full' | 'no-ryo' | 'need-scrolls' | null {
  if (kind === 'outfit' && ownsOutfit(p.outfits, id)) return 'owned';
  if (kind === 'pet' && (p.pets >> id) & 1) return 'owned';
  if (kind === 'scroll' && (p.learnt >> id) & 1) return 'owned';
  if (kind === 'tool' && (p.tools[id] ?? 0) + count > g.combat.max_tools) return 'full';
  if (kind === 'food' && (p.food[id] ?? 0) + count > g.max_food) return 'full';
  if (kind === 'scroll') return p.scrolls < priceOf(g, kind, id) ? 'need-scrolls' : null;
  return p.ryo < priceOf(g, kind, id, count) ? 'no-ryo' : null;
}

/** A purchase sent and not yet confirmed. */
export interface Pending { kind: ShopKind; id: number; count: number; price: number; at: number }

/** Where you stand now (units), or null before you're in the world. */
export function whereAmI({ store, commands }: Context, now: number): Point | null {
  const me = store.state.player;
  if (!me.joined) return null;
  return commands.run('ninjas.at', me.id) ?? glide(store.state.movement, now);
}

/** Thousands with commas: 10000 is 10,000. */
export const num = (n: number): string => Math.round(n).toLocaleString('en-US');
