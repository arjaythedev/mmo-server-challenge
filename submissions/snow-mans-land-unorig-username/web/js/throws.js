// Throws: aimed USE, cooldown, and the rising edge of the flag byte's tier bits (throws.rs: bits 2-4 tier = USE
// outcome + 1, bits 5-7 octant, held 4 ticks). Plus the arc/splat effects drawn over the fog.
import { enc } from './proto.js';

export const TIER_NAMES = ['Flurry', 'Snowball', 'Packed Snowball', 'Boulder', 'Avalanche', 'Snowmageddon'];
export const SPLAT_R = [1, 2, 3, 5, 8, 16]; // cells, by outcome
export const COOLDOWN = 20; // ticks after the RESULT tick
const FLIGHT_MS = 350, FADE_MS = 1400;

// Octant 0 = +x, counting toward +y in world coordinates (y grows down on screen too, so draw it as is).
export const octantDir = (o) => [Math.cos((o * Math.PI) / 4), Math.sin((o * Math.PI) / 4)];

// Where a throw landed: the clamped aim if we know it (own throws), else 60 units along the octant.
// shortcut: other players' real landing point is not on the wire; 60 is the auto-aim bound, upgrade if the flag ever carries range.
export function landing(from, octant, aim = null) {
  if (aim) {
    const dx = aim[0] - from[0], dy = aim[1] - from[1], d = Math.hypot(dx, dy), k = d > 120 ? 120 / d : 1;
    return [from[0] + dx * k, from[1] + dy * k];
  }
  const [ux, uy] = octantDir(octant);
  return [from[0] + ux * 60, from[1] + uy * 60];
}

export class Throws {
  // send(...frames), now() -> current server tick estimate, pos() -> own predicted [x, y], seq() -> USE seq, onFire(e).
  constructor({ send, now, pos = () => [0, 0], seq = () => 0, onFire = () => {} }) {
    Object.assign(this, { send, now, pos, nextSeq: seq, onFire });
    this.readyAt = -Infinity;
    this.held = new Set(); // ids whose tier bits are currently non-zero
    this.lastAim = null; // {x, y, t}
    this.fx = [];
  }
  // 0 when a throw is allowed, else the fraction of the cooldown left.
  cooldown() { return Math.max(0, Math.min(1, (this.readyAt - this.now()) / COOLDOWN)); }
  // One send call: AIM and USE travel as one reliable message. A REJECT 15 (too soon) is ignored by the caller.
  throwAt(wx, wy) {
    const [px, py] = this.pos();
    if (![wx, wy, px, py].every(Number.isFinite) || this.now() < this.readyAt) return false;
    this.send(enc.aim(wx - px, wy - py), enc.use(this.nextSeq()));
    this.readyAt = this.now() + COOLDOWN; // until the RESULT says exactly when
    this.lastAim = { x: wx, y: wy, t: this.now() };
    return true;
  }
  onResult(tick = this.now()) { this.readyAt = tick + COOLDOWN; }
  onFlags(id, flags, tick) {
    const tier = (flags >> 2) & 7;
    if (!tier || tier === 7) { this.held.delete(id); return; } // 7 = out, not a throw
    if (this.held.has(id)) return;
    this.held.add(id);
    this.onFire({ id, team: flags & 3, tier, octant: (flags >> 5) & 7, tick });
  }
  onLeave(ids) { for (const id of ids) this.held.delete(id); }
  // t: performance.now() ms. e: {from, to, team, tier, name}
  addFx(e, t) { this.fx.push({ ...e, t }); if (this.fx.length > 60) this.fx.shift(); }
  draw(g, v, time, colors) {
    this.fx = this.fx.filter((e) => time - e.t < FLIGHT_MS + FADE_MS);
    for (const e of this.fx) {
      const u = (time - e.t) / FLIGHT_MS, col = colors[e.team & 3];
      if (u < 1) { // the ball on a parabola
        const x = v.sx(e.from[0] + (e.to[0] - e.from[0]) * u), y = v.sy(e.from[1] + (e.to[1] - e.from[1]) * u) - Math.sin(u * Math.PI) * 30 * v.k;
        g.fillStyle = '#fff'; g.strokeStyle = col; g.lineWidth = 3;
        g.beginPath(); g.arc(x, y, (3 + e.tier) * v.k * 0.6, 0, 7); g.fill(); g.stroke();
      } else {
        const a = 1 - (time - e.t - FLIGHT_MS) / FADE_MS, r = SPLAT_R[e.tier - 1] * 25 * v.k;
        g.globalAlpha = Math.max(0, a); g.strokeStyle = col; g.lineWidth = 3;
        g.beginPath(); g.arc(v.sx(e.to[0]), v.sy(e.to[1]), r, 0, 7); g.stroke();
        if (e.tier >= 3) { g.font = `700 ${Math.round(20 * Math.max(0.8, v.h / 1080))}px system-ui, sans-serif`; g.textAlign = 'center'; g.fillStyle = col; g.fillText(`${TIER_NAMES[e.tier - 1]}!`, v.sx(e.to[0]), v.sy(e.to[1]) - r - 6); }
        g.globalAlpha = 1;
      }
    }
  }
}
