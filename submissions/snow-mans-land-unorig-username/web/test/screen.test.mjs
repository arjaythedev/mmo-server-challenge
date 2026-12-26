import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pixelScale, PixelScreen } from '../js/pixel/screen.js';

// a canvas stand-in: width/height and a context that records drawImage calls and smoothing at the time
const fakeCanvas = () => {
  const c = { width: 300, height: 150, draws: [] };
  const g = { canvas: c, imageSmoothingEnabled: true, drawImage: (...a) => c.draws.push({ a, smooth: g.imageSmoothingEnabled }) };
  c.getContext = () => g;
  return c;
};

test('pixelScale: device px per art pixel, never below 2', () => {
  assert.equal(pixelScale(1080), 4);
  assert.equal(pixelScale(800), 3);
  assert.equal(pixelScale(400), 2);
  assert.equal(pixelScale(100), 2);
});

test('size: buffer dimensions, changed only when the window does', () => {
  const sc = new PixelScreen(fakeCanvas);
  assert.deepEqual(sc.size(1280, 800), { W: 427, H: 267, S: 3, changed: true });
  assert.deepEqual(sc.size(1280, 800), { W: 427, H: 267, S: 3, changed: false });
  assert.equal(sc.buf.canvas.width, 427);
  assert.equal(sc.buf.canvas.height, 267);
});

test('resize rebuilds buffer and scale', () => {
  const sc = new PixelScreen(fakeCanvas);
  sc.size(1280, 800);
  assert.deepEqual(sc.size(2560, 1600), { W: 427, H: 267, S: 6, changed: true });
  assert.equal(sc.buf.canvas.width, 427);
  assert.equal(sc.buf.canvas.height, 267);
});

test('present: the buffer drawn unsmoothed at exactly W*S x H*S from the corner', () => {
  const sc = new PixelScreen(fakeCanvas), out = fakeCanvas();
  sc.size(1280, 800);
  sc.present(out.getContext('2d'), 1280, 800);
  assert.equal(out.draws.length, 1);
  assert.equal(out.draws[0].smooth, false);
  assert.deepEqual(out.draws[0].a.slice(1), [0, 0, 1281, 801]);
  assert.equal(out.draws[0].a[0], sc.buf.canvas);
});
