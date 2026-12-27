import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TICK_MS } from '../../core/time.js';
import { GRID } from '../../world/grid.js';
import { STEP } from '../../world/move.js';
import { aheadOf, predict, smooth, startOf, walkLayer, type Ground } from './predict.js';

/** An island of open ground (layer 0) with a wall of nothing from x = 1000 on, and rooftops (layer 1) everywhere. */
const ground = (o: Partial<Ground> = {}): Ground => {
  const mask = new Uint8Array(GRID * GRID);
  for (let cy = 0; cy < GRID; cy++) for (let cx = 0; cx < GRID; cx++) mask[cy * GRID + cx] = cx * 25 < 1000 ? 0b11 : 0b10;
  return { mask, usable: () => true, ...o };
};

test('you are drawn the round trip ahead, at least one tick and at most six', () => {
  assert.equal(aheadOf(0), 1);
  assert.equal(aheadOf(3 * TICK_MS), 3);
  assert.equal(aheadOf(60 * TICK_MS), 6);
  assert.equal(smooth(100, 200), 125);
});

test('walking runs the core step once a tick ahead, and standing still stays put', () => {
  const g = ground();
  assert.deepEqual(predict(g, { x: 500, y: 500, layer: 0 }, [1, 0], 3), [500 + 3 * STEP, 500]);
  assert.deepEqual(predict(g, { x: 500, y: 500, layer: 0 }, [0, 0], 3), [500, 500]);
});

test('a wall stops the prediction where it stops the server', () => {
  assert.deepEqual(predict(ground(), { x: 995, y: 500, layer: 0 }, [1, 0], 4), [995, 500]);
});

test('walking onto water switches to the water layer only once the step is learnt, and the rooftops are never walked into', () => {
  const mask = new Uint8Array(GRID * GRID).fill(0b0011);
  for (let cy = 0; cy < GRID; cy++) for (let cx = 0; cx < GRID; cx++) if (cx * 25 >= 1000) mask[cy * GRID + cx] = 0b0100;
  mask[20 * GRID + 39] = 0b0101;
  const at = 39 * 25 + 20, y = 20 * 25 + 10;
  assert.equal(walkLayer({ mask, usable: (l) => l !== 2 }, at, y, 1, 0, 0), 0);
  assert.equal(walkLayer({ mask, usable: () => true }, at, y, 1, 0, 0), 2);
  assert.equal(walkLayer({ mask, usable: () => true }, 500, 500, 1, 0, 1), 1);
});

test('a correction glides from where you are drawn, unless it is far', () => {
  assert.deepEqual(startOf([100, 100], [130, 100]), [100, 100]);
  assert.deepEqual(startOf([100, 100], [200, 100]), [200, 100]);
});
