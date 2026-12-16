import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HotspotForecast } from '../js/forecast.js';
import { ROLE, RULES, THREAT, decodeFlags, beats, passAt, markFor, roleName, unpackMeters, unpackWin, namedIds, nearest, inEffectRange, carryLook, CROWD, NEAR, refillIn } from '../js/roles.js';

const f = (team, tier, hi) => team | (tier << 2) | (hi << 5);

test('decodeFlags: roles at tier 0', () => {
  assert.deepEqual(decodeFlags(f(1, 0, 0)), { team: 1, tier: 0, throwing: false, out: false, role: ROLE.ELF, gift: false, roof: false });
  assert.deepEqual(decodeFlags(f(2, 0, 1)), { team: 2, tier: 0, throwing: false, out: false, role: ROLE.ELF, gift: true, roof: false });
  assert.equal(decodeFlags(f(0, 0, 2)).role, ROLE.YETI);
  assert.equal(decodeFlags(f(3, 0, 3)).role, ROLE.QUEEN);
});

test('decodeFlags: a throw keeps the last role, octant is not a role', () => {
  const d = decodeFlags(f(1, 4, 7), ROLE.QUEEN, true);
  assert.deepEqual([d.throwing, d.out, d.role, d.tier, d.roof], [true, false, ROLE.QUEEN, 4, true], 'octant 7 is no roof bit either: the last one stays');
  assert.equal(decodeFlags(f(1, 4, 7), ROLE.QUEEN).roof, false);
});

test('decodeFlags: tier 7 is out, never a throw', () => {
  assert.deepEqual(decodeFlags(f(1, 7, 0), ROLE.QUEEN), { team: 1, tier: 7, throwing: false, out: true, role: ROLE.ELF, gift: false, roof: false });
  assert.equal(decodeFlags(f(1, 7, 3)).role, ROLE.QUEEN);
});

test('decodeFlags: codes 4-7 are the same roles up on the roof (bit 7, layer 1)', () => {
  for (let code = 0; code <= 7; code++) {
    for (const tier of [0, 7]) {
      const d = decodeFlags(f(2, tier, code), ROLE.QUEEN, code < 4);
      const role = [ROLE.ELF, ROLE.ELF, ROLE.YETI, ROLE.QUEEN][code & 3];
      assert.deepEqual([d.role, d.gift, d.out, d.roof], [role, (code & 3) === 1, tier === 7, code >= 4], `code ${code} tier ${tier}`);
    }
  }
});

test('beats: Queen > Elf > Yeti > Queen', () => {
  const R = [ROLE.ELF, ROLE.YETI, ROLE.QUEEN];
  const wins = R.flatMap((a) => R.filter((b) => beats(a, b)).map((b) => [a, b]));
  assert.deepEqual(wins, [[ROLE.ELF, ROLE.YETI], [ROLE.YETI, ROLE.QUEEN], [ROLE.QUEEN, ROLE.ELF]]);
  assert.equal(beats(ROLE.ELF, ROLE.ELF), false);
});

test('constants and names', () => {
  assert.deepEqual(RULES, { freeze: 60, melt: 200, effect: 80, deliver: 30, pass: 50, stray: 400 });
  assert.deepEqual([0, 2, 3].map(roleName), ['Elf', 'Yeti', 'Queen']);
});

test('refillIn: the pass refills at each jump and 600 ticks after it (royal.rs PASS_REFILL_AT)', () => {
  assert.deepEqual([0, 599, 600, 1199, 1200, 1800].map(refillIn), [600, 1, 600, 1, 600, 600]);
});

test('passAt: null at period 0, midpoint after', () => {
  const v = JSON.parse(readFileSync(new URL('./vectors.json', import.meta.url))).hotspot[0];
  const fc = new HotspotForecast(BigInt(v.seed));
  assert.equal(passAt(fc, 0), null);
  const [a, b] = [v.pos[0], v.pos[1]];
  const p = passAt(fc, 1);
  assert.ok(Math.abs(p.x - (a[0] + b[0]) / 2) < 1e-6 && Math.abs(p.y - (a[1] + b[1]) / 2) < 1e-6);
  assert.deepEqual([p.from, p.to], [fc.at(0), fc.at(1)], 'the old and new drop, for the stampede lane');
});

test("passAt: the server's Yeti Pass (royal.rs on_jump), halfway to the middle of the world on a repeat rooftop", () => {
  let repeats = 0;
  for (const { seed, pos, pass } of JSON.parse(readFileSync(new URL('./vectors.json', import.meta.url))).hotspot) {
    const fc = new HotspotForecast(BigInt(seed));
    pass.forEach(([x, y], i) => {
      const p = passAt(fc, i + 1), same = Math.hypot(pos[i + 1][0] - pos[i][0], pos[i + 1][1] - pos[i][1]) < 1000;
      assert.ok(Math.abs(p.x - x) < 0.01 && Math.abs(p.y - y) < 0.01, `seed ${seed} jump ${i + 1}: ${p.x},${p.y} vs ${x},${y}`);
      assert.deepEqual(p.from, same ? null : fc.at(i), 'the lane runs from the old drop; a repeat rooftop has none');
      repeats += same;
    });
  }
  assert.ok(repeats >= 5, `the vectors hold repeat rooftops: ${repeats}`);
});

test('markFor: what can hurt you, and only prey you can take: enemies only, never the out', () => {
  const me = (role, out = false) => ({ role, team: 0, out });
  const e = (role, team = 1, out = false, gift = false) => ({ role, team, out, gift });
  const carrier = e(ROLE.ELF, 1, false, true);
  assert.equal(THREAT, 60);
  assert.equal(markFor(me(ROLE.QUEEN), carrier, 70), 'prey', 'an enemy carrier within throwing reach');
  assert.equal(markFor(me(ROLE.QUEEN), carrier, RULES.effect), 'prey', 'reach included');
  assert.equal(markFor(me(ROLE.QUEEN), carrier, 90), null, 'beyond throwing reach');
  assert.equal(markFor(me(ROLE.QUEEN), e(ROLE.ELF), 10), null, 'never a non-carrier');
  assert.equal(markFor(me(ROLE.ELF), e(ROLE.YETI), 140), 'prey', 'an Elf: every enemy Yeti in view');
  assert.equal(markFor(me(ROLE.YETI), e(ROLE.QUEEN), 140), 'prey', 'a Yeti: every enemy Queen in view');
  assert.equal(markFor(me(ROLE.QUEEN), e(ROLE.YETI), 150), 'threat', 'an enemy Yeti anywhere in view');
  assert.equal(markFor(me(ROLE.ELF), e(ROLE.QUEEN), 150), 'threat', 'an enemy Queen anywhere in view');
  assert.equal(markFor(me(ROLE.YETI), e(ROLE.ELF), 50), 'threat');
  assert.equal(markFor(me(ROLE.YETI), e(ROLE.ELF), 60), 'threat', 'the auto-throw range included');
  assert.equal(markFor(me(ROLE.YETI), e(ROLE.ELF), 70), null, 'Elves are many: only within the auto-throw range');
  assert.equal(markFor(me(ROLE.YETI), carrier, 70), null, 'a carrier too');
  assert.equal(markFor(me(ROLE.ELF), e(ROLE.ELF), 10), null, 'same role');
  assert.equal(markFor(me(ROLE.QUEEN), e(ROLE.ELF, 0, false, true), 10), null, 'own team');
  assert.equal(markFor(me(ROLE.ELF), e(ROLE.QUEEN, 0), 10), null, 'own Queen');
  assert.equal(markFor(me(ROLE.QUEEN), e(ROLE.ELF, 1, true, true), 10), null, 'a frozen Elf');
  assert.equal(markFor(me(ROLE.YETI), e(ROLE.QUEEN, 1, true), 10), null, 'a melted Queen');
  assert.equal(markFor(me(ROLE.ELF, true), e(ROLE.QUEEN), 10), null, 'you are out');
  assert.equal(markFor(me(ROLE.ELF, true), e(ROLE.YETI), 10), null, 'you are out');
});

test('unpackMeters and unpackWin', () => {
  assert.deepEqual(unpackMeters(0xb61c), { crowns: [0, 1, 2, 3], loads: [3, 0, 1, 2] });
  assert.deepEqual(unpackWin(0x86), { team: 2, path: 1 });
  assert.equal(unpackWin(0), null);
});

test('namedIds: you, every Queen and Yeti, and the k nearest others', () => {
  const me = { id: 1, x: 0, y: 0 }, elf = (id, d) => ({ id, role: ROLE.ELF, x: d, y: 0 });
  const ents = [elf(10, 100), elf(11, 5), elf(12, 50), elf(13, 20), elf(14, 70), elf(15, 10), elf(16, 30), elf(17, 90),
    { id: 20, role: ROLE.QUEEN, x: 900, y: 0 }, { id: 21, role: ROLE.YETI, x: 1, y: 1 }];
  const ids = (k) => [...namedIds(me, ents, k)].sort((a, b) => a - b);
  assert.deepEqual(ids(6), [1, 11, 12, 13, 14, 15, 16, 20, 21], 'a near Yeti does not take a nearest slot');
  assert.deepEqual(ids(0), [1, 20, 21]);
  assert.deepEqual(ids(), ids(6), 'k defaults to 6');
  assert.deepEqual([...namedIds(me, [elf(11, 5), elf(12, -5)], 1)], [1, 11], 'a tie keeps the earlier one');
  const set = new Set([99]);
  assert.equal(namedIds(me, ents, 6, false, set), set, 'fills the given set');
  assert.equal(set.has(99), false, 'after clearing it');
});

test('namedIds in a crowd: you, your Queen, nearest prey and threat, and the k nearest within 70', () => {
  assert.deepEqual([CROWD, NEAR], [60, 70]);
  const me = { id: 1, x: 0, y: 0, role: ROLE.ELF, team: 0, out: false };
  const p = (id, role, team, x) => ({ id, role, team, out: false, x, y: 0 });
  const ents = [p(10, ROLE.ELF, 1, 100), p(11, ROLE.ELF, 1, 5), p(12, ROLE.ELF, 1, 68), p(13, ROLE.ELF, 1, 20), p(15, ROLE.ELF, 1, 10),
    p(20, ROLE.QUEEN, 0, 250), p(30, ROLE.QUEEN, 1, 40), p(31, ROLE.QUEEN, 2, 50), p(32, ROLE.QUEEN, 3, 900),
    p(40, ROLE.YETI, 1, 200), p(41, ROLE.YETI, 2, -150), p(50, ROLE.YETI, 0, 3)];
  const ids = (k, who = me) => [...namedIds(who, ents, k, true)].sort((a, b) => a - b);
  assert.deepEqual(ids(3), [1, 11, 15, 20, 30, 41, 50], 'own Yeti takes a nearest slot; Queen 30 is the nearest threat, Yeti 41 the nearest prey');
  assert.deepEqual(nearest, { prey: 41, threat: 30 }, 'reported for render.js');
  assert.deepEqual(ids(20), [1, 11, 12, 13, 15, 20, 30, 31, 41, 50], 'nobody past 70 but your Queen and the marks');
  assert.deepEqual(ids(0, { ...me, out: true }), [1, 20], 'out: no prey, no threats');
  assert.deepEqual(nearest, { prey: null, threat: null });
  ids(3); namedIds(me, ents);
  assert.deepEqual(nearest, { prey: null, threat: null }, 'outside a crowd: none');
});

test('namedIds in a crowd: a Queen names the far Yeti that topples her and rings the carrier in reach, not the near Elf', () => {
  const me = { id: 1, x: 0, y: 0, role: ROLE.QUEEN, team: 0, out: false };
  const p = (id, role, x, gift = false) => ({ id, role, team: 1, out: false, gift, x, y: 0 });
  const ents = [p(10, ROLE.ELF, 30), p(11, ROLE.ELF, 75, true), p(12, ROLE.ELF, 95, true), p(40, ROLE.YETI, 140)];
  const ids = [...namedIds(me, ents, 0, true)].sort((a, b) => a - b);
  assert.deepEqual(nearest, { prey: 11, threat: 40 }, 'the carrier at 75 is the prey; the Yeti at 140 the threat');
  assert.deepEqual(ids, [1, 11, 40], 'both named');
});

test('inEffectRange: an aim point within RULES.effect (80) of you, edge included', () => {
  const me = { x: 1000, y: 1000 };
  assert.equal(inEffectRange(me, [1000, 1000]), true, 'at your feet');
  assert.equal(inEffectRange(me, [1048, 1064]), true, 'exactly 80');
  assert.equal(inEffectRange(me, [1048, 1064.5]), false, 'just past 80');
  assert.equal(inEffectRange(me, [880, 1000]), false, '120, the throw clamp');
});

test("carryLook: a Queen's carriers stand out and enemy carriers dim; a carrier's own Queen stands out", () => {
  const who = (role, team, gift = false) => ({ role, team, gift });
  const queen = who(ROLE.QUEEN, 0), carrier = who(ROLE.ELF, 0, true);
  assert.deepEqual([who(ROLE.ELF, 0, true), who(ROLE.ELF, 2, true), who(ROLE.ELF, 0), who(ROLE.QUEEN, 0)].map((e) => carryLook(queen, e)), ['mine', 'dim', null, null]);
  assert.deepEqual([who(ROLE.QUEEN, 0), who(ROLE.QUEEN, 1), who(ROLE.ELF, 0, true)].map((e) => carryLook(carrier, e)), ['queen', null, null]);
  assert.equal(carryLook(who(ROLE.ELF, 0), who(ROLE.QUEEN, 0)), null, 'no present: no highlight');
  assert.equal(carryLook(who(ROLE.YETI, 0), who(ROLE.ELF, 0, true)), null);
});
