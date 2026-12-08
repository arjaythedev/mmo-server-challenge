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
