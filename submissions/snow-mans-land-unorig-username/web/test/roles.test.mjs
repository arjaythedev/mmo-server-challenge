import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HotspotForecast } from '../js/forecast.js';
import { ROLE, RULES, THREAT, decodeFlags, beats, passAt, markFor, roleName, unpackMeters, unpackWin, namedIds, inEffectRange } from '../js/roles.js';

const f = (team, tier, hi) => team | (tier << 2) | (hi << 5);

test('decodeFlags: roles at tier 0', () => {
  assert.deepEqual(decodeFlags(f(1, 0, 0)), { team: 1, tier: 0, throwing: false, out: false, role: ROLE.ELF, gift: false });
  assert.deepEqual(decodeFlags(f(2, 0, 1)), { team: 2, tier: 0, throwing: false, out: false, role: ROLE.ELF, gift: true });
  assert.equal(decodeFlags(f(0, 0, 2)).role, ROLE.YETI);
  assert.equal(decodeFlags(f(3, 0, 3)).role, ROLE.QUEEN);
});

test('decodeFlags: a throw keeps the last role, octant is not a role', () => {
  const d = decodeFlags(f(1, 4, 3), ROLE.QUEEN);
  assert.deepEqual([d.throwing, d.out, d.role, d.tier], [true, false, ROLE.QUEEN, 4]);
});

test('decodeFlags: tier 7 is out, never a throw', () => {
  assert.deepEqual(decodeFlags(f(1, 7, 0), ROLE.QUEEN), { team: 1, tier: 7, throwing: false, out: true, role: ROLE.ELF, gift: false });
  assert.equal(decodeFlags(f(1, 7, 3)).role, ROLE.QUEEN);
});

test('decodeFlags: unknown role codes 4-7 are Elf', () => {
  for (let code = 4; code <= 7; code++) {
    for (const tier of [0, 7]) {
      const d = decodeFlags(f(2, tier, code), ROLE.QUEEN);
      assert.deepEqual([d.role, d.gift, d.out], [ROLE.ELF, false, tier === 7], `code ${code} tier ${tier}`);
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
  assert.deepEqual(RULES, { freeze: 60, melt: 200, effect: 80, deliver: 30, pass: 50 });
  assert.deepEqual([0, 2, 3].map(roleName), ['Elf', 'Yeti', 'Queen']);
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

test('markFor: prey anywhere, threats within 60, enemies only, never the out', () => {
  const me = (role, out = false) => ({ role, team: 0, out });
  const e = (role, team = 1, out = false) => ({ role, team, out });
  assert.equal(THREAT, 60);
  assert.equal(markFor(me(ROLE.QUEEN), e(ROLE.ELF), 500), 'prey');
  assert.equal(markFor(me(ROLE.ELF), e(ROLE.YETI), 5), 'prey');
  assert.equal(markFor(me(ROLE.YETI), e(ROLE.QUEEN), 140), 'prey');
  assert.equal(markFor(me(ROLE.ELF), e(ROLE.QUEEN), 60), 'threat');
  assert.equal(markFor(me(ROLE.ELF), e(ROLE.QUEEN), 61), null, 'beyond the auto-throw range');
  assert.equal(markFor(me(ROLE.QUEEN), e(ROLE.YETI), 10), 'threat');
  assert.equal(markFor(me(ROLE.YETI), e(ROLE.ELF), 30), 'threat');
  assert.equal(markFor(me(ROLE.ELF), e(ROLE.ELF), 10), null, 'same role');
  assert.equal(markFor(me(ROLE.QUEEN), e(ROLE.ELF, 0), 10), null, 'own team');
  assert.equal(markFor(me(ROLE.ELF), e(ROLE.QUEEN, 0), 10), null, 'own Queen');
  assert.equal(markFor(me(ROLE.QUEEN), e(ROLE.ELF, 1, true), 10), null, 'a frozen Elf');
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
});

test('inEffectRange: an aim point within RULES.effect (80) of you, edge included', () => {
  const me = { x: 1000, y: 1000 };
  assert.equal(inEffectRange(me, [1000, 1000]), true, 'at your feet');
  assert.equal(inEffectRange(me, [1048, 1064]), true, 'exactly 80');
  assert.equal(inEffectRange(me, [1048, 1064.5]), false, 'just past 80');
  assert.equal(inEffectRange(me, [880, 1000]), false, '120, the throw clamp');
});
