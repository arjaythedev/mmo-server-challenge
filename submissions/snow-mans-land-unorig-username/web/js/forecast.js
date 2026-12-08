// The Supply Drop's position from the hotspot seed: splitmix64 and the path in CORE.md (open map).
const MASK = (1n << 64n) - 1n;
const MARGIN = 500, SIZE = 10000, JUMP = 3000;
const LO = MARGIN, HI = SIZE - MARGIN;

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
      if (!this.path.length) {
        const u = this.f64(), v = this.f64();
        this.path.push({ x: MARGIN + (SIZE - 2 * MARGIN) * u, y: MARGIN + (SIZE - 2 * MARGIN) * v });
      } else {
        const { x, y } = this.path[this.path.length - 1];
        const a = 2 * Math.PI * this.f64();
        this.path.push({ x: reflect(x + Math.cos(a) * JUMP), y: reflect(y + Math.sin(a) * JUMP) });
      }
    }
    return { ...this.path[period] };
  }
}
