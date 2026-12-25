import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from './store.js';

declare module './store.js' {
  interface GameState { counter: { n: number } }
}

test('a slice is put in place once, has one owner, and everyone reads the same object', () => {
  const store = new Store();
  store.init({ counter: { n: 0 } });
  assert.throws(() => store.init({ counter: { n: 1 } }));
  const mine = store.own('counter');
  assert.throws(() => store.own('counter'));
  mine.n = 3;
  assert.equal(store.state.counter.n, 3);
});

test('a slice nobody declared cannot be owned', () => {
  assert.throws(() => new Store().own('counter'));
});
