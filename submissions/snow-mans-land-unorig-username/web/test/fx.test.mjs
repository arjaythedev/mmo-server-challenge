import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Fx, FX_MS } from '../js/pixel/fx.js';
import { ROLE } from '../js/roles.js';
import { teamRamp } from '../js/pixel/palette.js';
import { stubContext } from './canvas-stub.mjs';

const v = { w: 480, h: 270, k: 0.8, sx: (x) => x, sy: (y) => y };
// a stub that also records every fillRect's fillStyle, since the effects are drawn in whole pixels
const pixels = () => { const g = stubContext(), fills = []; g.fillRect = () => fills.push(g.fillStyle); return { g, fills }; };

test('role flip fires one effect', () => {
  const fx = new Fx();
  fx.flip(7, ROLE.ELF, ROLE.YETI, 100, 100, 0);
  for (let i = 0; i < 50; i++) {
    fx.draw(stubContext(), v, i * 10);
    assert.ok(fx.size() <= 1, 'drawing never adds effects');
  }
  fx.flip(7, ROLE.ELF, ROLE.YETI, 100, 100, 100);
  assert.equal(fx.size(), 1, 'the same flip seen again while it shows is not a second effect');
  fx.draw(stubContext(), v, FX_MS.suit + 1);
  assert.equal(fx.size(), 0, 'expired');
});

test('each flip picks its effect: suit-up, crowning, wrap; other flips show nothing', () => {
  const fx = new Fx();
  fx.flip(1, ROLE.ELF, ROLE.YETI, 0, 0, 0);
  fx.flip(2, ROLE.ELF, ROLE.QUEEN, 0, 0, 0);
  fx.flip(3, ROLE.YETI, ROLE.ELF, 0, 0, 0);
  fx.flip(4, ROLE.QUEEN, ROLE.ELF, 0, 0, 0); // a crown changing hands
  assert.deepEqual(fx.list.map((e) => e.kind), ['suit', 'crown', 'wrap']);
});

test('hit(topple) lasts 1200 ms, wrap 700, freeze 900; win 2.5 s', () => {
  assert.deepEqual([FX_MS.topple, FX_MS.wrap, FX_MS.freeze, FX_MS.win], [1200, 700, 900, 2500]);
  const fx = new Fx();
  fx.hit('topple', 50, 50, 0);
  fx.draw(stubContext(), v, 1199);
  assert.equal(fx.size(), 1);
  fx.draw(stubContext(), v, 1201);
  assert.equal(fx.size(), 0);
});

test('size() is 0 after every duration passes', () => {
  const fx = new Fx();
  for (const k of ['wrap', 'freeze', 'topple']) fx.hit(k, 10, 10, 0);
  fx.flip(1, ROLE.ELF, ROLE.YETI, 0, 0, 0);
  fx.flip(2, ROLE.YETI, ROLE.QUEEN, 0, 0, 0);
  fx.win(2, 0);
  assert.equal(fx.size(), 6);
  for (let t = 0; t <= 2600; t += 16) fx.draw(stubContext(), v, t);
  assert.equal(fx.size(), 0);
});

test('draw: whole pixels only, the win in the team ramp, alpha restored', () => {
  const fx = new Fx();
  for (const k of ['wrap', 'freeze', 'topple']) fx.hit(k, 100, 100, 0);
  fx.win(1, 0);
  const { g, fills } = pixels();
  fx.draw(g, v, 300);
  assert.ok(fills.length > 50);
  assert.deepEqual(g.rec.ops, [], 'no paths: everything is fillRect');
  const r = teamRamp(1);
  assert.ok([r.dark, r.base, r.light].every((c) => fills.includes(c)), 'confetti in the team ramp');
  assert.equal(g.globalAlpha, 1);
});

test('a crowd of effects is capped, newest kept', () => {
  const fx = new Fx();
  for (let i = 0; i < 500; i++) fx.hit('freeze', i, 0, 0);
  assert.ok(fx.size() <= 64);
  assert.equal(fx.list.at(-1).x, 499);
});
