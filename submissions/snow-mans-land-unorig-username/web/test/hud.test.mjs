import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventText, winBanner, matchPoint, selfPopups, pickedAtNext, meltWarnDue, tickerKeeps, leavesTracks, Hud } from '../js/hud.js';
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

test('tickerKeeps: big throws only yours or within reach; sleigh, topple and win always', () => {
  const near = new Set([7]);
  assert.equal(tickerKeeps({ id: 3, kind: 5 }, 3, near), true, 'your own throw');
  assert.equal(tickerKeeps({ id: 7, kind: 6 }, 3, near), true, 'a thrower near you');
  assert.equal(tickerKeeps({ id: 9, kind: 5 }, 3, near), false, 'far or not seen');
  assert.equal(tickerKeeps({ id: 9, kind: 6 }, 3, near), false);
  for (const kind of [7, 8, 9]) assert.equal(tickerKeeps({ id: 9, kind }, 3, near), true, `kind ${kind}`);
});

test('Hud.onScores: the first instant win of a round starts its banner once; far big throws skip the ticker', () => {
  const h = new Hud(names), sc = (tick, win, events = []) => ({ tick, win, events });
  h.onScores(sc(700, null, [{ id: 9, kind: 5, team: 1, x: 0, y: 0 }, { id: 7, kind: 6, team: 1, x: 0, y: 0 }]), 0, 3, new Set([7]));
  assert.equal(h.instant, null);
  assert.deepEqual(h.ticker.map((e) => e.text), ['Kai (Evergreens) triggered SNOWMAGEDDON!']);
  h.onScores(sc(740, { team: 0, path: 1 }), 1000, 3, new Set());
  assert.deepEqual(h.instant, { round: 1, at: 1000, team: 0, path: 1 });
  h.onScores(sc(780, { team: 0, path: 1 }), 3000, 3, new Set());
  assert.equal(h.instant.at, 1000, 'not again in the same round');
  h.onScores(sc(6700, { team: 2, path: 0 }), 9000, 3, new Set());
  assert.deepEqual(h.instant, { round: 2, at: 9000, team: 2, path: 0 }, 'a new round can show its own');
});

test('Hud.onScores: a win already standing in your first SCORES (a reload) shows no banner, in that round or later in it', () => {
  const h = new Hud(names), sc = (tick, win) => ({ tick, win, events: [] }), showing = (t) => !!h.instant && t - h.instant.at < 6000;
  h.onScores(sc(740, { team: 0, path: 1 }), 1000, 3, new Set());
  assert.equal(showing(1000), false, 'the WON pill tells a late joiner');
  h.onScores(sc(780, { team: 0, path: 1 }), 3000, 3, new Set());
  assert.equal(showing(3000), false, 'not on the second SCORES either');
  h.onScores(sc(6700, { team: 2, path: 0 }), 9000, 3, new Set());
  assert.equal(showing(9000), true, 'a win you see happen still shows');
});

test('leavesTracks: no footprints while out or in the truce (the last 200 ticks of a round)', () => {
  const len = 6000, off = 600;
  assert.equal(leavesTracks(false, 700, len, off), true);
  assert.equal(leavesTracks(true, 700, len, off), false, 'out');
  assert.equal(leavesTracks(false, 6399, len, off), true, 'the last tick before the truce');
  assert.equal(leavesTracks(false, 6400, len, off), false, 'the truce');
  assert.equal(leavesTracks(false, 6599, len, off), false);
  assert.equal(leavesTracks(false, 6600, len, off), true, 'the new round');
  assert.equal(leavesTracks(false, 400, len, off), false, "the warm-up's truce");
});

test('present melt timer: pickup tick from the flags, warn at 15 s left, gone with the present', () => {
  const [none, has] = [{ role: 0, gift: false, out: false }, { role: 0, gift: true, out: false }];
  assert.equal(pickedAtNext(none, has, 500, null), 500);
  assert.equal(pickedAtNext(has, has, 600, 500), 500);
  assert.equal(pickedAtNext(has, none, 700, 500), null);
  assert.equal(pickedAtNext(has, { ...has, role: 2 }, 700, 500), null);
  assert.deepEqual([1399, 1400, 1699, 1700].map((t) => meltWarnDue(500, t)), [false, true, true, false]);
  assert.equal(meltWarnDue(null, 9999), false);
});

test('Hud.onScores: a SLEIGH that resets a team on 2 puts "Streak broken!" in the ticker', () => {
  const h = new Hud(names), sc = (tick, loads, events = []) => ({ tick, win: null, loads, events });
  h.onScores(sc(700, [0, 2, 0, 0]), 0, 3, new Set());
  h.onScores(sc(740, [0, 0, 1, 0], [{ id: 0, kind: 7, team: 2, x: 0, y: 0 }]), 1000, 3, new Set());
  assert.deepEqual(h.ticker.map((e) => e.text), ["Santa's sleigh loads up for Team Yellow Snow!", 'Streak broken! The Evergreens are back to 0']);
  h.onScores(sc(780, [0, 0, 1, 0]), 2000, 3, new Set());
  assert.equal(h.ticker.length, 2, 'no repeat');
});
