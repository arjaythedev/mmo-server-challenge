import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PINGS, PING_MS, KEEP, PING_EVERY, WAIT_MS, pingKind, pingReady, addPing, pingMarks, drawPings } from '../js/pings.js';
import { HOLD_MS, OUT_MS } from '../js/render.js';
import { TEAMS } from '../js/ui.js';
import { stubContext } from './canvas-stub.mjs';

// The overlay view at 3.2 px per unit, centred on (5000, 5000): w x h px.
const view = (w, h) => ({ w, h, k: 3.2, sx: (x) => w / 2 + (x - 5000) * 3.2, sy: (y) => h / 2 + (y - 5000) * 3.2 });
const ping = (x, y, at, kind = 2, team = 1) => ({ id: 9, kind, team, x, y, at });

test('pingKind: the 1-4 keys on the row or the pad, by position', () => {
  assert.deepEqual(['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Numpad1', 'Numpad4'].map(pingKind), [1, 2, 3, 4, 1, 4]);
  assert.deepEqual(['Digit0', 'Digit5', 'Numpad5', 'KeyA', '', 'Digit12'].map(pingKind), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(PINGS.slice(1), ['Queen here!', 'Yeti incoming!', 'Got a present!', 'Help!']);
});

test('addPing: newest last, at most KEEP', () => {
  const list = [];
  for (let i = 0; i < KEEP + 2; i++) addPing(list, { op: 0xa6, id: i, kind: 1, team: 0, x: 1, y: 2 }, i);
  assert.equal(list.length, KEEP);
  assert.deepEqual([list[0].id, list.at(-1).id, list.at(-1).at], [2, KEEP + 1, KEEP + 1]);
});

test('pingMarks: on screen at the spot, off screen on the edge toward it, dropped after PING_MS', () => {
  const now = 10_000, list = [ping(5000, 4900, now - 100), ping(5150, 5000, now - PING_MS + 1), ping(5120, 5150, now), ping(4000, 4000, now - PING_MS)];
  const m = pingMarks(list, now, view(600, 1080));
  assert.equal(list.length, 3, 'the one PING_MS old is gone');
  assert.deepEqual(m.map((q) => [q.edge, q.t]), [[false, 100], [true, PING_MS - 1], [true, 0]]);
  assert.deepEqual([m[0].x, m[0].y], [300, 220], '100 units up: on screen');
  assert.deepEqual([m[1].x, m[1].y], [576, 540], '150 right of a 600-px-wide (portrait) view: on its right edge, 24 px in');
  assert.deepEqual([m[2].x, m[2].y], [576, 540 + 480 * 0.71875], 'down and right: where the line meets the right edge');
  assert.ok(pingMarks(list, now, view(1920, 1080)).every((q) => !q.edge), 'a landscape view shows all of 150 units');
});

test('drawPings: text in the team colour at the spot, a team dot on the edge, alpha restored', () => {
  const g = stubContext(), now = 5000;
  drawPings(g, view(600, 1080), [ping(5000, 4900, now - 100, 4, 3), ping(5150, 5000, now, 1, 2)], now);
  assert.deepEqual(g.rec.texts, ['Help!'], 'only the on-screen ping has text');
  assert.ok(g.rec.ops.includes(`stroke ${TEAMS[3].color} 4`), 'its ring, still growing');
  assert.ok(g.rec.ops.includes(`fill ${TEAMS[2].color}`), 'the edge marker');
  assert.equal(g.globalAlpha, 1);
  const late = stubContext();
  drawPings(late, view(1920, 1080), [ping(5000, 4900, now - 2000, 3, 0)], now);
  assert.deepEqual([late.rec.texts, late.rec.ops.some((o) => o.startsWith('stroke #D55E00'))], [['Got a present!'], false], 'the ring is done, the text stays');
});

test('pingReady: the server cooldown mirrored from your last sent ping', () => {
  assert.equal(PING_EVERY, 40);
  assert.deepEqual([[-Infinity, 0], [100, 139], [100, 139.9], [100, 140], [100, 200]].map(([at, t]) => pingReady(at, t)), [true, false, false, true, true]);
});

test('drawPings: a label moves up clear of the placed labels (your label, the arrows) and is placed itself', () => {
  const g = stubContext(), v = { ...view(600, 1080), placed: [{ x: 300, y: 130, w: 100, h: 40 }] };
  drawPings(g, v, [ping(5000, 4900, 4900, 1, 0)], 5000); // its label would sit at y 117.6, inside the placed box
  assert.equal(v.placed.length, 2);
  assert.ok(v.placed[1].y < 90 && v.placed[1].y > 70, `moved up to ${v.placed[1].y}`);
  const free = { ...view(600, 1080), placed: [] };
  drawPings(stubContext(), free, [ping(5000, 4900, 4900, 1, 0)], 5000);
  assert.ok(Math.abs(free.placed[0].y - 117.6) < 1e-9, 'nothing in the way: at its spot');
});

test('WAIT_MS: the wait plate holds and fades like a pop-up', () => {
  assert.equal(WAIT_MS, HOLD_MS + OUT_MS);
});
