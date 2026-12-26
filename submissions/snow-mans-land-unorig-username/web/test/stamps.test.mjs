import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STAMPS, fresh, load, save, merge, earn, roundEnd, shelfHtml, browserStore } from '../js/stamps.js';

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
const S = { territory: [0, 0, 0, 0], win: null, rank: 0, points: 0 };

test('stamps: each first unlocks once, and lifetime totals keep counting', () => {
  const st = fresh();
  assert.deepEqual(earn(st, { kind: 'topple' }), ['topple']);
  assert.deepEqual(earn(st, { kind: 'topple' }), []);
  assert.deepEqual(earn(st, { kind: 'suit' }), ['suit']);
  assert.deepEqual(earn(st, { kind: 'deliver', round: 600 }), ['deliver']);
  assert.equal(st.topples, 2);
  assert.equal(st.delivered, 1);
});

test('stamps: 10 deliveries in one round, counted afresh each round', () => {
  const st = fresh();
  for (let i = 0; i < 9; i++) earn(st, { kind: 'deliver', round: 600 });
  assert.deepEqual(earn(st, { kind: 'deliver', round: 6600 }), [], 'a new round starts the count again');
  for (let i = 0; i < 8; i++) assert.deepEqual(earn(st, { kind: 'deliver', round: 6600 }), []);
  assert.deepEqual(earn(st, { kind: 'deliver', round: 6600 }), ['ten']);
  assert.equal(st.delivered, 19);
});

test('stamps: a round end counts once: MVP on rank 1 with points, a win stamp per path, the best round', () => {
  const st = fresh();
  assert.deepEqual(earn(st, { kind: 'end', round: 600, rank: 1, points: 812, path: 2 }), ['mvp', 'win2']);
  assert.deepEqual(earn(st, { kind: 'end', round: 600, rank: 1, points: 812, path: 2 }), [], 'the truce repeats its SCORES');
  assert.deepEqual(earn(st, { kind: 'end', round: 6600, rank: 3, points: 90, path: 3 }), ['win3']);
  assert.deepEqual(earn(st, { kind: 'end', round: 12600, rank: 1, points: 0, path: null }), [], 'rank 1 on 0 points is no MVP');
  assert.deepEqual([st.rounds, st.wins, st.mvps, st.best], [3, 2, 1, 812]);
});

test('roundEnd: only in the truce, with your team\'s win path from the win byte or Snow Day\'s leader', () => {
  const h = { start: 600, end: 6600, win: null };
  assert.equal(roundEnd({ ...S, tick: 6000 }, h, 1), null, 'not yet the truce');
  assert.equal(roundEnd({ ...S, tick: 500 }, h, 1), null, 'a late one from before the round');
  assert.deepEqual(roundEnd({ ...S, tick: 6420, rank: 1, points: 50, win: { team: 1, path: 0 } }, h, 1), { kind: 'end', round: 600, rank: 1, points: 50, path: 0 });
  assert.equal(roundEnd({ ...S, tick: 6420, win: { team: 2, path: 0 } }, h, 1).path, null, 'another team won');
  assert.equal(roundEnd({ ...S, tick: 6420, territory: [1, 9, 3, 0] }, h, 1).path, 3, 'Snow Day to the territory leader');
  assert.equal(roundEnd({ ...S, tick: 6420, territory: [9, 9, 3, 0] }, h, 1).path, null, 'a tie wins nothing');
});

test('storage: round trip, name and team kept, bad or missing storage never throws', () => {
  const s = mem(), st = fresh();
  earn(st, { kind: 'topple' });
  st.name = 'Lee88'; st.team = 2;
  save(s, st);
  const back = load(s);
  assert.deepEqual([back.got.topple, back.topples, back.name, back.team], [1, 1, 'Lee88', 2]);
  assert.deepEqual(load(null), fresh(), 'node: no localStorage');
  assert.equal(browserStore(), null, 'node has none');
  assert.deepEqual(load({ getItem: () => '{oops' }), fresh(), 'corrupt JSON');
  assert.deepEqual(load({ getItem: () => { throw new Error('SecurityError'); } }), fresh(), 'blocked');
  const odd = load({ getItem: () => '{"got":"x","topples":"a","team":9,"name":5}' });
  assert.deepEqual([odd.got, odd.topples, odd.team, odd.name], [{}, 0, null, ''], 'junk fields fall back');
  earn(odd, { kind: 'topple' });
  save({ setItem: () => { throw new Error('QuotaExceededError'); } }, st); // full: keeps nothing, no throw
  save(null, st);
});

test('shelf: one globe per stamp, earned ones marked, totals line', () => {
  const st = fresh();
  earn(st, { kind: 'topple' });
  const html = shelfHtml(st);
  assert.equal((html.match(/class="globe/g) || []).length, STAMPS.length);
  assert.equal((html.match(/class="globe got"/g) || []).length, 1);
  assert.match(html, /1\/9 snow globes/);
  assert.match(html, /1 topple\b/);
});

test('roundEnd skips the warm-up and a join in the truce', () => {
  const S = { tick: 6420, rank: 1, points: 50, win: { team: 1, path: 0 } };
  assert.equal(roundEnd({ ...S, tick: 450 }, { start: 0, end: 600, win: null, joinTick: -Infinity }, 1), null, 'the warm-up');
  assert.equal(roundEnd(S, { start: 600, end: 6600, win: null, joinTick: 6450 }, 1), null, 'joined in the truce');
  assert.notEqual(roundEnd(S, { start: 600, end: 6600, win: null, joinTick: 6300 }, 1), null, 'joined before the truce');
});

test('merge keeps another tab\'s globes and larger counts', () => {
  const a = fresh(), b = fresh();
  earn(a, { kind: 'topple' }); earn(b, { kind: 'suit' }); b.delivered = 4;
  merge(a, b);
  assert.deepEqual([a.got.topple, a.got.suit, a.topples, a.delivered], [1, 1, 1, 4]);
});
