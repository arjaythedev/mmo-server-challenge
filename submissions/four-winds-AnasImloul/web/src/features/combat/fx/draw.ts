// Small drawing helpers the fighting effects share: the effect sheets and how to play them once or on a loop, fades,
// circles on the ground, a seeded random for things that should flicker the same way twice.

import type { Painter } from '../../../render/painter.js';
import { uiSheetPath, drawStrip, framesIn, SPRITE_SCALE } from '../../../render/sprites.js';
import { UNIT } from '../../../world/grid.js';

export const K = SPRITE_SCALE;
/** World units to game px. */
export const px = (u: number): number => u * UNIT;

/** The effect sheets (render/ninja/fx/) and their frame widths. */
export const ART = {
  explosion: { path: 'fx/Elemental/Explosion/SpriteSheet.png', w: 40 },
  flam: { path: 'fx/Elemental/Flam/SpriteSheet.png', w: 25 },
  plant: { path: 'fx/Elemental/Plant/SpriteSheet.png', w: 30 },
  spike: { path: 'fx/Elemental/RockSpike/SpriteSheet.png', w: 54 },
  thunder: { path: 'fx/Elemental/Thunder/SpriteSheet.png', w: 20 },
  pillar: { path: 'fx/Elemental/WaterPillar/SpriteSheet.png', w: 30 },
  smoke: { path: 'fx/Smoke/Smoke/SpriteSheet.png', w: 32 },
  smokeRing: { path: 'fx/Smoke/SmokeCircular/SpriteSheet.png', w: 30 },
  cut: { path: 'fx/Attack/Cut/SpriteSheet.png', w: 32 },
  cutX: { path: 'fx/Attack/CutX/SpriteSheet.png', w: 32 },
  claw: { path: 'fx/Attack/Claw/SpriteSheet.png', w: 32 },
  spirit: { path: 'fx/Magic/Spirit/SpriteSheet.png', w: 32 },
  circle: { path: 'fx/Magic/Circle/SpriteSheetWhite.png', w: 32 },
  fire: { path: 'fx/Particle/Fire.png', w: 8 },
  rain: { path: 'fx/Particle/Rain.png', w: 8 },
  leaf: { path: 'fx/Particle/Leaf.png', w: 12 },
} as const;

export type Art = (typeof ART)[keyof typeof ART];

/** Icons and projectiles drawn whole (drawTurned). */
export const ICON = {
  shuriken: uiSheetPath('items/Projectile/Shuriken.png'), kunai: 'fx/Projectile/Kunai.png',
  bomb: uiSheetPath('items/Projectile/Bomb.png'), caltrop: uiSheetPath('items/Projectile/Caltrop.png'),
  crate: uiSheetPath('items/Projectile/CrateDynamite.png'), dynamite: uiSheetPath('items/Projectile/Dynamite.png'),
} as const;

/** Plays a sheet once: frame by `t` (ms) at `frameMs` each, holding the last. */
export function once(g: Painter, a: Art, t: number, frameMs: number, x: number, y: number, k = K, foot = false): void {
  const n = Math.min(framesIn(a.path, a.w) - 1, Math.floor(t / frameMs));
  drawStrip(g, a.path, a.w, n, x, y, k, foot);
}

/** Plays a sheet on a loop. */
export const loop = (g: Painter, a: Art, t: number, frameMs: number, x: number, y: number, k = K, foot = false): void =>
  void drawStrip(g, a.path, a.w, Math.floor(t / frameMs), x, y, k, foot);

/** How long a sheet takes to play once. */
export const span = (a: Art, frameMs: number): number => framesIn(a.path, a.w) * frameMs;

/** 1 until the last `tail` ms of `ms`, then down to 0; also eases in over `head` ms. */
export function fade(t: number, ms: number, tail = 400, head = 0): number {
  const out = tail > 0 ? Math.min(1, Math.max(0, (ms - t) / tail)) : 1;
  return head > 0 ? out * Math.min(1, t / head) : out;
}

/** A circle on the ground (game px), stroked, and filled when `fill` is given. */
export function disc(g: Painter, x: number, y: number, r: number, stroke: string, width: number, fill?: string): void {
  g.beginPath();
  g.arc(x, y, Math.max(0.5, r), 0, Math.PI * 2);
  if (fill) { g.fillStyle = fill; g.fill(); }
  g.strokeStyle = stroke;
  g.lineWidth = width;
  g.stroke();
}

/** A seeded random in [0, 1): the same seed gives the same run. */
export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let r = Math.imul(s ^ (s >>> 15), 1 | s);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** A colour with an alpha, from a #rrggbb one. */
export function tint(hex: string, a: number): string {
  const n = parseInt(hex.slice(1, 7), 16);
  return Number.isNaN(n) ? `rgb(255 255 255 / ${a})` : `rgb(${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255} / ${a})`;
}

/** A jagged bolt of light from (x0, y0) to (x1, y1), its kinks re-rolled every 60 ms. */
export function bolt(g: Painter, x0: number, y0: number, x1: number, y1: number, colour: string, seed: number, now: number, width = 2): void {
  const len = Math.hypot(x1 - x0, y1 - y0), n = Math.max(2, Math.round(len / 10)), nx = -(y1 - y0) / (len || 1), ny = (x1 - x0) / (len || 1);
  const r = rng(seed * 977 + Math.floor(now / 60)), pts: [number, number][] = [[x0, y0]];
  for (let i = 1; i < n; i++) {
    const t = i / n, off = (r() - 0.5) * Math.min(18, len * 0.22) * Math.sin(t * Math.PI);
    pts.push([x0 + (x1 - x0) * t + nx * off, y0 + (y1 - y0) * t + ny * off]);
  }
  pts.push([x1, y1]);
  const path = () => { g.beginPath(); g.moveTo(pts[0]![0], pts[0]![1]); for (const p of pts) g.lineTo(p[0], p[1]); };
  g.globalCompositeOperation = 'lighter';
  g.lineCap = 'round';
  path(); g.strokeStyle = tint(colour, 0.45); g.lineWidth = width * 3; g.stroke();
  path(); g.strokeStyle = '#fffbe0'; g.lineWidth = width; g.stroke();
  g.globalCompositeOperation = 'source-over';
}
