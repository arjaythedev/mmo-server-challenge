import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, Crt, degrade, drawBezel, frameInset, frameStats } from '../js/pixel/crt.js';

// a context that records every method call by name, and a makeCanvas that counts the canvases it makes
const recorder = (ops) => {
  const g = new Proxy({}, { get: (o, k) => (k in o ? o[k] : (...a) => { ops.push(k); return { addColorStop() {} }; }) });
  return g;
};
const maker = () => {
  const made = [], ops = [];
  const mk = () => { const c = { width: 0, height: 0 }; const g = recorder(ops); g.canvas = c; c.getContext = () => g; made.push(c); return c; };
  return { mk, made, ops };
};

test('PRESETS has exactly the five picture settings in order, CRT off last', () => {
  assert.deepEqual(Object.keys(PRESETS), ['Punchy', 'Arcade glow', 'Clean and crisp', 'Warm vintage', 'CRT off']);
  assert.equal(PRESETS['CRT off'], null);
  assert.deepEqual(PRESETS.Punchy, { filter: 'brightness(1.12) contrast(1.45) saturate(1.45)', tint: 195, line: 120, bloom: 0.32, vig: 185, fringe: 0.08, band: 0.05, curve: 0.06 });
  assert.equal(PRESETS['Warm vintage'].filter, 'brightness(1.08) contrast(1.35) saturate(1.2) sepia(0.18)');
});

test('CRT off skips all drawing in apply', () => {
  const m = maker(), ops = [], g = recorder(ops);
  new Crt(m.mk).apply(g, 1280, 800, 3, PRESETS['CRT off'], 0);
  assert.deepEqual(ops, []);
  assert.equal(m.made.length, 0);
});

test('apply draws the picture back onto the window, and rebuilds its canvases only when the size or scale changes', () => {
  const m = maker(), ops = [], g = recorder(ops), crt = new Crt(m.mk);
  crt.apply(g, 1280, 800, 3, PRESETS.Punchy, 0);
  const n = m.made.length;
  assert.ok(n > 0 && ops.includes('drawImage'));
  crt.apply(g, 1280, 800, 3, PRESETS.Punchy, 16);
  assert.equal(m.made.length, n);
  crt.apply(g, 2560, 1600, 6, PRESETS.Punchy, 32); // a DPR change
  assert.ok(m.made.length > n);
  assert.equal(m.made.at(-1).width > 0, true);
});

test('degrade reaches level 1 after 3000 ms at 40 fps, level 2 after another 3000 ms, and stays', () => {
  let s = { level: 0, slowMs: 0 };
  for (let t = 0; t < 2975; t += 25) s = degrade(s, 40, 25);
  assert.equal(s.level, 0);
  s = degrade(s, 40, 25); s = degrade(s, 40, 25);
  assert.equal(s.level, 1);
  for (let t = 0; t < 3050; t += 25) s = degrade(s, 40, 25);
  assert.equal(s.level, 2);
  for (let t = 0; t < 10000; t += 16) s = degrade(s, 60, 16);
  assert.equal(s.level, 2);
  for (let t = 0; t < 10000; t += 25) s = degrade(s, 40, 25);
  assert.equal(s.level, 2);
});

test('degrade needs the slow spell unbroken, and ignores one long gap (a hidden tab)', () => {
  let s = { level: 0, slowMs: 0 };
  for (let t = 0; t < 2500; t += 25) s = degrade(s, 40, 25);
  s = degrade(s, 60, 16);
  for (let t = 0; t < 2500; t += 25) s = degrade(s, 40, 25);
  assert.equal(s.level, 0);
  assert.equal(degrade({ level: 0, slowMs: 0 }, 1, 5000).level, 0);
});

test('drawBezel fills one ring around the window', () => {
  const ops = [], g = recorder(ops);
  drawBezel(g, 1280, 800);
  assert.ok(ops.includes('fill'));
});

test('frameInset clears the bezel plus a 3% curve allowance', () => {
  assert.equal(frameInset(800), 20 + 24);
  assert.equal(frameInset(1600), 40 + 48);
});

test('frameStats gives fps over the window and the frame ms at p50 and p99 (the ?perf=1 probe)', () => {
  const ms = [...Array(98).fill(16), 40, 100]; // 100 frames: 98 smooth, two hitches
  const s = frameStats(ms);
  assert.equal(s.fps, Math.round(100000 / (98 * 16 + 140)));
  assert.equal(s.p50, 16);
  assert.equal(s.p99, 40); // nearest rank: the 99th of 100 sorted samples
  assert.deepEqual(ms.slice(-2), [40, 100], 'the samples are not reordered');
  assert.deepEqual(frameStats([]), { fps: 0, p50: 0, p99: 0 });
});
