// The whole state of the game and its rules, with no DOM and no canvas, so it runs in Node tests.
//
//   const game = new Game({ send, clock });          // send(frame): put a message on the wire; clock(): ms
//   conn handlers  = game.handlers()                   // opcode -> (reader) => void, for net.js
//   every frame    = game.update(now, dt)
//   the player     = game.intent.* (what the input wants: input.js writes it) and the methods below
//   what is drawn  = game.me, game.others, game.farm.tiles, game.blessing, game.goal ... and the events:
//
// Events (game.on(name, fn) returns the function that unsubscribes):
//   welcome            {}                      the server accepted us
//   loot       {kind: 'swing'|'harvest'|'help', items:[{item,count}], points, grace, tier, x, y}
//   harvest    {crop, count, blessed, points, seeds}     one tile reaped (several may come in one swing)
//   helped     {crop, points}                  a neighbour's crop watered by us (a seed and points came)
//   swing      {x, y, face, aim, reaping}      the scythe was swung (reaping: tiles asked for)
//   planted    {tx, ty, crop}                  asked for at once (the tile appears before the server answers)
//   watered    {tiles:[{tx,ty,secs}], grace}   asked for (secs: the time the water took off; with grace the crop is ripe at once)
//   ripe       {tx, ty, crop}                  one of my crops is ripe
//   rotting    {tx, ty, crop, far?, where?, secs?}  one of my ripe crops is about to rot (far: it is out of sight, `where` says where)
//   rotted     {tx, ty, crop, n, where}        one of my crops rotted away
//   ripeFar    {crop, n, secs, left, where}    crops of mine ripened out of sight, `secs` of walking away (`left`: seconds before the soonest rots)
//   leavingField {crop, n, left, trip, where}  crops of mine out of sight will rot (`left`) before the walk I am on (`trip`) could bring me back
//   castleMoved {delta}                        the castle's total rose without me
//   blessingNear {}                            the Blessing is within reach for the first time
//   reaped     {tx, ty, crop}                  one of my ripe tiles was harvested (the tile is gone)
//   blessedCrops {n}                           crops of mine were blessed (grace, or the Blessing landing)
//   neighbourHelped {tx, ty}                   someone watered my crop
//   sold       {shop, coins, points, offeredByAll}
//   bought     {kind, item, count, level}      level: the tool's new level (kind 1)
//   rankUp     {rank, was}
//   restored   {stage, was}                    the land was rebuilt a step (from everyone's offerings)
//   blessingMoved {x, y, was:{x,y}}            the Blessing jumped
//   blessingSoon  {secs}                       it jumps in about 10 s
//   blessingIn    {inside}                     we entered or left it
//   wantChanged   {crop, was, next:[c, c]}     a period ended: what the nearest market wants now (every market's want moves at once)
//   refused    {what, reason, code, local}     a refusal (the server's, or ours before sending)
//   goal       {goal, was}                     the current goal changed
//   tool       {tool, by}                      the tool in hand changed ('player' or 'goal')
//   coins      {coins, was}
import { C, S, W as Frame } from './net.js';
import * as world from './world.js';
import { TICK_MS, HOTSPOT_PERIOD, HOTSPOT_JUMP, USE_COOLDOWN_MS, MARKETS, CHURCH, clamp } from './world.js';
import * as F from './farm.js';
import { Farm, TILE, TOOL, FLAG, RIPE, REASON, key, tileOf, tileCenter } from './farm.js';
import { pickGoal, keepPossible, KEEP_GOALS } from './goals.js';
import { wantView } from './wants.js';
import { QUEEN_NEAR, QUEEN_HOLD_MS } from './visitors.js';

// Everyone's offerings (rank points given at the church) and what each step of the land's rebuilding takes.
// RESTORATION[i] is the total at which stage i + 1 begins; stage 0 is the land as it starts; stage 8 is the last.
// The server decides when to tell everyone (Balance.restoration_steps in balance.ex): keep both tables equal.
export const RESTORATION = [40, 150, 500, 1500, 4000, 10000, 25000, 60000];
// After the eighth step the total goes on as works of this many points each: work n is done at the last step + n * WORK_POINTS, and restores
// the landmark (n - 1) mod 9 of the hamlets, in the order of the altars (`Balance.restoration_works/1`)
export const WORK_POINTS = 3000;
// The crop (1 to 5) each landmark's work asks for, by landmark 0 to 8 (`Balance.work_crops/0`: keep both tables equal). Offered in a basket while that
// work is the one in hand, it counts double, for the castle and the rank alike (the server decides; the client works out the same from the total).
export const WORK_CROPS = [2, 1, 3, 4, 1, 3, 5, 2, 5];

export class Emitter {
  constructor() { this.subs = new Map(); }
  on(name, fn) {
    if (!this.subs.has(name)) this.subs.set(name, new Set());
    this.subs.get(name).add(fn);
    return () => this.subs.get(name).delete(fn);
  }
  emit(name, data = {}) {
    const s = this.subs.get(name);
    if (s) for (const fn of [...s]) fn(data);
  }
}

const SWING_MS = USE_COOLDOWN_MS + 60;   // the core allows one USE a second; 60 ms of margin
const MAX_PENDING_MS = 90000;   // the longest G walk to a market (the far end of the map is about 65 s)
const GHOST_MS = 1500;
const PREDICTION_MS = 3000;     // a tile made ripe by my own guess that the server has not confirmed by then goes back to what it was
const ENTITY_STALE_MS = 9000;
const HOLD_DELAY_MS = 450;       // a key or a finger held this long starts to repeat; a press shorter than this is one action
const HOLD_PATIENCE_MS = 1500;  // a hold that finds nothing to do for a moment (a crop planted a second ago not yet answered, a spent token) tries again this long before it gives up
const HOLD_EVERY_MS = 330;       // then one action about every third of a second: a pace a person can follow
const DRAG_EVERY_MS = 150;       // a held pointer dragged onto a new tile acts there at once, at most this often
const RIPE_SIGHT = 320;           // ripe crops this close are reaped before a long walk to the castle
const FIELD_LINK = 4;             // tiles: remembered tiles and crops of mine this close to one another are one block; the biggest block is "your field" (homeField)
const HOME_STOP = 60;           // a walk back to the field ends this close to the middle of the crops
const REACH_NEAR = 150;         // a crop this near, out of reach, is worth a walk of F's
const CHAIN_MAX = 400;          // a walk that ends next to a tile goal out of reach goes on to it when it is this near
const WALK_SPEED = 100;         // paces a second
const FAR_WALK_SECS = 40, LEAVE_STAY_SECS = 45;   // rot warnings (farWarnings): the walk back that is worth a word, and the time at the far place
const SELL_FAR = 1.5, SELL_STAY = 2, SELL_SPARE_SECS = 5;   // a market that wants the bag's best crop is chosen within 1.5 times the nearest's distance (kept to 2), if its want outlasts the walk by 5 s
const GO_MIN = 15, GO_ON = 20;  // seconds left in the Blessing on arrival: the least that is worth the walk, and what turns "Go." on

// A goal that names a place to walk to (the field, a market, the church) stays for GOAL_HOLD_MS once shown, unless the player acts or
// reaches it: it must not flip between the field and two markets while the player walks (np15 075-092).
const WALK_GOALS = new Set(['home', 'sell', 'offer', 'buySeeds', 'upgrade', 'relic']), GOAL_HOLD_MS = 20000;
const KEEP_AFTER_MS = 8000;      // a goal a walk was bound for stays on the line this long after the walk, for the player to act on it
const FIELD_MEM_MS = 45 * 60 * 1000;   // a tile of mine that is plain ground again is remembered as part of my field this long (wall clock: it survives a reload)
const FIELD_MEM_SAVE_MS = 3000, MEM_SEEN_MS = 2500;
const UNSEEN_MS = 10000, STALL_MS = 30000, SNUB_MS = 90000;
const STALL_EXEMPT = new Set(['connect', 'swing', 'grow', 'rank', 'blessing', 'restore']);   // these show a number that moves, or are the last resort

export class Game extends Emitter {
  constructor({ send, clock = () => performance.now(), store }) {
    super();
    // my field, remembered (see field()): key -> the wall-clock time the tile was last mine. `store`: where it is kept between visits
    // (localStorage, or anything with getItem and setItem)
    this.fieldMem = new Map(); this.fieldMemDirty = false; this.fieldMemSavedAt = 0; this._memV = -1; this._memList = [];
    this.store = store !== undefined ? store : (() => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; } })();
    this.sendFrame = send;
    this.clock = clock;
    this.now = clock();
    this.me = {
      id: 0, name: '', tick: 0, tickAt: 0, sx: 0, sy: 0, x: 0, y: 0, rx: 0, ry: 0,
      face: 1, aim: [0, 1], moving: false, ackDir: [0, 0], ackSeq: 0, welcomed: false, swingAt: -1e9, actAt: -1e9,
    };
    this.net = { ping: 40, owd: 0.03, samples: 0 };
    this.others = new Map();
    this.blessing = { x: -1, y: -1, r: 200, tick: 0, known: false, inside: false };
    this.farm = new Farm((f) => this.sendFrame(f), (name, data) => this.onFarm(name, data));
    this.tool = TOOL.SCYTHE;
    this.seedCrop = 1;
    this.useGrace = true;                 // water with grace when the can has some (V toggles; Shift inverts once)
    this.marketPick = undefined;          // the market the goal line points at, kept while another is only a little nearer
    this.hold = null;                     // F or the action button, or a pointer on a tile, while pressed: { at, last, tool, tile, stopped }
    // What the input wants, written by input.js: keys or stick (dir), a place to walk to, the scythe held, a tile held.
    this.intent = { dir: [0, 0], target: null, swing: false, swingTile: null, actTile: null, actAhead: false, invertGrace: false };
    this.pending = null;                  // { at }: a G walk to a market, which sells on arrival
    this.pointerAt = null;                // the tile under the mouse when it is in reach (set by the view each frame): F acts there, as the frame says
    this.outOfReach = null;               // { tx, ty, at }: the last tile clicked out of reach, framed for a moment
    this.graceTold = false; this.lastReapAt = -1e9; this.lastRotAt = -1e9;
    this.inputs = [];                     // MOVEs the server has not confirmed yet
    this.moveSeq = 0; this.sentDir = [0, 0];
    this.useSeq = 0; this.swingReadyAt = 0; this.reapAll = null;
    this.tokens = F.ACTIONS_PER_SEC; this.tokenAt = this.now;
    this.sent = { plants: [], harvests: new Map() };   // recent sends: plants (time) and harvested tile keys -> time
    this.snub = new Map();                // goal id -> until when a goal that led nowhere gives way to the next
    this.doubted = new Map();             // "tx,ty" -> until when a tile the server called not ripe is left alone
    this.lastPick = null;
    this.myWaters = new Map();            // "tx,ty" -> the stage I watered it in
    this.stats = { swings: 0, plants: 0, waters: 0, harvests: 0, sales: 0, porters: 0, helps: 0, offered: 0, offerings: 0, cropOffers: 0, toolActs: 0 };
    this.goal = null; this.goalAt = -1e9; this.goalSince = 0; this.walkGoal = null; this.walkKeep = null;
    this.wantPeriod = -1; this.blessingPeriod = -1; this.soonSent = -1;
    this.restoredStage = 0;
    this.away = new Map();                // "tx,ty" -> my crop that left the screen's reach: { tx, ty, crop, rotAt (tick), told }
    this.mineAt = -1e9; this.offeredSeen = 0; this.blessingTold = false;
    this._field = null; this._fieldV = -1;
  }

  // ------------------------------------------------------------ the wire
  handlers() {
    const h = new Map();
    h.set(S.WELCOME, (r) => this.onWelcome(r));
    h.set(S.STATE, (r) => this.onState(r));
    h.set(S.INFO, (r) => this.onInfo(r));
    h.set(S.LEAVE, (r) => { r.u32(); for (let n = r.u16(); n > 0; n--) this.others.delete(r.u32()); });
    h.set(S.HOTSPOT, (r) => this.onHotspot(r));
    h.set(S.TICK_END, (r) => this.onTickEnd(r));
    h.set(S.REJECT, (r) => this.onReject(r.u8(), r.u8()));
    for (const [op, fn] of this.farm.handlers()) h.set(op, fn);
    return h;
  }

  hello(name) { this.sendFrame(new Frame(C.HELLO).str(name)); }

  onWelcome(r) {
    const me = this.me;
    me.id = r.u32(); me.tick = r.u32(); me.sx = me.x = me.rx = r.f32(); me.sy = me.y = me.ry = r.f32(); me.name = r.str();
    me.tickAt = this.clock(); me.welcomed = true;
    this.loadField();
    this.emit('welcome', {});
  }

  onState(r) {
    r.u32();
    const now = this.clock();
    for (let n = r.u16(); n > 0; n--) {
      const id = r.u32(), x = r.f32(), y = r.f32(), flags = r.u8();
      if (id === this.me.id) continue;
      let e = this.others.get(id);
      if (!e) e = this.addOther(id, x, y, now);
      this.moveOther(e, x, y, now);
      // flags: bit 0 swinging, bits 1-3 rank, bits 4-5 the tool in hand
      if ((flags & 1) && !(e.flags & 1)) e.swingAt = now;
      e.flags = flags; e.swinging = (flags & 1) === 1; e.rank = (flags >> 1) & 7; e.tool = (flags >> 4) & 3;
    }
  }

  addOther(id, x, y, now) {
    const e = { id, name: '', x, y, rx: x, ry: y, fx: x, fy: y, t0: now, dur: 100, face: 1, movedAt: 0, flags: 0, swinging: false, rank: 0, tool: 0, swingAt: -1e9, seen: now };
    this.others.set(id, e);
    return e;
  }

  // A new position: glide from where it is drawn to the new one, over about the time between two updates.
  moveOther(e, x, y, now) {
    if (Number.isNaN(e.x)) { e.x = e.rx = e.fx = x; e.y = e.ry = e.fy = y; e.seen = now; return; }
    const dx = x - e.x;
    if (Math.abs(dx) > 0.4) e.face = dx > 0 ? 1 : -1;
    if (dx * dx + (y - e.y) * (y - e.y) > 0.04) e.movedAt = now;
    e.fx = e.rx; e.fy = e.ry; e.t0 = now;
    e.dur = clamp(now - e.seen, 50, 250);
    e.x = x; e.y = y; e.seen = now;
  }

  onInfo(r) {
    const id = r.u32(), name = r.str();
    if (id === this.me.id) return;
    const e = this.others.get(id) || this.addOther(id, NaN, NaN, this.clock());
    e.name = name;
  }

  onHotspot(r) {
    const b = this.blessing, was = { x: b.x, y: b.y }, known = b.known;
    b.tick = r.u32(); b.x = r.f32(); b.y = r.f32(); b.r = r.f32(); b.known = true;
    if (known && (Math.abs(was.x - b.x) > 1 || Math.abs(was.y - b.y) > 1)) this.emit('blessingMoved', { x: b.x, y: b.y, was });
  }

  onTickEnd(r) {
    const me = this.me, now = this.clock();
    me.tick = r.u32();
    const ack = r.u32();
    me.sx = r.f32(); me.sy = r.f32();
    me.tickAt = now;
    if (ack !== me.ackSeq) {
      const i = this.inputs.find((o) => o.seq === ack);
      if (i) {
        const rtt = Math.max(0, now - i.at - TICK_MS / 2);
        this.net.ping = this.net.samples++ < 3 ? rtt : this.net.ping * 0.8 + rtt * 0.2;
        this.net.owd = clamp(this.net.ping / 2000, 0, 0.25);
        me.ackDir = [i.dx, i.dy];
      }
      me.ackSeq = ack;
      while (this.inputs.length && this.inputs[0].seq <= ack) this.inputs.shift();
    }
  }

  onReject(op, reason) {
    if (op === C.USE && reason === 15) { this.swingReadyAt = Math.max(this.swingReadyAt, this.clock() + 400); return; }
    const what = { [F.X.PLANT]: 'plant', [F.X.WATER]: 'water', [F.X.HARVEST]: 'harvest', [F.X.SELL]: this.lastSellShop === 2 ? 'offer' : this.lastSellShop === 3 ? 'porter' : 'sell', [F.X.BUY]: 'buy', [C.USE]: 'use', [C.LAYER]: 'layer' }[op] || 'other';
    if (op === F.X.PLANT) this.dropOldestGhost();
    if (op === F.X.BUY && this.plotBuy) { this.farm.inv.plotCap -= this.plotBuy; this.plotBuy = 0; }   // the plot the client counted was refused
    if (op === F.X.HARVEST && reason === F.REASON.NOT_RIPE) this.distrustRipe();
    this.emit('refused', { what, reason, code: reasonCode(reason), local: false });
  }

  // ------------------------------------------------------------ the farm's events
  onFarm(name, d) {
    const f = this.farm;
    if (name === 'info') { this.restoredStage = this.restoredLevel(); this.wantPeriod = Math.floor(this.tickNow() / F.WANT_TICKS); this.offeredSeen = f.offeredByAll; }
    else if (name === 'chunkDrop') this.rememberAway(d.tiles);
    else if (name === 'chunk') this.forgetAway(d.cx, d.cy);
    else if (name === 'inv') {
      // a player who arrives with coins, points or a field has played before: no first-time nudges for them
      if (this.veteran === undefined) this.veteran = f.inv.coins > 0 || f.inv.points > 0 || f.inv.plotUsed > 0;
      if (d.coins !== d.was) this.emit('coins', { coins: d.coins, was: d.was });
      this.plotBuy = 0;
      this.onInvChange(d);
      this.noteTotal();
      this.noteRestored('inv'); }
    else if (name === 'rankUp') this.emit('rankUp', d);
    else if (name === 'tiles') this.onTiles(d);
    else if (name === 'loot') this.onLoot(d);
    else if (name === 'sold') {
      if ((d.shop === 0 || d.shop === 3) && d.coins > 0) this.stats.sales++;
      if (d.shop === 3) this.stats.porters++;
      if (d.shop === 1 || d.shop === 2) { this.stats.offered += d.points; this.stats.offerings++; }
      if (d.shop === 2) this.stats.cropOffers++;
      this.mineAt = this.now; this.noteTotal();
      const land = this.restoration();
      this.emit('sold', { ...d, toNext: land.to - land.offered, where: this.nearestMarket().i });
      this.noteRestored('sold');
    }
  }

  // A step or a work rebuilt: steps and works count up together (stage + works only rises), and one event names the latest.
  restoredLevel() { const r = this.restoration(); return r.stage + r.works; }
  noteRestored(by) {
    const r = this.restoration(), level = r.stage + r.works;
    if (level <= this.restoredStage) return;
    const was = this.restoredStage; this.restoredStage = level;
    this.emit('restored', { stage: r.stage, was, by, whole: was < RESTORATION.length && level >= RESTORATION.length, works: r.works, landmark: r.works > 0 ? (r.works - 1) % 9 : null, round: r.works > 0 ? Math.floor((r.works - 1) / 9) : 0 });
  }

  // What the inventory says that no event did: grace gained for the first time, and crops that rotted away where the tile
  // events did not reach (a field left far behind is not in the server's updates).
  onInvChange(d) {
    const inv = this.farm.inv;
    if (this.veteran && inv.grace > 0) this.graceTold = true;
    if (!this.graceTold && inv.grace > d.graceWas) { this.graceTold = true; this.emit('graceFirst', {}); }
    const lost = d.plotsWas - inv.plotUsed;
    if (lost > 0 && this.now - this.lastReapAt > 4000 && this.now - this.lastRotAt > 4000) this.rottedAway(lost);
  }

  // The castle's total rose and I did not do it (my own offering moves it too, and its SOLD and INV come within moments).
  noteTotal() {
    const total = this.farm.offeredByAll;
    if (total > this.offeredSeen && this.now - this.mineAt > 3000) this.emit('castleMoved', { delta: total - this.offeredSeen });
    this.offeredSeen = total;
  }

  // ------------------------------------------------------------ crops out of sight
  // The server sends tiles only near the player, so a field left behind is no longer in `farm.tiles`. Its crops are remembered with the
  // tick at which each rots (for one still growing, the latest it can: unwatered), so that the goal can call the player back in time.
  rememberAway(dropped) {
    const me = this.me.id;
    for (const { tx, ty, k, t } of dropped) {
      if (t.owner !== me || t.ghost || !t.crop) continue;
      const stages = t.stage >= RIPE ? 0 : (2 - t.stage) * F.CROPS[t.crop].stage * 20;
      this.away.set(k, { tx, ty, crop: t.crop, rotAt: t.next + stages + (t.stage >= RIPE ? 0 : F.ROT_SECS * 20), ripeAt: t.stage >= RIPE ? 0 : t.next + stages, told: false, toldFar: t.stage >= RIPE, toldLeave: false });
    }
  }
  forgetAway(cx, cy) {
    for (const [k, o] of this.away) if (F.chunkOf(o.tx) === cx && F.chunkOf(o.ty) === cy) this.away.delete(k);
  }
  // Where a place is from where I stand: { dist, dir, hamlet (index of a market within 300 units, or -1) }
  whereIs(x, y) {
    const dx = x - this.me.x, dy = y - this.me.y, m = this.nearestMarket(x, y);
    const dirs = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'];
    return { dist: Math.hypot(dx, dy), dir: dirs[(Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8], hamlet: m.d <= 300 ? m.i : -1 };
  }
  // crops of mine rotted away: say which, and where (the tile when the screen saw it go, else the remembered field that was due, else home)
  rottedAway(n) {
    const tick = this.tickNow();
    const due = [...this.away.entries()].sort((a, b) => Math.abs(a[1].rotAt - tick) - Math.abs(b[1].rotAt - tick)).slice(0, n);
    for (const [k] of due) this.away.delete(k);
    const spot = due[0] ? due[0][1] : this.home ? { tx: tileOf(this.home.x), ty: tileOf(this.home.y), crop: 0 } : null;
    this.lastRotAt = this.now;
    this.emit('rotted', { n, crop: n === 1 && due[0] ? due[0][1].crop : 0, tx: spot && spot.tx, ty: spot && spot.ty, where: spot ? this.whereIs(tileCenter(spot.tx), tileCenter(spot.ty)) : null });
  }
  // My crop out of sight that is in the last quarter of its time before it rots: { x, y, crop, secs } for the soonest, or null.
  rotFar(tick = this.tickNow()) {
    let best = null;
    const quarter = F.ROT_SECS * 5;   // ticks
    for (const o of this.away.values()) {
      const left = o.rotAt - tick;
      if (left <= 0 || left > quarter) continue;
      if (!best || left < best.left) best = { x: tileCenter(o.tx), y: tileCenter(o.ty), crop: o.crop, left };
    }
    return best && { x: best.x, y: best.y, crop: best.crop, secs: Math.ceil(best.left * TICK_MS / 1000) };
  }

  onLoot(d) {
    const me = this.me, items = d.items;
    const produce = items.filter((i) => i.item >= 1 && i.item <= 5);
    const tier = items.reduce((m, i) => Math.max(m, tierOf(i.item)), 0);   // a rare find is told whatever its place in the list
    if (d.seq !== 0) {
      this.emit('loot', { kind: 'swing', items, points: d.points, grace: d.grace, tier, x: me.rx, y: me.ry });
    } else if (produce.length) {
      const p = produce[0], seeds = items.filter((i) => F.isSeed(i.item)).reduce((a, i) => a + i.count, 0);
      this.stats.harvests++;
      this.emit('loot', { kind: 'harvest', items, points: d.points, grace: 0, tier: 0, x: me.rx, y: me.ry });
      this.emit('harvest', { crop: p.item, count: p.count, blessed: p.count === F.YIELD_BLESSED, points: d.points, seeds });
    } else {
      this.stats.helps++;
      const crop = items[0] ? F.cropOfSeed(items[0].item) : 0;
      this.emit('loot', { kind: 'help', items, points: d.points, grace: 0, tier: 0, x: me.rx, y: me.ry });
      this.emit('helped', { crop, points: d.points });
    }
  }

  onTiles({ changes }) {
    const me = this.me;
    let blessed = 0, helpedByOther = null;
    for (const c of changes) {
      const k = key(c.tx, c.ty), old = c.old;
      if (c.freed) {
        this.myWaters.delete(k);
        if (old && old.owner === me.id && old.stage >= RIPE) {
          if (this.recentlyHarvested(k)) this.emit('reaped', { tx: c.tx, ty: c.ty, crop: old.crop });
          else { this.lastRotAt = this.now; this.emit('rotted', { tx: c.tx, ty: c.ty, crop: old.crop, n: 1, where: this.whereIs(tileCenter(c.tx), tileCenter(c.ty)) }); }
        }
        this.sent.harvests.delete(k);
        continue;
      }
      if (c.owner !== me.id) continue;
      if (c.stage >= RIPE && (!old || old.stage < RIPE)) this.emit('ripe', { tx: c.tx, ty: c.ty, crop: c.crop });
      if ((c.flags & FLAG.ROTTING) && !(old && (old.flags & FLAG.ROTTING))) this.emit('rotting', { tx: c.tx, ty: c.ty, crop: c.crop });
      if ((c.flags & FLAG.BLESSED) && !(old && (old.flags & FLAG.BLESSED))) blessed++;
      if (old && (c.flags & FLAG.WATERED) && !(old.flags & FLAG.WATERED) && this.myWaters.get(k) !== c.stage) helpedByOther = c;
    }
    if (blessed) this.emit('blessedCrops', { n: blessed });
    if (helpedByOther) this.emit('neighbourHelped', { tx: helpedByOther.tx, ty: helpedByOther.ty });
  }

  recentlyHarvested(k) { const t = this.sent.harvests.get(k); return t !== undefined && this.now - t < 4000; }

  // ------------------------------------------------------------ time and places
  tickNow(now = this.now) { return this.me.tick + (now - this.me.tickAt) / TICK_MS; }

  blessingState() {
    const b = this.blessing, me = this.me, tick = this.tickNow();
    const into = tick % HOTSPOT_PERIOD, secsLeft = Math.ceil((HOTSPOT_PERIOD - into) * TICK_MS / 1000);
    if (!b.known) return { known: false, secsLeft, jump: HOTSPOT_JUMP };
    const d = Math.hypot(b.x - me.x, b.y - me.y), edge = Math.max(0, d - b.r);
    // "Go." means the ring can be reached with GO_MIN seconds to spare; it turns on at GO_ON and off below GO_MIN, so the line never flickers
    const spare = secsLeft - edge / WALK_SPEED, inside = d <= b.r;
    this.blessGo = !inside && spare >= (this.blessGo ? GO_MIN : GO_ON);
    return { known: true, x: b.x, y: b.y, r: b.r, dist: d, edge, inside, secsLeft, spare, go: this.blessGo, frac: into / HOTSPOT_PERIOD, angle: Math.atan2(b.y - me.y, b.x - me.x), jump: HOTSPOT_JUMP };
  }

  // The crop market `i` wants now (the nearest one by default), how long it is wanted, and the next two there. Every market's want
  // moves at the same moment, so `secsLeft` is the same for all of them.
  wantState(i = this.nearestMarket().i) {
    const tick = this.tickNow(), k = Math.floor(tick / F.WANT_TICKS);
    const secsLeft = Math.ceil(((k + 1) * F.WANT_TICKS - tick) * TICK_MS / 1000);
    const w = { crop: F.wantAt(tick, i), secsLeft, next: [F.wantAt(tick + F.WANT_TICKS, i), F.wantAt(tick + 2 * F.WANT_TICKS, i)], market: i };
    return wantView(w, { held: this.farm.produce(w.crop) > 0, growing: this.ripensIn(w.crop) });
  }
  // Seconds until my soonest growing crop of this kind is ripe (Infinity: none grows)
  ripensIn(crop, now = this.now) {
    let best = Infinity;
    for (const o of this.field().growing) if (o.t.crop === crop) best = Math.min(best, this.secsUntil(o.t, now) + (o.t.stage < 2 ? (2 - o.t.stage) * F.CROPS[crop].stage : 0));
    return best;
  }
  // What every market wants in the running period and the next three, with the distance to each: the plan of what to plant (wants.js)
  wantPlanInput() {
    const tick = this.tickNow(), me = this.me, w = this.wantState();
    return { secsLeft: w.secsLeft, markets: MARKETS.map((m, i) => ({ i, d: Math.hypot(m.x - me.x, m.y - me.y), crops: [0, 1, 2, 3].map((j) => F.wantAt(tick + j * F.WANT_TICKS, i)) })) };
  }
  // The market a sale is best made at: the nearest, unless one that wants the bag's best crop (the produce worth most in the bag) is
  // within SELL_FAR times the nearest's distance (SELL_STAY for one already chosen) and can be reached before its want changes.
  // Returns the market with `want` (what it wants), `held` (how much of that the bag has) and `chosen` (true when picked for its want).
  sellMarket() {
    const near = this.stickyMarket(), crop = this.bestBagCrop(), me = this.me;
    const out = (m, chosen) => ({ ...m, want: F.wantAt(this.tickNow(), m.i), chosen });
    let pick = null;
    if (crop) {
      const secsLeft = this.wantState(near.i).secsLeft;
      const limit = near.d * (this.sellPick !== undefined ? SELL_STAY : SELL_FAR);
      let best = Infinity;
      MARKETS.forEach((m, i) => {
        const d = Math.hypot(m.x - me.x, m.y - me.y);
        if (F.wantAt(this.tickNow(), i) !== crop || d > limit || d / WALK_SPEED + SELL_SPARE_SECS > secsLeft) return;
        if (d < best) { best = d; pick = { i, x: m.x, y: m.y, d }; }
      });
    }
    this.sellPick = pick && pick.i !== near.i ? pick.i : undefined;
    const m = pick || near;
    const o = out(m, !!pick && pick.i !== near.i);
    o.held = o.want ? this.farm.produce(o.want) : 0;
    return o;
  }
  // Where a G, O or B walk goes when the player is out of reach of every shop: a market, or the church when it is what the bag is for.
  // G (sell): the church for a bag of relics and keys alone, or with relics when the church is nearer than the market. O (offer): the church when it is nearer than the nearest market (it takes crops
  // too), or when the bag holds only relics and keys. B (the slip): a market. Returns { kind: 'church' | 'market', i, x, y, d }.
  shopPlace(mode) {
    const f = this.farm, m = mode === 'sell' ? this.sellMarket() : this.nearestMarket(), c = this.church();
    // the market buys weeds and crops: a bag with any of them (the goal line says "Sell your weeds at a Market") is a market's bag, the church
    // taking the relics and keys of a bag that holds nothing else, or when it is the nearer of the two (np16 080: weeds and a relic walked to the church)
    const onlyRelics = f.hasOffering() && f.produceCount() === 0 && f.count(0) === 0;
    // a relic or a key goes to the church first (np19 103: a relic and weeds walked to a market and sold the weeds), unless the church is
    // too far to be worth the walk (goals.js RELIC_MAX_WALK: a lone relic is carried until the player passes it) and the market is nearer
    const keys = f.count(F.ITEM.KEY) > 0, worth = keys || f.count(F.ITEM.RELIC) >= 3 || c.d <= 1500 || c.d < m.d;
    const church = mode === 'sell' ? onlyRelics || (f.hasOffering() && worth) : mode === 'offer' ? onlyRelics || c.d < m.d : false;
    return church ? { kind: 'church', i: -1, x: c.x, y: c.y, d: c.d } : { kind: 'market', i: m.i, x: m.x, y: m.y, d: m.d };
  }
  // The crop in the bag that is worth the most at base prices (the one a market's double matters for), or 0 with no produce.
  bestBagCrop() {
    let best = 0, bv = 0;
    for (let c = 1; c <= 5; c++) { const v = this.farm.produce(c) * F.CROPS[c].sell; if (v > bv) { bv = v; best = c; } }
    return best;
  }
  // Which markets want a crop the bag holds: the indexes, for the map's marks.
  marketsWanting() {
    const tick = this.tickNow(), out = [];
    MARKETS.forEach((m, i) => { const c = F.wantAt(tick, i); if (this.farm.produce(c) > 0) out.push(i); });
    return out;
  }

  nearestMarket(x = this.me.x, y = this.me.y) {
    let best = 0, bd = Infinity;
    MARKETS.forEach((m, i) => { const d = Math.hypot(m.x - x, m.y - y); if (d < bd) { bd = d; best = i; } });
    return { i: best, x: MARKETS[best].x, y: MARKETS[best].y, d: bd };
  }
  // The market the goal line points at: the nearest, but one already pointed at stays while the other is less than 150 units nearer,
  // so that the line and its edge pointer do not flip sides half way (np12 009 to 012).
  stickyMarket() {
    const m = this.nearestMarket(), k = this.marketPick;
    if (k !== undefined && k !== m.i) {
      const p = MARKETS[k], d = Math.hypot(p.x - this.me.x, p.y - this.me.y);
      if (d <= m.d + 150) return { i: k, x: p.x, y: p.y, d };
    }
    this.marketPick = m.i;
    return m;
  }
  // Where an automatic walk (the goal's, a G or O walk, the map's) is bound for: 'church', 'm' and a market's number, or null.
  // The place the player stands at, in the same words, is placeHere().
  walkDest() {
    const it = this.intent;
    if (it.dir[0] || it.dir[1]) return null;
    const p = this.goalWalk ? this.goalWalk.dest : it.target;
    if (!p) return null;
    return this.placeAt(p.x, p.y);
  }
  placeHere() { return this.atChurch() ? 'church' : this.atMarket() ? `m${this.nearestMarket().i}` : null; }
  placeAt(x, y) {
    if (Math.hypot(CHURCH.x - x, CHURCH.y - y) <= F.SAFE_SHOP_REACH) return 'church';
    const i = MARKETS.findIndex((m) => Math.hypot(m.x - x, m.y - y) <= F.SAFE_SHOP_REACH);
    return i >= 0 ? `m${i}` : null;
  }
  church() { return { x: CHURCH.x, y: CHURCH.y, d: Math.hypot(CHURCH.x - this.me.x, CHURCH.y - this.me.y) }; }
  atMarket() { return this.nearestMarket().d <= F.SAFE_SHOP_REACH; }
  atChurch() { return this.church().d <= F.SAFE_SHOP_REACH; }

  // The land's rebuilding: stage 0..8 from everyone's offerings, and how far to the next.
  restoration() {
    const total = this.farm.offeredByAll;
    let stage = 0;
    while (stage < RESTORATION.length && total >= RESTORATION[stage]) stage++;
    const last = RESTORATION[RESTORATION.length - 1];
    const works = Math.max(0, Math.floor((total - last) / WORK_POINTS));   // works done after the eighth step
    const from = stage === 0 ? 0 : stage < RESTORATION.length ? RESTORATION[stage - 1] : last + works * WORK_POINTS;
    const to = stage < RESTORATION.length ? RESTORATION[stage] : from + WORK_POINTS;
    // the work in hand (stage 8 only): its number (1 is the first), the landmark it mends (0 to 8) and the round of nine it belongs to (0 is the first)
    const work = stage < RESTORATION.length ? null : { n: works + 1, landmark: works % 9, round: Math.floor(works / 9), crop: WORK_CROPS[works % 9] };
    return { stage, max: RESTORATION.length, offered: total, from, to, toNext: to - total, frac: (total - from) / (to - from), works, work };
  }

  // The crop that counts double in a basket now: the work in hand's once the castle is whole, else 0.
  workCrop() { const w = this.restoration().work; return w ? w.crop : 0; }
  // Rank points and castle points the crops of the bag give in a basket (the work's crop twice).
  offerPoints() { return this.farm.offerPoints(this.workCrop()); }

  // How many plot tiles I bought so far (the cap is the rank's plots plus these)
  boughtPlots() { return Math.max(0, this.farm.inv.plotCap - F.PLOTS_BY_RANK[this.farm.inv.rank]); }

  // ------------------------------------------------------------ my field
  // Summary of my tiles (cached until a tile changes): lists and counts.
  field() {
    const f = this.farm;
    if (this._field && this._fieldV === f.tilesVersion) return this._field;
    const mine = [], me = this.me.id;
    for (const [k, t] of f.tiles) {
      if (t.owner !== me) continue;
      const [tx, ty] = k.split(',').map(Number);
      mine.push({ tx, ty, k, t });
    }
    this._fieldV = f.tilesVersion;
    return (this._field = { mine, ripe: mine.filter((o) => o.t.stage >= RIPE), growing: mine.filter((o) => o.t.stage < RIPE) });
  }

  // ------------------------------------------------------------ my field, remembered
  // The tiles I planted stay my field after the harvest turns them back into plain ground (np28, np29, np30: three of three lost their
  // field): they are drawn as ploughed ground, and the plant goal, F and a tap fill them first. A tile is forgotten when someone else
  // plants on it, after FIELD_MEM_MS, and the oldest empty ones go when there are more than the plots I may hold.
  trimFieldMem() {
    const mem = this.fieldMem, cap = Math.max(this.farm.inv.plotCap || 0, 6);
    if (mem.size <= cap) return;
    const empty = [...mem].filter(([k]) => !this.farm.tiles.has(k)).sort((a, b) => a[1] - b[1]);
    for (const [k] of empty) { if (mem.size <= cap) break; mem.delete(k); this.fieldMemDirty = true; }
  }
  // Looks at the tiles for what to remember and what to forget: a crop of mine that has stood MEM_SEEN_MS (a planting the server then
  // refused, or a crop gone at once, was never part of the field), a crop of someone else's on a tile of the memory.
  syncFieldMem(wall) {
    const f = this.farm, me = this.me.id, mem = this.fieldMem, seen = this.fieldSeen || (this.fieldSeen = new Map());
    const alive = new Set();
    for (const [k, t] of f.tiles) {
      if (t.owner !== me) {
        if (t.owner !== 0 && t.crop && mem.has(k) && !t.ghost) { mem.delete(k); this.fieldMemDirty = true; }
        continue;
      }
      if (!t.crop || t.ghost) continue;
      alive.add(k);
      const at = mem.get(k);
      if (at !== undefined) { if (wall - at > 60000) mem.set(k, wall); continue; }
      const first = seen.get(k);
      if (first === undefined) seen.set(k, wall);
      else if (wall - first >= MEM_SEEN_MS) { mem.set(k, wall); seen.delete(k); this.fieldMemDirty = true; }
    }
    for (const k of seen.keys()) if (!alive.has(k)) seen.delete(k);
    this.trimFieldMem();
  }
  // The remembered tiles that are bare ground now: [{ tx, ty, k }]
  fieldGaps() {
    const f = this.farm, wall = Date.now();
    if (this._memV === f.tilesVersion && wall - (this._memAt || 0) < 700) return this._memList;
    this.syncFieldMem(wall);
    const out = [];
    for (const [k, at] of this.fieldMem) {
      if (wall - at > FIELD_MEM_MS) { this.fieldMem.delete(k); this.fieldMemDirty = true; continue; }
      if (f.tiles.has(k)) continue;
      const [tx, ty] = k.split(',').map(Number);
      out.push({ tx, ty, k });
    }
    this._memV = f.tilesVersion; this._memAt = wall;
    return (this._memList = out);
  }
  // A tile that is part of the field the player sees: any crop's tile, or one of mine that is bare ground after a harvest.
  isFieldTile(tx, ty) { const k = key(tx, ty); return this.farm.tiles.has(k) || this.fieldMem.has(k); }
  isFieldGap(tx, ty) { return this.fieldMem.has(key(tx, ty)) && !this.farm.tiles.has(key(tx, ty)); }
  // The best remembered tile to plant on: in reach, the nearest to the tile ahead; else the nearest out of reach. Same shape as fieldEdge().
  gapTile() {
    const me = this.me, [ax, ay] = this.tileAhead();
    let best = null;
    for (const o of this.fieldGaps()) {
      const { tx, ty } = o;
      if (!this.inWorld(tx, ty) || this.keptClear(tx, ty) || !world.walkable(tileCenter(tx), tileCenter(ty))) continue;
      const d = Math.hypot(tileCenter(tx) - me.x, tileCenter(ty) - me.y), reach = d <= F.SAFE_REACH - 4;
      const score = reach ? 10000 - Math.hypot(tx - ax, ty - ay) : -d;
      if (!best || score > best.score) best = { tx, ty, score, d };
    }
    return best ? { tx: best.tx, ty: best.ty, x: tileCenter(best.tx), y: tileCenter(best.ty), ...(best.d > F.SAFE_REACH ? { far: true } : {}) } : null;
  }
  loadField() {
    if (!this.store || !this.me.name) return;
    try {
      const list = JSON.parse(this.store.getItem(`nf.field.${this.me.name}`) || '[]'), wall = Date.now();
      for (const [k, at] of list) if (typeof k === 'string' && wall - at <= FIELD_MEM_MS && !this.fieldMem.has(k)) this.fieldMem.set(k, at);
      this._memV = -1;
    } catch (e) { /* private mode, or an old format */ }
  }
  // Kept between visits, at most every FIELD_MEM_SAVE_MS and only when it changed.
  saveField(force = false) {
    if (!this.fieldMemDirty || !this.store || !this.me.name) return;
    const wall = Date.now();
    if (!force && wall - this.fieldMemSavedAt < FIELD_MEM_SAVE_MS) return;
    this.fieldMemSavedAt = wall; this.fieldMemDirty = false;
    try { this.store.setItem(`nf.field.${this.me.name}`, JSON.stringify([...this.fieldMem])); } catch (e) { /* private mode */ }
  }

  waterable(o) { return o.t.stage < RIPE && this.myWaters.get(o.k) !== o.t.stage; }

  secsUntil(tile, now = this.now) { return Math.max(0, (tile.next - this.tickNow(now)) * TICK_MS / 1000); }

  // ------------------------------------------------------------ moves, prediction
  tileInReach(tx, ty, reach = F.SAFE_REACH) { return Math.hypot(tileCenter(tx) - this.me.x, tileCenter(ty) - this.me.y) <= reach; }

  wantDir() {
    const it = this.intent, me = this.me;
    const [kx, ky] = it.dir;
    if (kx || ky) { const l = Math.hypot(kx, ky); this.pending = null; it.target = null; return [kx / l, ky / l]; }
    const t = it.target;
    if (t) {
      const dx = t.x - me.x, dy = t.y - me.y, d = Math.hypot(dx, dy);
      if (d < 4) { it.target = null; return [0, 0]; }
      return [dx / d, dy / d];
    }
    return [0, 0];
  }

  sendMove(dx, dy, now) {
    if (Math.abs(dx - this.sentDir[0]) < 0.001 && Math.abs(dy - this.sentDir[1]) < 0.001) return;
    this.sentDir = [dx, dy];
    this.inputs.push({ seq: ++this.moveSeq, dx, dy, at: now });
    this.sendFrame(new Frame(C.MOVE).u32(this.moveSeq).f32(dx).f32(dy));
  }

  advance(x, y, dir, secs) {
    if ((dir[0] === 0 && dir[1] === 0) || secs <= 0) return [x, y];
    let rem = Math.min(secs, 0.5) * (1000 / TICK_MS);
    while (rem > 1e-6) { const f = Math.min(1, rem); [x, y] = world.stepTerrain(x, y, dir[0], dir[1], f); rem -= f; }
    return [x, y];
  }

  // The confirmed position, plus what the unconfirmed inputs have done since.
  predict(now) {
    const me = this.me;
    let [x, y] = [me.sx, me.sy];
    let tc = me.tickAt - this.net.owd * 1000, dir = me.ackDir;
    for (const i of this.inputs) {
      const ta = Math.max(tc, i.at);
      if (ta > now) break;
      [x, y] = this.advance(x, y, dir, (ta - tc) / 1000);
      tc = ta; dir = [i.dx, i.dy];
    }
    return this.advance(x, y, dir, (now - tc) / 1000);
  }

  // ------------------------------------------------------------ the frame
  update(now, dt) {
    this.now = now;
    const me = this.me;
    if (me.welcomed) {
      const dir = this.wantDir();
      this.sendMove(dir[0], dir[1], now);
      const [px, py] = this.predict(now);
      me.x = px; me.y = py;
      const err = Math.hypot(px - me.rx, py - me.ry);
      if (err > 60) { me.rx = px; me.ry = py; } else { const k = 1 - Math.exp(-dt * 22); me.rx += (px - me.rx) * k; me.ry += (py - me.ry) * k; }
      me.moving = this.sentDir[0] !== 0 || this.sentDir[1] !== 0;
      if (me.moving) { me.aim = [this.sentDir[0], this.sentDir[1]]; if (Math.abs(this.sentDir[0]) > 0.2) me.face = this.sentDir[0] > 0 ? 1 : -1; }
      this.refill(now);
      this.runPending(now);
      this.followGoal(now);
      if (this.intent.target && !this.walkTold) { this.walkTold = true; this.emit('walkStarted', {}); }
      this.runHeld(now);
      this.clocks(now);
      this.fieldGaps(); this.saveField();
      if (now - this.goalAt > 200) this.refreshGoal(now);
    }
    this.moveOthers(now);
  }

  moveOthers(now) {
    for (const [id, e] of this.others) {
      if (Number.isNaN(e.x)) continue;
      const k = clamp((now - e.t0) / e.dur, 0, 1);
      e.rx = e.fx + (e.x - e.fx) * k; e.ry = e.fy + (e.y - e.fy) * k;
      if (now - e.seen > ENTITY_STALE_MS) this.others.delete(id);
    }
  }

  // Things that change with the clock: the wants, the Blessing, ghosts that were never answered.
  clocks(now) {
    const period = Math.floor(this.tickNow() / F.WANT_TICKS);
    if (this.wantPeriod >= 0 && period !== this.wantPeriod) {
      const was = F.wantAt(this.wantPeriod * F.WANT_TICKS, this.nearestMarket().i), want = this.wantState();
      this.wantPeriod = period;
      this.emit('wantChanged', { crop: want.crop, was, next: want.next });
    } else if (this.wantPeriod < 0) this.wantPeriod = period;
    const b = this.blessingState();
    if (b.known) {
      if (b.inside !== this.blessing.inside) { this.blessing.inside = b.inside; this.emit('blessingIn', { inside: b.inside }); }
      const period = Math.floor(this.tickNow() / HOTSPOT_PERIOD);
      if (b.secsLeft <= 10 && this.soonSent !== period) { this.soonSent = period; this.emit('blessingSoon', { secs: b.secsLeft }); }
      // the first time the Blessing is within reach (or I stand in it): one notice says what it gives
      if (!this.blessingTold && (b.inside || b.go)) { this.blessingTold = true; if (!this.veteran) this.emit('blessingNear', {}); }
    }
    const tick = this.tickNow();
    for (const [k, o] of this.away) {
      if (o.rotAt < tick - 400) { this.away.delete(k); continue; }   // 20 s past its time: the server's count has taken it
      if (!o.told && o.rotAt > tick && o.rotAt - tick <= F.ROT_SECS * 5) {
        o.told = true;
        this.emit('rotting', { tx: o.tx, ty: o.ty, crop: o.crop, far: true, secs: Math.ceil((o.rotAt - tick) * TICK_MS / 1000), where: this.whereIs(tileCenter(o.tx), tileCenter(o.ty)) });
      }
    }
    this.farWarnings(tick);
    this.revertGuesses(PREDICTION_MS);
    for (const [k, t] of this.farm.tiles) if (t.ghost && now - t.at > GHOST_MS) { this.farm.tiles.delete(k); this.farm.tilesVersion++; }
  }

  // Two early warnings for crops out of sight, once per crop, each said once for the crops that qualify together (np23 087, 097: the first
  // warning came at 150 s before the rot, 4,646 paces away, and the Crystal Lotus rotted):
  //   ripeFar   a crop ripened while the walk back takes FAR_WALK_SECS or more
  //   leaving   a crop that will rot before the walk I am on could bring me back (there, a stay of LEAVE_STAY_SECS, and back to it)
  farWarnings(tick) {
    if (!this.away.size) return;
    const me = this.me, it = this.intent, dest = (it.dir[0] || it.dir[1]) ? null : this.goalWalk ? this.goalWalk.dest : it.target;
    let ripe = null, leave = null, nRipe = 0, nLeave = 0;
    for (const o of this.away.values()) {
      const cx = tileCenter(o.tx), cy = tileCenter(o.ty), walk = Math.hypot(cx - me.x, cy - me.y) / WALK_SPEED, left = (o.rotAt - tick) * TICK_MS / 1000;
      if (left <= 0) continue;
      if (!o.toldFar && o.ripeAt <= tick && walk >= FAR_WALK_SECS) { o.toldFar = true; nRipe++; if (!ripe || left < ripe.left) ripe = { o, walk, left }; }
      if (!o.toldLeave && dest) {
        const trip = (Math.hypot(dest.x - me.x, dest.y - me.y) + Math.hypot(cx - dest.x, cy - dest.y)) / WALK_SPEED + LEAVE_STAY_SECS;
        if (left < trip && walk >= FAR_WALK_SECS / 2) { o.toldLeave = true; nLeave++; if (!leave || left < leave.left) leave = { o, walk, left, trip }; }
      }
    }
    if (ripe) this.emit('ripeFar', { crop: ripe.o.crop, n: nRipe, secs: Math.round(ripe.walk), left: Math.round(ripe.left), where: this.whereIs(tileCenter(ripe.o.tx), tileCenter(ripe.o.ty)) });
    if (leave) this.emit('leavingField', { crop: leave.o.crop, n: nLeave, left: Math.round(leave.left), trip: Math.round(leave.trip), where: this.whereIs(tileCenter(leave.o.tx), tileCenter(leave.o.ty)) });
  }

  // The server said "not ripe": every tile I ripened by my own guess goes back to what it was, and the tile the swing
  // named is not picked again for a while (the server sends nothing else about one tile's real state).
  distrustRipe() {
    this.revertGuesses(0);
    const n = this.lastPick;
    if (n) this.doubted.set(n, this.now + 5000);
  }

  revertGuesses(olderThan) {
    let any = false;
    for (const t of this.farm.tiles.values()) {
      const g = t.guess;
      if (!g || this.now - g.at < olderThan) continue;
      t.stage = g.stage; t.flags = g.flags; t.next = g.next; delete t.guess; any = true;
    }
    if (any) { this.farm.tilesVersion++; }
  }

  // ------------------------------------------------------------ the action budget
  refill(now) { this.tokens = Math.min(F.ACTIONS_PER_SEC, this.tokens + (now - this.tokenAt) * F.ACTIONS_PER_SEC / 1000); this.tokenAt = now; }
  take() { if (this.tokens < 1) return false; this.tokens -= 1; return true; }

  // ------------------------------------------------------------ the scythe
  swingReady() { return this.now >= this.swingReadyAt; }
  swingProgress() { return clamp(1 - (this.swingReadyAt - this.now) / SWING_MS, 0, 1); }

  // One swing: USE, and HARVEST on the ripe crops of mine in reach, placed so that the tool's footprint covers the most.
  // `tile` [tx, ty] (a click): only a pattern that holds that tile is used, so the crop clicked is the crop cut.
  swing(tile = null) {
    const me = this.me, now = this.now;
    if (!me.welcomed || now < this.swingReadyAt) return false;
    // a swing on the way does not end the goal's walk: it goes on to where it was bound (np17 056: Space pressed 1.5 s into an E walk
    // stopped it 3 tiles short); every other walk ends with the hands' work
    // a swing that is held (the phone's button, Space, F) keeps any walk going, a tap on the map or the moon too (np29 079-080: a held Swing
    // stopped the walk the hint had just told it to hold Swing on)
    const held = this.intent.swing || this.intent.actAhead;
    if (this.goalWalk) { this.pending = null; this.walkSwung = true; } else if (held && this.intent.target) this.walkSwung = true; else this.stopWalk();   // walkSwung: the road's hint (hud.js) is not said again to a player who has swung on a walk
    this.sendFrame(new Frame(C.USE).u32(++this.useSeq));
    this.swingReadyAt = now + SWING_MS;
    me.swingAt = now; this.stats.swings++;
    let reaping = 0;
    const pick = this.farm.active ? this.pickHarvest(tile) : null;
    if (pick && this.take()) {
      this.farm.harvest(pick.tx, pick.ty);
      this.lastPick = key(pick.tx, pick.ty);
      reaping = pick.count; this.lastReapAt = now;
      for (const o of pick.tiles) this.sent.harvests.set(o.k, now);
    }
    this.emit('swing', { x: me.rx, y: me.ry, face: me.face, aim: me.aim, reaping });
    return true;
  }

  // The named tile (a ripe tile of mine within reach) whose footprint holds the most of my ripe tiles.
  // My ripe crops within reach that no swing has been sent for (or doubted) lately: what the next swing can reap.
  ripeInReach() {
    const now = this.now;
    return this.field().ripe.filter((o) => this.tileInReach(o.tx, o.ty) && !(this.sent.harvests.get(o.k) > now - 1500) && !(this.doubted.get(o.k) > now));
  }

  pickHarvest(tile = null) {
    const now = this.now, fp = F.FOOTPRINT[this.farm.inv.scythe] || F.FOOTPRINT[0];
    const ripe = this.field().ripe.filter((o) => !(this.sent.harvests.get(o.k) > now - 1500) && !(this.doubted.get(o.k) > now));
    if (!ripe.length) return null;
    const set = new Map(ripe.map((o) => [o.k, o]));
    let best = null;
    for (const o of ripe) {
      if (!this.tileInReach(o.tx, o.ty)) continue;
      if (tile && (Math.abs(o.tx - tile[0]) > fp.rx || Math.abs(o.ty - tile[1]) > fp.ry)) continue;   // the pattern must hold the tile clicked
      const tiles = [];
      for (let dy = -fp.ry; dy <= fp.ry; dy++) for (let dx = -fp.rx; dx <= fp.rx; dx++) { const q = set.get(key(o.tx + dx, o.ty + dy)); if (q) tiles.push(q); }
      const d = Math.hypot(tileCenter(o.tx) - this.me.x, tileCenter(o.ty) - this.me.y);
      if (!best || tiles.length > best.count || (tiles.length === best.count && d < best.d)) best = { tx: o.tx, ty: o.ty, count: tiles.length, tiles, d };
    }
    return best;
  }

  // ------------------------------------------------------------ seeds and can
  selectTool(tool, by = 'player') {
    if (tool === this.tool || tool < 0 || tool > 2) return;
    this.tool = tool;
    if (tool === TOOL.SEEDS) this.takeBestSeed();
    this.emit('tool', { tool, by });
  }

  // The kind in hand when the seeds are taken, and whenever seeds come or go while they are in hand: the highest crop the bag has seeds of,
  // unless the player picked a kind (Q, the tray) that still has seeds. Seeds just bought change nothing: the highest wins.
  takeBestSeed() {
    const f = this.farm;
    if (this.seedChosen && f.seeds(this.seedCrop) > 0) return;
    this.seedChosen = false;
    const c = [5, 4, 3, 2, 1].find((k) => f.seeds(k) > 0);
    if (c && c !== this.seedCrop) this.selectSeed(c);
  }

  cycleSeed() {
    const f = this.farm;
    for (let i = 0; i < 5; i++) { this.seedCrop = (this.seedCrop % 5) + 1; if (f.seeds(this.seedCrop) > 0) break; }
    this.seedChosen = true;   // the goal names this seed from now on, and does not move it
    this.emit('tool', { tool: this.tool, by: 'seed' });
  }
  // A seed picked by the player (the tray, Q): the goal names it from now on instead of moving it.
  chooseSeed(crop) { this.seedChosen = true; this.selectSeed(crop); }
  selectSeed(crop) { if (crop >= 1 && crop <= 5) { this.seedCrop = crop; this.emit('tool', { tool: this.tool, by: 'seed' }); } }

  // Seeds in the bag that are not already spoken for by a message still in flight
  freeSeeds(crop) {
    this.sent.plants = this.sent.plants.filter((t) => this.now - t < this.net.ping + 150);
    return this.farm.seeds(crop) - this.sent.plants.length;
  }

  // The tile in front of the player (the way they last moved, along the longer axis): for F and the action button
  tileAhead() {
    const me = this.me, [ax, ay] = me.aim;
    const [dx, dy] = Math.abs(ax) > Math.abs(ay) ? [Math.sign(ax), 0] : [0, Math.sign(ay) || 1];
    return [tileOf(me.x + dx * 32), tileOf(me.y + dy * 32)];
  }

  // The tile of the goal, for the goals that act on a tile. F acts there when it is in reach, with the goal's tool and seed
  // (the hand changes to them, see prepareGoalHand); out of reach it is the goal's place that is marked and E walks there.
  goalTile() {
    const g = this.goal;
    if (!g || !g.target || g.variant === 'hamlet' || !(g.id === 'plant' || g.id === 'water' || g.id === 'help' || g.id === 'harvest')) return null;
    const tx = tileOf(g.target.x), ty = tileOf(g.target.y);
    return { tx, ty, reach: this.tileInReach(tx, ty) };
  }
  // Whether the goal's place is out of reach, so that E walks there (the goal line's key cap says so): a tile goal in reach is F's.
  goalIsWalk() {
    const g = this.goal, me = this.me;
    if (!g || !g.target) return false;
    const t = this.goalTile();
    if (t) return !t.reach;     // a tile goal is a walk exactly when its tile is out of reach: the walk ends inside reach (goalStop)
    return Math.hypot(g.target.x - me.x, g.target.y - me.y) > (g.arrive || 40);
  }
  // How close a walk to the goal gets: a goal that acts on a tile stops well inside the reach (the tile's centre within SAFE_REACH),
  // so that the frame, F and a tap can act on it when the walk ends ("Ripe, but out of reach" after E stopped, np14 009, np15 132).
  goalStop(g) { return this.goalTile() ? Math.min(g.arrive || 40, F.SAFE_REACH - 8) : (g.arrive || 40); }
  // F's tile: the goal's own tile when it is in reach and the goal asks for the tool in hand, else the tile ahead (and, for the hand's tool,
  // the best tile in reach: see aim). The hand's tool is never changed by F: the goal line says which tool to take.
actionTile() {
    if (this.pointerAt) return this.pointerAt;
    const t = this.goalTile(); return t && t.reach && this.goal.tool === this.tool ? [t.tx, t.ty] : this.tileAhead();
  }
  // The tool the goal's tile wants when it is not the one in hand (the goal line shows its key, or its picture on a phone), else null.
  goalToolToTake() { const g = this.goal; return g && g.tool !== null && g.tool !== undefined && g.tool !== this.tool ? g.tool : null; }

  // The tiles of a tool's pattern named at (tx, ty) (the server's: a row of 3, 3 x 3, 5 x 5), inside the world.
  patternTiles(tx, ty, level) {
    const fp = F.FOOTPRINT[level] || F.FOOTPRINT[0], out = [];
    for (let dy = -fp.ry; dy <= fp.ry; dy++) for (let dx = -fp.rx; dx <= fp.rx; dx++) {
      const x = tx + dx, y = ty + dy;
      if (x >= 0 && y >= 0 && x < F.WORLD_TILES && y < F.WORLD_TILES) out.push([x, y]);
    }
    return out;
  }

  // A crop the can can do something to: growing, and not already watered by me in this stage (grace works on any growing crop).
  canUseful(x, y, grace) {
    const t = this.farm.tile(x, y);
    return !!(t && t.crop && !t.ghost && t.stage < RIPE && (grace || this.myWaters.get(key(x, y)) !== t.stage));
  }

  // What a tool will really do when it is told the tile (tx, ty): { tool, tx, ty, block, tiles, hits }.
  //   tx, ty  the tile that is sent (not always the one asked for)
  //   block   why the server would refuse it, or null (then nothing is sent for a refusal: the sentence is ours)
  //   tiles   the tool's whole pattern round it, hits the ones of them that it really acts on
  // `free` (F): the tile asked for is only the tile ahead, so the best tile in reach is used instead when that one is no good.
  // A click is not free: the can's pattern may move only so far that the clicked tile stays inside it.
  aim(tool, tx, ty, free = false) {
    const f = this.farm, inv = f.inv;
    if (tool === TOOL.SCYTHE) {
      const p = f.active ? this.pickHarvest(free ? null : [tx, ty]) : null;
      if (!p) return { tool, tx, ty, block: 'nothing', tiles: [], hits: [] };
      return { tool, tx: p.tx, ty: p.ty, block: null, tiles: this.patternTiles(p.tx, p.ty, inv.scythe), hits: p.tiles.map((o) => [o.tx, o.ty]) };
    }
    if (tool === TOOL.SEEDS) {
      let block = this.plantBlock(tx, ty);
      const ahead = this.tileAhead();
      // a goal's tile is kept; the tile ahead gives way to one beside my own crops
      if (free && block !== 'noSeeds' && block !== 'plotCap' && block !== 'inactive' && (block || (tx === ahead[0] && ty === ahead[1]))) {
        const s = this.suggestPlantTile();
        if (s && !this.plantBlock(s.tx, s.ty)) { tx = s.tx; ty = s.ty; block = null; }
        else if (!block) { /* the tile ahead will do */ }
        else if (block === 'taken' || block === 'blocked' || block === 'far') block = 'noRoom';   // no free tile in reach at all: say that, not why the tile ahead is bad
      }
      return { tool, tx, ty, block, tiles: [[tx, ty]], hits: block ? [] : [[tx, ty]] };
    }
    const grace = this.graceWanted(), lvl = inv.can, fp = F.FOOTPRINT[lvl] || F.FOOTPRINT[0];
    const cap = grace ? Math.max(1, Math.floor(inv.grace / F.GRACE_PER_TILE)) : Infinity;
    const [mx, my] = [tileOf(this.me.x), tileOf(this.me.y)];
    const rx = free ? 3 : fp.rx, ry = free ? 3 : fp.ry, cx0 = free ? mx : tx, cy0 = free ? my : ty;
    let best = null;
    for (let cy = cy0 - ry; cy <= cy0 + ry; cy++) for (let cx = cx0 - rx; cx <= cx0 + rx; cx++) {
      if (this.waterBlock(cx, cy, grace)) continue;
      const tiles = this.patternTiles(cx, cy, lvl);
      if (!free && !tiles.some(([x, y]) => x === tx && y === ty)) continue;
      const hits = tiles.filter(([x, y]) => this.canUseful(x, y, grace));
      const score = Math.min(hits.length, cap) * 100 - Math.hypot(cx - tx, cy - ty);
      if (!best || score > best.score) best = { score, tx: cx, ty: cy, tiles, hits };
    }
    if (best) return { tool, tx: best.tx, ty: best.ty, block: null, tiles: best.tiles, hits: best.hits };
    return { tool, tx, ty, block: this.waterBlock(tx, ty, grace) || 'nothing', tiles: this.patternTiles(tx, ty, lvl), hits: [] };
  }
  // A tap on a tool's box on a touch screen takes the tool, like its key: the hand's tool is what F and the round button use.
  pickTool(tool) { this.selectTool(tool); }
  // The tool F and the round button use: what is in hand, always. The goal line says which tool to take.
  goalActionTool() { return this.tool; }
  actionTool() { return this.tool; }

  // The seed the goal names goes in the sack's front when seeds are in hand and the goal's tile is in reach (the tool never changes);
  // the seed the player picked (Q, or a click in the tray) wins over the goal's.
  prepareGoalHand() {
    const t = this.goalTile(), g = this.goal;
    if (!t || !t.reach || this.tool !== TOOL.SEEDS || g.tool !== TOOL.SEEDS) return;
    this.takeBestSeed();
  }

  // The ground around a stall, an altar, the church and the castle is for walking: a crop there is hidden by the building.
  // Radii are the building's footprint (view.js) plus a tile.
  // The server refuses a tile off the map ('taken'); the client's ground checks must not offer one.
  inWorld(tx, ty) { return tx >= 0 && ty >= 0 && tx < world.WORLD / TILE && ty < world.WORLD / TILE; }

  keptClear(tx, ty) {
    const x = tileCenter(tx), y = tileCenter(ty), near = (o, r) => Math.hypot(o.x - x, o.y - y) < r;
    return world.MARKETS.some((m) => near(m, 70)) || world.ALTARS.some((a) => near(a, 75)) || near(world.CHURCH, 105) || near(world.CASTLE, 170);
  }

  // Why a tile cannot take a seed, or null. (The client checks first, so that a refusal is rare.)
  plantBlock(tx, ty) {
    const f = this.farm, inv = f.inv;
    if (!f.active) return 'inactive';
    if (!this.tileInReach(tx, ty)) return 'far';
    if (this.freeSeeds(this.seedCrop) < 1) return 'noSeeds';
    if (inv.plotUsed + this.sent.plants.length >= inv.plotCap) return 'plotCap';
    if (f.tile(tx, ty) || !world.walkable(tileCenter(tx), tileCenter(ty))) return 'taken';
    if (this.keptClear(tx, ty)) return 'blocked';
    if (!this.inWorld(tx, ty)) return 'taken';
    return null;
  }

  waterBlock(tx, ty, grace = false) {
    const f = this.farm, t = f.tile(tx, ty);
    if (!f.active) return 'inactive';
    if (!this.tileInReach(tx, ty)) return 'far';
    if (!t || t.stage >= RIPE || !t.crop) return 'nothing';
    // grace is her light, not a watering: it ripens a crop I already watered by hand
    if (!grace && this.myWaters.get(key(tx, ty)) === t.stage) return 'already';
    return null;
  }

  // Water with grace when the player has 5 or more and has not said no.
  graceWanted() {
    const grace = this.farm.inv.grace >= F.GRACE_PER_TILE;
    return grace && (this.useGrace !== this.intent.invertGrace);
  }

  // Use the tool in hand on a tile. opts.quiet: no message for a refusal. Returns 'sent' or the reason it was not done.
  actOn(tx, ty, opts = {}) {
    const now = this.now, tool = this.tool;
    if (tool === TOOL.SCYTHE) return 'scythe';
    const a = this.aim(tool, tx, ty, !!opts.free);
    if (a.block) {
      if (!opts.quiet) {
        // nothing to do for this tool in reach, while the line wants another: say which one to take (and its key)
        const want = this.goal && this.goal.tool !== null && this.goal.tool !== undefined && this.goal.tool !== tool ? this.goal.tool : null;
        if (want !== null && (a.block === 'nothing' || a.block === 'noRoom')) this.emit('refused', { what: 'hand', reason: 0, code: a.block, tool, want, local: true });
        else this.emit('refused', { what: tool === TOOL.SEEDS ? 'plant' : 'water', reason: 0, code: a.block, local: true });
      }
      return a.block;
    }
    tx = a.tx; ty = a.ty;
    if (!this.take()) return 'rate';
    this.stopWalk();
    this.me.actAt = now;
    const cx = tileCenter(tx);
    if (Math.abs(cx - this.me.x) > 4) this.me.face = cx > this.me.x ? 1 : -1;
    this.stats.toolActs++;
    if (tool === TOOL.SEEDS) this.doPlant(tx, ty); else this.doWater(tx, ty);
    return 'sent';
  }

  doPlant(tx, ty) {
    const crop = this.seedCrop, now = this.now;
    this.farm.plant(tx, ty, crop);
    this.sent.plants.push(now); this.stats.plants++;
    this.lastPlant = { x: tileCenter(tx), y: tileCenter(ty) };   // the field the player planted last is the one "back to your field" leads to
    // the tile appears at once; the server's answer replaces it
    this.farm.tiles.set(key(tx, ty), { crop, stage: 0, flags: FLAG.DUG, owner: this.me.id, next: Math.round(this.tickNow() + F.CROPS[crop].stage * 20), ghost: true, at: now });
    this.farm.tilesVersion++;
    this.emit('planted', { tx, ty, crop });
  }

  doWater(tx, ty) {
    const f = this.farm, grace = this.graceWanted(), lvl = f.inv.can, fp = F.FOOTPRINT[lvl] || F.FOOTPRINT[0], tiles = [];
    f.water(tx, ty, grace);
    // The server's order: the named tile, then the rest of the can's footprint row by row. With grace it ripens the
    // growing crops met in that order, one per 5 grace, until the grace is used up; a tile with nothing growing
    // costs nothing and doesn't count. The guess below does the same, so it never ripens a tile the server skips.
    const pattern = [[tx, ty]];
    for (let dy = -fp.ry; dy <= fp.ry; dy++) for (let dx = -fp.rx; dx <= fp.rx; dx++) {
      const x = tx + dx, y = ty + dy;
      if ((dx !== 0 || dy !== 0) && x >= 0 && y >= 0 && x < F.WORLD_TILES && y < F.WORLD_TILES) pattern.push([x, y]);
    }
    let budget = grace ? Math.floor(f.inv.grace / F.GRACE_PER_TILE) : Infinity;
    for (const [x, y] of pattern) {
      if (budget <= 0) break;
      const t = f.tile(x, y), k = key(x, y);
      if (!t || !t.crop || t.stage >= RIPE || (!grace && this.myWaters.get(k) === t.stage)) continue;
      if (grace) budget--;
      const left = Math.max(t.next - this.tickNow(), 0);
      tiles.push({ tx: x, ty: y, secs: grace ? 0 : Math.round(left * F.WATER_CUT * TICK_MS / 1000) });
      // her light takes the crop straight to ripe and blessed: a guess the server's TILES replaces (or `revertGuesses` undoes)
      if (grace) {
        t.guess = { stage: t.stage, flags: t.flags, next: t.next, at: this.now };
        t.stage = RIPE; t.flags = (t.flags & ~FLAG.WATERED) | FLAG.BLESSED; t.next = Math.round(this.tickNow() + F.ROT_SECS * 20); continue;
      }
      this.myWaters.set(k, t.stage);
      t.flags |= FLAG.WATERED; t.next = Math.round(this.tickNow() + Math.max(t.next - this.tickNow(), 0) * (1 - F.WATER_CUT));
    }
    if (grace) f.inv.grace = Math.max(0, f.inv.grace - tiles.length * F.GRACE_PER_TILE);
    f.tilesVersion++;
    this.stats.waters++;
    this.emit('watered', { tiles, grace });
  }

  dropOldestGhost() {
    let oldest = null;
    for (const [k, t] of this.farm.tiles) if (t.ghost && (!oldest || t.at < oldest.t.at)) oldest = { k, t };
    if (oldest) { this.farm.tiles.delete(oldest.k); this.farm.tilesVersion++; }
  }

  // A click or a tap on the world: only a tile within reach is used (by the caller, with what is in hand). Farther away it
  // never walks, since the view moving under the player's next clicks was the worst of the controls: it frames the tile and says so.
  clickTile(tx, ty) {
    if (this.tileInReach(tx, ty)) return 'near';
    if (this.walkToOwnCrop(tx, ty)) return 'walk';
    this.outOfReach = { tx, ty, at: this.now };
    this.emit('refused', { what: 'click', reason: 0, code: 'out', local: true });
    return 'far';
  }

  // A tap on my own ripe crop, or on one that wants water, out of reach: walk to it (ending inside the safe reach), then reap or water it
  // (np24, np21, np18: "Ripe, but out of reach" a dozen times). Any other tile out of reach stays a refusal.
  walkToOwnCrop(tx, ty) {
    const t = this.farm.tile(tx, ty);
    if (!t || t.owner !== this.me.id || t.ghost) return false;
    const ripe = t.stage >= RIPE, dry = !ripe && this.myWaters.get(key(tx, ty)) !== t.stage;
    if (!ripe && !dry) return false;
    const x = tileCenter(tx), y = tileCenter(ty);
    if (Math.hypot(x - this.me.x, y - this.me.y) > CHAIN_MAX) return false;
    this.pending = null; this.intent.target = null;
    this.goalWalk = { at: this.now, set: null, arrivedAt: 0, id: 'crop', dest: { x, y, stop: F.SAFE_REACH - 8 }, then: { tx, ty, tool: ripe ? TOOL.SCYTHE : TOOL.CAN } };
    this.followGoal(this.now);
    return true;
  }

  // A G walk to a market sells when the player gets there, and an O walk offers the crops (nothing else is waiting for an arrival).
  runPending(now) {
    const p = this.pending;
    if (!p) return;
    const offer = p.shop === 2, ready = () => (offer ? this.offerable() : this.sellable());
    const act = () => (offer ? this.offerAll() : this.sellAll());
    if (now - p.at > MAX_PENDING_MS || (!this.intent.target && !this.me.moving)) {
      if (ready()) act();
      this.pending = null; return;
    }
    if (ready()) { this.pending = null; this.intent.target = null; act(); }
  }

  // What is held. The scythe (Space, the mouse, a button) swings as often as the core allows. A tool on a tile (F, the action button,
  // a pointer) acts once when it is pressed, and repeats only when it is held: after HOLD_DELAY_MS, about every HOLD_EVERY_MS, and
  // only while it is the same kind of action as the first (planting never runs on into watering or reaping within one hold).
  runHeld(now) {
    const it = this.intent, h = this.hold;
    // a held swing goes on to the next ripe crop in reach: the tile it began on, once reaped, is no reason to swing at bare ground (np26 024)
    if (it.swing) this.swing(it.swingTile && this.pickHarvest(it.swingTile) ? it.swingTile : this.pointedHarvest());
    this.runReap(now);
    if (!h || h.stopped) return;
    if (it.actAhead && !it.actTile) {
      // the scythe's own cooldown is its rate (a swing the moment it is ready: every 1.06 s, not every fourth try); the tools wait HOLD_EVERY_MS
      if (now - h.at < HOLD_DELAY_MS || (h.tool !== TOOL.SCYTHE && now - h.last < HOLD_EVERY_MS)) return;
      // A hold repeats the hand's tool, whatever the goal line does meanwhile; it ends when the hand changes or the key is released.
      if (h.tool !== this.tool) { h.stopped = true; return; }
      h.last = now;
      if (h.tool === TOOL.SCYTHE) { const p = this.pointerAt; this.swing(p && this.pickHarvest(p) ? p : null); return; }
      if (this.goalWalk) return;      // the walk that F started brings the tool to its tile: no planting or watering on the way
      if (this.holdSeedGone(h)) return;
      const [tx, ty] = this.actionTile();
      let r = this.actOn(tx, ty, { quiet: true, free: !this.pointerAt });
      // a tile the pointer rests on that cannot be used does not hold the hold: it goes on to the next valid tile in reach (np25 024, 031, 034)
      if (this.pointerAt && (r === 'taken' || r === 'blocked' || r === 'far' || r === 'nothing' || r === 'already' || r === 'noRoom')) {
        const [ax, ay] = this.tileAhead();
        r = this.actOn(ax, ay, { quiet: true, free: true });
      }
      if (r === 'sent') h.missAt = 0;
      else if (r === 'rate' || r === 'nothing' || r === 'already') {
        h.missAt = h.missAt || now;
        if (now - h.missAt > HOLD_PATIENCE_MS) { h.stopped = true; this.holdSaysWhy(h, r); }
      } else { h.stopped = true; this.holdSaysWhy(h, r); }
    } else if (it.actTile && this.tool !== TOOL.SCYTHE) {
      const [tx, ty] = it.actTile, moved = !h.tile || h.tile[0] !== tx || h.tile[1] !== ty;
      const due = moved ? now - h.last >= DRAG_EVERY_MS : now - h.at >= HOLD_DELAY_MS && now - h.last >= HOLD_EVERY_MS;
      if (!due) return;
      h.last = now; h.tile = [tx, ty];
      if (this.holdSeedGone(h)) return;
      const r = this.actOn(tx, ty, { quiet: true });
      if (r === 'noSeeds' || r === 'plotCap') this.holdSaysWhy(h, r);   // a drag over a tile that is taken is only a tile skipped
    }
  }

  // A hold plants only the kind it started with (np22 022, np23 040/092): when that kind runs out it stops, says so once, and the next
  // press takes whatever the hand has. Returns whether the hold ended.
  holdSeedGone(h) {
    if (h.tool !== TOOL.SEEDS || !h.seed) return false;
    if (this.freeSeeds(h.seed) > 0) { this.seedCrop = h.seed; return false; }
    h.stopped = true;
    if (!h.said) { h.said = true; this.emit('refused', { what: 'plant', reason: 0, code: 'holdOut', local: true, crop: h.seed, next: this.nextSeedKind(h.seed) }); }
    return true;
  }
  // The next kind of seed Q would take after `crop` (the bag has some), or 0
  nextSeedKind(crop) { for (let i = 1; i < 5; i++) { const c = ((crop - 1 + i) % 5) + 1; if (this.farm.seeds(c) > 0) return c; } return 0; }
  // A hold that ends says why, once: no seeds of that kind, no plots, no ground to plant on (and which kind of no ground), nothing left to water.
  holdSaysWhy(h, code) {
    if (h.said) return;
    let c = null;
    if (h.tool === TOOL.SEEDS) {
      if (code === 'noSeeds') { h.said = true; this.emit('refused', { what: 'plant', reason: 0, code: 'holdOut', local: true, crop: this.seedCrop, next: this.nextSeedKind(this.seedCrop) }); return; }
      else if (code === 'plotCap') c = 'holdPlots';
      else if (code === 'noRoom' || code === 'taken' || code === 'blocked' || code === 'far') c = this.noRoomWhy();
    } else if (h.tool === TOOL.CAN && (code === 'nothing' || code === 'already')) c = 'holdDry';
    if (!c) return;
    h.said = true; this.emit('refused', { what: h.tool === TOOL.SEEDS ? 'plant' : 'water', reason: 0, code: c, local: true });
  }

  // Why there is no free ground in reach, from the tiles round the player (the window suggestPlantTile looks at): 'holdYard' when the
  // free ground is inside a market's yard, 'holdKept' when it is kept clear round the church, an altar or the castle, 'holdPlanted' when the
  // ground is taken by crops, else 'holdRough' (nothing there can be dug).
  noRoomWhy() {
    const f = this.farm, [mx, my] = [tileOf(this.me.x), tileOf(this.me.y)];
    let yard = 0, kept = 0, taken = 0, rough = 0;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const tx = mx + dx, ty = my + dy;
      if (!this.inWorld(tx, ty) || !this.tileInReach(tx, ty, F.SAFE_REACH - 4)) continue;
      if (f.tile(tx, ty)) { taken++; continue; }
      if (!world.walkable(tileCenter(tx), tileCenter(ty))) { rough++; continue; }
      if (this.keptClear(tx, ty)) { const x = tileCenter(tx), y = tileCenter(ty); if (world.MARKETS.some((m) => Math.hypot(m.x - x, m.y - y) < 70)) yard++; else kept++; }
    }
    if (yard) return 'holdYard';
    if (kept) return 'holdKept';
    return taken ? 'holdPlanted' : 'holdRough';
  }

  // F or the action button goes down: one action now (with a message when it cannot be done), and a hold that repeats later.
  pressAct() {
    const done = this.actAheadOnce();
    this.hold = { at: this.now, last: this.now, tool: this.tool, seed: this.tool === TOOL.SEEDS ? this.seedCrop : 0, tile: null, stopped: false, act: true, missAt: 0 };
    return done;
  }
  releaseAct() { this.hold = null; }

  // A pointer goes down on a tile within reach: the tool in hand acts on it once; dragging or holding repeats (see runHeld).
  pressTile(tx, ty) {
    this.hold = { at: this.now, last: this.now, tool: this.tool, seed: this.tool === TOOL.SEEDS ? this.seedCrop : 0, tile: [tx, ty], stopped: false };
    this.intent.actTile = [tx, ty];
    const r = this.actOn(tx, ty);
    if (this.hold) this.hold.seed = this.tool === TOOL.SEEDS ? this.seedCrop : 0;
    return r;
  }
  releaseTile() { this.hold = null; this.intent.actTile = null; }

  // The tile ahead for a single press of F or a tap: the same, with a message when it cannot be done.
  actAheadOnce() {
    this.prepareGoalHand();
    if (this.tool === TOOL.SCYTHE) {
      const p = this.pointerAt;
      // the line says to reap a crop that is out of reach and none is in reach: F and the round button walk to it (they only swung at
      // weeds and said "out of reach" before: np18 057, 070, 103-114)
      const g = this.goal;
      if (!(p && this.pickHarvest(p)) && g && g.id === 'harvest' && g.tool === TOOL.SCYTHE && this.goalIsWalk() && !this.pickHarvest(null) && this.walkToGoal()) return true;
      return this.swing(p && this.pickHarvest(p) ? p : null);
    }
    // The line's tile is out of reach and the hand has the line's tool: nothing in reach to water, or a plant goal that leads to the free ground
    // beside my own field (planting on the tile ahead would start a second field): F and the round button walk there, as E does (np18 062:
    // a held can that never reached the crops; np16 055-084: F scattering the field)
    const g = this.goal;
    if (!this.pointerAt && g && g.tool === this.tool && (g.id === 'plant' || g.id === 'water' || g.id === 'help') && this.goalIsWalk()) {
      const own = g.id === 'plant' && this.fieldEdge();
      const [ax, ay] = this.actionTile();
      if ((own || this.aim(this.tool, ax, ay, true).block) && this.walkToGoal()) return true;
    }
    // the can with nothing to water in reach and a crop that wants water a few tiles away: walk to it (np18 062: a hold that never got there)
    if (this.tool === TOOL.CAN && !this.pointerAt) {
      const [ax, ay] = this.actionTile();
      if (this.aim(TOOL.CAN, ax, ay, true).block === 'nothing' && this.walkToCrop(this.field().growing.filter((o) => this.waterable(o)), REACH_NEAR)) return true;
    }
    const [tx, ty] = this.actionTile();
    return this.actOn(tx, ty, { quiet: false, free: !this.pointerAt }) === 'sent';
  }

  // Walk to the nearest of these crops (within `max` units) until it is in reach: the walk of F and the round button for a tool whose
  // tile the line does not name. Returns whether a walk began.
  walkToCrop(list, max) {
    const me = this.me;
    let best = null, bd = max;
    for (const o of list) { const d = Math.hypot(tileCenter(o.tx) - me.x, tileCenter(o.ty) - me.y); if (d < bd) { bd = d; best = o; } }
    if (!best) return false;
    this.pending = null; this.intent.target = null;
    this.goalWalk = { at: this.now, set: null, arrivedAt: 0, id: 'crop', dest: { x: tileCenter(best.tx), y: tileCenter(best.ty), stop: F.SAFE_REACH - 8 } };
    this.followGoal(this.now);
    return true;
  }

  // Space or the Swing button: the scythe comes into the hand and swings.
  // The tile the white box is on when the pointer holds it and a ripe crop is there: Space reaps that one, never its neighbour (np19 055/056:
  // E, then Space reaped the tile beside the box, since Space took the best tile in reach and the box stayed under the parked pointer)
  pointedHarvest() { const p = this.pointerAt; return p && this.pickHarvest(p) ? p : null; }
  pressSwing() { this.selectTool(TOOL.SCYTHE); this.intent.swingTile = null; return this.swing(this.pointedHarvest()); }

  // The phone's round button with the scythe in hand and ripe crops of mine in reach: one press reaps all of them in turn, one swing
  // per cooldown, until none is left in reach, the player moves, or the button is pressed again (np26 024-027: three to five rounds of
  // taps for 6 to 14 tiles, under a camera that moved). Returns whether the press was used (false: the press is F's, as ever).
  pressReap() {
    if (this.reapAll) { this.reapAll = null; return true; }
    if (this.tool !== TOOL.SCYTHE || !this.farm.active || !this.ripeInReach().length) return false;
    this.stopWalk();
    this.reapAll = { at: this.now };
    this.runReap(this.now);
    return true;
  }
  // Each frame while the button's run lasts: the next swing when the scythe is ready, the end when nothing ripe is left in reach.
  runReap(now) {
    if (!this.reapAll) return;
    const it = this.intent;
    if (this.tool !== TOOL.SCYTHE || it.dir[0] || it.dir[1] || it.target || this.goalWalk) { this.reapAll = null; return; }
    if (!this.pickHarvest(null)) {
      this.reapAll = null;
      this.emit('refused', { what: 'harvest', reason: 0, code: 'reapDone', local: true });
      return;
    }
    if (this.swingReady()) this.swing(null);
  }
  // What the round button reads with the scythe in hand: how many ripe crops of mine a press would reap, or null (the plain "Swing").
  reapCount() { return this.tool === TOOL.SCYTHE && this.farm.active && this.me.welcomed ? this.ripeInReach().length : 0; }

  // A click or a tap on a tile with the scythe in hand. The swing cuts only patterns that hold the tile. A growing crop of mine is
  // not swung at: the line says it is not ripe yet. Returns 'unripe', or whether a swing was made.
  swingAt(tx, ty) {
    const t = this.farm.tile(tx, ty);
    if (t && t.owner === this.me.id && t.stage < RIPE && !t.ghost) { this.emit('refused', { what: 'harvest', reason: 0, code: 'notRipe', local: true }); return 'unripe'; }
    this.intent.swingTile = [tx, ty];
    return this.swing([tx, ty]);
  }

  // Any walk by itself (the goal's, the map's, a G walk) ends when the player does something with their hands.
  stopWalk() { this.goalWalk = null; this.pending = null; this.intent.target = null; }

  // ------------------------------------------------------------ markets
  sellable() {
    const f = this.farm;
    if (this.atChurch()) return { shop: 1, value: f.offeringValue(), n: f.count(F.ITEM.RELIC) + f.count(F.ITEM.KEY) };
    if (this.atMarket()) { const weeds = f.count(0), crops = f.produceCount(); return { shop: 0, value: f.bagValue(this.wantState().crop), n: weeds + crops, weeds, crops }; }
    return null;
  }

  // The basket (SELL shop 2): at a market or at the church, all the produce of crops 1..5 for rank points and the castle.
  offerable() {
    if (!this.atMarket() && !this.atChurch()) return null;
    const f = this.farm;
    return { shop: 2, points: f.offerPoints(this.workCrop()), n: f.produceCount(), value: f.produceValue(), double: this.workCrop() && f.produce(this.workCrop()) > 0 ? this.workCrop() : 0 };
  }

  // What `points` (the bag's, at a basket) bring now, as numbers for texts.js bringLine: the rank they reach or the one still ahead, and the castle's next step or work
  brings(points) {
    const inv = this.farm.inv, land = this.restoration(), total = inv.points + points, now = F.rankOf(total);
    const out = { points, rank: null, reached: false, rem: 0, plots: 0, step: false, stepRem: land.toNext, work: !!land.work };
    if (inv.rank < 7) {
      const to = now > inv.rank ? now : inv.rank + 1;
      out.rank = to; out.reached = now > inv.rank; out.rem = Math.max(0, F.RANK_POINTS[to] - total);
      out.plots = inv.plotCap + F.PLOTS_BY_RANK[to] - F.PLOTS_BY_RANK[inv.rank];
    }
    if (land.toNext !== null && land.toNext !== undefined) { out.step = points >= land.toNext; out.stepRem = Math.max(0, land.toNext - points); }
    return out;
  }

  offerAll() {
    const o = this.offerable();
    this.lastSellShop = 2;
    if (!o) { this.emit('refused', { what: 'offer', reason: 0, code: 'noShop', local: true }); return false; }
    if (!o.n) { this.emit('refused', { what: 'offer', reason: 0, code: 'noCrops', local: true }); return false; }
    if (!o.points) { this.emit('refused', { what: 'offer', reason: 0, code: 'tooLittle', local: true }); return false; }
    if (!this.take()) return false;
    this.farm.sell(2);
    return true;
  }

  sellAll() {
    const s = this.sellable();
    if (!s) { this.emit('refused', { what: 'sell', reason: 0, code: 'noShop', local: true }); return false; }
    if (!s.n) { this.emit('refused', s.shop === 1 ? { what: 'offer', reason: 0, code: 'noRelics', local: true } : { what: 'sell', reason: 0, code: 'nothing', local: true }); return false; }
    if (!this.take()) return false;
    this.lastSellShop = s.shop;
    this.farm.sell(s.shop);
    return true;
  }

  // The porter (SELL shop 3, the T key): the produce of crops 1..5 sold where the player stands, for half the base price, never doubled.
  portable() { return { shop: 3, value: this.farm.porterValue(), n: this.farm.produceCount() }; }
  porterSell() {
    const o = this.portable();
    this.lastSellShop = 3;
    if (!o.n) { this.emit('refused', { what: 'porter', reason: 0, code: 'noCrops', local: true }); return false; }
    if (!this.take()) return false;
    this.farm.sell(3);
    return true;
  }

  price(kind, item) {
    const inv = this.farm.inv;
    if (kind === 0) return F.CROPS[item].seed;
    if (kind === 1) return item === 0 ? F.nextScythe(inv) : F.nextCan(inv);
    return F.tilePrice(this.boughtPlots() + 1);
  }

  // What `count` of a thing costs: the same price each, except plots, whose price rises with each one bought.
  cost(kind, item, count = 1) {
    if (kind !== 2) { const p = this.price(kind, item); return p === null ? null : p * count; }
    let c = 0;
    for (let i = 1; i <= count; i++) c += F.tilePrice(this.boughtPlots() + i);
    return c;
  }

  buy(kind, item, count = 1) {
    const inv = this.farm.inv;
    if (!this.atMarket()) { this.emit('refused', { what: 'buy', reason: 0, code: 'noShop', local: true }); return false; }
    const price = this.price(kind, item);
    if (price === null) { this.emit('refused', { what: 'buy', reason: 0, code: 'maxed', local: true }); return false; }
    if (kind === 2 && this.boughtPlots() + count > F.MAX_BOUGHT) { this.emit('refused', { what: 'buy', reason: 0, code: 'maxed', local: true }); return false; }
    const cost = this.cost(kind, item, count);
    if (inv.coins < cost) { this.emit('refused', { what: 'buy', reason: 0, code: 'noCoins', local: true, kind, item, count, cost, coins: inv.coins }); return false; }
    if (!this.take()) return false;
    this.farm.buy(kind, item, count);
    // a bought plot counts at once, so that the next seed is not refused for a cap the server has already raised (its INV confirms)
    if (kind === 2) { inv.plotCap += count; this.plotBuy = (this.plotBuy || 0) + count; }
    this.emit('bought', { kind, item, count, level: kind === 1 ? (item === 0 ? inv.scythe : inv.can) + 1 : 0, cap: kind === 2 ? inv.plotCap : 0, used: inv.plotUsed });
    return true;
  }

  // ------------------------------------------------------------ the goal
  // A free tile in reach to plant on: next to my own crops (so that a field grows as a block), the one in front when there is
  // nothing to be next to, else the nearest.
  suggestPlantTile() {
    const me = this.me, f = this.farm;
    const [ax, ay] = this.tileAhead(), [mx, my] = [tileOf(me.x), tileOf(me.y)];
    const ok = (tx, ty) => this.inWorld(tx, ty) && this.tileInReach(tx, ty, F.SAFE_REACH - 4) && !f.tile(tx, ty) && world.walkable(tileCenter(tx), tileCenter(ty)) && !this.keptClear(tx, ty);
    // a field grows as a block (the 3 by 3 tools need that): the free tile with the most of my own crops around it wins, the one ahead
    // breaking ties; with none of my crops about it is the tile ahead
    const mine = (tx, ty) => { const n = f.tile(tx, ty); return n && n.owner === me.id ? 1 : 0; };
    let best = null;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const tx = mx + dx, ty = my + dy;
      if (!ok(tx, ty) || (tx === mx && ty === my && !(tx === ax && ty === ay))) continue;
      let adj = 0;
      for (const [nx, ny] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) adj += 3 * mine(tx + nx, ty + ny);
      for (const [nx, ny] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) adj += mine(tx + nx, ty + ny);
      const score = adj - 0.5 * Math.hypot(tx - ax, ty - ay) + (this.isFieldGap(tx, ty) ? 1000 : 0);   // the field I had is filled first
      if (!best || score > best.score) best = { tx, ty, score };
    }
    return best ? { tx: best.tx, ty: best.ty, x: tileCenter(best.tx), y: tileCenter(best.ty) } : null;
  }

  // Plots the server counts that the screen does not show, once that has held for UNSEEN_MS (a reaping or a planting in flight shows the same gap for a moment).
  unseenPlots(gap, now) {
    if (gap <= 0) { this.unseenAt = null; return 0; }
    if (this.unseenAt === null || this.unseenAt === undefined) this.unseenAt = now;
    return now - this.unseenAt >= UNSEEN_MS ? gap : 0;
  }

  // "Your field" is the biggest block of what I have planted: my crops in sight, my crops out of sight (this.away, with their ripeness
  // from the time they were last seen) and the remembered bare tiles (fieldGaps), linked when they lie within FIELD_LINK tiles of one
  // another. A block scores 3 for a ripe crop, 2 for a growing one and a quarter for bare ground, and the one the field was at already
  // gets 4 more, so that the mark does not flip between two blocks of nearly the same size (np33 076-080: a walk back led to 5 new
  // tiles by a market while 21 ripe crops stood 2,000 paces away). Returns { x, y } (the middle of the block's crops), or null.
  fieldBlocks(fld) {
    const tick = this.tickNow(), pts = new Map();
    for (const o of fld.mine) pts.set(o.k, { tx: o.tx, ty: o.ty, w: o.t.stage >= RIPE ? 3 : 2, crop: true });
    for (const [k, o] of this.away) {
      if (pts.has(k) || o.rotAt <= tick) continue;
      pts.set(k, { tx: o.tx, ty: o.ty, w: o.ripeAt === 0 || tick >= o.ripeAt ? 3 : 2, crop: true });
    }
    for (const o of this.fieldGaps()) if (!pts.has(o.k)) pts.set(o.k, { tx: o.tx, ty: o.ty, w: 0.25, crop: false });
    const list = [...pts.values()], block = new Array(list.length).fill(-1), blocks = [];
    for (let i = 0; i < list.length; i++) {
      if (block[i] >= 0) continue;
      const stack = [i], b = { score: 0, crops: 0, x: 0, y: 0, all: [] };
      block[i] = blocks.length;
      while (stack.length) {
        const a = list[stack.pop()];
        b.score += a.w; b.all.push(a);
        if (a.crop) { b.crops++; b.x += tileCenter(a.tx); b.y += tileCenter(a.ty); }
        for (let j = 0; j < list.length; j++) if (block[j] < 0 && Math.max(Math.abs(list[j].tx - a.tx), Math.abs(list[j].ty - a.ty)) <= FIELD_LINK) { block[j] = blocks.length; stack.push(j); }
      }
      blocks.push(b);
    }
    return blocks;
  }
  homeField(fld) {
    const blocks = this.fieldBlocks(fld), home = this.home;
    let best = null;
    for (const b of blocks) {
      const mx = b.crops ? b.x / b.crops : b.all.reduce((n, a) => n + tileCenter(a.tx), 0) / b.all.length, my = b.crops ? b.y / b.crops : b.all.reduce((n, a) => n + tileCenter(a.ty), 0) / b.all.length;
      const score = b.score + (home && Math.hypot(home.x - mx, home.y - my) < 300 ? 4 : 0);
      if (!best || score > best.score) best = { score, x: mx, y: my };
    }
    if (best) this.home = { x: best.x, y: best.y };
    else if (this.lastPlant && !this.home) this.home = { ...this.lastPlant };
    return this.home || null;
  }

  // The tile the plant goal names. A player who has crops plants beside them: while any of their crops has a free neighbour the goal is
  // that neighbour (in reach: the best of them; out of reach: the nearest, and the goal is a walk). Only a player with no crop on the
  // screen, or a field that is closed on every side, gets ground near them (np16 055-084: E led to "free ground" away from the field).
  plantTile() {
    const edge = this.fieldEdge();
    if (edge) return edge;
    return this.suggestPlantTile() || this.openGround();
  }

  // The free tiles beside my own crops: { tx, ty, x, y, far } for the best one in reach (most of my crops around it, then nearest to the
  // tile ahead), else the nearest one out of reach (far: true), else null.
  fieldEdge() {
    const f = this.farm, me = this.me, mine = this.field().mine;
    const gap = this.gapTile();          // the field I had: its bare tiles first, wherever they are
    if (gap) return gap;
    if (!mine.length) return null;
    const own = (tx, ty) => { const t = f.tile(tx, ty); return t && t.owner === me.id ? 1 : 0; };
    const [ax, ay] = this.tileAhead(), seen = new Set();
    let best = null;
    for (const o of mine) {
      for (const [nx, ny] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const tx = o.tx + nx, ty = o.ty + ny, k = key(tx, ty);
        if (seen.has(k)) continue;
        seen.add(k);
        if (!this.inWorld(tx, ty) || f.tile(tx, ty) || this.keptClear(tx, ty) || !world.walkable(tileCenter(tx), tileCenter(ty))) continue;
        const d = Math.hypot(tileCenter(tx) - me.x, tileCenter(ty) - me.y), reach = d <= F.SAFE_REACH - 4;
        let adj = 0;
        for (const [qx, qy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) adj += 3 * own(tx + qx, ty + qy);
        for (const [qx, qy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) adj += own(tx + qx, ty + qy);
        const score = reach ? 10000 + adj * 10 - Math.hypot(tx - ax, ty - ay) : -d;
        if (!best || score > best.score) best = { tx, ty, score, reach, d };
      }
    }
    return best ? { tx: best.tx, ty: best.ty, x: tileCenter(best.tx), y: tileCenter(best.ty), ...(best.d > F.SAFE_REACH ? { far: true } : {}) } : null;
  }

  // The nearest tile that can take a seed when none is in reach (the ground around a stall is kept clear): the goal walks there.
  // Nothing within 9 tiles (the world's edge, water, a wall of buildings): the ground nearest the player's own field or, failing that, the nearest market.
  openGround() {
    // the field grows where it is: ground beside my crops, when they are within a short walk
    if (this.home && Math.hypot(this.home.x - this.me.x, this.home.y - this.me.y) < 300) { const g = this.groundNear(this.home.x, this.home.y, 6); if (g) return g; }
    const near = this.groundNear(this.me.x, this.me.y, 9);
    if (near) return near;
    const m = this.nearestMarket(), anchors = this.home ? [this.home, m] : [m];
    for (const a of anchors) { const g = this.groundNear(a.x, a.y, 20); if (g) return g; }
    return null;
  }

  groundNear(px, py, maxR) {
    const f = this.farm, [mx, my] = [tileOf(px), tileOf(py)];
    let best = null;
    for (let r = 1; r <= maxR && !best; r++) {
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const tx = mx + dx, ty = my + dy;
        if (!this.inWorld(tx, ty) || f.tile(tx, ty) || this.keptClear(tx, ty) || !world.walkable(tileCenter(tx), tileCenter(ty))) continue;
        const d = Math.hypot(dx, dy);
        if (!best || d < best.d) best = { tx, ty, d };
      }
    }
    return best ? { tx: best.tx, ty: best.ty, x: tileCenter(best.tx), y: tileCenter(best.ty), far: true } : null;
  }

  // A goal that has not moved anything for STALL_MS (no coin, point, plant, water, harvest or sale, no walking) gives way to the next one for a while,
  // whatever the reason: the player must never be told the same thing for minutes with nothing happening.
  snubbedGoals(now) {
    const g = this.goal, inv = this.farm.inv, st = this.stats, me = this.me;
    if (g && !STALL_EXEMPT.has(g.id)) {
      const sig = [inv.coins, inv.points, st.harvests, st.plants, st.waters, st.sales, st.helps, st.offered, Math.round(me.x / 120), Math.round(me.y / 120)].join('|');
      const gk = g.id + ':' + g.variant;
      if (this.stallKey !== gk || this.stallSig !== sig) { this.stallKey = gk; this.stallSig = sig; this.stallAt = now; }
      else if (now - this.stallAt > STALL_MS) { this.snub.set(g.id, now + SNUB_MS); this.stallAt = now; this.emit('stalled', { goal: g }); }
    }
    const out = [];
    for (const [id, until] of this.snub) { if (until > now) out.push(id); else this.snub.delete(id); }
    return out;
  }

  // What goals.js needs, as plain numbers.
  goalInput(now = this.now) {
    const f = this.farm, inv = f.inv, me = this.me, fld = this.field(), b = this.blessingState(), want = this.wantState();
    const near = (list) => { let best = null, bd = Infinity; for (const o of list) { const d = Math.hypot(tileCenter(o.tx) - me.x, tileCenter(o.ty) - me.y); if (d < bd) { bd = d; best = o; } } return best && { tx: best.tx, ty: best.ty, x: tileCenter(best.tx), y: tileCenter(best.ty), d: bd, t: best.t }; };
    const dry = fld.growing.filter((o) => this.waterable(o)), tick = this.tickNow(now);
    // grace ripens any growing crop, so it goes on the best crop that grows (the nearest of them)
    const bestGrowing = fld.growing.reduce((m, o) => Math.max(m, o.t.crop), 0);
    // a crop the server called not ripe is no goal for a while (the goal would point at it while a swing does nothing)
    const ripe = fld.ripe.filter((o) => !(this.doubted.get(o.k) > now));
    let nextRipe = null;
    for (const o of fld.growing) if (o.t.stage === 2 && (!nextRipe || o.t.next < nextRipe.t.next)) nextRipe = o;
    if (!nextRipe) for (const o of fld.growing) if (!nextRipe || o.t.next < nextRipe.t.next) nextRipe = o;
    const market = this.stickyMarket(), church = this.church(), sell = this.sellMarket();
    // a neighbour's growing crop that I can still water (for the seed and the points it gives)
    let neighbour = null;
    if (f.active) {
      const cand = [];
      for (const [k, t] of f.tiles) {
        if (t.owner === me.id || t.owner === 0 || t.crop === 0 || t.stage >= RIPE || t.ghost || this.myWaters.get(k) === t.stage) continue;
        const [tx, ty] = k.split(',').map(Number);
        if (Math.hypot(tileCenter(tx) - me.x, tileCenter(ty) - me.y) < 300) cand.push({ tx, ty, t });
      }
      neighbour = near(cand);
    }
    const seedsTotal = [1, 2, 3, 4, 5].reduce((a, c) => a + f.seeds(c), 0);
    const bestSeed = (this.seedChosen && f.seeds(this.seedCrop) > 0) ? this.seedCrop : [5, 4, 3, 2, 1].find((c) => f.seeds(c) > 0) || 0;
    const freePlots = Math.max(0, inv.plotCap - inv.plotUsed);
    const scythe = F.nextScythe(inv), can = F.nextCan(inv);
    const upgrades = [];
    if (scythe !== null) upgrades.push({ kind: 'scythe', price: scythe });
    if (can !== null) upgrades.push({ kind: 'can', price: can });
    upgrades.sort((a, c) => a.price - c.price);
    return {
      active: f.active, welcomed: me.welcomed, now, tool: this.tool,
      me: { x: me.x, y: me.y },
      experienced: !!this.veteran,
      rank: inv.rank, points: inv.points, pointsNext: inv.pointsNext, coins: inv.coins,
      grace: inv.grace, graceCap: f.graceCap(), canLevel: inv.can,
      plots: { cap: inv.plotCap, used: inv.plotUsed, free: freePlots },
      bag: { weeds: f.count(0), produce: [1, 2, 3, 4, 5].map((c) => f.produce(c)), seeds: [1, 2, 3, 4, 5].map((c) => f.seeds(c)), seedsTotal, bestSeed, relic: f.count(F.ITEM.RELIC), key: f.count(F.ITEM.KEY), value: f.bagValue(sell.want), crops: f.produceCount(), hasOffering: f.hasOffering(), offerPoints: this.offerPoints(), wantedHeld: sell.held },
      field: { growing: fld.growing.length, byCrop: [1, 2, 3, 4, 5].map((c) => fld.growing.filter((o) => o.t.crop === c).length), ripe: ripe.length, rotting: ripe.filter((o) => (o.t.flags & FLAG.ROTTING) || (o.t.next > 0 && o.t.next - tick <= F.ROT_SECS * 5)).length, rotFar: this.rotFar(tick), dry: dry.length, ripeNear: near(ripe), dryNear: near(dry), graceNear: near(fld.growing.filter((o) => o.t.crop === bestGrowing)), growingNear: near(fld.growing), nextRipe: nextRipe && { crop: nextRipe.t.crop, tx: nextRipe.tx, ty: nextRipe.ty, x: tileCenter(nextRipe.tx), y: tileCenter(nextRipe.ty), secs: this.secsUntil(nextRipe.t, now) + (nextRipe.t.stage < 2 ? (2 - nextRipe.t.stage) * F.CROPS[nextRipe.t.crop].stage : 0) } },
      // where my crops are, kept when they leave the screen's reach (the server counts them in plotUsed, the client no longer sees them)
      home: this.homeField(fld), unseen: this.unseenPlots(inv.plotUsed - fld.mine.length, now),
      freeTile: this.plantTile(),
      snub: this.snubbedGoals(now),
      keep: this.walkKeep ? { id: this.walkKeep.id, variant: this.walkKeep.variant } : null,
      queen: this.queenInput(now),
      sellWalking: !!(this.goalWalk && this.goalWalk.id === 'sell'),
      neighbour,
      want: { crop: want.crop, secsLeft: want.secsLeft },
      plan: this.wantPlanInput(),
      porterTold: !!this.porterTold || this.stats.porters > 0,
      market: { x: market.x, y: market.y, d: market.d, here: market.d <= F.SAFE_SHOP_REACH },
      // where a sale is best made (the nearest market, or a farther one that wants the bag's best crop), and what a porter would pay
      sell: { i: sell.i, x: sell.x, y: sell.y, d: sell.d, here: sell.d <= F.SAFE_SHOP_REACH, want: sell.want, held: sell.held, chosen: sell.chosen },
      porter: { value: f.porterValue(), n: f.produceCount() },
      church: { x: church.x, y: church.y, d: church.d, here: church.d <= F.SAFE_SHOP_REACH },
      blessing: b.known ? { x: b.x, y: b.y, r: b.r, edge: b.edge, inside: b.inside, secsLeft: b.secsLeft, go: b.go } : null,
      upgrades,
      restoration: this.restoration(),
      work: this.restoration().work,
      stats: { ...this.stats },
    };
  }

  // Hold a shown walk goal against another walk goal for GOAL_HOLD_MS, while the player has done nothing with their hands and is not there yet.
  holdWalkGoal(was, g, now) {
    const walky = (o) => !!o && !!o.target && WALK_GOALS.has(o.id);
    const same = (a, b) => a.id === b.id && a.variant === b.variant && Math.hypot(a.target.x - b.target.x, a.target.y - b.target.y) < 1;
    const st = this.stats, inv = this.farm.inv;
    const sig = [inv.coins, st.harvests, st.plants, st.waters, st.sales, st.helps, st.offered].join('|');
    if (!walky(g)) { this.walkGoal = null; return g; }
    const w = this.walkGoal;
    if (w && walky(was) && !same(g, was) && now - w.at < GOAL_HOLD_MS && sig === w.sig && Math.hypot(was.target.x - this.me.x, was.target.y - this.me.y) > (was.arrive || 40)) return was;
    if (!w || !was || !same(g, was)) this.walkGoal = { at: now, sig };
    return g;
  }

  // The goal a walk started for (E, a tap on the line, G) is kept by pickGoal while the walk goes on and for KEEP_AFTER_MS after it, until the
  // player has done something with it (a sale, a plant, a watering...), left it (keys, the map, another walk) or it is no longer possible.
  updateWalkKeep(now) {
    const k = this.walkKeep;
    if (!k) return;
    const st = this.stats, inv = this.farm.inv;
    const sig = [inv.coins, st.harvests, st.plants, st.waters, st.sales, st.helps, st.offered].join('|');
    const w = this.goalWalk;
    if (sig !== k.sig) { this.walkKeep = null; return; }
    if (w) { if (w.id === 'crop') this.walkKeep = null; else k.endAt = 0; return; }
    if (!k.endAt) k.endAt = now;
    const far = Math.hypot(k.target.x - this.me.x, k.target.y - this.me.y) > k.arrive + 40;
    if (far || now - k.endAt > KEEP_AFTER_MS) this.walkKeep = null;
  }

  refreshGoal(now) {
    this.goalAt = now;
    if (!this.farm.active) return;
    this.updateWalkKeep(now);
    const input = this.goalInput(now);
    let g = pickGoal(input);
    const k = this.walkKeep;
    if (k && g.id !== k.id && !keepPossible(input, k.id)) { this.walkKeep = null; this.emit('goalDropped', { id: k.id }); }
    const was = this.goal;
    g = this.holdWalkGoal(was, g, now);
    const changed = !(was && was.id === g.id && was.variant === g.variant);
    this.goal = g;
    if (changed) { this.goalSince = now; this.emit('goal', { goal: g, was }); }
    // The goal never moves the hand: only keys, clicks, Space and F do (F: prepareGoalHand). What changes it is the bag: a kind that ran
    // out, or a higher one that came, unless the player picked the kind in hand. Not while F, the button or a pointer is still down: the hold
    // that planted the spent kind stops there (holdSeedGone), and the hand stays on it until it is let go, so that a held F never shows or
    // plants another kind (np28 050)
    if (this.tool === TOOL.SEEDS && !this.hold) this.takeBestSeed();
  }

  // Walk to the church (the castle line): the place where relics are offered.
  walkToChurch() {
    const c = this.church(), me = this.me;
    if (c.d <= 60) return false;
    this.pending = null; this.goalWalk = null;
    const k = (c.d - 56) / c.d;
    this.intent.target = { x: me.x + (c.x - me.x) * k, y: me.y + (c.y - me.y) * k };
    return true;
  }

  // My ripe crops within sight of the player (the screen of a phone), not counting the ones the server called not ripe.
  ripeInSight(r = RIPE_SIGHT) {
    const me = this.me;
    return this.field().ripe.filter((o) => !(this.doubted.get(o.k) > this.now) && Math.hypot(tileCenter(o.tx) - me.x, tileCenter(o.ty) - me.y) <= r).length;
  }

  // A click or tap on the castle line: the church for a relic or a key (the only place that takes them), the nearest market's basket for
  // crops worth a point or more, nowhere for an empty bag. Returns { kind: 'church' | 'market' | 'here' | 'reap' | 'none', i }.
  castleClick() {
    const f = this.farm, me = this.me;
    // ripe crops in sight are reaped first: a long walk with them waiting would only let them rot
    if ((f.hasOffering() || this.offerPoints() >= 1) && this.ripeInSight() > 0) {
      if (this.goal && this.goal.id === 'harvest') this.walkToGoal();
      return { kind: 'reap' };
    }
    if (f.hasOffering()) return this.walkToChurch() ? { kind: 'church' } : { kind: 'here' };
    if (this.offerPoints() >= 1) {
      const m = this.nearestMarket();
      if (m.d <= F.SAFE_SHOP_REACH || this.atChurch()) return { kind: 'here' };
      this.pending = null; this.goalWalk = null;
      const k = (m.d - F.SAFE_SHOP_REACH * 0.6) / m.d;
      this.intent.target = { x: me.x + (m.x - me.x) * k, y: me.y + (m.y - me.y) * k };
      return { kind: 'market', i: m.i };
    }
    return { kind: 'none' };
  }

  // Queen Anastasia, as the goal line needs her: { x, y, key } from her arrival (ui/visitors.js sets queenAt and queenHold) for QUEEN_HOLD_MS,
  // and for as long as a walk to her goes on; null once the player is within her slip's reach, or the hold is over.
  queenInput(now = this.now) {
    const h = this.queenHold, q = this.queenAt;
    if (!h || !q) return null;
    const me = this.me;
    if (Math.hypot(q.x - me.x, q.y - me.y) <= QUEEN_NEAR) { this.queenHold = null; return null; }
    if (now > h.until && !(this.goalWalk && this.goalWalk.id === 'queen')) { this.queenHold = null; return null; }
    return { x: q.x, y: q.y, key: h.key };
  }
  // A click on her edge pointer: the same walk as E on her goal line, ending within her slip's reach; her pointer stays until it ends.
  walkToQueen() {
    const q = this.queenAt, me = this.me;
    if (!q || Math.hypot(q.x - me.x, q.y - me.y) <= QUEEN_NEAR) return false;
    this.pending = null; this.intent.target = null;
    this.goalWalk = { at: this.now, set: null, arrivedAt: 0, id: 'queen', dest: { x: q.x, y: q.y, stop: 120 } };
    this.walkKeep = null;
    this.followGoal(this.now);
    return true;
  }

  // Walk towards the goal's place (the E key, a tap on the goal): to the place the line names when the walk starts, or within reach of a
  // tile. The walk keeps that destination: the line may change on the way (a crop in sight, another market, "plant here") and the walk
  // still ends where it was bound for (np14 096: "Walk back to your field" ended at a market). Only a keypress, the stick, the map, another
  // walk or a hand's action ends it earlier. The one exception is the Blessing, which moves: a walk to it goes to where it is now.
  walkToGoal() {
    const g = this.goal, me = this.me;
    if (!g || !g.target) return false;
    this.pending = null;
    if (this.goalTile() ? this.goalTile().reach : Math.hypot(g.target.x - me.x, g.target.y - me.y) <= (g.arrive || 40)) {
      // the goal's tile is already in reach, so E has no walk to make: it takes the tool the line asks for (np16 088: "Plant here" at a
      // market, E pressed for 18 s with the scythe in hand and nothing happened)
      const take = this.goalTile() ? this.goalToolToTake() : null;
      if (take === null) return false;
      this.selectTool(take, 'goal'); this.prepareGoalHand();
      return true;
    }
    this.intent.target = null;
    // A walk back to the field goes to the field itself (the line changes when the first crops come into sight, to "plant here", which
    // is wherever the player stands) and ends within HOME_STOP of the field's middle.
    const dest = g.id === 'home' && this.home ? { x: this.home.x, y: this.home.y, stop: HOME_STOP } : { x: g.target.x, y: g.target.y, stop: this.goalStop(g) };
    this.goalWalk = { at: this.now, set: null, arrivedAt: 0, id: g.id, dest };
    const st = this.stats, inv = this.farm.inv;
    this.walkKeep = KEEP_GOALS.includes(g.id) ? { id: g.id, variant: g.variant, target: { ...g.target }, arrive: g.arrive || 40, endAt: 0, sig: [inv.coins, st.harvests, st.plants, st.waters, st.sales, st.helps, st.offered].join('|') } : null;
    this.followGoal(this.now);
    return true;
  }

  // E, and a tap on the goal line or its pointer: the walk, or one line that says why there is none (np33 077: E did nothing for 39 s)
  pressGoalWalk() {
    if (this.walkToGoal()) return true;
    this.emit('refused', { what: 'walk', reason: 0, code: 'noWalk', local: true, goal: this.goal, take: this.goalToolToTake() });
    return false;
  }

  followGoal(now) {
    const w = this.goalWalk, it = this.intent, me = this.me;
    if (!w) return;
    // keys, the map or another walk took over
    if (it.dir[0] || it.dir[1] || (it.target && it.target !== w.set) || now - w.at > MAX_PENDING_MS) { this.goalWalk = null; return; }
    const g = this.goal;
    if (w.id === 'blessing' && g && g.id === 'blessing' && g.target) w.dest = { x: g.target.x, y: g.target.y, stop: g.arrive || 40 };
    const t = w.dest, d = Math.hypot(t.x - me.x, t.y - me.y), stop = t.stop;
    if (d <= stop) {
      if (w.then) {     // a tap's walk has arrived: reap or water the tile that was tapped
        const th = w.then; w.then = null;
        if (this.tileInReach(th.tx, th.ty)) {
          this.selectTool(th.tool, 'tap');
          if (th.tool === TOOL.SCYTHE) this.swingAt(th.tx, th.ty); else this.actOn(th.tx, th.ty, { quiet: false });
        }
        return;
      }
      // the line moved to a crop or a tile out of reach while the walk went (a walk to the field's middle ends 2 to 3 tiles from the
      // nearest ripe crop): the walk goes on to it, up to twice, so that it ends where the next action can act (np17 087)
      const gt = this.goalTile();
      if (g && gt && !gt.reach && w.id !== 'queen' && (w.chain || 0) < 2 && Math.hypot(g.target.x - me.x, g.target.y - me.y) <= CHAIN_MAX) {
        w.dest = { x: g.target.x, y: g.target.y, stop: this.goalStop(g) }; w.id = g.id; w.chain = (w.chain || 0) + 1; w.arrivedAt = 0;
        this.followGoal(now); return;
      }
      it.target = null; w.set = null;
      if (!w.arrivedAt) w.arrivedAt = now;
      else if (now - w.arrivedAt > 700) this.goalWalk = null;     // kept a moment so that what waits for an arrival (the slip) sees where it ended
      return;
    }
    w.arrivedAt = 0;
    const k = (d - stop + 4) / d;
    w.set = it.target = { x: me.x + (t.x - me.x) * k, y: me.y + (t.y - me.y) * k };
  }

  // A walk to a point of the map (the minimap): to the marker it is on when it is on one, else to the point itself.
  // Returns what it walks to: { kind: 'field' | 'market' | 'church' | 'blessing' | 'point', i }.
  walkToMap(x, y, snap) {
    this.pending = null; this.goalWalk = null;
    const me = this.me, sn = snap && this.mapMarker(x, y, snap);
    if (!sn) { this.intent.target = { x, y }; return { kind: 'point' }; }
    const d = Math.hypot(sn.x - me.x, sn.y - me.y);
    if (d <= sn.stop) { this.intent.target = null; return { kind: sn.kind, i: sn.i }; }
    const k = (d - sn.stop * 0.8) / d;
    this.intent.target = { x: me.x + (sn.x - me.x) * k, y: me.y + (sn.y - me.y) * k };
    return { kind: sn.kind, i: sn.i };
  }
  // The place the map shows within `radius` world units of (x, y): my field, the markets, the church, the Blessing. { x, y, stop, kind, i }
  mapMarker(x, y, radius) {
    const list = [];
    if (this.home) list.push({ x: this.home.x, y: this.home.y, stop: 40, kind: 'field' });
    MARKETS.forEach((m, i) => list.push({ x: m.x, y: m.y, stop: 56, kind: 'market', i }));
    list.push({ x: CHURCH.x, y: CHURCH.y, stop: 56, kind: 'church' });
    if (this.queenAt) list.push({ x: this.queenAt.x, y: this.queenAt.y, stop: 60, kind: 'queen' });   // the crown on the map (set by ui/visitors.js)
    const b = this.blessing;
    if (b.known) list.push({ x: b.x, y: b.y, stop: b.r * 0.5, kind: 'blessing' });
    let best = null, bd = radius;
    for (const o of list) { const d = Math.hypot(o.x - x, o.y - y); if (d <= bd) { bd = d; best = o; } }
    return best;
  }
}

// The tier of a swing's item, from the core's six outcomes (weeds, seeds 1-2, seeds 3-4, seed 5, relic, key)
export function tierOf(item) {
  if (item === 0) return 0;
  if (item === 17 || item === 18) return 1;
  if (item === 19 || item === 20) return 2;
  if (item === 21) return 3;
  if (item === F.ITEM.RELIC) return 4;
  if (item === F.ITEM.KEY) return 5;
  return 0;
}

export function reasonCode(reason) {
  return { 32: 'far', 33: 'notYours', 35: 'taken', 36: 'noItem', 37: 'notRipe', 38: 'nothing', 39: 'plotCap', 40: 'noShop', 41: 'noCoins', 42: 'nothing', 43: 'rate' }[reason] || 'other';
}

export { RIPE };
