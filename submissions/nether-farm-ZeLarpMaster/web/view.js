// The drawing: the night print. It reads the game and listens to its events; it holds no rule and no text of its own (texts.js).
//
//   init(canvas, game, opts)   once, after the page is ready; subscribes to the game's events (see game.js)
//   frame(game, dt)            every animation frame: move the camera, draw the world, update the interface
//   resize()                   the canvas changed size (call it from window 'resize' too)
//   toWorld(px, py)            canvas pixels -> world units [x, y]
//   toScreen(x, y)             world units -> canvas pixels [px, py]
//   setPointer(px, py)         where the mouse is over the canvas (null: not over it)
//   zoomBy(k)                  multiply the zoom (the wheel)
//   cost()                     { n, p50, p95, max }: milliseconds of script per frame, for the performance checks
//
// The picture is a print made of a few blocks: one dark tone over the whole ground, bare paper for the light (only the Blessing's disc
// is paper on the ground), black ink for everything that stands up, and a few flat pigments that always mean the same thing: madder
// red is the player and the player's plot, a crop in colour can be picked, and the crowd wears the quieter pigments. The art itself is in
// art/; this file is the camera, the order things are drawn in, and the moments of play (the swing, the harvest, the rare find).
import { MARKETS, CHURCH, CASTLE, ALTARS, HOTSPOT_PERIOD, TICK_MS, clamp } from './world.js';
import { TILE, FLAG, RIPE, REACH, FOOTPRINT, TOOL, tileOf, tileCenter, key } from './farm.js';
import * as texts from './texts.js';
import * as hud from './hud.js';
import { N } from './art/ink.js';
import { P_ as People } from './art/people.js';
import { C as Crops } from './art/crops.js';
import { G as Ground } from './art/ground.js';
import { G as Growth } from './art/growth.js';
import { Pr as Props } from './art/props.js';
import * as places from './art/places.js';
import * as blessing from './art/blessing.js';
import * as cuts from './art/cuts.js';
import * as landArt from './art/land.js';
import { drawSays } from './ui/says.js';
import { uiScale } from './ui/scale.js';
import * as visitors from './ui/visitors.js';
import { landPlan, mended, shown, reachOf } from './landplan.js';

let canvas, ctx, game, VW = 0, VH = 0, dpr = 1, zoomK = 1, pointer = null;
const cam = { x: 0, y: 0 };
let lift = 0, liftTo = 0;   // the player stands this many pixels above the middle of the picture (a phone's slip covers the lower half)
const setLift = (px) => { liftTo = px; };
const costs = new Float32Array(300); let costN = 0;
const scale = () => clamp(Math.min(VH / 270, VW / 260), 1.3, 4.2) * zoomK;   // a phone sees about 260 units across

// What is drawn each frame goes into one list and is sorted by y, the way things stand on the ground.
const K = { PERSON: 0, ME: 1, PLANT: 2, CLUMP: 3, PLACE: 4, HAND: 5, VISITOR: 6 };
const TOOLS = ['scythe', 'seeds', 'can'];
const CROP_PIGMENT = ['', 'verd', 'crimson', 'crimson', 'woad', 'paper'];      // the colour of a crop's produce, by crop 1-5
const FULL_PEOPLE = 120;            // the nearest people drawn in all their poses; the others are one still figure
const SWING_MS = 380;               // the swing of other people
// My swing is felt: slow wind-up, a 40 ms stop on the frame that cuts, then the follow-through. Milliseconds of each of the six frames.
const MY_SWING = [100, 90, 70, 80, 70, 110], MY_CUT_AT = 260;
const MY_FRAMES = (() => { let t = 0; return MY_SWING.map((d) => (t += d)); })();

let placeList = [], landList = [], solids = [], pathData = null, hamletsAt = null;
let viewRect = [0, 0, 1, 1];        // the world rectangle drawn last frame: how far the land's ring has to spread
// where nothing is planted: the radii of game.keptClear, so that the ground says what the refusal says
let clearings = [];
// how often each growing crop was watered in its stage (the flag says only "at least once"): tile key -> { stage, n, next }
const wetN = new Map();
const pending = [];                 // cuts waiting for their frame of the swing: { at, x, y, face }
const flying = [];                  // stalks in the air: { x, y, face, t0, seed, blessed }
const seenSwing = new Map();        // other people's last swing that was already turned into a cut
const pops = [], parts = [], floaters = [], rares = [];
const figs = [];                    // what a watering did, rising from its tile: { x, y, t0, text }
let lastLootCell = null, bagTarget = null, idleSince = 0, lastForget = 0;

export function init(cv, g, opts = {}) {
  canvas = cv; ctx = cv.getContext('2d'); game = g;
  const w = places.build(ALTARS, MARKETS, CASTLE, CHURCH);
  placeList = w.list; landList = w.land; pathData = w;
  Ground.setWorld({ seed: 5, paths: w.paths, ponds: w.ponds, hamlets: w.hamlets });
  // where nothing grows: round the things that stand on the ground
  solids = placeList.map((p) => [p.x, p.y, p.kind === 'castle' ? 130 : p.kind === 'church' ? 60 : p.kind === 'stall' ? 34 : p.kind === 'altar' ? 38 : 22]);
  clearings = [...MARKETS.map((m) => [m.x, m.y, 70]), ...ALTARS.map((a) => [a.x, a.y, 75]), [CHURCH.x, CHURCH.y, 105], [CASTLE.x, CASTLE.y, 170]];
  resize();
  // A stage takes at most two waterings and the flag stays up through both; a second watering shows only as a nearer ripening time.
  // The ripening time moves only when someone waters, so a change of it within the same stage is a watering. The tolerance absorbs the
  // small difference between my own guess and the server's answer.
  g.on('tiles', (e) => {
    for (const c of e.changes) {
      const k = key(c.tx, c.ty);
      if (c.freed || !(c.flags & FLAG.WATERED)) { wetN.delete(k); continue; }
      const w = wetN.get(k);
      if (!w || w.stage !== c.stage) wetN.set(k, { stage: c.stage, n: 1, next: c.next });
      else if (Math.abs(c.next - w.next) > 3) { w.n = Math.min(2, w.n + 1); w.next = c.next; }
    }
  });
  g.on('loot', (e) => {
    floaters.push({ x: e.x, y: e.y, tier: e.tier || 0, t0: g.now, text: texts.NOTICE.loot(e) + (e.points ? `  +${e.points}` : '') });
    if (e.tier >= 3) rares.push({ x: g.me.rx, y: g.me.ry, t0: g.now, tier: e.tier });
  });
  g.on('harvest', (e) => { if (lastLootCell) flecks(lastLootCell.x, lastLootCell.y, e.crop, Math.min(10, 3 + (e.count || 1))); });
  g.on('reaped', (e) => { const x = tileCenter(e.tx), y = tileCenter(e.ty); lastLootCell = { x, y }; pops.push({ x, y, crop: e.crop, t0: g.now }); });
  g.on('planted', (e) => burst(tileCenter(e.tx), tileCenter(e.ty), 'ink', 5));
  g.on('watered', (e) => {
    for (const t of e.tiles) {
      burst(tileCenter(t.tx), tileCenter(t.ty), e.grace ? 'ochre' : 'paper', 6);
      if (!e.grace && t.secs > 0) figs.push({ x: tileCenter(t.tx), y: tileCenter(t.ty), t0: g.now, text: texts.NOTICE.waterCut(t.secs) });
      const k = key(t.tx, t.ty), tile = g.farm.tiles.get(k), w = wetN.get(k);
      if (e.grace || !tile) continue;
      if (w && w.stage === tile.stage) { w.n = Math.min(2, w.n + 1); w.next = tile.next; } else wetN.set(k, { stage: tile.stage, n: 1, next: tile.next });
    }
  });
  g.on('ripe', (e) => burst(tileCenter(e.tx), tileCenter(e.ty), 'paper', 6));
  g.on('sold', (e) => visitors.onSold(e, g.now));
  g.on('swing', (e) => pending.push({ at: g.now + MY_CUT_AT, x: e.x, y: e.y, face: e.face }));
  g.on('restored', (e) => {
    burst(CASTLE.x, CASTLE.y - 30, 'paper', e.whole ? 140 : 40);
    landArt.Land.begin(g.restoration(), g.me.rx, g.me.ry, reachOf(g.me.rx, g.me.ry, ...viewRect), g.now);   // the land changes where you stand, outward from you
  });
  if (opts.expose) opts.expose({ toScreen, scale });
  // the fonts are loaded by the page; the figures' names use them as soon as they are there
  setTimeout(() => warm(0), 50);
}

// The 96 looks of the crowd, a few per slice of time, so that the first seconds of a crowd do not stall.
function warm(from) {
  if (from >= 96) return;
  People.warmLooks(Math.min(dpr * scale(), N.KMAX), from, 3);
  setTimeout(() => warm(from + 3), 30);
}

export function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  VW = canvas.clientWidth; VH = canvas.clientHeight;
  canvas.width = Math.round(VW * dpr); canvas.height = Math.round(VH * dpr);
}
export const toWorld = (px, py) => [cam.x + (px - VW / 2) / scale(), cam.y + (py - VH / 2 - lift) / scale()];
export const toScreen = (x, y) => [(x - cam.x) * scale() + VW / 2, (y - cam.y) * scale() + VH / 2 + lift];
export const porterAt = visitors.porterAt;
export const setPointer = (px, py) => { pointer = px === null ? null : [px, py]; };
export const zoomBy = (k) => { zoomK = clamp(zoomK * k, 0.5, 2); };
export function cost() {
  const c = Array.from(costs.slice(0, Math.min(costN, costs.length))).sort((a, b) => a - b);
  return { n: c.length, p50: c[c.length >> 1], p95: c[Math.floor(c.length * 0.95)], max: c[c.length - 1] };
}

let seed = 1;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
function burst(x, y, pig, n) { for (let i = 0; i < n; i++) { const a = rnd() * 6.28, v = 10 + rnd() * 26; parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 14, life: 0.55, pig }); } }
// The produce of a harvested crop flies to the bag: flecks in the crop's colour, in screen pixels, from the tile to the money.
function flecks(x, y, crop, n) {
  const target = bagPoint();
  for (let i = 0; i < n; i++) parts.push({ fly: true, x, y, sx: 0, sy: 0, tx: target[0], ty: target[1], t0: game.now + i * 35, life: 0.6, pig: CROP_PIGMENT[crop] || 'paper', jx: (rnd() - 0.5) * 30 * uiScale(), jy: -rnd() * 30 * uiScale() });
}
function bagPoint() {
  const el = document.getElementById('coins') || document.getElementById('money');
  if (el) { const r = el.getBoundingClientRect(), cr = canvas.getBoundingClientRect(); return [r.left + r.width / 2 - cr.left, r.top + r.height / 2 - cr.top]; }
  return [VW / 2, VH - 30];
}

// ---------------------------------------------------------------- the frame
export function frame(g, dt) {
  const t0 = performance.now();
  game = g;
  const me = g.me, now = g.now, ready = me.welcomed;
  // the camera follows the player; before the player is in, it rests on the castle, for the join screen
  const fx = ready ? me.rx : CASTLE.x + 90, fy = ready ? me.ry : CASTLE.y + 140;
  if (!ready && Math.hypot(cam.x - fx, cam.y - fy) > 400) { cam.x = fx; cam.y = fy; }
  cam.x += (fx - cam.x) * (1 - Math.exp(-dt * 9)); cam.y += (fy - cam.y) * (1 - Math.exp(-dt * 9));
  lift += (liftTo - lift) * (1 - Math.exp(-dt * 7)); if (Math.abs(liftTo - lift) < 0.5) lift = liftTo;
  const s = scale(), m = dpr * s;
  const ex = Math.round(VW * dpr / 2 - cam.x * m), ey = Math.round((VH / 2 + lift) * dpr - cam.y * m);
  const x0 = -ex / m, y0 = -ey / m, x1 = (canvas.width - ex) / m, y1 = (canvas.height - ey) / m;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = N.P.tone; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(m, 0, 0, m, ex, ey); N.beginFrame(ctx); People.newFrame();

  const b = g.blessing, into = (g.tickNow() % HOTSPOT_PERIOD) * TICK_MS / 1000, bt = into, bleft = 60 - into;
  const lit = b.known ? b.r * blessing.radius(bt, bleft) : 0;
  viewRect = [x0, y0, x1, y1];
  landArt.Land.sync(g.restoration(), now);
  visitors.update(g, now);
  Ground.draw(ctx, x0, y0, x1, y1);
  drawClearings(x0, y0, x1, y1);
  if (b.known && b.x + b.r > x0 && b.x - b.r < x1 && b.y + b.r > y0 && b.y - b.r < y1) blessing.begin(ctx, b, bt, bleft);

  drawSoil(x0, y0, x1, y1, now);
  landArt.Land.ring(ctx, now);
  const items = collect(x0, y0, x1, y1, now, b, lit, bt, bleft, ready);
  items.sort((a, c) => a.y - c.y);
  let meOver = false;
  for (const it of items) {
    switch (it.kind) {
      case K.PERSON: drawPerson(it); break;
      case K.ME: drawMe(now); break;
      case K.PLANT: Crops.drawPlant(ctx, it.x, it.y - 6, it.o); break;
      case K.CLUMP: Growth.draw(ctx, it.x, it.y, it.o); break;
      case K.PLACE: drawPlace(it.o); break;
      case K.HAND: blessing.centre(ctx, b, bt, bleft, meCrowdX(b)); meOver = true; break;
      case K.VISITOR: visitors.draw(ctx, it.v, now); break;
    }
  }
  // when the hand hides the player, the player shows again in madder red
  // the player is drawn again, last, when something stands in front of them: the hand, a building or a crowd (then with a bone ring too)
  if (ready) {
    const byHand = meOver && handHides(b, bt, bleft), byPlace = !byHand && hiddenByPlace(), packed = crowdAround() >= CROWDED;
    youPacked = packed || byHand || byPlace;
    if (packed) drawYouRing(now);
    // behind a building the figure stays hidden, as in a print (the y-sorted draw put the building over it); the arrow and tag still say where you are
    if (byHand || packed) People.drawOutlined(ctx, me.rx, me.ry, meState(now), now / 1000, packed);
  }
  runCuts(now);
  Growth.flyingStalks(ctx, flying, now);
  drawPops(now, dt); drawParts(dt); drawRares(now);
  drawCursor();
  drawFar(now);
  drawGoal(s, now);
  for (let i = floaters.length - 1; i >= 0; i--) if (now - floaters[i].t0 > 1800) floaters.splice(i, 1);
  N.endFrame();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawFlecks(now);
  floaters.forEach((f, i) => drawFloater(f, now, floaters.length - 1 - i));
  drawFigs(now);
  drawNames();
  if (ready) visitors.drawTags(ctx, game, { toScreen, scale: scale(), VW, VH, ui: uiScale() });
  if (ready) drawSays(ctx, game, { toScreen, scale: scale(), VW, now: game.now, ui: uiScale() });
  if (ready && youSince === 0) youSince = now;
  if (youPacked && ready) drawYouArrow(now);
  if (ready && (youPacked || now - youSince < YOU_TAG_MS)) drawYouTag(now, youPacked);
  if (g.farm.active && ready) hud.update(g, { toScreen, scale: s, VW, VH, lastDt: dt * 1000, setLift });
  costs[costN++ % costs.length] = performance.now() - t0;
}

// ---------------------------------------------------------------- the ground level: planted soil and my plot's string
function wetLevel(tx, ty, t) {
  if (!(t.flags & FLAG.WATERED)) return 0;
  const w = wetN.get(key(tx, ty));
  return w && w.stage === t.stage ? w.n : 1;
}
// the kept-clear ground round the buildings, under everything that stands
function drawClearings(x0, y0, x1, y1) {
  for (const c of clearings) if (c[0] + c[2] > x0 && c[0] - c[2] < x1 && c[1] + c[2] > y0 && c[1] - c[2] < y1) Ground.clearing(ctx, c[0], c[1], c[2]);
}
function drawSoil(x0, y0, x1, y1, now) {
  const f = game.farm, me = game.me.id;
  const tx0 = tileOf(x0) - 1, tx1 = tileOf(x1) + 1, ty0 = tileOf(y0) - 1, ty1 = tileOf(y1) + 1;
  const mine = new Path2D(), pegs = [];
  // the tiles I had planted, bare ground again after a harvest: still my field, drawn as fainter ploughed ground inside my string
  const gaps = game.fieldGaps().filter((o) => o.tx >= tx0 && o.tx <= tx1 && o.ty >= ty0 && o.ty <= ty1);
  const gap = new Set(gaps.map((o) => o.k));
  const own = (tx, ty) => { const k = key(tx, ty), t = f.tiles.get(k); return (t && t.owner === me) || gap.has(k); };
  const edge = (tx, ty) => {
    const l = tx * TILE, tp = ty * TILE, r = l + TILE, bt = tp + TILE;
    if (!own(tx, ty - 1)) { mine.moveTo(l, tp); mine.lineTo(r, tp); pegs.push(l, tp); }
    if (!own(tx, ty + 1)) { mine.moveTo(l, bt); mine.lineTo(r, bt); pegs.push(r, bt); }
    if (!own(tx - 1, ty)) { mine.moveTo(l, tp); mine.lineTo(l, bt); pegs.push(l, bt); }
    if (!own(tx + 1, ty)) { mine.moveTo(r, tp); mine.lineTo(r, bt); pegs.push(r, tp); }
  };
  // bare ground of mine: furrows only, no tile and no green, so that it cannot be taken for a seedling (np32 058)
  ctx.save(); ctx.globalAlpha = 0.75;
  for (const o of gaps) { Crops.drawBare(ctx, tileCenter(o.tx), tileCenter(o.ty), { seed: (o.tx * 7 + o.ty * 13) & 3 }); }
  ctx.restore();
  for (const o of gaps) edge(o.tx, o.ty);
  const each = (tx, ty, t) => {
    const cx = tileCenter(tx), cy = tileCenter(ty), seed = (tx * 7 + ty * 13) & 3;
    Crops.drawTile(ctx, cx, cy, { watered: wetLevel(tx, ty, t), blessed: !!(t.flags & FLAG.BLESSED), seed });
    if (t.owner !== me) return;
    edge(tx, ty);
  };
  if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) < f.tiles.size) { for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) { const t = f.tiles.get(key(tx, ty)); if (t) each(tx, ty, t); } }
  else for (const [k, t] of f.tiles) { const i = k.indexOf(','), tx = +k.slice(0, i), ty = +k.slice(i + 1); if (tx >= tx0 && tx <= tx1 && ty >= ty0 && ty <= ty1) each(tx, ty, t); }
  const p = N.P;
  ctx.lineWidth = 1.5; ctx.strokeStyle = p.ink; ctx.stroke(mine); ctx.lineWidth = 0.8; ctx.strokeStyle = p.red; ctx.stroke(mine);
  for (let i = 0; i < pegs.length; i += 2) { ctx.fillStyle = p.ink; ctx.fillRect(pegs[i] - 1.3, pegs[i + 1] - 3.6, 2.6, 4.4); ctx.fillStyle = p.red; ctx.fillRect(pegs[i] - 0.8, pegs[i + 1] - 3.2, 1.6, 1.8); }
}

// ---------------------------------------------------------------- what stands up
const items = [];
function collect(x0, y0, x1, y1, now, b, lit, bt, bleft, ready) {
  items.length = 0;
  const g = game, f = g.farm, me = g.me;
  // plants, from the tiles
  const tx0 = tileOf(x0) - 1, tx1 = tileOf(x1) + 1, ty0 = tileOf(y0) - 1, ty1 = tileOf(y1) + 1;
  const plant = (tx, ty, t) => {
    if (!t.crop) return;
    const stage = (t.flags & FLAG.ROTTING) ? 4 : Math.min(t.stage, RIPE);
    items.push({ kind: K.PLANT, y: tileCenter(ty) + 6, x: tileCenter(tx), o: { crop: t.crop - 1, stage, seed: (tx * 7 + ty * 13) & 3 } });
  };
  if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) < f.tiles.size) { for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) { const t = f.tiles.get(key(tx, ty)); if (t) plant(tx, ty, t); } }
  else for (const [k, t] of f.tiles) { const i = k.indexOf(','), tx = +k.slice(0, i), ty = +k.slice(i + 1); if (tx >= tx0 && tx <= tx1 && ty >= ty0 && ty <= ty1) plant(tx, ty, t); }
  // fixed places
  for (const p of placeList) {
    const mg = p.kind === 'castle' ? 200 : 110;
    if (p.x > x0 - mg && p.x < x1 + mg && p.y > y0 && p.y < y1 + 230) items.push({ kind: K.PLACE, y: p.y, x: p.x, o: p });
  }
  // the land's own things (hedges, sprigs, rubble, roses, flowers), shown from the stage the land is in where each stands
  for (const p of landList) {
    if (p.x < x0 - 30 || p.x > x1 + 30 || p.y < y0 || p.y > y1 + 30) continue;
    if (shown(p, landArt.Land.look(p.x, p.y, now).stage)) items.push({ kind: K.PLACE, y: p.y, x: p.x, o: p });
  }
  // wild growth, cut by the scythes
  const stage = ready ? g.restoration().stage : 0;
  collectGrowth(x0, y0, x1, y1, now, b, lit, bt, bleft, f);
  // the Blessing's hand
  if (b.known && b.x > x0 - 150 && b.x < x1 + 150 && b.y > y0 - 20 && b.y < y1 + 300) items.push({ kind: K.HAND, y: b.y + blessing.sortY });
  // people
  collectPeople(x0, y0, x1, y1, now, ready);
  visitors.collect(items, x0, y0, x1, y1, K.VISITOR);
  if (ready) items.push({ kind: K.ME, y: me.ry });
  castleStage = stage;
  return items;
}
let castleStage = 0;

const allowed = (x, y) => {
  if (Ground.inPond(x, y, 6) || Ground.pathDist(x, y) < 6) return false;
  for (const s of solids) if (Math.abs(x - s[0]) < s[2] && Math.abs(y - s[1]) < s[2] * 0.8) return false;
  return true;
};
// The row a clump stands in once the land's weeds are put in rows (castle stage 2): 18 units apart, only near a hamlet or a road; 0 elsewhere.
function rowOf(c) {
  if (c.row === undefined) {
    const sy = Math.round(c.y / 18) * 18; c.rx = Math.round(c.x / 13) * 13;
    let near = Ground.pathDist(c.x, c.y) < 110;
    for (let i = 0; i < ALTARS.length && !near; i++) near = Math.hypot(c.x - ALTARS[i].x, c.y - ALTARS[i].y) < 330;
    c.row = near && allowed(c.rx, sy) ? sy : 0;
  }
  return c.row;
}
const rowTaken = new Set();
function collectGrowth(x0, y0, x1, y1, now, b, lit, bt, bleft, f) {
  rowTaken.clear();
  for (let cy = Math.floor((y0 - 10) / 96); cy <= Math.floor((y1 + 10) / 96); cy++) {
    for (let cx = Math.floor((x0 - 10) / 96); cx <= Math.floor((x1 + 10) / 96); cx++) {
      for (const c of Growth.chunk(cx, cy, allowed)) {
        if (c.x < x0 - 10 || c.x > x1 + 10 || c.y < y0 || c.y > y1 + 24) continue;
        const d = b.known ? Math.hypot(c.x - b.x, c.y - b.y) : 1e9, inside = d < lit - 4;
        if (c.rnd > (inside ? c.d1 : c.d0 + 0.15)) continue;
        if (f.tiles.has(key(tileOf(c.x), tileOf(c.y)))) continue;
        let h = inside ? 0.32 + 0.3 * c.d1 + 0.15 * c.h : 0.45 + 0.2 * c.d0 + 0.2 * c.h, cut = 0;
        if (inside) h *= blessing.growth(d, bt, bleft, b.r);
        const t = cuts.cutAt(c.cell);
        if (t !== undefined) {
          const u = (now - t) / (inside ? cuts.REGROW_BLESSED : cuts.REGROW);
          if (u < 1) { cut = 1 - u; h *= Math.max(0, (u - 0.12) / 0.88); }
        }
        if (h < 0.03 && cut === 0) continue;
        let gy = c.y;
        let gx = c.x;
        if (!inside && landPlan(landArt.Land.look(c.x, c.y, now).stage).rows) {   // weeds near a hamlet or a road stand in furrowed rows
          const row = rowOf(c);
          if (row) { gx = c.rx; gy = row; const k = gx * 4096 + row; if (rowTaken.has(k)) continue; rowTaken.add(k); ctx.fillStyle = N.P.ink; N.wedge(ctx, gx - 9, row + 1.2, gx + 9, row + 1.6, 1.9); }
        }
        items.push({ kind: K.CLUMP, y: gy, x: gx, o: { seed: c.seed, height: h, cut, blessed: inside } });
      }
    }
  }
}

// a name only for the few people close enough to talk to: a name on every head in a crowd is a smear nobody reads
const NAME_MAX = 5, NAME_NEAR = 110;
const nameList = [], vis = [], st = { id: 0, rank: 0, tool: null, walking: false, swinging: false, swingT: 0, face: 1, name: null };
function collectPeople(x0, y0, x1, y1, now, ready) {
  const me = game.me; vis.length = 0;
  for (const e of game.others.values()) {
    if (Number.isNaN(e.rx) || e.rx < x0 - 14 || e.rx > x1 + 14 || e.ry < y0 - 4 || e.ry > y1 + 36) continue;
    e.vd = ready ? (e.rx - me.rx) * (e.rx - me.rx) + (e.ry - me.ry) * (e.ry - me.ry) : 0;
    vis.push(e);
    if (e.swinging && seenSwing.get(e.id) !== e.swingAt) { seenSwing.set(e.id, e.swingAt); pending.push({ at: e.swingAt + SWING_MS / 2, x: e.rx, y: e.ry, face: e.face }); }
  }
  if (seenSwing.size > 4000) seenSwing.clear();
  if (vis.length > 1) vis.sort((a, c) => a.vd - c.vd);
  nameList.length = 0;
  if (ready) for (const e of vis) { if (!e.name || e.vd > NAME_NEAR * NAME_NEAR) continue; if (nameList.length < NAME_MAX) nameList.push(e); else { let w = 0; for (let k = 1; k < NAME_MAX; k++) if (nameList[k].vd > nameList[w].vd) w = k; if (e.vd < nameList[w].vd) nameList[w] = e; } }
  for (let i = 0; i < vis.length; i++) {
    const e = vis[i], full = i < FULL_PEOPLE;
    // nearest first, so that the budget for building sprites goes to the people closest to the player
    personState(e, now, st); People.ensure(ctx, st, now / 1000, !full);
    items.push({ kind: K.PERSON, y: e.ry, e, full });
  }
}

function personState(e, now, s) {
  s.id = e.id; s.rank = e.rank; s.tool = TOOLS[e.tool] || null; s.face = e.face; s.you = false;
  s.swinging = now - e.swingAt < SWING_MS; s.swingT = (now - e.swingAt) / SWING_MS;
  s.walking = !s.swinging && now - e.movedAt < 300; s.name = null;
  return s;
}
function drawPerson(it) {
  const e = it.e, now = game.now;
  personState(e, now, st);
  const ok = it.full ? People.draw(ctx, e.rx, e.ry, st, now / 1000) : People.drawLite(ctx, e.rx, e.ry, st);
  if (!ok) People.drawStandIn(ctx, e.rx, e.ry, st);
}

// my own figure: the swing is felt, with the frame that cuts held for 40 ms
const myState = { id: 0, rank: 0, tool: 'scythe', walking: false, swinging: false, swingT: 0, face: 1, you: true, name: null };
function meState(now) {
  const me = game.me, s = myState, ms = now - me.swingAt;
  s.id = me.id; s.rank = game.farm.inv.rank || 0; s.face = me.face; s.tool = TOOLS[game.tool] || null; s.name = null;
  s.swinging = ms >= 0 && ms < MY_FRAMES[5] && game.tool === TOOL.SCYTHE;
  if (s.swinging) { let f = 0; while (f < 5 && ms >= MY_FRAMES[f]) f++; s.swingT = (f + 0.5) / 6; }
  s.walking = !s.swinging && me.moving;
  return s;
}
function drawMe(now) {
  const me = game.me, s = meState(now);
  if (!People.draw(ctx, me.rx, me.ry, s, now / 1000)) People.drawStandIn(ctx, me.rx, me.ry, s);
}
// In a crowd the figure alone is not enough: madder red is only ever me, so a red ring on the ground at my feet (under my figure,
// over the others' feet) and a red arrow over my head, in screen space so that no tag, figure or floating word covers it.
let youPacked = false;
function drawYouRing(now) {
  const me = game.me, p = N.P, x = me.rx, y = me.ry + 1, pulse = 1 + 0.05 * Math.sin(now / 260);
  ctx.beginPath(); ctx.ellipse(x, y, 13 * pulse, 6.2 * pulse, 0, 0, 6.2832);
  ctx.lineWidth = 4.2; ctx.strokeStyle = p.ink; ctx.stroke();
  ctx.lineWidth = 2.2; ctx.strokeStyle = p.red; ctx.stroke();
}
function drawYouArrow(now) {
  const k = uiScale(), me = game.me, p = N.P, [px, py] = toScreen(me.rx, me.ry), top = py - 24 * scale() - 8 * k + Math.sin(now / 220) * 2 * k;
  const pts = [[0, 0], [-13, -16], [-6, -16], [-6, -33], [6, -33], [6, -16], [13, -16]];
  ctx.beginPath(); pts.forEach((q, i) => (i ? ctx.lineTo(px + q[0] * k, top + q[1] * k) : ctx.moveTo(px + q[0] * k, top + q[1] * k))); ctx.closePath();
  ctx.lineJoin = 'round'; ctx.lineWidth = 4 * k; ctx.strokeStyle = p.ink; ctx.stroke(); ctx.fillStyle = p.red; ctx.fill();
}
// "you" on a paper tag like the names: over the arrow in a crowd, over the head for the first minute (the arrow and the ring alone were not understood)
let youSince = 0;
const YOU_TAG_MS = 60000;
function drawYouTag(now, packed) {
  const k = uiScale(), me = game.me, [px, py] = toScreen(me.rx, me.ry), ms = scale(), px14 = (VW < 600 ? 15 : 14) * k;
  const text = texts.UI.you, fade = packed ? 1 : Math.min(1, (YOU_TAG_MS - (now - youSince)) / 4000);
  ctx.font = `italic ${px14}px "IM Fell English", Georgia, serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const w = ctx.measureText(text).width + 12 * k, th = px14 + 6 * k, y0 = (packed ? py - 24 * ms - (8 + 33 + 6) * k : py - 27 * ms - 6 * k) - th;
  ctx.globalAlpha = fade;
  ctx.fillStyle = N.P.paper; ctx.fillRect(px - w / 2, y0, w, th);
  ctx.lineWidth = 1.6 * k; ctx.strokeStyle = N.P.ink; ctx.strokeRect(px - w / 2 + 0.5, y0 + 0.5, w - 1, th - 1);
  ctx.fillStyle = N.P.ink; ctx.fillText(text, px, y0 + th / 2 + k);
  ctx.globalAlpha = 1;
}
const CROWDED = 10;                 // people within 60 units that make a crowd
function crowdAround() { let n = 0; for (const e of vis) if (e.vd < 3600) n++; return n; }
const meCrowdX = (b) => { let sx = 0, n = 0; for (const e of vis) { if (Math.abs(e.rx - b.x) < 120) { sx += e.rx - b.x; n++; } } return n ? sx / n : 0; };
function handHides(b, bt, bleft) {
  const me = game.me;
  return bt > 1.6 && bleft > 3 && Math.abs(me.rx - b.x) < 60 && me.ry < b.y + blessing.sortY && me.ry > b.y - 150;
}

// [half width, height] of what can hide a person standing behind it; landmarks never block, so a hidden player shows in red over them
const COVER = { castle: [125, 200], church: [50, 112], altar: [24, 0], stall: [40, 40], yew: [26, 60], grave: [0, 0], tower: [20, 135], gate: [28, 72], windmill: [36, 90], stones: [36, 40], well: [16, 46], statue: [32, 42], dummies: [44, 38], boat: [26, 14], bridge: [34, 14], lotus: [14, 12], lamp: [8, 44], sign: [14, 34], cart: [24, 20], bench: [24, 22] };
function hiddenByPlace() {
  const me = game.me;
  for (const p of placeList) { const c = COVER[p.kind]; if (c && c[1] && p.y > me.ry && p.y - me.ry < c[1] && Math.abs(p.x - me.rx) < c[0]) return true; }
  return false;
}

function drawPlace(p) {
  switch (p.kind) {
    case 'castle': places.castle(ctx, p.x, p.y, landArt.Land.look(p.x, p.y, game.now).stage); break;
    case 'church': places.church(ctx, p.x, p.y, landPlan(landArt.Land.look(p.x, p.y, game.now).stage).moss); break;
    case 'altar': places.altar(ctx, p.x, p.y); break;
    case 'stall': Props.stall(ctx, p.x, p.y, { seed: p.seed }); break;
    case 'yew': Props.yew(ctx, p.x, p.y, { seed: p.seed, scale: p.scale }); break;
    case 'grave': { const l = landArt.Land.look(p.x, p.y, game.now), plan = landPlan(l.stage); Props.grave(ctx, p.x, p.y, { seed: p.seed, lean: !plan.tidy, moss: plan.moss }); break; }
    case 'hedge': case 'sprig': case 'rubble': case 'bush': case 'flower': landArt.draw(ctx, p, landArt.Land.look(p.x, p.y, game.now).stage); break;
    default: {
      const l = landArt.Land.look(p.x, p.y, game.now), plan = landPlan(l.stage);
      places.feature(ctx, p.kind, p.x, p.y, p.text, p.flip, { worn: p.lm !== undefined && !mended(p.lm, l.works), moss: plan.moss && p.lm !== undefined, lit: p.kind === 'lamp' && plan.lamps, filled: p.kind === 'hole' && plan.tidy });
    }
  }
}

// ---------------------------------------------------------------- cuts and the moments of play
function runCuts(now) {
  while (pending.length && pending[0].at <= now) {
    const c = pending.shift(); cuts.swing(c.x, c.y, c.face, now);
    if (flying.length > 90) flying.shift();
    const b = game.blessing;
    flying.push({ x: c.x + c.face * 9, y: c.y - 1, face: c.face, t0: now, seed: (c.x * 7 + c.y * 3) | 0, blessed: b.known && Math.hypot(c.x - b.x, c.y - b.y) < b.r });
  }
  if (pending.length > 600) pending.length = 0;
  while (flying.length && now - flying[0].t0 > 900) flying.shift();
  if (now - lastForget > 5000) { lastForget = now; cuts.forget(now); }
}

// A harvested plant pops up out of its tile and is gone; its produce flies on in screen space (drawFlecks).
function drawPops(now) {
  for (let i = pops.length - 1; i >= 0; i--) {
    const p = pops[i], u = (now - p.t0) / 320;
    if (u >= 1) { pops.splice(i, 1); continue; }
    const lift = Math.sin(u * Math.PI * 0.5) * 16;
    Crops.drawPlant(ctx, p.x, p.y + 1 - lift, { crop: p.crop - 1, stage: 3, seed: 0 });
    ctx.fillStyle = N.P.paper;
    for (let j = 0; j < 4; j++) { const a = j * 1.6 + 0.4; ctx.fillRect(p.x + Math.cos(a) * u * 12 - 0.5, p.y - 4 - Math.sin(a) * u * 8 - lift * 0.4, 1.1, 1.1); }
  }
}
function drawParts(dt) {
  const p = N.P;
  for (let i = parts.length - 1; i >= 0; i--) {
    const q = parts[i];
    if (q.fly) continue;
    q.life -= dt;
    if (q.life <= 0) { parts.splice(i, 1); continue; }
    q.x += q.vx * dt; q.y += q.vy * dt; q.vy += 40 * dt;
    ctx.fillStyle = p[q.pig] || p.paper; ctx.fillRect(q.x - 0.7, q.y - 0.7, 1.5, 1.5);
  }
}
// A rare find: a ring of gouges thrown out round my feet and a bone lozenge that rises, in ochre, for a moment.
function drawRares(now) {
  const p = N.P;
  for (let i = rares.length - 1; i >= 0; i--) {
    const r = rares[i], u = (now - r.t0) / 900;
    if (u >= 1) { rares.splice(i, 1); continue; }
    const e = N.ease(u), n = 12;
    for (let j = 0; j < n; j++) {
      const a = j / n * 6.283 + 0.2, r0 = 6 + e * 8, r1 = r0 + 4 + e * 10;
      ctx.fillStyle = j % 3 ? p.paper : p.ochre; N.wedge(ctx, r.x + Math.cos(a) * r0, r.y - 8 + Math.sin(a) * r0 * 0.55, r.x + Math.cos(a) * r1, r.y - 8 + Math.sin(a) * r1 * 0.55, 1.2 * (1 - u));
    }
    const ly = r.y - 18 - e * 14;
    N.shape(ctx, [[r.x, ly - 4], [r.x + 3, ly], [r.x, ly + 4], [r.x - 3, ly]], p.paper, N.rng(5), 0.7, 0.05); N.pig(ctx, [[r.x, ly - 4], [r.x + 3, ly], [r.x, ly + 4], [r.x - 3, ly]], p.ochre, N.rng(6), 0.7, 0.3, 0.2);
  }
}
function drawFlecks(now) {
  const p = N.P;
  for (let i = parts.length - 1; i >= 0; i--) {
    const q = parts[i]; if (!q.fly) continue;
    const u = (now - q.t0) / (q.life * 1000);
    if (u >= 1) { parts.splice(i, 1); continue; }
    if (u < 0) continue;
    const [sx, sy] = toScreen(q.x, q.y), e = u * u * (3 - 2 * u), hump = Math.sin(u * Math.PI);
    const px = sx + (q.tx - sx) * e + q.jx * hump, py = sy + (q.ty - sy) * e + q.jy * hump;
    const k = uiScale();
    ctx.fillStyle = p.ink; ctx.fillRect(px - 3 * k, py - 3 * k, 6 * k, 6 * k); ctx.fillStyle = p[q.pig] || p.paper; ctx.fillRect(px - 2 * k, py - 2 * k, 4 * k, 4 * k);
  }
}
// Names of the few nearest people: upright, on a small paper tag under the feet (never over a hat), so the ink reads on any ground.
function drawNames() {
  const k = uiScale(), px14 = (VW < 600 ? 15 : 14) * k;
  ctx.font = `${px14}px "IM Fell English", Georgia, serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  const boxes = [], th = px14 + 6 * k; nameList.sort((a, b) => a.vd - b.vd);
  // a tag never covers my own figure: the tags go round it
  const mine = game.me.welcomed ? toScreen(game.me.rx, game.me.ry) : null, ms = scale(), mb = mine && [mine[0] - 8 * ms, mine[1] - 27 * ms, mine[0] + 8 * ms, mine[1] + 4 * k];
  for (const e of nameList) {
    const [px, py] = toScreen(e.rx, e.ry), w = ctx.measureText(e.name).width + 12 * k, x0 = px - w / 2, y0 = py + 5 * k;
    if (mb && x0 < mb[2] && x0 + w > mb[0] && y0 < mb[3] && y0 + th > mb[1]) continue;
    if (boxes.some((b) => x0 < b[2] && x0 + w > b[0] && y0 < b[3] && y0 + th > b[1])) continue;
    boxes.push([x0, y0, x0 + w, y0 + th]);
    ctx.fillStyle = N.P.paper; ctx.fillRect(x0, y0, w, th);
    ctx.lineWidth = 1.6 * k; ctx.strokeStyle = N.P.ink; ctx.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, th - 1);
    ctx.fillStyle = N.P.ink; ctx.fillText(e.name, px, y0 + th / 2 + k);
  }
}
function drawFloater(f, now, rank) {
  const k = uiScale(), a = (now - f.t0) / 1800, [px, py] = toScreen(f.x, f.y);
  ctx.globalAlpha = a > 0.6 ? 1 - (a - 0.6) / 0.4 : 1;
  ctx.font = `italic ${(f.tier >= 3 ? 17 : 13) * k}px "IM Fell English", Georgia, serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  const fx = px + 16 * k, fy = py - 62 * k - a * 30 * k - rank * 18 * k;   // rank: how many newer texts are alive, so that they stack and never overlap
  ctx.lineWidth = 4 * k; ctx.strokeStyle = N.P.ink; ctx.strokeText(f.text, fx, fy);
  ctx.fillStyle = N.P.paper; ctx.fillText(f.text, fx, fy);
  ctx.globalAlpha = 1;
}

// The seconds a watering took off, as an ink figure rising from its tile (paper behind the ink so that it reads on any ground; no glow).
function drawFigs(now) {
  for (let i = figs.length - 1; i >= 0; i--) if (now - figs[i].t0 > 1600) figs.splice(i, 1);
  if (!figs.length) return;
  const k = uiScale();
  ctx.font = `bold ${22 * k}px "Digits", "IM Fell English", Georgia, serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  for (const f of figs) {
    const a = (now - f.t0) / 1600, [px, py] = toScreen(f.x, f.y), y = py - 30 * k - a * 34 * k;
    ctx.globalAlpha = a > 0.7 ? 1 - (a - 0.7) / 0.3 : 1;
    ctx.lineWidth = 6 * k; ctx.strokeStyle = N.P.paper; ctx.strokeText(f.text, px, y);
    ctx.fillStyle = N.P.ink; ctx.fillText(f.text, px, y);
  }
  ctx.globalAlpha = 1;
}

// The tile of a click that was out of reach: framed (dashed, in the rot colour) for a moment, with the notice "Out of reach".
function drawFar(now) {
  const o = game.outOfReach;
  if (!o || now - o.at > 1500) return;
  const p = N.P, l = o.tx * TILE, tp = o.ty * TILE;
  ctx.globalAlpha = Math.min(1, (1500 - (now - o.at)) / 500);
  ctx.lineWidth = 2.2; ctx.strokeStyle = p.ink; ctx.strokeRect(l, tp, TILE, TILE);
  ctx.lineWidth = 1; ctx.strokeStyle = p.rot; ctx.setLineDash([2, 2]); ctx.strokeRect(l, tp, TILE, TILE); ctx.setLineDash([]);
  ctx.globalAlpha = 1;
}

// The frame on the tile the next action will hit, always, whatever is in hand: heavy ink with a paper line inside it. The rest of the
// tool's pattern (a row of 3, 3 x 3, 5 x 5) is drawn lighter: a thin ink line round the tiles it acts on, dashes round those it only
// covers. The tile is what game.aim() says the tool will send, so the frame and the action never disagree. Under the pointer when it
// is in reach (a click uses the hand there), else where F acts: the goal's tile in reach, or the best tile ahead. A refused tile is
// dashed in the rot colour. Ink lines only: no glow, no alpha.
let cursorTile = null;
function drawCursor() {
  const g = game; cursorTile = null; g.pointerAt = null;
  if (!g.farm.active) return;
  const p = N.P, me = g.me;
  let tool = g.actionTool(), [tx, ty] = g.actionTile(), pointed = false;
  if (pointer) { const w = toWorld(pointer[0], pointer[1]); const px = tileOf(w[0]), py = tileOf(w[1]); if (g.tileInReach(px, py)) { tx = px; ty = py; pointed = true; tool = g.tool; g.pointerAt = [px, py]; } }   // the game's own reach test: a frame where nothing can act is a lie
  const a = g.aim(tool, tx, ty, !pointed);
  if (tool === TOOL.SCYTHE && a.block) return;                         // nothing ripe in reach: nothing to frame
  if (tool === TOOL.SEEDS && !pointed && a.tx === tileOf(me.rx) && a.ty === tileOf(me.ry)) return;
  cursorTile = [a.tx, a.ty];
  const hit = new Set(a.hits.map((q) => q[0] + ',' + q[1]));
  ctx.lineJoin = 'miter';
  for (const [x, y] of a.tiles) {
    if (x === a.tx && y === a.ty) continue;
    const l = x * TILE + 1.5, tp = y * TILE + 1.5, w = TILE - 3;
    if (hit.has(x + ',' + y)) { ctx.lineWidth = 1.6; ctx.strokeStyle = p.ink; ctx.strokeRect(l, tp, w, w); ctx.lineWidth = 0.7; ctx.strokeStyle = p.paper; ctx.strokeRect(l, tp, w, w); }
    else { ctx.lineWidth = 0.9; ctx.strokeStyle = p.ink; ctx.setLineDash([2, 3]); ctx.strokeRect(l, tp, w, w); ctx.setLineDash([]); }
  }
  const l = a.tx * TILE, tp = a.ty * TILE;
  ctx.lineWidth = 2.2; ctx.strokeStyle = p.ink; ctx.strokeRect(l, tp, TILE, TILE);
  ctx.lineWidth = 1; ctx.strokeStyle = a.block ? p.rot : p.paper; if (a.block) ctx.setLineDash([2, 2]); ctx.strokeRect(l, tp, TILE, TILE); ctx.setLineDash([]);
}

// Where the goal happens, on screen: no round marker (players took it for a thing to click). A goal that acts on a tile gets the same
// frame as the next action's tile when the tile is out of reach (the one drawCursor draws is the tile F acts on); a goal that is a place
// (a market, the church, the Blessing) gets no mark in view at all. Off screen, the hud's edge pointer shows the way.
function drawGoal(s, now) {
  const t = game.goalTile();
  if (!t || t.reach || !game.me.welcomed) return;
  if (cursorTile && cursorTile[0] === t.tx && cursorTile[1] === t.ty) return;
  const p = N.P, l = t.tx * TILE, tp = t.ty * TILE;
  ctx.lineJoin = 'miter';
  ctx.lineWidth = 2.2; ctx.strokeStyle = p.ink; ctx.strokeRect(l, tp, TILE, TILE);
  ctx.lineWidth = 1; ctx.strokeStyle = p.paper; ctx.strokeRect(l, tp, TILE, TILE);
}
