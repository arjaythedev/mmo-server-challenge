// The farming layer, protocol 2 (DESIGN.md, "Extension messages"): the numbers of the rules, the messages
// both ways, the tiles and the bag. No DOM. `Farm` keeps what the server says and adds up what it
// does not repeat (a LOOT is added to the bag, an INV replaces it); it tells `emit(name, data)` what changed.
import { W } from './net.js';

export const VERSION = 2;
export const TILE = 25;     // units; matches the terrain cell
export const CHUNK = 8;     // tiles per chunk side
export const REACH = 85;    // the server's reach to a tile's centre
export const SAFE_REACH = 77; // what the client checks, so that prediction error never makes a refusal
export const SHOP_REACH = 80;
export const SAFE_SHOP_REACH = 72;
export const ACTIONS_PER_SEC = 8;   // the server allows 10

// Client -> server, server -> client
export const X = { PLANT: 0xa2, WATER: 0xa3, HARVEST: 0xa4, SELL: 0xa5, BUY: 0xa6, CHAT: 0xa8 };
export const XS = { INFO: 0xa0, INV: 0xa1, CHUNK: 0xa2, CHUNK_DROP: 0xa3, TILES: 0xa4, LOOT: 0xa5, SOLD: 0xa6, CHAT: 0xa7, ANNOUNCE: 0xa9 };

// Tools in hand, and the item ids on the wire
export const TOOL = { SCYTHE: 0, SEEDS: 1, CAN: 2 };
export const ITEM = { WEEDS: 0, RELIC: 6, KEY: 7 };          // 1..5 are the produce of crop c
export const seedItem = (crop) => 16 + crop;
export const isSeed = (item) => item >= 17 && item <= 21;
export const cropOfSeed = (item) => item - 16;

// Tile flags and stages
export const FLAG = { DUG: 1, WATERED: 2, ROTTING: 4, BLESSED: 8 };
export const RIPE = 3;

// Crops 1..5 (index = crop). stage: seconds per stage (three stages); the produce sells for `sell`, a seed costs `seed`.
export const CROPS = [null,
  { stage: 10, sell: 2, seed: 2, points: 2, back: 1 },
  { stage: 30, sell: 8, seed: 7, points: 3, back: 0 },
  { stage: 50, sell: 16, seed: 14, points: 5, back: 0 },
  { stage: 80, sell: 32, seed: 28, points: 8, back: 0 },
  { stage: 120, sell: 65, seed: 55, points: 12, back: 0 },
];
export const WEEDS_PRICE = 1;
export const YIELD = 5, YIELD_BLESSED = 8;
export const WATER_CUT = 0.4;
export const ROT_SECS = 600;

// Ranks 0..7: points at which each starts, and the plots each allows
export const RANK_POINTS = [0, 20, 60, 150, 350, 800, 1800, 4000];
export const PLOTS_BY_RANK = [6, 9, 12, 16, 20, 25, 30, 36];
export const OFFER_POINTS = { [ITEM.RELIC]: 60, [ITEM.KEY]: 150 };
export const HELP_POINTS = 3;
// An offering of produce (SELL shop 2) gives one rank point and one point of the castle per this many coins of base market value
// (Balance.offer_divisor in balance.ex): the basket gives no change, and the doubled price never counts.
export const OFFER_DIVISOR = 4;

// Tools: level 0..3 and the footprint they cover around the named tile ({rx, ry}: half-sizes)
export const FOOTPRINT = [{ rx: 0, ry: 0 }, { rx: 1, ry: 0 }, { rx: 1, ry: 1 }, { rx: 2, ry: 2 }];
export const MAX_TOOL = 3;
export const SCYTHE_PRICE = [200, 800, 3200];     // to level 1, 2, 3
export const CAN_PRICE = [150, 600, 2400];
export const GRACE_CAP = [30, 45, 60, 90];        // by can level
export const GRACE_PER_TILE = 5;
export const WORLD_TILES = 400;     // the server's world is this many tiles a side
export const MAX_BOUGHT = 64;
export const tilePrice = (n) => 30 + 10 * n;      // the n-th bought plot tile (1-based)

// The crop market i (0..8) wants, by period k = tick div 3600 (3 minutes): entry rem(k + 7 i, 20) of this list; it pays double there
// and nowhere else (Balance.wanted/2 in balance.ex; the test suite compares the two).
export const WANTS = [1, 2, 1, 3, 2, 1, 4, 2, 3, 1, 5, 2, 1, 3, 4, 2, 1, 5, 3, 2];
export const WANT_TICKS = 3600;
export const WANT_STRIDE = 7;
export const wantAt = (tick, market = 0) => WANTS[(Math.floor(tick / WANT_TICKS) + WANT_STRIDE * market) % WANTS.length];
// A porter (SELL shop 3) takes the produce of crops 1..5 anywhere, for this share of the base price in all, rounded down (Balance.porter_divisor)
export const PORTER_DIVISOR = 2;
export const SHOP_PORTER = 3;

export const rankOf = (points) => { let r = 0; for (let i = 1; i < RANK_POINTS.length; i++) if (points >= RANK_POINTS[i]) r = i; return r; };

// Reject reasons (extension ones start at 32) and the ops they answer
export const REASON = { FAR: 32, NOT_YOURS: 33, TAKEN: 35, NO_ITEM: 36, NOT_RIPE: 37, NOTHING_TO_WATER: 38, PLOT_CAP: 39, NO_SHOP: 40, NO_COINS: 41, NOTHING_TO_SELL: 42, RATE: 43 };

export const key = (tx, ty) => tx + ',' + ty;
export const tileOf = (v) => Math.floor(v / TILE);
export const tileCenter = (t) => (t + 0.5) * TILE;
export const chunkOf = (t) => Math.floor(t / CHUNK);

export class Farm {
  // send(frame) puts a message on the wire; emit(name, data) tells the game
  constructor(send, emit) {
    this.send = send;
    this.emit = emit;
    this.active = false;
    this.version = 0;
    this.offeredByAll = 0;
    this.tiles = new Map();           // "tx,ty" -> { crop, stage, flags, owner, next }
    this.tilesVersion = 0;            // up by one at every change, for caches
    this.inv = { coins: 0, plotCap: 0, plotUsed: 0, rank: 0, points: 0, pointsNext: 20, scythe: 0, can: 0, grace: 0, items: new Map() };
  }

  handlers() {
    return new Map([
      [XS.INFO, (r) => this.onInfo(r)], [XS.INV, (r) => this.onInv(r)], [XS.CHUNK, (r) => this.onChunk(r)],
      [XS.CHUNK_DROP, (r) => this.onChunkDrop(r)], [XS.TILES, (r) => this.onTiles(r)],
      [XS.LOOT, (r) => this.onLoot(r)], [XS.SOLD, (r) => this.onSold(r)],
      [XS.CHAT, (r) => this.onChat(r)], [XS.ANNOUNCE, (r) => this.onAnnounce(r)],
    ]);
  }

  // ------------------------------------------------------------ the server's messages
  onInfo(r) {
    this.version = r.u8();
    this.offeredByAll = r.u64();
    this.active = this.version === VERSION;
    this.emit('info', { version: this.version, offeredByAll: this.offeredByAll });
  }

  onInv(r) {
    const v = this.inv, old = { rank: v.rank, coins: v.coins, plots: v.plotUsed, grace: v.grace };
    v.coins = r.u64(); v.plotCap = r.u16(); v.plotUsed = r.u16(); v.rank = r.u8(); v.points = r.u32(); v.pointsNext = r.u32();
    v.scythe = r.u8(); v.can = r.u8(); v.grace = r.u8();
    v.items = new Map();
    for (let n = r.u8(); n > 0; n--) { const it = r.u8(); v.items.set(it, r.u32()); }
    if (r.left() >= 8) this.offeredByAll = r.u64();   // the castle rises for everyone who farms, not only for sellers
    this.emit('inv', { coins: v.coins, was: old.coins, plotsWas: old.plots, graceWas: old.grace });
    if (v.rank > old.rank) this.emit('rankUp', { rank: v.rank, was: old.rank });
  }

  onChunk(r) {
    const cx = r.i32(), cy = r.i32();
    for (let n = r.u16(); n > 0; n--) {
      const idx = r.u8(), crop = r.u8(), stage = r.u8(), flags = r.u8(), owner = r.u32(), next = r.u32();
      this.tiles.set(key(cx * CHUNK + (idx % CHUNK), cy * CHUNK + Math.floor(idx / CHUNK)), { crop, stage, flags, owner, next });
    }
    this.tilesVersion++;
    this.emit('chunk', { cx, cy });
  }

  onChunkDrop(r) {
    const cx = r.i32(), cy = r.i32(), dropped = [];
    for (let i = 0; i < CHUNK * CHUNK; i++) {
      const tx = cx * CHUNK + (i % CHUNK), ty = cy * CHUNK + Math.floor(i / CHUNK), k = key(tx, ty), t = this.tiles.get(k);
      if (t) { dropped.push({ tx, ty, k, t }); this.tiles.delete(k); }
    }
    this.tilesVersion++;
    this.emit('chunkDrop', { cx, cy, tiles: dropped });   // the game remembers my own crops that leave the screen's reach
  }

  onTiles(r) {
    const tick = r.u32(), changes = [];
    for (let n = r.u16(); n > 0; n--) {
      const tx = r.i32(), ty = r.i32(), crop = r.u8(), stage = r.u8(), flags = r.u8(), owner = r.u32(), next = r.u32();
      const k = key(tx, ty), old = this.tiles.get(k);
      const freed = crop === 0 && (flags & FLAG.DUG) === 0;
      if (freed) this.tiles.delete(k); else this.tiles.set(k, { crop, stage, flags, owner, next });
      changes.push({ tx, ty, crop, stage, flags, owner, next, freed, old: old && !old.ghost ? old : undefined });
    }
    this.tilesVersion++;
    this.emit('tiles', { tick, changes });
  }

  // A LOOT is added to the bag (an INV replaces the whole bag when it comes, so the two agree). `seq` is the USE
  // it answers; 0 for a harvested tile or a helper's reward.
  onLoot(r) {
    const seq = r.u32(), items = [];
    for (let n = r.u8(); n > 0; n--) items.push({ item: r.u8(), count: r.u16() });
    const points = r.u16(), grace = r.u8();
    this.addLoot(items, points, grace);
    this.emit('loot', { seq, items, points, grace });
  }

  addLoot(items, points, grace) {
    const v = this.inv;
    for (const { item, count } of items) v.items.set(item, (v.items.get(item) || 0) + count);
    v.points += points;
    v.grace = Math.min(v.grace + grace, GRACE_CAP[v.can] ?? 30);
    const r = rankOf(v.points);
    // the plots follow the rank at once (bought ones stay counted), so the notice and the margin agree before the server says so
    if (r > v.rank) { const was = v.rank; v.rank = r; v.plotCap += (PLOTS_BY_RANK[Math.min(r, 7)] || 0) - (PLOTS_BY_RANK[was] || 0); v.pointsNext = RANK_POINTS[Math.min(r + 1, 7)]; this.emit('rankUp', { rank: r, was }); }
  }

  onSold(r) {
    const shop = r.u8(), coins = r.u32(), points = r.u32(), offered = r.u64();
    this.offeredByAll = offered;
    this.emit('sold', { shop, coins, points, offeredByAll: offered });
  }

  // ------------------------------------------------------------ queries
  tile(tx, ty) { return this.tiles.get(key(tx, ty)); }
  count(item) { return this.inv.items.get(item) || 0; }
  seeds(crop) { return this.count(seedItem(crop)); }
  produce(crop) { return this.count(crop); }
  graceCap() { return GRACE_CAP[this.inv.can] ?? GRACE_CAP[0]; }
  // the coins the market pays for the bag now (`wanted` pays double)
  bagValue(wanted = 0) {
    let v = this.count(ITEM.WEEDS) * WEEDS_PRICE;
    for (let c = 1; c <= 5; c++) v += this.count(c) * CROPS[c].sell * (c === wanted ? 2 : 1);
    return v;
  }
  // what a porter pays for the produce of crops 1..5: half the base price, rounded down, never doubled; the weeds stay in the bag
  porterValue() { return Math.floor(this.produceValue() / PORTER_DIVISOR); }
  // the produce of crops 1..5 an offering takes, and the points it gives
  produceCount() { let n = 0; for (let c = 1; c <= 5; c++) n += this.count(c); return n; }
  // `double`: the crop the work in hand asks for (game.workCrop()), which counts twice in a basket once the castle is whole; 0 for none
  produceValue(double = 0) { let v = 0; for (let c = 1; c <= 5; c++) v += this.count(c) * CROPS[c].sell * (c === double ? 2 : 1); return v; }
  offerPoints(double = 0) { return Math.floor(this.produceValue(double) / OFFER_DIVISOR); }
  hasOffering() { return this.count(ITEM.RELIC) + this.count(ITEM.KEY) > 0; }
  offeringValue() { return this.count(ITEM.RELIC) * OFFER_POINTS[ITEM.RELIC] + this.count(ITEM.KEY) * OFFER_POINTS[ITEM.KEY]; }

  // Nearby chat: `u32 fromId, str text`. The chat (chat.js) sets `heard(from, text)`; the game itself does not need it.
  onChat(r) { const from = r.u32(), text = r.str(); this.emit('chat', { from, text }); if (this.heard) this.heard(from, text); }

  // News of a rare find: `u32 finderId, u8 item, f32 x, f32 y, str name`, to everyone but the finder. The news line (news.js) sets `announced(news)`.
  onAnnounce(r) { const id = r.u32(), item = r.u8(), x = r.f32(), y = r.f32(), name = r.str(); this.emit('announce', { id, item, x, y, name }); if (this.announced) this.announced({ id, item, x, y, name }); }

  // ------------------------------------------------------------ messages to the server
  say(text) { this.send(new W(X.CHAT).str(text)); }
  plant(tx, ty, crop) { this.send(new W(X.PLANT).i32(tx).i32(ty).u8(crop)); }
  water(tx, ty, withGrace) { this.send(new W(X.WATER).i32(tx).i32(ty).u8(withGrace ? 1 : 0)); }
  harvest(tx, ty) { this.send(new W(X.HARVEST).i32(tx).i32(ty)); }
  sell(shop) { this.send(new W(X.SELL).u8(shop)); }
  // kind 0 seeds of crop `item`, kind 1 the tool `item` (0 scythe, 2 can) one level up, kind 2 plot tiles
  buy(kind, item, count) { this.send(new W(X.BUY).u8(kind).u8(item).u16(count)); }
}

// What the next upgrades cost, from the bag's levels (nulls at the top)
export function nextScythe(inv) { return inv.scythe < MAX_TOOL ? SCYTHE_PRICE[inv.scythe] : null; }
export function nextCan(inv) { return inv.can < MAX_TOOL ? CAN_PRICE[inv.can] : null; }
