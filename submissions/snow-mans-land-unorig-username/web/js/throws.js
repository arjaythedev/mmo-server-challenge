// Throws: aimed USE, cooldown, and the rising edge of the flag byte's tier bits (throws.rs: bits 2-4 tier = USE
// outcome + 1, bits 5-7 octant, held 4 ticks). Plus the arc/splat effects drawn over the fog, your own from the key press.
import { enc } from './proto.js';
import { popAlpha, HOLD_MS, OUT_MS } from './render.js';
import { drawText } from './pixel/font.js';
import { INK } from './pixel/palette.js';

export const TIER_NAMES = ['Flurry', 'Snowball', 'Packed Snowball', 'Boulder', 'Avalanche', 'Snowmageddon'];
export const SPLAT_R = [1, 2, 3, 5, 8, 16]; // cells, by outcome
export const COOLDOWN = 20; // ticks after the RESULT tick
export const FLIGHT_MS = 350, GUESS_MS = 1000; // a ball's flight; how long your own arc waits for the server to show the throw
const POOF_MS = 200; // the splat's centre poof
const FADE_MS = HOLD_MS + OUT_MS; // a splat's ring fades over it; its tier label holds, then fades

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
    this.lastAim = null; // {dx, dy, t}: the AIM offset from you, which the server lands from your position on the landing tick
    this.fx = [];
    this.pending = null; // your guessed arc, until the server shows the throw
  }
  // 0 when a throw is allowed, else the fraction of the cooldown left.
  cooldown() { return Math.max(0, Math.min(1, (this.readyAt - this.now()) / COOLDOWN)); }
  // One send call: AIM and USE travel as one reliable message. A REJECT 15 (too soon) is ignored by the caller.
  throwAt(wx, wy) {
    const [px, py] = this.pos();
    if (![wx, wy, px, py].every(Number.isFinite) || this.now() < this.readyAt) return false;
    this.send(enc.aim(wx - px, wy - py), enc.use(this.nextSeq()));
    this.readyAt = this.now() + COOLDOWN; // until the RESULT says exactly when
    this.lastAim = { dx: wx - px, dy: wy - py, t: this.now() };
    return true;
  }
  // RESULT: the cooldown runs from its tick, and its outcome sizes your guess.
  onResult(tick = this.now(), outcome) {
    this.readyAt = tick + COOLDOWN;
    if (this.pending && outcome !== undefined) this.pending.tier = outcome + 1;
  }
  // Your throw's arc from the key press (e: {from, to, team}; tier 0 until RESULT), before the server shows it. A newer
  // guess replaces it. It goes on a REJECT (reject()), or after GUESS_MS unconfirmed: a throw that lands while you are
  // out shows nothing.
  guess(e, t) { this.reject(); this.pending = this.addFx({ ...e, tier: 0, guessed: true, own: true }, t); }
  reject() { this.fx = this.fx.filter((f) => f !== this.pending); this.pending = null; }
  // Your throw as the server showed it: the guess, adopted with the real landing and tier (its ball keeps its start so it
  // never jumps, and its splat starts now if the ball already landed), else a new arc. Returns the arc.
  confirm(e, t) {
    const f = this.pending;
    if (f && t - f.t < GUESS_MS) { this.pending = null; return Object.assign(f, e, { from: f.from, t: Math.max(f.t, t - FLIGHT_MS) }); }
    this.reject();
    return this.addFx(e, t);
  }
  onFlags(id, flags, tick) {
    const tier = (flags >> 2) & 7;
    if (!tier || tier === 7) { this.held.delete(id); return; } // 7 = out, not a throw
    if (this.held.has(id)) return;
    this.held.add(id);
    this.onFire({ id, team: flags & 3, tier, octant: (flags >> 5) & 7, tick });
  }
  onLeave(ids) { for (const id of ids) this.held.delete(id); }
  // t: performance.now() ms. e: {from, to, team, tier, name, own (your throw)}
  addFx(e, t) {
    const f = { ...e, t };
    this.fx.push(f);
    if (this.fx.length > 60) this.fx.splice(this.fx[0] === this.pending ? 1 : 0, 1); // a crowd's throws never push out your guess
    return f;
  }
  draw(g, v, time, colors) {
    this.fx = this.fx.filter((e) => time - e.t < (e === this.pending ? GUESS_MS : FLIGHT_MS + FADE_MS));
    for (const e of this.fx) {
      const wait = e === this.pending, u = Math.min((time - e.t) / FLIGHT_MS, wait ? 1 : Infinity), col = colors[e.team & 3];
      if (u < 1 || wait) { // a pixel ball on a parabola over its ground shadow, 3 ghosts behind it; a guess waits at its landing
        const at = (u) => [v.sx(e.from[0] + (e.to[0] - e.from[0]) * u), v.sy(e.from[1] + (e.to[1] - e.from[1]) * u)], lift = (u) => Math.sin(u * Math.PI) * 30 * v.k;
        const r = Math.max(1, Math.round((3 + e.tier) * v.k * 0.6)), [gx, gy] = at(u);
        g.fillStyle = 'rgba(0,0,0,0.25)'; g.beginPath(); g.rect(Math.round(gx) - r, Math.round(gy), 2 * r, Math.max(1, r >> 1)); g.fill();
        if (u < 1) for (let j = 1; j <= 3; j++) {
          const w = Math.max(0, u - j * 0.07), [tx, ty] = at(w), s = Math.max(1, r - j);
          g.globalAlpha = 0.6 - j * 0.15; g.fillStyle = col; g.beginPath(); g.rect(Math.round(tx) - (s >> 1), Math.round(ty - lift(w)) - (s >> 1), s, s); g.fill();
        }
        g.globalAlpha = 1;
        disc(g, Math.round(gx), Math.round(gy - lift(u)), r + 1, col);
        disc(g, Math.round(gx), Math.round(gy - lift(u)), r, '#ffffff');
      } else if (e.own || e.tier >= 5) { // a crowd's small splats only paint: a burst or label is yours or a real event
        const p = (time - e.t - FLIGHT_MS) / FADE_MS, R = SPLAT_R[e.tier - 1] * 25 * v.k, x = Math.round(v.sx(e.to[0])), y = Math.round(v.sy(e.to[1]));
        const ms = time - e.t - FLIGHT_MS, out = Math.min(1, p * 4), s = Math.max(1, Math.min(3, Math.round(R / 20))); // chunks of 1-4 art pixels
        g.globalAlpha = Math.max(0, 1 - p); g.fillStyle = col; g.beginPath(); // a pixel burst: 8 + 6 per tier chunks spread over the splat
        for (let i = 0, n = 8 + 6 * e.tier; i < n; i++) { // golden-angle spiral, so the chunks fill the disc instead of ringing its edge
          const a = i * 2.39996, d = R * (0.15 + 0.85 * ((i * 0.618034) % 1)) * (0.3 + 0.7 * out), c = i % 3 ? s : s + 1;
          g.rect(Math.round(x + Math.cos(a) * d) - (c >> 1), Math.round(y + Math.sin(a) * d * 0.7) - (c >> 1), c, c);
        }
        if (ms < POOF_MS) { const r = Math.max(1, Math.round((3 + e.tier) * (1 - ms / POOF_MS))); g.rect(x - r, y - r + 1, 2 * r, 2 * r - 2); g.rect(x - r + 1, y - r, 2 * r - 2, 2 * r); } // a centre poof that shrinks away
        g.fill();
        if (e.tier >= 3) { // pixel pop text, white edged in the team colour on an ink shadow, so it reads on any crowd
          g.globalAlpha = popAlpha(time - e.t - FLIGHT_MS);
          drawText(g, `${TIER_NAMES[e.tier - 1]}!`, x, Math.round(y - R * 0.7) - 12, { color: '#ffffff', outline: col, shadow: INK, align: 'center' });
        }
        g.globalAlpha = 1;
      }
    }
  }
}
// a round pixel disc of radius r at (x, y): two crossed rects in one path
function disc(g, x, y, r, col) {
  g.fillStyle = col; g.beginPath();
  g.rect(x - r, y - r + 1, 2 * r, 2 * r - 2); g.rect(x - r + 1, y - r, 2 * r - 2, 2 * r);
  g.fill();
}
