import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Reconnect, STALL_MS, DEAD_MS } from '../js/reconnect.js';

// Runs tries that each fail at once; returns the start time of every try, measured from the drop at 0.
function schedule(rc) {
  const starts = [];
  let now = 0, wait;
  while ((wait = rc.closed(now)) !== null) {
    now += wait;
    starts.push(now);
    rc.opened(now);
  }
  return starts;
}

test('reconnect: 1 s, 2 s, 4 s, then every 10 s, giving up after 2 minutes', () => {
  const rc = new Reconnect();
  rc.opened(0);
  rc.welcomed(0);
  const starts = schedule(rc);
  assert.deepEqual(starts.slice(0, 5), [1000, 3000, 7000, 17000, 27000]);
  assert.equal(starts.at(-1), 117000, 'the last try starts within 2 minutes');
  assert.ok(rc.gaveUp);
  assert.deepEqual(rc.status(200000), { banner: "Couldn't reconnect. Reload the page to play again.", drop: false });
});

test('reconnect: a WELCOME ends the drop and resets the schedule', () => {
  const rc = new Reconnect();
  rc.opened(0);
  assert.equal(rc.welcomed(10), false, 'the first join is not a reconnect');
  assert.equal(rc.closed(5000), 1000);
  assert.equal(rc.status(5500).banner, 'Reconnecting...');
  rc.opened(6000);
  assert.equal(rc.closed(6100), 2000, 'a try that fails waits longer');
  rc.opened(8100);
  assert.equal(rc.welcomed(8200), true);
  assert.deepEqual(rc.status(8300), { banner: '', drop: false });
  assert.equal(rc.closed(50000), 1000, 'a later drop starts over');
});

test('reconnect: silence shows after 3 s and drops the socket after 10 s', () => {
  const rc = new Reconnect();
  rc.opened(0);
  rc.welcomed(0);
  rc.heard = 1000; // a TICK_END
  assert.deepEqual(rc.status(1000 + STALL_MS), { banner: '', drop: false });
  assert.deepEqual(rc.status(1001 + STALL_MS), { banner: 'No word from the server for 3 s. Waiting...', drop: false });
  assert.equal(rc.status(1000 + DEAD_MS).drop, false);
  assert.equal(rc.status(1001 + DEAD_MS).drop, true);
  // once closed, the stale socket is not dropped again while the next try waits
  assert.equal(rc.closed(1001 + DEAD_MS), 1000);
  assert.deepEqual(rc.status(1500 + DEAD_MS), { banner: 'Reconnecting...', drop: false });
  // a try that never gets its WELCOME is dropped 10 s after it opened
  rc.opened(20000);
  assert.equal(rc.status(20000 + DEAD_MS).drop, false);
  assert.equal(rc.status(20001 + DEAD_MS).drop, true);
});
