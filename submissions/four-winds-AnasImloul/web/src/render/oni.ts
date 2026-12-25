// The oni bosses' sheets: which strips each has and how wide their frames are, and the dragon, drawn as a head with
// a body of segments trailing behind it. Each boss looks at you; walking, idle, hit and attack are separate strips.

import type { Point } from '../content/data.js';
import type { Painter } from './painter.js';
import { drawStrip, drawTurned, framesIn, sheet, SPRITE_SCALE } from './sprites.js';

export type OniAction = 'idle' | 'walk' | 'hit' | 'attack';

/** Per boss sprite: its frame width and the strip each action uses (a missing one falls back to idle). */
const BOSSES: Record<string, { w: number; strips: Partial<Record<OniAction, [file: string, w: number]>> }> = {
  GiantRedSamurai: { w: 96, strips: { idle: ['Idle', 96], walk: ['Walk', 96], hit: ['Hit', 96], attack: ['AttackRight', 96] } },
  GiantFrog: { w: 40, strips: { idle: ['Idle', 40], walk: ['Jump', 40], hit: ['Hit', 40], attack: ['Attack', 40] } },
  GiantBamboo: { w: 62, strips: { idle: ['Idle', 62], walk: ['Walk', 62], hit: ['Hit', 62], attack: ['Attack', 62] } },
  TenguBlue: { w: 68, strips: { idle: ['Idle', 68], walk: ['Walk', 82], hit: ['Hit', 68], attack: ['Attack', 82] } },
  DemonCyclop: { w: 50, strips: { idle: ['Idle', 50], walk: ['Walk', 50], hit: ['Hit', 50] } },
  GiantSlime: { w: 62, strips: { idle: ['Idle', 62], walk: ['Jump', 62], hit: ['Hit', 62] } },
  SquidRed: { w: 76, strips: { idle: ['Idle', 76], walk: ['Walk', 76], hit: ['Hit', 76], attack: ['Attack', 76] } },
};

/** Oni stand twice a ninja's scale: they are giants. */
export const ONI_SCALE = SPRITE_SCALE * 2;
const FRAME_MS = 110;
const FROG_JUMP = [38, 40, 39, 38, 33, 30];

/** How tall a boss stands, in game px, for its health bar and name. */
function oniHeight(name: string, action: OniAction, frame: number): number {
  if (name === 'GiantFrog' && action === 'walk') return FROG_JUMP[frame % FROG_JUMP.length]! * ONI_SCALE;
  if (name === 'GiantFrog') return (action === 'idle' || action === 'attack' ? 33 : 40) * ONI_SCALE;
  const b = BOSSES[name], strip = b?.strips.idle, img = strip ? sheet(`boss/${name}/${strip[0]}.png`) : null;
  return (img?.naturalHeight ?? 48) * ONI_SCALE;
}

/** Draws a boss with its foot at (x, y), returning the height for its label. */
export function drawOni(g: Painter, name: string, x: number, y: number, action: OniAction, now: number, t0: number): number {
  const b = BOSSES[name];
  if (!b) return 48 * ONI_SCALE;
  const [file, w] = b.strips[action] ?? b.strips.idle!, path = `boss/${name}/${file}.png`;
  const n = Math.floor((now - t0) / FRAME_MS);
  const once = action === 'hit' || action === 'attack';
  const i = once ? Math.min(n, framesIn(path, w) - 1) : n;
  drawStrip(g, path, w, i, x, y, ONI_SCALE, true);
  return oniHeight(name, action, i);
}

/** How long a one-shot action (hit, attack) plays, in ms. */
export function oniActionMs(name: string, action: OniAction): number {
  const s = BOSSES[name]?.strips[action];
  return s ? framesIn(`boss/${name}/${s[0]}.png`, s[1]) * FRAME_MS : 0;
}

/** A dragon's body: the points its segments trail through, newest first. */
export class DragonTrail {
  private points: Point[] = [];

  /** Records where the head is now; the body follows the path it took. */
  push(x: number, y: number): void {
    const last = this.points[0];
    if (last && Math.hypot(last[0] - x, last[1] - y) < 2) return;
    this.points.unshift([x, y]);
    if (this.points.length > 200) this.points.length = 200;
  }

  /** The point `d` px back along the path. */
  at(d: number): Point {
    let left = d;
    for (let i = 1; i < this.points.length; i++) {
      const a = this.points[i - 1]!, b = this.points[i]!, s = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (s >= left) { const t = left / s; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; }
      left -= s;
    }
    return this.points.at(-1) ?? [0, 0];
  }
}

/** Draws a dragon: wings, then the body segments back along its trail, then its head, at (x, y) in the air. */
export function drawDragon(g: Painter, name: string, x: number, y: number, trail: DragonTrail, now: number): number {
  const k = ONI_SCALE, gap = 16 * k, lift = 24 * k, bob = Math.sin(now / 240) * 2 * k;
  const parts = ['Body1', 'Body2', 'Body1', 'Body2', 'Body1', 'BodyEnd'];
  const pts = parts.map((_, i) => trail.at(gap * (i + 1)));
  const wingAt = pts[0] ?? [x, y], flap = Math.sin(now / 160) * 0.35;
  drawTurned(g, `boss/${name}/Wing.png`, wingAt[0] - 20 * k, wingAt[1] - lift + bob, -0.3 - flap, k);
  g.save();
  g.translate(wingAt[0] + 20 * k, wingAt[1] - lift + bob);
  g.scale(-1, 1);
  drawTurned(g, `boss/${name}/Wing.png`, 0, 0, -0.3 - flap, k);
  g.restore();
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = pts[i]!, prev = i ? pts[i - 1]! : [x, y], angle = parts[i] === 'BodyEnd' ? Math.atan2(p[1] - prev[1], p[0] - prev[0]) - Math.PI / 2 : 0;
    drawTurned(g, `boss/${name}/${parts[i]}.png`, p[0], p[1] - lift + Math.sin(now / 240 + i) * 2 * k, angle, k);
  }
  drawTurned(g, `boss/${name}/Head.png`, x, y - lift + bob, 0, k);
  return 46 * k;
}
