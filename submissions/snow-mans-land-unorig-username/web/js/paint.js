// The paint map: 400 x 400 cells of 25 units, stored values 0 = snow, 1..4 = team + 1 (ext.rs).
// Sources: own and observed footprints, splats at the throw flag, PAINT_WINDOW and MINIMAP (both stamped with a
// server tick). About 2 s of local ops are kept and replayed after each window/minimap, so paint never rolls back.
import { TEAMS } from './ui.js';

export const N = 400, CELL = 25;
const KEEP_TICKS = 40, FILL_STEP = 12, MAX_GAP = 300; // units between interpolated footprints, longest line to fill
const MINI_FRESH = 100; // ticks: a cell seen more recently than this keeps its exact value over a minimap's majority

const rgba = TEAMS.map((t) => {
  const n = parseInt(t.color.slice(1), 16);
  return (0xd9 << 24) | ((n & 255) << 16) | (((n >> 8) & 255) << 8) | (n >> 16); // little-endian ABGR
});

export class PaintCanvas {
  // ctx: 2D context of a 400 x 400 canvas, or null (tests): then nothing is drawn, the cells still update.
  constructor(ctx = null) {
    this.ctx = ctx;
    this.cells = new Uint8Array(N * N);
    this.seen = new Uint32Array(N * N); // tick of the last exact information for each cell
    this.ops = []; // {t, x, y, r, v}: r < 0 is a footprint, else a splat of r cells
    this.top = 0;
    this.dirty = null; // [x0, y0, x1, y1] in cells, inclusive
  }
  get(cx, cy) { return this.cells[cy * N + cx]; }
  _put(i, v) {
    if (this.cells[i] === v) return false;
    this.cells[i] = v;
    const x = i % N, y = (i / N) | 0, d = this.dirty;
    if (!d) this.dirty = [x, y, x, y];
    else { if (x < d[0]) d[0] = x; if (y < d[1]) d[1] = y; if (x > d[2]) d[2] = x; if (y > d[3]) d[3] = y; }
    return true;
  }
  _apply(o) {
    if (o.r < 0) return this._put(Math.min(N - 1, Math.max(0, (o.y / CELL) | 0)) * N + Math.min(N - 1, Math.max(0, (o.x / CELL) | 0)), o.v);
    const r = o.r * CELL, lo = (u) => Math.min(N - 1, Math.max(0, Math.floor(u / CELL)));
    for (let cy = lo(o.y - r); cy <= lo(o.y + r); cy++) {
      for (let cx = lo(o.x - r); cx <= lo(o.x + r); cx++) {
        const dx = (cx + 0.5) * CELL - o.x, dy = (cy + 0.5) * CELL - o.y;
        if (dx * dx + dy * dy <= r * r) this._put(cy * N + cx, o.v);
      }
    }
    return true;
  }
  _op(o) {
    this.top = Math.max(this.top, o.t);
    const i = Math.min(N - 1, Math.max(0, (o.y / CELL) | 0)) * N + Math.min(N - 1, Math.max(0, (o.x / CELL) | 0));
    if (o.r < 0) this.seen[i] = Math.max(this.seen[i], o.t);
    // a footprint on a cell that already has the colour changes nothing, so it needs no replay (snowmen would flood the log)
    if (this._apply(o) || o.r >= 0) this.ops.push(o);
  }
  // from: [x, y] of the previous sample of the same player; the cells between the samples are filled too.
  footprint(x, y, team, tick, from = null) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const v = (team & 3) + 1;
    if (from && Math.hypot(x - from[0], y - from[1]) < MAX_GAP) {
      const n = Math.floor(Math.hypot(x - from[0], y - from[1]) / FILL_STEP);
      for (let k = 1; k <= n; k++) this._op({ t: tick, x: from[0] + ((x - from[0]) * k) / (n + 1), y: from[1] + ((y - from[1]) * k) / (n + 1), r: -1, v });
    }
    this._op({ t: tick, x, y, r: -1, v });
  }
  splat(x, y, rCells, team, tick) {
    if (Number.isFinite(x) && Number.isFinite(y)) this._op({ t: tick, x, y, r: rCells, v: (team & 3) + 1 });
  }
  _replay(tick) {
    this.ops = this.ops.filter((o) => o.t >= this.top - KEEP_TICKS);
    for (const o of this.ops) if (o.t > tick) this._apply(o);
  }
  applyWindow(m) {
    this.top = Math.max(this.top, m.tick);
    for (let y = 0; y < m.h; y++) {
      for (let x = 0; x < m.w; x++) {
        const i = (m.cy + y) * N + m.cx + x;
        this._put(i, m.cells[y * m.w + x]);
        this.seen[i] = m.tick;
      }
    }
    this._replay(m.tick);
  }
  applyMinimap(m) {
    this.top = Math.max(this.top, m.tick);
    for (let i = 0; i < N * N; i++) {
      if (this.seen[i] + MINI_FRESH < m.tick) this._put(i, m.cells[(((i / N) | 0) >> 3) * 50 + ((i % N) >> 3)]);
    }
    this._replay(m.tick);
  }
  // Painted cells per team whose centre is inside the circle (the server's Zone::contains), for the ring share bar.
  ringShare(x, y, r) {
    const out = [0, 0, 0, 0], lo = (u) => Math.min(N - 1, Math.max(0, Math.floor(u / CELL)));
    for (let cy = lo(y - r); cy <= lo(y + r); cy++) {
      for (let cx = lo(x - r); cx <= lo(x + r); cx++) {
        const v = this.cells[cy * N + cx], dx = (cx + 0.5) * CELL - x, dy = (cy + 0.5) * CELL - y;
        if (v && dx * dx + dy * dy <= r * r) out[v - 1]++;
      }
    }
    return out;
  }
  wipe() {
    this.cells.fill(0); this.seen.fill(0); this.ops = []; this.top = 0;
    this.dirty = [0, 0, N - 1, N - 1];
  }
  // Pushes the changed rectangle to the canvas with one putImageData.
  flush() {
    const d = this.dirty;
    if (!d || !this.ctx) { this.dirty = null; return; }
    const w = d[2] - d[0] + 1, h = d[3] - d[1] + 1, img = this.ctx.createImageData(w, h), px = new Uint32Array(img.data.buffer);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = this.cells[(d[1] + y) * N + d[0] + x]; px[y * w + x] = v ? rgba[v - 1] : 0; }
    this.ctx.putImageData(img, d[0], d[1]);
    this.dirty = null;
  }
}
