import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventText, winBanner, matchPoint, selfPopups, pickedAtNext, meltWarnDue, tickerKeeps, leavesTracks, unwrapWipe, banner, bannerText, clockLine, addLabel, labelText, Hud,
  goalFor, director, ordersText, calloutText, badgeText, liftLoads, slotTop, crownRefusal } from '../js/hud.js';
import { decodeFlags, ROLE } from '../js/roles.js';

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
  assert.deepEqual(selfPopups(queen, elf), ["Crown passed on: stay near Santa's ring"], 'a stray conscript handed on (main.js drops it at the wipe)');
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
  assert.deepEqual([h.start, h.end, h.s, h.win], [3200, 9200, null, null]);
  assert.equal(banner(3200, h), null, 'the result shows once: no winner banner after the celebration');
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
  assert.deepEqual([h.start, h.end, h.win], [6600, 12_600, null]);
  assert.equal(banner(6620, h), null, 'the truce showed the Snow Day leader already');
});

test('Hud: backups for a missed wipe: a WIN whose wipe has passed, the win byte going to 0, a higher ROUND_BOARD round', () => {
  const h = new Hud(names), sc = (tick, win, events = []) => ({ tick, win, events });
  h.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  h.end = 9999; // a wrong wipe tick
  assert.equal(h.onScores(sc(6620, null, [{ id: 0, kind: 9, team: 3, x: 3, y: 6600 }]), 0, 3, new Set()), true);
  assert.equal(h.start, 6600);
  const b = new Hud(names);
  b.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  b.onScores(sc(3040, { team: 0, path: 1 }), 0, 3, new Set()); // its WIN was missed
  assert.equal(b.onScores(sc(3240, null), 0, 3, new Set()), true);
  assert.deepEqual([b.start, b.end], [3240, 9240]);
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

test('bannerText: the celebration and the Snow Day truce', () => {
  assert.deepEqual(bannerText({ kind: 'truce', team: 0, path: 1, id: 7 }, 140, 'Lee88'), ['Team Candy Cane win by Stuffed Stocking, sealed by Lee88 · Fresh Snowfall in 0:07', '']);
  assert.deepEqual(bannerText({ kind: 'truce', team: 0, path: 2 }, 140, ''), ['Team Candy Cane win by Sleigh Ride · Fresh Snowfall in 0:07', '']);
  assert.deepEqual(bannerText({ kind: 'truce', team: 2, path: 3 }, 140, ''), ['Team Yellow Snow win by Snow Day!', 'Christmas Truce: scores are frozen. Fresh Snowfall in 0:07.']);
  assert.deepEqual(bannerText({ kind: 'truce' }, 140, ''), ['Christmas Truce', 'Scores are frozen. Fresh Snowfall in 0:07.']);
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
  assert.deepEqual([1399, 1400, 1699, 1700].map((t) => meltWarnDue(500, t, 6600)), [false, true, true, false]);
  assert.equal(meltWarnDue(null, 9999, 12600), false);
  assert.deepEqual([1599, 1600].map((t) => meltWarnDue(500, t, 1800)), [true, false], 'none with the wipe 200 ticks or less away: presents stop melting in the truce');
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

test('Hud.hit: no bump when a SCORES at or after the landing tick is already in', () => {
  const h = new Hud(names), sc = (tick) => ({ tick, win: null, events: [] });
  h.onScores(sc(700), 0, 3, new Set());
  h.hit(700, hitOf('topple', 500), 0);
  assert.equal(h.bonus, 0, 'that SCORES counted it already');
  assert.equal(h.labels.length, 1, 'the label still shows');
  h.hit(701, hitOf('freeze', 10), 0);
  assert.equal(h.bonus, 10);
});

// What now (spec 14.9). Tick 1500: 300 ticks since the jump at 1200, 900 (45 s) to lift-off at 2400.
const ring = { x: 5000, y: 5000, r: 200 }, next = { x: 8000, y: 5000 };
const me = (o) => ({ tick: 1500, role: ROLE.ELF, team: 0, gift: false, out: false, outAt: null, pickedAt: null, lastPick: null, x: 500, y: 5000,
  ring, next, pass: { x: 3000, y: 3000 }, queen: { x: 5100, y: 5000 }, suits: 5, volunteer: false, stocking: 33, target: 250, crowns: 1, crownsToWin: 3, held: null, ...o });

test('goalFor: an Elf heads for the ring she can reach before lift-off, else the next; a carrier for her Queen, or the ring after a recent jump when she is far; a Yeti or Queen for the ring', () => {
  assert.equal(goalFor(me({ x: 500 })), 'ring', '4,500 away: 45 s, just in time');
  assert.equal(goalFor(me({ x: 499 })), 'next', '45.01 s: Santa lifts off first');
  assert.equal(goalFor(me({ x: 4999, tick: 2390 })), 'ring', 'inside the ring');
  assert.equal(goalFor(me({ gift: true, x: 5300 })), 'queen', 'she is 200 away');
  assert.equal(goalFor(me({ gift: true, x: 5500 })), 'ring', '400 away, 15 s after a jump: meet her at the ring she is heading for');
  assert.equal(goalFor(me({ gift: true, x: 5500, tick: 1800 })), 'queen', '30 s after the jump');
  assert.equal(goalFor(me({ gift: true, x: 0, tick: 1900 })), 'queen', 'far, but no recent jump');
  assert.equal(goalFor(me({ gift: true, queen: null })), 'ring', 'no Queen yet: the conscript is crowned in the ring');
  assert.equal(goalFor(me({ role: ROLE.YETI, x: 0 })), 'ring');
  assert.equal(goalFor(me({ role: ROLE.QUEEN, x: 0 })), 'ring');
});

test('director: the first true condition of the six', () => {
  const line = (o) => director(me(o)).text;
  assert.equal(line({ out: true, outAt: 1482 }), 'Frozen: thaw in 2.1 s');
  assert.equal(line({ out: true, role: ROLE.QUEEN, outAt: 1440 }), 'Melted: back in 7 s');
  const carry = (o) => line({ tick: 1900, gift: true, pickedAt: 1540, ...o }); // 700 ticks after the jump; melts in 840
  assert.equal(carry({ x: 3900 }), 'Deliver: Queen 12 s away · melts 0:42');
  assert.equal(carry({ x: 3900, suits: 0 }), 'Deliver: Queen 12 s away · melts 0:42', 'the empty pass is further than the Queen');
  assert.equal(carry({ suits: 0 }), 'Deliver: Queen 46 s away · melts 0:42 · Yeti Pass empty', 'the empty pass is nearer');
  assert.equal(carry({ suits: 0, pass: null }), 'Deliver: Queen 46 s away · melts 0:42', 'no pass in the first minute');
  assert.equal(line({ gift: true, pickedAt: 1140, x: 3900 }), "Deliver: meet your Queen at Santa's ring · melts 0:42", 'she is 1,200 away just after a jump: as the arrow says');
  assert.equal(line({ gift: true, pickedAt: 1140, queen: null }), "Deliver: meet your Queen at Santa's ring · melts 0:42", 'no Queen yet');
  assert.equal(line({ gift: true, pickedAt: 1140, wipeIn: 140 }), 'Truce: Fresh Snowfall in 0:07', 'deliveries are frozen in the truce');
  assert.equal(line({ x: 4600, wipeIn: 200 }), 'Truce: Fresh Snowfall in 0:10', 'beats Press C: nothing scores in the truce');
  assert.equal(line({ x: 4600, wipeIn: 201 }), "Press C: be your team's Queen");
  assert.equal(line({ out: true, outAt: 1482, wipeIn: 140 }), 'Frozen: thaw in 2.1 s', 'out beats the truce');
  assert.equal(line({ lastPick: 1440, x: 5000 }), 'Next present in 0:07', 'beats Press C in the ring');
  assert.equal(line({ lastPick: 1300, x: 4600 }), "Press C: be your team's Queen", 'the next present is due; 400 from the ring');
  assert.equal(line({ x: 4600, volunteer: true }), "Grab a present in Santa's ring", 'a volunteer holds the crown');
  assert.equal(line({ x: 4599 }), "Grab a present in Santa's ring", '401 away');
  assert.equal(line({ role: ROLE.QUEEN, x: 5000, volunteer: true }), 'Walk into teammates carrying gift boxes: stocking 33/250');
  assert.equal(line({ role: ROLE.QUEEN, x: 5000 }), "Stay near Santa's ring, or press C to keep the crown", 'a conscript Queen');
  assert.equal(line({ role: ROLE.YETI, x: 5000 }), 'Hunt enemy Queens (gold halos): 1/3 topples');
  assert.equal(director(me({ x: 4600 })).cond, 5);
});

test('director: a line holds at least 3 s, a more urgent one shows at once, and a held line keeps counting down', () => {
  const c = director(me({ tick: 1500, x: 4600 }));
  assert.equal(c.cond, 5);
  assert.equal(director(me({ tick: 1550, x: 0, held: c })), c, 'out of reach, but held');
  assert.equal(director(me({ tick: 1560, x: 0, held: c })).cond, 6, 'after 3 s');
  const f = director(me({ tick: 1510, x: 4600, out: true, outAt: 1505, held: c }));
  assert.deepEqual([f.cond, f.at, f.text], [1, 1510, 'Frozen: thaw in 2.8 s'], 'frozen beats the held line at once');
  const n = director(me({ tick: 1500, lastPick: 1400 }));
  const n2 = director(me({ tick: 1520, lastPick: 1400, held: n }));
  assert.deepEqual([n.text, n2.text, n2.at], ['Next present in 0:05', 'Next present in 0:04', 1500]);
  assert.equal(director(me({ tick: 1530, lastPick: 1400, held: n2 })), n2, 'same text: the same object, so it is not measured again');
});

test('Hud.think: every 10 ticks; the badge names your team; the lift-off label says when no sleigh loads', () => {
  const h = new Hud(names);
  h.hello({ roundLen: 6000, roundOffset: 600, targets: { crowns: 3, loads: 3 } });
  h.think(me({ tick: 1500, x: 4600 }));
  assert.equal(h.line.cond, 5);
  h.think(me({ tick: 1509, out: true, outAt: 1505 }));
  assert.equal(h.line.cond, 5, 'not due until 1510');
  h.think(me({ tick: 1510, out: true, outAt: 1505 }));
  assert.equal(h.line.cond, 1);
  assert.equal(h.badge.text, 'You: ELF (Candy Cane, frozen), beats YETI, fears QUEEN');
  assert.equal(h.lift.text, 'Santa lifts off 0:45');
  assert.deepEqual([h.goal, h.arrows.ring.text, h.arrows.next.text, h.arrows.queen.text, h.arrows.pass.text],
    ['next', "Santa's ring: 45 s", "Santa's next ring: 75 s (lands 0:45)", 'Your Queen: 46 s', 'Yeti Pass: 32 s'], '45 s away with 44.5 s left: the next ring');
  const r = new Hud(names);
  r.hello({ roundLen: 6000, roundOffset: 1900, targets: {} });
  r.think(me({ tick: 2000 }));
  assert.equal(r.lift.text, 'Santa lifts off 0:20 (no sleigh this time)', "the jump at 2400 is in the round's first 30 s");
});

test('liftLoads: no sleigh in a truce or in the first 600 ticks of a round', () => {
  assert.equal(liftLoads(2400, 600, 6600), true);
  assert.equal(liftLoads(1200, 600, 6600), true, '600 ticks in');
  assert.equal(liftLoads(2400, 1900, 7900), false, '500 ticks in');
  assert.equal(liftLoads(3600, 600, 3700), false, 'the celebration');
  assert.equal(liftLoads(3600, 600, 3500), false, 'the next round, 100 ticks in');
  assert.equal(liftLoads(4800, 600, 4100), true, 'the next round, 700 ticks in');
});

test('badgeText and first-orders text: Elf, conscripted Queen, unreachable ring', () => {
  assert.equal(badgeText(ROLE.ELF, 0, false), 'You: ELF (Candy Cane), beats YETI, fears QUEEN');
  assert.equal(badgeText(ROLE.QUEEN, 1, true), 'You: QUEEN (Evergreens, melted), beats ELF, fears YETI');
  assert.deepEqual(ordersText(ROLE.ELF, 0), ["You're an ELF on Team Candy Cane", "Follow the big arrow to Santa's ring and grab a present"]);
  assert.deepEqual(ordersText(ROLE.QUEEN, 1), ["You're a QUEEN on the Evergreens", "Santa crowned you Queen! Stay near Santa's ring to meet your carriers"]);
  assert.deepEqual(ordersText(ROLE.ELF, 0, true), ["You're an ELF on Team Candy Cane", "Follow the big arrow to Santa's next ring"], 'the arrow points at the next ring');
  assert.equal(calloutText(2088.4, 460), "Santa's next ring: 2,088 away, lands in 0:23. Go!");
});

test("crownRefusal: C sends CROWN unless a volunteer holds the crown or you are out; a conscript Queen's C keeps her crown", () => {
  assert.equal(crownRefusal(ROLE.ELF, false, false), null);
  assert.equal(crownRefusal(ROLE.QUEEN, false, false), null, 'a conscript Queen becomes a volunteer');
  assert.equal(crownRefusal(ROLE.QUEEN, true, false), "You're already the Queen");
  assert.equal(crownRefusal(ROLE.YETI, true, false), 'Your crown is taken by a volunteer');
  assert.equal(crownRefusal(ROLE.QUEEN, false, true), 'Thaw out first');
  assert.equal(crownRefusal(ROLE.ELF, false, true), 'Thaw out first');
});

test('slotTop: one item at a time, the highest priority still live', () => {
  const items = [{ kind: 'card', pri: 1, end: 160 }, { kind: 'banner', pri: 3, end: 50 }, { kind: 'callout', pri: 2, end: 60 }];
  assert.deepEqual([0, 49, 50, 59, 60, 159, 160].map((t) => slotTop(items, t)?.kind ?? null), ['banner', 'banner', 'callout', 'callout', 'card', 'card', null]);
  assert.equal(slotTop([], 0), null);
});

test('Hud: the first-orders card after WELCOME and after Fresh Snowfall, the join callout, and the banner over both', () => {
  const h = new Hud(names), slot = (t) => slotTop(h.slot, t);
  h.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  h.arm(1500, true); // WELCOME
  h.think(me({ tick: 1500, x: 400 })); // Santa's ring is out of reach
  assert.equal(slot(1500).kind, 'callout');
  assert.deepEqual(slot(1500).lines, ["Santa's next ring: 7,600 away, lands in 0:45. Go!", '']);
  assert.equal(slot(1560).kind, 'card', 'the callout lasts 3 s');
  assert.deepEqual(slot(1560).lines, ["You're an ELF on Team Candy Cane", "Follow the big arrow to Santa's next ring"]);
  assert.equal(slot(1660), null, 'the card lasts 8 s');
  const w = new Hud(names);
  w.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  w.arm(1500, true);
  w.think(me({ tick: 1500, x: 4000 }));
  assert.equal(slotTop(w.slot, 1500).kind, 'card', 'reachable: no callout');
  w.think(me({ tick: 1510, x: 4500 }));
  assert.equal(slotTop(w.slot, 1510).kind, 'card');
  w.think(me({ tick: 1520, x: 4850 }));
  assert.equal(slotTop(w.slot, 1520), null, 'cut short on entering the ring');
  // a win: the celebration hides everything until the wipe, then the card; a conscript's card says so
  w.onScores({ tick: 3040, win: { team: 0, path: 1 }, events: [{ id: 7, kind: 9, team: 0, x: 1, y: 3200 }] }, 0, 3, new Set());
  w.think(me({ tick: 3040, x: 4900 }));
  assert.deepEqual(slotTop(w.slot, 3040).lines, ['Team Candy Cane win by Stuffed Stocking, sealed by Kai · Fresh Snowfall in 0:08', '']);
  assert.equal(w.roll(3200), true);
  w.think(me({ tick: 3200, x: 4900 }));
  assert.equal(slotTop(w.slot, 3200).kind, 'card', 'in the ring at the wipe: shown');
  w.think(me({ tick: 3210, x: 4900, role: ROLE.QUEEN }));
  assert.deepEqual(slotTop(w.slot, 3210).lines, ["You're a QUEEN on Team Candy Cane", "Santa crowned you Queen! Stay near Santa's ring to meet your carriers"]);
  assert.equal(slotTop(w.slot, 3360), null);
});

test('Hud: a Snow Day win gets its banner in the team colour; a tie keeps the Christmas Truce in ink', () => {
  const h = new Hud(names), sc = (territory) => ({ tick: 6420, win: null, territory, events: [] });
  h.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  h.onScores(sc([1, 2, 0, 9]), 0, 3, new Set());
  h.think(me({ tick: 6460 }));
  const b = slotTop(h.slot, 6460);
  assert.deepEqual([b.lines, b.color], [['The Frostbites win by Snow Day!', 'Christmas Truce: scores are frozen. Fresh Snowfall in 0:07.'], '#2F5BD3']);
  const t = new Hud(names);
  t.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  t.onScores(sc([1, 9, 0, 9]), 0, 3, new Set());
  t.think(me({ tick: 6460 }));
  const c = slotTop(t.slot, 6460);
  assert.deepEqual([c.lines, c.color], [['Christmas Truce', 'Scores are frozen. Fresh Snowfall in 0:07.'], '#12202b']);
});
