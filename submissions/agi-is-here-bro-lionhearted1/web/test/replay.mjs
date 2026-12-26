// Offline model of the web client's own-player prediction (legacy prediction vs replay.js)
// against a 20 Hz server with network delay, as in crates/server/src/game.rs: a MOVE sets the direction, each tick
// steps 5 units, TICK_END carries the tick, the last MOVE seq and the position.  Run: node web/test/replay.mjs
import assert from 'node:assert/strict';
import { Replay } from '../game/replay.js';
import { smoothVehicleTime } from '../render/rides.js';
const WORLD = 10000, SPEED = 100, TICK = 50;

// Legacy client prediction, kept for comparison
function predictOld(app, dt, now) {
  const me = app.me, [dx, dy] = app.sentDir;
  const ex = me.x - me.rx, ey = me.y - me.ry;
  if (Math.abs(ex) > 60 || Math.abs(ey) > 60) { me.rx = me.x; me.ry = me.y; return; }
  if (!dx && !dy) return;
  const acked = me.ack === app.moveSeq;
  const since = acked ? Math.min(0.1, (now - me.ackAt) / 1000) : 0;
  const lead = Math.min(0.3, app.rtt / 1000);
  const ahead = -(ex * dx + ey * dy) - SPEED * (since + lead);
  const pace = Math.min(1.6, Math.max(0, 1 - ahead / 16));
  me.rx += dx * SPEED * dt * pace; me.ry += dy * SPEED * dt * pace;
  const k = 1 - Math.exp(-dt * 10);
  if (dx) me.ry += ey * k; else me.rx += ex * k;
  me.rx = Math.min(WORLD, Math.max(0, me.rx)); me.ry = Math.min(WORLD, Math.max(0, me.ry));
}

function rnd(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

export function run({ stallAt = -1, stallMs = 0, mode, up = 125, down = 125, jitter = 0, fps = 60, seed = 1, script, phase = 13 }) {
  const R = rnd(seed);
  const app = { me: { x: 5000, y: 5000, rx: 5000, ry: 5000, ack: 0, ackAt: 0 }, sentDir: [0, 0], moveSeq: 0, rtt: 0, moveAt: null };
  const rep = new Replay({ speed: SPEED, world: WORLD });
  const srv = { x: 5000, y: 5000, dir: [0, 0], seq: 0 };
  const toSrv = [], toCli = []; let lastUp = 0, lastDown = 0;
  const end = script.reduce((a, s) => a + s[1], 0) * 1000 + 1500;
  const frames = []; let nextTick = phase, prev = null, tickNo = 0, stalled = false;
  const dirAt = t => { let a = 0; for (const [d, s] of script) { if (t < a + s * 1000) return d; a += s * 1000; } return [0, 0]; };
  for (let f = 0, now = 0; now < end; f++, now = f * 1000 / fps) {
    while (nextTick <= now) {                // server ticks up to now
      if (!stalled && stallAt >= 0 && nextTick >= stallAt) { stalled = true; nextTick += stallMs; continue; }
      tickNo++;
      while (toSrv.length && toSrv[0].at <= nextTick) { const m = toSrv.shift(); srv.seq = m.seq; const l = Math.hypot(m.dx, m.dy); srv.dir = l ? [m.dx / l, m.dy / l] : [0, 0]; }
      srv.x = Math.min(WORLD, Math.max(0, srv.x + srv.dir[0] * 5)); srv.y = Math.min(WORLD, Math.max(0, srv.y + srv.dir[1] * 5));
      lastDown = Math.max(lastDown, nextTick + down + R() * jitter);
      toCli.push({ at: lastDown, tick: tickNo, seq: srv.seq, x: srv.x, y: srv.y });
      nextTick += TICK;
    }
    while (toCli.length && toCli[0].at <= now) {   // client receives TICK_ENDs
      const t = toCli.shift(); Object.assign(app.me, { x: t.x, y: t.y, ack: t.seq, ackAt: now });
      const m = app.moveAt; if (m && t.seq === m.seq) { const s = now - m.at; app.rtt = app.rtt ? app.rtt * 0.8 + s * 0.2 : s; app.moveAt = null; }
      rep.ack(t.seq, t.x, t.y, now, app.rtt, t.tick);
    }
    const [dx, dy] = dirAt(now);
    if (dx !== app.sentDir[0] || dy !== app.sentDir[1]) {
      app.sentDir = [dx, dy]; const seq = ++app.moveSeq; app.moveAt = { seq, at: now }; rep.sent(seq, dx, dy, now);
      lastUp = Math.max(lastUp, now + up + R() * jitter); toSrv.push({ at: lastUp, seq, dx, dy });
    }
    const dt = Math.min(0.1, prev == null ? 0 : (now - prev) / 1000); prev = now;
    if (mode === 'old') predictOld(app, dt, now); else rep.step(app.me, dt, now, dx, dy);
    frames.push({ now, rx: app.me.rx, ry: app.me.ry, sx: srv.x, sy: srv.y, dx, dy });
  }
  return frames;
}

// what the city scene does: face whichever way the sprite moved this frame
export function analyse(frames, script) {
  const out = []; let t0 = 0, face = 'down';
  const faces = frames.map((f, i) => { if (i) { const dx = f.rx - frames[i - 1].rx, dy = f.ry - frames[i - 1].ry; if (dx || dy) face = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down'); } return face; });
  const name = ([dx, dy]) => dx ? (dx < 0 ? 'left' : 'right') : dy ? (dy < 0 ? 'up' : 'down') : 'stop';
  for (let s = 0; s < script.length; s++) {
    const [d, len] = script[s], a = t0 * 1000, b = (t0 + len) * 1000; t0 += len;
    const seg = frames.map((f, i) => [f, i]).filter(([f]) => f.now >= a && f.now < b);
    if (!seg.length || s === 0) continue;
    const [f0, i0] = seg[0], pd = script[s - 1][0];
    // how far the sprite went back the way it was going before the turn
    let back = 0; for (const [f] of seg) back = Math.max(back, -((f.rx - frames[i0 - 1].rx) * pd[0] + (f.ry - frames[i0 - 1].ry) * pd[1]));
    const want = name(d), wrong = d[0] || d[1] ? seg.filter(([, i]) => faces[i] !== want).length : 0;
    let vmin = Infinity, vmax = 0;
    for (const [f, i] of seg.slice(1)) { if (!(d[0] || d[1])) break; const g = frames[i - 1], v = Math.hypot(f.rx - g.rx, f.ry - g.ry) / ((f.now - g.now) / 1000); vmin = Math.min(vmin, v); vmax = Math.max(vmax, v); }
    out.push({ turn: `${name(pd)}->${want}`, back: +back.toFixed(1), wrongFaceMs: Math.round(wrong * (seg[1] ? seg[1][0].now - seg[0][0].now : 16.7)), speed: d[0] || d[1] ? `${vmin.toFixed(0)}-${vmax.toFixed(0)}` : '-' });
  }
  const L = frames[frames.length - 1];
  return { turns: out, endGap: +Math.hypot(L.rx - L.sx, L.ry - L.sy).toFixed(1) };
}

const script = [[[0, 0], 0.5], [[0, 1], 1.5], [[-1, 0], 1.5], [[0, -1], 1.0], [[1, 0], 0.4], [[0, 1], 0.3], [[0, 0], 1.0], [[-1, 0], 1.0]];
let failures = 0;
for (const net of [{ up: 10, down: 10 }, { up: 125, down: 125 }, { up: 150, down: 150 }, { up: 125, down: 125, jitter: 40 }]) {
  const res = {};
  for (const mode of ['old', 'new']) {
    let back = 0, face = 0, vmax = 0, gap = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const a = analyse(run({ mode, ...net, seed, phase: seed * 2.37 % 50, script }), script);
      gap = Math.max(gap, a.endGap);
      for (const t of a.turns) { back = Math.max(back, t.back); face = Math.max(face, t.wrongFaceMs); if (t.speed !== '-') vmax = Math.max(vmax, +t.speed.split('-')[1]); }
    }
    res[mode] = { back, face, vmax, gap };
    console.log(`${JSON.stringify(net).padEnd(40)} ${mode}: slides back up to ${back.toFixed(1)} units, faces the wrong way up to ${face} ms, top speed ${vmax.toFixed(0)}/s (walk is 100), ends ${gap.toFixed(1)} from the server`);
  }
  const n = res.new, jit = !!net.jitter;
  const ok = n.back <= (jit ? 12 : 2) && n.face === 0 && n.vmax <= (jit ? 190 : 125) && n.gap <= 10;
  if (!ok) { failures++; console.log('FAIL', JSON.stringify(net)); }
}
// A late tick cannot rewind prediction, and an outage caps how far the sprite leads.
const stalled = new Replay({ speed: SPEED, world: WORLD });
stalled.sent(1, 1, 0, 0);
stalled.ack(1, 5000, 5000, 100, 100, 2);
stalled.ack(1, 4995, 5000, 120, 100, 1);
assert.equal(stalled.target(25).x, 5000);
const me = { rx: 5000, ry: 5000 };
for (let now = 100; now <= 2000; now += 20) stalled.step(me, 0.02, now, 1, 0);
assert.ok(me.rx <= 5040.01, `prediction ran ahead during stall: ${me.rx}`);

// Release freezes the sprite immediately, including across an acknowledged stop within the tolerance.
stalled.sent(2, 0, 0, 2010);
stalled.step(me, 0.02, 2020, 0, 0);
assert.ok(me.rx > 5035);
const releasedX = me.rx;
stalled.ack(2, releasedX + 5, 5000, 2050, 100, 3);
for (let now = 2050; now <= 3600; now += 20) stalled.step(me, 0.02, now, 0, 0);
assert.equal(me.rx, releasedX);
stalled.ack(2, 5020, 5000, 3650, 100, 4);
stalled.step(me, 0.02, 3650, 0, 0);
assert.equal(me.rx, 5020);
// Render time stays monotonic through late and bursty ticks, then stops through a longer outage.
let visual = null;
for (const target of [10, 10.02, 9.99, 10.05, 10.08, 10.07, 10.1]) {
  const next = smoothVehicleTime(visual, target, 1 / 60);
  if (visual !== null) assert.ok(next > visual && Math.abs((next - visual) * 60 - 1) <= 0.051);
  visual = next;
}
for (let i = 0; i < 90; i++) visual = smoothVehicleTime(visual, 10.1, 1 / 60);
assert.ok(Math.abs(visual - 10.2) < 1e-9);
assert.equal(smoothVehicleTime(visual, 12, 1 / 60), 12);

console.log(failures ? `${failures} FAILED` : 'PASS');
process.exit(failures ? 1 : 0);
