import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, isSnowman, observe, matchHits, interpDelay, firstUnseen } from '../js/world.js';
import { ROLE } from '../js/roles.js';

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
  // a record every 4 ticks draws 4.6 ticks behind: 106.6 - 4.6 = 102 is halfway
  const e = w.entities(106.6).find((q) => q.id === 9);
  assert.ok(Math.abs(e.x - 20) < 1e-9, `x=${e.x}`);
  assert.equal(e.y, 0);
  w.onInfo(9, 'Kai');
  assert.equal(w.entities(107)[0].name, 'Kai');
  w.onLeave([9]);
  assert.equal(w.entities(107).length, 0);
});

test('names: an INFO waits for its first STATE or a LEAVE, never longer', () => {
  const w = new World();
  w.onInfo(5, 'Ana'); w.onInfo(6, 'Bo');
  w.onState(10, [rec(5, 0, 0)]);
  assert.equal(w.entities(10)[0].name, 'Ana');
  w.onLeave([6]); // left view before its first STATE arrived
  assert.equal(w.names.size, 0, 'the entity holds the name, and a LEAVE drops a waiting one');
  w.onLeave([5]); w.onInfo(5, 'Ana'); w.onState(30, [rec(5, 0, 0)]); // the server sends INFO again on re-entry
  assert.equal(w.entities(30)[0].name, 'Ana');
  assert.equal(w.names.size, 0);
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
  w.onState(5, [rec(7, 3, 0, 1 | (5 << 5))]); // up on the roof with the present
  assert.deepEqual([e().roof, e().gift, e().role], [true, true, 0]);
  w.onState(6, [rec(7, 3, 0, 1 | (4 << 2) | (2 << 5))]); // throwing: still on the roof
  assert.equal(e().roof, true);
  w.onState(7, [rec(7, 3, 0, 1)]);
  assert.equal(e().roof, false);
});

// flags: team, role code (0 Elf, 1 Elf with a present, 2 Yeti, 3 Queen), tier (0 none, 1-6 a throw, 7 out)
const fl = (team, code, tier = 0) => team | (tier << 2) | (code << 5);

test('world transitions ring buffer: 64 entries, evicts by tick, nothing pushed on the wipe tick', () => {
  const w = new World(), live = () => w.transitions.filter((t) => t.tick >= 0);
  assert.equal(w.transitions.length, 64);
  w.onState(1, Array.from({ length: 70 }, (_, i) => rec(i + 1, i * 10, 0, fl(1, 0)))); // first sight pushes nothing
  assert.equal(live().length, 0);
  for (let i = 0; i < 70; i++) w.onState(2 + i, Array.from({ length: 70 }, (_, j) => rec(j + 1, j * 10, 0, fl(1, 0, j <= i ? 7 : 0)))); // one goes out per tick, ticks 2..71
  assert.equal(w.transitions.length, 64, 'never grows');
  assert.deepEqual(live().map((t) => t.tick).sort((a, b) => a - b), Array.from({ length: 64 }, (_, i) => 8 + i), 'the 6 oldest ticks went first');
  const t = live().find((q) => q.id === 70);
  assert.deepEqual([t.tick, t.team, t.x, t.role, t.out, t.after], [71, 1, 690, ROLE.ELF, true, ROLE.ELF]);
  const snap = JSON.stringify(w.transitions);
  w.onState(80, Array.from({ length: 70 }, (_, i) => rec(i + 1, i * 10, 0, fl(1, 2))), false); // the wipe tick: every role changes
  assert.equal(JSON.stringify(w.transitions), snap, 'nothing pushed on the wipe tick');
  w.onState(81, [rec(1, 0, 0, fl(1, 0))]); // a Yeti back to Elf
  const u = live().find((q) => q.tick === 81);
  assert.deepEqual([u.id, u.role, u.out, u.after], [1, ROLE.YETI, false, ROLE.ELF]);
  w.onState(81, [rec(1, 0, 0, fl(1, 0, 7))]); // a repeated tick for that player pushes nothing
  assert.equal(live().filter((q) => q.tick === 81).length, 1);
});

test('matchHits: own landing at tick L + a victim out false->true at L..L+4 counts; a role change at L..L+8 counts; a teammate or a role you do not beat never counts; STATE before TICK_END and after both match', () => {
  const L = 100, me = 1; // you are on team 1
  // Queen landing at (500, 500), a Packed Snowball: r = 3 * 25 + 8 = 83
  const w = new World(), seen = (recs) => { w.onState(L - 4, recs); w.onState(L - 1, recs); };
  seen([rec(10, 510, 500, fl(2, 1)), rec(11, 480, 520, fl(2, 0)), rec(12, 500, 530, fl(2, 0)), rec(13, 505, 505, fl(me, 0)),
    rec(14, 520, 500, fl(2, 2)), rec(15, 700, 500, fl(2, 0)), rec(16, 490, 490, fl(3, 0))]);
  w.onState(L, [rec(10, 510, 500, fl(2, 0, 7)), rec(13, 505, 505, fl(me, 0, 7))]); // their STATE before your TICK_END
  const q = { tick: L, x: 500, y: 500, r: 83, role: ROLE.QUEEN };
  assert.deepEqual(matchHits(q, w.transitions, me), [{ id: 10, kind: 'freeze', merit: 30, x: 510, y: 500 }], 'a carrier: +30; never the teammate');
  w.onState(L + 2, [rec(14, 520, 500, fl(2, 0))]); // a Yeti wrapped by someone else: a Queen does not beat a Yeti
  w.onState(L + 4, [rec(11, 480, 520, fl(2, 0, 7)), rec(15, 700, 500, fl(2, 0, 7))]); // a far record, after the TICK_END; 15 is outside r
  w.onState(L + 5, [rec(12, 500, 530, fl(2, 0, 7))]); // too late for a freeze
  assert.deepEqual(matchHits(q, w.transitions, me), [{ id: 11, kind: 'freeze', merit: 10, x: 480, y: 520 }], 'each transition matches once');
  // an unaimed throw hits only the nearest enemy (target), wherever its splat would be
  w.onState(L + 1, [rec(16, 490, 490, fl(3, 0, 7))]);
  assert.deepEqual(matchHits({ tick: L, x: 0, y: 0, r: 33, role: ROLE.QUEEN, target: 16 }, w.transitions, me).map((h) => h.id), [16]);

  // an Elf wraps a Yeti: the role change shows up to 8 ticks late; a Queen losing her crown is no hit
  const e = new World();
  e.onState(L - 1, [rec(20, 500, 500, fl(2, 2)), rec(21, 500, 500, fl(3, 2)), rec(22, 500, 500, fl(2, 3))]);
  e.onState(L + 1, [rec(22, 500, 500, fl(2, 0))]);
  e.onState(L + 4, [rec(20, 500, 500, fl(2, 2)), rec(21, 500, 500, fl(3, 2))]); // far players: a record every 4th tick
  e.onState(L + 8, [rec(20, 500, 500, fl(2, 0))]);
  e.onState(L + 9, [rec(21, 500, 500, fl(3, 0))]);
  assert.deepEqual(matchHits({ tick: L, x: 500, y: 500, r: 33, role: ROLE.ELF }, e.transitions, me), [{ id: 20, kind: 'wrap', merit: 100, x: 500, y: 500 }]);
  // a Yeti topples a Queen; an Elf you do not beat going out is no hit
  const y = new World();
  y.onState(L - 1, [rec(30, 500, 500, fl(2, 3)), rec(31, 500, 500, fl(2, 0))]);
  y.onState(L + 3, [rec(30, 500, 500, fl(2, 3, 7)), rec(31, 500, 500, fl(2, 0, 7))]);
  assert.deepEqual(matchHits({ tick: L, x: 500, y: 500, r: 33, role: ROLE.YETI }, y.transitions, me), [{ id: 30, kind: 'topple', merit: 500, x: 500, y: 500 }]);
});

test('entities carry the flash timestamp as a scalar', () => {
  const w = new World();
  w.onState(1, [rec(5, 0, 0)]);
  w.players.get(5).flashAt = 1234;
  assert.equal(w.entities(10)[0].flashAt, 1234);
});

test('a transition seen after more than 8 ticks out of sight is not recorded (it happened out of sight)', () => {
  const w = new World(), live = () => w.transitions.filter((t) => t.tick >= 0).map((t) => [t.id, t.tick]);
  w.onState(10, [rec(1, 0, 0, fl(2, 0)), rec(2, 0, 0, fl(2, 0))]);
  w.onState(18, [rec(1, 0, 0, fl(2, 0, 7))]);
  w.onState(19, [rec(2, 0, 0, fl(2, 0, 7))]);
  assert.deepEqual(live(), [[1, 18]], 'a gap of 8 counts, 9 does not');
});

test('drops: a carrier who loses the present as an Elf, not out (a delivery, or a melt); a throw hides it until it ends', () => {
  const w = new World();
  w.onState(1, [rec(4, 10, 0, fl(1, 1)), rec(5, 0, 0, fl(2, 1)), rec(6, 0, 0, fl(1, 1)), rec(7, 0, 0, fl(3, 1)), rec(8, 0, 0, fl(1, 1)), rec(9, 0, 0, fl(1, 0))]);
  assert.deepEqual(w.drops, [], 'first sight');
  w.onState(2, [rec(4, 15, 5, fl(1, 0)), rec(5, 0, 0, fl(2, 0, 7)), rec(6, 0, 0, fl(1, 2)), rec(7, 0, 0, fl(3, 0, 3)), rec(8, 0, 0, fl(1, 3)), rec(9, 0, 0, fl(1, 0))]);
  assert.deepEqual(w.drops, [{ team: 1, x: 15, y: 5 }], 'not frozen (it drops the present), suited up, throwing, crowned, or never carrying');
  w.onState(3, [rec(7, 2, 0, fl(3, 0))]);
  assert.deepEqual(w.drops, [{ team: 3, x: 2, y: 0 }], 'after the throw, and the last call\'s drops are gone');
  w.onState(4, [rec(10, 0, 0, fl(0, 1)), rec(11, 0, 0, fl(0, 1))]);
  w.onState(13, [rec(10, 0, 0, fl(0, 0))]);
  w.onState(14, [rec(11, 0, 0, fl(0, 0))], false);
  assert.deepEqual(w.drops, [], 'out of sight for 9 ticks, or the wipe');
});

test('interpDelay: max(1.6, cadence EMA + 0.6) ticks, the EMA following the latest record gap in time', () => {
  assert.equal(interpDelay({ gap: 1, cad: 1, cadAt: 0 }, 9), 1.6);
  assert.equal(interpDelay({ gap: 4, cad: 4, cadAt: 0 }, 9), 4.6);
  const e = { gap: 4, cad: 1, cadAt: 10 };
  assert.equal(interpDelay(e, 10), 1.6, 'no time passed, no change');
  assert.ok(Math.abs(interpDelay(e, 15) - (1.6 + 3 * (1 - Math.exp(-1)))) < 1e-9, 'one time constant (5 ticks) covers 63% of the way');
  assert.ok(Math.abs(interpDelay(e, 14) - (1.6 + 3 * (1 - Math.exp(-1)))) < 1e-9, 'render time stepping back changes nothing');
  assert.ok(Math.abs(interpDelay(e, 100) - 4.6) < 1e-6);
  // through World: a record every tick draws 1.6 ticks behind, every 4th tick 4.6, a lost record or a re-sighting counts as 4
  const w = new World();
  for (let t = 0; t <= 60; t++) w.onState(t, [rec(1, 5 * t), ...(t % 4 ? [] : [rec(2, 5 * t)])]);
  w.onState(80, [rec(3, 0)]); w.onState(81, [rec(3, 0)]); w.onState(99, [rec(3, 0)]);
  const at = (t) => Object.fromEntries(w.entities(t).map((q) => [q.id, q.x]));
  const x = at(60);
  assert.ok(Math.abs(x[1] - 5 * 58.4) < 1e-3, `near x=${x[1]}`);
  assert.ok(Math.abs(x[2] - 5 * 55.4) < 1e-9, `far x=${x[2]}`);
  assert.equal(w.players.get(3).gap, 4);
});

test('a player crossing 50 units glides: the cadence going 1 -> 4 -> 1 never makes the drawn player jump or step back', () => {
  const w = new World(), xs = [];
  for (let t = 0; t <= 200; t++) {
    if (t < 60 || t > 140 || t % 4 === 0) w.onState(t, [rec(1, 5 * t)]); // near, far (a record every 4th tick), near again
    for (const f of [0, 1, 2]) xs.push(w.entities(t + f / 3)[0].x); // 60 frames a second
  }
  const steps = xs.slice(91).map((x, i) => x - xs[90 + i]); // from tick 30, past the newcomer's catch-up
  // a steady 5 units a tick is 1.67 a frame; the old fixed 2 / 5 tick delays stepped 15 units back, then 15 forward
  assert.ok(Math.min(...steps) > 0.6 && Math.max(...steps) < 2.8, `frame steps ${Math.min(...steps)}..${Math.max(...steps)}`);
});

test('a step over 120 units between two records is drawn as a jump, not a slide', () => {
  const w = new World(), at = (t) => Object.fromEntries(w.entities(t).map((q) => [q.id, q.x]));
  w.onState(1, [rec(1, 0), rec(2, 0)]);
  w.onState(2, [rec(1, 5), rec(2, 5)]);
  w.onState(3, [rec(1, 126), rec(2, 125)]); // 121 units: a jump; 120: still a slide
  const x = at(5.5);
  assert.equal(x[1], 126);
  assert.ok(x[2] > 5 && x[2] < 125, `x=${x[2]}`);
  w.onState(4, [rec(1, 131)]);
  w.onState(5, [rec(1, 136)]);
  const y = at(6)[1];
  assert.ok(y > 126 && y < 136, `after the jump it slides again: x=${y}`);
  assert.equal(isSnowman(w.players.get(1), 5), false, 'the motion state still saw every record');
});

test('World.known: a name outlives LEAVE, for far sealers and Yetis; past 4,096 the least recently seen goes', () => {
  const w = new World();
  w.onInfo(1, 'Ann'); w.onInfo(2, 'Bo'); w.onLeave([1, 2]);
  assert.deepEqual([w.known.get(1), w.players.has(1)], ['Ann', false]);
  w.onInfo(1, 'Ann'); // back in view: seen again
  for (let id = 3; id <= 4097; id++) w.onInfo(id, `p${id}`);
  assert.equal(w.known.size, 4096);
  assert.deepEqual([w.known.has(2), w.known.get(1), w.known.get(4097)], [false, 'Ann', 'p4097']);
});

test('firstUnseen: each transition shows once, only the ring still holds them, and a reconnect starts over', () => {
  assert.equal(firstUnseen(0, 3, 64), 0, 'three new: from the first');
  assert.equal(firstUnseen(3, 3, 64), 3, 'shown already: nothing again');
  assert.equal(firstUnseen(2, 100, 64), 36, 'a long gap: only the 64 still held');
  assert.equal(firstUnseen(50, 5, 64), 0, 'a new World behind the cursor: from its start');
});
