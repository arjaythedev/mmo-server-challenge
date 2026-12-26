import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventText, winBanner, matchPoint, selfPopups, pickedAtNext, meltWarnDue, meltedBy, tickerKeeps, leavesTracks, unwrapWipe, banner, bannerText, clockLine, addLabel, labelText, labelAlpha, Hud,
  goalFor, director, rushText, ordersText, calloutText, badgeText, liftLoads, slotTop, crownRefusal, isVolunteer, crownBackAt, recrown, crownWaitDone, Announcer, scoreBeats,
  beatsLine, promptKey, boardRows, drawKeycap } from '../js/hud.js';
import { decodeFlags, ROLE } from '../js/roles.js';
import { TEAMS, toast } from '../js/ui.js';
import { stubContext } from './canvas-stub.mjs';
import { teamRamp } from '../js/pixel/palette.js';
import { measure } from '../js/pixel/font.js';

const names = (id) => ({ 7: 'Kai' })[id] || '';
// The SCORES fields a test leaves out: every team on 0 (the announcer reads them all).
const S0 = { territory: [0, 0, 0, 0], players: [0, 0, 0, 0], stocking: [0, 0, 0, 0], target: 30, crowns: [0, 0, 0, 0], loads: [0, 0, 0, 0], win: null, events: [] };
const fl = (team, tier, code) => decodeFlags(team | (tier << 2) | (code << 5));
// A stub that records pixel text (texts, at: [x, y, scale, color, outline]) and every fillRect as [x, y, w, h, fillStyle].
const pixelStub = () => { const g = stubContext(true, true); g.rec.rects = []; g.fillRect = (x, y, w, h) => g.rec.rects.push([x, y, w, h, g.fillStyle]); return g; };

test('eventText: topple, sleigh, win and big throws', () => {
  assert.equal(eventText({ id: 7, kind: 8, team: 1 | (3 << 4), x: 0, y: 0 }, names), "Kai (Evergreens) toppled the Frostbites' Queen!");
  assert.equal(eventText({ id: 7, kind: 8, team: 3, x: 0, y: 0 }, names), "Kai (Frostbites) toppled Team Candy Cane's Queen!");
  assert.equal(eventText({ id: 4, kind: 7, team: 0, x: 1, y: 2 }, names), "Santa's sleigh loads up for Team Candy Cane!");
  assert.equal(eventText({ id: 0, kind: 9, team: 2, x: 1, y: 0 }, names), 'Team Yellow Snow win by Stuffed Stocking!');
  assert.equal(eventText({ id: 7, kind: 9, team: 1, x: 0, y: 0 }, names), 'The Evergreens win by Snowdown, thanks to Kai!');
  assert.equal(eventText({ id: 0, kind: 9, team: 3, x: 3, y: 0 }, names), 'The Frostbites win by Snow Day!');
  assert.equal(eventText({ id: 9, kind: 6, team: 2, x: 0, y: 0 }, names), 'Someone (Yellow Snow) triggered SNOWMAGEDDON!');
  assert.equal(eventText({ id: 7, kind: 5, team: 1, x: 0, y: 0 }, names), 'Kai (Evergreens) triggered AVALANCHE!');
  assert.equal(eventText({ id: 2, kind: 10, team: 0, x: 170, y: 166 }, names), 'BLIZZARD! Everyone made it snow: 170 presents and topples');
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
  assert.deepEqual(selfPopups(carrier, elf, false, true), ['Present melted'], 'a melt is no delivery');
  assert.deepEqual(selfPopups(elf, carrier, false, true), ['+1 present']);
  assert.deepEqual(selfPopups(carrier, frozen), ['Frozen 3s · present dropped'], 'a frozen carrier drops the present, nothing was delivered');
  assert.deepEqual(selfPopups(elf, queen), ["Crowned! You're the Queen"]);
  assert.deepEqual(selfPopups(yeti, elf), ['Wrapped! Back to Elf']);
  assert.deepEqual(selfPopups(queen, elf, true), ["Crown passed on: stay near Santa's ring"], 'a stray conscript handed on, over 400 from the ring (main.js drops it at the wipe)');
  assert.deepEqual(selfPopups(queen, elf), ['Crown passed to a teammate'], "nearer the ring a teammate's C took it: no stray advice");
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
  h.onScores({ ...S0, tick: 700, win: null, events: [{ id: 9, kind: 5, team: 1, x: 0, y: 0 }, { id: 7, kind: 6, team: 1, x: 0, y: 0 }] }, 0, 3, new Set([7]));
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
  const h = new Hud(names), sc = (tick, win, events = []) => ({ ...S0, tick, win, events });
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
  h.onScores({ ...S0, tick: 3080, win: { team: 0, path: 1 }, events: [] }, 0, 3, new Set());
  assert.deepEqual(banner(3080, h), { kind: 'truce', team: 0, path: 1 });
  assert.equal(h.roll(3200), true);
});

test('Hud: a Snow Day WIN on the wipe tick belongs to the round it ended', () => {
  const h = new Hud(names), sc = (tick, events = []) => ({ ...S0, tick, win: null, territory: [1, 2, 0, 9], events });
  h.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  h.onScores(sc(6560), 0, 3, new Set());
  assert.equal(h.onScores(sc(6620, [{ id: 0, kind: 9, team: 3, x: 3, y: 6600 }]), 0, 3, new Set()), true);
  assert.deepEqual([h.start, h.end, h.win], [6600, 12_600, null]);
  assert.equal(banner(6620, h), null, 'the truce showed the Snow Day leader already');
});

test('Hud: backups for a missed wipe: a WIN whose wipe has passed, the win byte going to 0, a higher ROUND_BOARD round', () => {
  const h = new Hud(names), sc = (tick, win, events = []) => ({ ...S0, tick, win, events });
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
  const h = new Hud(names), sc = (tick, win, events = []) => ({ ...S0, tick, win, events });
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
  assert.deepEqual(bannerText({ kind: 'truce', team: 0, path: 1, id: 7 }, 140, 'Lee88'), ['Team Candy Cane win by Stuffed Stocking!', 'Sealed by Lee88 · Fresh Snowfall in 0:07']);
  assert.deepEqual(bannerText({ kind: 'truce', team: 0, path: 2 }, 140, ''), ['Team Candy Cane win by Sleigh Ride!', 'Fresh Snowfall in 0:07']);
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
  assert.deepEqual([1699, 1700, 1705].map((t) => pickedAtNext(has, has, t, 500)), [500, 1700, 1700], 'melted and picked up again in one tick: the timer restarts');
  assert.equal(pickedAtNext(has, has, 1800, null), null);
  assert.deepEqual([1399, 1400, 1699, 1700].map((t) => meltWarnDue(500, t, 6600)), [false, true, true, false]);
  assert.equal(meltWarnDue(null, 9999, 12600), false);
  assert.deepEqual([1599, 1600].map((t) => meltWarnDue(500, t, 1800)), [true, false], 'none with the wipe 200 ticks or less away: presents stop melting in the truce');
  assert.deepEqual([1699, 1700, null].map((t) => meltedBy(t === null ? null : 500, t ?? 9999)), [false, true, false], 'gone 1,200 ticks after the pickup: melted');
});

test('Hud.onScores: a SLEIGH that resets a team on 2 puts "Streak broken!" in the ticker', () => {
  const h = new Hud(names), sc = (tick, loads, events = []) => ({ ...S0, tick, win: null, loads, events });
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
  const h = new Hud(names), sc = (tick) => ({ ...S0, tick, win: null, events: [] });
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
  const h = new Hud(names), sc = (tick) => ({ ...S0, tick, win: null, events: [] });
  h.onScores(sc(700), 0, 3, new Set());
  h.hit(700, hitOf('topple', 500), 0);
  assert.equal(h.bonus, 0, 'that SCORES counted it already');
  assert.equal(h.labels.length, 1, 'the label still shows');
  h.hit(701, hitOf('freeze', 10), 0);
  assert.equal(h.bonus, 10);
});

// What now (spec 14.9). Tick 1500: 300 ticks since the jump at 1200, 900 (45 s) to lift-off at 2400.
const ring = { x: 5000, y: 5000, r: 200 }, next = { x: 8000, y: 5000 }, bounce = { x: 5300, y: 5200 }; // bounce: the next drop on the ring's rooftop
const me = (o) => ({ tick: 1500, role: ROLE.ELF, team: 0, gift: false, out: false, outAt: null, pickedAt: null, lastPick: null, x: 500, y: 5000,
  ring, next, pass: { x: 3000, y: 3000 }, queen: { x: 5100, y: 5000 }, suits: 5, volunteer: false, stocking: 33, target: 250, crowns: 1, crownsToWin: 3, held: null, ...o });

test('goalFor: an Elf heads for the ring she can reach before lift-off, else the next; a carrier for her Queen, or the ring after a recent jump when she is far; a Yeti or Queen for the ring', () => {
  assert.equal(goalFor(me({ x: 500 })), 'ring', '4,500 away: 45 s, just in time');
  assert.equal(goalFor(me({ x: 499 })), 'next', '45.01 s: Santa lifts off first');
  assert.equal(goalFor(me({ x: 499, next: bounce })), 'ring', 'he lands on the same rooftop again: one place, one arrow');
  assert.equal(goalFor(me({ x: 4999, tick: 2390 })), 'ring', 'inside the ring');
  assert.equal(goalFor(me({ gift: true, x: 5300 })), 'queen', 'she is 200 away');
  assert.equal(goalFor(me({ gift: true, x: 5500 })), 'ring', '400 away, 15 s after a jump: meet her at the ring she is heading for');
  assert.equal(goalFor(me({ gift: true, x: 5500, tick: 1800 })), 'queen', '30 s after the jump');
  assert.equal(goalFor(me({ gift: true, x: 0, tick: 1900 })), 'queen', 'far, but no recent jump');
  assert.equal(goalFor(me({ gift: true, queen: null })), 'ring', 'no Queen yet: the conscript is crowned in the ring');
  assert.equal(goalFor(me({ role: ROLE.YETI, x: 0 })), 'ring');
  assert.equal(goalFor(me({ role: ROLE.QUEEN, x: 0 })), 'ring');
});

test('director: the first true condition of the nine: out, truce, carrying, Yeti, rush, next present, Press C, walk, role hint', () => {
  const line = (o) => director(me(o)).text;
  assert.equal(line({ out: true, outAt: 1482 }), 'Frozen: thaw in 2.1 s');
  assert.equal(line({ out: true, role: ROLE.QUEEN, outAt: 1440 }), 'Melted: back in 7 s');
  const carry = (o) => line({ tick: 1900, gift: true, pickedAt: 1540, ...o }); // 700 ticks after the jump; melts in 840
  assert.equal(carry({ x: 4500 }), 'Deliver: Queen 6 s away · melts 0:42', 'the pass is over twice as far as the Queen: no offer');
  assert.equal(carry({ x: 3900, pass: null }), 'Deliver: Queen 12 s away · melts 0:42', 'no pass in the first minute');
  // the pass 9 s off, the Queen 12 s: both uses of the present (design 14.11)
  const pass = { x: 3000, y: 5000 }, offer = (o) => carry({ x: 3900, pass, ...o });
  assert.equal(offer({ suits: 7 }), 'Deliver: Queen 12 s away · melts 0:42 · or Yeti Pass 9 s (7 suits)');
  assert.equal(offer({ suits: 1 }), 'Deliver: Queen 12 s away · melts 0:42 · or Yeti Pass 9 s (1 suit)');
  assert.equal(offer({ suits: 0 }), 'Deliver: Queen 12 s away · melts 0:42 · Yeti Pass refills in 0:25', 'empty at 1900: it refills at the jump');
  assert.equal(line({ tick: 1560, gift: true, pickedAt: 1200, x: 3900, pass, suits: 0 }), "Deliver: meet your Queen at Santa's ring · melts 0:42 · Yeti Pass refills in 0:12", 'empty at 1560: the mid refill at 1800');
  assert.equal(offer({ suits: 7, wipeIn: 579 }), 'Deliver: Queen 12 s away · melts 0:42 · too late to suit up', 'the round ends under 20 s after the 9 s walk');
  assert.equal(offer({ suits: 7, wipeIn: 580 }), 'Deliver: Queen 12 s away · melts 0:42 · or Yeti Pass 9 s (7 suits)', '20 s to spare');
  assert.equal(offer({ suits: 7, queen: null }), "Deliver: meet your Queen at Santa's ring · melts 0:42 · or Yeti Pass 9 s (7 suits)", 'no Queen yet: weighed against the ring, 11 s off');
  assert.equal(line({ gift: true, pickedAt: 1140, x: 3900, pass: null }), "Deliver: meet your Queen at Santa's ring · melts 0:42", 'she is 1,200 away just after a jump: as the arrow says');
  assert.equal(line({ gift: true, pickedAt: 1140, queen: null, pass: null }), "Deliver: meet your Queen at Santa's ring · melts 0:42", 'no Queen yet');
  assert.equal(line({ gift: true, pickedAt: 1140, wipeIn: 140 }), 'Truce: Fresh Snowfall in 0:07', 'deliveries are frozen in the truce');
  assert.equal(line({ x: 4600, wipeIn: 200 }), 'Truce: Fresh Snowfall in 0:10', 'beats Press C: nothing scores in the truce');
  assert.equal(line({ x: 4600, wipeIn: 201 }), "Press C: be your team's Queen");
  assert.equal(line({ out: true, outAt: 1482, wipeIn: 140 }), 'Frozen: thaw in 2.1 s', 'out beats the truce');
  assert.equal(line({ lastPick: 1440, x: 5000 }), 'Next present in 0:07 · or press C to be Queen', 'beats Press C in the ring, and offers it');
  assert.equal(line({ lastPick: 1440, x: 5000, volunteer: true }), 'Next present in 0:07', 'a volunteer holds the crown: no offer');
  assert.equal(line({ lastPick: 1300, x: 4600 }), "Press C: be your team's Queen", 'the next present is due; 400 from the ring');
  assert.equal(line({ x: 4600, volunteer: true }), "Grab a present in Santa's ring", 'a volunteer holds the crown');
  assert.equal(line({ x: 4599 }), "Grab a present in Santa's ring", '401 away');
  assert.equal(line({ x: 499 }), 'Hold Space as you walk: your splats paint snow for Team Candy Cane', 'the next rooftop, 75 s off');
  assert.equal(line({ x: 499, next: bounce }), 'Hold Space as you walk: your splats paint snow for Team Candy Cane', 'a bounce: the ring, 45 s off');
  // tick 2390: Santa lifts off in 0.5 s, so the 3 s to his ring is too late; his next rooftop is 18 s off
  assert.equal(line({ tick: 2390, x: 4700, next: { x: 6500, y: 5000 }, volunteer: true }), "Head for Santa's next rooftop (big arrow)", 'the goal arrow points at the next rooftop');
  assert.equal(line({ role: ROLE.QUEEN, x: 5000, volunteer: true }), 'Walk into teammates carrying gift boxes: stocking 33/250');
  assert.equal(line({ role: ROLE.QUEEN, x: 5000 }), "Stay near Santa's ring, or press C to keep the crown", 'a conscript Queen');
  assert.equal(line({ role: ROLE.YETI, x: 5000 }), 'Hunt enemy Queens (gold halos): 1/3 topples');
  const rush = { tick: 2240, x: 5000, team: 3, share: [25, 31, 18, 26], start: 600, end: 6600 };
  assert.equal(line(rush), "Lift-off 0:08: splat Santa's ring! Frostbites 26% vs Evergreens 31%", 'beats Press C');
  assert.equal(line({ ...rush, lastPick: 2200 }), "Lift-off 0:08: splat Santa's ring! Frostbites 26% vs Evergreens 31%", 'beats Next present');
  assert.equal(line({ ...rush, foeYeti: { x: 5050, y: 5000, team: 1 } }), 'Splat that Yeti (green arrow): +100', 'a Yeti beats it');
  assert.equal(director(me({ x: 4600 })).cond, 7);
  assert.equal(director(me(rush)).cond, 5);
  assert.equal(director(me({ x: 499 })).cond, 8);
});

test('rushText: your share of the painted ring against the best rival, leading, trailing or tied', () => {
  assert.equal(rushText([25, 26, 18, 31], 3, 160), "Lift-off 0:08: you lead Santa's ring 31% to 26%, keep splatting");
  assert.equal(rushText([25, 31, 18, 26], 3, 160), "Lift-off 0:08: splat Santa's ring! Frostbites 26% vs Evergreens 31%");
  assert.equal(rushText([25, 31, 13, 31], 3, 160), "Lift-off 0:08: splat Santa's ring! Frostbites 31% vs Evergreens 31%", 'a tie loads no sleigh');
  assert.equal(rushText([0, 0, 0, 0], 0, 40), "Lift-off 0:02: splat Santa's ring! Candy Cane 0% vs Evergreens 0%", 'all snow');
  assert.equal(rushText([0, 0, 1, 0], 2, 200), "Lift-off 0:10: you lead Santa's ring 100% to 0%, keep splatting");
});

test('director: the lift-off rush only in the last 10 s before a loading lift-off, in or near the ring, without a present', () => {
  const rush = (o) => director(me({ tick: 2240, x: 5000, team: 3, share: [25, 31, 18, 26], start: 600, end: 6600, volunteer: true, ...o })).text;
  const go = "Lift-off 0:08: splat Santa's ring! Frostbites 26% vs Evergreens 31%";
  assert.equal(rush({}), go);
  assert.equal(rush({ tick: 2200 }), "Lift-off 0:10: splat Santa's ring! Frostbites 26% vs Evergreens 31%", '10 s left');
  assert.equal(rush({ tick: 2199 }), "Grab a present in Santa's ring", '10.05 s left');
  assert.equal(rush({ x: 4680 }), go, '320 units out: the radius and 120');
  assert.equal(rush({ x: 4679 }), "Grab a present in Santa's ring", '321 units out');
  assert.equal(rush({ start: 1900, end: 7900 }), "Grab a present in Santa's ring", "no sleigh in a round's first 30 s");
  assert.equal(rush({ end: 2400, wipeIn: 160 }), 'Truce: Fresh Snowfall in 0:08', 'the truce');
  assert.equal(rush({ end: 2500, wipeIn: 260 }), "Grab a present in Santa's ring", 'a lift-off in the truce loads none');
  assert.equal(rush({ gift: true, pickedAt: 2200, pass: null }), 'Deliver: Queen 1 s away · melts 0:58', 'a carrier delivers');
  assert.equal(rush({ role: ROLE.QUEEN }), 'Walk into teammates carrying gift boxes: stocking 33/250', 'Elves only');
  assert.equal(rush({ role: ROLE.YETI }), 'Hunt enemy Queens (gold halos): 1/3 topples', 'Elves only');
  assert.equal(rush({ share: undefined }), "Grab a present in Santa's ring", 'no share yet');
  assert.equal(rush({ ring: null }), "Grab a present in Santa's ring", 'no ring yet');
});

test('director: an Elf without a present whose goal is over 20 s away is told to paint as she walks', () => {
  const walk = (o) => director(me({ volunteer: true, ...o })).text;
  assert.equal(walk({ x: 2999 }), 'Hold Space as you walk: your splats paint snow for Team Candy Cane', 'the ring 20.01 s off');
  assert.equal(walk({ x: 3000 }), "Grab a present in Santa's ring", '20 s off');
  assert.equal(walk({ x: 0, team: 3 }), 'Hold Space as you walk: your splats paint snow for the Frostbites', 'the next rooftop, 80 s off');
  assert.equal(walk({ x: 0, volunteer: false }), 'Hold Space as you walk: your splats paint snow for Team Candy Cane', 'Press C is for the ring');
  assert.equal(walk({ x: 4600, volunteer: false }), "Press C: be your team's Queen", 'at the ring');
  assert.equal(walk({ x: 0, role: ROLE.YETI }), 'Hunt enemy Queens (gold halos): 1/3 topples');
  assert.equal(walk({ x: 0, role: ROLE.QUEEN }), 'Walk into teammates carrying gift boxes: stocking 33/250');
  assert.equal(walk({ x: 0, ring: null }), "Grab a present in Santa's ring", 'no ring yet');
});

test('director: an enemy Yeti in view tells a Queen to keep moving and an Elf to splat it, at match point too', () => {
  const yeti = { x: 700, y: 5000, team: 1 }, line = (o) => director(me({ foeYeti: yeti, crownsAll: [1, 0, 0, 0], ...o }));
  assert.equal(line({ role: ROLE.QUEEN, x: 5000, volunteer: true, foeYeti: { x: 5180, y: 5000, team: 1 } }).text, 'Enemy Yeti 2 s away: it topples you, keep moving', 'over her stocking line');
  assert.deepEqual([line({}).cond, line({}).text], [4, 'Splat that Yeti (green arrow): +100'], 'right after carrying');
  assert.equal(line({ crownsAll: [1, 2, 0, 0] }).text, 'Splat that Yeti (green arrow): +100 · one topple from winning!', 'its team is at match point');
  assert.equal(line({ crownsAll: [2, 1, 0, 0] }).text, 'Splat that Yeti (green arrow): +100', 'your own team at match point is not its');
  assert.equal(line({ lastPick: 1440, x: 5000 }).text, 'Splat that Yeti (green arrow): +100', 'beats Next present');
  assert.equal(line({ gift: true, pickedAt: 1140, x: 3900, pass: null }).text, "Deliver: meet your Queen at Santa's ring · melts 0:42", 'a carrier delivers first');
  assert.equal(line({ role: ROLE.YETI, x: 5000 }).text, 'Hunt enemy Queens (gold halos): 1/3 topples', 'a Yeti fears no Yeti');
  assert.equal(line({ out: true, outAt: 1482 }).text, 'Frozen: thaw in 2.1 s');
  assert.equal(line({ wipeIn: 140 }).text, 'Truce: Fresh Snowfall in 0:07');
  assert.equal(line({ foeYeti: null, x: 4600, volunteer: true }).text, "Grab a present in Santa's ring", 'none in view');
});

test('director: a line holds at least 3 s, a more urgent one shows at once, and a held line keeps counting down', () => {
  const c = director(me({ tick: 1500, x: 4600 }));
  assert.equal(c.cond, 7);
  assert.equal(director(me({ tick: 1550, x: 0, held: c })), c, 'out of reach, but held');
  assert.equal(director(me({ tick: 1560, x: 0, held: c })).cond, 8, 'after 3 s');
  const f = director(me({ tick: 1510, x: 4600, out: true, outAt: 1505, held: c }));
  assert.deepEqual([f.cond, f.at, f.text], [1, 1510, 'Frozen: thaw in 2.8 s'], 'frozen beats the held line at once');
  const n = director(me({ tick: 1500, lastPick: 1400 }));
  const n2 = director(me({ tick: 1520, lastPick: 1400, held: n }));
  assert.deepEqual([n.text, n2.text, n2.at], ['Next present in 0:05 · or press C to be Queen', 'Next present in 0:04 · or press C to be Queen', 1500]);
  assert.equal(director(me({ tick: 1530, lastPick: 1400, held: n2 })), n2, 'same text: the same object, so it is not measured again');
});

test('Hud.think: every 10 ticks; the badge names your team; the lift-off label says when no sleigh loads', () => {
  const h = new Hud(names);
  h.hello({ roundLen: 6000, roundOffset: 600, targets: { crowns: 3, loads: 3 } });
  h.think(me({ tick: 1500, x: 4600 }));
  assert.equal(h.line.cond, 7);
  h.think(me({ tick: 1509, out: true, outAt: 1505 }));
  assert.equal(h.line.cond, 7, 'not due until 1510');
  h.think(me({ tick: 1510, out: true, outAt: 1505 }));
  assert.equal(h.line.cond, 1);
  assert.equal(h.badge.text, 'You: ELF (Candy Cane, frozen), beats YETI, fears enemy QUEENS');
  assert.equal(h.lift.text, 'Santa lifts off 0:45');
  assert.deepEqual([h.goal, h.arrows.ring.text, h.arrows.next.text, h.arrows.queen.text, h.arrows.pass],
    ['next', "Santa's ring: 45 s", "Santa's next rooftop: 75 s (lands 0:45)", 'Your Queen: 46 s', null], '45 s away with 44.5 s left: the next ring; no pass arrow without a present');
  const r = new Hud(names);
  r.hello({ roundLen: 6000, roundOffset: 1900, targets: {} });
  r.think(me({ tick: 2000 }));
  assert.equal(r.lift.text, 'Santa lifts off 0:20 (no sleigh this time)', "the jump at 2400 is in the round's first 30 s");
  const b = new Hud(names);
  b.think(me({ x: 0, next: bounce }));
  assert.deepEqual([b.goal, b.arrows.ring.text], ['ring', "Santa's ring: 50 s (lands again 0:45)"], 'a bounce: the ring arrow says when Santa is back');
  b.think(me({ tick: 1510, x: 4000, next: bounce }));
  assert.equal(b.arrows.ring.text, "Santa's ring: 10 s", 'there before he lifts off');
});

test("Hud.think: the rush line reads the round's start and end, as the lift-off label does", () => {
  const h = new Hud(names), st = me({ tick: 2240, x: 5000, team: 3, share: [25, 31, 18, 26] });
  h.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  h.think(st);
  assert.equal(h.line.text, "Lift-off 0:08: splat Santa's ring! Frostbites 26% vs Evergreens 31%");
  const r = new Hud(names);
  r.hello({ roundLen: 6000, roundOffset: 1900, targets: {} });
  r.think(st);
  assert.equal(r.line.text, "Press C: be your team's Queen", 'no sleigh this time');
});

test("Hud.think: only an Elf gets the Queen arrow; a Queen's own SCORES position is up to 2 s old", () => {
  for (const role of [ROLE.QUEEN, ROLE.YETI]) {
    const h = new Hud(names);
    h.think(me({ role }));
    assert.equal(h.arrows.queen, null, `role ${role}`);
  }
});

test('Hud.think: the Yeti Pass arrow only for a carrier who can still suit up (design 14.11)', () => {
  const arrow = (o, end = 6600) => { const h = new Hud(names); h.hello({ roundLen: end - 600, roundOffset: 600, targets: {} }); h.think(me(o)); return h.arrows.pass?.text ?? null; };
  assert.equal(arrow({ gift: true }), 'Yeti Pass: 32 s', '5 suits left');
  for (const o of [{}, { role: ROLE.QUEEN }, { role: ROLE.YETI }]) assert.equal(arrow(o), null, `no present: ${JSON.stringify(o)}`);
  assert.equal(arrow({ gift: true, suits: 0 }), 'Yeti Pass: 32 s', 'empty, but the refill at 1800 lands before her 32 s walk ends');
  assert.equal(arrow({ gift: true, suits: 0, x: 2900, y: 3000 }), null, 'empty, and she would be there 14 s before the refill');
  assert.equal(arrow({ gift: true, suits: 0, tick: 1900 }), null, 'empty after the mid refill: the next one is at the jump, at the next pass');
  assert.equal(arrow({ gift: true }, 2540), 'Yeti Pass: 32 s', 'the round lasts 20 s past her arrival');
  assert.equal(arrow({ gift: true }, 2539), null, 'too late to suit up');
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
  assert.equal(badgeText(ROLE.ELF, 0, false), 'You: ELF (Candy Cane), beats YETI, fears enemy QUEENS');
  assert.equal(badgeText(ROLE.QUEEN, 1, true), 'You: QUEEN (Evergreens, melted), beats ELF, fears enemy YETIS');
  assert.equal(badgeText(ROLE.YETI, 2, false), 'You: YETI (Yellow Snow), beats QUEEN, fears enemy ELVES');
  assert.deepEqual(ordersText(ROLE.ELF, 0), ["You're an ELF on Team Candy Cane", "Follow the big arrow to Santa's ring and grab a present"]);
  assert.deepEqual(ordersText(ROLE.QUEEN, 1), ["You're a QUEEN on the Evergreens", "Santa crowned you Queen! Stay near Santa's ring to meet your carriers"]);
  assert.deepEqual(ordersText(ROLE.ELF, 0, true), ["You're an ELF on Team Candy Cane", "Follow the big arrow to Santa's next rooftop"], 'the arrow points at the next ring');
  const go = calloutText(88, 160, false), again = calloutText(88, 160, true);
  assert.equal(go, "Santa's next rooftop: 88 s walk, lands in 0:08. Follow the big arrow");
  assert.equal(again, 'Santa lands on this rooftop again in 0:08: 88 s walk', 'a bounce');
  assert.ok(![go, again].some((t) => /away|\d,\d/.test(t)), 'seconds, as every arrow, never raw units');
});

test("crownRefusal: C sends CROWN unless a volunteer holds the crown or you are out; a conscript Queen's C keeps her crown", () => {
  assert.equal(crownRefusal(ROLE.ELF, false, false), null);
  assert.equal(crownRefusal(ROLE.QUEEN, false, false), null, 'a conscript Queen becomes a volunteer');
  assert.equal(crownRefusal(ROLE.QUEEN, true, false), "You're already the Queen");
  assert.equal(crownRefusal(ROLE.YETI, true, false), 'Your crown is taken by a volunteer');
  assert.equal(crownRefusal(ROLE.QUEEN, false, true), 'Thaw out first');
  assert.equal(crownRefusal(ROLE.ELF, false, true), 'Thaw out first');
  // carrying: the first C warns that the present goes, a second C within 2 s (armed) sends
  assert.equal(crownRefusal(ROLE.ELF, false, false, true), 'C again to be Queen: you lose your present');
  assert.equal(crownRefusal(ROLE.ELF, false, false, true, true), null, 'armed: send');
  assert.equal(crownRefusal(ROLE.ELF, true, false, true), 'Your crown is taken by a volunteer', 'a volunteer holds it: no warning');
  assert.equal(crownRefusal(ROLE.ELF, false, true, true), 'Thaw out first', 'out: no warning');
});

test('Hud.offerCrown: the crown offer after your first delivery, 6 s, with the C keycap and your team chip', () => {
  const h = new Hud(names);
  h.offerCrown(2000, 1);
  const c = slotTop(h.slot, 2000);
  assert.deepEqual([c.lines, c.keyC, c.chip], [["Be your team's Queen: press C", "Walk into carriers to fill the stocking. You're the one who wins it"], true, TEAMS[1].color]);
  assert.equal(slotTop(h.slot, 2119), c);
  assert.equal(slotTop(h.slot, 2120), null, 'gone after 6 s');
  const g = pixelStub();
  h.draw(g, { w: 1920, h: 1080, k: 1, sx: (x) => x, sy: (y) => y }, { tick: 2000, time: 0, paint: null, self: null, next: null });
  assert.deepEqual(g.rec.texts.filter((t) => t === 'C' || t.includes('Queen')), ["Be your team's Queen: press C", 'C'], 'drawn with its keycap');
  // think() drops the first-orders card once it ends: the offer is its own kind and stays
  const w = new Hud(names);
  w.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  w.arm(1500, true);
  w.think(me({ tick: 1500, x: 4000 }));
  w.offerCrown(1700, 0);
  w.think(me({ tick: 1700, x: 4000 }));
  assert.equal(slotTop(w.slot, 1700).kind, 'offer', 'the card ended at 1660');
});

test('promptKey: a pixel keycap for "Press C", "Hold Space" and "Splat", none for a line that only mentions C', () => {
  assert.deepEqual(promptKey("Press C: be your team's Queen"), { key: 'C', text: "be your team's Queen" });
  assert.deepEqual(promptKey('Hold Space as you walk: your splats paint snow for the Frostbites'), { key: 'SPACE', text: 'Hold as you walk: your splats paint snow for the Frostbites' });
  assert.deepEqual(promptKey('Splat that Yeti (green arrow): +100'), { key: 'SPACE', text: 'Splat that Yeti (green arrow): +100' });
  assert.deepEqual(promptKey('Next present in 0:07 · or press C to be Queen'), { key: null, text: 'Next present in 0:07 · or press C to be Queen' });
});

test('Hud.draw: the C keycap on a director line that starts with "Press C", SPACE on "Hold Space", none on the waiting line that offers the crown', () => {
  const keycaps = (o) => {
    const h = new Hud(names), g = pixelStub();
    h.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
    h.think(me(o));
    h.draw(g, { w: 1920, h: 1080, k: 1, sx: (x) => x, sy: (y) => y }, { tick: 1500, time: 0, paint: null, self: { x: 25, y: 500, team: 0 }, next: null });
    return [h.line.text, g.rec.texts.filter((t) => t === 'C' || t === 'SPACE')];
  };
  assert.deepEqual(keycaps({ x: 4600 }), ["Press C: be your team's Queen", ['C']]);
  assert.deepEqual(keycaps({ x: 2999, volunteer: true }), ['Hold Space as you walk: your splats paint snow for Team Candy Cane', ['SPACE']]);
  assert.deepEqual(keycaps({ lastPick: 1440, x: 5000 }), ['Next present in 0:07 · or press C to be Queen', []]);
});

// WCAG relative luminance and contrast ratio, to check a keycap's legend against its face
const lum = (hex) => { if (hex.length === 4) hex = hex.replace(/\w/g, '$&$&'); const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('Hud.draw: the SPACE and C keycaps fit their legend with padding, on whole pixels, at 1280x800 DPR 1 and DPR 2', () => {
  for (const [h, time] of [[800, 0], [1600, 0], [1600, 500]]) {
    const q = h === 800 ? 2 : 5; // pixelScale(h) - 1
    for (const [o, key] of [[{ x: 2999, volunteer: true }, 'SPACE'], [{ x: 4600 }, 'C']]) {
      const hud = new Hud(names), g = pixelStub();
      hud.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
      hud.think(me(o));
      hud.draw(g, { w: h * 1.6, h, k: 1, sx: (x) => x + 0.5, sy: (y) => y + 0.5 }, { tick: 1500, time, paint: null, self: { x: h * 0.8, y: h * 0.6, team: 0 }, next: null });
      const [tx, ty, sc, ink] = g.rec.at[g.rec.texts.indexOf(key)], tw = measure(key, sc), at = `${key} at h ${h}, ${time} ms`;
      assert.equal(sc, q, at);
      assert.ok(Number.isInteger(tx) && Number.isInteger(ty), `${at}: legend on whole pixels`);
      // the cap's rects: those around the legend, smallest first; the face is the smallest, the rim the next
      const around = g.rec.rects.filter(([x, y, w, hh]) => x <= tx && y <= ty && x + w >= tx + tw && y + hh >= ty + 7 * q).sort((a, b) => a[2] * a[3] - b[2] * b[3]);
      const [face, rim] = around;
      for (const r of [face, rim]) assert.ok(r.slice(0, 4).every(Number.isInteger), `${at}: ${r} on whole pixels`);
      assert.ok(tx - face[0] >= 2 * q && face[0] + face[2] - (tx + tw) >= 2 * q, `${at}: 2 px of face either side of the legend`);
      assert.ok(ty - face[1] >= q && face[1] + face[3] - (ty + 7 * q) >= q, `${at}: 1 px of face over and under the legend`);
      assert.ok(contrast(ink, face[4]) >= 7, `${at}: legend ${ink} on face ${face[4]}`);
      assert.ok(contrast(rim[4], '#1d2244') >= 3, `${at}: rim ${rim[4]} stands out on the navy plate`);
    }
  }
});

test('beatsLine: who each role beats and runs from', () => {
  assert.deepEqual([ROLE.ELF, ROLE.YETI, ROLE.QUEEN].map(beatsLine), ['Wrap YETIS · Run from QUEENS', 'Topple QUEENS · Run from ELVES', 'Freeze ELVES · Run from YETIS']);
});

test('Hud.draw: the role card bottom left (portrait, role, beats) and the director line as a prompt plate above you', () => {
  const h = new Hud(names), g = pixelStub(), imgs = [], made = [];
  g.drawImage = (img, x, y, w, hh) => imgs.push([img, x, y, w, hh]);
  const makeCanvas = () => { const c = { getContext: () => stubContext(false) }; made.push(c); return c; };
  h.think(me({ x: 4000, role: ROLE.YETI }));
  const v = { w: 1920, h: 1080, k: 1, sx: (x) => x, sy: (y) => y, you: { x0: 900, y0: 500, x1: 960, y1: 540 } };
  h.draw(g, v, { tick: 1500, time: 0, paint: null, self: { x: 930, y: 560, team: 1, role: ROLE.YETI }, next: null, makeCanvas });
  const at = (t) => g.rec.at[g.rec.texts.indexOf(t)];
  for (const t of ["YOU'RE A", 'YETI', 'Topple QUEENS', 'Run from ELVES']) assert.ok(at(t) && at(t)[0] < 600 && at(t)[1] > 900, `${t}: bottom left`);
  assert.equal(at('YETI')[2], 2 * at("YOU'RE A")[2], 'the role word twice the size');
  const pr = at(h.line.text);
  assert.ok(pr && pr[1] < 500 && Math.abs(pr[0] - 930) < 600, 'the prompt plate above your YOU tag');
  assert.ok(!g.rec.texts.some((t) => t.startsWith('You: ')), 'the old badge line is gone');
  const portrait = imgs.find(([img]) => made.includes(img));
  assert.ok(portrait && portrait[1] < 200 && portrait[2] > 900, 'a sprite portrait in the card');
});

test('Hud.draw: the minimap marks the current ring (a white dot on an ink edge) and the next drop', () => {
  const h = new Hud(names), g = pixelStub();
  h.hello({ roundLen: 6000, roundOffset: 600, targets: {} }); // not the truce: the map in its corner
  h.draw(g, { w: 1920, h: 1080, k: 1, sx: (x) => x, sy: (y) => y }, { tick: 1500, time: 0, paint: null, self: null, next: { x: 8000, y: 5000 }, drop: ring });
  const sq = g.rec.rects.filter(([x, y, w, hh]) => x >= 1754 && y >= 914 && w === hh && w <= 12);
  assert.deepEqual(sq, [[1869, 984, 10, 10, '#7a8fa0'], [1823, 983, 12, 12, '#12202b'], [1825, 985, 8, 8, '#fff']], 'the map spans 1754-1904 at 1080p: square marks');
});

test("Hud.draw: after Fresh Snowfall the board says it is last round's until the new round's board comes", () => {
  const v = { w: 1920, h: 1080, k: 1, sx: (x) => x, sy: (y) => y }, rows = [{ name: 'Kai', team: 1, points: 90 }];
  const board = (h, tick) => { const g = pixelStub(); h.draw(g, v, { tick, time: 0, paint: null, self: null, next: null }); return g.rec.texts.filter((t) => /final|Kai/.test(t)); };
  const h = new Hud(names);
  h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  h.onBoard({ round: 1, rows }, 700);
  assert.deepEqual(board(h, 700), ['1. Kai']);
  h.roll(6600);
  assert.deepEqual(board(h, 6600), ['Round 1 final', '1. Kai']);
  h.onBoard({ round: 2, rows }, 6640);
  assert.deepEqual(board(h, 6640), ['1. Kai'], "the new round's board");
  const w = new Hud(names);
  w.hello({ roundLen: 600, roundOffset: 0, targets: T3 });
  w.onBoard({ round: 0, rows }, 100);
  w.roll(600);
  assert.deepEqual(board(w, 600), ['Warm-up final', '1. Kai']);
});

test('boardRows: the round board shows the top 5 and you', () => {
  const rows = ['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Fay', 'Gus'].map((name, i) => ({ name, team: i & 3, points: 100 - i }));
  const names5 = (r) => r.map((x) => `${x.n}.${x.name}${x.you ? '*' : ''}`);
  assert.deepEqual(names5(boardRows(rows, 'Bo', 9, 0)), ['1.Ann', '2.Bo*', '3.Cy', '4.Di', '5.Ed'], 'you in the top 5: no extra row');
  assert.deepEqual(names5(boardRows(rows, 'Gus', 7, 94)), ['1.Ann', '2.Bo', '3.Cy', '4.Di', '5.Ed', '7.Gus*'], 'your board row');
  assert.deepEqual(boardRows(rows, 'Zed', 42, 12).at(-1), { n: 42, name: 'Zed', team: 0, points: 12, you: true }, 'off the board: your rank and points from SCORES');
  assert.equal(boardRows(rows, 'Zed', 0, 0, 0).length, 5, 'no rank yet: no row');
  assert.equal(boardRows(rows, '', 3, 0).length, 5, 'not playing: no row');
  const h = new Hud(names), g = pixelStub();
  h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  h.onBoard({ round: 1, rows }, 700);
  h.draw(g, { w: 1920, h: 1080, k: 1, sx: (x) => x, sy: (y) => y }, { tick: 700, time: 0, paint: null, self: { x: 25, y: 500, team: 2, name: 'Gus' }, next: null });
  assert.deepEqual(g.rec.texts.filter((t) => /^\d+\. /.test(t)), ['1. Ann', '2. Bo', '3. Cy', '4. Di', '5. Ed', '7. Gus']);
});

test('the crown across a drop: a volunteer Queen, not melted, presses C again on a restore into the same round, then waits to see it work', () => {
  assert.equal(crownBackAt(ROLE.QUEEN, true, false, 600), 600);
  assert.equal(crownBackAt(ROLE.QUEEN, false, false, 600), null, 'a conscript');
  assert.equal(crownBackAt(ROLE.QUEEN, true, true, 600), null, 'melted: an automatic C must not end the melt');
  assert.equal(crownBackAt(ROLE.ELF, true, false, 600), null, "a teammate's crown");
  assert.equal(recrown(600, 600), true, 'the same round');
  assert.equal(recrown(600, 6600), false, 'the round changed while she was away');
  assert.equal(recrown(null, 600), false, 'not a volunteer Queen at the drop');
  // the C went at tick 1000
  assert.equal(crownWaitDone(ROLE.ELF, false, true, 980, 1000), null, 'the SCORES from before the drop still has her bit: no alarm');
  assert.equal(crownWaitDone(ROLE.ELF, false, false, undefined, 1000), null, 'no SCORES yet');
  assert.equal(crownWaitDone(ROLE.ELF, false, false, 1020, 1000), null, 'a newer SCORES, nobody crowned yet: wait on');
  assert.equal(crownWaitDone(ROLE.QUEEN, false, false, 980, 1000), 'ok', 'Queen again');
  assert.equal(crownWaitDone(ROLE.ELF, false, true, 1020, 1000), 'taken', "a newer SCORES with the bit, and she is not Queen: a teammate's crown");
  assert.equal(crownWaitDone(ROLE.ELF, true, true, 1020, 1000), null, 'a throw showing keeps the old role: her own crown may be that bit');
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
  assert.deepEqual(slot(1500).lines, ["Santa's next rooftop: 76 s walk, lands in 0:45. Follow the big arrow", '']);
  assert.equal(slot(1560).kind, 'card', 'the callout lasts 3 s');
  assert.deepEqual(slot(1560).lines, ["You're an ELF on Team Candy Cane", "Follow the big arrow to Santa's next rooftop"]);
  assert.equal(slot(1660), null, 'the card lasts 8 s');
  const b = new Hud(names); // a bounce: the callout and card point at the ring, as the one arrow does
  b.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  b.arm(1500, true);
  b.think(me({ tick: 1500, x: 0, next: bounce }));
  assert.deepEqual(slotTop(b.slot, 1500).lines, ['Santa lands on this rooftop again in 0:45: 50 s walk', '']);
  assert.deepEqual(slotTop(b.slot, 1560).lines, ["You're an ELF on Team Candy Cane", "Follow the big arrow to Santa's ring and grab a present"]);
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
  w.onScores({ ...S0, tick: 3040, win: { team: 0, path: 1 }, events: [{ id: 7, kind: 9, team: 0, x: 1, y: 3200 }] }, 0, 3, new Set());
  w.think(me({ tick: 3040, x: 4900 }));
  assert.deepEqual(slotTop(w.slot, 3040).lines, ['Team Candy Cane win by Stuffed Stocking!', 'Sealed by Kai · Fresh Snowfall in 0:08']);
  assert.equal(w.roll(3200), true);
  w.think(me({ tick: 3200, x: 4900 }));
  assert.equal(slotTop(w.slot, 3200).kind, 'card', 'in the ring at the wipe: shown');
  w.think(me({ tick: 3210, x: 4900, role: ROLE.QUEEN }));
  assert.deepEqual(slotTop(w.slot, 3210).lines, ["You're a QUEEN on Team Candy Cane", "Santa crowned you Queen! Stay near Santa's ring to meet your carriers"]);
  assert.equal(slotTop(w.slot, 3360), null);
});

test('Hud: a GAME_HELLO (the reply to your TEAM_PICK or RESUME) thinks again at the next TICK_END, so the card names your pick from then on, not the team you were first given', () => {
  const h = new Hud(names);
  h.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  h.arm(1500, true);
  h.think(me({ tick: 1500, x: 4000 })); // WELCOME's tick: still the team the server gave
  h.hello({ roundLen: 6000, roundOffset: 600, targets: {} });
  h.think(me({ tick: 1502, x: 4000, team: 3 }));
  assert.deepEqual(slotTop(h.slot, 1502).lines, ["You're an ELF on the Frostbites", "Follow the big arrow to Santa's ring and grab a present"]);
  assert.match(h.badge.text, /^You: ELF \(Frostbites\)/);
});

test('Hud: a Snow Day win gets its banner in the team colour; a tie keeps the Christmas Truce in ink', () => {
  const h = new Hud(names), sc = (territory) => ({ ...S0, tick: 6420, win: null, territory, events: [] });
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

test('Hud: warm-up shows no Snow Day banner', () => {
  const stings = [], h = new Hud(names, (k) => stings.push(k));
  h.hello({ roundLen: 600, roundOffset: 0, targets: T3 }); // the warm-up: round 0
  h.onScores({ ...S0, tick: 420, territory: [1, 2, 0, 9] }, 0, 3, new Set());
  h.think(me({ tick: 300 }));
  h.think(me({ tick: 460 }));
  const b = slotTop(h.slot, 460);
  assert.equal(b?.team, undefined);
  assert.deepEqual(banner(460, h), { kind: 'truce' }, 'no winner in the warm-up truce');
  assert.ok(!b || !b.lines[0].includes('win'), 'no Snow Day win banner');
  assert.ok(!stings.includes('win'), 'no win sting');
});

test('Hud: warm-up instant win still shows', () => {
  const stings = [], h = new Hud(names, (k) => stings.push(k));
  h.hello({ roundLen: 6000, roundOffset: 0, targets: T3 });
  h.think(me({ tick: 2000 }));
  h.onScores({ ...S0, tick: 3040, win: { team: 0, path: 1 }, events: [{ id: 7, kind: 9, team: 0, x: 1, y: 3200 }] }, 0, 3, new Set());
  h.think(me({ tick: 3040 }));
  assert.deepEqual(slotTop(h.slot, 3040).lines[0], 'Team Candy Cane win by Stuffed Stocking!');
  assert.ok(stings.includes('win'));
});

test('Hud: a role change shows a big banner with its beats line for 2.5 s, not at the wipe or the first think', () => {
  const h = new Hud(names);
  h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  h.think(me({ tick: 1500 }));
  assert.equal(slotTop(h.slot, 1500), null, 'the first think sets your role');
  h.think(me({ tick: 1510, role: ROLE.YETI }));
  const b = slotTop(h.slot, 1510);
  assert.deepEqual([b.kind, b.lines], ['role', ["YOU'RE A YETI!", 'Topple QUEENS · Run from ELVES']]);
  assert.equal(slotTop(h.slot, 1559)?.kind, 'role');
  assert.equal(slotTop(h.slot, 1560), null, 'gone after 2.5 s');
  const g = pixelStub();
  h.draw(g, { w: 1920, h: 1080, k: 1, sx: (x) => x, sy: (y) => y }, { tick: 1520, time: 0, paint: null, self: null, next: null });
  assert.ok(g.rec.texts.includes("YOU'RE A YETI!") && g.rec.texts.includes('Topple QUEENS · Run from ELVES'), 'drawn');
  h.roll(6600); // the wipe makes everyone an Elf again: the first-orders card says so
  h.think(me({ tick: 6600 }));
  assert.notEqual(slotTop(h.slot, 6600)?.kind, 'role');
});

// ---- the announcer: a banner and a sting for round-defining beats, from SCORES and the round clock
const T3 = { stockingMin: 30, crowns: 3, loads: 3, suits: 12 };
const full = (tick, o = {}) => ({ ...S0, tick, target: 250, ...o });
const beat = (kind) => ({ kind, lines: [kind, ''] });
const TOPPLE = { id: 7, kind: 8, team: 1 | (3 << 4), x: 0, y: 0 }, SLEIGH = { id: 1, kind: 7, team: 2, x: 0, y: 0 };

test('Announcer.push: the rarest of beats that fire together wins; the queue keeps the 3 rarest, rarest first, the newest of a kind', () => {
  const a = new Announcer(), kinds = () => a.q.map((q) => q.kind);
  a.push([], 0);
  assert.deepEqual(kinds(), []);
  a.push([beat('topple'), beat('match'), beat('sleigh')], 0);
  assert.deepEqual(kinds(), ['match'], 'together: only the rarest');
  a.push([beat('topple')], 1);
  a.push([beat('lead')], 2);
  assert.deepEqual(kinds(), ['match', 'lead', 'topple']);
  a.push([beat('final')], 3);
  assert.deepEqual(kinds(), ['final', 'match', 'lead'], 'over the cap: the commonest goes');
  a.push([beat('sleigh')], 4);
  assert.deepEqual(kinds(), ['final', 'match', 'lead'], 'commoner than all of a full queue: dropped');
  a.push([{ kind: 'lead', lines: ['newer', ''] }], 5);
  assert.deepEqual([kinds(), a.q[2].lines[0], a.q[2].t], [['final', 'match', 'lead'], 'newer', 5], 'one of a kind, the newest');
});

test('Announcer.next: a banner every 2.5 s at most, the rarest queued first, none 5 s old', () => {
  const a = new Announcer();
  assert.equal(a.next(0), null);
  a.push([beat('topple')], 0);
  a.push([beat('match')], 0);
  a.push([beat('sleigh')], 0);
  const m = a.next(10);
  assert.deepEqual([m.kind, m.at], ['match', 10]);
  assert.equal(a.next(59), null, 'it shows for 50 ticks');
  assert.equal(a.cur, m);
  assert.equal(a.next(60).kind, 'sleigh');
  assert.equal(a.next(110), null, 'the topple queued at 0 is 110 ticks old');
  assert.deepEqual([a.q, a.cur], [[], null]);
});

test('scoreBeats: the first SCORES after a join or a rejoin only sets state', () => {
  const a = new Announcer();
  assert.deepEqual(scoreBeats(a, full(700, { stocking: [100, 0, 0, 0], crowns: [2, 0, 0, 0], events: [TOPPLE, SLEIGH] }), T3, names), []);
  assert.deepEqual([a.lead, [...a.seen]], [0, [0]], 'the leader and the match point are known');
  assert.deepEqual(scoreBeats(a, full(740, { stocking: [100, 0, 0, 0], crowns: [2, 0, 0, 0] }), T3, names), [], 'nothing new');
  a.reset();
  const m = full(780, { stocking: [0, 120, 0, 0], loads: [0, 0, 2, 0], events: [TOPPLE] });
  assert.deepEqual(scoreBeats(a, m, T3, names), [], 'a rejoin: again');
  assert.deepEqual(scoreBeats(a, { ...m, tick: 820 }, T3, names).map((b) => b.kind), ['topple'], 'then only what is new');
});

test('scoreBeats: a topple or a sleigh load from the events, in the team colour, with the ticker line; not big throws or WIN', () => {
  const a = new Announcer();
  scoreBeats(a, full(700), T3, names);
  assert.deepEqual(scoreBeats(a, full(740, { events: [TOPPLE, SLEIGH, { id: 7, kind: 5, team: 1, x: 0, y: 0 }, { id: 7, kind: 9, team: 1, x: 0, y: 900 }] }), T3, names), [
    { kind: 'topple', color: '#009E73', lines: ['QUEEN TOPPLED!', "Kai (Evergreens) toppled the Frostbites' Queen!"] },
    { kind: 'sleigh', color: '#D99A00', lines: ['SLEIGH LOADED!', "Santa's sleigh loads up for Team Yellow Snow!"] },
  ]);
});

test('scoreBeats: match point once a round for each team, saying why', () => {
  const a = new Announcer(), mp = (tick, o) => scoreBeats(a, full(tick, o), T3, names).map((b) => [b.kind, b.color, ...b.lines]);
  mp(700, {});
  assert.deepEqual(mp(740, { crowns: [2, 0, 0, 0], loads: [0, 2, 0, 0], stocking: [0, 0, 249, 0] }), [
    ['match', '#D55E00', 'MATCH POINT!', 'Team Candy Cane is one topple from winning: Elves, splat their Yeti! Queens, keep moving'],
    ['match', '#009E73', 'MATCH POINT!', "The Evergreens are one sleigh load from winning: out-paint them in Santa's ring before lift-off"],
    ['match', '#D99A00', 'MATCH POINT!', 'Team Yellow Snow is 1 present from winning: Queens, freeze their carriers'],
  ], 'the first stocking leader of a round is no lead change');
  assert.deepEqual(mp(780, { crowns: [2, 0, 0, 0], stocking: [0, 0, 249, 230] }), [['match', '#2F5BD3', 'MATCH POINT!', 'The Frostbites are 20 presents from winning: Queens, freeze their carriers']], 'once a team');
  a.round();
  assert.deepEqual(mp(820, { crowns: [2, 0, 0, 0] }).map((b) => b[3]), ['Team Candy Cane is one topple from winning: Elves, splat their Yeti! Queens, keep moving'], 'a new round: again');
});

test('scoreBeats: a lead change in the stocking race, to a leader on a quarter of the target, at most every 20 s', () => {
  const a = new Announcer(), lead = (tick, stocking) => scoreBeats(a, full(tick, { stocking }), T3, names).map((b) => b.kind === 'lead' && b.lines.join(': '));
  assert.deepEqual(lead(700, [70, 0, 0, 0]), [], 'the baseline: Candy Cane leads');
  assert.deepEqual(lead(740, [70, 80, 0, 0]), ['LEAD CHANGE!: The Evergreens take the stocking lead, 80/250']);
  assert.deepEqual(lead(780, [90, 80, 0, 0]), [], 'back within 20 s: quiet, but Candy Cane leads');
  assert.deepEqual(lead(820, [95, 95, 0, 0]), [], 'a tie keeps the leader');
  assert.deepEqual(lead(1140, [95, 96, 0, 0]), ['LEAD CHANGE!: The Evergreens take the stocking lead, 96/250'], '20 s after the last one');
  assert.deepEqual(lead(1540, [97, 96, 0, 0]), ['LEAD CHANGE!: Team Candy Cane takes the stocking lead, 97/250']);
  const b = new Announcer(), early = (tick, stocking) => scoreBeats(b, full(tick, { stocking }), T3, names).length;
  assert.deepEqual([early(700, [0, 0, 0, 0]), early(740, [10, 0, 0, 0]), early(780, [10, 20, 0, 0]), early(1200, [63, 62, 0, 0])], [0, 0, 0, 1],
    'none for the first leader, nor under a quarter of 250');
});

test('Hud: the announcer on the think cadence: a join baseline, a banner and its sting, the last 30 s once, and a win gets only its sting', () => {
  const stings = [], h = new Hud(names, (k) => stings.push(k)), go = (tick, o) => h.onScores(full(tick, o), 0, 3, new Set());
  h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 }); // the wipe at 6600
  h.arm(1500, true);
  go(1500, { events: [TOPPLE] });
  h.think(me({ tick: 1500 }));
  assert.deepEqual([stings, h.pa.cur], [[], null], 'the join baseline');
  go(1540, { events: [TOPPLE] });
  h.think(me({ tick: 1540 }));
  assert.deepEqual([stings, h.pa.cur.lines[0], h.pa.cur.up], [['topple'], 'QUEEN TOPPLED!', false], 'the goal arrow is level with you: high');
  h.think(me({ tick: 5990 }));
  h.think(me({ tick: 6000, y: 6000 }));
  assert.deepEqual([stings, h.pa.cur.lines, h.pa.cur.up], [['topple', 'final'], ['LAST 30 SECONDS!', 'Christmas Truce at 0:10: the most snow painted wins Snow Day'], true],
    'the goal arrow points up: low');
  go(6010, { events: [TOPPLE], territory: [0, 0, 0, 5] });
  h.think(me({ tick: 6010 }));
  h.think(me({ tick: 6400 }));
  assert.deepEqual([stings, h.pa.q, h.pa.cur], [['topple', 'final', 'win'], [], null], 'the truce: the win sting, the queue dropped');
  h.next(6600);
  h.think(me({ tick: 6600 }));
  assert.equal(stings.length, 3, 'no sting for the new round');
  // a rejoin just before 0:30, and a tie at the truce
  const r = [], j = new Hud(names, (k) => r.push(k));
  j.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  j.think(me({ tick: 5990 }));
  j.arm(5995, true);
  j.think(me({ tick: 6000 }));
  j.think(me({ tick: 6400 }));
  assert.deepEqual(r, [], 'baseline after a rejoin; no winner in 0-0-0-0');
  // an instant win skips the last 30 s, and a topple in its SCORES never shows
  const s = [], w = new Hud(names, (k) => s.push(k));
  w.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  w.arm(2900, true);
  w.onScores(full(2900), 0, 3, new Set());
  w.think(me({ tick: 2900 }));
  w.onScores(full(3040, { win: { team: 0, path: 1 }, events: [{ id: 7, kind: 9, team: 0, x: 1, y: 3200 }, TOPPLE] }), 0, 3, new Set());
  w.think(me({ tick: 3040 }));
  assert.deepEqual([s, w.pa.q, w.pa.cur], [['win'], [], null]);
});

test('Hud.draw: the announcer banner for 2.5 s, high or low, never in the truce', () => {
  const h = new Hud(names), v = { w: 1920, h: 1080, k: 1, sx: (x) => x, sy: (y) => y }, o = (tick) => ({ tick, time: 0, paint: null, self: null, next: null });
  h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  const shown = (tick) => { const g = pixelStub(); h.draw(g, v, o(tick)); return g.rec.texts.filter((t) => t.startsWith('QUEEN') || t.startsWith('Kai')); };
  h.pa.cur = { kind: 'topple', lines: ['QUEEN TOPPLED!', 'Kai toppled'], color: '#009E73', at: 1540, k: 0, w: 0, up: false };
  assert.deepEqual([shown(1539.5), shown(1541), shown(1589.9), shown(1590)], [[], ['QUEEN TOPPLED!', 'Kai toppled'], ['QUEEN TOPPLED!', 'Kai toppled'], []]);
  h.pa.cur = { ...h.pa.cur, at: 6400, up: true };
  assert.deepEqual(shown(6410), [], 'the truce banner is the win banner');
});

test('Hud.draw: a pop-up sits on a plate at full opacity for 1.2 s, fades over 0.4 s, then goes', () => {
  const h = new Hud(names), v = { w: 1920, h: 1080, k: 1, sx: (x) => x, sy: (y) => y, you: { x0: 0, y0: 400, x1: 50, y1: 450 } };
  const at = (time) => { const g = pixelStub(); h.draw(g, v, { tick: 1000, time, paint: null, self: { x: 25, y: 500, team: 0 }, next: null }); return g.rec; };
  h.popup("Crowned! You're the Queen", 0);
  for (const [time, alpha] of [[0, 1], [1199, 1], [1400, 0.5]]) {
    const r = at(time), i = r.texts.indexOf("Crowned! You're the Queen"), [x, y] = r.at[i] ?? [];
    assert.ok(i >= 0 && r.rects.some(([px, py, w, hh, c]) => c === '#12202b' && px < x && py < y && px + w > x && py + hh > y), `${time} ms: on its ink plate`);
    assert.ok(r.alphas.includes(alpha), `${time} ms: alpha ${alpha}`);
  }
  assert.ok(!at(1600).texts.includes("Crowned! You're the Queen"), 'gone at 1.6 s');
});

test('Hud.onScores: the next think rebuilds the director line, so it never lags the pips', () => {
  const h = new Hud(names), yeti = (crowns) => me({ tick: 1500, role: ROLE.YETI, x: 5000, crowns });
  h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  h.think(yeti(2));
  assert.equal(h.line.text, 'Hunt enemy Queens (gold halos): 2/3 topples');
  h.onScores(full(1500), 0, 3, new Set());
  assert.equal(h.thinkAt, -Infinity);
  h.think(yeti(3));
  assert.equal(h.line.text, 'Hunt enemy Queens (gold halos): 3/3 topples', 'the same tick');
});

test('labelAlpha: TOPPLED holds 1.5 s before its fade; FROZEN and WRAPPED fade right after the pop', () => {
  assert.equal(labelAlpha('topple', 1600), 1);
  assert.ok(labelAlpha('freeze', 1600) < 1);
  assert.deepEqual([labelAlpha('freeze', 180), labelAlpha('wrap', 630), labelAlpha('topple', 2130), labelAlpha('topple', 2580)], [1, 0.5, 0.5, 0]);
});

test('Hud.draw: an instant win keeps the minimap in its corner, under the TOPPLED label and the haloed two-line banner; only Snow Day enlarges it', () => {
  const v = { w: 1920, h: 1080, k: 1, sx: (x) => x, sy: (y) => y };
  const grab = (h, tick, time) => {
    const g = pixelStub(), maps = [];
    g.drawImage = (img, x, y, w) => { maps.push(w); g.rec.texts.push('<map>'); g.rec.at.push([]); };
    h.draw(g, v, { tick, time, paint: null, self: { x: 25, y: 500, team: 0 }, next: null });
    const halos = g.rec.texts.filter((t, i) => g.rec.at[i][4]); // outlined pixel text
    return { maps, halos, texts: g.rec.texts };
  };
  const h = new Hud(names);
  h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  h.hit(3000, hitOf('topple', 500), 0);
  h.onScores(full(3000, { win: { team: 3, path: 0 }, events: [{ id: 7, kind: 9, team: 3, x: 0, y: 3200 }] }), 0, 3, new Set());
  h.think(me({ tick: 3000 }));
  const w = grab(h, 3007, 350);
  assert.deepEqual(w.maps, [150], 'the corner size');
  assert.ok(w.texts.indexOf('TOPPLED +500') > w.texts.indexOf('<map>'), 'the label over the map');
  assert.deepEqual(w.halos, ['TOPPLED +500', 'The Frostbites win by Snowdown!', 'Sealed by Kai · Fresh Snowfall in 0:10'], 'both banner lines haloed');
  assert.ok(grab(h, 3040, 2500).texts.includes('TOPPLED +500'), 'held');
  assert.ok(!grab(h, 3060, 2580).texts.includes('TOPPLED +500'), 'gone after its fade');
  const d = new Hud(names);
  d.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  d.onScores(full(6420, { territory: [1, 2, 0, 9] }), 0, 3, new Set());
  assert.deepEqual(grab(d, 6460, 0).maps, [1080 * 0.6], 'the Snow Day reveal');
});

test('isVolunteer: the SCORES bit, or a Queen whose C went after the latest SCORES', () => {
  assert.equal(isVolunteer(true, ROLE.ELF, -Infinity, 700), true);
  assert.equal(isVolunteer(false, ROLE.QUEEN, 710, 700), true, 'crowned by C before a SCORES says so');
  assert.equal(isVolunteer(false, ROLE.QUEEN, 700, 700), false, 'that SCORES came after the C: it is the truth');
  assert.equal(isVolunteer(false, ROLE.ELF, 710, 700), false, 'C sent, not crowned yet');
  assert.equal(isVolunteer(false, ROLE.QUEEN, -Infinity, 700), false, 'a conscript');
});

test('scoreBeats: the shared Blizzard is a beat for everyone, rarer than a match point; the ticker always keeps it', () => {
  const a = new Announcer(), B = { id: 1, kind: 10, team: 0, x: 170, y: 166 };
  scoreBeats(a, full(700), T3, names);
  assert.deepEqual(scoreBeats(a, full(740, { events: [B, TOPPLE] }), T3, names)[0], { kind: 'blizzard', color: '#12202b', lines: ['BLIZZARD!', 'Everyone made it snow: 170 presents and topples from every team'] });
  a.push([beat('match'), beat('blizzard')], 0);
  a.push([beat('final')], 0);
  assert.deepEqual(a.q.map((q) => q.kind), ['final', 'blizzard']);
  assert.ok(tickerKeeps(B, 99, new Set()));
});

test('Hud.draw: an inset (the TV frame) moves every corner panel in by that much', () => {
  const edges = (inset) => {
    const h = new Hud(names), g = pixelStub();
    h.draw(g, { w: 1280, h: 800, k: 1, sx: (x) => x, sy: (y) => y, inset }, { tick: 2000, time: 0, paint: null, self: { x: 25, y: 500, team: 0 }, next: null }); // self: the role card, bottom left
    const r = g.rec.rects;
    return [Math.min(...r.map((a) => a[0])), Math.min(...r.map((a) => a[1])), Math.max(...r.map((a) => a[0] + a[2])), Math.max(...r.map((a) => a[1] + a[3]))];
  };
  const [x0, y0, x1, y1] = edges(0), [X0, Y0, X1, Y1] = edges(44);
  assert.deepEqual([X0 - x0, Y0 - y0, x1 - X1, y1 - Y1], [44, 44, 44, 44]);
});

const apart = (a, b) => a[0] + a[2] <= b[0] || b[0] + b[2] <= a[0] || a[1] + a[3] <= b[1] || b[1] + b[3] <= a[1];
// The director plate's first line as drawn (it may be wrapped): the longest drawn text its text starts with.
const plateLine = (g, h) => { const t = promptKey(h.line.text).text; return g.rec.texts.filter((x) => x && t.startsWith(x)).sort((a, b) => b.length - a.length)[0]; };
// The INK rect (a panel's edge) that holds a text's top-left corner, smallest first: [x, y, w, h].
const panelOf = (g, t) => {
  const [x, y] = g.rec.at[g.rec.texts.indexOf(t)];
  return g.rec.rects.filter((r) => r[4] === '#12202b' && r[0] <= x && x < r[0] + r[2] && r[1] <= y && y < r[1] + r[3]).sort((a, b) => a[2] * a[3] - b[2] * b[3])[0];
};

test('Hud.draw: a slot panel at 0.30h rises clear of the director line, and goes under you when there is no room above it', () => {
  const plate = (vh, youY) => {
    const h = new Hud(names), g = pixelStub();
    h.think(me({ x: 2999, volunteer: true })); // the warm-up line: Hold Space as you walk
    h.put('callout', { pri: 9, end: 1e9, lines: ['Santa lands on this rooftop again in 0:44: 87 s walk', ''] });
    const v = { w: 1280 * (vh / 800), h: vh, k: 1, sx: (x) => x, sy: (y) => y, you: { x0: 600, y0: youY, x1: 680, y1: youY + 40 } };
    h.draw(g, v, { tick: 1500, time: 0, paint: null, self: { x: 640, y: youY + 60, team: 0 }, next: null });
    return [panelOf(g, 'Santa lands on this rooftop again in 0:44: 87 s walk'), panelOf(g, plateLine(g, h))];
  };
  for (const [vh, youY] of [[800, 330], [1600, 640], [800, 200]]) {
    const [c, d] = plate(vh, youY);
    assert.ok(c[1] + c[3] <= d[1] || d[1] + d[3] <= c[1], `${vh} px tall, you at ${youY}: callout ${c}, director ${d}`);
  }
  const [low] = plate(800, 200);
  assert.ok(low[1] > 240, `no room above the line: under you (${low})`);
});

test('Hud.draw: a low announcer banner, plate and all, never lands on the ticker', () => {
  const h = new Hud(names), g = pixelStub(), v = { w: 1280, h: 800, k: 1, sx: (x) => x, sy: (y) => y };
  h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  h.ticker = Array.from({ length: 6 }, (_, i) => ({ text: `ticker line ${i}`, team: 0, at: 0 }));
  h.pa.cur = { kind: 'blizzard', lines: ['BLIZZARD!', 'Everyone made it snow'], color: '#12202b', at: 1540, k: 0, w: 0, up: true };
  h.draw(g, v, { tick: 1541, time: 0, paint: null, self: { x: 25, y: 500, team: 0 }, next: null });
  const box = (t) => { const [x, y, sc] = g.rec.at[g.rec.texts.indexOf(t)]; return [x - sc, y - sc, measure(t, sc) + 2 * sc, 9 * sc]; }; // with its outline
  for (const t of ['BLIZZARD!', 'Everyone made it snow']) for (let i = 0; i < 6; i++) assert.ok(apart(box(t), box(`ticker line ${i}`)), `banner ${box(t)}, ticker ${box(`ticker line ${i}`)}`);
});

test('Hud.draw: boxes holds the panels it drew, for world labels and arrows to keep clear of', () => {
  const h = new Hud(names), g = pixelStub();
  h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 }); // mid-round: the minimap in its corner
  h.draw(g, { w: 1280, h: 800, k: 1, sx: (x) => x, sy: (y) => y }, { tick: 1500, time: 0, paint: null, self: { x: 25, y: 500, team: 0 }, next: null });
  for (const t of ['LAND', 'Points 0', "YOU'RE AN"]) {
    const [x, y] = g.rec.at[g.rec.texts.indexOf(t)];
    assert.ok(h.boxes.some(([bx, by, bw, bh]) => bx <= x && x < bx + bw && by <= y && y < by + bh), `${t} at ${x}, ${y} in ${JSON.stringify(h.boxes)}`);
  }
  assert.equal(h.boxes.length, 4, 'team panel, badge, role card, minimap (no board, no director line yet)');
});

test('Hud: the warm-up announces no win: its Snow Day WIN skips the ticker and its truce keeps the minimap small', () => {
  const win = (tick, y) => ({ ...S0, tick, territory: [9, 2, 0, 1], events: [{ id: 0, kind: 9, team: 0, x: 3, y }] });
  const w = new Hud(names);
  w.hello({ roundLen: 600, roundOffset: 0, targets: T3 }); // the warm-up: round 0
  w.onScores({ ...S0, tick: 420, territory: [9, 2, 0, 1] }, 0, 3, new Set());
  const maps = [], g = pixelStub();
  g.drawImage = (img, x, y, s) => maps.push(s);
  w.draw(g, { w: 1920, h: 1080, k: 1, sx: (x) => x, sy: (y) => y }, { tick: 460, time: 0, paint: null, self: null, next: null });
  assert.deepEqual(maps, [150], 'no territory reveal in the warm-up truce');
  w.onScores(win(620, 600), 0, 3, new Set()); // the WIN for the warm-up comes on its wipe tick, after the roll to round 1
  assert.deepEqual([w.n, w.ticker.map((e) => e.text)], [1, []]);
  const r = new Hud(names); // round 1 ends by Snow Day: the ticker says so
  r.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  r.n = 1;
  r.onScores(win(6620, 6600), 0, 3, new Set());
  assert.deepEqual(r.ticker.map((e) => e.text), ['Team Candy Cane win by Snow Day!']);
});

test('Hud.draw: ticker lines sit on thin ink plates in the light team shade', () => {
  const h = new Hud(names), g = pixelStub();
  h.ticker = [{ text: 'Kai (Evergreens) triggered SNOWMAGEDDON!', team: 1, at: 0 }];
  h.draw(g, { w: 1280, h: 800, k: 1, sx: (x) => x, sy: (y) => y }, { tick: 1500, time: 0, paint: null, self: null, next: null });
  const i = g.rec.texts.indexOf('Kai (Evergreens) triggered SNOWMAGEDDON!'), [x, y, q, color] = g.rec.at[i];
  assert.equal(color, teamRamp(1).light);
  assert.ok(g.rec.rects.some((r) => r[4] === '#12202b' && r[0] < x && r[1] < y && r[0] + r[2] > x + 30 * q && r[1] + r[3] > y + 7 * q), 'an ink plate under the line');
});

test('Hud.draw: at 2560x1600 the role banner keeps clear of the director line, the team panel and the round board', () => {
  const h = new Hud(names), g = pixelStub();
  h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  h.board = Array.from({ length: 5 }, (_, i) => ({ name: `p${i}`, team: i & 3, points: 100 - i })); h.boardRound = 0;
  h.think(me({ tick: 1500, x: 2999, volunteer: true }));
  h.think(me({ tick: 1510, x: 2999, volunteer: true, role: ROLE.QUEEN }));
  assert.equal(slotTop(h.slot, 1510)?.kind, 'role');
  const v = { w: 2560, h: 1600, k: 1, sx: (x) => x, sy: (y) => y, you: { x0: 1240, y0: 560, x1: 1320, y1: 600 } };
  h.draw(g, v, { tick: 1520, time: 0, paint: null, self: { x: 1280, y: 660, team: 0, role: ROLE.QUEEN }, next: null });
  const [tx, ty] = g.rec.at[g.rec.texts.indexOf("YOU'RE A QUEEN!")]; // its panel is edged in your team colour
  const role = g.rec.rects.find((r) => r[4] === TEAMS[0].color && r[0] <= tx && tx < r[0] + r[2] && r[1] <= ty && ty < r[1] + r[3]), plate = panelOf(g, plateLine(g, h));
  assert.ok(apart(role, plate), `banner ${role}, director ${plate}`);
  for (const b of h.boxes) assert.ok(apart(role, b), `banner ${role}, panel ${b}`);
  for (const b of h.boxes) assert.ok(apart(plate, b), `director ${plate}, panel ${b}`);
});

test('Hud.draw: at every window size and DPR the director plate, the truce banner and the announcer clear every panel and each other', () => {
  const text = (g, t) => { const i = g.rec.texts.indexOf(t), [x, y, sc] = g.rec.at[i]; return [x - sc, y - sc, measure(t, sc) + 2 * sc, 9 * sc]; }; // with its outline
  for (const [cw, ch] of [[1280, 800], [1024, 640], [1920, 1080]]) for (const dpr of [1, 2]) {
    const W = cw * dpr, H = ch * dpr, h = new Hud(names), g = pixelStub();
    h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
    h.board = Array.from({ length: 5 }, (_, i) => ({ name: `player${i}`, team: i & 3, points: 100 - i })); h.boardRound = 0; h.n = 1; // last round's board, under its header
    h.think(me({ x: 2999, volunteer: true })); // the warm-up line: Hold Space as you walk, in its long form
    h.put('banner', { pri: 3, end: 1e9, lines: ['Team Candy Cane win by Stuffed Stocking!', 'Sealed by Kai · Fresh Snowfall in 0:09'], color: TEAMS[0].color });
    h.pa.cur = { kind: 'match', lines: ['MATCH POINT!', 'The Evergreens are one sleigh load from winning: out-paint them in Santa\'s ring before lift-off'], color: TEAMS[1].color, at: 1500, k: 0, w: 0, up: false };
    const v = { w: W, h: H, k: dpr, sx: (x) => x, sy: (y) => y, you: { x0: W / 2 - 20 * dpr, y0: H * 0.37, x1: W / 2 + 20 * dpr, y1: H * 0.44 } };
    h.draw(g, v, { tick: 1510, time: 0, paint: null, self: { x: W / 2, y: H / 2, team: 0, name: 'Gus' }, next: null });
    const at = `${cw}x${ch} at DPR ${dpr}`, plate = panelOf(g, plateLine(g, h));
    const pieces = [['director', plate], ['banner', text(g, 'Team Candy Cane win by Stuffed Stocking!')], ['announcer', text(g, 'MATCH POINT!')]];
    assert.ok(plate[1] + plate[3] <= H * 0.37, `${at}: the plate ${plate} stays over your tag`);
    for (const [name, r] of pieces) {
      assert.ok(r[0] >= 0 && r[1] >= 0 && r[0] + r[2] <= W && r[1] + r[3] <= H, `${at}: ${name} ${r} on screen`);
      for (const b of [...h.boxes, [W / 2 - 20 * dpr, H * 0.37, 40 * dpr, H * 0.13]]) assert.ok(apart(r, b), `${at}: ${name} ${r}, panel or you ${b}`);
    }
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) assert.ok(apart(pieces[i][1], pieces[j][1]), `${at}: ${pieces[i][0]} ${pieces[i][1]}, ${pieces[j][0]} ${pieces[j][1]}`);
  }
});

test('Hud.draw: plate holds the director plate last drawn, for world labels to keep clear of; null with no line', () => {
  const h = new Hud(names), g = pixelStub();
  h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  const v = { w: 1280, h: 800, k: 1, sx: (x) => x, sy: (y) => y, you: { x0: 610, y0: 380, x1: 670, y1: 420 } };
  const o = { tick: 1500, time: 0, paint: null, self: { x: 640, y: 440, team: 0 }, next: null };
  h.draw(g, v, o);
  assert.equal(h.plate, null, 'no director line yet');
  h.think(me({ x: 4000 }));
  h.draw(g, v, o);
  const [x, y] = g.rec.at[g.rec.texts.findIndex((t) => t.length > 3 && promptKey(h.line.text).text.includes(t))], [px, py, pw, ph] = h.plate;
  assert.ok(px <= x && x < px + pw && py <= y && y < py + ph && py + ph <= 380, `line at ${x}, ${y} in ${h.plate}, over your tag`);
});

test('Hud.draw: the director plate stays on one line where it fits, and wraps where a panel is in its row', () => {
  const lines = (W, H, youY) => {
    const h = new Hud(names), g = pixelStub();
    h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
    h.board = Array.from({ length: 5 }, (_, i) => ({ name: `player${i}`, team: i & 3, points: 100 - i })); h.boardRound = 1; h.n = 1;
    h.think(me({ x: 2999, volunteer: true }));
    h.draw(g, { w: W, h: H, k: 1, sx: (x) => x, sy: (y) => y, you: { x0: W / 2 - 40, y0: youY, x1: W / 2 + 40, y1: youY + 40 } }, { tick: 1510, time: 0, paint: null, self: { x: W / 2, y: youY + 60, team: 0 }, next: null });
    const t = promptKey(h.line.text).text;
    return g.rec.texts.filter((x) => x.length > 3 && t.includes(x)); // the plate's lines
  };
  assert.equal(lines(3840, 1080, 700).length, 1, 'a wide screen: one line');
  const wrapped = lines(2560, 1600, 592); // the 1280x800 DPR 2 shot: the round board reaches past the plate's row
  assert.ok(wrapped.length >= 2, `wrapped: ${wrapped}`);
});

test('Hud.draw: the toast in pixel text on a HUD plate, low centre, clear of the panels and the director plate; gone when it expires', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = new Hud(names), g = pixelStub(), msg = "You're a snowman. Move to thaw.";
  h.think(me({ x: 4000, role: ROLE.YETI }));
  const v = { w: 1280, h: 800, k: 1, sx: (x) => x, sy: (y) => y, you: { x0: 610, y0: 380, x1: 670, y1: 420 } };
  const draw = (gg) => h.draw(gg, v, { tick: 1500, time: 0, paint: null, self: { x: 640, y: 440, team: 1, role: ROLE.YETI }, next: null });
  toast(msg);
  draw(g);
  const at = g.rec.at[g.rec.texts.indexOf(msg)];
  assert.ok(at, 'drawn as pixel text');
  const plate = g.rec.rects.find(([x, y, w, hh, col]) => col === '#1d2244' && x < at[0] && y < at[1] && x + w > at[0] + 100 && y + hh > at[1]);
  assert.ok(plate, 'on a navy HUD plate');
  assert.ok(plate[1] > 400 && Math.abs(plate[0] + plate[2] / 2 - 640) < 4, 'low centre');
  const pr = g.rec.at[g.rec.texts.indexOf(h.line.text)];
  const hit = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
  for (const b of h.boxes) assert.ok(!hit(plate, b), `clear of the panel at ${b}`);
  assert.ok(pr[1] < plate[1], 'below the director plate');
  t.mock.timers.tick(3500);
  const g2 = pixelStub();
  draw(g2);
  assert.ok(!g2.rec.texts.includes(msg), 'gone after it expires');
});

test('Hud.layout: one pass lays out the panels, the director plate, the banner and the toast; cover is all of it but you, and draw paints that plan', () => {
  const h = new Hud(names);
  h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  h.think(me({ x: 4000 }));
  h.put('banner', { pri: 3, end: 1e9, lines: ['Team Candy Cane win by Stuffed Stocking!', 'Fresh Snowfall in 0:09'], color: TEAMS[0].color });
  const v = { w: 1280, h: 800, k: 1, sx: (x) => x, sy: (y) => y, you: { x0: 610, y0: 380, x1: 670, y1: 420 } };
  const o = { tick: 1500, time: 0, paint: null, self: { x: 640, y: 440, team: 0 }, next: null };
  const L = h.layout(v, o);
  const inside = (r, [x, y, w, hh]) => r[0] >= x && r[1] >= y && r[0] + r[2] <= x + w && r[1] + r[3] <= y + hh;
  assert.ok(!L.cover.some((r) => inside(r, [600, 370, 80, 80])), 'you are not in cover');
  assert.ok(L.cover.some((r) => r[0] === h.plate[0] && r[1] === h.plate[1]), 'the director plate is');
  assert.ok(h.boxes.every((b) => L.cover.includes(b)), 'every fixed panel is');
  assert.ok(L.slot?.kind === 'shout' && L.cover.some((r) => r[0] === L.slot.bx && r[1] === L.slot.by), 'the banner is');
  for (let i = 0; i < L.cover.length; i++) for (let j = i + 1; j < L.cover.length; j++) assert.ok(apart(L.cover[i], L.cover[j]), `${L.cover[i]} and ${L.cover[j]} apart`);
  const a = pixelStub(), b = pixelStub();
  h.draw(a, v, o, L); h.draw(b, v, o);
  assert.deepEqual(a.rec.texts, b.rec.texts, 'painting the plan draws what a fresh layout would');
  const [tx, ty] = a.rec.at[a.rec.texts.indexOf('Team Candy Cane win by Stuffed Stocking!')];
  assert.ok(a.rec.rects.some((r) => r[4] === '#f4f8fb' && r[0] < tx && r[1] < ty), 'the banner on a snow plate');
});

test('drawKeycap: pressed or not, the rim shows a row under the face', () => {
  for (const down of [0, 1]) {
    const rects = [], q = 3;
    drawKeycap((c, x, y, w, h) => rects.push([x, y, w, h, c]), () => {}, 'C', 10, 20, q, down);
    const [rim] = rects, face = rects.find((r) => r[4] === '#12202b');
    assert.ok(rim[1] + rim[3] - (face[1] + face[3]) >= q, `${down ? 'pressed' : 'up'}: rim ${rim}, face ${face}`);
    assert.equal(rim[1] + rim[3], 20 + 12 * q, 'its foot never moves');
  }
});

test('Hud.draw: the ticker lines start at the role card edge and keep a gap over its top', () => {
  const h = new Hud(names), g = pixelStub();
  h.ticker = [{ text: 'Kai (Evergreens) triggered SNOWMAGEDDON!', team: 1, at: 0 }, { text: 'Santa\'s sleigh loads up for the Frostbites!', team: 2, at: 0 }];
  h.draw(g, { w: 1280, h: 800, k: 1, sx: (x) => x, sy: (y) => y }, { tick: 1500, time: 0, paint: null, self: { x: 640, y: 440, team: 0 }, next: null });
  const [cx0, cy0] = g.rec.at[g.rec.texts.indexOf("YOU'RE AN")], q = 2;
  const card = g.rec.rects.find((r) => r[4] === teamRamp(0).light && r[0] <= cx0 && cx0 < r[0] + r[2] && r[1] <= cy0 && cy0 < r[1] + r[3]);
  for (const t of h.ticker.map((e) => e.text)) {
    const plate = panelOf(g, t);
    assert.ok(plate[0] >= card[0], `${t}: plate ${plate} starts at the card edge ${card[0]}`);
    assert.ok(plate[1] + plate[3] <= card[1] - 2 * q, `${t}: plate ${plate} clear of the card top ${card[1]}`);
  }
});

// Whether rects a and b are at least gap apart.
const clearBy = (a, b, gap) => apart([a[0] - gap, a[1] - gap, a[2] + 2 * gap, a[3] + 2 * gap], b);

test('Hud.layout: the enlarged Snow Day truce map is a fixed panel: in cover, and the truce banner keeps a gap off it', () => {
  const d = new Hud(names);
  d.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  d.onScores(full(6420, { territory: [1, 2, 0, 9] }), 0, 3, new Set());
  d.think(me({ tick: 6460 }));
  const v = { w: 1920, h: 1080, k: 1, sx: (x) => x, sy: (y) => y, you: { x0: 930, y0: 500, x1: 990, y1: 540 } };
  const L = d.layout(v, { tick: 6460, time: 0, paint: null, self: { x: 960, y: 560, team: 0 }, next: null });
  const map = [L.mx - L.q, L.my - L.q, L.ms + 2 * L.q, L.ms + 2 * L.q];
  assert.equal(L.ms, 1080 * 0.6, 'the reveal');
  assert.ok(L.cover.some((r) => r.join() === map.join()) && d.boxes.some((r) => r.join() === map.join()), 'the big map is in cover');
  assert.ok(L.slot?.kind === 'shout' && clearBy([L.slot.bx, L.slot.by, L.slot.w, L.slot.h], map, 2 * L.q), `banner ${[L.slot.bx, L.slot.by, L.slot.w, L.slot.h]} off the map ${map}`);
});

test('Hud.layout: the lift-off label off its ring is a fixed top piece: under a MATCH POINT tag that fills the gap, and the announcer goes round it', () => {
  for (const [w, hh] of [[2560, 1600], [1920, 1080], [1280, 800]]) {
    const h = new Hud(names);
    h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
    h.onScores(full(1400, { crowns: [0, 2, 0, 0] }), 0, 3, new Set()); // the Evergreens on match point: a tag beside the team panel
    h.think(me({ tick: 1500, x: 4000 }));
    h.pa.cur = { kind: 'sleigh', lines: ['SLEIGH LOADED!', "Santa's sleigh loads up for the Evergreens!"], color: TEAMS[1].color, at: 1495, k: 0, w: 0, up: false };
    const S = Math.round(hh / 270), lift = { w: 128 * S, h: 15 * S };
    const v = { w, h: hh, k: 1, sx: (x) => x, sy: (y) => y, you: { x0: w / 2 - 40, y0: hh / 2 - 40, x1: w / 2 + 40, y1: hh / 2, y2: hh / 2 + 40 }, lift, S };
    const L = h.layout(v, { tick: 1500, time: 0, paint: null, self: { x: w / 2, y: hh / 2 + 20, team: 0 }, next: null });
    assert.ok(L.tags.length === 1 && L.lift, `${w}: a tag and a spot for the label`);
    const [x, y, lw, lh] = L.lift;
    assert.ok(y + lh <= hh / 2 && x % S === 0 && y % S === 0, `${w}: in the top half, on whole buffer pixels: ${L.lift}`);
    for (const b of h.boxes) assert.ok(clearBy(L.lift, b, 3 * L.q - 1), `${w}: ${L.lift} 3 pixels off ${b}`);
    assert.ok(apart(L.lift, [v.you.x0, v.you.y0, 80, 80]), `${w}: never on you`);
    assert.ok(L.cover.includes(L.lift), 'in cover');
    assert.ok(L.ann && clearBy([L.ann.bx, L.ann.by, L.ann.w, L.ann.h], L.lift, 2 * L.q), `${w}: the announcer keeps off it`);
    assert.equal(lw, lift.w);
  }
});

test('Hud.layout: pop-ups are laid out, so they are in cover over their whole rise, and draw paints them there', () => {
  const h = new Hud(names);
  h.think(me({ x: 4000 }));
  h.popup('+1 present', 0);
  const v = { w: 1280, h: 800, k: 1, sx: (x) => x, sy: (y) => y, you: { x0: 610, y0: 380, x1: 670, y1: 420 } };
  for (const time of [0, 800, 1500]) {
    const o = { tick: 1500, time, paint: null, self: { x: 640, y: 440, team: 0 }, next: null }, L = h.layout(v, o), g = pixelStub();
    h.draw(g, v, o, L);
    const [tx, ty] = g.rec.at[g.rec.texts.indexOf('+1 present')];
    assert.ok(L.cover.some(([x, y, w, hh]) => x <= tx && tx + measure('+1 present', L.q) <= x + w && y <= ty - 2 * L.q && ty + 9 * L.q <= y + hh), `${time}: its plate in cover`);
  }
});

test('Hud.draw: MATCH POINT keeps 4 HUD pixels off the team panel, and SLEIGH 3 inside its right edge', () => {
  const h = new Hud(names), g = pixelStub(), v = { w: 1920, h: 1080, k: 1, sx: (x) => x, sy: (y) => y };
  h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  h.onScores(full(1400, { crowns: [0, 2, 0, 0] }), 0, 3, new Set());
  const L = h.layout(v, { tick: 1500, time: 0, paint: null, self: null, next: null });
  h.draw(g, v, { tick: 1500, time: 0, paint: null, self: null, next: null }, L);
  const right = L.m + L.PW * L.q, [sx] = g.rec.at[g.rec.texts.indexOf('SLEIGH')], tag = panelOf(g, 'MATCH POINT');
  assert.ok(sx + measure('SLEIGH', L.q) <= right - 3 * L.q, 'SLEIGH padded');
  assert.ok(tag[0] - right >= 4 * L.q, `tag ${tag[0]} vs panel ${right}`);
});

test('Hud.layout: a director plate with no room over your tag goes to the nearest clear spot, never onto a panel', () => {
  for (const [W, H, youY] of [[2560, 1600, 583], [2560, 1600, 520], [1920, 1080, 380], [1280, 800, 260]]) {
    const h = new Hud(names);
    h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
    h.board = Array.from({ length: 5 }, (_, i) => ({ name: `player${i}`, team: i & 3, points: 100 - i })); h.boardRound = 1; h.n = 1;
    h.think(me({ x: 2999, volunteer: true }));
    const v = { w: W, h: H, k: 1, sx: (x) => x, sy: (y) => y, you: { x0: W / 2 - 150, y0: youY, x1: W / 2 + 150, y1: youY + 60 } };
    const L = h.layout({ ...v, inset: 92 }, { tick: 1510, time: 0, paint: null, self: { x: W / 2, y: youY + 80, team: 0 }, next: null });
    const p = [L.plate.bx, L.plate.by, L.plate.w, L.plate.h + 2 * L.q];
    for (const b of h.boxes) assert.ok(clearBy(p, b, 2 * L.q), `${W}x${H} you at ${youY}: plate ${p} off panel ${b}`);
    assert.ok(apart(p, [v.you.x0, youY, 300, 60]), `${W}x${H}: plate ${p} off you`);
  }
});

test('Hud.layout: in the Snow Day truce the win banner is clear of every panel, and the big map sizes itself under it', () => {
  for (const [W, H, inset = 0] of [[2560, 1600], [2560, 1600, 92], [1920, 1080], [1280, 800], [1024, 640]]) {
    const d = new Hud(names);
    d.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
    d.board = Array.from({ length: 5 }, (_, i) => ({ name: `player${i}`, team: i & 3, points: 100 - i })); d.boardRound = 1; d.n = 3;
    d.onScores(full(6420, { territory: [1, 2, 0, 9] }), 0, 3, new Set());
    d.think(me({ tick: 6460 }));
    const v = { w: W, h: H, inset, k: 1, sx: (x) => x, sy: (y) => y, you: { x0: W / 2 - 40, y0: H / 2 - 40, x1: W / 2 + 40, y1: H / 2 } };
    const L = d.layout(v, { tick: 6460, time: 0, paint: null, self: { x: W / 2, y: H / 2 + 20, team: 0 }, next: null });
    assert.ok(L.slot?.kind === 'shout', `${W}: the banner`);
    const ban = [L.slot.bx, L.slot.by, L.slot.w, L.slot.h], map = [L.mx - L.q, L.my - L.q, L.ms + 2 * L.q, L.ms + 2 * L.q];
    assert.ok(L.ms >= Math.min(W, H) * 0.4, `${W}: the map still big: ${L.ms}`);
    for (const b of d.boxes) assert.ok(clearBy(ban, b, 2 * L.q), `${W}: banner ${ban} off ${b}`);
    assert.ok(d.boxes.some((r) => r.join() === map.join()), `${W}: the map is a fixed panel`);
    for (const b of d.boxes) if (b !== d.boxes.find((r) => r.join() === map.join())) assert.ok(apart(map, b), `${W}: map ${map} off ${b}`);
    if (L.plate) for (const b of d.boxes) assert.ok(apart([L.plate.bx, L.plate.by, L.plate.w, L.plate.h], b), `${W}: plate off ${b}`);
  }
});

test('Hud.draw: stacked ticker lines keep 2 HUD pixels between their plates', () => {
  const h = new Hud(names), g = pixelStub();
  h.ticker = [{ text: 'BLIZZARD!', team: 1, at: 0 }, { text: 'Santa\'s sleigh loads up for the Frostbites!', team: 2, at: 0 }];
  h.draw(g, { w: 1280, h: 800, k: 1, sx: (x) => x, sy: (y) => y }, { tick: 1500, time: 0, paint: null, self: { x: 640, y: 440, team: 0 }, next: null });
  const [a, b] = h.ticker.map((e) => panelOf(g, e.text));
  assert.ok(b[1] - (a[1] + a[3]) >= 2 * 2, `${a} over ${b}`);
});

test('Hud.layout: a long director line wraps at 1920 instead of running across the screen on one row', () => {
  const h = new Hud(names);
  h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
  h.think(me({ x: 2999, volunteer: true }));
  const v = { w: 1920, h: 1080, k: 1, sx: (x) => x, sy: (y) => y, you: { x0: 920, y0: 420, x1: 1000, y1: 460 } };
  const L = h.layout(v, { tick: 1510, time: 0, paint: null, self: { x: 960, y: 480, team: 0 }, next: null });
  assert.ok(L.plate.lines.length >= 2 && L.plate.w <= 960, `${L.plate.lines}`);
});

test('Hud.layout: with every movable piece up at once, every rect in cover is on screen and clear of every other', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); // the toast's expiry
  for (const [cw, ch] of [[1280, 800], [1024, 640], [800, 600], [1920, 1080]]) for (const dpr of [1, 2]) for (const youF of [0.5, 0.08, 0.3]) {
    const W = cw * dpr, H = ch * dpr, h = new Hud(names);
    h.hello({ roundLen: 6000, roundOffset: 600, targets: T3 });
    h.board = Array.from({ length: 5 }, (_, i) => ({ name: `player${i}`, team: i & 3, points: 100 - i })); h.boardRound = 1; h.n = 1;
    h.ticker = [{ text: 'Kai (Evergreens) triggered SNOWMAGEDDON!', team: 1, at: 0 }];
    h.think(me({ tick: 1500, x: 2999, volunteer: true }));
    h.think(me({ tick: 1510, x: 2999, volunteer: true, role: ROLE.YETI })); // a role flip: the role slot, and its pop-up
    assert.equal(slotTop(h.slot, 1510)?.kind, 'role');
    h.popup("Suit up! You're a Yeti", 0); h.popup('+1 present', 0);
    h.pa.cur = { kind: 'match', lines: ['MATCH POINT!', 'The Evergreens are one sleigh load from winning'], color: TEAMS[1].color, at: 1505, k: 0, w: 0, up: false };
    toast("You're a snowman. Move to thaw.");
    const S = Math.max(2, Math.round(H / 270)), y0 = Math.round(H * youF);
    const v = { w: W, h: H, k: dpr, sx: (x) => x, sy: (y) => y, you: { x0: W / 2 - 20 * dpr, y0, x1: W / 2 + 20 * dpr, y1: y0 + 30 * dpr, y2: y0 + 40 * dpr }, lift: { w: 128 * S, h: 15 * S }, S };
    const L = h.layout(v, { tick: 1515, time: 400, paint: null, self: { x: W / 2, y: y0 + 34 * dpr, team: 0, role: ROLE.YETI, name: 'Gus' }, next: null });
    const at = `${cw}x${ch} DPR ${dpr} you at ${youF}`;
    assert.ok(L.plate && L.pops.length === 2 && L.slot?.kind === 'role' && L.ann && L.toast && L.lift, `${at}: every piece laid out`);
    for (const r of L.cover) assert.ok(r[0] >= 0 && r[1] >= 0 && r[0] + r[2] <= W && r[1] + r[3] <= H, `${at}: ${r} on screen`);
    for (let i = 0; i < L.cover.length; i++) for (let j = i + 1; j < L.cover.length; j++) assert.ok(apart(L.cover[i], L.cover[j]), `${at}: ${L.cover[i]} and ${L.cover[j]} apart`);
  }
});
