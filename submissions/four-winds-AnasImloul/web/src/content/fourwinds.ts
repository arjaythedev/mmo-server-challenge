// Four Winds' content: the shape of data/fourwinds.json, the one table the server and the client both read, and the
// small lookups on it that every part of the client needs. Times are ticks (20 a second), distances world units.

import type { Point } from './data.js';

export interface Clan { id: number; name: string; element: string; sprite: string; colour: string; village: Point; beats: number; jutsu: string; second: string }
export interface Tool { id: number; name: string; icon: string; price: number; damage?: number; damage_per_sec?: number; radius?: number; reach?: number; fuse?: number; ticks?: number; speed?: number; range?: number }
export interface Food { id: number; name: string; icon: string; price: number; heal?: number; haste_ticks?: number; haste?: number; ryo_max?: number; regen_ticks?: number; regen_per_sec?: number }
export interface Outfit { id: number; sprite: string; price: number; rarity: number; clan?: number }
export interface Pet { id: number; sprite: string; price: number; rarity: number }
export interface Scroll { id: number; name: string; cost: number; unlocks_layer?: number }
export interface Rank { id: number; name: string; merit?: number }
export interface QuestKind { id: number; text: string; target: number; ryo: number; scrolls: number; merit: number }
export interface YokaiKind { id: number; sprite: string; hp: number; damage: number; ryo: Point }
export interface Boss { id: number; name: string; sprite: string; hp: number; damage: number; clan?: number }
export interface Village { clan: number; centre: Point; shrine: Point; shop: Point; elder: Point; lair: Point; dojo: Point }

export interface Game {
  clans: Clan[];
  hidden_village: Point;
  combat: {
    hp: number; regen_per_sec: number; regen_after: number; spirit_ticks: number;
    shuriken: { damage: number; per_volley: number; spread_deg: number; speed: number; range: number; cooldown: number; hit_radius: number };
    jutsu: { damage: number; radius: number; reach: number; cooldown: number; delay: number; prey_mult: number; hunter_mult: number };
    second: {
      fire_trail: { damage_per_sec: number; length: number; width: number; ticks: number; cooldown: number };
      healing_rain: { heal_per_sec: number; radius: number; ticks: number; cooldown: number };
      rooting_grove: { radius: number; ticks: number; cooldown: number };
      chain_lightning: { damage: number; jumps: number; jump_range: number; reach: number; cooldown: number };
    };
    smoke: { hidden_ticks: number; cooldown: number };
    tools: Tool[]; food_cooldown: number; tool_cooldown: number; max_tools: number;
    bounty: { streak: number; base: number; per_ko: number };
    ko_merit: number; ko_ryo: number;
  };
  shrine: { sample_every: number; meter_every: number; meter_reach: number; win_scrolls: number; win_ryo: number; win_merit: number; join_ryo: number; regions: number };
  fortune: { names: string[]; token_from: number };
  outfits: Outfit[];
  pets: Pet[];
  food: Food[];
  max_food: number;
  scrolls: Scroll[];
  ranks: Rank[];
  quests: { per_day: number; kinds: QuestKind[] };
  duel: { reach: number; ticks: number; accept_ticks: number; max_bet: number; crowd_reach: number; bet_ticks: number; grace_ticks: number };
  chat: { say_reach: number; clan_every: number; world_every: number; max_len: number };
  rally: { cooldown: number; reach: number };
  emotes: number;
  yokai: { marsh: [number, number, number, number]; max: number; wake: number; speed: number; kinds: YokaiKind[]; drops: { food_chance: number; token_chance: number } };
  oni: { every: number; first: number; speed: number; reach: number; lair_distance: number; chest_scrolls: number; chest_ryo: number; banners: number; bosses: Boss[] };
  spawn: { radius: number };
  places: { near: number; villages: Village[]; hidden: { centre: Point; dojo: Point; shop: Point; teahouse: Point; duel_yard: Point } };
}

/** The clans by id; anyone out of range is drawn as clan 0. */
export const clanOf = (g: Game, id: number): Clan => g.clans[id & 3] ?? g.clans[0]!;

/** The clan a clan beats (its prey) and the clan that beats it (its hunter). */
export const preyOf = (g: Game, id: number): Clan => clanOf(g, clanOf(g, id).beats);
export const hunterOf = (g: Game, id: number): Clan => g.clans.find((c) => c.beats === (id & 3)) ?? g.clans[0]!;

/** A sprite path's name: 'Character/NinjaRed' is 'NinjaRed'. */
export const spriteName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** A rank's name; Kage is the clan's top ninja of the season. */
export const rankName = (g: Game, rank: number): string => g.ranks[rank]?.name ?? 'Genin';

/** Merit still needed for the next rank by merit (null at Jonin and above: Kage is won, not earned). */
export const nextRank = (g: Game, merit: number): { rank: Rank; need: number } | null => {
  const r = g.ranks.find((x) => x.merit !== undefined && x.merit > merit);
  return r ? { rank: r, need: r.merit! - merit } : null;
};

/** The region (0 to 15) a point is in: the island is cut 4 x 4 into squares of 2,500 units. */
export const regionOf = (x: number, y: number): number => Math.min(3, Math.max(0, Math.floor(y / 2500))) * 4 + Math.min(3, Math.max(0, Math.floor(x / 2500)));

/** A region's centre. */
export const regionCentre = (r: number): Point => [(r % 4) * 2500 + 1250, Math.floor(r / 4) * 2500 + 1250];

/** The regions' names, row by row from the north-west (snow north, bamboo east, volcano south, coast west, the marsh mid-east). */
const REGIONS = [
  'Frozen Cape', 'Igloo Fields', 'Thunder Crest', 'Pine Wastes',
  'Coral Coast', 'Misty Pass', 'Cherry Ridge', 'Bamboo Rise',
  'Lagoon Docks', 'Old Torii', 'Yokai Marsh', 'Blossom Vale',
  'Driftwood Bay', 'Ash Dunes', 'Ember Caldera', 'Ruined Sands',
];
export const regionName = (r: number): string => REGIONS[r] ?? 'the wilds';

/** A quest's text with its target filled in. */
export const questText = (k: QuestKind | undefined, target: number): string => (k ? k.text.replace('{n}', String(target)) : 'A task from the elder');

/** Whether an outfit is owned, from PROFILE's bit set. */
export const ownsOutfit = (owned: bigint, id: number): boolean => ((owned >> BigInt(id)) & 1n) === 1n;

/** The fixed spots the server acts on: each village's shrine, shop, elder, lair and dojo, and the Hidden Village's. */
export type PlaceKind = 'shop' | 'elder' | 'dojo' | 'shrine' | 'lair' | 'centre' | 'teahouse' | 'duel_yard';
export interface Place { kind: PlaceKind; at: Point; /** The village's clan, -1 for the Hidden Village. */ clan: number }

/** Every place of a kind (the Hidden Village's has clan -1). */
export function placesOf(g: Game, kind: PlaceKind): Place[] {
  const out: Place[] = [];
  for (const v of g.places.villages) { const at = (v as unknown as Record<string, Point | undefined>)[kind]; if (at) out.push({ kind, at, clan: v.clan }); }
  const hid = (g.places.hidden as unknown as Record<string, Point | undefined>)[kind];
  if (hid) out.push({ kind, at: hid, clan: -1 });
  return out;
}

/** The nearest place of a kind to (x, y), with its distance; `within`: only if that close. */
export function nearestPlace(g: Game, kind: PlaceKind, x: number, y: number, within = Infinity): (Place & { d: number }) | null {
  let best: (Place & { d: number }) | null = null;
  for (const p of placesOf(g, kind)) { const d = Math.hypot(p.at[0] - x, p.at[1] - y); if (d <= within && (!best || d < best.d)) best = { ...p, d }; }
  return best;
}
