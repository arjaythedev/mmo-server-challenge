// The current goal: exactly one at any time, picked from the state (game.goalInput()) and nothing else.
// A goal is plain data: { id, variant, target: {x, y} | null, arrive, tool, seed, progress: {have, need} | null, params }.
//   id        what to do (texts.js has the words for every id)
//   variant   a second wording of the same goal ('rotting', 'want', 'grace', 'here' ...), or ''
//   target    where it happens in the world (null: where the player stands)
//   arrive    how close the player needs to be, to stop walking to it
//   tool      the tool to have in hand (0 scythe, 1 seeds, 2 can) or null
//   progress  how far along, when there is a number for it
// The order below is the order of priority: the first rule that holds is the goal. For a first-time player it reads
// swing, plant, water, plant more, wait for the crop (swinging), harvest, sell, buy seeds: never two at once.

import { wantPlan, growSecs, PLAN_MAX_GROWING } from './wants.js';

const TOOL = { SCYTHE: 0, SEEDS: 1, CAN: 2 };
const MIN_SELL_VALUE = 12;          // coins in the bag before the market is worth the walk
const BLESSING_MAX_WALK = 1500;     // units: farther than this the Blessing is not a goal
const HAMLET_FIELD_REACH = 250;     // units from the stall: farther than this the first field is not "beside the hamlet"
const SELL_FIRST_VALUE = 40;        // coins in the bag that come before planting more
const HOME_ARRIVE = 250;            // units from the remembered field at which it is on screen again
const RELIC_MAX_WALK = 1500;        // units: a lone relic farther than this is carried until the player passes the church
const PLANT_REACH = 77;             // the client's reach: a free tile farther than this is walked to first
const OFFER_NUDGE = 3;              // rank points a bag must hold before a first offering is suggested
const PORTER_FAR_SECS = 20;         // a market this many seconds of walking away (100 paces a second): the goal line offers a porter as well
const SELL_WAIT_MAX = 20;           // seconds: a crop that ripens within the walk to a market, and within this, is waited for before the walk starts
const QUEEN_ARRIVE = 120;           // units: a walk to the queen ends this close, inside her slip's 150 (visitors.js QUEEN_NEAR)
const PLANT_TARGET = 6;             // crops a player is nudged to keep growing

// The basket (the market's, or the church's): suggested after the first sale, once a bag is worth a few points to a player who has
// never offered, and after that only when the bag would finish the castle's next step. Otherwise null: the bag is sold.
function offerGoal(s, open) {
  const st = s.stats, bag = s.bag, r = s.restoration;
  const pts = bag.offerPoints || 0;
  if (st.sales === 0 || !open('offer') || pts < 1) return null;
  const toNext = r.to === null ? Infinity : r.to - r.offered;
  const first = st.cropOffers === 0 && pts >= OFFER_NUDGE;
  const finish = (st.cropOffers || 0) > 0 && pts >= toNext;
  if (!first && !finish) return null;
  // crops go to the nearest market's basket (the church takes them too, but only a relic or a key is worth that walk)
  const here = s.market.here || s.church.here, place = s.church.here && !s.market.here ? s.church : s.market;
  const wc = s.work ? s.work.crop : 0;
  return goal('offer', { variant: finish ? 'finish' : 'first', target: at(place), arrive: 60, params: { points: pts, here, toNext, double: wc && bag.produce[wc - 1] > 0 ? wc : 0 } });
}

// A sale is put off while a crop of mine ripens before the player could be at the market, and within SELL_WAIT_MAX: the goal says to
// wait (swing, water, plant) and the reaping goes with the same walk (np18 016: a walk to sell pulled a phone player off a field about to
// ripen). A walk to sell that is already under way is never called back (s.sellWalking), and a market at hand needs no walk.
function ripeBeforeMarket(s, d) {
  const f = s.field.nextRipe, walk = d / 100;
  if (!f || s.sellWalking || walk < 3) return false;
  return f.secs <= Math.min(SELL_WAIT_MAX, walk);
}

const relicGoal = (s, place) => goal('relic', { variant: s.bag.key > 0 ? 'key' : '', target: at(place), arrive: 60, params: { relic: s.bag.relic, key: s.bag.key, here: place.here } });
const goal = (id, o = {}) => ({ id, variant: '', target: null, arrive: 40, tool: null, seed: null, progress: null, params: {}, ...o });
const at = (o) => (o ? { x: o.x, y: o.y } : null);

// The sale goal: at the market that suits the bag (the nearest, or a farther one that wants its best crop: game.sellMarket), with what
// a porter would pay when that market is far, to say it in the same line.
function sellGoal(s, variant) {
  const mk = s.sell || { ...s.market, i: -1, want: s.want.crop, held: s.bag.wantedHeld }, bag = s.bag;
  const far = !mk.here && mk.d / 100 >= PORTER_FAR_SECS && s.porter && s.porter.value >= 1;
  const v = variant !== undefined ? variant : bag.wantedHeld > 0 ? 'want' : mk.here ? 'here' : '';
  return goal('sell', { variant: v, target: at(mk), arrive: 60, params: { value: bag.value, here: mk.here, crop: mk.want, held: bag.wantedHeld, weedsOnly: !bag.crops, market: mk.i, chosen: !!mk.chosen, porter: far ? s.porter.value : 0, say: far && !s.porterTold, dist: mk.d } });
}

// A walk that started for a goal (game.walkKeep: `s.keep` = { id, variant }) keeps that goal on the line until the walk is over and the
// player has had time to act on it (np26 096: a walk to sell arrived at "water a neighbour's Punica"). Whether the goal is still possible,
// from the state; keepGoal builds it again from the state (the walk's own rule, ignoring a snub and any goal that would pre-empt it).
export const KEEP_GOALS = ['sell', 'offer', 'buySeeds', 'upgrade', 'relic', 'help'];
export function keepPossible(s, id) {
  const bag = s.bag;
  if (id === 'sell') return bag.value > 0 || bag.wantedHeld > 0 || bag.hasOffering || bag.offerPoints >= 1;
  if (id === 'offer') return bag.hasOffering || bag.offerPoints >= 1 || bag.value > 0;
  if (id === 'buySeeds') return bag.seedsTotal === 0 && s.coins >= 2 && s.plots.free > 0;
  if (id === 'upgrade') return !!s.upgrades[0] && s.coins >= s.upgrades[0].price;
  if (id === 'relic') return bag.relic > 0 || bag.key > 0;
  if (id === 'home') return !!s.home;
  if (id === 'help') return !!s.neighbour;
  return false;
}
function keepGoal(s, k) {
  if (!keepPossible(s, k.id)) return null;
  const bag = s.bag;
  if (k.id === 'sell' || k.id === 'offer') {
    const og = k.id === 'offer' ? offerGoal(s, () => true) : null;
    if (og) return og;
    if (k.variant === 'first' && !s.market.here) return goal('sell', { variant: 'first', target: at(s.market), arrive: 60, params: { value: bag.value, here: false, crop: s.want.crop, held: bag.wantedHeld, weedsOnly: !bag.crops } });
    return sellGoal(s);
  }
  if (k.id === 'buySeeds') return goal('buySeeds', { target: at(s.market), arrive: 60, params: { crop: affordableCrop(s), here: s.market.here, coins: s.coins } });
  if (k.id === 'upgrade') { const up = s.upgrades[0]; return goal('upgrade', { variant: 'buy', target: at(s.market), arrive: 60, progress: { have: s.coins, need: up.price }, params: { kind: up.kind, price: up.price, here: s.market.here } }); }
  if (k.id === 'relic') return relicGoal(s, s.church);
  if (k.id === 'home') return goal('home', { target: at(s.home), arrive: HOME_ARRIVE * 0.6, tool: null });
  return goal('help', { target: at(s.neighbour), tool: TOOL.CAN, params: { crop: s.neighbour.t.crop } });
}

export function pickGoal(s) {
  if (!s.active || !s.welcomed) return goal('connect');
  // a crop about to rot is still reaped first; anything else waits for the goal the walk was bound for
  if (s.keep && s.field.rotting === 0 && !s.field.rotFar) { const kg = keepGoal(s, s.keep); if (kg) return kg; }
  // Queen Anastasia has come somewhere (game.queenInput: for QUEEN_HOLD_MS after she arrives, or while a walk to her goes on, until the player
  // is within her slip's reach): her arrival is the goal line, so that E and a tap on it walk to her (np31 080, np32 092, np33 058)
  if (s.queen && s.field.rotting === 0 && !s.field.rotFar) return goal('queen', { target: { x: s.queen.x, y: s.queen.y }, arrive: QUEEN_ARRIVE, params: { key: s.queen.key } });
  const st = s.stats, f = s.field, bag = s.bag;
  // a goal that led nowhere for a while (game.snubbedGoals) gives way to the next rule
  const open = (id) => !(s.snub && s.snub.includes(id));
  const tutorial = !s.experienced && st.harvests === 0;
  // The first loop of a newcomer ends at a stall: one crop planted, reaped, and its harvest sold, whatever it is worth. A first
  // sale inside 3 minutes is the target, and a field of six before it only pushes the sale back.
  const firstLoop = !s.experienced && st.sales === 0;

  // 00. the first harvest goes to the nearest market: the only goal until it is sold (a crop that ripens on the way is reaped first)
  if (firstLoop && st.harvests > 0 && bag.value > 0 && f.ripe === 0 && !ripeBeforeMarket(s, s.market.d)) {
    const here = s.market.here;
    return goal('sell', { variant: here ? 'here' : 'first', target: at(s.market), arrive: 60, params: { value: bag.value, here, crop: s.want.crop, held: bag.wantedHeld, weedsOnly: !bag.crops } });
  }

  // 0. inside the Blessing with room in the can: keep swinging (it fills the can and gives rank), unless a crop is about to rot;
  // once the can is full the goal is to go home and use it (rules 1 to 5b)
  const inB = s.blessing && s.blessing.inside && s.grace < s.graceCap && f.rotting === 0 && !f.rotFar;
  if (inB) return goal('blessing', { variant: 'inside', progress: { have: s.grace, need: s.graceCap }, tool: TOOL.SCYTHE, params: { secs: s.blessing.secsLeft } });
  // 1. a crop is ripe (or rotting soon): reaping it is always the best thing to do
  if (f.ripe > 0 && f.ripeNear && open('harvest')) {
    return goal('harvest', { variant: f.rotting > 0 ? 'rotting' : '', target: at(f.ripeNear), tool: TOOL.SCYTHE, params: { n: f.ripe, crop: f.ripeNear.t.crop, rotting: f.rotting }, progress: null });
  }
  // 1b. a ripe crop of mine out of sight is in the last quarter of its time: the goal calls the player back to it
  if (f.rotFar && open('harvest')) {
    return goal('harvest', { variant: 'rotting', target: at(f.rotFar), arrive: HOME_ARRIVE * 0.6, tool: TOOL.SCYTHE, params: { n: 1, crop: f.rotFar.crop, rotting: 1, far: true, secs: f.rotFar.secs } });
  }
  // 2. the first swing
  if (!s.experienced && st.swings < 2) return goal('swing', { tool: TOOL.SCYTHE });
  // 3. a relic or a key goes to the church
  // the church is the middle of the map: a key (150 points) is always worth the walk, a relic (60) when it is near or there are several
  const churchWorth = bag.key > 0 || (bag.relic > 0 && (s.church.d <= RELIC_MAX_WALK || bag.relic >= 3 || s.church.here));
  if (churchWorth && open('relic')) return relicGoal(s, s.church);
  // 4. water: the first time (grace comes after planting, rule 5b)
  if (open('water') && f.dry > 0 && f.dryNear && st.waters === 0 && (tutorial || !s.experienced)) {
    return goal('water', { target: at(f.dryNear), tool: TOOL.CAN, params: { n: f.dry, grace: s.grace } });
  }
  // 4b. a bag worth the walk is sold before more is planted (a player with seeds left would otherwise carry it for ever)
  if (bag.value >= SELL_FIRST_VALUE && open('sell') && !ripeBeforeMarket(s, (s.sell || s.market).d)) {
    const og = offerGoal(s, open);
    if (og) return og;
    return sellGoal(s);
  }
  // 4c. the server counts crops the screen no longer shows: they are out there, so the goal leads back to them
  if (open('home') && s.home && s.unseen > 0 && f.growing + f.ripe === 0 && Math.hypot(s.home.x - s.me.x, s.home.y - s.me.y) > HOME_ARRIVE) {
    return goal('home', { target: at(s.home), arrive: HOME_ARRIVE * 0.6, tool: null });
  }
  // 5. plant: the first crop, then up to a small field
  const planted = f.growing + f.ripe;
  const want = firstLoop ? 1 : Math.min(s.plots.cap, PLANT_TARGET);
  // after the first sale the field goes beside the stall (and the altar the Blessing visits): back to it when the player has drifted off
  if (!s.experienced && st.sales > 0 && st.plants <= 1 && planted === 0 && bag.seedsTotal > 0 && s.market.d > HAMLET_FIELD_REACH) {
    return goal('plant', { variant: 'hamlet', target: at(s.market), arrive: 60, tool: TOOL.SEEDS, seed: bag.bestSeed, params: { crop: bag.bestSeed, seeds: bag.seeds[bag.bestSeed - 1] } });
  }
  if (bag.seedsTotal > 0 && s.plots.free > 0 && planted < want && s.freeTile && open('plant')) {
    // "here" exactly when the tile is in reach (the game's goalTile and F say the same): never a line that says here with E doing nothing
    const away = Math.hypot(s.freeTile.x - s.me.x, s.freeTile.y - s.me.y) > PLANT_REACH;
    const pg = !firstLoop && plantFor(s, away);
    if (pg) return pg;
    return goal('plant', { variant: away ? 'away' : '', target: at(s.freeTile), arrive: 30, tool: TOOL.SEEDS, seed: bag.bestSeed, progress: want > 1 ? { have: planted, need: want } : null, params: { crop: bag.bestSeed, seeds: bag.seeds[bag.bestSeed - 1] } });
  }
  // 5b. grace ripens a crop at once, so it is spent on the best crop that grows, once the field is planted with the best seeds
  if (s.grace >= 5 && f.graceNear) {
    return goal('water', { variant: 'grace', target: at(f.graceNear), tool: TOOL.CAN, progress: { have: s.grace, need: s.graceCap }, params: { n: f.growing, grace: s.grace } });
  }
  // 6. sell what is in the bag (double for the crop the living want)
  const wantedHeld = bag.wantedHeld > 0;
  if (open('sell') && !ripeBeforeMarket(s, (s.sell || s.market).d) && (bag.value >= MIN_SELL_VALUE || wantedHeld || (bag.value > 0 && bag.seedsTotal === 0 && planted === 0))) {
    const og = offerGoal(s, open);
    if (og) return og;
    return sellGoal(s);
  }
  // 7. seeds, when there is nothing growing and none left
  if (bag.seedsTotal === 0 && planted < want && s.coins >= 2 && s.plots.free > 0 && open('buySeeds')) {
    const crop = affordableCrop(s);
    return goal('buySeeds', { target: at(s.market), arrive: 60, params: { crop, here: s.market.here, coins: s.coins } });
  }
  // 7b. nothing in the bag, no coins to buy with, nothing growing: the swing is where seeds come from
  if (bag.seedsTotal === 0 && planted === 0 && s.coins < 2 && bag.value === 0) return goal('swing', { variant: 'seeds', tool: TOOL.SCYTHE });
  // 8. the Blessing: swing in it for grace (fills the can) and rank points
  const b = s.blessing;
  if (b && s.grace < s.graceCap && (st.harvests > 0 || !tutorial)) {
    if (b.inside) return goal('blessing', { variant: 'inside', progress: { have: s.grace, need: s.graceCap }, tool: TOOL.SCYTHE, params: { secs: b.secsLeft } });
    if (b.edge <= BLESSING_MAX_WALK && (b.go !== undefined ? b.go : b.secsLeft - b.edge / 100 >= 15)) return goal('blessing', { target: { x: b.x, y: b.y }, arrive: b.r * 0.7, progress: { have: s.grace, need: s.graceCap }, params: { edge: b.edge, secs: b.secsLeft } });
  }
  // 9. a neighbour's crop that wants water: a seed and rank points for you
  if (s.neighbour && !tutorial && open('help')) return goal('help', { target: at(s.neighbour), tool: TOOL.CAN, params: { crop: s.neighbour.t.crop } });
  // 10. coins for the next upgrade are worth the walk while the crops grow
  const up = s.upgrades[0];
  if (up && s.coins >= up.price) return goal('upgrade', { variant: 'buy', target: at(s.market), arrive: 60, progress: { have: s.coins, need: up.price }, params: { kind: up.kind, price: up.price, here: s.market.here } });
  // 10b. the field is full or about to be, and plots are free: plant for a want that will come (the crops grow anyway, and this pays double)
  if (!firstLoop && bag.seedsTotal > 0 && s.plots.free > 0 && s.freeTile && open('plant')) {
    const pg = plantFor(s, Math.hypot(s.freeTile.x - s.me.x, s.freeTile.y - s.me.y) > PLANT_REACH);
    if (pg) return pg;
  }
  // 11. nothing to do but wait for the crop: swing while it ripens, with the time it takes, whatever the crop
  if (f.growing > 0 && f.nextRipe) {
    return goal('grow', { target: at(f.nextRipe), tool: TOOL.SCYTHE, arrive: 60, params: { secs: Math.ceil(f.nextRipe.secs), crop: f.nextRipe.crop } });
  }
  // 12. the next rank, then the land
  if (s.rank < 7) {
    const from = RANK_FROM[s.rank], to = s.pointsNext;
    return goal('rank', { tool: TOOL.SCYTHE, progress: { have: s.points - from, need: to - from }, params: { rank: s.rank, toGo: Math.max(0, to - s.points), crop: bestPointsCrop(s) } });
  }
  // crops are offered at the nearest market's basket; only a relic or a key is worth the walk to the church; with neither, farm on
  const variant = bag.hasOffering ? 'church' : bag.offerPoints >= 1 ? 'basket' : '';
  return goal('restore', { variant, target: variant === 'church' ? at(s.church) : variant === 'basket' ? at(s.market) : null, arrive: 60, progress: { have: s.restoration.offered - s.restoration.from, need: s.restoration.to === null ? 1 : s.restoration.to - s.restoration.from }, params: { stage: s.restoration.stage, max: s.restoration.max } });
}

// The crop to plant for a coming want (wants.js), from the plan the game worked out, or null
function planFor(s) {
  return s.plan ? wantPlan({ secsLeft: s.plan.secsLeft, seeds: s.bag.seeds, growing: s.field.byCrop, markets: s.plan.markets }) : null;
}
// Once the castle is whole the work in hand asks for a crop (`s.work.crop`), which counts double in a basket: planting it comes before planting
// for a market's want, since one wants the crop for a few minutes and the other for as long as the work lasts. Needs the seeds in the bag and
// fewer than PLAN_MAX_GROWING of that crop growing; the line says when it ripens. Null otherwise (the market's want, if any, is planted for).
function workPlan(s) {
  const w = s.work;
  if (!w || !(s.bag.seeds[w.crop - 1] > 0) || (s.field.byCrop && s.field.byCrop[w.crop - 1] >= PLAN_MAX_GROWING)) return null;
  return { crop: w.crop, work: w };
}
// The goal for a crop to plant for something that is coming: the work's crop, else a market's want
// It keeps its wording only when that crop is the kind that will be planted (`s.bag.bestSeed`: the hand's, F's): otherwise the line is the plain one
function plantFor(s, away) {
  const wk = workPlan(s);
  if (wk && wk.crop === s.bag.bestSeed) return goal('plant', { variant: away ? 'away' : '', target: at(s.freeTile), arrive: 30, tool: TOOL.SEEDS, seed: wk.crop, params: { crop: wk.crop, seeds: s.bag.seeds[wk.crop - 1], ripe: growSecs(wk.crop), workFor: wk.work.landmark } });
  const wp = planFor(s);
  return wp && wp.crop === s.bag.bestSeed ? wantGoal(s, wp, away) : null;
}
function wantGoal(s, wp, away) {
  return goal('plant', { variant: away ? 'away' : '', target: at(s.freeTile), arrive: 30, tool: TOOL.SEEDS, seed: wp.crop, params: { crop: wp.crop, seeds: s.bag.seeds[wp.crop - 1], market: wp.market, from: wp.from, left: wp.until, ripe: wp.ripe, want: true } });
}

const RANK_FROM = [0, 20, 60, 150, 350, 800, 1800, 4000];
const SEED_PRICE = [0, 2, 7, 14, 28, 55];

// The crop to buy seeds of: the wanted one when four of its seeds are affordable, else the best crop four of which are affordable, else the cheapest.
function affordableCrop(s) {
  // the castle whole: the work in hand's crop counts double in a basket, so its seeds are the ones to buy when four are affordable
  if (s.work && s.coins >= SEED_PRICE[s.work.crop] * 4) return s.work.crop;
  const w = s.want.crop;
  if (w && s.coins >= SEED_PRICE[w] * 4) return w;
  for (let c = 5; c >= 1; c--) if (s.coins >= SEED_PRICE[c] * 4) return c;
  return 1;
}

// The crop that gives the most rank points per second of growing that the player has seeds for (or the wanted one).
function bestPointsCrop(s) {
  const secs = [0, 30, 90, 150, 240, 360], pts = [0, 2, 3, 5, 8, 12];
  let best = 1, bv = -1;
  for (let c = 1; c <= 5; c++) { if (s.bag.seeds[c - 1] === 0 && s.coins < SEED_PRICE[c]) continue; const v = pts[c] / secs[c]; if (v > bv) { bv = v; best = c; } }
  return best;
}
