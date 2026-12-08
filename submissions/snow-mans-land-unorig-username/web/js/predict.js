// Own-player prediction, bit-exact with crates/common/src/core.rs: every f32 operation is rounded
// with Math.fround in the same order as the Rust.
const f = Math.fround;
const STEP = f(100 / 20); // world.speed / tick_hz
const SIZE = f(10000);
const EPS = f(1e-6);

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
    this.t = tick; // the last tick simulated
    this.dir = [0, 0];
    this.log = []; // {t, ux, uy} for each simulated tick, oldest first
  }
  // Raw (dx, dy) as sent in MOVE; the direction holds until the next move.
  move(seq, dx, dy) { this.seq = seq; this.dir = unitDir(dx, dy); }
  tick() {
    const [ux, uy] = this.dir;
    this.t++;
    [this.x, this.y] = stepPos(this.x, this.y, ux, uy);
    this.log.push({ t: this.t, ux, uy });
    if (this.log.length > KEEP) this.log.shift();
  }
  // TICK_END {tick, x, y}: adopt the server position after tick T, then replay the ticks since T with
  // the directions we used. A MOVE the server had not read by T is replayed too: it sits in those ticks.
  reconcile({ tick, x, y }) {
    this.x = f(x); this.y = f(y);
    this.log = this.log.filter((e) => e.t > tick);
    for (const { ux, uy } of this.log) [this.x, this.y] = stepPos(this.x, this.y, ux, uy);
  }
}
