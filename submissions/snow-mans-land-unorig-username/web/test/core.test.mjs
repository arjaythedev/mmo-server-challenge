import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HotspotForecast } from '../js/forecast.js';
import { unitDir, stepPos, Predictor, creditTicks } from '../js/predict.js';

const vectors = JSON.parse(readFileSync(new URL('./vectors.json', import.meta.url)));
const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const bitsOf = (v) => ((f32[0] = v), u32[0]);
const fromBits = (b) => ((u32[0] = b), f32[0]);

test('forecast_matches_rust', () => {
  assert.equal(vectors.hotspot.length, 5);
  for (const { seed, pos } of vectors.hotspot) {
    const f = new HotspotForecast(BigInt(seed));
    pos.forEach(([x, y], k) => {
      const p = f.at(k);
      assert.ok(Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6, `seed ${seed} period ${k}: ${p.x},${p.y} vs ${x},${y}`);
    });
    // asking out of order gives the same answer
    assert.deepEqual(f.at(3), f.at(3));
    assert.ok(Math.abs(new HotspotForecast(BigInt(seed)).at(20).x - pos[20][0]) < 1e-6);
  }
  const snapped = vectors.hotspot.find((h) => h.seed === '55').pos[0];
  assert.ok(snapped.every((v) => (v - 12.5) % 25 === 0), `seed 55 period 0 is the snap to a cell centre: ${snapped}`);
});

test('step_matches_rust', () => {
  assert.equal(vectors.step.length, 200);
  for (const [i, c] of vectors.step.entries()) {
    const [x, y, dx, dy] = [c.x, c.y, c.dx, c.dy].map(fromBits);
    const [ux, uy] = unitDir(dx, dy);
    assert.equal(bitsOf(ux), c.ux, `case ${i} ux`);
    assert.equal(bitsOf(uy), c.uy, `case ${i} uy`);
    const [ox, oy] = stepPos(x, y, ux, uy);
    assert.equal(bitsOf(ox), c.ox, `case ${i} ox`);
    assert.equal(bitsOf(oy), c.oy, `case ${i} oy`);
  }
});

test('reconcile_adopts_server_position_and_replays_ticks_after_it', () => {
  const p = new Predictor(5000, 5000, 100);
  p.move(1, 1, 0);
  for (let i = 0; i < 4; i++) p.tick(); // ticks 101..104
  p.reconcile({ tick: 101, lastMoveSeq: 1, x: 5010.5, y: 5000 }); // acked in the tick it took effect: no clock change
  let [ex, ey] = stepPos(5010.5, 5000, 1, 0);
  for (let i = 0; i < 2; i++) [ex, ey] = stepPos(ex, ey, 1, 0); // 102, 103, 104
  assert.deepEqual(p.position(), [ex, ey]);
});

test('unacked_move_at_or_before_server_tick_is_replayed_from_server_position', () => {
  const p = new Predictor(5000, 5000, 100);
  p.move(1, 1, 0); // takes effect in local tick 101
  for (let i = 0; i < 5; i++) p.tick(); // to 105
  // the server is at tick 103 and has not read the MOVE (lastMoveSeq 0): its player has not moved
  p.reconcile({ tick: 103, lastMoveSeq: 0, x: 5000, y: 5000 });
  let [ex, ey] = stepPos(5000, 5000, 1, 0);
  [ex, ey] = stepPos(ex, ey, 1, 0); // ticks 104, 105 under the unacked move
  assert.deepEqual(p.position(), [ex, ey]);
  assert.equal(p.pending.size, 1); // still waiting for the ack
});

test('client_clock_behind_the_server_resyncs_and_prediction_resumes', () => {
  const p = new Predictor(0, 0, 100);
  p.move(1, 1, 0);
  p.tick(); p.tick(); // local tick 102
  p.reconcile({ tick: 110, lastMoveSeq: 0, x: 1000, y: 1000 });
  assert.equal(p.t, 110);
  assert.deepEqual(p.position(), [1000, 1000]);
  p.tick();
  assert.equal(p.t, 111);
  assert.deepEqual(p.position(), stepPos(1000, 1000, 1, 0));
  // and the next TICK_END is replayed, not dropped
  p.tick();
  p.reconcile({ tick: 111, lastMoveSeq: 0, x: 1005, y: 1000 });
  assert.deepEqual(p.position(), stepPos(1005, 1000, 1, 0));
});

test('with_constant_latency_prediction_equals_the_server_after_calibration', () => {
  const LAT = 3, SEED = [100, 5000, 5000];
  const sv = { t: SEED[0] + 7, x: SEED[1], y: SEED[2], dir: [0, 0], seq: 0 }; // server runs ahead of the client's start
  const p = new Predictor(SEED[1], SEED[2], SEED[0]); // client clock starts behind
  const toServer = [], toClient = [], srvAt = new Map(), predAt = new Map();
  const script = new Map([[5, [1, 1, 0]], [20, [2, 0, 1]], [35, [3, -1, 1]], [50, [4, 3, -2]]]);
  let move2First;
  for (let step = 1; step <= 70; step++) {
    for (const m of toServer.filter((m) => m.at <= step)) { sv.seq = m.seq; sv.dir = unitDir(m.dx, m.dy); }
    toServer.splice(0, toServer.length, ...toServer.filter((m) => m.at > step));
    sv.t++;
    [sv.x, sv.y] = stepPos(sv.x, sv.y, ...sv.dir);
    srvAt.set(sv.t, [sv.x, sv.y]);
    toClient.push({ at: step + LAT, tick: sv.t, lastMoveSeq: sv.seq, x: sv.x, y: sv.y });
    for (const te of toClient.filter((m) => m.at <= step)) p.reconcile(te);
    toClient.splice(0, toClient.length, ...toClient.filter((m) => m.at > step));
    if (script.has(step)) {
      const [seq, dx, dy] = script.get(step);
      p.move(seq, dx, dy);
      if (seq === 2) move2First = p.t + 1;
      toServer.push({ at: step + LAT, seq, dx, dy });
    }
    p.tick();
    predAt.set(p.t, p.position());
  }
  let compared = 0;
  for (const [n, pos] of predAt) {
    if (n < move2First || !srvAt.has(n)) continue;
    assert.deepEqual(pos.map(bitsOf), srvAt.get(n).map(bitsOf), `local tick ${n}`);
    compared++;
  }
  assert.ok(compared > 30, `only ${compared} ticks compared`);
});

test('a_hidden_tab_does_not_leave_the_lead_grown_by_the_gap', () => {
  const LEAD = 3, TICK_MS = 50;
  const p = new Predictor(5000, 5000, 100 + LEAD);
  let T = 100, lastTickAt = 0; // the driver's clock anchor in ms
  const te = () => { lastTickAt += p.reconcile({ tick: T, lastMoveSeq: 0, x: 5000, y: 5000 }) * TICK_MS; }; // as main.js dispatch
  for (let i = 0; i < 10; i++) { T++; p.tick(); lastTickAt += TICK_MS; te(); } // normal running
  assert.equal(p.t - T, LEAD);
  const hiddenAt = lastTickAt;
  for (let i = 0; i < 60; i++) { T++; te(); } // hidden: TICK_ENDs and reconcile, no local ticks
  const now = hiddenAt + 60 * TICK_MS + 10; // rAF resumes 3 s later; the pump catches up what is left of the clock
  const behind = Math.floor((now - lastTickAt) / TICK_MS);
  for (let i = 0; i < behind; i++) p.tick();
  assert.equal(p.t - T, LEAD); // not LEAD + 60
});

// A minimal copy of main.js's driver: pump() is pumpTicks (MOVE only from here), te() is the TICK_END handler.
function driver(w0, t0) {
  const d = { p: new Predictor(5000, 5000, t0), lastTickAt: w0, moves: [], seq: 0, sent: false, held: true };
  d.pump = (now) => {
    for (let b = Math.floor((now - d.lastTickAt) / 50); b > 0; b--) {
      if (d.held && !d.sent) { d.moves.push(now); d.p.move(++d.seq, 1, 0); d.sent = true; }
      d.p.tick(); d.lastTickAt += 50;
    }
  };
  d.te = (now, tick, ack) => {
    d.lastTickAt = creditTicks(d.lastTickAt, d.p.reconcile({ tick, lastMoveSeq: ack, x: 5000, y: 5000 }), now);
    assert.ok(d.lastTickAt <= now, 'lastTickAt in the future');
  };
  return d;
}

test('each_tick_end_just_after_a_due_pump_tick_does_not_block_input_or_calibration', () => {
  const d = driver(0, 100); // WELCOME(100) at ms 0: lead 0
  let T = 100;
  for (let ms = 1; ms <= 1500; ms++) {
    if (ms % 50 === 5) { T++; d.te(ms, T, d.moves.length && ms >= d.moves[0] + 80 ? d.seq : 0); } // TICK_END just after a due tick
    if (ms % 16 === 0) d.pump(ms); // the frame that would run it
  }
  assert.ok(d.moves.length === 1 && d.moves[0] <= 66, 'MOVE within one tick (plus a frame) of the key press');
  assert.equal(d.p.acked, 1); // the ack came, so the lead calibrated
  const lead = d.p.t - T;
  for (let ms = 1501; ms <= 2500; ms++) { if (ms % 50 === 5) { T++; d.te(ms, T, 1); } if (ms % 16 === 0) d.pump(ms); }
  assert.equal(d.p.t - T, lead); // and holds
});

test('welcome_plus_several_tick_ends_in_one_batch_keeps_the_anchor_in_the_past_and_sends_a_move', () => {
  const d = driver(1000, 100);
  for (let k = 1; k <= 6; k++) d.te(1000, 100 + k, 0); // same batch as WELCOME
  assert.ok(d.lastTickAt <= 1000 - 50);
  d.pump(1016);
  assert.equal(d.moves.length, 1);
});
