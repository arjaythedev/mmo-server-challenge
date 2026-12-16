// Payoff juice: the pentatonic ladder that chained hits and your team's deliveries climb, screen shake by what a hit
// did, and the spirits that fly from a carrier to the Queen who took the present, or from Santa's ring up to the sleigh.
// All but drawSpirits is pure: juice.test.mjs runs it in Node.
import { TEAMS } from './ui.js';
import { ROLE, RULES } from './roles.js';

export const CHAIN_MS = 3000, TOP = 9; // a hit (or delivery) this soon after the last climbs a step, up to TOP
const PENTA = [0, 2, 4, 7, 9]; // the major pentatonic, in semitones
// Step n of the ladder in Hz: C5 D5 E5 G5 A5 C6 ...
export const penta = (n) => 523.25 * 2 ** ((PENTA[n % 5] + 12 * Math.floor(n / 5)) / 12);
// The step for a hit (or delivery) at now (ms) on ladder l {n, at}: one up within CHAIN_MS of the last, else 0.
export function climb(l, now) {
  l.n = now - l.at <= CHAIN_MS ? Math.min(l.n + 1, TOP) : 0;
  l.at = now;
  return l.n;
}

export const SHAKE = { freeze: 2, wrap: 4, topple: 8 }, SHAKE_MS = 500; // the camera's jitter (world units) at the kick, gone after SHAKE_MS
export const shakeAt = (sh, now) => sh.amp * Math.max(0, 1 - (now - sh.at) / SHAKE_MS);
// A kick of kind (a SHAKE key) at now on shake sh {amp, at}; one smaller than what is left changes nothing.
export function kick(sh, kind, now) {
  if (SHAKE[kind] >= shakeAt(sh, now)) { sh.amp = SHAKE[kind]; sh.at = now; }
}

export const WISPS = 4, GAP_MS = 60, SPIRIT_MS = 700, SLEIGH_MS = 1200, KEEP = 24; // a spirit's wisps leave GAP_MS apart and fly SPIRIT_MS each
// A spirit from `from` to `to` ([x, y], world units) in team's colour, leaving at now: newest last, at most KEEP.
export function addSpirit(list, from, to, team, now, ms = SPIRIT_MS) {
  list.push({ from, to, team, at: now, ms });
  if (list.length > KEEP) list.shift();
}
// Wisp i of spirit s at now: [x, y] on an eased path bowed to alternate sides, else null before it leaves or after it lands.
export function wispAt(s, i, now) {
  const u = (now - s.at - i * GAP_MS) / s.ms;
  if (u < 0 || u > 1) return null;
  const e = u * u * (3 - 2 * u), dx = s.to[0] - s.from[0], dy = s.to[1] - s.from[1], b = (i % 2 ? 0.25 : -0.25) * Math.sin(e * Math.PI);
  return [s.from[0] + dx * e - dy * b, s.from[1] + dy * e + dx * b];
}
// The spirits over the world (v: the overlay view {k, sx, sy}), as pixel squares edged in white; landed ones are dropped.
export function drawSpirits(g, v, list, now) {
  for (let j = list.length - 1; j >= 0; j--) if (now - list[j].at > list[j].ms + WISPS * GAP_MS) list.splice(j, 1);
  g.globalAlpha = 0.9;
  for (const s of list) {
    for (let i = 0; i < WISPS; i++) {
      const p = wispAt(s, i, now);
      if (!p) continue;
      const r = Math.max(1, Math.round((4 - i * 0.5) * v.k)), x = Math.round(v.sx(p[0])) - r, y = Math.round(v.sy(p[1])) - r;
      g.fillStyle = '#ffffff'; g.beginPath(); g.rect(x - 1, y - 1, 2 * r + 2, 2 * r + 2); g.fill();
      g.fillStyle = TEAMS[s.team & 3].color; g.beginPath(); g.rect(x, y, 2 * r, 2 * r); g.fill();
    }
  }
  g.globalAlpha = 1;
}

// The shared Blizzard (SCORES event 10, once a round): a whiteout tint and pixel flakes drifting across the screen.
export const BLIZZARD_MS = 6000, FLAKES = 160;
// Its strength t ms after it starts: up in 0.5 s, held, faded out over the last 1.5 s.
export const blizzardAlpha = (t) => (t < 0 || t > BLIZZARD_MS ? 0 : Math.min(1, t / 500, (BLIZZARD_MS - t) / 1500));
// Over the screen (v: {w, h}, buffer pixels) from `at` (ms); still (reduced motion): the tint only. Flakes sit on a fixed
// golden-ratio spread and move with time, so nothing random is made per frame.
export function drawBlizzard(g, v, at, now, still) {
  const t = now - at, a = blizzardAlpha(t);
  if (!a) return;
  g.globalAlpha = 0.3 * a; g.fillStyle = '#fff'; g.fillRect(0, 0, v.w, v.h);
  if (!still) {
    g.globalAlpha = 0.85 * a;
    for (let i = 0; i < FLAKES; i++) {
      const s = (i * 0.618034) % 1, z = i % 4 ? 1 : 2; // every 4th flake is a near, bigger one
      const x = (s * v.w + t * 0.04 * (1 + s) * z + Math.sin(t / 400 + i) * 3) % (v.w + 4), y = ((i / FLAKES) * v.h + t * 0.03 * (1 + (i % 3)) * z) % v.h;
      g.fillRect(Math.round(x) - 2, Math.round(y), z, z);
    }
  }
  g.globalAlpha = 1;
}

// Who took the present a carrier of `team` lost at (x, y): the nearest of qs (World entities, by their last sample, or
// {x, y} like you) that is that team's Queen, not out, within reach. Null when none is: it melted. A far Queen's last
// sample can be 3 ticks (15 units) old.
export function queenFor(qs, team, x, y, reach = RULES.deliver + 15) {
  let best = null;
  for (const q of qs) {
    const p = q.s?.at(-1) ?? q, d = Math.hypot(p.x - x, p.y - y);
    if (q.role === ROLE.QUEEN && q.team === team && !q.out && d <= reach) { best = q; reach = d; }
  }
  return best;
}
