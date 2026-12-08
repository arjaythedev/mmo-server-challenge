// Wires net, Predictor, World, render and input. Task 14 plugs in through `ctx`:
//   ctx.handlers[op] = (frame) => ...   extra server frames (SCORES, PAINT_WINDOW, RESULT, ...)
//   ctx.onTick.push((localTick) => ...) once per 50 ms local tick, after movement
//   ctx.overlays.push((g, view) => ...) drawn after the fog (HUD, paint, throws)
import { decode, enc } from './proto.js';
import { connect } from './net.js';
import { Predictor } from './predict.js';
import { HotspotForecast } from './forecast.js';
import { World, observe, isSnowman } from './world.js';
import { draw } from './render.js';
import { titleScreen, toast } from './ui.js';

const TICK_MS = 50, HOTSPOT_EVERY = 1200, DIRS = 64, MAX_CATCHUP = 200;

export const ctx = {
  net: null, world: new World(), predictor: null, forecast: null,
  self: { id: 0, name: '', team: 0, x: 0, y: 0, snowman: false, e: {} },
  drop: null, serverTick: 0, serverTickAt: 0, // latest TICK_END and the local time it arrived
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

let seq = 0, sentDir = -1, localTick = 0, lastTickAt = 0, disp = null, firstSnowmanShown = false;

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
      break;
    case 0xa0: // GAME_HELLO
      ctx.forecast = new HotspotForecast(m.seed);
      s.team = m.yourTeam & 3;
      break;
    case 0x82: w.onState(m.tick, m.recs); break;
    case 0x83: w.onLeave(m.ids); break;
    case 0x84: w.onInfo(m.id, m.name); break;
    case 0x86: ctx.drop = { x: m.x, y: m.y, r: m.radius }; break;
    case 0x87: // TICK_END
      w.onTickEnd(m);
      ctx.serverTick = m.tick; ctx.serverTickAt = performance.now();
      if (ctx.predictor) { ctx.predictor.reconcile(m); s.team = m.flags & 3; }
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
  const renderTick = ctx.serverTick + (now - ctx.serverTickAt) / TICK_MS;
  const period = Math.floor(renderTick / HOTSPOT_EVERY);
  const next = ctx.forecast && ctx.drop ? { ...ctx.forecast.at(period + 1), r: ctx.drop.r, secs: ((period + 1) * HOTSPOT_EVERY - renderTick) / 20 } : null;
  draw(g, {
    w: canvas.width, h: canvas.height, cam: [s.x, s.y], time: now,
    self: ctx.predictor ? { ...s, name: s.name } : null,
    ents: ctx.world.entities(renderTick), drop: ctx.drop, next, overlays: ctx.overlays,
  });
}

let chosenTeam = null;
const pick = await titleScreen(document.getElementById('title'));
chosenTeam = pick.team;
ctx.net = connect(onFrame, () => toast('Disconnected. Reload to rejoin.', 60000));
ctx.net.send(enc.hello(pick.name));
requestAnimationFrame(frame);
