// The Supply Drop's position from the hotspot seed: splitmix64 and the path in CORE.md on the shipped terrain.txt
// (dev/gen_terrain.py), where the drop only lands on nine 7 x 7-cell rooftop pads; a draw off them is drawn again.
// shortcut: the pads are hard-coded (web/test/terrain.test.mjs checks them against terrain.txt); load the map if it ever varies.
const MASK = (1n << 64n) - 1n;
const MARGIN = 500, SIZE = 10000, JUMP = 3000, TRIES = 1000, CELL = 25, GRID = 400;
const LO = MARGIN, HI = SIZE - MARGIN;
// The rooftops: ROOF_SIZE cells from each of ROOF_CELLS on either axis, so x (and y) in [1925, 2100), [4925, 5100) and [7925, 8100).
export const ROOF_CELLS = [77, 197, 317], ROOF_SIZE = 7;
export const ROOFTOPS = ROOF_CELLS.flatMap((r) => ROOF_CELLS.map((c) => ({ x: c * CELL, y: r * CELL, w: ROOF_SIZE * CELL })));
const PAD = ROOF_CELLS.flatMap((p) => Array.from({ length: ROOF_SIZE }, (_, i) => p + i));
const cellOf = (v) => Math.min(Math.max(Math.floor(v / CELL), 0), GRID - 1);
const onPad = (p) => PAD.includes(cellOf(p.x)) && PAD.includes(cellOf(p.y));

// After TRIES misses (map.rs snap_hotspot): the centre of the nearest pad cell, ties to the lower r * 400 + c.
function snap({ x, y }) {
  let best = null, bd = Infinity;
  for (const r of PAD) for (const c of PAD) {
    const cx = (c + 0.5) * CELL, cy = (r + 0.5) * CELL, d = Math.sqrt((cx - x) * (cx - x) + (cy - y) * (cy - y));
    if (d < bd) [bd, best] = [d, { x: cx, y: cy }];
  }
  return best;
}

// Fold v back into [LO, HI] (core.rs reflect: rem_euclid over twice the span).
function reflect(v) {
  const span = HI - LO, m = 2 * span;
  let t = (((v - LO) % m) + m) % m;
  if (t > span) t = m - t;
  return LO + t;
}

export class HotspotForecast {
  constructor(seed) {
    this.state = BigInt(seed) & MASK;
    this.path = [];
  }
  f64() {
    this.state = (this.state + 0x9e3779b97f4a7c15n) & MASK;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK;
    z ^= z >> 31n;
    return Number(z >> 11n) * (1 / 2 ** 53);
  }
  at(period) {
    while (this.path.length <= period) {
      const prev = this.path[this.path.length - 1];
      const draw = prev
        ? () => { const a = 2 * Math.PI * this.f64(); return { x: reflect(prev.x + Math.cos(a) * JUMP), y: reflect(prev.y + Math.sin(a) * JUMP) }; }
        : () => { const u = this.f64(), v = this.f64(); return { x: MARGIN + (SIZE - 2 * MARGIN) * u, y: MARGIN + (SIZE - 2 * MARGIN) * v }; };
      let p = draw();
      for (let i = 1; i < TRIES && !onPad(p); i++) p = draw();
      this.path.push(onPad(p) ? p : snap(p));
    }
    return { ...this.path[period] };
  }
}
