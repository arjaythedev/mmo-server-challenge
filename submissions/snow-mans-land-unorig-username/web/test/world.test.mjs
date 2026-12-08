import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, isSnowman, observe } from '../js/world.js';

// Ticks are 50 ms: 5 s idle = 100 ticks, 2 s of motion = 40 ticks.
const rec = (id, x, y = 0, flags = 1) => ({ id, x, y, flags });

test('snowman_after_5s_idle', () => {
  const w = new World();
  // seen walking first, so first-sight does not apply
  w.onState(1, [rec(7, 0)]);
  w.onState(2, [rec(7, 5)]);
  w.onState(3, [rec(7, 10)]);
  const e = () => w.entities(200).find((q) => q.id === 7);
  assert.equal(isSnowman(w.players.get(7), 3), false);
  for (let t = 4; t <= 102; t++) w.onState(t, [rec(7, 10)]);
  assert.equal(isSnowman(w.players.get(7), 102), false); // 99 ticks still
  w.onState(103, [rec(7, 10)]);
  assert.equal(isSnowman(w.players.get(7), 103), true);
  assert.equal(e().snowman, true);
  assert.equal(e().team, 1);
});

test('snowman_on_first_sight_if_static_two_updates', () => {
  const w = new World();
  w.onState(10, [rec(1, 50, 50), rec(2, 80, 80)]);
  assert.equal(isSnowman(w.players.get(1), 10), false); // one update is not enough to know
  w.onState(14, [rec(1, 50, 50), rec(2, 85, 80)]);
  assert.equal(isSnowman(w.players.get(1), 14), true);
  assert.equal(isSnowman(w.players.get(2), 14), false);
});

test('thaw_needs_2s_motion', () => {
  const w = new World();
  w.onState(0, [rec(3, 0)]);
  w.onState(1, [rec(3, 0)]);
  assert.equal(isSnowman(w.players.get(3), 1), true);
  let x = 0;
  for (let t = 2; t <= 39; t++) w.onState(t, [rec(3, (x += 5))]); // 38 ticks of motion
  assert.equal(isSnowman(w.players.get(3), 39), true);
  // a single still sample restarts the motion run
  w.onState(40, [rec(3, x)]);
  for (let t = 41; t <= 79; t++) w.onState(t, [rec(3, (x += 5))]); // 39 ticks since the pause
  assert.equal(isSnowman(w.players.get(3), 79), true);
  w.onState(80, [rec(3, (x += 5))]); // 40 ticks of continuous motion
  assert.equal(isSnowman(w.players.get(3), 80), false);
  // once thawed it stays a person while it keeps moving
  w.onState(81, [rec(3, (x += 5))]);
  assert.equal(isSnowman(w.players.get(3), 81), false);
});

test('far_players_interpolate_between_samples', () => {
  const w = new World();
  w.onState(100, [rec(9, 0, 0)]);
  w.onState(104, [rec(9, 40, 0)]); // a far player: one record every 4 ticks
  w.onTickEnd({ tick: 107 });
  // far players render 250 ms (5 ticks) behind: 107 - 5 = 102 is halfway
  const e = w.entities(107).find((q) => q.id === 9);
  assert.ok(Math.abs(e.x - 20) < 1e-9, `x=${e.x}`);
  assert.equal(e.y, 0);
  w.onInfo(9, 'Kai');
  assert.equal(w.entities(107)[0].name, 'Kai');
  w.onLeave([9]);
  assert.equal(w.entities(107).length, 0);
});

test('self_not_snowman_on_first_sight_but_after_5s_idle', () => {
  const e = {};
  observe(e, 0, 5, 5, true);
  observe(e, 1, 5, 5, true);
  assert.equal(isSnowman(e, 1), false);
  assert.equal(isSnowman(e, 99), false);
  assert.equal(isSnowman(e, 101), true); // still since tick 0 + 100
});

test('role_kept_across_throw_and_out_flags', () => {
  const w = new World(), e = () => w.entities(200).find((q) => q.id === 7);
  w.onState(1, [rec(7, 0, 0, 1 | (3 << 5))]); // Queen
  assert.equal(e().role, 3);
  w.onState(2, [rec(7, 1, 0, 1 | (4 << 2) | (5 << 5))]); // throwing, octant 5
  assert.equal(e().role, 3);
  w.onState(3, [rec(7, 2, 0, 1 | (7 << 2))]); // out, code 0
  assert.deepEqual([e().out, e().role], [true, 0]);
  w.onState(4, [rec(7, 3, 0, 1 | (1 << 5))]);
  assert.deepEqual([e().out, e().gift], [false, true]);
});
