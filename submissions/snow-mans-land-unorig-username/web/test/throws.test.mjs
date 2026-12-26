import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFrames } from '../js/proto.js';
import { Throws, octantDir } from '../js/throws.js';

const flags = (team, tier, oct) => team | (tier << 2) | (oct << 5);

test('rising_edge_fires_once_across_4_ticks', () => {
  const fired = [];
  const t = new Throws({ send() {}, now: () => 0, onFire: (e) => fired.push(e) });
  for (let tick = 10; tick < 14; tick++) t.onFlags(7, flags(2, 5, 3), tick); // held 4 ticks
  assert.equal(fired.length, 1);
  assert.deepEqual([fired[0].id, fired[0].team, fired[0].tier, fired[0].octant, fired[0].tick], [7, 2, 5, 3, 10]);
  t.onFlags(7, flags(2, 0, 0), 14);
  t.onFlags(7, flags(2, 0, 0), 15);
  t.onFlags(8, flags(1, 2, 0), 15); // another player is independent
  assert.equal(fired.length, 2);
  t.onFlags(7, flags(2, 1, 6), 40); // a new throw fires again
  assert.equal(fired.length, 3);
});

test('octant_is_plus_x_counterclockwise_toward_plus_y', () => {
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  const [x0, y0] = octantDir(0), [x2, y2] = octantDir(2), [x4] = octantDir(4);
  assert.ok(near(x0, 1) && near(y0, 0) && near(x2, 0) && near(y2, 1) && near(x4, -1));
});

test('cooldown_from_result_tick', () => {
  let tick = 100;
  const sent = [];
  const t = new Throws({ send: (...f) => sent.push(f), now: () => tick, seq: () => 9, pos: () => [400, 400] });
  t.onResult(100); // RESULT arrived on tick 100
  tick = 119;
  assert.equal(t.throwAt(500, 500), false);
  assert.ok(t.cooldown() > 0 && t.cooldown() < 1);
  tick = 120;
  assert.equal(t.cooldown(), 0);
  assert.equal(t.throwAt(500, 400), true);
  assert.equal(sent.length, 1, 'AIM and USE leave in one send call');
  const frames = sent[0].flatMap((b) => readFrames(b).frames);
  assert.deepEqual(frames.map((f) => f.op), [0xb2, 0x03]);
  assert.deepEqual([frames[0].view.getInt16(0, true), frames[0].view.getInt16(2, true)], [100, 0]);
  assert.equal(t.throwAt(500, 400), false, 'guarded until the RESULT arrives');
  assert.equal(t.throwAt(NaN, 1), false);
  t.onResult(125);
  tick = 144;
  assert.equal(t.throwAt(500, 400), false);
  tick = 145;
  assert.equal(t.throwAt(500, 400), true);
});

test('tier_7_out_is_never_a_throw', () => {
  const fired = [];
  const t = new Throws({ send() {}, now: () => 0, onFire: (e) => fired.push(e) });
  for (let tick = 10; tick < 14; tick++) t.onFlags(7, flags(2, 7, 0), tick);
  assert.equal(fired.length, 0);
  t.onFlags(7, flags(2, 3, 1), 20);
  assert.equal(fired.length, 1);
});

import { FLIGHT_MS, GUESS_MS } from '../js/throws.js';
import { stubContext } from './canvas-stub.mjs';

const arc = (x, tier) => ({ from: [x, 0], to: [x + 100, 0], team: 1, ...(tier ? { tier } : {}) });

test('guess: your arc shows at key press, RESULT sizes it, and the server\'s throw adopts it', () => {
  const t = new Throws({ send() {}, now: () => 0 });
  t.guess(arc(0), 1000);
  assert.deepEqual([t.fx.length, t.fx[0].tier, t.fx[0].t], [1, 0, 1000], 'its size is not known yet');
  t.onResult(5, 2);
  assert.equal(t.fx[0].tier, 3, 'RESULT: outcome 2 is tier 3');
  const f = t.confirm(arc(5, 3), 1200);
  assert.equal(t.fx.length, 1, 'adopted, not a second arc');
  assert.deepEqual([f === t.fx[0], f.from, f.to, f.t, f.guessed], [true, [0, 0], [105, 0], 1000, true], 'the server\'s landing; the ball keeps its start');
  const g = t.confirm(arc(9, 1), 1300);
  assert.deepEqual([t.fx.length, g.guessed, g.t], [2, undefined, 1300], 'nothing pending: a new arc');
  t.onResult(30, 4);
  assert.equal(f.tier, 3, 'a RESULT with nothing pending sizes nothing');
  const late = new Throws({ send() {}, now: () => 0 });
  late.guess(arc(0), 1000);
  assert.equal(late.confirm(arc(0, 2), 1000 + FLIGHT_MS + 200).t, 1200, 'shown after the ball landed: its splat starts now');
});

test('guess: a REJECT drops it, a newer guess replaces it, and an unconfirmed one goes after GUESS_MS', () => {
  const t = new Throws({ send() {}, now: () => 0 });
  t.guess(arc(0), 0);
  t.reject();
  assert.equal(t.fx.length, 0);
  t.guess(arc(0), 0);
  t.guess(arc(50), 100);
  assert.deepEqual(t.fx.map((e) => e.from[0]), [50]);
  const n = t.confirm(arc(50, 2), 100 + GUESS_MS);
  assert.deepEqual([t.fx.length, n.guessed], [1, undefined], 'too late to adopt: the stale guess goes, a new arc shows');
  t.guess(arc(0), 0);
  for (let i = 0; i < 70; i++) t.addFx(arc(i, 1), 1);
  assert.ok(t.fx.some((e) => e.guessed), 'a crowd\'s throws never push out your guess');
  assert.equal(t.fx.length, 60);
});

test('draw: a guess waits at its landing with no splat until the server shows it, and is gone after GUESS_MS', () => {
  const colors = ['#a', '#b', '#c', '#d'], v = { h: 1080, k: 3.2, sx: (x) => x, sy: (y) => y };
  const t = new Throws({ send() {}, now: () => 0 });
  t.guess(arc(0), 0);
  const g = stubContext();
  t.draw(g, v, FLIGHT_MS + 100, colors);
  assert.deepEqual(g.rec.ops, ['fill rgba(0,0,0,0.25)', 'fill #b', 'fill #ffffff'], 'the pixel ball parked over its shadow, edged in the team colour, no trail');
  t.confirm(arc(0, 1), FLIGHT_MS + 100);
  const h = stubContext();
  t.draw(h, v, FLIGHT_MS + 200, colors);
  assert.deepEqual(h.rec.ops, ['fill #b'], 'its splat: a pixel burst in the team colour');
  t.guess(arc(0), 0);
  const gx = t.pending;
  t.draw(stubContext(), v, GUESS_MS, colors);
  assert.deepEqual([t.fx.includes(gx), t.fx.length], [false, 1]);
});

test('draw: a tier label sits on a plate edged in the team colour, full for 1.2 s after landing, then fades', () => {
  const colors = ['#a', '#b', '#c', '#d'], v = { h: 1080, k: 3.2, sx: (x) => x, sy: (y) => y };
  const t = new Throws({ send() {}, now: () => 0 });
  t.addFx({ from: [0, 0], to: [100, 100], team: 1, tier: 4, own: true }, 0);
  const g = stubContext(), fills = [];
  g.fillRect = () => fills.push(g.fillStyle);
  t.draw(g, v, FLIGHT_MS + 1100, colors);
  assert.deepEqual([g.rec.texts, fills.includes('#ffffff'), fills.includes('#b'), fills.includes('#12202b'), g.rec.alphas.at(-2)], [[], true, true, true, 1], 'the label in the pixel font, white edged in the team colour on an ink shadow, at full opacity');
  const h = stubContext();
  t.draw(h, v, FLIGHT_MS + 1400, colors);
  assert.ok(h.rec.alphas.includes(0.5), 'half way through its fade');
  t.draw(stubContext(), v, FLIGHT_MS + 1600, colors);
  assert.equal(t.fx.length, 0, 'gone');
});

test('throwAt keeps the aim as an offset from you, as the server lands it', () => {
  const t = new Throws({ send() {}, now: () => 50, pos: () => [400, 400] });
  t.throwAt(470, 360);
  assert.deepEqual(t.lastAim, { dx: 70, dy: -40, t: 50 });
});

test('draw: a landed splat gets its burst and tier label only for your own throw or anyone\'s Avalanche and up', () => {
  const colors = ['#a', '#b', '#c', '#d'], v = { h: 1080, k: 3.2, sx: (x) => x, sy: (y) => y };
  const landed = (e) => {
    const t = new Throws({ send() {}, now: () => 0 }), g = stubContext();
    t.addFx({ from: [0, 0], to: [100, 100], team: 1, ...e }, 0);
    const fills = [];
    g.fillRect = () => fills.push(g.fillStyle);
    t.draw(g, v, FLIGHT_MS + 100, colors);
    return [g.rec.ops.length > 0, fills.includes('#ffffff')]; // the label is the only white in a landed splat
  };
  assert.deepEqual(landed({ own: false, tier: 4 }), [false, false], 'another player\'s Boulder: nothing once it lands');
  assert.deepEqual(landed({ tier: 3 }), [false, false], 'others\' by default');
  assert.deepEqual(landed({ own: true, tier: 4 }), [true, true], 'your own: a burst and its label');
  assert.deepEqual(landed({ own: false, tier: 5 }), [true, true], 'anyone\'s Avalanche');
  assert.deepEqual(landed({ own: false, tier: 6 }), [true, true]);
  assert.deepEqual(landed({ own: true, tier: 2 }), [true, false], 'a small one of yours: the burst, no label');
  const t = new Throws({ send() {}, now: () => 0 }), g = stubContext();
  t.addFx({ from: [0, 0], to: [100, 100], team: 1, tier: 2 }, 0);
  t.draw(g, v, FLIGHT_MS / 2, colors);
  assert.deepEqual(g.rec.ops, ['fill rgba(0,0,0,0.25)', 'fill #b', 'fill #b', 'fill #b', 'fill #b', 'fill #ffffff'], 'its ball still flies: shadow, 3 ghosts, the ball');
  t.guess(arc(0), 0);
  assert.equal(t.pending.own, true, 'a guess is your own throw');
});

test('draw: a splat burst grows with the tier, spreads over the splat, and opens with a centre poof', () => {
  const colors = ['#a', '#b', '#c', '#d'], v = { h: 1080, k: 1, sx: (x) => x, sy: (y) => y };
  const burst = (tier, at) => {
    const t = new Throws({ send() {}, now: () => 0 }), g = stubContext(), rects = [];
    g.rect = (x, y, w, h) => rects.push([x + w / 2 - 100, y + h / 2 - 100, w]);
    t.addFx({ from: [0, 0], to: [100, 100], team: 1, tier, own: true }, 0);
    t.draw(g, v, FLIGHT_MS + at, colors);
    return rects;
  };
  assert.equal(burst(1, 300).length, 14, 'a tier-1 throw: 8 + 6 chunks');
  assert.equal(burst(6, 300).length, 44, 'a Snowmageddon: 8 + 36 chunks');
  const R = 16 * 25, dist = burst(6, 500).map(([x, y]) => Math.hypot(x, y / 0.7) / R);
  assert.ok(Math.min(...dist) < 0.3 && Math.max(...dist) > 0.9, 'chunks fill the disc from near the centre out to the edge');
  const early = burst(3, 50), late = burst(3, 300);
  assert.equal(early.length, late.length + 2, 'a poof (two crossed rects) only at first');
  assert.ok(early.slice(-2).every(([x, y]) => Math.abs(x) < 1 && Math.abs(y) < 1), 'the poof sits at the centre');
});
