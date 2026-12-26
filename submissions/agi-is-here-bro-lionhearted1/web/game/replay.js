// Own-player prediction that replays the moves the server hasn't caught up with yet.
//
// TICK_END says where the server had us after it applied MOVE `seq`. That position is about one round trip old:
// the server keeps walking in the old direction until our newer MOVEs reach it. So the place to draw ourselves
// is that position plus the walking we did in the last round trip, using the direction we were actually sending
// at each moment. On a turn this keeps the old axis exactly where we turned, instead of pulling the sprite back
// toward the server's stale position (which is what made it slide back the way it came, and face that way).
//
// The replay uses the existing MOVE and TICK_END messages. The server's position stays authoritative.

const unit = (dx, dy) => { const l = Math.hypot(dx, dy); return l > 1e-6 && Number.isFinite(l) ? [dx / l, dy / l] : [0, 0]; };

export class Replay {
  constructor({ speed, world, tickMs = 50, maxLead = 0.4, snap = 60, settle = 8 }) {
    Object.assign(this, { speed, world, tickMs, maxLead, snap, settle });
    this.log = [];            // [{ seq, dx, dy, at }] every MOVE sent, oldest first
    this.server = null;       // { seq, tick, x, y, from } last TICK_END, and the client time its position corresponds to
    this.arrivals = [];       // recent (client time - tick * TICK_MS): their minimum is a jitter-free clock for ticks
  }

  reset() { this.log = []; this.server = null; this.arrivals = []; }

  /** a MOVE we just sent */
  sent(seq, dx, dy, at) {
    const [ux, uy] = unit(dx, dy);
    this.log.push({ seq, dx: ux, dy: uy, at });
    if (this.log.length > 256) this.log.splice(0, this.log.length - 256);
  }

  /** a TICK_END for `tick`: server position (x, y) after applying our MOVE `seq`; rtt is the smoothed MOVE-to-ack
   *  round trip (ms), which includes waiting for the next tick: half a tick on average, taken off below */
  ack(seq, x, y, now, rtt, tick) {
    // when this tick would have arrived without network jitter: the earliest arrival seen lately, shifted to this
    // tick; never more than 60 ms before it really came, so a server that stalls or slows can't push the lead far
    const prev = this.server;
    if (prev && ((tick - prev.tick) | 0) <= 0) return;
    const A = this.arrivals; A.push(now - tick * this.tickMs); if (A.length > 10) A.shift();
    const at = Math.min(now, Math.max(now - 60, tick * this.tickMs + Math.min(...A)));
    const i = this.log.findIndex(m => m.seq === seq), acked = this.log[i], next = this.log[i + 1];
    // inputs before the acked MOVE are already in (x, y): keep the acked one as the direction in force, drop older ones
    if (i > 0) this.log.splice(0, i);
    // the client time the server's position reflects: one round trip ago, but never before the acked MOVE was
    // sent (it is applied) and never after the next one was sent (that one isn't)
    let from = at - Math.min(this.maxLead * 1000, Math.max(0, (rtt || 0) - this.tickMs / 2));
    if (acked) from = Math.max(from, acked.at);
    if (next) from = Math.min(from, next.at);
    // walled in: the server held still on a direction it already had last tick, so don't lead into the wall
    const dir = acked ? [acked.dx, acked.dy] : [0, 0];
    if (prev && acked && prev.seq === seq && prev.x === x && prev.y === y && (dir[0] || dir[1])) from = next ? next.at : Infinity;
    this.server = { seq, tick, x, y, from: Math.min(from, now) };
  }

  // Use the same lead limit for extrapolating through missing updates.
  horizon() { return this.server.from + this.maxLead * 1000; }

  /** where we should be at client time `now`: the server's position plus every move since `from`, replayed */
  target(now) {
    const s = this.server;
    if (!s) return null;
    now = Math.min(now, this.horizon());
    let x = s.x, y = s.y;
    const L = this.log;
    for (let k = 0; k < L.length; k++) {
      const a = Math.max(s.from, L[k].at), b = Math.min(now, k + 1 < L.length ? L[k + 1].at : now);
      if (b > a) { const d = (b - a) / 1000 * this.speed; x += L[k].dx * d; y += L[k].dy * d; }
    }
    return { x: Math.min(this.world, Math.max(0, x)), y: Math.min(this.world, Math.max(0, y)) };
  }

  /** move the drawn position (me.rx, me.ry) one frame: walk with the keys, ease out any error */
  step(me, dt, now, dx, dy) {
    if (!dx && !dy) {
      const s = this.server;
      if (!s) return;
      const gap = Math.hypot(s.x - me.rx, s.y - me.ry);
      if (!this.log.length || gap > this.snap) { me.rx = s.x; me.ry = s.y; return; }
      if (this.log.at(-1).seq !== s.seq) return;
      // Keep the release position through normal tick and jitter error. Correct a larger mismatch in one frame.
      const stopTolerance = 2 * this.speed * this.tickMs / 1000;
      if (gap > stopTolerance) { me.rx = s.x; me.ry = s.y; }
      return;
    }
    const t = this.target(now);
    if (!t) return;
    if (Math.abs(t.x - me.rx) > this.snap || Math.abs(t.y - me.ry) > this.snap) { me.rx = t.x; me.ry = t.y; return; }
    const [ux, uy] = unit(dx, dy);
    const walkTime = Math.max(0, Math.min(dt, (this.horizon() - now) / 1000 + dt));
    me.rx += ux * this.speed * walkTime; me.ry += uy * this.speed * walkTime;
    const k = 1 - Math.exp(-dt * this.settle);
    me.rx += (t.x - me.rx) * k; me.ry += (t.y - me.ry) * k;
    me.rx = Math.min(this.world, Math.max(0, me.rx)); me.ry = Math.min(this.world, Math.max(0, me.ry));
  }
}
