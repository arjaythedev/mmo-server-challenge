import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventText, winBanner, matchPoint, selfPopups, pickedAtNext, meltWarnDue, tickerKeeps, leavesTracks, unwrapWipe, banner, bannerText, clockLine, addLabel, labelText, Hud } from '../js/hud.js';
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

test('Hud.onScores: far big throws skip the ticker', () => {
  const h = new Hud(names);
  h.onScores({ tick: 700, win: null, events: [{ id: 9, kind: 5, team: 1, x: 0, y: 0 }, { id: 7, kind: 6, team: 1, x: 0, y: 0 }] }, 0, 3, new Set([7]));
  assert.deepEqual(h.ticker.map((e) => e.text), ['Kai (Evergreens) triggered SNOWMAGEDDON!']);
});

test('unwrapWipe: the nearest tick with WIN.y as its low 16 bits, ahead (a win) or behind (Snow Day), across the 16-bit boundary', () => {
  assert.equal(unwrapWipe(3040, 3200), 3200, 'a win at 3000, seen at 3040');
  assert.equal(unwrapWipe(6639, 6600), 6600, 'Snow Day, 39 ticks back');
  assert.equal(unwrapWipe(65_500, 65_700 & 0xffff), 65_700, 'ahead, past the boundary');
  assert.equal(unwrapWipe(65_560, 65_530), 65_530, 'behind, before the boundary');
  assert.equal(unwrapWipe(131_100, 131_070 & 0xffff), 131_070, 'behind, a later boundary');
  assert.equal(unwrapWipe(196_590, 196_790 & 0xffff), 196_790);
});

test('Hud: GAME_HELLO gives the round, a WIN moves its wipe, and the wipe tick starts the next round', () => {
  const h = new Hud(names), sc = (tick, win, events = []) => ({ tick, win, events });
  h.hello({ roundLen: 6000, roundOffset: 600, targets: { crowns: 3, loads: 3 } });
  assert.deepEqual([h.n, h.start, h.end], [null, 600, 6600], 'the number comes from ROUND_BOARD');
  assert.equal(h.onScores(sc(3040, { team: 0, path: 1 }, [{ id: 7, kind: 9, team: 0, x: 1, y: 3200 }]), 0, 3, new Set()), false);
  assert.deepEqual([h.end, h.win], [3200, { team: 0, path: 1, id: 7 }]);
  assert.deepEqual(banner(3100, h), { kind: 'truce', team: 0, path: 1, id: 7 }, 'the celebration');
  assert.equal(h.roll(3199), false);
  assert.equal(h.roll(3200), true);
  assert.deepEqual([h.start, h.end, h.s, h.win, h.last.tick, h.lastWin.id], [3200, 9200, null, null, 3040, 7]);
  assert.deepEqual(banner(3200, h), { kind: 'winner', team: 0, path: 1, id: 7 });
  const w = new Hud(names);
  w.hello({ roundLen: 600, roundOffset: 0, targets: {} });
  assert.deepEqual([w.n, w.start, w.end], [0, 0, 600], 'only the warm-up starts at 0');
});

test('Hud: a joiner in the celebration knows the wipe from GAME_HELLO alone', () => {
  const h = new Hud(names);
  h.hello({ roundLen: 2600, roundOffset: 600, targets: {} });
  h.onScores({ tick: 3080, win: { team: 0, path: 1 }, events: [] }, 0, 3, new Set());
  assert.deepEqual(banner(3080, h), { kind: 'truce', team: 0, path: 1 });
  assert.equal(h.roll(3200), true);
});

test('Hud: a Snow Day WIN on the wipe tick belongs to the round it ended', () => {
  const h = new Hud(names), sc = (tick, events = []) => ({ tick, win: null, territory: [1, 2, 0, 9], events });
  h.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  h.onScores(sc(6560), 0, 3, new Set());
  assert.equal(h.onScores(sc(6620, [{ id: 0, kind: 9, team: 3, x: 3, y: 6600 }]), 0, 3, new Set()), true);
  assert.deepEqual([h.start, h.end, h.win, h.lastWin], [6600, 12_600, null, { team: 3, path: 3, id: 0 }]);
  assert.deepEqual(banner(6620, h), { kind: 'winner', team: 3, path: 3 });
});

test('Hud: backups for a missed wipe: a WIN whose wipe has passed, the win byte going to 0, a higher ROUND_BOARD round', () => {
  const h = new Hud(names), sc = (tick, win, events = []) => ({ tick, win, events });
  h.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  h.end = 9999; // a wrong wipe tick
  assert.equal(h.onScores(sc(6620, null, [{ id: 0, kind: 9, team: 3, x: 3, y: 6600 }]), 0, 3, new Set()), true);
  assert.deepEqual([h.start, h.lastWin], [6600, { team: 3, path: 3, id: 0 }]);
  const b = new Hud(names);
  b.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  b.onScores(sc(3040, { team: 0, path: 1 }), 0, 3, new Set()); // its WIN was missed
  assert.equal(b.onScores(sc(3240, null), 0, 3, new Set()), true);
  assert.deepEqual([b.start, b.end, b.last.tick], [3240, 9240, 3040]);
  const r = new Hud(names);
  r.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  assert.equal(r.onBoard({ round: 1, rows: [] }, 700), false);
  assert.equal(r.n, 1, 'the number, learned');
  assert.equal(r.onBoard({ round: 2, rows: [] }, 6600), true, 'at the wipe, before its TICK_END');
  assert.deepEqual([r.n, r.start], [2, 6600]);
  assert.equal(r.onBoard({ round: 1, rows: [] }, 6610), false, 'an older board changes nothing');
  assert.equal(r.onBoard({ round: 3, rows: [] }, 9000), true, 'a wipe we missed');
  assert.deepEqual([r.n, r.start, r.end], [3, 9000, 15_000]);
});

test('Hud: a late SCORES or GAME_HELLO from before the wipe changes nothing (newer snapshots can pass a reliable gap)', () => {
  const h = new Hud(names), sc = (tick, win, events = []) => ({ tick, win, events });
  h.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  h.onBoard({ round: 1, rows: [] }, 700);
  h.onScores(sc(3005, { team: 0, path: 1 }, [{ id: 7, kind: 9, team: 0, x: 1, y: 3200 }]), 0, 3, new Set());
  assert.equal(h.roll(3200), true);
  assert.equal(h.onScores(sc(3195, { team: 0, path: 1 }), 0, 3, new Set()), false, 'the SCORES due at 3195, resent');
  assert.equal(h.s, null);
  assert.equal(h.onScores(sc(3235, null), 0, 3, new Set()), false, 'no second wipe');
  assert.deepEqual([h.n, h.start, h.end, h.s.tick], [2, 3200, 9200, 3235]);
  const g = new Hud(names);
  g.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  g.onBoard({ round: 1, rows: [] }, 6550);
  assert.equal(g.roll(6600), true);
  g.hello({ roundLen: 6000, roundOffset: 600, targets: {} }); // a TEAM_PICK reply from before the wipe
  assert.deepEqual([g.n, g.start, g.end, g.roll(6610)], [2, 6600, 12_600, false]);
});

test('bannerText: the celebration, the Snow Day truce, then the winner', () => {
  assert.deepEqual(bannerText({ kind: 'truce', team: 0, path: 1, id: 7 }, 140, 'Lee88'), ['Team Candy Cane win by Stuffed Stocking, sealed by Lee88 · Fresh Snowfall in 0:07', '']);
  assert.deepEqual(bannerText({ kind: 'truce', team: 0, path: 2 }, 140, ''), ['Team Candy Cane win by Sleigh Ride · Fresh Snowfall in 0:07', '']);
  assert.deepEqual(bannerText({ kind: 'truce', team: 2, path: 3 }, 140, ''), ['Christmas Truce', 'Scores are frozen. Fresh Snowfall in 0:07. Team Yellow Snow win by Snow Day.']);
  assert.deepEqual(bannerText({ kind: 'truce' }, 140, ''), ['Christmas Truce', 'Scores are frozen. Fresh Snowfall in 0:07.']);
  assert.deepEqual(bannerText({ kind: 'winner', team: 1, path: 0, id: 7 }, 5000, 'Kai'), ['The Evergreens win by Snowdown!', 'Kai sealed it!']);
  assert.deepEqual(bannerText({ kind: 'winner', team: 3, path: 3 }, 5000, ''), ['The Frostbites win by Snow Day!', '']);
});

test('clockLine: the round number and the time to the wipe', () => {
  assert.equal(clockLine(3, 3040), 'Round 3 · 2:32 left');
  assert.equal(clockLine(0, 400), 'Warm-up · 0:20 left');
  assert.equal(clockLine(null, 3040), '2:32 left', 'before the first ROUND_BOARD');
});

test('leavesTracks: no footprints while out or in the truce (the last 200 ticks before the wipe)', () => {
  assert.equal(leavesTracks(false, 700, 6600), true);
  assert.equal(leavesTracks(true, 700, 6600), false, 'out');
  assert.equal(leavesTracks(false, 6399, 6600), true, 'the last tick before the truce');
  assert.equal(leavesTracks(false, 6400, 6600), false, 'the truce');
  assert.equal(leavesTracks(false, 6599, 6600), false);
  assert.equal(leavesTracks(false, 3010, 3210), false, "a win's celebration");
  assert.equal(leavesTracks(false, 400, 600), false, "the warm-up's truce");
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

const hitOf = (kind, merit) => ({ id: 1, kind, merit, x: 5, y: 6 });

test('label merge: 4 freezes from one splat give one "FROZE x4 +40" label', () => {
  const ls = [];
  for (let i = 0; i < 4; i++) addLabel(ls, 100, hitOf('freeze', 10), i);
  assert.equal(ls.length, 1);
  assert.equal(labelText(ls[0]), 'FROZE x4 +40');
  assert.equal(ls[0].at, 3, 'a merge restarts the pop');
  addLabel(ls, 120, hitOf('freeze', 30), 9);
  assert.deepEqual(ls.map(labelText), ['FROZE x4 +40', 'FROZEN +30']);
  assert.equal(labelText(addLabel([], 1, hitOf('wrap', 100), 0)[0]), 'WRAPPED +100');
  assert.equal(labelText(addLabel([], 1, hitOf('topple', 500), 0)[0]), 'TOPPLED +500');
});

test('at most 8 live labels', () => {
  const ls = [];
  for (let k = 0; k < 12; k++) addLabel(ls, k, hitOf('freeze', 10), k);
  assert.deepEqual(ls.map((l) => l.key), [4, 5, 6, 7, 8, 9, 10, 11], 'the oldest go first');
});

test('Hud.hit: merit on the Points line until a SCORES from the hit tick or later', () => {
  const h = new Hud(names), sc = (tick) => ({ tick, win: null, events: [] });
  h.hit(700, hitOf('topple', 500), 0);
  h.hit(700, hitOf('topple', 500), 1);
  assert.equal(h.bonus, 1000);
  assert.equal(h.labels.length, 1);
  h.onScores(sc(680), 0, 3, new Set());
  assert.equal(h.bonus, 1000, 'an older SCORES does not have it yet');
  h.onScores(sc(720), 0, 3, new Set());
  assert.equal(h.bonus, 0);
});
