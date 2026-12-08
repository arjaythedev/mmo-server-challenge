import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFrames, decode } from '../js/proto.js';
import { PaintCanvas } from '../js/paint.js';
import { clock, banner } from '../js/hud.js';

const fx = JSON.parse(readFileSync(new URL('./vectors.json', import.meta.url))).paint;
const parse = (bytes) => {
  const { frames } = readFrames(Uint8Array.from(bytes));
  assert.equal(frames.length, 1);
  return decode(frames[0].op, frames[0].view);
};

test('window_unpack_matches_rust_fixture', () => {
  for (const k of ['window', 'window_clamped']) {
    const m = parse(fx[k].frame);
    assert.equal(m.op, 0xa2);
    assert.deepEqual([m.tick, m.cx, m.cy, m.w, m.h], [fx[k].tick, fx[k].cx, fx[k].cy, 32, 24]);
    assert.deepEqual(Array.from(m.cells), fx[k].cells);
    const p = new PaintCanvas();
    p.applyWindow(m);
    for (let y = 0; y < 24; y++) for (let x = 0; x < 32; x++) assert.equal(p.get(m.cx + x, m.cy + y), fx[k].cells[y * 32 + x]);
  }
  assert.deepEqual([fx.window_clamped.cx, fx.window_clamped.cy], [368, 376]); // clamped inside the map
  assert.ok(fx.window.cells.some((v) => v > 0) && fx.window.cells.includes(0));
});

test('minimap_fills_regions_from_rust_fixture', () => {
  const m = parse(fx.minimap.frame);
  assert.deepEqual(Array.from(m.cells), fx.minimap.cells);
  assert.equal(fx.minimap.cells[1], 1); // the 32/32 tie went to the lowest value
  const p = new PaintCanvas();
  p.applyMinimap(m);
  for (const r of [0, 1, 2, 777, 2499]) assert.equal(p.get((r % 50) * 8 + 3, Math.floor(r / 50) * 8 + 5), fx.minimap.cells[r]);
});

test('replay_keeps_newer_local_ops', () => {
  const p = new PaintCanvas();
  p.footprint(25 * 10 + 5, 25 * 10 + 5, 2, 105); // local op newer than the window
  p.footprint(25 * 11 + 5, 25 * 10 + 5, 2, 90); // older: the window is authoritative for it
  p.applyWindow({ tick: 100, cx: 0, cy: 0, w: 32, h: 24, cells: new Uint8Array(32 * 24) });
  assert.equal(p.get(10, 10), 3, 'the newer op survives');
  assert.equal(p.get(11, 10), 0, 'the older op is overwritten by the window');
  p.splat(25 * 20, 25 * 5, 2, 1, 110);
  p.applyWindow({ tick: 100, cx: 0, cy: 0, w: 32, h: 24, cells: new Uint8Array(32 * 24) });
  assert.equal(p.get(20, 5), 2, 'a newer splat is replayed too');
});

test('wipe_clears_paint_and_ops', () => {
  const p = new PaintCanvas();
  p.footprint(30, 30, 1, 5);
  p.wipe();
  p.applyWindow({ tick: 1, cx: 0, cy: 0, w: 32, h: 24, cells: new Uint8Array(32 * 24) });
  assert.equal(p.get(1, 1), 0);
});

test('clock_and_banners_from_round_start_and_end', () => {
  assert.deepEqual(clock(0, 600), { left: 600, truce: false });
  assert.equal(clock(400, 600).truce, true);
  assert.deepEqual(clock(6399, 6600), { left: 201, truce: false });
  assert.deepEqual(clock(6400, 6600), { left: 200, truce: true }); // 4:50 into a full round
  assert.deepEqual(clock(3010, 3210), { left: 200, truce: true }, "a win at 3010 starts its celebration");
  const sc = (territory, win = null) => ({ territory, win });
  const h = { start: 600, end: 6600, s: sc([10, 20, 30, 5]), win: null, last: null, lastWin: null };
  assert.equal(banner(6399, h), null);
  assert.deepEqual(banner(6400, h), { kind: 'truce', team: 2, path: 3 }); // the frozen leader is shown too
  assert.deepEqual(banner(500, { start: 0, end: 600, s: null }), { kind: 'truce' }, 'no SCORES yet');
  const next = { start: 6600, end: 12_600, s: null, win: null, last: h.s, lastWin: null };
  assert.deepEqual(banner(6600, next), { kind: 'winner', team: 2, path: 3 });
  assert.equal(banner(6600 + 160, next), null);
  // warm-up with no scores, or a tie at the top: no winner banner
  assert.equal(banner(600, { ...next, start: 600, last: sc([0, 0, 0, 0]) }), null);
  assert.equal(banner(600, { ...next, start: 600, last: sc([7, 9, 9, 1]) }), null);
  assert.deepEqual(banner(6400, { ...h, s: sc([7, 9, 9, 1]) }), { kind: 'truce' }); // a tie: no team
  // an instant win beats the territory leader and names its player; a Snow Day WIN event fills in when the byte is missing
  const won = { start: 600, end: 3210, s: sc([10, 20, 30, 5], { team: 0, path: 1 }), win: { team: 0, path: 1, id: 7 }, last: null, lastWin: null };
  assert.deepEqual(banner(3011, won), { kind: 'truce', team: 0, path: 1, id: 7 });
  assert.deepEqual(banner(3210, { ...next, start: 3210, last: won.s, lastWin: won.win }), { kind: 'winner', team: 0, path: 1, id: 7 });
  assert.deepEqual(banner(6600, { ...next, last: null, lastWin: { team: 3, path: 3, id: 0 } }), { kind: 'winner', team: 3, path: 3 });
});

test('ringShare_counts_cells_inside', () => {
  const p = new PaintCanvas();
  [0, 0, 0, 1, 1].forEach((team, i) => p.footprint(5000 + i * 25, 5000, team, 1)); // inside the 200-unit circle
  // team 2 outside: two in the circle's bounding box (cell centres 212.9 units out), two far away
  for (const [x, y] of [[5200, 5000], [5000, 5200], [1000, 1000], [9990, 9990]]) p.footprint(x, y, 2, 1);
  assert.deepEqual(p.ringShare(5000, 5000, 200), [3, 2, 0, 0]);
  assert.deepEqual(p.ringShare(9990, 9990, 200), [0, 0, 1, 0], 'a ring at the map edge stays in bounds');
});
