// Wires net, Predictor, World, render and input. Task 14 plugs in through `ctx`:
//   ctx.handlers[op] = (frame) => ...   extra server frames (SCORES, PAINT_WINDOW, RESULT, ...)
//   ctx.onTick.push((localTick) => ...) once per 50 ms local tick, after movement
//   ctx.overlays.push((g, view) => ...) drawn after the fog (HUD, paint, throws)
import { decode, enc } from './proto.js';
import { connect } from './net.js';
import { Predictor, creditTicks } from './predict.js';
import { HotspotForecast } from './forecast.js';
import { World, observe, isSnowman, matchHits, ROLE_WINDOW } from './world.js';
import { draw, pxPerUnit } from './render.js';
import { titleScreen, toast, TEAMS } from './ui.js';
import { PaintCanvas } from './paint.js';
import { Throws, SPLAT_R, landing } from './throws.js';
import { Hud, selfPopups, leavesTracks, pickedAtNext, meltWarnDue } from './hud.js';
import { sound } from './audio.js';
import { ROLE, RULES, THREAT, decodeFlags, passAt, inEffectRange } from './roles.js';

const TICK_MS = 50, HOTSPOT_EVERY = 1200, DIRS = 64, MAX_CATCHUP = 200;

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
const keys = new Set();
const KEYMAP = { w: 'u', arrowup: 'u', s: 'd', arrowdown: 'd', a: 'l', arrowleft: 'l', d: 'r', arrowright: 'r' };
const typing = (e) => !ctx.predictor || /^(INPUT|TEXTAREA)$/.test(e.target?.tagName) || e.ctrlKey || e.metaKey;
addEventListener('keydown', (e) => { const k = KEYMAP[e.key.toLowerCase()]; if (k && !typing(e)) { keys.add(k); e.preventDefault(); } });
addEventListener('keyup', (e) => { const k = KEYMAP[e.key.toLowerCase()]; if (k) keys.delete(k); });
addEventListener('blur', () => keys.clear());

// 0..63 for a heading (64 evenly spaced directions), -1 for none. y grows downward on screen and in the world.
export function dirIndex(dx, dy) {
  if (!dx && !dy) return -1;
  return Math.round((Math.atan2(dy, dx) / (2 * Math.PI)) * DIRS + DIRS) % DIRS;
}
const dirVec = (i) => (i < 0 ? [0, 0] : [Math.cos((i * 2 * Math.PI) / DIRS), Math.sin((i * 2 * Math.PI) / DIRS)]);

// ---- game layer: paint, throws, HUD, sound ----
const paintCv = Object.assign(document.createElement('canvas'), { width: 400, height: 400 });
const paint = new PaintCanvas(paintCv.getContext('2d'));
const hud = new Hud((id) => (id === ctx.self.id ? ctx.self.name : ctx.world.players.get(id)?.name || ''));
const estTick = () => ctx.serverTick + (performance.now() - ctx.serverTickAt) / TICK_MS;
let useSeq = 0, shakeUntil = 0, curStart = null, holding = false, mouse = null, aimWorld = null; // curStart: the round's start at the last TICK_END
let selfWas = null; // your {role, gift, out} at the previous TICK_END, for pop-ups
// Your latest landing that can still confirm hits: one is enough, since the 20-tick cooldown outlasts the 8-tick window.
let mine = null, hitSoundTick = -1, toppleAt = -Infinity;
// TOPPLED! from local detection or your TOPPLE event, whichever comes first (a SCORES covers 40 ticks)
const toppled = (tick) => { if (tick - toppleAt > 40) { toppleAt = tick; hud.popup('TOPPLED!', performance.now()); } };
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
    if (h.kind === 'topple') toppled(mine.tick);
  }
  if (hits.length && tick !== hitSoundTick) { hitSoundTick = tick; sound(hits[0].kind); } // one per tick, whatever the victim count
}
const throws = new Throws({
  send: (...f) => ctx.net.send(...f), now: estTick, seq: () => ++useSeq,
  pos: () => (ctx.predictor ? ctx.predictor.position() : [NaN, NaN]),
  onFire(e) {
    const isSelf = e.id === ctx.self.id, p = isSelf ? ctx.predictor?.position() : ctx.world.players.get(e.id)?.s?.at(-1);
    if (!p) return;
    const from = Array.isArray(p) ? p : [p.x, p.y], aim = isSelf && throws.lastAim && estTick() - throws.lastAim.t < 12 ? [throws.lastAim.x, throws.lastAim.y] : null;
    const to = landing(from, e.octant, aim), now = performance.now();
    if (isSelf) landed(e.tick, e.tier, from, to, !!aim);
    paint.splat(to[0], to[1], SPLAT_R[e.tier - 1], e.team, e.tick);
    throws.addFx({ from, to, team: e.team, tier: e.tier, name: ctx.world.players.get(e.id)?.name }, now);
    const vol = Math.max(0, 1 - Math.hypot(to[0] - ctx.self.x, to[1] - ctx.self.y) / 300);
    sound('throw', vol * 0.6);
    setTimeout(() => sound(e.tier >= 5 ? 'avalanche' : 'splat', vol), 350);
    if (e.tier === 6 && vol > 0.3) shakeUntil = now + 600;
  },
});
const last = new Map(); // id -> [x, y, tick] of the previous STATE sample, to fill footprints between samples
// Fresh Snowfall, from whichever frame first shows the round changed (see Hud.roll)
const wiped = (changed) => { if (changed) { paint.wipe(); ctx.scores = null; mine = null; ctx.self.lastPick = null; } };
// What now (hud.think: the goal, arrow labels, director line, badge and top-centre slot) from your state, every 10th TICK_END
function think(tick) {
  if (tick < hud.thinkAt) return;
  const s = ctx.self, sc = ctx.scores, t = s.team, f = ctx.forecast, period = Math.floor(tick / HOTSPOT_EVERY);
  hud.think({
    tick, role: s.role, team: t, gift: s.gift, out: s.out, outAt: s.outAt, pickedAt: s.pickedAt, lastPick: s.lastPick, x: s.x, y: s.y,
    ring: ctx.drop, next: f ? f.at(period + 1) : null, pass: f && sc ? passAt(f, period) : null, queen: sc?.queen ?? null, suits: sc?.suits ?? 0,
    volunteer: !!sc?.volunteer, stocking: sc?.stocking[t] ?? 0, target: sc?.target || '-', crowns: sc?.crowns[t] ?? 0, crownsToWin: hud.targets.crowns,
  });
}
Object.assign(ctx.handlers, {
  0xa0: (m) => hud.hello(m),
  0x82: (m) => { // dispatch already rolled the round, before the World update
    for (const r of m.recs) {
      const prev = last.get(r.id);
      if (leavesTracks(((r.flags >> 2) & 7) === 7, m.tick, hud.end)) paint.footprint(r.x, r.y, r.flags & 3, m.tick, prev && m.tick - prev[2] <= 8 ? prev : null);
      last.set(r.id, [r.x, r.y, m.tick]);
      throws.onFlags(r.id, r.flags, m.tick);
    }
    confirmHits(m.tick);
  },
  0x83: (m) => { for (const id of m.ids) last.delete(id); throws.onLeave(m.ids); },
  0x85: (m) => { throws.onResult(ctx.serverTick + 1); hud.onResult(m); }, // RESULT comes before that tick's TICK_END
  0x87: (m) => {
    throws.onFlags(ctx.self.id, m.flags, m.tick);
    wiped(hud.roll(m.tick));
    const s = ctx.self, cur = { role: s.role, gift: s.gift, out: s.out };
    if (curStart === null || hud.start === curStart) for (const t of selfPopups(selfWas, cur)) hud.popup(t, performance.now()); // the wipe resets every role: no pop-ups
    if (selfWas && cur.gift && !selfWas.gift) s.meltWarned = false;
    s.pickedAt = pickedAtNext(selfWas, cur, m.tick, s.pickedAt ?? null);
    if (s.pickedAt != null) s.lastPick = s.pickedAt; // the next present comes 200 ticks after it
    s.outAt = cur.out ? (selfWas?.out ? s.outAt : m.tick) : null;
    if (!s.meltWarned && meltWarnDue(s.pickedAt, m.tick)) { s.meltWarned = true; hud.popup('Present melts 0:15', performance.now()); }
    selfWas = cur; curStart = hud.start;
    think(m.tick);
  },
  0xa1: (m) => {
    const near = (id) => { const p = ctx.world.players.get(id)?.s?.at(-1); return p && Math.hypot(p.x - ctx.self.x, p.y - ctx.self.y) <= 150; };
    wiped(hud.onScores(m, performance.now(), ctx.self.id, new Set(m.events.map((e) => e.id).filter(near))));
    if (m.tick >= hud.start) ctx.scores = m; // not a late one from before the wipe
    if (m.events.some((e) => e.kind === 8 && e.id === ctx.self.id)) toppled(m.tick); // shown already if detected locally
  },
  // a window or minimap from before the wipe would repaint the old round
  0xa2: (m) => { wiped(hud.roll(m.tick)); if (m.tick >= hud.start) paint.applyWindow(m); },
  0xa3: (m) => { wiped(hud.roll(m.tick)); if (m.tick >= hud.start) paint.applyMinimap(m); },
  0xa4: (m) => wiped(hud.onBoard(m, ctx.serverTick + 1)), // reliable frames come before their tick's TICK_END
});
let prevSelf = null;
ctx.onTick.push((t) => {
  const [x, y] = ctx.predictor.position();
  if (leavesTracks(ctx.self.out, t, hud.end)) paint.footprint(x, y, ctx.self.team, t, prevSelf);
  prevSelf = [x, y];
});
// overlays: throw arcs and splats, the cursor with its cooldown ring, then the HUD
ctx.overlays.push((g, v) => {
  const now = performance.now();
  throws.draw(g, v, now, TEAMS.map((t) => t.color));
  if (mouse && ctx.predictor) {
    // every throw is aimed, and an aimed throw only hits within RULES.effect of you: a faint ring there, and a dashed cursor past it
    const cd = throws.cooldown(), near = !aimWorld || inEffectRange(ctx.self, aimWorld);
    g.globalAlpha = 0.25; g.setLineDash([6, 8]); g.strokeStyle = '#12202b'; g.lineWidth = 1.5;
    g.beginPath(); g.arc(v.sx(ctx.self.x), v.sy(ctx.self.y), RULES.effect * v.k, 0, 7); g.stroke();
    g.globalAlpha = 1; g.setLineDash(near ? [] : [5, 5]);
    g.strokeStyle = cd || !near ? 'rgba(18,32,43,0.5)' : '#12202b'; g.lineWidth = 3;
    g.beginPath(); g.arc(mouse[0], mouse[1], 16, 0, 7); g.stroke(); g.setLineDash([]);
    if (!near) { g.font = `600 ${Math.round(12 * Math.max(0.8, v.h / 1080))}px system-ui, sans-serif`; g.textAlign = 'center'; g.fillStyle = 'rgba(18,32,43,0.7)'; g.fillText('too far', mouse[0], mouse[1] + 32); }
    if (cd) { g.strokeStyle = '#e0a800'; g.lineWidth = 5; g.beginPath(); g.arc(mouse[0], mouse[1], 16, -Math.PI / 2, -Math.PI / 2 + cd * 2 * Math.PI); g.stroke(); }
  }
  hud.draw(g, v, { tick: estTick(), time: now, paint: paintCv, self: ctx.predictor ? ctx.self : null, next: v.next });
});
const track = (e) => { mouse = [e.clientX * (devicePixelRatio || 1), e.clientY * (devicePixelRatio || 1)]; };
canvas.addEventListener('pointermove', track);
canvas.addEventListener('pointerdown', (e) => { if (e.button === 0) { holding = true; track(e); } });
addEventListener('pointerup', () => { holding = false; });
addEventListener('keydown', (e) => { if (e.code === 'Space' && !typing(e)) { holding = true; e.preventDefault(); } });
addEventListener('keyup', (e) => { if (e.code === 'Space') holding = false; });
addEventListener('keydown', (e) => { // C: take your team's crown (the server ignores it from a player who is out)
  if (e.key.toLowerCase() !== 'c' || e.repeat || typing(e)) return;
  if (ctx.self.role === ROLE.QUEEN) toast("You're already the Queen", 2000);
  else if (ctx.scores?.volunteer) toast('Your crown is taken by a volunteer', 2000);
  else if (ctx.self.out) toast('Thaw out first', 2000);
  else ctx.net.send(enc.crown());
});

let seq = 0, sentDir = -1, localTick = 0, lastTickAt = 0, disp = null, firstSnowmanShown = false;
let frameNo = 0, share = [0, 0, 0, 0]; // the ring share scans ~200 cells: every 10th frame is enough

function onFrame({ op, view }) {
  try { dispatch(op, view); } catch (e) { console.error(`frame 0x${op.toString(16)} failed`, e); } // one bad frame must not close the socket
}

function dispatch(op, view) {
  const m = decode(op, view);
  if (!m) return;
  const w = ctx.world, s = ctx.self;
  switch (op) {
    case 0x81: // WELCOME
      s.id = m.id; s.name = m.name; s.x = m.x; s.y = m.y;
      ctx.predictor = new Predictor(m.x, m.y, m.tick);
      localTick = m.tick; lastTickAt = performance.now();
      ctx.serverTick = m.tick; ctx.serverTickAt = lastTickAt;
      if (chosenTeam !== null) ctx.net.send(enc.teamPick(chosenTeam)); // inside the server's 100-tick window
      hud.arm(m.tick, true); // the first-orders card
      break;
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
      ctx.serverTick = m.tick; ctx.serverTickAt = performance.now();
      if (ctx.predictor) {
        const n = ctx.predictor.reconcile(m); // ticks the clock was behind; see predict.js
        lastTickAt = creditTicks(lastTickAt, n, performance.now()); localTick += n;
        const d = decodeFlags(m.flags, s.role); // a throw showing keeps the role and the present, as in world.js
        Object.assign(s, { team: d.team, role: d.role, out: d.out, gift: d.throwing ? s.gift : d.gift });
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
  if (ctx.predictor && mouse) { // the cursor in world units, then auto-throw while held (throwAt checks the cooldown)
    const k = pxPerUnit(canvas.height);
    aimWorld = [s.x + (mouse[0] - canvas.width / 2) / k, s.y + (mouse[1] - canvas.height / 2) / k];
    if (holding) throws.throwAt(aimWorld[0], aimWorld[1]);
  }
  paint.flush();
  const shake = performance.now() < shakeUntil ? 6 : 0;
  const renderTick = ctx.serverTick + (now - ctx.serverTickAt) / TICK_MS;
  const period = Math.floor(renderTick / HOTSPOT_EVERY);
  const next = ctx.forecast && ctx.drop ? { ...ctx.forecast.at(period + 1), r: ctx.drop.r } : null;
  if (ctx.drop && frameNo++ % 10 === 0) share = paint.ringShare(ctx.drop.x, ctx.drop.y, ctx.drop.r);
  const pass = ctx.forecast && ctx.scores ? passAt(ctx.forecast, period) : null;
  draw(g, {
    w: canvas.width, h: canvas.height, cam: [s.x + (Math.random() - 0.5) * shake, s.y + (Math.random() - 0.5) * shake], time: now, paint: paintCv,
    self: ctx.predictor ? { ...s, name: s.name } : null,
    ents: ctx.world.entities(renderTick), drop: ctx.drop, next, overlays: ctx.overlays,
    ring: ctx.drop ? { share, label: hud.lift } : null,
    pass: pass && { ...pass, suits: ctx.scores.suits }, queen: ctx.scores?.queen ?? null, goal: hud.goal, labels: hud.arrows,
  });
}

let chosenTeam = null;
const pick = await titleScreen(document.getElementById('title'));
chosenTeam = pick.team;
ctx.net = connect(onFrame, () => toast('Disconnected. Reload to rejoin.', 60000));
ctx.net.send(enc.hello(pick.name));
requestAnimationFrame(frame);
