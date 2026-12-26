import { test } from 'node:test';
import assert from 'node:assert/strict';
import { penta, climb, CHAIN_MS, TOP, SHAKE, SHAKE_MS, shakeAt, kick, addSpirit, wispAt, drawSpirits, queenFor, blizzardAlpha, drawBlizzard, BLIZZARD_MS, FLAKES, WISPS, GAP_MS, SPIRIT_MS, KEEP } from '../js/juice.js';
import { ROLE } from '../js/roles.js';
import { TEAMS } from '../js/ui.js';
import { stubContext } from './canvas-stub.mjs';

const near = (a, b) => Math.abs(a - b) < 0.01;

test('penta: the major pentatonic from C5, an octave every 5 steps', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map((n) => Math.round(penta(n) * 10) / 10), [523.3, 587.3, 659.3, 784, 880, 1046.5, 1760]);
});

test('climb: a step up within CHAIN_MS of the last, up to TOP; a longer gap starts over', () => {
  const l = { n: 0, at: -Infinity };
  assert.deepEqual([climb(l, 1000), climb(l, 1000 + CHAIN_MS), climb(l, 2000 + CHAIN_MS)], [0, 1, 2]);
  assert.equal(climb(l, 2001 + 2 * CHAIN_MS), 0);
  for (let i = 0; i < 20; i++) climb(l, 9000 + i);
  assert.equal(l.n, TOP);
});

test('shake: freeze < wrap < topple, fading over SHAKE_MS; a smaller kick never cuts a bigger one short', () => {
  assert.ok(SHAKE.freeze < SHAKE.wrap && SHAKE.wrap < SHAKE.topple);
  const sh = { amp: 0, at: 0 };
  kick(sh, 'topple', 1000);
  assert.equal(shakeAt(sh, 1000), SHAKE.topple);
  assert.ok(near(shakeAt(sh, 1000 + SHAKE_MS / 2), SHAKE.topple / 2));
  kick(sh, 'freeze', 1000 + SHAKE_MS / 2);
  assert.ok(near(shakeAt(sh, 1000 + SHAKE_MS / 2), SHAKE.topple / 2), 'the freeze is smaller than what is left');
  kick(sh, 'wrap', 1000 + SHAKE_MS * 0.9);
  assert.equal(shakeAt(sh, 1000 + SHAKE_MS * 0.9), SHAKE.wrap, 'more than what is left: it starts over');
  assert.equal(shakeAt(sh, 1000 + SHAKE_MS * 2), 0);
});

test('spirits: each wisp flies from the carrier to the Queen, GAP_MS after the last, and lands', () => {
  const list = [];
  addSpirit(list, [100, 100], [130, 100], 2, 1000);
  const s = list[0];
  assert.deepEqual(wispAt(s, 0, 1000), [100, 100]);
  assert.equal(wispAt(s, 1, 1000), null, 'not left yet');
  const mid = wispAt(s, 1, 1000 + GAP_MS + SPIRIT_MS / 2);
  assert.ok(near(mid[0], 115) && Math.abs(mid[1] - 100) > 1, 'halfway along, bowed to one side');
  assert.deepEqual(wispAt(s, 0, 1000 + SPIRIT_MS).map(Math.round), [130, 100]);
  assert.equal(wispAt(s, 0, 1001 + SPIRIT_MS), null);
  for (let i = 0; i < KEEP + 3; i++) addSpirit(list, [0, 0], [0, -400], 1, 2000 + i, 1200);
  assert.equal(list.length, KEEP);
});

test('drawSpirits: team-coloured wisps; landed spirits go; alpha restored', () => {
  const v = { k: 3.2, sx: (x) => x, sy: (y) => y }, list = [];
  const fills = (g, t) => g.rec.ops.filter((o) => o === `fill ${TEAMS[t].color}`).length;
  addSpirit(list, [0, 0], [30, 0], 3, 0);
  const g = stubContext();
  drawSpirits(g, v, list, SPIRIT_MS + 1);
  assert.equal(fills(g, 3), WISPS - 1, 'the first wisp landed');
  assert.ok(!g.rec.ops.some((o) => o.startsWith('stroke')), 'pixel squares edged in white, no stroked circles');
  assert.equal(g.globalAlpha, 1);
  addSpirit(list, [0, 0], [30, 0], 1, 1000);
  const h = stubContext();
  drawSpirits(h, v, list, 1000 + GAP_MS * (WISPS - 1));
  assert.deepEqual([list.length, fills(h, 1), fills(h, 3)], [1, WISPS, 0], 'the old one is gone; the new one has all its wisps out');
  drawSpirits(stubContext(), v, list, 1000 + SPIRIT_MS + GAP_MS * WISPS + 1);
  assert.equal(list.length, 0);
});

test('queenFor: the carrier\'s own team\'s nearest Queen in reach, not out; samples or plain positions', () => {
  const q = (team, x, out = false, role = ROLE.QUEEN) => ({ team, role, out, s: [{ t: 1, x, y: 0 }] });
  const qs = [q(1, 60), q(2, 5), q(1, 8, true), q(1, 30, false, ROLE.YETI), q(1, 40), q(1, 20)];
  assert.equal(queenFor(qs, 1, 0, 0), qs[5]);
  assert.equal(queenFor(qs.slice(0, 5), 1, 0, 0), qs[4], 'a far Queen\'s sample can be 3 ticks old');
  assert.equal(queenFor(qs.slice(0, 4), 1, 0, 0), null, 'none in reach: the present melted');
  const me = { team: 2, role: ROLE.QUEEN, out: false, x: 3, y: 4 };
  assert.equal(queenFor([me], 2, 0, 0), me, 'you, the Queen');
});

test('blizzard: up in 0.5 s, held, faded out by BLIZZARD_MS; a white tint and FLAKES drifting pixel flakes, the tint only under reduced motion', () => {
  assert.deepEqual([-1, 0, 250, 500, 3000, BLIZZARD_MS - 750, BLIZZARD_MS, BLIZZARD_MS + 1].map(blizzardAlpha), [0, 0, 0.5, 1, 1, 0.5, 0, 0]);
  const spy = () => { const g = { n: 0, alphas: [], rects: [], fillRect(x, y, w, h) { g.n++; g.rects.push([w, h]); } }; return new Proxy(g, { set: (o, k, v) => { if (k === 'globalAlpha') o.alphas.push(v); o[k] = v; return true; } }); };
  const v = { w: 800, h: 600 }, at = 1000;
  for (const now of [at - 1, at + BLIZZARD_MS + 1]) { const g = spy(); drawBlizzard(g, v, at, now, false); assert.equal(g.n, 0); }
  const g = spy();
  drawBlizzard(g, v, at, at + 3000, false);
  assert.deepEqual([g.n, g.alphas.at(-1)], [1 + FLAKES, 1], 'alpha restored');
  assert.ok(g.rects.slice(1).every(([w, h]) => w === h && (w === 1 || w === 2)), 'flakes are 1 or 2 px squares');
  assert.ok(g.rects.slice(1).some(([w]) => w === 2) && g.rects.slice(1).some(([w]) => w === 1));
  const h = spy();
  drawBlizzard(h, v, at, at + 3000, true);
  assert.equal(h.n, 1);
});
