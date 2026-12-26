import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextLabel, placeLabel, settle, headTop, clearSpot, fold, draw, nearBox, popAlpha, plateText, CELL, CAP, NAME_GAP, HOLD_MS, OUT_MS } from '../js/render.js';
import { ROLE, namedIds } from '../js/roles.js';
import { propsIn } from '../js/pixel/scenery.js';
import { stubContext } from './canvas-stub.mjs';
import { TEAMS } from '../js/ui.js';
import { sprite } from '../js/pixel/sprites.js';
import { drawText, measure } from '../js/pixel/font.js';

// A stub that also records fillRect as [x, y, w, h, fillStyle] in rec.rects and each drawImage's image in rec.images;
// pixel: pixel text also goes in rec.texts (the '+N' badges are pixel text).
const pixelStub = (pixel = false) => {
  const g = stubContext(true, pixel);
  g.rec.rects = []; g.rec.images = [];
  g.fillRect = (x, y, w, h) => g.rec.rects.push([x, y, w, h, g.fillStyle]);
  g.drawImage = (c) => g.rec.images.push(c);
  return g;
};
// a canvas stand-in for the sprite cache
const mk = () => ({ width: 0, height: 0, getContext: () => stubContext(false) });
// Where pixel text was drawn: the index in rects where the fill pass of drawText(text) at scale in color starts, or -1.
const ref = new Map();
function drew(rects, text, scale = 4, color = '#12202b') {
  const key = `${text}|${scale}|${color}`;
  if (!ref.has(key)) { const r = pixelStub(); drawText(r, text, 0, 0, { scale, color }); ref.set(key, r.rec.rects); }
  const want = ref.get(key);
  for (let i = 0; i + want.length <= rects.length; i++) {
    const dx = rects[i][0] - want[0][0], dy = rects[i][1] - want[0][1];
    if (want.every((q, j) => { const o = rects[i + j]; return o[0] - q[0] === dx && o[1] - q[1] === dy && o[2] === q[2] && o[3] === q[3] && o[4] === q[4]; })) return i;
  }
  return -1;
}
// how many of these texts were drawn in pixel text
const drewAll = (rects, texts, scale, color) => texts.filter((t) => drew(rects, t, scale, color) >= 0).length;
// the sprite canvases of a role in its idle pose, every team and facing
const keys = (role) => new Set([0, 1, 2, 3].flatMap((t) => [1, -1].map((f) => sprite(role, 'idle', t, f, mk))));

test('placeLabel: overlapping labels stack by step, clear ones stay put', () => {
  const placed = [];
  assert.equal(placeLabel(placed, 500, 900, 120, 17, -17), 900);
  assert.equal(placeLabel(placed, 510, 900, 100, 17, -17), 883, 'second arrow the same way: one row up');
  assert.equal(placeLabel(placed, 495, 900, 140, 17, -17), 866, 'third: past both');
  assert.equal(placeLabel(placed, 800, 900, 120, 17, -17), 900, 'clear of the others horizontally');
  assert.equal(placed.length, 4);
});

test('nextLabel: a next drop under 1,000 units from the current one lands on the same rooftop', () => {
  const drop = { x: 2010, y: 1990, r: 200 };
  assert.equal(nextLabel(drop, { x: 1930, y: 2090 }), 'Santa lands here again', 'a 128-unit stay');
  assert.equal(nextLabel(drop, { x: 5010, y: 1990 }), "Santa's next rooftop", 'the pad next door, 3,000 along x');
});

const at = (x, y) => ({ x, y });
const hid = (f, n) => [...f.hide.subarray(0, n)];

test('fold: past CAP sprites in one cell, the back plain ones fold into one badge', () => {
  assert.deepEqual([CELL, CAP], [16, 3]);
  const f = fold([at(1, 1), at(3, 2), at(5, 3), at(7, 4), at(9, 5)], [0, 0, 0, 0, 0], 0, 0, 100, 100);
  assert.deepEqual(hid(f, 5), [1, 1, 0, 0, 0], 'the front-most CAP stay');
  assert.equal(f.nb, 1);
  assert.deepEqual([f.bx[0], f.by[0], f.bn[0]], [2, 1.5, 2], 'at the mean of the folded ones');
});

test('fold: keepers always draw and take a shown slot', () => {
  const es = [at(1, 1), at(3, 2), at(5, 3), at(7, 4), at(9, 5)];
  let f = fold(es, [0, 1, 0, 0, 0], 0, 0, 100, 100);
  assert.deepEqual(hid(f, 5), [1, 0, 1, 0, 0]);
  assert.deepEqual([f.nb, f.bn[0]], [1, 2]);
  f = fold([...es, at(11, 6)], [1, 1, 1, 1, 0, 0], 0, 0, 100, 100);
  assert.deepEqual(hid(f, 6), [0, 0, 0, 0, 1, 1], 'a cell full of keepers folds every plain one');
});

test('fold: CAP or fewer per cell, world-aligned cells and sprites off the grid never fold', () => {
  let f = fold([at(1, 1), at(2, 2), at(3, 3)], [0, 0, 0], 0, 0, 100, 100);
  assert.deepEqual([f.nb, ...hid(f, 3)], [0, 0, 0, 0], 'nothing left over from the last call');
  f = fold([at(1, 1), at(2, 2), at(3, 3), at(4, 4)], [0, 0, 0, 0], 0, 0, 100, 100);
  assert.deepEqual([f.nb, ...hid(f, 4)], [0, 0, 0, 0, 0], 'CAP + 1: a +1 badge would hide nothing');
  f = fold([at(15.9, 1), at(16.1, 1), at(15, 2), at(17, 2), at(14, 3), at(18, 3)], [0, 0, 0, 0, 0, 0], -7, -7, 100, 100);
  assert.equal(f.nb, 0, 'three either side of x = 16, wherever the view starts');
  f = fold([at(-50, 1), at(-50, 2), at(-50, 3), at(-50, 4)], [0, 0, 0, 0], 0, 0, 100, 100);
  assert.deepEqual([f.nb, ...hid(f, 4)], [0, 0, 0, 0, 0], 'off the grid');
});

const p = (id, x, y, team, role = ROLE.ELF) => ({ id, name: `p${id}`, team, role, out: false, x, y, flashAt: -Infinity });
const frame = (me, ents, poses) => {
  const g = pixelStub(true);
  draw(g, { w: 1920, h: 1080, cam: [me.x, me.y], time: 1000, self: me, ents, drop: null, next: null, overlays: [], makeCanvas: mk, poses });
  assert.equal(g.globalAlpha, 1);
  return g.rec;
};
const count = (list, v) => list.filter((t) => (v instanceof RegExp ? v.test(t) : t === v)).length;
// at 1080p: a prey's chevron and pip, a threat's ring at the feet, a threat's marker (its diamond or pip), one shadow per sprite
const CHEV = 'fill #3ddc84', PIP = 'fill #9cf2c0', RED_RING = 'stroke #ff2a2a 1', RED = 'fill #ff2a2a', SPRITE = 'fill rgba(0,0,0,0.15)';
const names = (n, from = 100) => Array.from({ length: n }, (_, i) => `p${from + i}`);

test('draw: at a packed ring, plain sprites fold into +N, the 6 nearest named are all too close to your label to draw, and one in front of you fades', () => {
  const me = p(1, 5001, 5002, 0), ents = [];
  for (let i = 0; i < 400; i++) ents.push(p(100 + i, 4950 + (i % 20) * 5, 4950 + Math.floor(i / 20) * 5, 1 + (i % 3)));
  ents[42].flashAt = 990; // (4960, 4960): at the back of a packed cell, just hit
  const { texts, alphas, ops, rects, images } = frame(me, ents);
  assert.ok(drew(rects, 'YOU', 4, '#fff') >= 0 && drew(rects, 'p1') >= 0, 'YOU and your name in pixel text');
  assert.equal(images.length, count(ops, SPRITE) + 1, 'the fresh hit never folds: its sprite and its white flash');
  assert.ok(texts.filter((t) => /^\+\d+$/.test(t)).length > 10, 'badges');
  assert.equal(namedIds(me, ents, 6, true).size, 7, 'you and the 6 nearest within 70 are named');
  assert.equal(drewAll(rects, names(400)), 0, `all 6 within ${NAME_GAP} px of YOU and your name: none drawn`);
  assert.ok(alphas.includes(0.35), 'the sprite at (5000, 5005) is drawn over you, faded');
});

test('draw: over 60 on screen is a crowd until under 50: names thin and all prey but the nearest pip; off screen never counts; the nearest says wrap!', () => {
  const me = p(1, 4840, 5000, 0); // an Elf left of enemy Yetis (prey), one per cell, none near your label; Yeti 9999 is below the view
  const yetis = (n) => [p(9999, 5000, 5250, 1, ROLE.YETI), ...Array.from({ length: n }, (_, i) => p(100 + i, 4905 + (i % 10) * 20, 4935 + Math.floor(i / 10) * 20, 1 + (i % 3), ROLE.YETI))];
  for (const [n, crowd] of [[49, false], [60, false], [61, true], [50, true], [49, false]]) {
    const { ops, rects } = frame(me, yetis(n)), clear = yetis(n).filter((e) => Math.hypot(e.x - me.x, e.y - me.y) < 150).length; // a name past the fog's far edge is not drawn
    const drawn = drewAll(rects, [...names(n), 'p9999']); // outside a crowd every name in the clear may show, those that would overprint one before them give way
    assert.ok(crowd ? drawn >= 1 && drawn <= 3 : drawn > 3 && drawn <= clear, `${n} on screen (3 within 70): ${drawn} names`);
    assert.deepEqual([count(ops, CHEV), count(ops, PIP)], crowd ? [1, n - 1] : [n, 0], `${n} on screen: marks`);
    assert.deepEqual(['wrap!', 'freeze!', 'topple!'].map((t) => drew(rects, t, 4, '#3ddc84') >= 0), [true, false, false], 'an Elf wraps');
  }
});

test('draw: in a crowd only you keep the snow cap; outside one every idle player shows it', () => {
  const CAP_OP = /^stroke #8fa6b5 /, me = { ...p(1, 4840, 5000, 0), snowman: true };
  const idle = (n) => Array.from({ length: n }, (_, i) => ({ ...p(100 + i, 4905 + (i % 10) * 20, 4935 + Math.floor(i / 10) * 20, 1 + (i % 3)), snowman: true }));
  for (const [n, caps] of [[49, 50], [61, 1]]) assert.equal(count(frame(me, idle(n)).ops, CAP_OP), caps, `${n} idle on screen`);
  assert.equal(count(frame({ ...me, snowman: false }, idle(61)).ops, CAP_OP), 0, 'nobody else\'s in a crowd');
  assert.equal(count(frame(me, idle(49)).ops, CAP_OP), 50, 'under 50 the crowd is over: every cap is back');
});

test('draw: as a Yeti in a packed crowd only the nearest threat keeps the red ring, the rest pip and fold; Queens never fold', () => {
  const me = p(1, 5001, 5002, 0, ROLE.YETI), ents = [];
  for (let i = 0; i < 400; i++) ents.push(p(100 + i, 4960 + (i % 20) * 4, 4960 + Math.floor(i / 20) * 4, 1 + (i % 3))); // all threats
  ents.push(p(900, 5006, 5005, 1, ROLE.QUEEN), p(901, 4970, 4960.5, 2, ROLE.QUEEN)); // prey: the nearest, and one at the back of a packed cell
  const { texts, ops, rects, images } = frame(me, ents);
  assert.equal(count(ops, RED_RING), 1);
  assert.equal(count(ops, RED), count(ops, SPRITE) - 3, 'a marker on every threat drawn (you and 2 Queens aside), none on a folded one');
  const queens = keys(ROLE.QUEEN);
  assert.deepEqual([count(ops, CHEV), count(ops, PIP), images.filter((c) => queens.has(c)).length], [1, 1, 2], 'Queen 901 in a packed cell: drawn, with a pip');
  assert.ok(drew(rects, 'topple!', 4, '#3ddc84') >= 0, 'a Yeti topples');
  assert.ok(count(texts, /^\+\d+$/) > 10, 'threats fold');
  assert.ok(count(ops, SPRITE) < 100, `${count(ops, SPRITE)} sprites drawn`);
});

test('draw: as a Queen in a packed Elf crowd, enemy Yetis at the back of packed cells never fold', () => {
  const me = p(1, 5001, 5002, 0, ROLE.QUEEN), ents = [];
  for (let i = 0; i < 400; i++) ents.push(p(100 + i, 4960 + (i % 20) * 4, 4960 + Math.floor(i / 20) * 4, 1 + (i % 3))); // no presents: not her prey
  for (let i = 0; i < 25; i++) ents.push(p(600 + i, 4962 + (i % 5) * 16, 4960.5 + Math.floor(i / 5) * 16, 1 + (i % 3), ROLE.YETI)); // threats
  const { texts, ops, images } = frame(me, ents), yetis = keys(ROLE.YETI);
  assert.ok(count(texts, /^\+\d+$/) > 10, 'the Elves fold');
  assert.deepEqual([images.filter((c) => yetis.has(c)).length, count(ops, RED_RING), count(ops, RED)], [25, 1, 25], 'every Yeti drawn, one ringed, the rest pip');
});

test('draw: only what is in front of you fades over you: a sprite, its prey mark (not a threat mark), and a badge on you', () => {
  const me = p(1, 5000, 5000, 0); // an Elf: prey (Yetis) in front, behind, to the side and far in front, a threat (a Queen) in front
  const ents = [p(10, 5000, 5006, 1, ROLE.YETI), p(11, 5002, 4994, 2, ROLE.YETI), p(12, 5003, 5010, 3, ROLE.QUEEN), p(13, 5024, 5006, 1, ROLE.YETI), p(14, 5000, 5036, 2, ROLE.YETI)]; // a Yeti is 1.6x as wide
  assert.equal(count(frame(me, ents).alphas, 0.35), 3, 'prey 10 and its mark, threat 12; not prey 13 off to the side or 14 far in front');
  assert.deepEqual(frame(me, [{ ...p(15, 5000, 5006, 1, ROLE.QUEEN), out: true }]).alphas, [0.35, 1], 'a melted Queen over you');
  const team = Array.from({ length: 12 }, (_, i) => p(20 + i, 4993 + (i % 6) * 2.5, 5009 + Math.floor(i / 6) * 3, 0)); // in your cell, behind you
  const back = Array.from({ length: 12 }, (_, i) => p(40 + i, 4993 + (i % 6) * 2.5, 4980 + Math.floor(i / 6) * 3, 0)); // a pile 30 behind you
  const { texts, alphas } = frame(p(1, 5004, 5014, 0), [...team, ...back]);
  assert.deepEqual([count(texts, '+6'), count(texts, '+9'), count(alphas, 0.35)], [1, 1, 1], 'the 6 unnamed fold into a badge on you; the pile behind into one off you');
});

test("draw: Santa's ring is chasing red, green and lit bulbs on an ink band, no amber, so it reads on every team's paint", () => {
  const g = stubContext(), me = p(1, 5000, 5000, 0);
  draw(g, { w: 1920, h: 1080, cam: [me.x, me.y], time: 1000, self: me, ents: [], drop: { x: 5100, y: 5000, r: 200 }, next: null, overlays: [] });
  const { ops } = g.rec, at = ops.findIndex((o) => o.startsWith('stroke #12202b'));
  assert.ok(at >= 0 && ops.slice(at + 1, at + 4).sort().join() === ['fill #2fa84f', 'fill #d7303f', 'fill #fff4b0'].join(), ops.join(' | '));
  assert.ok(!ops.some((o) => /e0a800|224,168,0/i.test(o)), 'no amber left on the ring');
  const far = pixelStub(); // off screen, not the goal: its faint arrow is ink like the ring's band
  draw(far, { w: 1920, h: 1080, cam: [me.x, me.y], time: 1000, self: me, ents: [], drop: { x: 6000, y: 5000, r: 200 }, next: null, overlays: [], labels: { ring: { text: "Santa's ring: 10 s", k: 0, w: 0 } } });
  assert.ok(drew(far.rec.rects, "Santa's ring: 10 s", 4, '#3d5163') >= 0 && far.rec.ops.includes('fill #12202b'), far.rec.ops.join(' | ')); // its label in the hint slate
  assert.ok(!far.rec.ops.some((o) => /e0a800/i.test(o)), 'no amber arrow');
});

test('placeLabel: a taller label placed first keeps a shorter one off its whole height', () => {
  const placed = [{ x: 500, y: 900, w: 120, h: 21 }]; // a goal label: 16-px font with its halo
  assert.equal(placeLabel(placed, 500, 884, 100, 16, -17), 867, '884 would sit on its top 5 px');
  assert.equal(placeLabel(placed, 500, 917, 100, 16, 17), 917, 'right under it: clear');
  assert.deepEqual(placed.map((p) => p.h), [21, 16, 16]);
});

test('nearBox, popAlpha and plateText', () => {
  const a = { x0: 100, y0: 100, x1: 150, y1: 140 };
  assert.deepEqual([nearBox(a, 189, 100, 250, 140, 40), nearBox(a, 190, 100, 250, 140, 40), nearBox(a, 120, 181, 130, 200, 40)], [true, false, false]);
  assert.deepEqual([0, HOLD_MS - 1, HOLD_MS + OUT_MS / 2, HOLD_MS + OUT_MS, 1e9].map(popAlpha), [1, 1, 0.5, 0, 0]);
  const g = stubContext();
  assert.equal(plateText(g, 'Boulder!', 50, 50, 20, 1, '#12202b', '#fff', '#b'), 7 * 8 + 24, 'text width and 0.6 px padding a side');
  assert.deepEqual([g.rec.ops, g.rec.texts], [['fill rgba(18,32,43,0.35)', 'fill #12202b', 'stroke #b 2.5'], ['Boulder!']], 'shadow, plate, edge, then the text');
});

test('draw: no other name within NAME_GAP px of your label; YOU on a plate on top; your label is the first placed label, then your sprite', () => {
  const me = p(1, 5000, 5000, 0);
  let seen = null;
  const g = pixelStub();
  draw(g, { w: 1920, h: 1080, cam: [me.x, me.y], time: 1000, self: me, ents: [p(10, 5005, 5003, 1), p(11, 5060, 5000, 2), p(12, 5000, 4990, 3)], drop: null, next: null, overlays: [(g, v) => { seen = v; }] });
  const { rects } = g.rec, at = ['p10', 'p11', 'p12', 'p1'].map((t) => drew(rects, t));
  assert.deepEqual(at.map((i) => i >= 0), [false, true, false, true], 'p11, 60 units off, is the only other name');
  const you = drew(rects, 'YOU', 4, '#fff');
  assert.ok(you > Math.max(...at), 'YOU after every name');
  assert.equal(rects[you - 1][4], TEAMS[0].color, 'on a plate in your colour');
  assert.ok(seen.you && seen.you.y0 < seen.you.y1);
  assert.deepEqual(seen.placed[0], { x: 960, y: seen.you.y1, w: seen.you.x1 - seen.you.x0, h: seen.you.y1 - seen.you.y0 });
  const body = seen.placed[1]; // then your label down to your feet, so no world label lands on your sprite
  assert.ok(seen.placed.length === 2 && body.x === 960 && body.y > seen.you.y1 && body.y - body.h === seen.you.y0, JSON.stringify(seen.placed));
});

test("draw: a Queen's own carriers never fold and glow in her colour, enemy carriers' boxes dim; a carrier's own Queen gets a heavy ring", () => {
  const me = p(1, 5001, 5002, 0, ROLE.QUEEN), ents = [];
  for (let i = 0; i < 400; i++) ents.push({ ...p(100 + i, 4960 + (i % 20) * 4, 4960 + Math.floor(i / 20) * 4, i % 4), gift: true });
  const { texts, alphas } = frame(me, ents);
  assert.equal(count(alphas, 0.45) + count(alphas, 0.35 * 0.45), 100, 'all 100 of her team drawn, each box on a glow (faded over you)');
  assert.ok(count(texts, /^\+\d+$/) > 10, 'enemies still fold');
  const far = [0, 1, 2].map((i) => ({ ...p(20 + i, 5100, 4950 + 50 * i, 1 + i), gift: true }));
  assert.deepEqual(frame(me, far).alphas, [0.35, 1, 0.35, 1, 0.35, 1], 'each enemy box at 35%');
  const carrier = { ...p(1, 5000, 5000, 0), gift: true }, queens = [p(2, 5030, 5000, 0, ROLE.QUEEN), p(3, 4900, 5000, 1, ROLE.QUEEN)];
  const q = frame(carrier, queens).ops;
  const GOLD = /^stroke rgba\(255,200,40,/;
  assert.deepEqual([count(q, /^stroke #12202b 15\.3/), count(q, /^stroke #D55E00 8\.9/), count(q, GOLD)], [1, 2, 1], 'only your own Queen: the ring, and her halo in your colour; the enemy halo gold');
  const plain = frame(p(1, 5000, 5000, 0), queens).ops;
  assert.deepEqual([count(plain, /^stroke #12202b 15\.3/), count(plain, /^stroke #D55E00 8\.9/), count(plain, GOLD)], [0, 1, 1], 'not without a present; the halos stay');
});

test('placeLabel: a triangle placed first pushes a label off it', () => {
  const placed = [{ x: 500, y: 916, w: 32, h: 32 }]; // a triangle's box around its tip at (500, 900)
  assert.equal(placeLabel(placed, 500, 905, 100, 21, -17), 871, 'up past its top edge');
  assert.equal(placeLabel(placed, 620, 905, 100, 21, -17), 905, 'clear of it to the side');
});

// One frame with arrows (labels from hud.js), returning its text and what it placed (your label, triangles, labels).
const arrows = (o) => {
  const g = pixelStub(), me = p(1, 5000, 5000, 0);
  let placed = null;
  draw(g, { w: 1920, h: 1080, cam: [me.x, me.y], time: 1000, self: me, ents: [], drop: null, next: null, overlays: [(g, v) => { placed = v.placed; }], ...o });
  const scale = Math.round((o.h ?? 1080) / 270), all = [...new Set(Object.values(o.labels ?? {}).filter(Boolean).map((l) => l.text))];
  return { texts: [...g.rec.texts, ...all.filter((t) => drew(g.rec.rects, t, scale) >= 0 || drew(g.rec.rects, t, scale, '#3d5163') >= 0)], placed }; // arrow labels are pixel text, ink or hint slate
};
const lab = (text) => ({ text, k: 0, w: 0 });

test("draw: one arrow per place: a faint arrow within 300 units of the goal's target is left out", () => {
  const drop = { x: 6000, y: 5000, r: 200 }, labels = { ring: lab("Santa's ring: 10 s (lands again 0:08)"), next: lab("Santa's next rooftop: 13 s (lands 0:08)"), queen: lab('Your Queen: 11 s'), pass: lab('Yeti Pass: 10 s') };
  const pass = { x: 5000, y: 6000, suits: 3, from: null, to: drop };
  const ring = arrows({ drop, next: { x: 6300, y: 5100 }, queen: { x: 6100, y: 5000 }, pass, goal: 'ring', labels }).texts;
  assert.deepEqual([labels.ring, labels.next, labels.queen, labels.pass].map((l) => count(ring, l.text)), [1, 0, 0, 1], 'the ring and the next drop on one pad, the Queen at the ring: one arrow there; the pass is elsewhere');
  const queen = arrows({ drop, queen: { x: 5000, y: 3000 }, pass, goal: 'queen', labels: { ...labels, ring: lab("Santa's ring: 10 s") } }).texts;
  assert.deepEqual([count(queen, "Santa's ring: 10 s"), count(queen, 'Your Queen: 11 s')], [1, 1], 'a goal elsewhere keeps the faint ring arrow');
  const near = arrows({ drop, queen: { x: 6100, y: 5000 }, goal: 'queen', labels }).texts;
  assert.deepEqual([count(near, labels.ring.text), count(near, 'Your Queen: 11 s')], [0, 1], 'the Queen goal at the ring hides the ring arrow');
});

test('draw: the Yeti Pass label says when an empty pass refills', () => {
  const pass = (suits) => ({ x: 5000, y: 5050, suits, refill: '0:12', from: null, to: { x: 6000, y: 5000 } });
  const at = (suits, text) => { const g = pixelStub(), me = p(1, 5000, 5000, 0); draw(g, { w: 1920, h: 1080, cam: [me.x, me.y], time: 1000, self: me, ents: [], drop: null, next: null, overlays: [], pass: pass(suits) }); return drew(g.rec.rects, text, 4, '#4a2a8a'); };
  assert.ok(at(0, 'Yeti Pass: 0 suits · refills 0:12') >= 0, 'pixel text at one art pixel');
  assert.ok(at(1, 'Yeti Pass: 1 suit') >= 0 && at(1, 'Yeti Pass: 1 suit · refills 0:12') < 0, 'suits left: no refill clock');
});

test('draw: an arrow label sits clear of its own triangle, whichever way it points', () => {
  const sc = 1.6, rad = 1080 * 0.42; // the goal arrow's scale at time 1000 (the pulse's low point), the arrow circle
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.6, 0.8], [-0.8, -0.6]]) {
    const { placed } = arrows({ drop: { x: 5000 + 1000 * dx, y: 5000 + 1000 * dy, r: 200 }, goal: 'ring', labels: { ring: lab("Santa's ring: 88 s (lands again 0:08)") } });
    const l = placed.at(-1), tx = 960 + dx * rad, ty = 540 + dy * rad, hw = 16 * sc;
    const over = l.x - l.w / 2 < tx + hw && tx - hw < l.x + l.w / 2 && l.y - l.h < ty + hw && ty - hw < l.y;
    assert.ok(!over, `pointing (${dx}, ${dy}): label ${JSON.stringify(l)}, tip (${tx}, ${ty})`);
  }
});

test('draw: at 1280x800 the goal label holds still through the pulse and clears its triangle at the peak', () => {
  const rad = 800 * 0.42, hw = 16 * 1.76 * (800 / 1080); // the arrow circle; the goal triangle at the pulse's peak (time 1500), sized by h
  for (let deg = 0; deg < 360; deg += 2) {
    const dx = Math.cos((deg * Math.PI) / 180), dy = Math.sin((deg * Math.PI) / 180), tx = 640 + dx * rad, ty = 400 + dy * rad;
    const [lo, hi] = [1000, 1500].map((time) => arrows({ w: 1280, h: 800, time, drop: { x: 5000 + 1000 * dx, y: 5000 + 1000 * dy, r: 200 }, goal: 'ring', labels: { ring: lab("Santa's ring: 88 s (lands again 0:08)") } }).placed.at(-1));
    assert.equal(hi.y, lo.y, `${deg} deg: the label moves with the pulse`);
    const over = lo.x - lo.w / 2 < tx + hw && tx - hw < lo.x + lo.w / 2 && lo.y - lo.h < ty + hw && ty - hw < lo.y;
    assert.ok(!over, `${deg} deg: label ${JSON.stringify(lo)}, tip (${tx}, ${ty})`);
    if (deg % 180 === 0) { // a short label beside its arrow; this wide one would reach your column, so it goes under it
      const short = arrows({ w: 1280, h: 800, time: 1000, drop: { x: 5000 + 1000 * dx, y: 5000 + 1000 * dy, r: 200 }, goal: 'ring', labels: { ring: lab('Ring: 8 s') } }).placed.at(-1);
      assert.ok(Math.abs(short.y - short.h / 2 - ty) < 10, `${deg} deg: beside its arrow, not under it`);
      assert.ok(lo.y - lo.h > ty, `${deg} deg: the wide label under its arrow`);
    }
  }
});

// One 427x267 buffer frame with Santa's ring (r 200) at (dx, dy) units from you; the lift-off label's pixel text [x, y, scale, color, outline].
const lift = (dx, dy, o = {}) => {
  const g = stubContext(true, true), me = p(1, 5000, 5000, o.team ?? 0), text = o.text ?? 'Santa lifts off 0:42';
  draw(g, { w: 427, h: 267, cam: [me.x, me.y], time: 1000, self: o.self === null ? null : me, ents: [], drop: { x: 5000 + dx, y: 5000 + dy, r: 200 }, next: null, overlays: [], ring: { share: o.share ?? [1, 1, 1, 1], label: lab(text) }, avoid: o.avoid });
  return { at: g.rec.at[g.rec.texts.indexOf(text)], g };
};

test('draw: the lift-off label is pixel text in the buffer, over the ring while its top shows, else at the top centre', () => {
  const k = 3.2 * (267 / 1080); // px per unit in a 267-px buffer
  const over = lift(0, 120).at; // the ring's top 80 units below you, on screen
  assert.deepEqual(over.slice(2, 5), [1, '#12202b', null], 'the pixel font at one art pixel, ink on its snow plate');
  assert.ok(over[1] + 7 < 133.5 + 120 * k - 200 * k + 2 && over[1] > 133.5 + 120 * k - 200 * k - 30, `over the ring's top: ${over[1]}`);
  const top = lift(0, 0).at; // you stand in the ring: its top is off screen
  assert.ok(Math.abs(top[0] + measure('Santa lifts off 0:42', 1) / 2 - 427 / 2) <= 1 && top[1] < 20, `at the top centre: ${top}`);
});

test('draw: the lift-off label moves down clear of s.avoid (the HUD panels and the TV edge)', () => {
  const free = lift(0, 0).at, avoid = [{ x: 213, y: 40, w: 427, h: 40 }]; // a strip over the whole top 40 px
  const moved = lift(0, 0, { avoid }).at;
  assert.ok(free[1] < 40 && moved[1] >= 40, `free ${free[1]}, moved ${moved[1]}`);
  assert.equal(moved[0], free[0], 'straight down');
});

test("draw: your team's share of the painted ring, in your colour, right of the share bar", () => {
  const pct = (o) => { const { at, g } = lift(0, 0, o), i = g.rec.texts.findIndex((t) => t.endsWith('%')); return i < 0 ? null : { text: g.rec.texts[i], right: g.rec.at[i][0] > at[0], color: g.rec.at[i][3] }; };
  assert.deepEqual(pct({ team: 3, share: [25, 31, 18, 26] }), { text: '26%', right: true, color: TEAMS[3].color }, 'as the rush line rounds it');
  assert.equal(pct({ team: 1, share: [0, 0, 0, 0] }).text, '0%', 'all snow');
  assert.equal(pct({ self: null, share: [1, 0, 0, 0] }), null, 'no team, no share');
});

test('draw: an arrow moves out of s.avoid toward the centre, and still points at its target', () => {
  const at = (avoid) => arrows({ w: 1280, h: 800, drop: { x: 6000, y: 4000, r: 200 }, goal: 'ring', labels: { ring: lab("Santa's ring: 88 s") }, avoid }).placed;
  const tri = (pl, not) => pl.slice(1).find((q) => q.w === q.h && q !== not); // the triangle's square box (after your label)
  const free = tri(at([])), panel = { x: free.x + 40, y: free.y + 40, w: 120, h: 120 }; // a panel over where it was
  const moved = tri(at([panel]), panel), hw = moved.w / 2;
  assert.ok(!(Math.abs(panel.x - moved.x) < (panel.w + moved.w) / 2 && moved.y - moved.h < panel.y && panel.y - panel.h < moved.y), JSON.stringify(moved));
  assert.ok(moved.x <= free.x && moved.y - hw >= free.y - hw && Math.hypot(moved.x - free.x, moved.y - free.y) <= 120 + hw, 'the short way, toward the centre');
});

test('draw: a tall prop over a visible player draws see-through, and none fades with no one near', () => {
  const pine = propsIn(0, 0, 10000, 10000).find((q) => q.kind === 'pine');
  const me = p(1, pine.x, pine.y - 4, 0), near = stubContext(), alone = stubContext();
  draw(near, { w: 1920, h: 1080, cam: [me.x, me.y], time: 1000, self: me, ents: [], drop: null, next: null, overlays: [] });
  assert.ok(near.rec.alphas.includes(0.4), 'the pine over you fades');
  draw(alone, { w: 1920, h: 1080, cam: [me.x, me.y], time: 1000, self: null, ents: [], drop: null, next: null, overlays: [] });
  assert.ok(!alone.rec.alphas.includes(0.4));
});

test("draw: Santa's sleigh parks on the pad under the crowd and flies over it in the last 2 s before the jump", () => {
  const me = p(1, 5000, 5000, 0);
  const order = (lift) => {
    const g = stubContext();
    g.fillRect = () => { if (g.fillStyle === '#ffd447') g.rec.ops.push('harness'); }; // the sleigh's harness
    draw(g, { w: 1920, h: 1080, cam: [me.x, me.y], time: 1000, self: me, ents: [], drop: { x: 5000, y: 5000, r: 200 }, next: null, overlays: [], lift });
    const ops = g.rec.ops;
    return [ops.includes('harness'), ops.indexOf('harness') < ops.indexOf('stroke #fff 4')];
  };
  assert.deepEqual(order(30000), [true, true], 'parked: drawn before your ring and sprite');
  assert.deepEqual(order(1000), [true, false], 'lifting: drawn after you');
});

test('draw: each player is its cached sprite in the pose s.poses gives, and the out pose without one', () => {
  const me = p(1, 5000, 5000, 0), q = p(2, 5050, 5000, 1, ROLE.QUEEN), frozen = { ...p(3, 4950, 5000, 2), out: true };
  const poses = new Map([[2, { pose: 'walk1', facing: -1, bob: 0 }]]);
  const { images } = frame(me, [q, frozen], poses);
  assert.ok(images.includes(sprite(ROLE.QUEEN, 'walk1', 1, -1, mk)), 'the Queen walking left');
  assert.ok(images.includes(sprite(ROLE.ELF, 'out', 2, 1, mk)), 'a frozen Elf in the ice block');
  assert.ok(images.includes(sprite(ROLE.ELF, 'idle', 0, 1, mk)), 'you, idle with no pose');
});

test('draw: a threat in view gets a red diamond and a red ring at its feet, the ring pulsing', () => {
  const me = p(1, 5000, 5000, 0), q = p(2, 5050, 5000, 1, ROLE.QUEEN);
  const at = (time) => {
    const g = pixelStub();
    let r = null;
    g.ellipse = (x, y, rx) => { r = rx; };
    draw(g, { w: 1920, h: 1080, cam: [me.x, me.y], time, self: me, ents: [q], drop: null, next: null, overlays: [], makeCanvas: mk });
    return { ops: g.rec.ops, r };
  };
  const a = at(1000), b = at(1250);
  assert.deepEqual([count(a.ops, RED), count(a.ops, RED_RING)], [1, 1]);
  assert.notEqual(a.r, b.r, 'the ring steps in and out');
});

test("draw: a marked player's name sits over its marker, not on it", () => {
  const me = p(1, 5000, 5000, 0), ents = [p(2, 5100, 5000, 1, ROLE.YETI), p(3, 4900, 5000, 2, ROLE.QUEEN)]; // prey, then a threat
  const g = pixelStub(), marks = [];
  g.rect = (x, y) => marks.push([x, y, g.rec.ops.length]);
  draw(g, { w: 1920, h: 1080, cam: [me.x, me.y], time: 1000, self: me, ents, drop: null, next: null, overlays: [], makeCanvas: mk });
  for (const [name, x] of [['p2', 960 + 100 * 3.2], ['p3', 960 - 100 * 3.2]]) {
    const i = drew(g.rec.rects, name), n = ref.get(`${name}|4|#12202b`).length;
    const bottom = Math.max(...g.rec.rects.slice(i, i + n).map(([, y, , h]) => y + h));
    const top = Math.min(...marks.filter(([mx]) => Math.abs(mx - x) < 40).map(([, y]) => y));
    assert.ok(i >= 0 && bottom <= top, `${name}: name bottom ${bottom}, marker top ${top}`);
  }
});

test('draw: at the top, the lift-off label goes into the gap between the panels before it moves down', () => {
  const avoid = [{ x: 60, y: 60, w: 120, h: 60 }, { x: 380, y: 50, w: 94, h: 50 }]; // a team panel to x 120, a badge from x 333
  const { at } = lift(0, 0, { avoid }), wd = measure('Santa lifts off 0:42', 1);
  assert.ok(at[1] < 40 && at[0] >= 123 && at[0] + wd <= 330, `in the gap at the top, 3 px clear of each panel: ${at}`);
  const { at: low } = lift(0, 0, { avoid: [{ x: 100, y: 60, w: 200, h: 60 }, { x: 330, y: 50, w: 200, h: 50 }] }); // no gap wide enough: the bottom
  const { at: under } = lift(0, 0, { avoid: [...avoid, { x: 213, y: 12, w: 427, h: 12 }] }); // a top margin 12 px deep
  assert.ok(under[1] >= 12 && under[1] < 40 && under[0] >= 120, `in the gap, under the margin: ${under}`);
  assert.ok(low[1] > 200, `at the bottom: ${low}`);
});

test('draw: in the gap between the panels, the lift-off label is centred, never flush against a panel', () => {
  const avoid = [{ x: 83, y: 60, w: 166, h: 60 }, { x: 364, y: 50, w: 126, h: 50 }]; // a team panel to x 166, a badge from x 301
  const g = pixelStub(true), me = p(1, 5000, 5000, 0);
  draw(g, { w: 427, h: 267, cam: [me.x, me.y], time: 1000, self: me, ents: [], drop: { x: 5000, y: 5000, r: 200 }, next: null, overlays: [], ring: { share: [1, 1, 1, 1], label: lab('Santa lifts off 0:42') }, avoid, makeCanvas: mk });
  const [x, , w] = g.rec.rects.findLast((r) => r[4] === '#f4f8fb' && r[3] > 10 && r[2] < 200); // its snow plate, not the ground
  const left = x - 166, right = 301 - (x + w);
  assert.ok(Math.abs(left - right) <= 2 && left >= 3 && right >= 3, `equal room each side, to the whole pixel: ${left}, ${right}`);
});

test('draw: world labels sit on snow plates: the lift-off label, arrow labels and the next rooftop label', () => {
  const { at, g } = lift(0, 0), wd = measure('Santa lifts off 0:42', 1);
  const g2 = pixelStub(true), me = p(1, 5000, 5000, 0);
  draw(g2, { w: 427, h: 267, cam: [me.x, me.y], time: 1000, self: me, ents: [], drop: { x: 7000, y: 5000, r: 200 }, next: { x: 5000, y: 5080, r: 200 }, overlays: [], goal: 'ring', labels: { ring: lab("Santa's ring: 9 s") }, makeCanvas: mk });
  const under = (rects, x, y, w) => rects.some(([rx, ry, rw, rh, c]) => c === '#f4f8fb' && rw < 427 && rx <= x - 1 && ry <= y - 1 && rx + rw >= x + w + 1 && ry + rh >= y + 8);
  const lg = pixelStub(true); draw(lg, { w: 427, h: 267, cam: [me.x, me.y], time: 1000, self: me, ents: [], drop: { x: 5000, y: 5000, r: 200 }, next: null, overlays: [], ring: { share: [1, 1, 1, 1], label: lab('Santa lifts off 0:42') }, makeCanvas: mk });
  const li = lg.rec.texts.indexOf('Santa lifts off 0:42'), la = lg.rec.at[li];
  assert.ok(at && under(lg.rec.rects, la[0], la[1], wd), `lift-off plate at ${la}`);
  for (const t of ["Santa's ring: 9 s", nextLabel({ x: 7000, y: 5000 }, { x: 5000, y: 5080 })]) {
    const i = drew(g2.rec.rects, t, 1, t.startsWith('Santa\'s ring') ? '#12202b' : '#3d5163');
    assert.ok(i > 0, `${t} drawn`);
    const [x, y] = g2.rec.rects[i];
    assert.ok(g2.rec.rects.slice(0, i).some(([rx, ry, rw, rh, c]) => c === '#f4f8fb' && rw < 427 && rx <= x && ry <= y && ry + rh >= y + 7 && rw >= measure(t, 1)), `${t} on a plate`);
  }
});

test('draw: a later arrow triangle keeps off an earlier arrow label', () => {
  for (let deg = -90; deg <= 90; deg += 3) {
    const a = (deg * Math.PI) / 180;
    const { placed } = arrows({ w: 1280, h: 800, drop: { x: 7000, y: 5000, r: 200 }, queen: { x: 5000 + 2000 * Math.cos(a), y: 5000 + 2000 * Math.sin(a) }, goal: 'ring', labels: { ring: lab("Santa's ring: 30 s (lands again 0:24)"), queen: lab('Your Queen: 30 s') } });
    const tris = placed.filter((q) => q.w === q.h && q.w < 60), labels = placed.filter((q) => q.h < q.w && q.w > 60 && q.w < 640);
    for (const t of tris) for (const l of labels) assert.ok(!(Math.abs(t.x - l.x) < (t.w + l.w) / 2 && t.y - t.h < l.y && l.y - l.h < t.y), `${deg}: triangle ${JSON.stringify(t)} on label ${JSON.stringify(l)}`);
  }
});

test('draw: with no room at the top, the lift-off label goes to the bottom centre', () => {
  const side = [{ x: 100, y: 60, w: 200, h: 60 }, { x: 330, y: 50, w: 200, h: 50 }, { x: 213, y: 267, w: 427, h: 8 }]; // panels across the top, a bottom margin
  const { at } = lift(0, 0, { avoid: side });
  assert.ok(at[1] > 230 && at[1] < 259, `at the bottom: ${at}`);
});

test("draw: a wide label on a sideways arrow keeps off your label instead of crossing the middle", () => {
  for (const dx of [1, -1]) {
    const { placed } = arrows({ w: 427, h: 267, drop: { x: 5000 + 1000 * dx, y: 5000, r: 200 }, goal: 'ring', labels: { ring: lab("Santa's ring: 20 s (lands again 0:11)") } });
    const you = placed[0], l = placed.at(-1);
    assert.ok(!(Math.abs(you.x - l.x) < (you.w + l.w) / 2 && l.y - l.h < you.y && you.y - you.h < l.y), `${dx}: label ${JSON.stringify(l)}, you ${JSON.stringify(you)}`);
  }
});

test('draw: the lift-off label never sits on you: a ring top at your label sends it to the top centre', () => {
  const k = 3.2 * (267 / 1080);
  for (const below of [8, -4]) { // the ring's top a few px under your feet (the label would cover your name), or a few px over them (your sprite)
    const { at } = lift(0, 200 + below / k);
    assert.ok(at[1] < 30, `${below}: at the top: ${at}`);
  }
});

test('draw: a lift-off label too wide for the gaps steps down past your sprite, not onto it', () => {
  // no gap at the top or bottom, and a board on the right down to y 115, past the top of your label
  const avoid = [{ x: 80, y: 74, w: 160, h: 74 }, { x: 365, y: 115, w: 124, h: 115 }, { x: 60, y: 267, w: 120, h: 40 }, { x: 370, y: 267, w: 120, h: 40 }];
  const { at } = lift(0, 0, { avoid, text: 'Santa lifts off 0:32 (no sleigh this time)' });
  assert.ok(at[1] > 134, `under your feet (at 133.5): ${at}`);
});

test('draw: an arrow label never stacks off screen', () => {
  for (const dy of [0.3, -0.3]) { // a wide label on a sideways arrow goes away from the middle; the edge margin turns it back
    const margin = [{ x: 213, y: 267, w: 427, h: 12 }, { x: 213, y: 12, w: 427, h: 12 }, { x: 380, y: 255, w: 70, h: 90 }, { x: 380, y: 102, w: 70, h: 90 }]; // edges, a minimap, a board
    const { placed } = arrows({ w: 427, h: 267, drop: { x: 6000, y: 5000 + 1000 * dy, r: 200 }, goal: 'ring', labels: { ring: lab("Santa's ring: 91 s (lands again 0:15)") }, avoid: margin });
    const l = placed.at(-1);
    assert.ok(l.y <= 267 && l.y - l.h >= 0, `${dy}: ${JSON.stringify(l)}`);
  }
});

test('draw: in the 427x267 pixel buffer, the ring at your feet, the Yeti Pass label, the +N badges and the name gap are art-pixel sized', () => {
  const me = p(1, 5000, 5000, 0), at = (o) => { const g = pixelStub(true); draw(g, { w: 427, h: 267, cam: [me.x, me.y], time: 1000, self: me, ents: [], drop: null, next: null, overlays: [], makeCanvas: mk, ...o }); return g.rec; };
  const ring = at({}).ops;
  assert.ok(ring.includes('stroke #12202b 2') && ring.includes('stroke #fff 1'), `your ring: 2 art px of ink, 1 of white: ${ring.join(' | ')}`);
  const pass = at({ pass: { x: 5000, y: 5050, suits: 1, from: null, to: { x: 6000, y: 5000 } } });
  assert.ok(drew(pass.rects, 'Yeti Pass: 1 suit', 1, '#4a2a8a') >= 0, 'the pass label in the pixel font at one art pixel');
  const pile = Array.from({ length: 12 }, (_, i) => p(40 + i, 4993 + (i % 6) * 2.5, 4930 + Math.floor(i / 6) * 3, 1)); // a pile 70 units behind you
  const crowd = at({ ents: pile }), plates = crowd.rects.filter((r) => r[4] === '#12202b' && r[3] === 9);
  assert.ok(crowd.texts.some((t) => /^\+\d+$/.test(t)) && plates.length === 1, `one badge, its plate 9 art px tall: ${JSON.stringify(plates)}`);
  const named = at({ ents: [p(11, 5040, 5000, 2)] }); // 40 units off: about 32 buffer px, clear of the 12.5-unit gap
  assert.ok(drew(named.rects, 'p11', 1) >= 0, 'a name 40 units from you shows');
});

test('draw: in the pixel buffer the goal arrow is scaled with h, and an upward one keeps its label off you', () => {
  const tri = (pl) => pl.slice(2).find((q) => q.w === q.h && q.w < 30); // after your label and your sprite
  const board = [{ x: 213, y: 100, w: 300, h: 75 }]; // a panel under the arrow: its label would step down past it and you
  for (const [dx, dy, avoid] of [[0, -1], [0.3, -1], [-0.3, -1], [0, 1], [0, -1, board], [0.2, -1, board]]) {
    const { placed } = arrows({ w: 427, h: 267, time: 1500, drop: { x: 5000 + 1000 * dx, y: 5000 + 1000 * dy, r: 200 }, goal: 'ring', labels: { ring: lab("Santa's ring: 91 s (lands again 0:12)") }, avoid });
    const t = tri(placed), l = placed.at(-1), you = placed[0];
    assert.ok(t.w <= 2 * (16 * 1.76 * (267 / 1080) + 1) + 0.01, `the triangle box ${t.w} px, with its 1-px edge`);
    assert.ok(dy < 0 ? l.y <= you.y - you.h : l.y - l.h >= 133.5, `(${dx}, ${dy}): label ${JSON.stringify(l)}, you ${JSON.stringify(you)}`);
  }
});

test('clearSpot: the nearest spot clear of the panels by gap, inside bounds, or null', () => {
  const W = 2560, H = 1600, B = [24, 24, W - 24, H - 24];
  const team = [24, 24, 880, 315], badge = [1916, 24, 620, 220], board = [1916, 254, 620, 375], panels = [team, badge, board];
  const apart = (a, b, gap) => a[0] + a[2] + gap <= b[0] || b[0] + b[2] + gap <= a[0] || a[1] + a[3] + gap <= b[1] || b[1] + b[3] + gap <= a[1];
  assert.deepEqual(clearSpot(panels, B, 400, 60, 1080, 700, 10), [1080, 700], 'already clear: stays put');
  // the director plate in the 1280x800 DPR 2 shot: its row crosses the round board
  assert.equal(clearSpot(panels, [24, 24, W - 24, 580], 1900, 75, 330, 505, 10, true), null, 'too wide for the row: wrap it');
  assert.deepEqual(clearSpot(panels, [24, 24, W - 24, 580], 1000, 120, 780, 460, 10, true), [780, 460], 'two lines: fits where it is');
  assert.deepEqual(clearSpot(panels, [24, 24, W - 24, 580], 1000, 120, 1200, 460, 10, true), [906, 460], 'slid left, 10 px off the board');
  // the lift-off label centred between the team panel and the badge, abutting the team panel: nudged right by the gap
  assert.deepEqual(clearSpot([[0, 0, 169, 63], [304, 0, 123, 40]], [0, 0, 427, 267], 108, 15, 169, 20, 3, true), [172, 20]);
  // the top banner at 0.16h over both top panels: below the team panel, left of the round board
  const [bx, by] = clearSpot(panels, [24, 24, W - 24, 500], 1700, 140, 430, 190, 10);
  assert.ok(panels.every((p) => apart([bx, by, 1700, 140], p, 10)) && by + 140 <= 500, `banner at ${bx}, ${by}`);
  assert.deepEqual([bx, by], [206, 349], 'flush under the team panel, flush left of the board');
  // a small window: a piece wider than the bounds, or with no clear spot, gets null; a fitting one is clamped in
  assert.equal(clearSpot([], [13, 13, 1011, 627], 1100, 40, 0, 0), null);
  assert.equal(clearSpot([[13, 13, 998, 614]], [13, 13, 1011, 627], 100, 40, 400, 300, 2), null);
  assert.deepEqual(clearSpot([], [13, 13, 1011, 627], 300, 40, 900, -50), [711, 13]);
});

// ---- one layout pass a frame: the HUD's layout (s.layout) comes first, and the world's labels, arrows and names are
// placed against it in priority order, in the same frame

const apartB = (a, b) => Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || a.y - a.h >= b.y || b.y - b.h >= a.y; // {x (centre), y (bottom), w, h}

test('settle: steps while on screen, else the nearest clear spot on screen, else nothing', () => {
  const placed = [{ x: 200, y: 50, w: 400, h: 50 }];
  assert.deepEqual(settle(placed, 200, 30, 100, 10, 10, 400, 300), [200, 60], 'stepped down past the band');
  assert.equal(placed.length, 2);
  const band = [{ x: 200, y: 300, w: 400, h: 280 }]; // all but the top 20 px taken
  assert.deepEqual(settle(band, 200, 120, 100, 10, 10, 400, 300), [200, 20], 'stepping down leaves the screen: the free strip at the top');
  assert.ok(apartB(band[1], band[0]));
  assert.equal(settle([{ x: 200, y: 300, w: 400, h: 300 }], 200, 120, 100, 10, 10, 400, 300), null, 'no room: left out');
});

test('headTop: your label box is known before anything is drawn, and matches the drawn sprite', () => {
  const me = p(1, 5000, 5000, 0), seen = {}, snow = { ...me, snowman: true }, gift = { ...me, gift: true };
  for (const e of [me, snow, gift]) {
    draw(pixelStub(true), { w: 427, h: 267, cam: [5000, 5000], time: 1000, self: e, ents: [], drop: null, next: null, overlays: [(g, v) => { seen.you = v.you; }], makeCanvas: mk,
      layout: (v) => { seen.early = v.you; return []; } });
    assert.deepEqual(seen.early, seen.you, 'the layout pass sees the label the frame draws');
  }
  const k = 3.2 * (267 / 1080), r = 8 * k, z = 1, pose = { pose: 'idle', facing: 1, bob: 0 };
  assert.ok(headTop(snow, 133.5, r, z, pose, true) < headTop(me, 133.5, r, z, pose, true), 'a snow cap raises it');
  assert.ok(headTop(gift, 133.5, r, z, pose, true) < headTop(snow, 133.5, r, z, pose, true), 'a gift box more');
});

test('draw: an upward goal arrow pushed off by the director plate keeps its label in the free play area, never under a top panel', () => {
  // 14-rooftop-1920 in the buffer: the team panel and badge in the top band, the lift-off label between them, the
  // director plate wide over you; the arrow points straight up at Santa's next rooftop
  const cover = [[16, 16, 150, 63], [270, 16, 140, 50], [100, 85, 230, 12]]; // [x, y, w, h], buffer px
  const { placed } = arrows({ w: 427, h: 267, time: 1500, drop: { x: 5000, y: 5000, r: 200 }, next: { x: 5000, y: 3800, r: 200 }, goal: 'next',
    ring: { share: [1, 1, 1, 1], label: lab('Santa lifts off 0:12') }, labels: { next: lab("Santa's next rooftop: 16 s (lands 0:12)") },
    layout: () => cover.map(([x, y, w, h]) => ({ x: x + w / 2, y: y + h, w, h })) });
  const boxes = cover.map(([x, y, w, h]) => ({ x: x + w / 2, y: y + h, w, h })), l = placed.at(-1);
  assert.ok(l.w > 100, `the next rooftop label was placed: ${JSON.stringify(l)}`);
  assert.ok(l.y - l.h >= 0 && l.y <= 267 && l.x - l.w / 2 >= 0 && l.x + l.w / 2 <= 427, `on screen: ${JSON.stringify(l)}`);
  for (const b of boxes) assert.ok(apartB(l, b), `label ${JSON.stringify(l)} clear of HUD ${JSON.stringify(b)}`);
});

test('draw: the lift-off label is placed down to its share bar, so no arrow triangle lands on the bar', () => {
  const g = pixelStub(true), me = p(1, 5000, 5000, 0);
  let placed = null;
  draw(g, { w: 427, h: 267, cam: [5000, 5000], time: 1500, self: me, ents: [], drop: { x: 5000, y: 5000, r: 200 }, next: null, overlays: [(gg, v) => { placed = v.placed; }],
    ring: { share: [1, 1, 1, 1], label: lab('Santa lifts off 0:19') } });
  const frame = g.rec.rects.filter((r) => r[4] === '#12202b' && r[2] === 62 && r[3] === 5)[0]; // the bar's ink frame: 60 + 2 by 3 + 2
  assert.ok(frame, 'the share bar drawn');
  const l = placed[2];
  assert.ok(l.y >= frame[1] + frame[3], `placed bottom ${l.y} covers the bar frame to ${frame[1] + frame[3]}`);
});

test("draw: at round end the announcer's box (from the layout pass) wins: the ring arrow's label moves off it", () => {
  const banner = { x: 213, y: 75, w: 300, h: 40 }; // the win announcer over the top middle
  for (const dy of [-1, 1]) for (const dx of [-0.3, 0, 0.3]) {
    const { placed } = arrows({ w: 427, h: 267, time: 1000, drop: { x: 5000 + 1000 * dx, y: 5000 + 1000 * dy, r: 200 }, goal: 'ring', labels: { ring: lab("Santa's ring: 35 s") }, layout: () => [banner] });
    const l = placed.at(-1);
    assert.ok(apartB(l, banner), `(${dx}, ${dy}): ${JSON.stringify(l)}`);
  }
});

test('draw: a name gives way to a world label placed over it; the next rooftop label keeps a pixel off the label before it', () => {
  const me = p(1, 5000, 5000, 0), next = { x: 5000, y: 5100, r: 200 }, k = 3.2 * (267 / 1080);
  const under = p(7, 5000, 5100 + 14 / k, 2); // its name right where the next rooftop label sits
  const g = pixelStub(true);
  let placed = null;
  draw(g, { w: 427, h: 267, cam: [5000, 5000], time: 1000, self: me, ents: [under], drop: { x: 9000, y: 9000, r: 200 }, next, overlays: [(gg, v) => { placed = v.placed; }], makeCanvas: mk });
  const t = nextLabel({ x: 9000, y: 9000 }, next);
  assert.ok(drew(g.rec.rects, t, 1, '#3d5163') >= 0, 'the next rooftop label drawn');
  assert.equal(drew(g.rec.rects, 'p7', 1), -1, 'the name under it gives way');
  const free = pixelStub(true);
  draw(free, { w: 427, h: 267, cam: [5000, 5000], time: 1000, self: me, ents: [under], drop: { x: 9000, y: 9000, r: 200 }, next: null, overlays: [], makeCanvas: mk });
  assert.ok(drew(free.rec.rects, 'p7', 1) >= 0, 'with nothing over it the name shows');
  const hint = placed.at(-1), nw = measure(t, 1) + 2, plate = g.rec.rects.find((r) => r[4] === '#f4f8fb' && r[2] === nw);
  assert.ok(plate && hint.w === nw + 2, `its placed box ${JSON.stringify(hint)} and plate ${plate}`);
  assert.ok(Math.abs(plate[0] - (hint.x - hint.w / 2) - 1) <= 0.5 && hint.y - (plate[1] + plate[3]) === 1 && plate[1] - (hint.y - hint.h) === 1, 'a pixel of gap round the plate: no label sits flush on it');
});

test('draw: a tall prop half under a HUD plate is left out, so its stub never reads as a stray mark', () => {
  const q = propsIn(0, 0, 10000, 10000).find((o) => o.kind === 'lamp'), me = p(1, q.x - 60, q.y, 0); // a lamp post 60 units right of you
  const k = 3.2 * (267 / 1080), X = 213.5 + 60 * k, Y = 133.5;
  const shown = (layout) => { const g = pixelStub(true); draw(g, { w: 427, h: 267, cam: [me.x, me.y], time: 1000, self: me, ents: [], drop: null, next: null, overlays: [], makeCanvas: mk, layout }); return g.rec.rects.length; };
  const plate = { x: X, y: Y - 6, w: 40, h: 10 }; // over the prop's top, its foot showing
  assert.ok(shown(() => [plate]) < shown(() => []), 'fewer rects with the prop left out');
});

test('draw: two names that would overprint: the later one gives way, so no garbled pair', () => {
  const me = p(1, 5000, 5000, 0), a = p(7, 5000, 4920, 2), b = { ...p(8, 5003, 4921, 3), name: 'p8x' };
  const g = pixelStub(true);
  draw(g, { w: 427, h: 267, cam: [5000, 5000], time: 1000, self: me, ents: [a, b], drop: null, next: null, overlays: [], makeCanvas: mk });
  assert.equal([drew(g.rec.rects, 'p7', 1), drew(g.rec.rects, 'p8x', 1)].filter((i) => i >= 0).length, 1);
  const apart2 = pixelStub(true);
  draw(apart2, { w: 427, h: 267, cam: [5000, 5000], time: 1000, self: me, ents: [a, { ...b, x: 5080 }], drop: null, next: null, overlays: [], makeCanvas: mk });
  assert.equal([drew(apart2.rec.rects, 'p7', 1), drew(apart2.rec.rects, 'p8x', 1)].filter((i) => i >= 0).length, 2, 'apart, both show');
});

test('placeLabel and settle with a gap: plates keep that far apart, so stacked labels never read as one block', () => {
  const placed = [{ x: 200, y: 50, w: 100, h: 10 }];
  assert.equal(placeLabel(placed, 200, 60, 100, 10, 10), 60, 'flush under it: clear with no gap');
  placed.pop();
  assert.equal(placeLabel(placed, 200, 60, 100, 10, 10, 2), 70, 'a 2-px gap: one step further');
  assert.deepEqual(settle([{ x: 200, y: 50, w: 400, h: 50 }], 200, 30, 100, 10, 10, 400, 300, 3), [200, 70], 'stepped down past the band and its gap');
  const band = [{ x: 200, y: 300, w: 400, h: 270 }]; // all but the top 30 px taken
  const at = settle(band, 200, 120, 100, 10, 10, 400, 300, 4);
  assert.ok(at && at[1] <= 30 - 4, `the free strip, 4 px off the band: ${at}`);
});

test('draw: your box for world labels reaches the foot of your ring, and a lift-off label with no room over its ring asks the layout for a fixed spot and sits there', () => {
  const me = p(1, 5000, 5000, 0);
  let asked = null, seen = null;
  const g = stubContext(true, true), text = 'Santa lifts off 0:42';
  const layout = (v) => { asked = v.lift; const c = []; if (v.lift) { c.lift = { x: 200, y: 60, w: v.lift.w, h: v.lift.h }; c.push(c.lift); } return c; };
  draw(g, { w: 427, h: 267, cam: [me.x, me.y], time: 1000, self: me, ents: [], drop: { x: 5000, y: 5000, r: 200 }, next: null, layout, overlays: [(gg, v) => { seen = v; }], ring: { share: [1, 1, 1, 1], label: lab(text) } });
  const k = 3.2 * (267 / 1080);
  assert.ok(seen.you.y2 >= 133.5 + 8 * k * 1.55, `to the ring's foot: ${seen.you.y2}`);
  assert.ok(asked && asked.w > measure(text, 1) && asked.h > 9, 'you stand in the ring: its top is off screen, so it asks');
  const [x, y] = g.rec.at[g.rec.texts.indexOf(text)];
  assert.ok(Math.abs(x + measure(text, 1) / 2 - 200) <= 1 && y >= 60 - asked.h && y < 60, `drawn in the kept spot: ${x}, ${y}`);
  asked = 'none';
  draw(stubContext(true, true), { w: 427, h: 267, cam: [me.x, me.y], time: 1000, self: me, ents: [], drop: { x: 5000, y: 5120, r: 200 }, next: null, layout, overlays: [], ring: { share: [1, 1, 1, 1], label: lab(text) } });
  assert.equal(asked, null, 'room over the ring: no spot asked for');
});
