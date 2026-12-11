// Own-player prediction, bit-exact with crates/common/src/core.rs: every f32 operation is rounded
// with Math.fround in the same order as the Rust.
//
// Driver contract (Task 13):
//  - construct Predictor(x, y, tick) from WELCOME;
//  - call move(seq, dx, dy) at the moment each MOVE is sent, with its seq (seqs start at 1) and the raw direction;
//  - call tick() once per 50 ms of local time;
//  - call reconcile(te) with each decoded TICK_END ({tick, lastMoveSeq, x, y});
//  - read position() ([x, y]) each frame to draw the own player.
// Ticks reconcile() had to add because the clock fell behind the server (tab hidden, stall) are returned: the driver
// must treat them as already elapsed (lastTickAt += n * 50 ms), or its catch-up ticks them a second time and the
// lead over the server grows by the length of the stall, for good.
// creditTicks(lastTickAt, n, now) is that re-anchor: lastTickAt + n ticks, but never later than now - 1 tick, so a
// tick is always due at the next frame (MOVE is only sent from the tick loop; at lead 0 each TICK_END would
// otherwise eat the tick that falls due just before it) and the anchor never lands in the future.
// The local tick clock is a lead over the server: local tick n should be the tick in which the server applies
// what we did at local tick n. reconcile() learns that lead from the first TICK_END that acks a seq (see there).
// Smoothing of visible corrections (~100 ms, spec 7.2) belongs to the render layer; position() is the raw prediction.
const f = Math.fround;
const STEP = f(100 / 20); // world.speed / tick_hz
const SIZE = f(10000);
const EPS = f(1e-6);

export const creditTicks = (last, n, now) => (n > 0 ? Math.min(last + n * 50, now - 50) : last);

export function unitDir(dx, dy) {
  dx = f(dx); dy = f(dy);
  const len = f(Math.sqrt(f(f(dx * dx) + f(dy * dy))));
  return len > EPS && Number.isFinite(len) ? [f(dx / len), f(dy / len)] : [0, 0];
}

// x + dx*s clamped to [0, size]; the if-chain (not Math.min/max) keeps -0 like Rust's f32::clamp.
const clamp = (v) => (v < 0 ? 0 : v > SIZE ? SIZE : v);
export function stepPos(x, y, ux, uy) {
  return [clamp(f(f(x) + f(f(ux) * STEP))), clamp(f(f(y) + f(f(uy) * STEP)))];
}

const KEEP = 512; // ticks of history

export class Predictor {
  // (x, y) and tick come from WELCOME.
  constructor(x = 0, y = 0, tick = 0) {
    this.x = f(x); this.y = f(y);
    this.t = tick; // the last local tick simulated
    this.dir = [0, 0];
    this.log = []; // {t, ux, uy} for each local tick, oldest first
    this.pending = new Map(); // unacked seq -> the local tick in which it first takes effect
    this.acked = -1; // highest lastMoveSeq seen
  }
  position() { return [this.x, this.y]; }
  // Raw (dx, dy) as sent in MOVE; the direction holds until the next move.
  move(seq, dx, dy) {
    this.dir = unitDir(dx, dy);
    this.pending.set(seq, this.t + 1);
  }
  tick() {
    const [ux, uy] = this.dir;
    this.t++;
    [this.x, this.y] = stepPos(this.x, this.y, ux, uy);
    this.log.push({ t: this.t, ux, uy });
    if (this.log.length > KEEP) this.log.shift();
  }
  // Move the local clock forward by n ticks without simulating (reconcile re-derives the position),
  // keeping the log and the pending moves' ticks on the new clock.
  advance(n) {
    if (n <= 0) return;
    const [ux, uy] = this.dir, base = this.t;
    this.t += n;
    for (let i = Math.max(1, n - KEEP + 1); i <= n; i++) this.log.push({ t: base + i, ux, uy });
    this.log = this.log.slice(-KEEP);
    for (const [s, at] of this.pending) this.pending.set(s, at + n);
  }
  // TICK_END {tick: T, lastMoveSeq, x, y}. The first TICK_END showing seq s is the tick the server applied
  // it: if that is later than the local tick s first took effect, the clock is behind by the difference, so
  // advance it. The clock is also never left behind T. Then adopt the server position after tick T and
  // replay the ticks after T with the directions logged for them (this covers MOVEs still unacked at T).
  reconcile({ tick, lastMoveSeq, x, y }) {
    if (lastMoveSeq > this.acked) {
      const at = this.pending.get(lastMoveSeq);
      if (at !== undefined) this.advance(tick - at); // negative (clock ahead) is left alone
      for (const s of this.pending.keys()) if (s <= lastMoveSeq) this.pending.delete(s);
      this.acked = lastMoveSeq;
    }
    const behind = Math.max(0, tick - this.t);
    this.advance(behind);
    this.x = f(x); this.y = f(y);
    this.log = this.log.filter((e) => e.t > tick);
    for (const { ux, uy } of this.log) [this.x, this.y] = stepPos(this.x, this.y, ux, uy);
    return behind;
  }
}
