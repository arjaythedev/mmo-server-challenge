import { test } from 'node:test';
import assert from 'node:assert/strict';
import { propsIn, drawProp, TALL, sleighLift, sleighSpot } from '../js/pixel/scenery.js';
import { ROOFTOPS } from '../js/forecast.js';
import { stubContext } from './canvas-stub.mjs';

const key = (p) => `${p.kind}@${p.x},${p.y}`;

test('propsIn: the same window gives the same props, and overlapping windows agree on shared cells', () => {
  assert.deepEqual(propsIn(3000, 3000, 4200, 3900), propsIn(3000, 3000, 4200, 3900));
  const a = new Set(propsIn(3000, 3000, 4200, 3900).map(key)), b = propsIn(3600, 3400, 5000, 4600);
  const shared = b.filter((p) => p.x >= 3600 && p.x < 4200 && p.y >= 3400 && p.y < 3800); // cells inside both windows
  assert.ok(shared.length > 0, 'the overlap holds some props');
  for (const p of shared) assert.ok(a.has(key(p)), key(p));
});

test('propsIn: no tall prop within 120 units of any rooftop pad edge', () => {
  const props = propsIn(0, 0, 10000, 10000);
  for (const p of props) {
    if (!TALL.has(p.kind)) continue;
    for (const r of ROOFTOPS) {
      const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.w)), dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.w));
      assert.ok(Math.hypot(dx, dy) >= 120, `${key(p)} near the pad at ${r.x},${r.y}`);
    }
  }
  assert.ok(props.some((p) => p.kind === 'drift'), 'flat drifts go anywhere');
  for (const kind of ['pine', 'cabin', 'snowman', 'lamp']) assert.ok(props.some((p) => p.kind === kind), kind);
});

test('propsIn: between 2 and 12 props per 1000 x 1000 units, all inside the world', () => {
  for (let x = 0; x < 10000; x += 1000) for (let y = 0; y < 10000; y += 1000) {
    const n = propsIn(x, y, x + 999, y + 999).filter((p) => p.x >= x && p.x < x + 1000 && p.y >= y && p.y < y + 1000).length;
    assert.ok(n >= 2 && n <= 12, `${n} at ${x},${y}`);
  }
  for (const p of propsIn(0, 0, 10000, 10000)) assert.ok(p.x >= 0 && p.x <= 10000 && p.y >= 0 && p.y <= 10000, key(p));
});

test('drawProp draws every kind without throwing and leaves alpha alone', () => {
  const g = stubContext();
  for (const kind of ['pine', 'cabin', 'snowman', 'lamp', 'drift']) drawProp(g, { kind, x: 0, y: 0 }, 100, 100, 1234);
  assert.equal(g.globalAlpha, 1);
});

test('sleighLift: parked until the last 2 s before a jump, then rising to 1 at the jump', () => {
  assert.deepEqual([sleighLift(undefined), sleighLift(5000), sleighLift(2000), sleighLift(1000), sleighLift(0)], [0, 0, 0, 0.5, 1]);
});

test('sleighSpot: on the pad for the crowd near the centre, never more than 60 from anyone in the ring or just outside it', () => {
  const drop = { x: 5000, y: 5000, r: 200 };
  assert.deepEqual(sleighSpot(drop, 5000, 5000), [5000, 5000], 'standing on the pad');
  assert.deepEqual(sleighSpot(drop, 5050, 5000), [5000, 5000], 'within 60 of the pad');
  for (let a = 0; a < 6.3; a += 0.4) for (const d of [100, 200, 230, 260]) {
    const px = 5000 + Math.cos(a) * d, py = 5000 + Math.sin(a) * d, [x, y] = sleighSpot(drop, px, py);
    assert.ok(Math.hypot(x - px, y - py) <= 60.001, `${d} out at ${a}`);
    assert.ok(Math.hypot(x - 5000, y - 5000) <= 200.001, 'inside the ring');
  }
  assert.ok(Math.abs(Math.hypot(...sleighSpot(drop, 5000, 6000).map((v) => v - 5000)) - 200) < 1e-9, 'from far off it waits at the ring edge nearest you');
});
