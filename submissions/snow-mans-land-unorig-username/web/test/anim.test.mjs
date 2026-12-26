import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Animator } from '../js/pixel/anim.js';

const ent = (o) => ({ id: 1, x: 0, y: 0, throwing: false, out: false, gift: false, ...o });

test('a still entity stays idle and breathes every 600 ms', () => {
  const a = new Animator();
  const at = (t) => a.step([ent()], t).get(1);
  assert.deepEqual({ ...at(0) }, { pose: 'idle', facing: 1, bob: 0 });
  assert.equal(at(300).bob, 0);
  assert.equal(at(600).bob, 1);
  assert.equal(at(1199).bob, 1);
  assert.equal(at(1200).bob, 0);
  assert.equal(at(1200).pose, 'idle');
});

test('moving right 2 units a step cycles walk0..walk3 every 120 ms, facing right', () => {
  const a = new Animator();
  a.step([ent({ x: 0 })], 0);
  const poses = [];
  for (let i = 1; i <= 10; i++) {
    const s = a.step([ent({ x: 2 * i })], i * 60).get(1);
    poses.push(s.pose);
    assert.equal(s.facing, 1);
    assert.equal(s.bob, 0);
  }
  assert.deepEqual(poses, ['walk0', 'walk0', 'walk1', 'walk1', 'walk2', 'walk2', 'walk3', 'walk3', 'walk0', 'walk0']);
});

test('facing follows the last horizontal move and holds when still or moving vertically', () => {
  const a = new Animator();
  a.step([ent({ x: 10 })], 0);
  assert.equal(a.step([ent({ x: 8 })], 16).get(1).facing, -1);
  assert.equal(a.step([ent({ x: 8, y: 5 })], 32).get(1).facing, -1);
  assert.equal(a.step([ent({ x: 8, y: 5 })], 48).get(1).facing, -1);
  assert.equal(a.step([ent({ x: 9, y: 5 })], 64).get(1).facing, 1);
});

test('drifting slower than 0.03 units/ms is not walking', () => {
  const a = new Animator();
  a.step([ent()], 0);
  assert.equal(a.step([ent({ x: 0.3, y: 0.3 })], 16).get(1).pose, 'idle');
});

test('running at 100 units/s on a 240 Hz screen (4 ms steps, 0.4 units each) walks and turns', () => {
  const a = new Animator();
  a.step([ent({ x: 0 })], 0);
  const poses = new Set();
  for (let i = 1; i <= 120; i++) {
    const s = a.step([ent({ x: -0.4 * i })], i * 4).get(1);
    assert.match(s.pose, /^walk/);
    assert.equal(s.facing, -1);
    poses.add(s.pose);
  }
  assert.deepEqual([...poses].sort(), ['walk0', 'walk1', 'walk2', 'walk3']);
});

test('one still frame keeps the walk cycle going; a second one stops it', () => {
  const a = new Animator();
  let x = 0, t = 0;
  const step = (dx) => a.step([ent({ x: (x += dx) })], (t += 4)).get(1).pose;
  a.step([ent()], 0);
  for (let i = 0; i < 40; i++) step(0.4); // 160 ms of walking: walk1
  assert.equal(step(0), 'walk1'); // interpolation held the position for a frame
  assert.equal(step(0.4), 'walk1'); // cycle carries on, no restart at walk0
  step(0);
  assert.equal(step(0), 'idle');
  assert.equal(step(0.4), 'walk0'); // a real stop resets the cycle
});

test('a rising throwing edge plays throw0..throw2 for 300 ms, then idle', () => {
  const a = new Animator();
  a.step([ent()], 0);
  const at = (t, throwing = true) => a.step([ent({ throwing })], t).get(1).pose;
  assert.equal(at(1000), 'throw0');
  assert.equal(at(1150), 'throw1');
  assert.equal(at(1250), 'throw2');
  assert.equal(at(1300), 'idle'); // still flagged, but the edge has played out
  assert.equal(at(1400, false), 'idle');
  assert.equal(at(1500), 'throw0');
});

test('out wins over walking and throwing', () => {
  const a = new Animator();
  a.step([ent()], 0);
  assert.equal(a.step([ent({ x: 5, out: true, throwing: true })], 16).get(1).pose, 'out');
});

test('an idle carrier carries; a walking one walks', () => {
  const a = new Animator();
  a.step([ent({ gift: true })], 0);
  assert.equal(a.step([ent({ gift: true })], 16).get(1).pose, 'carry');
  assert.equal(a.step([ent({ gift: true, x: 3 })], 32).get(1).pose, 'walk0');
});

test('a vanished id is dropped from the map', () => {
  const a = new Animator();
  a.step([ent(), ent({ id: 2 })], 0);
  const m = a.step([ent({ id: 2 })], 16);
  assert.equal(m.has(1), false);
  assert.equal(m.has(2), true);
  assert.equal(a.step([ent({ x: 9 })], 32).get(1).pose, 'idle'); // back as new: no move to walk from
});
