import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventText, winBanner, matchPoint, selfPopups } from '../js/hud.js';
import { decodeFlags } from '../js/roles.js';

const names = (id) => ({ 7: 'Kai' })[id] || '';
const fl = (team, tier, code) => decodeFlags(team | (tier << 2) | (code << 5));

test('eventText: topple, sleigh, win and big throws', () => {
  assert.equal(eventText({ id: 7, kind: 8, team: 1 | (3 << 4), x: 0, y: 0 }, names), "Kai (Evergreens) toppled the Frostbites' Queen!");
  assert.equal(eventText({ id: 7, kind: 8, team: 3, x: 0, y: 0 }, names), "Kai (Frostbites) toppled Team Candy Cane's Queen!");
  assert.equal(eventText({ id: 4, kind: 7, team: 0, x: 1, y: 2 }, names), "Santa's sleigh loads up for Team Candy Cane!");
  assert.equal(eventText({ id: 0, kind: 9, team: 2, x: 1, y: 0 }, names), 'Team Yellow Snow win by Stuffed Stocking!');
  assert.equal(eventText({ id: 7, kind: 9, team: 1, x: 0, y: 0 }, names), 'The Evergreens win by Snowdown, thanks to Kai!');
  assert.equal(eventText({ id: 0, kind: 9, team: 3, x: 3, y: 0 }, names), 'The Frostbites win by Snow Day!');
  assert.equal(eventText({ id: 9, kind: 6, team: 2, x: 0, y: 0 }, names), 'Someone (Yellow Snow) triggered SNOWMAGEDDON!');
  assert.equal(eventText({ id: 7, kind: 5, team: 1, x: 0, y: 0 }, names), 'Kai (Evergreens) triggered AVALANCHE!');
});

test('winBanner: the win byte first, else the unique Snow Day leader of the last frozen SCORES', () => {
  const last = { territory: [10, 50, 30, 5], win: null };
  assert.deepEqual(winBanner({ team: 2, path: 2 }, last), { team: 2, path: 2 });
  assert.deepEqual(winBanner(null, last), { team: 1, path: 3 });
  assert.equal(winBanner(null, { territory: [10, 50, 50, 5], win: null }), null, 'a tie: nobody');
  assert.equal(winBanner(null, { territory: [0, 0, 0, 0], win: null }), null);
  assert.equal(winBanner(null, undefined), null);
});

test('matchPoint: 2 crowns, 2 loads or a stocking within 10% of the live target; none once won', () => {
  const t = { stockingMin: 30, crowns: 3, loads: 3, suits: 12 };
  const s = { stocking: [149, 150, 10, 0], target: 166, crowns: [0, 0, 2, 0], loads: [0, 0, 0, 2], win: null };
  assert.deepEqual(matchPoint(s, t), [1, 2, 3]);
  assert.deepEqual(matchPoint({ ...s, target: 30, stocking: [27, 26, 0, 0] }, t), [0, 2, 3]);
  assert.deepEqual(matchPoint({ ...s, win: { team: 2, path: 0 } }, t), []);
  assert.deepEqual(matchPoint(null, t), []);
});

test('selfPopups: your own flags, previous then current', () => {
  const elf = fl(1, 0, 0), carrier = fl(1, 0, 1), yeti = fl(1, 0, 2), queen = fl(1, 0, 3), frozen = fl(1, 7, 0), melted = fl(1, 7, 3);
  assert.deepEqual(selfPopups(elf, carrier), ['+1 present']);
  assert.deepEqual(selfPopups(carrier, yeti), ["Suit up! You're a Yeti"]);
  assert.deepEqual(selfPopups(elf, frozen), ['Frozen 3s']);
  assert.deepEqual(selfPopups(queen, melted), ['Melted! 10s']);
  assert.deepEqual(selfPopups(carrier, elf), ['Delivered!']);
  assert.deepEqual(selfPopups(carrier, frozen), ['Frozen 3s'], 'a frozen carrier drops the present, nothing was delivered');
  assert.deepEqual(selfPopups(elf, queen), ["Crowned! You're the Queen"]);
  assert.deepEqual(selfPopups(yeti, elf), ['Wrapped! Back to Elf']);
  assert.deepEqual(selfPopups(frozen, elf), [], 'thawing');
  assert.deepEqual(selfPopups(elf, elf), []);
  assert.deepEqual(selfPopups(null, carrier), []);
});
