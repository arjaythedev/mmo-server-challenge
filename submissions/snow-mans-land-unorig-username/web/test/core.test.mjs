import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HotspotForecast } from '../js/forecast.js';
import { unitDir, stepPos, Predictor } from '../js/predict.js';

const vectors = JSON.parse(readFileSync(new URL('./vectors.json', import.meta.url)));
const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const bitsOf = (v) => ((f32[0] = v), u32[0]);
const fromBits = (b) => ((u32[0] = b), f32[0]);

test('forecast_matches_rust', () => {
  assert.equal(vectors.hotspot.length, 4);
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

test('reconcile_replays_unacked_moves', () => {
  const p = new Predictor(5000, 5000, 100);
  p.move(1, 1, 0);
  p.tick(); // tick 101
  p.tick(); // 102
  p.move(2, 0, 1); // the server has not seen this yet
  p.tick(); // 103
  p.tick(); // 104
  // server state after tick 102: it applied move 1 only
  let sx = 5000, sy = 5000;
  for (let t = 0; t < 2; t++) [sx, sy] = stepPos(sx, sy, 1, 0);
  sx += 0.5; // a small disagreement the client must adopt
  p.reconcile({ tick: 102, lastMoveSeq: 1, x: sx, y: sy });
  let ex = sx, ey = sy;
  for (let t = 0; t < 2; t++) [ex, ey] = stepPos(ex, ey, 0, 1); // ticks 103, 104 under move 2
  assert.equal(p.x, ex);
  assert.equal(p.y, ey);
  // later ticks keep using the newest direction
  p.tick();
  [ex, ey] = stepPos(ex, ey, 0, 1);
  assert.deepEqual([p.x, p.y], [ex, ey]);
  // a confirmation past everything we simulated just adopts the server position
  p.reconcile({ tick: 105, lastMoveSeq: 2, x: 1, y: 2 });
  assert.deepEqual([p.x, p.y], [1, 2]);
});
