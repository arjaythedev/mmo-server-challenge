// Demo Day: a party over the hotspot that fades out and pops in again when the hotspot jumps.
// Depends only on the hotspot position, so it is the same for everyone. The party (balloons, bunting, confetti, title) is
// added at the hotspot, snapped to a venue plaza when it is on one; nothing in the city is hidden, so walls match the server.
import { CELL, CELL_PX } from './cityplan.js';

export const FEST_R = 12;                 // radius in cells (12 x 25 = 300 world units): traffic keeps clear of it
const VENUE_BALLOONS = [[-3 * 16, 3 * 16, 1], [3 * 16, 3 * 16, 2], [-3 * 16, -2 * 16, 3], [3 * 16, -2 * 16, 4]];
const SPARKLE_SPOTS = [
  [-39, -46], [39, -46], [-22, -9], [20, -3], [-12, 14], [16, 15],
  ...VENUE_BALLOONS.map(([x, y]) => [x + Math.sign(x) * 5 - 8, y - 29]),
];
/** A venue plaza already has its stage, rings and medallion: Demo Day only adds the party (balloons, bunting, confetti, a title). */
class VenueParty {
  constructor(scene, hx, hy) {
    this.scene = scene; this.hx = hx; this.hy = hy;
    const x = hx * CELL_PX + 8, y = hy * CELL_PX + 8;
    this.balloons = scene.add.graphics().setDepth(5e4 - 1); this.bunting = scene.add.graphics().setDepth(5e4);
    this.sparkles = scene.add.graphics().setDepth(5e4 + 1);
    this.confetti = scene.add.particles(x, y - 8, 'puff', {
      lifespan: 1800, speedX: { min: -45, max: 45 }, speedY: { min: -70, max: -30 }, gravityY: 60, quantity: 14, frequency: -1,
      tint: [0xe84537, 0xfdbe53, 0x009adc, 0x84c669, 0xff706d, 0xffffff], alpha: { start: 1, end: 0.3 }, rotate: { min: 0, max: 360 },
    }).setDepth(5e4 + 1);
    this.title = scene.add.bitmapText(x, y - 44, 'mini', 'DEMO DAY').setOrigin(0.5, 1).setTint(0xfdbe53).setDepth(5e4 + 2).setScale(0);
    scene.tweens.add({ targets: this.title, scale: 1, duration: 380, delay: 200, ease: 'Back.easeOut' });
    this.parts = [this.balloons, this.bunting, this.sparkles, this.confetti, this.title]; this.nextBurst = 0.8;
  }
  update(t, dt) {
    drawBalloons(this.balloons.clear(), this.hx, this.hy, VENUE_BALLOONS, t); drawBunting(this.bunting.clear(), this.hx, this.hy, t);
    this.title.y = this.hy * CELL_PX + 8 - 44 + Math.round(Math.sin(t * 2) * 1.5);
    drawSparkles(this.sparkles.clear(), this.title.x, this.hy * CELL_PX + 8, t);
    this.nextBurst -= dt; if (this.nextBurst <= 0) { this.confetti.explode(14); this.nextBurst = 2.5 + (t % 1.5); }
  }
  destroy(fade) {
    if (!fade) { for (const p of this.parts) p.destroy(); return; }
    this.scene.tweens.add({ targets: this.parts.filter(p => p.type !== 'ParticleEmitter'), alpha: 0, duration: 450, onComplete: () => { for (const p of this.parts) p.destroy(); } });
  }
}
function drawSparkles(g, x, y, t) {
  for (const [i, [dx, dy]] of SPARKLE_SPOTS.entries()) {
    const phase = (t + i * 0.73) % 2.4;
    if (phase >= 0.75) continue;
    const glow = Math.sin(Math.PI * phase / 0.75);
    const sx = x + dx, sy = y + dy - Math.round(phase * 3), arm = glow > 0.65 ? 2 : 1;
    g.fillStyle(0xfdbe53, glow).fillRect(sx - arm, sy, 2 * arm + 1, 1).fillRect(sx, sy - arm, 1, 2 * arm + 1);
    g.fillStyle(0xffffff, glow).fillRect(sx, sy, 1, 1);
  }
}
function drawBalloons(B0, hx, hy, spots, t) {                 // balloon bunches bobbing on their strings
  const hx0 = hx * CELL_PX, hy0 = hy * CELL_PX;
  for (const [bx, by, seed] of spots) {
    const x0 = hx0 + bx, y0 = hy0 + by;
    [0xe84537, 0xfdbe53, 0x009adc].forEach((c, n) => { const ox = (n - 1) * 4, oy = -20 - (n % 2) * 4 + Math.round(Math.sin(t * 1.7 + seed + n) * 1.5);
      B0.fillStyle(0x3f2631).fillRect(x0 + Math.round(ox / 2), y0 + oy + 3, 1, -oy - 3).fillEllipse(x0 + ox, y0 + oy, 7, 8);
      B0.fillStyle(c).fillEllipse(x0 + ox, y0 + oy, 5, 6); B0.fillStyle(0xffffff).fillRect(x0 + ox - 1, y0 + oy - 2, 1, 1); });
  }
}
function drawBunting(B, hx0, hy0, t) {                        // flags strung across the north side
  const hx = hx0 * CELL_PX, hy = hy0 * CELL_PX;
  for (const [ax, ay, bx, by] of [[-10, -8, -1, -11], [1, -11, 10, -8]]) {
    const x0 = hx + ax * 16, y0 = hy + ay * 16, x1 = hx + bx * 16, y1 = hy + by * 16, n = 18;
    for (let i = 0; i <= n; i++) { const q = i / n, x = Math.round(x0 + (x1 - x0) * q), y = Math.round(y0 + (y1 - y0) * q + Math.sin(q * Math.PI) * 8);
      B.fillStyle(0x3f2631, 0.6).fillRect(x, y, 1, 1);
      if (i % 2) { const c = [0xe84537, 0xfdbe53, 0x009adc, 0x84c669][i % 4 === 1 ? 0 : (i >> 1) % 4]; const w = Math.round(Math.sin(t * 3 + i) * 0.8);
        B.fillStyle(c).fillTriangle(x - 2, y + 1, x + 2, y + 1, x + w, y + 5); } }
  }
}

export class DemoDay {
  constructor(scene, renderer) { this.scene = scene; this.renderer = renderer; this.cur = null; }
  /** Hotspot in world units (or null). Only the cell matters, so small jitters never rebuild the ground. */
  set(hot) {
    const hx = hot ? Math.floor(hot.x / CELL) : null, hy = hot ? Math.floor(hot.y / CELL) : null;
    if (this.cur && this.cur.kx === hx && this.cur.ky === hy) return;
    if (this.cur) this.cur.destroy(true);
    const venue = hot && (this.renderer.plan.venues || []).find(v => Math.hypot(v.core.x - hot.x, v.core.y - hot.y) <= v.core.r + CELL);
    const cx = venue ? Math.floor(venue.core.x / CELL) : hx, cy = venue ? Math.floor(venue.core.y / CELL) : hy;
    this.cur = hot ? Object.assign(new VenueParty(this.scene, cx, cy), { kx: hx, ky: hy }) : null;    // never hides walls the server keeps
    this.renderer.setHide(null);
  }
  update(t, dt) { if (this.cur) this.cur.update(t, dt); }
}
