import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HotspotForecast } from '../js/forecast.js';
import { ROLE, RULES, decodeFlags, beats, passAt, roleName, unpackMeters, unpackWin } from '../js/roles.js';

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
});

test('unpackMeters and unpackWin', () => {
  assert.deepEqual(unpackMeters(0xb61c), { crowns: [0, 1, 2, 3], loads: [3, 0, 1, 2] });
  assert.deepEqual(unpackWin(0x86), { team: 2, path: 1 });
  assert.equal(unpackWin(0), null);
});
