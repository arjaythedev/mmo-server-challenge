// Cheap idle effects (ART_GUIDE.md section 5). Everything is derived from (position, time): same for everyone, nothing on the wire.
export function hash2(x, y, seed = 0) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177); return (h ^ (h >>> 16)) >>> 0;
}
export const rand01 = (x, y, seed = 0) => hash2(x, y, seed) / 4294967296;
export const bob = (t, seed = 0) => Math.round(Math.sin(t * 2.4 + seed));
export const swayDx = (t, x, y) => Math.round(Math.sin(t * 1.3 + rand01(x, y, 3) * 6.28));
export function flicker(t, seed = 0) { const s = Math.sin(t * 17 + seed) * Math.sin(t * 5.3 + seed * 2); return s > 0.85 ? 0.4 : 1; }

/** Window lights for one building: each window flips on/off on its own slow schedule. Redraws only when a window changes. */
export class WindowLights {
  constructor(scene, x, y, wins, seedX, seedY, depth) {
    this.g = scene.add.graphics({ x, y }).setDepth(depth); this.wins = wins; this.sx = seedX; this.sy = seedY; this.mask = -1;
  }
  update(t) {
    let mask = 0;
    this.wins.forEach((_, i) => {
      const period = 20 + rand01(this.sx, this.sy, i + 1) * 40, ph = rand01(this.sx, this.sy, i + 9) * period;
      if (((t + ph) % period) / period < 0.45 + 0.3 * rand01(this.sx, this.sy, i + 5)) mask |= 1 << i;
    });
    if (mask === this.mask) return; this.mask = mask; this.g.clear();
    this.wins.forEach(([x, y, w, h], i) => {
      if (!(mask >> i & 1)) return;
      this.g.fillStyle(0xffd86b, 0.9).fillRect(x, y, w, h); this.g.fillStyle(0xfbf5e6, 1).fillRect(x, y, 2, 1);
    });
  }
  destroy() { this.g.destroy(); }
}
/** Chimney / café steam: soft pixels rising and fading. Returns the emitter (destroy it with its owner). */
export function addSteam(scene, x, y, depth, color = 0xd8d4e0) {
  return scene.add.particles(x, y, 'puff', {
    lifespan: 2800, frequency: 700, quantity: 1, speedY: { min: -9, max: -5 }, speedX: { min: -2, max: 4 },
    alpha: { start: 0.8, end: 0 }, scale: { start: 1, end: 2 }, tint: color,
  }).setDepth(depth);
}
