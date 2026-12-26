// Wires net, Predictor, World, render and input. Task 14 plugs in through `ctx`:
//   ctx.handlers[op] = (frame) => ...   extra server frames (SCORES, PAINT_WINDOW, RESULT, ...)
//   ctx.onTick.push((localTick) => ...) once per 50 ms local tick, after movement
//   ctx.overlays.push((g, view) => ...) drawn after the fog (HUD, paint, throws)
import { decode, enc } from './proto.js';
import { connect } from './net.js';
import { Predictor, creditTicks } from './predict.js';
import { HotspotForecast } from './forecast.js';
import { World, observe, isSnowman, matchHits, firstUnseen, ROLE_WINDOW } from './world.js';
import { draw, pxPerUnit } from './render.js';
import { PixelScreen, pixelScale } from './pixel/screen.js';
import { drawText } from './pixel/font.js';
import { Animator } from './pixel/anim.js';
import { Fx } from './pixel/fx.js';
import { Crt, PRESETS, degrade, drawBezel, frameInset, frameStats } from './pixel/crt.js';
import { loadSettings, saveSettings, menuRows, pickRow, drawMenu } from './pixel/settings.js';
import { titleScreen, toast, TEAMS } from './ui.js';
import { PaintCanvas } from './paint.js';
import { Throws, SPLAT_R, landing, FLIGHT_MS } from './throws.js';
import { Hud, fmtClock, selfPopups, leavesTracks, pickedAtNext, meltWarnDue, meltedBy, crownRefusal, isVolunteer, crownBackAt, recrown, crownWaitDone } from './hud.js';
import { sound, sting, jingle, mute, chip } from './audio.js';
import { penta, climb, kick, shakeAt, addSpirit, drawSpirits, queenFor, drawBlizzard, SPIRIT_MS, SLEIGH_MS } from './juice.js';
import { ROLE, RULES, THREAT, decodeFlags, passAt, inEffectRange, refillIn } from './roles.js';
import { Reconnect } from './reconnect.js';
import { pingKind, addPing, drawPings, pingReady, WAIT_MS } from './pings.js';
import { plateText, popAlpha } from './render.js';
import { load, save, merge, earn, roundEnd, shelfHtml, browserStore, stampName } from './stamps.js';

const TICK_MS = 50, HOTSPOT_EVERY = 1200, DIRS = 64, MAX_CATCHUP = 200;
const AHEAD = RULES.effect - 1; // a throw without the mouse lands this far along your last heading: AIM rounds to whole units, and 80 on a diagonal rounds to 80.6, out of hit range

export const ctx = {
  net: null, world: new World(), predictor: null, forecast: null,
  // pickedAt: your present's pickup tick; lastPick: your last pickup this round; outAt: the tick you went out
  self: { id: 0, name: '', team: 0, role: ROLE.ELF, gift: false, out: false, x: 0, y: 0, snowman: false, pickedAt: null, lastPick: null, outAt: null, e: {} },
  drop: null, serverTick: 0, serverTickAt: 0, // latest TICK_END and the local time it arrived
  scores: null, // the latest decoded SCORES
  handlers: {}, onTick: [], overlays: [],
};

const canvas = document.getElementById('game');
const g = canvas.getContext('2d');
const newCanvas = () => document.createElement('canvas');
const screen = new PixelScreen(newCanvas); // the world in art pixels, scaled up by a whole number
const anim = new Animator(); // every player's sprite pose, one step a frame
const fx = new Fx(); // wraps, freezes, topples, suit-ups, crownings and wins, from World transitions and your own flags
let fxRing = 0, winRound = -1; // the next World transition to show; the round whose win showed its confetti
const keys = new Set();
const KEYMAP = { w: 'u', arrowup: 'u', s: 'd', arrowdown: 'd', a: 'l', arrowleft: 'l', d: 'r', arrowright: 'r' };
const inField = (e) => /^(INPUT|TEXTAREA)$/.test(e.target?.tagName) || e.ctrlKey || e.metaKey; // typing a name, or a browser shortcut
const typing = (e) => !ctx.predictor || inField(e);
addEventListener('keydown', (e) => { const k = KEYMAP[e.key.toLowerCase()]; if (k && !typing(e)) { keys.add(k); e.preventDefault(); } });
addEventListener('keyup', (e) => { const k = KEYMAP[e.key.toLowerCase()]; if (k) keys.delete(k); });

// 0..63 for a heading (64 evenly spaced directions), -1 for none. y grows downward on screen and in the world.
export function dirIndex(dx, dy) {
  if (!dx && !dy) return -1;
  return Math.round((Math.atan2(dy, dx) / (2 * Math.PI)) * DIRS + DIRS) % DIRS;
}
const dirVec = (i) => (i < 0 ? [0, 0] : [Math.cos((i * 2 * Math.PI) / DIRS), Math.sin((i * 2 * Math.PI) / DIRS)]);

// ---- game layer: paint, throws, HUD, sound ----
const paintCv = Object.assign(document.createElement('canvas'), { width: 400, height: 400 });
const paint = new PaintCanvas(paintCv.getContext('2d'));
const hud = new Hud((id) => (id === ctx.self.id ? ctx.self.name : ctx.world.players.get(id)?.name || ctx.world.known.get(id) || ''), sting);
const estTick = () => ctx.serverTick + (performance.now() - ctx.serverTickAt) / TICK_MS;
let useSeq = 0, curStart = null, holding = false, mouse = null, aimWorld = null; // curStart: the round's start at the last TICK_END
let selfWas = null; // your {role, gift, out} at the previous TICK_END, for pop-ups
let selfAt = null, crownAt = -Infinity; // your position at the last TICK_END (where the server lands your throw); the tick your last C went
// The crown across a drop: the round start when you dropped as your team's volunteer Queen, else null; true from the C
// a restore sends until your TICK_END shows it worked or a SCORES shows a teammate holds it. armedAt: a carrier's first C (ms).
let crownBack = null, crownWait = false, armedAt = -Infinity, deliveredYet = false; // deliveredYet: this round
const volunteer = () => isVolunteer(!!ctx.scores?.volunteer, ctx.self.role, crownAt, ctx.scores?.tick ?? hud.start);
// Your latest landing that can still confirm hits: one is enough, since the 20-tick cooldown outlasts the 8-tick window.
let mine = null, hitSoundTick = -1;
const toppleAt = [-Infinity, -Infinity, -Infinity, -Infinity]; // by the toppled Queen's team: your last TOPPLED! pop-up for her
// payoff juice (juice.js): the camera shake (none under reduced motion), the hit and delivery ladders, and spirits in flight
let blizzardAt = -Infinity, blizzardRound = -1; // the shared Blizzard's start (ms) and the round it was for
const sh = { amp: 0, at: 0 }, combo = { n: 0, at: -Infinity }, chain = { n: 0, at: -Infinity }, spirits = [], still = matchMedia('(prefers-reduced-motion: reduce)');
const HURT = { 'Frozen 3s': 'freeze', 'Frozen 3s · present dropped': 'freeze', 'Wrapped! Back to Elf': 'wrap', 'Melted! 10s': 'topple' }; // your own pop-ups that shake the screen
const loud = (x, y) => Math.max(0, 1 - Math.hypot(x - ctx.self.x, y - ctx.self.y) / 300); // a sound's volume by its distance from you
// TOPPLED! from local detection or your TOPPLE event, whichever comes first (a SCORES covers 40 ticks). One per toppled
// Queen: a team's Queen melts for 200 ticks, so a topple of another team's Queen right after gets its own.
const toppled = (tick, team) => { if (tick - toppleAt[team & 3] >= RULES.melt) { toppleAt[team & 3] = tick; hud.popup('TOPPLED!', performance.now()); stamp({ kind: 'topple' }); } };
// The snow-globe shelf (stamps.js): a NEW pop-up and a chime for each stamp an event unlocks
const store = browserStore(), shelf = load(store);
// Picture settings (Esc or P): the CRT preset and the TV edge, applied live and kept. While the menu is open it takes
// every key and click first (window capture), so arrows and Space do not move or throw.
const crt = new Crt(newCanvas);
let pic = loadSettings(store), menu = null, menuBoxes = []; // menu: the highlighted row while open
let crtPerf = { level: 0, slowMs: 0 }, fps = 60, lastFrameAt = 0;
// ?perf=1 logs fps and frame ms (the gap between frames, and the work inside one) at p50 and p99 every 5 s
const perf = new URLSearchParams(location.search).has('perf') ? { gaps: [], work: [], at: 0 } : null;
const pickPic = (i) => { pic = pickRow(pic, i); saveSettings(store, pic); };
addEventListener('keydown', (e) => {
  const k = e.key;
  if (!menu && (k === 'Escape' || k.toLowerCase() === 'p') && !e.repeat && !typing(e)) { menu = { sel: Math.max(0, menuRows(pic).indexOf(pic.preset)) }; keys.clear(); holding = false; }
  else if (!menu) return;
  else if (k === 'Escape' || k.toLowerCase() === 'p') menu = null;
  else if (k === 'ArrowUp' || k === 'ArrowDown' || k === 'w' || k === 's') {
    const n = menuRows(pic).length, d = k === 'ArrowUp' || k === 'w' ? -1 : 1;
    menu.sel = (menu.sel + d + n) % n;
    if (menu.sel < n - 1) pickPic(menu.sel); // landing on a preset shows it at once
    chip.sfx('select');
  } else if (k === 'Enter' || k === ' ' || k === 'ArrowLeft' || k === 'ArrowRight') { pickPic(menu.sel); chip.sfx('select'); }
  e.preventDefault(); e.stopPropagation();
}, true);
addEventListener('pointerdown', (e) => {
  if (!menu) return;
  const x = e.clientX * (devicePixelRatio || 1), y = e.clientY * (devicePixelRatio || 1);
  const i = menuBoxes.findIndex((b) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h);
  if (i >= 0) { menu.sel = i; pickPic(i); chip.sfx('select'); }
  e.preventDefault(); e.stopPropagation();
}, true);
function stamp(ev) {
  if (!ev) return;
  merge(shelf, load(store));
  const got = earn(shelf, ev);
  save(store, shelf);
  for (const id of got) { hud.popup(`NEW snow globe: ${stampName(id)}`, performance.now()); jingle(1046.5, 1, true); }
}
function landed(tick, tier, from, to, aimed) {
  mine = null;
  if (aimed && Math.hypot(to[0] - from[0], to[1] - from[1]) > RULES.effect) return; // beyond 80 units it only paints
  let target, best = THREAT;
  if (!aimed) { // the server lands an unaimed throw on the nearest enemy within 60 units
    for (const p of ctx.world.players.values()) {
      const q = p.s?.at(-1), d = q && p.team !== ctx.self.team ? Math.hypot(q.x - from[0], q.y - from[1]) : Infinity;
      if (d <= best) { best = d; target = p.id; }
    }
    if (target === undefined) return;
  }
  mine = { tick, x: to[0], y: to[1], r: SPLAT_R[tier - 1] * 25 + 8, role: ctx.self.role, target };
  confirmHits(tick);
}
// Runs on your landing's TICK_END and on every STATE after it: a victim's STATE can come before or after it.
function confirmHits(tick) {
  if (mine && tick > mine.tick + ROLE_WINDOW) mine = null;
  if (!mine) return;
  const hits = matchHits(mine, ctx.world.transitions, ctx.self.team), now = performance.now();
  for (const h of hits) {
    const e = ctx.world.players.get(h.id);
    if (e) e.flashAt = now;
    hud.hit(mine.tick, h, now);
    kick(sh, h.kind, now);
    if (h.kind === 'topple') toppled(mine.tick, e?.team);
  }
  if (hits.length && tick !== hitSoundTick) { hitSoundTick = tick; sound(hits[0].kind); jingle(penta(climb(combo, now)), 0.6, true); } // one per tick, whatever the victim count
}
// A present gone from a carrier of `team` at (x, y): with that team's Queen in reach it was delivered (else it melted), and a
// spirit flies to her. Your team's deliveries jingle as it lands, a step up the ladder each. own: your own delivery.
function delivered(team, x, y, own = false) {
  const q = queenFor([...ctx.world.players.values(), ctx.self], team, x, y), now = performance.now();
  if (!q) return;
  const p = q.s?.at(-1) ?? q;
  addSpirit(spirits, [x, y], [p.x, p.y], team, now);
  if (team === ctx.self.team) { const hz = penta(climb(chain, now)), v = loud(x, y); setTimeout(() => jingle(hz, v, own), SPIRIT_MS); }
}
// Santa lifts off from (x, y) with a load for `team`, its loads-th in a row: a spirit rises from the ring to the sleigh,
// and for your team a jingle a step higher for each load in the streak.
function lifted(team, x, y, loads) {
  addSpirit(spirits, [x, y], [x, y - 400], team, performance.now(), SLEIGH_MS);
  if (team === ctx.self.team) setTimeout(() => jingle(penta(2 * loads), 1, true), SLEIGH_MS);
}
// A player going out or changing role, once per change: out is a freeze (a Queen topples), a role flip is fx.flip's.
function showFlip(id, was, cur, x, y) {
  const now = performance.now();
  if (cur.out && !was.out) fx.hit(cur.role === ROLE.QUEEN ? 'topple' : 'freeze', x, y, now);
  else if (cur.role !== was.role) fx.flip(id, was.role, cur.role, x, y, now);
}
// Every World transition recorded since the last STATE (others; you are never in STATE), each shown once.
function showTransitions() {
  const w = ctx.world, ring = w.transitions;
  for (fxRing = firstUnseen(fxRing, w.ringAt, ring.length); fxRing < w.ringAt; fxRing++) {
    const t = ring[fxRing % ring.length];
    showFlip(t.id, { role: t.role, out: false }, { role: t.after, out: t.out }, t.x, t.y);
  }
}
const throws = new Throws({
  send: (...f) => ctx.net.send(...f), now: estTick, seq: () => ++useSeq,
  pos: () => (ctx.predictor ? ctx.predictor.position() : [NaN, NaN]),
  onFire(e) {
    const isSelf = e.id === ctx.self.id, p = isSelf ? selfAt : ctx.world.players.get(e.id)?.s?.at(-1); // yours fires on its landing tick's TICK_END
    if (!p) return;
    const from = Array.isArray(p) ? p : [p.x, p.y], a = throws.lastAim, aim = isSelf && a && estTick() - a.t < 12 ? [from[0] + a.dx, from[1] + a.dy] : null;
    const to = landing(from, e.octant, aim), now = performance.now();
    if (isSelf) landed(e.tick, e.tier, from, to, !!aim);
    paint.splat(to[0], to[1], SPLAT_R[e.tier - 1], e.team, e.tick);
    const fx = { from, to, team: e.team, tier: e.tier, name: ctx.world.players.get(e.id)?.name, own: isSelf }, f = isSelf ? throws.confirm(fx, now) : throws.addFx(fx, now);
    const vol = loud(to[0], to[1]);
    // others' whooshes and small splats are crowd noise: you hear your own throw, and anyone's Boulder and up as it lands
    if (!f.guessed && isSelf) sound('throw', vol * 0.6, true); // a guess played it at the key press
    if (isSelf || e.tier >= 4) setTimeout(() => sound(e.tier >= 5 ? 'avalanche' : 'splat', vol, isSelf), Math.max(0, f.t + FLIGHT_MS - now));
    if (e.tier === 6 && vol > 0.3) kick(sh, 'topple', now);
  },
});
const last = new Map(); // id -> [x, y, tick] of the previous STATE sample, to fill footprints between samples
const pings = []; // live quick-pings (pings.js)
// Fresh Snowfall, from whichever frame first shows the round changed (see Hud.roll)
const wiped = (changed) => { if (changed) { paint.wipe(); ctx.scores = null; mine = null; ctx.self.lastPick = null; deliveredYet = crownWait = false; } };
// What now (hud.think: the goal, arrow labels, director line, badge and top-centre slot) from your state, every 10th TICK_END
function think(tick) {
  if (tick < hud.thinkAt) return;
  const s = ctx.self, sc = ctx.scores, t = s.team, f = ctx.forecast, period = Math.floor(tick / HOTSPOT_EVERY);
  if (ctx.drop) share = paint.ringShare(ctx.drop.x, ctx.drop.y, ctx.drop.r); // one scan for the bar and the rush line, so their % agree
  let foeYeti = null, fd = 155; // the nearest enemy Yeti in view, for the director line
  for (const p of ctx.world.players.values()) {
    const q = p.s?.at(-1), d = q && p.role === ROLE.YETI && !p.out && p.team !== t ? Math.hypot(q.x - s.x, q.y - s.y) : Infinity;
    if (d <= fd) { fd = d; foeYeti = { x: q.x, y: q.y, team: p.team }; }
  }
  hud.think({
    tick, role: s.role, team: t, gift: s.gift, out: s.out, outAt: s.outAt, pickedAt: s.pickedAt, lastPick: s.lastPick, x: s.x, y: s.y,
    ring: ctx.drop, next: f ? f.at(period + 1) : null, pass: f && sc ? passAt(f, period) : null, queen: sc?.queen ?? null, suits: sc?.suits ?? 0,
    volunteer: volunteer(), stocking: sc?.stocking[t] ?? 0, target: sc?.target || '-', crowns: sc?.crowns[t] ?? 0, crownsToWin: hud.targets.crowns,
    foeYeti, crownsAll: sc?.crowns, share,
  });
}
Object.assign(ctx.handlers, {
  0xa0: (m) => { // a rejoin into a newer round moves the start without a wipe: its first delivery offers the crown again
    const was = hud.start;
    hud.hello(m);
    if (hud.start !== was) deliveredYet = crownWait = false;
  },
  0x82: (m) => { // dispatch already rolled the round, before the World update
    for (const r of m.recs) {
      const prev = last.get(r.id);
      if (leavesTracks(((r.flags >> 2) & 7) === 7, m.tick, hud.end)) paint.footprint(r.x, r.y, r.flags & 3, m.tick, prev && m.tick - prev[2] <= 8 ? prev : null);
      last.set(r.id, [r.x, r.y, m.tick]);
      throws.onFlags(r.id, r.flags, m.tick);
    }
    for (const d of ctx.world.drops) delivered(d.team, d.x, d.y);
    showTransitions();
    confirmHits(m.tick);
  },
  0x83: (m) => { for (const id of m.ids) last.delete(id); throws.onLeave(m.ids); },
  0x85: (m) => { throws.onResult(ctx.serverTick + 1, m.outcome); hud.onResult(m); }, // RESULT comes before that tick's TICK_END
  0x88: (m) => { if (m.opcode === 0x03) throws.reject(); }, // a USE too soon: no throw, so your guessed arc goes
  0x87: (m) => {
    selfAt = [m.x, m.y];
    throws.onFlags(ctx.self.id, m.flags, m.tick);
    wiped(hud.roll(m.tick));
    const s = ctx.self, cur = { role: s.role, gift: s.gift, out: s.out };
    if (curStart === null || hud.start === curStart) { // the wipe resets every role: no pop-ups
      // the server's stray test (second half of the period, over RULES.stray from the ring) on its own position
      const far = !!ctx.drop && m.tick % HOTSPOT_EVERY >= HOTSPOT_EVERY / 2 && Math.hypot(m.x - ctx.drop.x, m.y - ctx.drop.y) > RULES.stray;
      for (const t of selfPopups(selfWas, cur, far, meltedBy(s.pickedAt, m.tick))) { // s.pickedAt: still the pickup tick here
        hud.popup(t, performance.now());
        if (HURT[t]) kick(sh, HURT[t], performance.now());
        if (t === "Suit up! You're a Yeti") { stamp({ kind: 'suit' }); chip.sfx('suit'); }
        if (t === 'Delivered!') { // the first of the round offers the crown when no volunteer holds it
          delivered(s.team, m.x, m.y, true);
          chip.sfx('deliver');
          stamp({ kind: 'deliver', round: hud.start });
          if (!deliveredYet && !volunteer()) hud.offerCrown(m.tick, s.team);
          deliveredYet = true;
        }
      }
      if (selfWas && selfWas.role !== ROLE.QUEEN && cur.role === ROLE.QUEEN) chip.sfx('crown'); // crowned, by C or conscripted
    }
    const at = pickedAtNext(selfWas, cur, m.tick, s.pickedAt ?? null);
    if (at !== s.pickedAt) s.meltWarned = false; // a new present: warn again before it melts
    s.pickedAt = at;
    if (s.pickedAt != null) s.lastPick = s.pickedAt; // the next present comes 200 ticks after it
    s.outAt = cur.out ? (selfWas?.out ? s.outAt : m.tick) : null;
    if (!s.meltWarned && meltWarnDue(s.pickedAt, m.tick, hud.end)) { s.meltWarned = true; hud.popup('Present melts 0:15', performance.now()); }
    if (selfWas && curStart === hud.start) showFlip(s.id, selfWas, cur, m.x, m.y); // the wipe resets every role: no effect
    if (selfWas && selfWas.role !== cur.role) hud.thinkAt = -Infinity; // a new role: its badge and director line at once
    const done = crownWait && crownWaitDone(cur.role, decodeFlags(m.flags).throwing, !!ctx.scores?.volunteer, ctx.scores?.tick, crownAt);
    if (done) { if (done === 'taken') toast('A teammate took the crown while you were away'); crownWait = false; }
    selfWas = cur; curStart = hud.start;
    think(m.tick);
  },
  0xa1: (m) => {
    const near = (id) => { const p = ctx.world.players.get(id)?.s?.at(-1); return p && Math.hypot(p.x - ctx.self.x, p.y - ctx.self.y) <= 150; };
    wiped(hud.onScores(m, performance.now(), ctx.self.id, new Set(m.events.map((e) => e.id).filter(near))));
    if (m.tick >= hud.start) { // not a late one from before the wipe
      ctx.scores = m;
      stamp(roundEnd(m, hud, ctx.self.team));
      if (m.win && winRound !== hud.start) { winRound = hud.start; fx.win(m.win.team, performance.now()); }
      for (const e of m.events) if (e.kind === 7) lifted(e.team & 3, e.x, e.y, m.loads[e.team & 3]);
    }
    for (const e of m.events) {
      if (e.kind === 8 && e.id === ctx.self.id) toppled(m.tick, e.team >> 4); // shown already if detected locally
      if (e.kind === 9 && e.id === ctx.self.id) hud.popup('You sealed it! +500', performance.now());
      if (e.kind === 10 && e.id !== blizzardRound) { blizzardRound = e.id; blizzardAt = performance.now(); } // the announcer plays its sting
    }
  },
  // a window or minimap from before the wipe would repaint the old round
  0xa2: (m) => { wiped(hud.roll(m.tick)); if (m.tick >= hud.start) paint.applyWindow(m); },
  0xa3: (m) => { wiped(hud.roll(m.tick)); if (m.tick >= hud.start) paint.applyMinimap(m); },
  0xa4: (m) => wiped(hud.onBoard(m, ctx.serverTick + 1)), // reliable frames come before their tick's TICK_END
  0xa6: (m) => { addPing(pings, m, performance.now()); sound('ping', loud(m.x, m.y)); }, // ctx.self can lag the server (hidden tab)
});
let prevSelf = null;
ctx.onTick.push((t) => {
  const [x, y] = ctx.predictor.position();
  if (leavesTracks(ctx.self.out, t, hud.end)) paint.footprint(x, y, ctx.self.team, t, prevSelf);
  prevSelf = [x, y];
});
// overlays inside the pixel buffer: throw arcs and splats, pings, spirits, the blizzard
ctx.overlays.push((g, v) => {
  const now = performance.now();
  throws.draw(g, v, now, TEAMS.map((t) => t.color));
  drawPings(g, v, pings, now);
  drawSpirits(g, v, spirits, now);
  fx.draw(g, v, now);
  drawBlizzard(g, v, blizzardAt, now, still.matches);
});
// at full resolution over the presented buffer: the wait plate, the cursor with its cooldown ring, then the HUD
function drawTop(g, v, now, L) {
  if (now - waitAt < WAIT_MS && ctx.predictor) { // "wait" on an ink plate under your feet: a ping pressed inside its cooldown
    const u = Math.max(0.8, v.h / 1080);
    g.globalAlpha = popAlpha(now - waitAt);
    plateText(g, 'wait', v.sx(ctx.self.x), v.sy(ctx.self.y) + 13 * v.k + 16 * u, 14 * u, u);
    g.globalAlpha = 1;
  }
  if (mouse && ctx.predictor) {
    // every throw is aimed, and an aimed throw only hits within RULES.effect of you: a faint ring there, and a dashed cursor past it
    const cd = throws.cooldown(), near = !aimWorld || inEffectRange(ctx.self, aimWorld);
    g.globalAlpha = 0.25; g.setLineDash([6, 8]); g.strokeStyle = '#12202b'; g.lineWidth = 1.5;
    g.beginPath(); g.arc(v.sx(ctx.self.x), v.sy(ctx.self.y), RULES.effect * v.k, 0, 7); g.stroke();
    g.globalAlpha = 1; g.setLineDash(near ? [] : [5, 5]);
    g.strokeStyle = cd || !near ? 'rgba(18,32,43,0.5)' : '#12202b'; g.lineWidth = 3;
    g.beginPath(); g.arc(mouse[0], mouse[1], 16, 0, 7); g.stroke(); g.setLineDash([]);
    if (!near) { // the HUD's pixel font, under the cursor, or over it when that would run under the TV frame's bottom edge
      const s = Math.max(2, pixelScale(v.h) - 1), low = mouse[1] + 22 + 8 * s > v.h - (v.inset || 0);
      drawText(g, 'paints only', Math.round(mouse[0]), Math.round(low ? mouse[1] - 22 - 8 * s : mouse[1] + 22), { scale: s, color: '#12202b', outline: '#ffffff', align: 'center' });
    }
    if (cd) { g.strokeStyle = '#e0a800'; g.lineWidth = 5; g.beginPath(); g.arc(mouse[0], mouse[1], 16, -Math.PI / 2, -Math.PI / 2 + cd * 2 * Math.PI); g.stroke(); }
  }
  hud.draw(g, v, hudFrame(v, now), L);
}
// The HUD's view of a frame (makeCanvas: the role card's portrait), the same for its layout and its paint.
const hudFrame = (v, now) => ({ tick: estTick(), time: now, paint: paintCv, self: ctx.predictor ? ctx.self : null, next: v.next, drop: ctx.drop, makeCanvas: newCanvas });
// The buffer view b (render.draw's) at full resolution, S device px per buffer px.
function fullView(b, S, inset) {
  const you = b.you && { x0: b.you.x0 * S, y0: b.you.y0 * S, x1: b.you.x1 * S, y1: b.you.y1 * S, y2: b.you.y2 * S };
  const lift = b.lift && { w: b.lift.w * S, h: b.lift.h * S };
  return { w: canvas.width, h: canvas.height, k: b.k * S, sx: (x) => b.sx(x) * S, sy: (y) => b.sy(y) * S, cam: b.cam, next: b.next, you, inset, lift, S };
}
const track = (e) => { mouse = [e.clientX * (devicePixelRatio || 1), e.clientY * (devicePixelRatio || 1)]; };
canvas.addEventListener('pointermove', track);
canvas.addEventListener('pointerdown', (e) => { if (e.button === 0) { holding = true; track(e); } });
addEventListener('pointerup', () => { holding = false; });
addEventListener('keydown', (e) => { if (e.code === 'Space' && !typing(e)) { holding = true; e.preventDefault(); } });
addEventListener('keyup', (e) => { if (e.code === 'Space') holding = false; });
addEventListener('keydown', (e) => { // C: take your team's crown, or keep it as its conscript Queen; a carrier presses twice
  if (e.key.toLowerCase() !== 'c' || e.repeat || typing(e)) return;
  const s = ctx.self, now = performance.now(), no = crownRefusal(s.role, volunteer(), s.out, s.gift, now - armedAt < 2000);
  if (no) { toast(no, 2000); if (no.startsWith('C again')) armedAt = now; }
  else { ctx.net.send(enc.crown()); crownAt = estTick(); armedAt = -Infinity; hud.put('offer', null); hud.thinkAt = -Infinity; } // a conscript Queen's line turns at once
});
let pingAt = -Infinity, waitAt = -Infinity; // your last sent ping (estimated server tick); a press inside its cooldown (ms)
addEventListener('keydown', (e) => { // 1-4: a quick-ping to everyone within 150 units; the server takes one per 2 s
  const k = pingKind(e.code);
  if (!k || e.repeat || typing(e)) return;
  if (!pingReady(pingAt, estTick())) { waitAt = performance.now(); return; } // it would be dropped: say wait instead
  pingAt = estTick();
  ctx.net.send(enc.ping(k));
});
for (const ev of ['click', 'pointerup', 'keydown']) addEventListener(ev, () => chip.start()); // gestures, from the title's Play on: WebKit starts audio only in one; the first starts the music
addEventListener('keydown', (e) => { // M: sound off or on, on the title too (its toast says so)
  if (e.key.toLowerCase() === 'm' && !e.repeat && !inField(e)) toast(mute() ? 'Sound off (M)' : 'Sound on (M)', 1500);
});

let seq = 0, sentDir = -1, lastDir = 0, localTick = 0, lastTickAt = 0, disp = null, firstSnowmanShown = false;
let share = [0, 0, 0, 0]; // painted cells in Santa's ring by team, scanned (~200 cells) on the think cadence
// Leaving the window lets go of every key and a held throw, and stops you now: a hidden tab gets no frames, so pumpTicks
// would not send the stop, and the server keeps the last MOVE until you come back.
function letGo() {
  keys.clear(); holding = false;
  if (ctx.predictor && sentDir !== -1) { ctx.net.send(enc.move(++seq, 0, 0)); ctx.predictor.move(seq, 0, 0); sentDir = -1; }
}
addEventListener('blur', letGo);
document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); });

function onFrame({ op, view }) {
  try { dispatch(op, view); } catch (e) { console.error(`frame 0x${op.toString(16)} failed`, e); } // one bad frame must not close the socket
}

function dispatch(op, view) {
  const m = decode(op, view);
  if (!m) return;
  const w = ctx.world, s = ctx.self;
  switch (op) {
    case 0x81: { // WELCOME; after a drop, forget the old session's world (join() handed in its token)
      const back = rc.welcomed(performance.now());
      if (back) {
        ctx.handlers[0x83]({ ids: [...w.players.keys()] });
        ctx.world = new World();
        sentDir = -1; selfWas = null; mine = null;
        s.lastPick = s.pickedAt = s.outAt = null; // the old session's timers: the director line must not use them
        toast('Reconnected.');
      }
      s.id = m.id; s.name = m.name; s.x = m.x; s.y = m.y;
      ctx.predictor = new Predictor(m.x, m.y, m.tick);
      localTick = m.tick; lastTickAt = performance.now();
      ctx.serverTick = m.tick; ctx.serverTickAt = lastTickAt;
      hud.arm(m.tick, true); // the first-orders card
      break;
    }
    case 0xa0: // GAME_HELLO
      ctx.forecast = new HotspotForecast(m.seed);
      s.team = m.yourTeam & 3;
      break;
    case 0x82: // the round first: its wipe resets every role, and far players (a record every 4th tick) show it up to 3 ticks late
      wiped(hud.roll(m.tick));
      w.onState(m.tick, m.recs, m.tick >= hud.start + 4);
      break;
    case 0x83: w.onLeave(m.ids); break;
    case 0x84: w.onInfo(m.id, m.name); break;
    case 0x86: ctx.drop = { x: m.x, y: m.y, r: m.radius }; break;
    case 0x87: // TICK_END
      w.onTickEnd(m);
      ctx.serverTick = m.tick; ctx.serverTickAt = rc.heard = performance.now();
      if (ctx.predictor) {
        const n = ctx.predictor.reconcile(m); // ticks the clock was behind; see predict.js
        lastTickAt = creditTicks(lastTickAt, n, performance.now()); localTick += n;
        const d = decodeFlags(m.flags, s.role); // a throw showing keeps the role and the present, as in world.js
        Object.assign(s, { team: d.team, role: d.role, out: d.out, gift: d.throwing ? s.gift : d.gift, roof: m.layer === 1, throwing: d.throwing });
      }
      break;
    case 0xa5: // RESUME_TOKEN: in the join bundle, and again when a RESUME brought your team and merit back
      token = m.token;
      if (m.restored) { // Fresh Tracks are not kept
        // a volunteer Queen back in the round she dropped in (GAME_HELLO has set it) presses C again, as she did before
        crownWait = recrown(crownBack, hud.start);
        if (crownWait) { ctx.net.send(enc.crown()); crownAt = estTick(); }
        crownBack = null;
        toast(`Welcome back! ${crownWait ? 'Crown, team' : 'Team'} and merit kept; paint points restart.`);
      }
      break;
  }
  ctx.handlers[op]?.(m);
}

function pumpTicks(now) {
  if (!ctx.predictor) return;
  let behind = Math.floor((now - lastTickAt) / TICK_MS);
  if (behind > MAX_CATCHUP) { lastTickAt = now - TICK_MS * MAX_CATCHUP; behind = MAX_CATCHUP; }
  for (let i = 0; i < behind; i++) {
    const dx = (keys.has('r') ? 1 : 0) - (keys.has('l') ? 1 : 0), dy = (keys.has('d') ? 1 : 0) - (keys.has('u') ? 1 : 0);
    const d = dirIndex(dx, dy);
    if (d !== sentDir) { // at most one MOVE per tick, only on change
      const [vx, vy] = dirVec(d);
      if (Number.isFinite(vx) && Number.isFinite(vy)) {
        ctx.net.send(enc.move(++seq, vx, vy));
        ctx.predictor.move(seq, vx, vy);
        sentDir = d;
        if (d >= 0) lastDir = d; // where Space throws before the mouse moves
      }
    }
    ctx.predictor.tick();
    localTick++;
    lastTickAt += TICK_MS;
    const [x, y] = ctx.predictor.position();
    observe(ctx.self.e, localTick, x, y, true);
    for (const fn of ctx.onTick) fn(localTick);
  }
}

function frame(now) {
  requestAnimationFrame(frame);
  const dpr = devicePixelRatio || 1, W = Math.round(innerWidth * dpr), H = Math.round(innerHeight * dpr);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  pumpTicks(now);
  const s = ctx.self;
  if (ctx.predictor) {
    const [x, y] = ctx.predictor.position();
    const dt = Math.min(0.1, (now - (disp?.at ?? now)) / 1000);
    if (!disp || Math.hypot(disp.x - x, disp.y - y) > 300) disp = { x, y };
    else { const a = 1 - Math.exp(-dt / 0.04); disp.x += (x - disp.x) * a; disp.y += (y - disp.y) * a; } // ~100 ms to settle a correction
    disp.at = now;
    s.x = disp.x; s.y = disp.y;
    s.snowman = isSnowman(s.e, localTick);
    if (s.snowman && !firstSnowmanShown) { firstSnowmanShown = true; toast("You're a snowman. Move to thaw."); }
  }
  if (ctx.predictor && (mouse || holding)) { // the cursor in world units (else ahead of you), then auto-throw while held (throwAt checks the cooldown)
    const k = pxPerUnit(canvas.height), [ux, uy] = dirVec(lastDir);
    aimWorld = mouse ? [s.x + (mouse[0] - canvas.width / 2) / k, s.y + (mouse[1] - canvas.height / 2) / k] : [s.x + ux * AHEAD, s.y + uy * AHEAD];
    if (holding && throws.throwAt(aimWorld[0], aimWorld[1]) && !s.out) { // your arc and whoosh at once; the server's throw adopts the arc
      const to = landing([s.x, s.y], 0, aimWorld);
      throws.guess({ from: [s.x, s.y], to, team: s.team }, now);
      sound('throw', 0.6 * loud(to[0], to[1]), true);
    }
  }
  paint.flush();
  const shake = still.matches ? 0 : shakeAt(sh, now);
  const renderTick = ctx.serverTick + (now - ctx.serverTickAt) / TICK_MS;
  const period = Math.floor(renderTick / HOTSPOT_EVERY);
  const next = ctx.forecast && ctx.drop ? { ...ctx.forecast.at(period + 1), r: ctx.drop.r } : null;
  const pass = ctx.forecast && ctx.scores ? passAt(ctx.forecast, period) : null;
  const px = screen.size(canvas.width, canvas.height), S = px.S;
  const inset = pic.frame ? frameInset(canvas.height) : 0;
  // what world labels, arrows and names keep clear of, in buffer px: the HUD margin round the edges, TV edge included,
  // and everything the HUD lays out this frame (layout, run by draw once it knows your label: one layout pass a frame)
  const cw = canvas.width, ch = canvas.height, e = inset + Math.round(16 * Math.max(0.8, ch / 1080));
  const toBuf = ([x, y, bw, bh]) => ({ x: (x + bw / 2) / S, y: (y + bh) / S, w: bw / S, h: bh / S });
  const avoid = [[0, 0, cw, e], [0, ch - e, cw, e], [0, 0, e, ch], [cw - e, 0, e, ch]].map(toBuf);
  let hudL = null, full = null;
  const layout = (bv) => {
    full = fullView(bv, S, inset); hudL = hud.layout(full, hudFrame(full, now));
    const c = hudL.cover.map(([x, y, bw, bh]) => toBuf([x - 2 * S, y - 2 * S, bw + 4 * S, bh + 4 * S])); // 2 art pixels round each, so a world label's plate never reads as one block with a HUD plate
    c.lift = hudL.lift && toBuf(hudL.lift); // the spot kept for the lift-off label
    return c;
  };
  const me = ctx.predictor ? { ...s, name: s.name } : null, ents = ctx.world.entities(renderTick);
  for (const e of ents) e.throwing = decodeFlags(e.flags, e.role, e.roof).throwing;
  const poses = anim.step(me ? [...ents, me] : ents, now);
  draw(screen.buf, {
    w: px.W, h: px.H, cam: [s.x + (Math.random() - 0.5) * shake, s.y + (Math.random() - 0.5) * shake], time: now, paint: paintCv,
    self: me, ents, drop: ctx.drop, next, overlays: ctx.overlays, avoid, layout, poses,
    lift: (HOTSPOT_EVERY - (renderTick % HOTSPOT_EVERY)) * TICK_MS, makeCanvas: newCanvas,
    ring: ctx.drop ? { share, label: hud.lift } : null,
    pass: pass && { ...pass, suits: ctx.scores.suits, refill: fmtClock(refillIn(renderTick)) }, queen: ctx.scores?.queen ?? null, goal: hud.goal, labels: hud.arrows,
  });
  screen.present(g, canvas.width, canvas.height);
  drawTop(g, full, now, hudL);
  const dt = lastFrameAt ? now - lastFrameAt : 0, p = PRESETS[pic.preset];
  lastFrameAt = now;
  if (dt > 0 && dt < 250) fps += (1000 / dt - fps) * 0.1;
  if (p) { // a slow machine sheds the curve, then the glow, for good
    crtPerf = degrade(crtPerf, fps, dt);
    crt.apply(g, canvas.width, canvas.height, S, crtPerf.level ? { ...p, curve: 0, bloom: crtPerf.level > 1 ? 0 : p.bloom } : p, now);
  }
  if (pic.frame) drawBezel(g, canvas.width, canvas.height);
  if (menu) menuBoxes = drawMenu(g, canvas.width, canvas.height, Math.max(2, S - 1), pic, menu.sel, crtPerf.level);
  if (perf) {
    if (dt > 0 && dt < 250) { perf.gaps.push(dt); perf.work.push(performance.now() - now); }
    if (now - perf.at >= 5000) {
      const f = frameStats(perf.gaps), w = frameStats(perf.work), r = (x) => x.toFixed(1);
      if (perf.at) console.log(`perf ${canvas.width}x${canvas.height} ${pic.preset}${crtPerf.level ? ` crt-level ${crtPerf.level}` : ''}: ${f.fps} fps, frame p50 ${r(f.p50)} p99 ${r(f.p99)} ms, work p50 ${r(w.p50)} p99 ${r(w.p99)} ms, ${ents.length} players in the world (before culling and folding)`);
      perf.gaps.length = 0; perf.work.length = 0; perf.at = now;
    }
  }
}

let chosenTeam = null, token = null; // token: the latest RESUME_TOKEN, in memory only, so a reload is a new player
const rc = new Reconnect();
const pick = await titleScreen(document.getElementById('title'), { name: shelf.name, team: shelf.team, shelf: shelfHtml(shelf) });
chosenTeam = pick.team;
shelf.name = pick.name; shelf.team = pick.team; save(store, shelf);
// The first join and every try after a drop. A rejoin sends the name from your WELCOME, so INFO matches the restore.
// The pick and a rejoin's token ride with HELLO: the server takes them in the join's tick, so its first TICK_END already
// has your team. The token goes after the pick, so a good token's team wins.
function join() {
  rc.opened(performance.now());
  ctx.net = connect(onFrame, dropped);
  const f = [enc.hello(ctx.self.name || pick.name)];
  if (chosenTeam !== null) f.push(enc.teamPick(chosenTeam));
  if (token !== null) f.push(enc.resume(token));
  ctx.net.send(...f);
}
function dropped() {
  crownBack = crownBackAt(ctx.self.role, volunteer(), ctx.self.out, hud.start);
  ctx.predictor = null; // no input and no local movement until the next WELCOME
  const wait = rc.closed(performance.now());
  if (wait !== null) setTimeout(join, wait);
}
const banner = document.getElementById('banner');
join();
setInterval(() => { // a timer, not the frame loop: frames stop in a hidden tab
  const st = rc.status(performance.now());
  if (banner.textContent !== st.banner) { banner.textContent = st.banner; banner.hidden = !st.banner; }
  if (st.drop) { ctx.net.close(); dropped(); }
}, 250);
requestAnimationFrame(frame);
