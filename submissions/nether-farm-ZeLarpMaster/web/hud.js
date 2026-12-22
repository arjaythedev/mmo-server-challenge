// The interface around the world: a printed sheet whose margins hold the moon, the map, the money and rank, the tools and one goal
// line, while paper slips (notices, the market, help) come and go. Real DOM text and buttons sit on ink drawn on canvases (ui/paper.js).
// It holds no rule and no text of its own: numbers come from the game, words from texts.js, pictures from ui/.
//
//   init(game, opts)      once: build the pieces and listen to the game's events. opts: { touch, sound: { toggleMute, muted } }
//   update(game, view)    every frame, from view.frame: view = { toScreen, scale, VW, VH }
//   notice(text)          a quiet slip (the sound button uses it)
//   focusShop()/blurShop()/closeShop()/shopFocused()   keyboard play of the market (B), and Escape closing it
//   toggleHelp(), helpIsOpen(), soundChanged(off)
//   closeShop(), openShop(), slipTapOut(), tapPlace(x, y), closeSeedList()   panels that open and close by touch (rules in panels.js)
import * as T from './texts.js';
import { WORLD, MARKETS, CASTLE, CHURCH } from './world.js';
import { TOOL, tileCenter, RANK_POINTS, WANT_TICKS, GRACE_PER_TILE, SAFE_SHOP_REACH } from './farm.js';
import { INK, PAPER, RED, OCHRE, VERD, WOAD, poly, ngon, rng } from './ui/ink.js';
import { M } from './ui/moon.js';
import { P } from './ui/prints.js';
import { box, restyle, icon, fit, installPieces, repaintAll, redrawIcons, density } from './ui/paper.js';
import { measure, uiScale } from './ui/scale.js';
import { createMarket } from './ui/market.js';
import { N } from './art/ink.js';
import { state as visitors } from './ui/visitors.js';
import { walkHintDue } from './visitors.js';
import * as places from './art/places.js';
import { drawJoin, drawGone } from './ui/join.js';
import { toolTap, seedListShown, seedOpenKept, slipShown, slipTabShown, slipAsked, slipLift, placeTapped, swingMissLine, helpScrollBy, firstScreen, mapPress, MAP_HOLD_MS, edgePointerShown, edgePointerSpot } from './panels.js';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

let game, touch = false, phone = false, market = null;
const cache = {};
let slowAt = 0, shopMode = false, shopClosed = false, shopAsked = false;   // shopAsked (phone): the player walked to this place for its slip, or tapped it   // shopClosed: the player closed the slip (Escape, the cross, a tap on the ground) until they leave the market
const rareTold = new Set();   // the tiers of rare finds already explained (3 rare seed, 4 relic, 5 key)
let seedOpen = false, liftNow = 0, missAt = -99;   // seedOpen: a phone's seed list was opened by a tap on the seeds
const set = (k, v, node) => { if (cache[k] !== v) { cache[k] = v; node.textContent = v; return true; } return false; };

const toolBtns = [], seedBtns = [];
const mo = { gx: 0, gy: 0, lid: 0, mode: 'watch', key: '' };
let wholeAt = -1e9;
let moonCx = null, landedAt = -99, goneOn = false, soundOff = false, soundApi = null;
let lastRankup = 0, helpOpen = false, frameMs = 16;
const mapState = { key: '' };
const REACH_NEAR = 150;   // paces: a ripe crop this close, but out of reach, is worth a line after a swing that cut nothing

export function init(g, opts = {}) {
  game = g; loadPorterTold(g);
  touch = !!opts.touch;
  soundApi = opts.sound || null;
  document.body.classList.toggle('touch', touch);
  measure();
  installPieces();
  setLayout();
  window.addEventListener('resize', () => { setLayout(); drawJoin($('#join-art'), $('#join-form'), phone); drawGone($('#gone-hatch')); repaintAll(); });

  $('#join-title').innerHTML = T.UI.join.title.replace(/^(\S+ \S+) (.*)$/, '$1<br>$2');
  $('#join-go').classList.add('primary'); $('#reconnect').classList.add('primary');
  $('#l-money').textContent = T.UI.money; $('#l-tool').textContent = T.UI.tool; $('#l-map').textContent = T.UI.map;
  buildTools();
  box('#side', { kind: 'ink', bleed: 'lt' });
  box('#strip', { kind: 'ink', bleed: 'lrb' });
  box('#top', { kind: 'ink', bleed: 'r', seed: 3 });
  box('#goal', { kind: 'ink', bleed: 'r', seed: 4 });
  box('#seedbar', { kind: 'ink', seed: 2 });
  buildNotices();
  rankBox = box('#rankup', { kind: 'paper', accent: RED, thick: 3.4 });
  box('#gone-card', { kind: 'paper', accent: RED });
  buildHelp();
  box('#help .sheet', { kind: 'paper' });
  // the keyboard stays in the slip only for keys pressed there after B: a mouse click gives it back to the game
  market = createMarket({ game, touch, root: $('#shop'), keepFocus: (e) => shopMode && e.detail === 0, release: blurShop });
  // a visible way out of the slip, at its corner (it stays in view when the phone's slip scrolls)
  const slipX = closeMark(T.UI.slipClose);
  slipX.addEventListener('click', () => closeShop());
  $('#shop').prepend(slipX);
  $('#slip-tab').addEventListener('click', () => openShop());

  P.coin(fit($('#coin-art'), 34, 34), 17, 17, 0.95);
  drawCrown();
  $('#goal-next').textContent = T.UI.goalNext;
  moonCx = fit($('#moon'), 152, 152);
  document.fonts.ready.then(() => { repaintAll(); cache.seal = null; });

  const on = (name, fn) => g.on(name, fn);
  on('refused', (e) => {
    // a held F stopped by a spent kind of seed: said where the eye is, on the goal line as well (np33 047)
    if (e.code === 'holdOut' && e.crop) { const t = T.seedSpent(e, touch); lineSaid = { text: t, until: performance.now() + LINE_SAID_MS }; notice(t, 'refused'); return; }
    if (e.what === 'walk') { notice(T.walkNowhere(e.goal, e.take, touch), 'refused'); return; }
    notify({ kind: 'quiet', key: 'refused', t1: e.what === 'hand' ? T.handNothing(e.tool, e.want, touch) : e.code === 'noCoins' && e.cost ? T.cantAfford(e) : T.refusalText(e.what, e.code, touch) });
  });
  on('goalDropped', (e) => notify({ kind: 'quiet', key: 'goalDropped', t1: T.GOAL_DROPPED[e.id] }));
  // a swing that cut nothing while a ripe crop of mine lies just out of reach says so (once in a few seconds), whoever swung
  // A swing that cut weeds (or found anything: the server's answer comes a ping later) cut something: it is not a miss (np30 030: "Ripe, but
  // out of reach" over a held swing in the Blessing that was cutting weeds, with a crop of mine 100 paces off the screen).
  let lootAt = -1e9;
  on('loot', () => { lootAt = g.now; });
  on('swing', (e) => {
    if (e.reaping || g.goalWalk || g.now - missAt < 4000) return;   // a walk by itself is already taking the player there
    const swungAt = g.now;
    setTimeout(() => {
      if (g.now - missAt < 4000) return;
      const ripe = g.field().ripe;
      const line = swingMissLine({ reaped: 0, cut: lootAt >= swungAt, ripe, inReach: (x, y) => g.tileInReach(x, y), near: (x, y) => g.tileInReach(x, y, REACH_NEAR) });
      if (line) { missAt = g.now; notify({ kind: 'quiet', key: 'swingout', t1: T.UI.swingOut }); }
    }, Math.min(1500, (g.net.ping || 40) * 2 + 250));
  });
  // the first sale of all is the first coin: it stays up long enough to be read after a walk that ended with it (np13 012, np14 028)
  on('sold', (e) => {
    const first = e.shop === 0 && e.coins > 0 && g.stats.sales === 1 && !g.veteran;
    notify({ kind: 'quiet', key: first ? 'firstsale' : e.shop === 0 || e.shop === 3 ? '' : 'offer', t1: T.NOTICE.sold(e), t2: first ? T.UI.firstSale : '', two: first, ms: first ? 8000 : undefined, hold: first });
  });
  // V: the new state, said plainly (the grace button and the margin's line show it too)
  on('tool', (e) => { if (e.by === 'grace') notify({ kind: 'quiet', key: 'gracetoggle', t1: T.UI.graceToggle(g.useGrace, g.farm.inv.grace, GRACE_PER_TILE) }); });
  for (const name of ['blessingMoved', 'ripe', 'rotting', 'ripeFar', 'leavingField', 'rotted', 'neighbourHelped', 'blessedCrops', 'helped', 'harvest']) {
    on(name, (e) => notify({ kind: 'quiet', key: name === 'harvest' ? 'harvest' : name === 'blessingMoved' ? 'blessing' : name === 'rotted' ? 'rotted' : '', t1: name === 'blessingMoved' ? T.NOTICE.blessingMoved((() => { const b = g.blessingState(); return { inside: b.inside, paces: b.edge }; })()) : T.NOTICE[name](e), ms: name === 'ripeFar' || name === 'leavingField' ? 6500 : undefined }));
  }
  // the eighth step is the biggest moment of the game so far: the castle whole in the picture, a slip of its own that nothing replaces or
  // pushes out, and long enough to read after a walk that ended with the offering (np14 100-101: a 4.8 s slip, gone before the next look)
  on('restored', (e) => notify({ kind: 'castle', two: true, key: e.whole ? 'whole' : e.by === 'sold' ? 'offer' : 'restored', t1: T.NOTICE.restored({ ...e, max: g.restoration().max }), t2: T.NOTICE.restoredBy(e), picture: e.whole ? { stage: g.restoration().max } : e.works > 0 ? { landmark: e.landmark } : { stage: e.stage }, ms: e.whole ? 16000 : 4800 + 1500 * Math.max(0, Math.min(e.stage, 8) - Math.min(e.was, 8) - 1), hold: !!e.whole }));
  on('restored', (e) => { if (e.whole) wholeAt = performance.now(); });
  on('walkStarted', () => notify({ kind: 'quiet', key: 'walk', t1: touch ? T.UI.walkFirstTouch : T.UI.walkFirst }));
  // the two lessons, one at a time: each waits until no other notice is on show (see `teach`)
  on('graceFirst', () => teach({ kind: 'quiet', two: true, key: 'grace', t1: T.NOTICE.graceFirst(), t2: T.NOTICE.graceHow() }));
  // asked while the Blessing is within reach, shown when no other notice is on: by then it may have moved away (np23 018: the lesson came up
  // 3,168 paces from it), so it is dropped, and asked again the next time the Blessing is within reach
  on('blessingNear', () => teach({ kind: 'quiet', two: true, key: 'near', t1: T.NAMES.blessingTitle, t2: T.NOTICE.blessingNear(), still: () => { const b = g.blessingState(); return b.known && (b.inside || b.go); }, again: () => { g.blessingTold = false; } }));
  // the can's pattern lies ahead of the player, not round them: said where it is bought, and the first time a bigger can is used
  let canAheadTold = false;
  on('bought', (e) => {
    const can = e.kind === 1 && e.item === 1;
    if (can) canAheadTold = true;
    notify({ kind: 'quiet', key: 'bought', t1: T.NOTICE.bought(e), t2: can ? T.UI.canAhead : '', two: can });
  });
  on('watered', () => { if (!canAheadTold && g.farm.inv.can >= 1) { canAheadTold = true; teach({ kind: 'quiet', key: 'canAhead', t1: T.UI.canAhead }); } });
  on('castleMoved', () => { cache.tickUntil = performance.now() + 1400; });
  on('blessingMoved', () => { landedAt = game.now / 1000; });
  on('wantChanged', (e) => notify({ kind: 'letter', sender: senderNow(), t1: T.letter(senderNow(), e.crop), t2: T.NAMES.senders[senderNow()] }));
  on('rankUp', (e) => showRank(e.rank));
  on('loot', (e) => {
    if (e.kind !== 'swing' || e.tier < 3) return;
    const [t1, t2] = T.UI.rare[e.tier];
    // the first of each rare find says what it is for (players never learnt that the church takes the relic and the key)
    const first = !rareTold.has(e.tier);
    rareTold.add(e.tier);
    notify({ kind: e.tier === 3 ? 'epic' : e.tier === 4 ? 'relic' : 'key', t1, t2: first ? T.UI.rareFirst[e.tier] : t2, two: first, ms: first ? 6500 : undefined, hold: first });
  });

  $('#goal').addEventListener('click', (e) => { if (e.target.closest('#goal-porter')) return; g.pressGoalWalk(); });
  $('#goal-porter').addEventListener('click', (e) => { e.stopPropagation(); g.porterSell(); });
  // the edge pointer walks like E and like a click on the goal line
  $('#goal-arrow').addEventListener('click', () => g.pressGoalWalk());
  $('#goal').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.target.closest('#goal-porter')) g.pressGoalWalk(); });
  // the moon walks to the Blessing it watches (the same walk-to as the minimap), to a point well inside its ring
  const moon = $('#moon');
  const walkToBlessing = () => {
    const b = g.blessingState();
    if (!g.me.welcomed || !b.known || b.inside) return;
    const k = Math.max(0, b.dist - b.r * 0.5) / Math.max(1, b.dist);
    g.pending = null; g.intent.target = { x: g.me.x + (b.x - g.me.x) * k, y: g.me.y + (b.y - g.me.y) * k };
  };
  moon.addEventListener('click', walkToBlessing);
  const map = $('#map');
  // a click within 7 pixels of a marker (my field, a market, the church, the Blessing) walks to that place, not to the pixel
  // (a finger is wider than a mouse: 14 pixels, and the walk says what it goes to when it starts)
  const go = (e, tell) => {
    const k = WORLD / map.clientWidth;
    const r = g.walkToMap(e.offsetX * k, (e.offsetY / map.clientHeight) * WORLD, (e.pointerType === 'mouse' || !touch ? 7 : 14) * k);
    if (tell || r.kind === 'queen') notice(r.kind === 'market' ? T.UI.mapWalk.market(T.HAMLET_NAMES[r.i]) : T.UI.mapWalk[r.kind], 'maphint');
  };
  // a click walks; a finger only looks until it has stayed MAP_HOLD_MS (a tap on a map this small was walking people away by accident)
  let mapTouch = null;   // { e, at, timer, walking }: a finger on the map
  const mapEnd = (e) => {
    if (!mapTouch) return;
    clearTimeout(mapTouch.timer);
    if (!mapTouch.walking && e.type === 'pointerup' && mapPress({ touch, pointerType: 'touch', heldMs: performance.now() - mapTouch.at }) === 'hint') notice(T.UI.mapHint, 'maphint');
    mapTouch = null;
  };
  map.addEventListener('pointerdown', (e) => {
    if (!g.me.welcomed) return;
    try { map.setPointerCapture(e.pointerId); } catch (err) { /* synthetic event */ }
    if (mapPress({ touch, pointerType: e.pointerType, heldMs: 0 }) === 'walk') { go(e); return; }
    mapTouch = { e, at: performance.now(), walking: false, timer: setTimeout(() => { if (mapTouch) { mapTouch.walking = true; go(mapTouch.e, true); } }, MAP_HOLD_MS) };
  });
  map.addEventListener('pointermove', (e) => {
    if (mapTouch) { mapTouch.e = e; if (mapTouch.walking) go(e); }
    else if (e.buttons) go(e);
  });
  map.addEventListener('pointerup', mapEnd); map.addEventListener('pointercancel', mapEnd);
  // the castle line: the church for a relic or a key, the nearest market's basket for crops, nowhere (and how it is done) for neither
  const castleLine = () => {
    const r = g.castleClick();
    if (r.kind === 'church') notice(T.UI.castleToChurch);
    else if (r.kind === 'market') notice(T.UI.castleToMarket(T.HAMLET_NAMES[r.i]), 'walkto');
    else if (r.kind === 'reap') notice(T.UI.castleReapFirst);
    else if (r.kind === 'none') { const land = g.restoration(); notice(land.work ? T.UI.castleWork(land) : T.UI.castleHow); }
  };
  $('#l-castle').addEventListener('click', castleLine);
  $('#l-castle').addEventListener('keydown', (e) => { if (e.key === 'Enter') castleLine(); });
  const queenLine = () => { if (g.walkToQueen()) notice(T.UI.mapWalk.queen, 'maphint'); else notice(T.UI.queenHere, 'maphint'); };
  $('#l-queen').addEventListener('click', queenLine);
  $('#l-queen').addEventListener('keydown', (e) => { if (e.key === 'Enter') queenLine(); });
  $('#grace').addEventListener('click', () => { g.useGrace = !g.useGrace; });
  $('#sound').addEventListener('click', () => { if (soundApi) soundApi.toggleMute(); });
  $('#help-btn').addEventListener('click', () => toggleHelp());
  // a tap on the page outside the sheet closes it; the sheet itself scrolls
  $('#help').addEventListener('click', (e) => { if (e.target === e.currentTarget) toggleHelp(false); });
  // the page scrolls as soon as it is open: the wheel over the dimmed ground, the arrow keys, PageUp and PageDown, and "More below"
  const body = () => $('#help .body');
  const scrollHelp = (by) => { const b = body(); b.scrollTo({ top: by === Infinity ? b.scrollHeight : by === -Infinity ? 0 : b.scrollTop + by, behavior: 'smooth' }); };
  $('#help').addEventListener('wheel', (e) => { if (!body().contains(e.target)) { e.preventDefault(); body().scrollTop += e.deltaY; } }, { passive: false });
  $('#help .more').addEventListener('click', () => scrollHelp(helpScrollBy('PageDown', body().clientHeight)));
  window.addEventListener('keydown', (e) => {
    if (e.target && e.target.tagName === 'INPUT') return;
    if (helpOpen && !e.ctrlKey && !e.metaKey && !e.altKey) { const by = helpScrollBy(e.key, body().clientHeight); if (by !== null) { e.preventDefault(); scrollHelp(by); return; } }
    if (e.key === 'h' || e.key === 'H' || e.key === '?') toggleHelp();
    else if (e.key === 'Escape' && helpOpen) toggleHelp(false);
  });
  drawJoin($('#join-art'), $('#join-form'), phone);
  drawGone($('#gone-hatch'));
  P.sound(fit($('#sound canvas'), 30, 30), 15, 15, 0.95, true);
}

// The phone layout is a narrow window, with or without touch; the round button and the thumb ring follow `touch`.
function setLayout() {
  phone = innerWidth <= 700;
  document.body.classList.toggle('phone', phone);
  const was = densityKey;
  measure();
  densityKey = `${uiScale()}:${density()}`;
  if (was && was !== densityKey) densityChanged();
  moonCx = null;
  mo.key = '';
}
// The interface scale (or the screen's density) changed with the window: every picture is drawn again with enough pixels behind it.
let densityKey = '';
function densityChanged() {
  installPieces(); redrawIcons();
  P.coin(fit($('#coin-art'), 34, 34), 17, 17, 0.95);
  soundChanged(soundOff);
  drawCrown();
  cache.arq = cache.qarq = cache.sack = null;
  mapState.key = '';
  if (market) market.redraw();
}
// Her crown, on the margin's line.
function drawCrown() { P.crown(fit($('#queen-crown'), 28, 24), 14, 18, 1.9, true); }

export function soundChanged(off) {
  soundOff = off;
  const c = fit($('#sound canvas'), 30, 30);
  P.sound(c, 15, 15, 0.95, !off);
  $('#sound').setAttribute('aria-label', off ? T.UI.soundOff : T.UI.soundOn);
}

export function toggleHelp(open) {
  helpOpen = open === undefined ? !helpOpen : open;
  $('#help').classList.toggle('hidden', !helpOpen);
  $('#help-btn').setAttribute('aria-expanded', String(helpOpen));
  if (helpOpen) {
    cache.helpStats = null;
    $('#help .body').scrollTop = 0;
    helpMore();
    // nothing underneath acts while it is open: whatever was held is let go. A walk (the goal's, the map's, the moon's) goes on:
    // the page is read while the player is on the way
    const it = game.intent; it.swing = false; it.actAhead = false; it.actTile = null;
  }
}
export const helpIsOpen = () => helpOpen;

// The ink cross of a close button: a paper block with two crossed strokes.
function closeMark(label) {
  const b = el('button', 'x');
  b.type = 'button'; b.setAttribute('aria-label', label); b.title = label;
  b.append(icon(30, 30, (c) => {
    c.strokeStyle = INK; c.lineWidth = 4.2; c.lineCap = 'butt';
    c.beginPath(); c.moveTo(5, 6); c.lineTo(25, 25); c.moveTo(25, 5); c.lineTo(5, 25); c.stroke();
  }));
  return b;
}

// ------------------------------------------------------------ the help sheet
function buildHelp() {
  // on a touch screen the page lists what a finger does, never keys
  const sheet = $('#help .sheet'), h = $('#help .body');
  h.innerHTML = '';
  h.append(el('h2', '', T.UI.helpTitle));
  const cols = el('div', 'cols');
  for (const [keys, what] of (touch ? T.UI.helpTouchRows : T.UI.helpRows)) { const d = el('div', 'kv'); d.append(el('b', '', keys), document.createTextNode(what)); cols.append(d); }
  h.append(cols, el('div', 'foot', T.UI.helpFoot), el('div', 'stats'));
  const x = closeMark(T.UI.helpClose);
  x.addEventListener('click', () => toggleHelp(false));
  sheet.append(x, el('div', 'more', T.UI.helpMore));
  h.addEventListener('scroll', helpMore);
}
// "More below": shown while the page has rows under the edge of the sheet.
function helpMore() {
  const b = $('#help .body');
  $('#help .more').classList.toggle('hidden', b.scrollHeight - b.scrollTop - b.clientHeight < 6);
}

// ------------------------------------------------------------ tools
function buildTools() {
  const bar = $('#tools');
  bar.innerHTML = '';
  T.NAMES.tools.forEach((name, i) => {
    const b = el('button', `tool${i === TOOL.SEEDS ? ' wide' : ''}`);
    b.dataset.tool = i; b.setAttribute('aria-label', name);
    b.append(el('span', 'k', String(i + 1)), el('span', 'nm', name), el('span', 'ct'));
    if (i === TOOL.SEEDS) b.append(el('span', 'hint', T.UI.seedHint));
    // a second click on the seeds in hand takes the next kind of seed, so that the box never seems dead
    // a tap always takes this tool. The seeds: a phone opens the list of kinds (and every other box closes it); a desktop's second press takes the next kind
    b.addEventListener('click', () => {
      const t = toolTap({ tool: i, held: game.tool, SEEDS: TOOL.SEEDS, phone });
      if (t.cycle) game.cycleSeed(); else if (touch) game.pickTool(i); else game.selectTool(i);
      seedOpen = t.seedOpen; b.blur();
    });
    bar.append(b); toolBtns.push(b);
  });
  toolBtns[TOOL.SCYTHE].prepend(icon(44, 40, (x) => P.scythe(x, 22, 21, 0.98)));
  toolBtns[TOOL.CAN].prepend(icon(44, 40, (x) => P.can(x, 19, 21, 0.78)));
  const sb = $('#seedbar');
  sb.innerHTML = '';
  sb.append(el('span', 'cap'));
  for (let c = 1; c <= 5; c++) {
    const b = el('button', 'seed'); b.dataset.crop = c; b.setAttribute('aria-label', T.crop(c));
    b.append(icon(40, 38, (x) => P.crop(x, 20, 20, 0.95, c, false)), el('span', 'nm', T.crop(c)), el('span', 'ct'));
    b.addEventListener('click', () => { game.chooseSeed(c); if (touch) game.pickTool(TOOL.SEEDS); else game.selectTool(TOOL.SEEDS); seedOpen = false; b.blur(); });
    sb.append(b); seedBtns[c] = b;
  }
}

function updateTools(g) {
  const f = g.farm;
  toolBtns.forEach((b, i) => {
    b.classList.toggle('sel', g.tool === i);
    if (i === TOOL.SEEDS) set('tool1', `${f.seeds(g.seedCrop)}`, b.querySelector('.ct'));
  });
  const sk = `sack${g.seedCrop}`;
  if (cache.sack !== sk) {
    cache.sack = sk;
    const old = toolBtns[TOOL.SEEDS].querySelector('canvas');
    if (old) old.remove();
    toolBtns[TOOL.SEEDS].prepend(icon(44, 40, (x) => { P.seedsack(x, 12, 24, 0.62); P.crop(x, 17, 14, 0.78, g.seedCrop, false); }));
  }
  // a phone's list goes with a walk and with any other tool
  const walking = !!(g.intent.dir[0] || g.intent.dir[1] || g.intent.target || g.me.moving);
  seedOpen = seedOpenKept({ seedOpen, tool: g.tool, SEEDS: TOOL.SEEDS, walking });
  $('#seedbar').classList.toggle('hidden', !seedListShown({ tool: g.tool, SEEDS: TOOL.SEEDS, phone, seedOpen }));
  set('seedcap', `${T.crop(g.seedCrop)}: ${f.seeds(g.seedCrop)} seeds`, $('#seedbar .cap'));
  for (let c = 1; c <= 5; c++) {
    const b = seedBtns[c], n = f.seeds(c);
    b.classList.toggle('sel', g.seedCrop === c); b.classList.toggle('none', n === 0);
    set(`seed${c}`, `${n}`, b.querySelector('.ct'));
  }
  const grace = $('#grace');
  // with under 5 grace the can cannot use it: "Grace on" would announce something that ripens nothing
  grace.classList.toggle('hidden', g.tool !== TOOL.CAN || f.inv.grace < GRACE_PER_TILE);
  grace.classList.toggle('off', !g.useGrace);
  set('grace-t', g.useGrace ? T.UI.graceOn : T.UI.graceOff, $('#grace-t'));
}

// ------------------------------------------------------------ notices: two slips at most, stacked under the top edge
const slots = [];
function buildNotices() {
  const wrap = $('#notices');
  for (let i = 0; i < 2; i++) {
    const e = el('div', 'notice'), art = document.createElement('canvas'), tx = el('div', 'tx');
    art.className = 'art'; tx.append(el('span', 't1'), el('span', 't2'));
    e.append(art, tx); wrap.append(e);
    slots.push({ e, art, plate: box(e, { kind: 'paper' }), timer: 0, key: '', at: 0 });
  }
}

// The picture on a rebuilt notice: the castle at its new step, or the landmark that was mended, drawn by the world's own art at a small scale
// (the sprite cache keys them by scale). It borrows the frame's state: a notice can be raised inside a frame.
const LANDMARK_KIND = ['boat', 'tower', 'gate', 'lotus', 'dummies', 'windmill', 'stones', 'well', 'statue'];
const LANDMARK_SCALE = [0.9, 0.36, 0.42, 0.8, 0.55, 0.4, 0.6, 0.7, 0.75];   // the flat ones are drawn larger so that each fills the 56 px box
function castlePicture(c, pic) {
  const fm = N.fm; N.fm = null;
  try {
    c.save();
    if (pic.landmark != null) { c.translate(28, 46); c.scale(LANDMARK_SCALE[pic.landmark], LANDMARK_SCALE[pic.landmark]); places.feature(c, LANDMARK_KIND[pic.landmark], 0, 0); }
    else { c.translate(28, 50); c.scale(0.2, 0.2); places.castle(c, 0, 0, pic.stage); }
    c.restore();
  } finally { N.fm = fm; }
}
const ACCENT = { relic: RED, epic: OCHRE, key: WOAD };
const WAXES = [VERD, WOAD, OCHRE];
// n = { kind: 'quiet' | 'epic' | 'relic' | 'key' | 'letter', t1, t2, sender, key }. A slip with the same key replaces the one on show.
let noticeN = 0;
export const noticeCount = () => noticeN;   // how many slips have been put up: a press that did nothing and put none up is told so (input.js)
export function notify(n) {
  if (!n.t1) return;
  noticeN++;
  let s = n.key ? slots.find((x) => x.key === n.key && x.e.classList.contains('on')) : null;
  const t = performance.now(), loosest = (list) => (list.length ? list.reduce((a, b) => (a.at <= b.at ? a : b)) : null);   // an empty list (every slip held) is null, not a throw: the frame that raised it was dropped
  s = s || slots.find((x) => !x.e.classList.contains('on')) || loosest(slots.filter((x) => !(x.holdUntil > t))) || loosest(slots);
  const loud = n.kind !== 'quiet';
  s.key = n.key || ''; s.at = performance.now(); s.holdUntil = n.hold ? s.at + (n.ms || 0) : 0;
  s.e.classList.toggle('long', n.t1.length > 36);
  s.e.classList.toggle('loud', loud); s.e.classList.toggle('two', !!n.two); s.e.classList.toggle('letter', n.kind === 'letter');
  s.e.querySelector('.t1').textContent = n.t1; s.e.querySelector('.t2').textContent = n.t2 || '';
  if (loud) {
    const c = fit(s.art, 56, 56);
    c.clearRect(0, 0, 56, 56);
    if (n.kind === 'castle') castlePicture(c, n.picture); else if (n.kind === 'letter') P.sender(c, 28, 28, 1.3, n.sender); else (n.kind === 'epic' ? P.epic : n.kind === 'relic' ? P.relic : P.key)(c, 28, 28, 1.25);
  }
  const accent = n.kind === 'letter' ? WAXES[n.sender] : ACCENT[n.kind] || null;
  s.e.classList.add('on');
  restyle(s.plate, { accent });
  // the newest slip goes on top
  $('#notices').prepend(s.e);
  clearTimeout(s.timer);
  s.timer = setTimeout(() => { s.e.classList.remove('on'); s.key = ''; showLesson(); }, n.ms || (n.kind === 'letter' ? 6500 : loud ? 4200 : 2600));
}
// A lesson: shown only when no other notice is on, one at a time, and kept on a little longer. Asked while others are on, it waits.
const lessons = [];
export function teach(n) { lessons.push(n); showLesson(); }
function showLesson() {
  if (!lessons.length || slots.some((x) => x.e.classList.contains('on'))) return;
  const n = lessons.shift();
  if (n.still && !n.still()) { if (n.again) n.again(); showLesson(); return; }
  notify({ ...n, ms: 6500 });
}
export const notice = (text, key = 'info') => notify({ kind: 'quiet', key, t1: text });
// A slip taken down early (the walk's, once the player has arrived)
export function dismissNotice(key) {
  for (const s of slots) if (s.key === key && s.e.classList.contains('on')) { clearTimeout(s.timer); s.e.classList.remove('on'); s.key = ''; }
  showLesson();
}

// Who writes to the market this period: the parish, the witch or the adventurers, by the period's number.
const senderNow = () => Math.floor(game.tickNow() / WANT_TICKS) % 3;

let rankBox = null;
function showRank(rank) {
  lastRankup = performance.now();
  $('#rankup').classList.remove('hidden');
  $('#rankup-title').textContent = T.UI.rankUpTitle; $('#rankup-name').textContent = T.NAMES.ranks[rank]; $('#rankup-line').textContent = `${T.UI.rankLines[rank] || ''} ${T.UI.rankPlots(game.farm.inv.plotCap)}`.trim();
  const sz = phone ? 84 : 104;
  P.seal(fit($('#rankup-art'), sz, sz), sz / 2, sz / 2, sz / 48, rank);
  restyle(rankBox, {});
}

// ------------------------------------------------------------ the market
export function focusShop() {
  shopClosed = false; shopAsked = true;
  const first = $('#shop:not(.hidden) button:not(:disabled)');
  if (!first) return;
  shopMode = true; first.focus();
}
export function blurShop() { shopMode = false; if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); }
// Escape: the slip goes (it comes back when the player leaves the market and returns, or with B) and the keyboard is the game's.
// The slip's scrolling for the wheel (input.js): open and taller than its box
export const slipOpen = () => document.body.classList.contains('shop-open');
export const slipScrollable = () => { const el = $('#shop'); return !!el && el.scrollHeight > el.clientHeight + 1; };
export const scrollSlip = (dy) => { $('#shop').scrollTop += dy; };
export function closeShop() { blurShop(); shopClosed = true; }
// The slip comes back (its tab, a tap on the stall or the church) while the player stays in reach.
export function openShop() { shopClosed = false; shopAsked = true; cache.slipTab = null; }
// The goal's key cap. The first time F can be held to repeat (a plant or a water goal, after the player has used F once), the cap
// says "hold F" for a few seconds, and never again (not even after a reload).
const HOLD_SEEN = 'nf.holdTold';
let holdTold = (() => { try { return localStorage.getItem(HOLD_SEEN) === '1'; } catch (e) { return false; } })(), holdShownAt = 0;
function goalKeyText(g, goal) {
  const key = T.goalKey(goal, g.goalIsWalk(), g.goalToolToTake());
  if (key !== 'F' || holdTold || g.stats.toolActs < 1) return key;
  if (!holdShownAt) holdShownAt = performance.now();
  if (performance.now() - holdShownAt > 7000) { holdTold = true; try { localStorage.setItem(HOLD_SEEN, '1'); } catch (e) { /* private mode */ } return key; }
  return T.HOLD_KEY;
}
// The porter, said once on the first sell walk of 20 s or more (the goal's text, goals.js `say`): remembered once it has been on the
// line a few seconds, across reloads, like "hold F".
const PORTER_SEEN = 'nf.porterTold';
let porterShownAt = 0;
export function loadPorterTold(g) { try { g.porterTold = localStorage.getItem(PORTER_SEEN) === '1'; } catch (e) { /* private mode */ } }
function porterSaid(g, goal) {
  if (!(goal.id === 'sell' && goal.params.say)) { porterShownAt = 0; return; }
  if (!porterShownAt) porterShownAt = performance.now();
  if (performance.now() - porterShownAt < 9000) return;
  g.porterTold = true; try { localStorage.setItem(PORTER_SEEN, '1'); } catch (e) { /* private mode */ }
}
const walkingNow = (g) => !!(g.intent.dir[0] || g.intent.dir[1] || g.intent.target || g.me.moving);
// A tap on the ground with a phone's slip up closes it, and is not used on the ground: returns true then.
export function slipTapOut() {
  if (!phone || $('#shop').classList.contains('hidden')) return false;
  closeShop(); return true;
}
// A tap on a stall or the church: its slip opens when the player is within its reach and the slip is closed (true); on a phone, out of
// reach it walks there and the slip opens on arrival (true, np26 046: a stall a few paces beyond the reach did nothing). False otherwise.
export function tapPlace(x, y) {
  const p = placeTapped(x, y, [...MARKETS, CHURCH], PLACE_TAP);
  if (!p) return false;
  if (Math.hypot(p.x - game.me.x, p.y - game.me.y) <= SAFE_SHOP_REACH) {
    if (!game.sellable() || !(shopClosed || !shopAsked)) return false;
    openShop(); return true;
  }
  if (!phone) return false;
  const r = game.walkToMap(p.x, p.y, 8);
  shopClosed = false; shopAsked = false;
  notice(r.kind === 'market' ? T.UI.mapWalk.market(T.HAMLET_NAMES[r.i]) : T.UI.mapWalk[r.kind], 'maphint');
  return true;
}
const PLACE_TAP = 64;     // world units from a stall's or the church's middle: a finger's tap on it
export function closeSeedList() { seedOpen = false; }
export const shopFocused = () => shopMode;

// ------------------------------------------------------------ the moon
function moonTarget(g, b, now) {
  const left = b.secsLeft;
  let lid = left > 45 ? 0 : left > 30 ? M.LIDS[1] : left > 15 ? M.LIDS[2] : M.LIDS[3];
  let mode = 'watch', gx = Math.cos(b.angle || 0), gy = Math.sin(b.angle || 0);
  if (!b.known) { gx = 0; gy = 0; }
  if (b.inside) mode = 'you';
  else if (now - landedAt < 2.8) mode = 'landed';
  else if (left <= 10) mode = 'attn';
  if (goneOn) { lid = 0.78; gx = 0.2; gy = 1; mode = 'watch'; }
  return { gx, gy, lid, mode };
}

function drawMoon(g, b, now) {
  if (!moonCx) moonCx = fit($('#moon'), phone ? 100 : 152, phone ? 100 : 152);
  const t = moonTarget(g, b, now);
  mo.gx += (t.gx - mo.gx) * 0.14; mo.gy += (t.gy - mo.gy) * 0.14; mo.lid += (t.lid - mo.lid) * 0.05; mo.mode = t.mode;
  // never quite still: the eyes dart a little now and then
  const dart = Math.sin(now * 1.7) > 0.97 ? 0.06 : 0;
  const key = `${mo.gx.toFixed(2)},${mo.gy.toFixed(2)},${mo.lid.toFixed(2)},${mo.mode},${dart}`;
  if (key === mo.key) return;
  mo.key = key;
  const size = phone ? 100 : 152;
  moonCx.clearRect(0, 0, size, size);
  M.draw(moonCx, size / 2, size / 2, size / M.PAD, { gx: mo.gx + dart, gy: mo.gy, lid: mo.lid, mode: mo.mode });
}

// ------------------------------------------------------------ the goal's arrow: over the target, or at the edge towards it
// The world's screen pixels in the page's units: the picture is in screen pixels, the pointers are placed in the grown page.
const local = (v, x, y) => { const u = uiScale(), [sx, sy] = v.toScreen(x, y); return [sx / u, sy / u]; };
function placeArrow(g, v) {
  const ar = $('#goal-arrow'), t = g.goal && g.goal.target, me = g.me, u = uiScale();
  const gd = t ? Math.hypot(t.x - me.x, t.y - me.y) : 0, near = t && gd < (g.goal.arrive || 40);
  const [px, py] = t ? local(v, t.x, t.y) : [0, 0], VW = v.VW / u, VH = v.VH / u;
  const minX = phone ? 146 : 190, maxX0 = VW - (phone ? 104 : 48), minY = phone ? 166 : 50, maxY = VH - (phone ? 200 : 110);
  const onScreen = px > minX && px < maxX0 && py > minY + 40 && py < maxY;
  // in view the goal has no marker (the frame on its tile is the mark); only the edge pointer remains, for a goal off screen
  // the pointer is for a goal out of the way: not for a tile of my own field close by, where it would sit on the crops
  const shown = edgePointerShown({ target: !!t, near, onScreen, tileGoal: !!g.goalTile(), dist: gd });
  // the open seed list is not covered: the pointer waits until it is closed
  const seedsOpen = !$('#seedbar').classList.contains('hidden');
  ar.classList.toggle('hidden', !shown || seedsOpen);
  if (!shown || seedsOpen) return;
  let x, y, angle;
  {
    const cx = VW / 2, cy = VH / 2 - 20, dx = px - cx, dy = py - cy, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
    let k = 1e9;
    // the label under the button is wider than the button: the pointer stops where the whole label still fits
    const half = (ar.querySelector('b').offsetWidth || 0) / 2 + 6, maxX = Math.min(maxX0, VW - Math.max(36, half));
    if (ux > 0) k = Math.min(k, (maxX - cx) / ux); if (ux < 0) k = Math.min(k, (minX - cx) / ux);
    if (uy > 0) k = Math.min(k, (maxY - cy) / uy); if (uy < 0) k = Math.min(k, (minY - cy) / uy);
    x = cx + ux * k; y = cy + uy * k; angle = Math.atan2(dy, dx);
    // it keeps clear of the tiles of my own field on screen: slid along the edge to the nearest free spot (hidden when none is)
    const mine = g.field().mine.map((o) => local(v, tileCenter(o.tx), tileCenter(o.ty)));
    const reach = 36 + 14 * (v.scale || 1) / u;
    const spot = edgePointerSpot({ x, y, edge: { minX, maxX, minY, maxY }, blocked: (sx, sy) => mine.some(([tx, ty]) => Math.abs(tx - sx) < reach && Math.abs(ty - sy) < reach) });
    if (!spot) { ar.classList.add('hidden'); return; }
    x = spot.x; y = spot.y;
  }
  ar.style.transform = `translate(${Math.round(x - 36)}px, ${Math.round(y - 36)}px)`;
  const q = Math.round(angle * 16);
  if (cache.arq !== q) {
    cache.arq = q;
    const c = fit(ar.querySelector('canvas'), 72, 72);
    c.clearRect(0, 0, 72, 72);
    c.fillStyle = INK; poly(c, ngon(36, 36, 31, 31, 14, rng(8), 0.03), rng(9), 0.8, 0.1, 6); c.fill();
    c.strokeStyle = PAPER; c.lineWidth = 1.6; c.beginPath(); c.arc(36, 36, 27, 0, 7); c.stroke();
    const a = q / 16;
    P.hand(c, 36 - Math.cos(a) * 2, 36 - Math.sin(a) * 2, 2.9, 1, 'paper', a);
  }
  const place = T.goalPlaceNamed(g.goal, MARKETS), dist = T.pacesWalk(Math.hypot(t.x - me.x, t.y - me.y));   // the way the margin writes a distance
  const d = place ? `${place} ${dist}` : dist;
  ar.title = place ? `${place}: click to walk there (E)` : 'Click to walk there (E)';
  const b = ar.querySelector('b');
  set('ard', d, b); b.style.display = d ? '' : 'none';
}

// ------------------------------------------------------------ the goal line's two passing words
// Before the goal's own words, for a while: what a refusal needs the eye for (a held F stopped by a spent kind of seed), and on a long walk
// with the scythe in hand that the road has seeds (once per walk, and never again to a player who has swung on a walk).
// (Queen Anastasia's arrival is a goal of its own: goals.js.)
const LINE_SAID_MS = 6000, HINT_MS = 8000, GOAL_LONG = 60;
let lineSaid = null, hintWalk = null, hintAt = 0;
function goalLine(g, goal) {
  const now = performance.now();
  if (lineSaid && now < lineSaid.until) return lineSaid.text;
  const w = g.goalWalk, place = w && w.id === 'queen' ? T.NAMES.queen : w && w.id !== 'crop' ? T.goalPlaceNamed(goal, MARKETS) : '';
  if (w && place && place !== 'Crop' && g.tool === TOOL.SCYTHE) {
    const left = Math.hypot(w.dest.x - g.me.x, w.dest.y - g.me.y) / 100;
    if (hintWalk !== w && walkHintDue({ walking: true, left, swungOnWalk: !!g.walkSwung, hinted: false })) { hintWalk = w; hintAt = now; }
    if (hintWalk === w && now - hintAt < HINT_MS && left >= 10 && !g.walkSwung) return T.walkHint(place, left, touch);
  }
  return T.goalText(goal, touch);
}

// The edge pointer's second use: Queen Anastasia, for a while after she arrives somewhere, when she is out of the picture. Not a goal.
let qar = null;
function placeQueenArrow(g, v) {
  const q = visitors.queen;
  if (!qar) {
    qar = $('#goal-arrow').cloneNode(true); qar.id = 'queen-arrow'; qar.classList.add('queen'); qar.querySelector('canvas').addEventListener('click', () => { if (g.walkToQueen()) notice(T.UI.mapWalk.queen, 'maphint'); });
    $('#goal-arrow').after(qar);
  }
  const me = g.me, [px, py] = q ? local(v, q.x, q.y) : [0, 0], VW = v.VW / uiScale(), VH = v.VH / uiScale();
  const minX = phone ? 146 : 190, maxX0 = VW - (phone ? 104 : 48), minY = phone ? 166 : 50, maxY = VH - (phone ? 200 : 110);
  const onScreen = px > minX && px < maxX0 && py > minY + 40 && py < maxY;
  const seedsOpen = !$('#seedbar').classList.contains('hidden');
  // her pointer waits for the goal line's own while she is the goal, stays while a walk to her goes on, and goes when it ends
  const walking = !!g.goalWalk && g.goalWalk.id === 'queen', isGoal = !!g.goal && g.goal.id === 'queen';
  const shown = !!q && (g.now < visitors.queenPointUntil || walking) && !isGoal && !onScreen && !seedsOpen && Math.hypot(q.x - me.x, q.y - me.y) > 300;   // near her, the picture shows her
  qar.classList.toggle('hidden', !shown);
  if (!shown) return;
  const cx = VW / 2, cy = VH / 2 - 20, dx = px - cx, dy = py - cy, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
  const half = (qar.querySelector('b').offsetWidth || 0) / 2 + 6, maxX = Math.min(maxX0, VW - Math.max(36, half));
  let k = 1e9;
  if (ux > 0) k = Math.min(k, (maxX - cx) / ux); if (ux < 0) k = Math.min(k, (minX - cx) / ux);
  if (uy > 0) k = Math.min(k, (maxY - cy) / uy); if (uy < 0) k = Math.min(k, (minY - cy) / uy);
  let x = cx + ux * k, y = cy + uy * k;
  // the goal's own pointer is not covered: hers waits where they would meet
  const gar = $('#goal-arrow'), m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(gar.style.transform || '');
  if (!gar.classList.contains('hidden') && m && Math.hypot(+m[1] + 36 - x, +m[2] + 36 - y) < 90) {
    // slid along the edge to clear it: down or up on a side edge, left or right on the top or bottom
    const side = Math.abs(x - minX) < 2 || Math.abs(x - maxX) < 2, gx = +m[1] + 36, gy = +m[2] + 36;
    if (side) y = gy + (y >= gy ? 84 : -84); else x = gx + (x >= gx ? 84 : -84);
    y = Math.min(maxY, Math.max(minY, y)); x = Math.min(maxX, Math.max(minX, x));
  }
  qar.style.transform = `translate(${Math.round(x - 36)}px, ${Math.round(y - 36)}px)`;
  const a = Math.atan2(dy, dx), qq = Math.round(a * 16);
  if (cache.qarq !== qq) {
    cache.qarq = qq;
    const c = fit(qar.querySelector('canvas'), 72, 72);
    c.clearRect(0, 0, 72, 72);
    c.fillStyle = INK; poly(c, ngon(36, 36, 31, 31, 14, rng(8), 0.03), rng(9), 0.8, 0.1, 6); c.fill();
    c.strokeStyle = RED; c.lineWidth = 2.2; c.beginPath(); c.arc(36, 36, 27, 0, 7); c.stroke();
    const aa = qq / 16;
    P.hand(c, 36 - Math.cos(aa) * 2, 36 - Math.sin(aa) * 2, 2.9, 1, 'paper', aa);
    P.crown(c, 36, 12, 1.5, true);   // the only crown in the game, on the disc's top edge
  }
  const d = T.QUEEN.pointer(Math.round(Math.hypot(q.x - me.x, q.y - me.y)));
  qar.title = `${T.QUEEN.tag}: click to walk there`;
  set('qard', d, qar.querySelector('b'));
}

// ------------------------------------------------------------ the map
function drawMap(g) {
  const cv = $('#map'), me = g.me, b = g.blessing, f = g.field();
  const w = cv.clientWidth || 140, h = cv.clientHeight || 140;
  const key = [g.marketsWanting().join(''), g.home ? `${Math.round(g.home.x / 100)},${Math.round(g.home.y / 100)}` : '', Math.round(me.x / 60), Math.round(me.y / 60), visitors.queen ? `q${visitors.queen.key}` : '', b.known ? `${Math.round(b.x)},${Math.round(b.y)}` : '', f.mine.length, w, h, density(), g.blessingState().inside, T.UI.blessingReach(g.blessingState())].join();
  if (key === mapState.key) return;
  mapState.key = key;
  const c = fit(cv, w, h);
  c.clearRect(0, 0, w, h);
  P.map(c, 0, 0, w, h, {
    me: [me.x / WORLD, me.y / WORLD], bless: b.known ? [b.x / WORLD, b.y / WORLD] : null, blessIn: g.blessingState().inside, reach: T.UI.blessingReach(g.blessingState()),
    wanting: g.marketsWanting(), field: g.home ? [g.home.x / WORLD, g.home.y / WORLD] : null,
    hamlets: MARKETS.map((m) => [m.x / WORLD, m.y / WORLD]), markets: MARKETS.map((m) => [m.x / WORLD, m.y / WORLD]), church: [CHURCH.x / WORLD, CHURCH.y / WORLD], castle: [CASTLE.x / WORLD, CASTLE.y / WORLD],
    queen: visitors.queen ? [visitors.queen.x / WORLD, visitors.queen.y / WORLD] : null,
    plants: f.mine.slice(0, 64).map((o) => [(o.tx * 25) / WORLD, (o.ty * 25) / WORLD]), ground: '#4a5a4c',
  });
}

// ------------------------------------------------------------ every frame
const costs = [];
// Milliseconds of script per call of update, for the performance checks: { n, p50, p95, max }.
export function cost() {
  const a = costs.slice().sort((x, y) => x - y), q = (p) => +(a[Math.min(a.length - 1, Math.floor(a.length * p))] || 0).toFixed(3);
  return { n: a.length, p50: q(0.5), p95: q(0.95), max: q(1) };
}

export function update(g, v) {
  const t0 = performance.now();
  updateNow(g, v);
  costs.push(performance.now() - t0);
  if (costs.length > 600) costs.shift();
}

function updateNow(g, v) {
  const now = g.now / 1000;
  frameMs = v.lastDt || frameMs;
  $('#hud').classList.remove('hidden');
  const b = g.blessingState();
  const gone = !$('#gone').classList.contains('hidden');
  if (gone !== goneOn) { goneOn = gone; mo.key = ''; }
  drawMoon(g, b, now);
  placeArrow(g, v);
  placeQueenArrow(g, v);
  if (v.setLift) v.setLift(liftNow);
  if (lastRankup && performance.now() - lastRankup > (document.body.classList.contains('shop-open') ? 5200 : 3200)) { lastRankup = 0; $('#rankup').classList.add('hidden'); }
  actionButton(g);
  // a phone's slip is asked for by a walk that ends here: noticed every frame, since the walk's last steps take a fraction of a second
  if (!shopAsked && g.sellable()) shopAsked = slipAsked({ asked: false, dest: g.walkDest(), here: g.placeHere() });
  if (g.now - slowAt < 250) return;
  slowAt = g.now;
  slow(g, b);
}

// The round button does what F does, so it shows the tool F would use (the goal's when its tile is in reach, else the hand's), every
// frame: the label must never lag behind the press.
function actionButton(g) {
  const action = $('#action');
  action.classList.toggle('ready', g.swingReady());
  const reap = g.reapCount();
  set('action', g.reapAll ? T.UI.reapStop(reap) : reap > 0 ? T.UI.reapAll(reap) : T.UI.actions[g.tool] || '', $('#action-t'));
}

// Text, bars and the map: a few times a second is enough.
function slow(g, b) {
  const f = g.farm, inv = f.inv, w = g.wantState(), land = g.restoration();
  set('coins', inv.coins.toLocaleString('en-US'), $('#coins'));
  set('rankn', T.NAMES.ranks[inv.rank], $('#l-rank .rn')); set('rankp', T.UI.rankPoints(inv.points, inv.pointsNext, inv.rank), $('#l-rank .rp')); $('#l-rank').title = T.UI.rankTitle(inv.rank, inv.points, inv.pointsNext);
  const from = RANK_POINTS[inv.rank];
  $('#rank-bar i').style.width = `${Math.round(100 * (inv.rank >= 7 ? 1 : Math.min(1, (inv.points - from) / Math.max(1, inv.pointsNext - from))))}%`;
  if (set('seal', `${inv.rank}:${phone}:${density()}`, $('#seal'))) { const sz = phone ? 36 : 46; P.seal(fit($('#seal'), sz, sz), sz / 2, sz / 2, sz / 46, inv.rank); }
  set('plots', T.UI.plotsLine(inv.plotUsed, inv.plotCap), $('#l-plots'));
  set('grace', inv.grace > 0 ? T.UI.graceLine(inv.grace, f.graceCap(), inv.grace >= GRACE_PER_TILE ? g.useGrace : null, GRACE_PER_TILE) : '', $('#l-grace')); $('#l-grace').title = T.UI.graceTitle(inv.grace, GRACE_PER_TILE);
  set('bsecs', b.known ? secsText(b.secsLeft) : '', $('#bless-secs'));
  $('#bless-secs').dataset.label = b.known ? T.UI.blessingMoves : '';
  // a phone has two short lines under the moon (how far, and whether to tap it); the desktop's sentence and hint
  set('btext', phone ? T.UI.blessingShort(b) : T.UI.blessingLine(b), $('#bless-text'));
  const reach = T.UI.blessingReach(b);
  set('bhint', phone ? T.UI.blessingShortHint(b) : reach ? T.UI.blessingHint : '', $('#bless-hint'));
  $('#moon').title = b.known && !b.inside ? T.UI.blessingHint : '';
  $('#bless').classList.toggle('soon', b.secsLeft <= 10);
  // what the living want now: a small crop, then words
  const wk = `${w.market}:${w.crop}:${Math.floor(w.secsLeft / 5)}`;
  if (cache.want !== wk) {
    cache.want = wk;
    const lw = $('#l-want');
    lw.innerHTML = ''; lw.title = T.UI.wantLine(w);
    const [l1, l2] = T.UI.wantShort(w), box = document.createElement('span'), a = document.createElement('b'), b = document.createElement('i');
    a.textContent = l1; b.textContent = l2; box.append(a, b);
    lw.append(icon(26, 26, (x) => P.crop(x, 13, 14, 0.6, w.crop, true)), box);
  }
  updateTools(g);
  const goal = g.goal;
  $('#goal').classList.toggle('hidden', !goal);
  if (goal) {
    const line = goalLine(g, goal);
    set('goal', line, $('#goal-text'));
    $('#goal').classList.toggle('long', line.length > GOAL_LONG);   // more than two lines of the desktop's box: smaller type, three lines (a phone's wraps freely)
    porterSaid(g, goal);
    const key = touch ? '' : goalKeyText(g, goal);
    set('gkey', key, $('#goal-key'));
    $('#goal-key').classList.toggle('hidden', !key);
    // a phone: the tool to take, as a small picture (the line wants a tool that is not in hand)
    const take = touch ? g.goalToolToTake() : null, pic = $('#goal-pic');
    if (set('gpic', `${take}`, pic)) { pic.innerHTML = ''; if (take !== null) pic.append(take === TOOL.SEEDS ? icon(36, 32, (x) => { P.seedsack(x, 10, 19, 0.5); P.crop(x, 14, 11, 0.62, goal.seed || g.seedCrop, false); }) : take === TOOL.CAN ? icon(36, 32, (x) => P.can(x, 15, 17, 0.62)) : icon(36, 32, (x) => P.scythe(x, 18, 17, 0.8))); }
    pic.classList.toggle('hidden', take === null);
    // a far market: the same line offers a porter, who takes the crops where the player stands, for half
    const porter = goal.id === 'sell' && goal.params.porter > 0 ? goal.params.porter : 0, pb = $('#goal-porter');
    pb.classList.toggle('hidden', !porter); $('#goal').classList.toggle('has-porter', !!porter);
    if (porter) { set('gporter', T.UI.porterButton(porter) + (touch ? '' : ` (${T.UI.porterKey})`), pb); pb.title = T.UI.porterTitle(porter); }
    const gp = goal.progress;
    $('#goal-bar').classList.toggle('hidden', !gp);
    if (gp) $('#goal-bar i').style.width = `${Math.round(100 * Math.min(1, gp.have / Math.max(1, gp.need)))}%`;
  }
  const sell = g.sellable();
  if (!sell) { shopClosed = false; shopAsked = false; }
  else dismissNotice('walkto');   // arrived: "Walking to the market" is no longer true
  const it = g.intent, holding = !!((g.hold && !g.hold.stopped) || it.swing || it.actAhead || it.actTile);
  const open = market.update(g, senderNow(), shopClosed || !slipShown({ sellable: !!sell, closed: false, walking: walkingNow(g), phone, holding, asked: shopAsked }));
  document.body.classList.toggle('shop-open', open);
  const tab = slipTabShown({ sellable: sell, closed: shopClosed || !shopAsked });
  $('#slip-tab').classList.toggle('hidden', !tab);
  if (tab) set('slipTab', T.UI.slipOpen(sell.shop === 1), $('#slip-tab'));
  // on a phone the player stands above the slip, not under it
  liftNow = 0;
  if (phone && open) liftNow = slipLift({ slipTop: $('#shop').getBoundingClientRect().top, height: innerHeight });
  if (!open && shopMode) blurShop();
  if (helpOpen) helpMore();
  if (helpOpen) set('helpStats', T.UI.stats(g.me, g.others.size, g.net.ping, 1000 / Math.max(1, frameMs)), $('#help .stats'));
  // the margin says the castle is whole for 20 s after the eighth step, before it names the work in hand
  const wholeNow = performance.now() - wholeAt < 20000;
  set('castle', wholeNow ? T.UI.castleWholeLine : phone ? T.UI.castleShort(land.stage, land.max, land) : T.UI.castleLine(land.stage, land.max, land), $('#castle-t'));
  // the work in hand's crop (castle whole and 20 s after it): its picture and the sentence, a phone's shorter
  const cc = $('#castle-crop'), wkc = land.work && !wholeNow ? land.work : null;
  if (set('castlecrop', wkc ? `${wkc.crop}:${wkc.landmark}:${phone}` : '', cc)) {
    cc.innerHTML = '';
    if (wkc) { const sp = document.createElement('span'); sp.textContent = phone ? T.UI.castleCropShort(land) : T.UI.castleCrop(land); cc.append(icon(26, 26, (x) => P.crop(x, 13, 14, 0.6, wkc.crop, true)), sp); }
  }
  cc.classList.toggle('hidden', !wkc); document.body.classList.toggle('work-crop', !!wkc);
  $('#l-castle').title = land.work ? '' : T.UI.castleQueenTitle;   // before the castle is whole: when she comes
  // Queen Anastasia: a line in the margin for as long as she is about, and a click walks to her
  const qline = $('#l-queen'), qs = visitors.queen;
  qline.classList.toggle('hidden', !qs);
  if (qs) {
    set('queenline', T.UI.queenLine(qs.key), $('#queen-t'));
    qline.title = T.UI.queenTitle;
    qline.style.top = phone ? `${$('#l-castle').offsetTop + $('#l-castle').offsetHeight + 8}px` : '';
  }
  if (phone) $('#hud').style.setProperty('--top-h', `${$('#top').offsetHeight}px`);   // the rank may take two lines: the goal line goes under it
  set('castlego', T.UI.castleBar(land.toNext), $('#castle-go'));
  $('#castle-bar i').style.width = `${Math.round(100 * land.frac)}%`;
  $('#castle-bar').classList.toggle('tick', performance.now() < (cache.tickUntil || 0));
  drawMap(g);
  const action = $('#action');
  const first = firstScreen({ phone, veteran: !!g.veteran, harvests: g.stats.harvests, sales: g.stats.sales, blessingNear: b.known && (b.inside || b.edge < 500), offering: f.hasOffering() || g.offerPoints() >= 1 });
  document.body.classList.toggle('calm-top', !first.top); document.body.classList.toggle('calm-castle', !first.castle); document.body.classList.toggle('calm-bless', !first.blessing);
  action.classList.toggle('ask', !!goal && touch && ['swing', 'harvest', 'plant', 'water', 'grow', 'blessing'].includes(goal.id));
}

const secsText = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
