import type { Painter } from './painter.js';
// Particles and light for the world, in world pixels. Particles are pooled squares snapped to the world's pixel grid,
// so they sit with the pixel art; glowing ones add light. Only the star and your own searches make them.

const MAX = 700, TAU = Math.PI * 2;

export interface EmitOptions { z?: number; speed?: number; spread?: number; lift?: number; gravity?: number; drag?: number; life?: number; size?: number; alpha?: number; colours: readonly string[]; glow?: boolean; twinkle?: number; floor?: boolean }
interface Particle { x: number; y: number; z: number; vx: number; vy: number; vz: number; gz: number; drag: number; age: number; life: number; size: number; alpha: number; colours: readonly string[]; glow: boolean; twinkle: number; floor: boolean; seed: number }
type Mark =
  | { kind: 'ring'; x: number; y: number; r0: number; r1: number; life: number; colour: string; width: number; age: number }
  | { kind: 'flash'; x: number; y: number; r: number; life: number; colour: string; age: number }
  | { kind: 'pillar'; x: number; y: number; h: number; w: number; life: number; colour: string; age: number };

export const TIERS = [
  ['#ffffff', '#fff2c0', '#ffe58a'],
  ['#e8ffd8', '#9cf07a', '#4fc45a'],
  ['#e0f4ff', '#8cd0ff', '#3c8cff'],
  ['#f6e4ff', '#d49cff', '#9a4cff'],
  ['#fff4d0', '#ffc860', '#ff8a2a'],
  ['#ff6a6a', '#ffd25a', '#7aff8a', '#6ac8ff', '#c88aff'],
];

export class Fx {
  parts: Particle[];
  marks: Mark[];
  last: number;

  constructor() {
    this.parts = [];
    this.marks = [];
    this.last = 0;
  }

  /**
   * n particles from (x, y) on the ground. o: speed and spread across the ground, lift (up speed), gravity, drag,
   * life (s), size (px), alpha, colours (a ramp over its life), glow, twinkle (flicker rate), floor (stops on the ground).
   */
  emit(n: number, x: number, y: number, o: EmitOptions): void {
    for (let i = 0; i < n && this.parts.length < MAX; i++) {
      const a = Math.random() * TAU, s = (o.speed ?? 20) * (0.35 + Math.random() * 0.65), r = (o.spread ?? 0) * Math.sqrt(Math.random()), b = Math.random() * TAU;
      this.parts.push({
        x: x + Math.cos(b) * r, y: y + Math.sin(b) * r * 0.6, z: o.z ?? 0,
        vx: Math.cos(a) * s, vy: Math.sin(a) * s * 0.6, vz: (o.lift ?? 0) * (0.5 + Math.random() * 0.5),
        gz: o.gravity ?? 0, drag: o.drag ?? 0, age: 0, life: (o.life ?? 1) * (0.6 + Math.random() * 0.4),
        size: o.size ?? 1, alpha: o.alpha ?? 1, colours: o.colours, glow: !!o.glow, twinkle: o.twinkle ?? 0, floor: o.floor ?? true, seed: Math.random() * TAU,
      });
    }
  }

  /** A ring of light growing from r0 to r1. */
  ring(x: number, y: number, r0: number, r1: number, life: number, colour: string, width = 2): void { this.marks.push({ kind: 'ring', x, y, r0, r1, life, colour, width, age: 0 }); }

  /** A pool of light that fades. */
  flash(x: number, y: number, r: number, life: number, colour: string): void { this.marks.push({ kind: 'flash', x, y, r, life, colour, age: 0 }); }

  /** A column of light rising from the ground. */
  pillar(x: number, y: number, h: number, w: number, life: number, colour: string): void { this.marks.push({ kind: 'pillar', x, y, h, w, life, colour, age: 0 }); }

  update(now: number): number {
    const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : 0;
    this.last = now;
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i];
      p.age += dt;
      if (p.age >= p.life) { this.parts[i] = this.parts[this.parts.length - 1]; this.parts.pop(); continue; }
      const k = Math.max(0, 1 - p.drag * dt);
      p.vx *= k; p.vy *= k;
      p.vz -= p.gz * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (p.floor && p.z < 0) {
        p.z = 0;
        p.vz = 0;
        p.vx *= 0.5; p.vy *= 0.5;
      }
    }
    for (let i = this.marks.length - 1; i >= 0; i--) if ((this.marks[i].age += dt) >= this.marks[i].life) this.marks.splice(i, 1);
    return dt;
  }

  draw(g: Painter): void {
    g.save();
    for (const glow of [false, true]) {
      g.globalCompositeOperation = glow ? 'lighter' : 'source-over';
      for (const p of this.parts) {
        if (p.glow !== glow) continue;
        const t = p.age / p.life;
        let a = (1 - t * t) * p.alpha;
        if (p.twinkle) a *= 0.55 + 0.45 * Math.sin(p.age * p.twinkle + p.seed);
        const s = p.size, x = Math.round(p.x - s / 2), y = Math.round(p.y - p.z - s / 2);
        g.fillStyle = p.colours[Math.min(p.colours.length - 1, Math.floor(t * p.colours.length))];
        if (glow) {
          g.globalAlpha = a * 0.22;
          g.fillRect(x - s, y - s, s * 3, s * 3);
        }
        g.globalAlpha = a;
        g.fillRect(x, y, s, s);
      }
    }
    g.globalCompositeOperation = 'lighter';
    for (const m of this.marks) {
      const t = m.age / m.life;
      if (m.kind === 'ring') {
        g.globalAlpha = (1 - t) * 0.9;
        g.strokeStyle = m.colour;
        g.lineWidth = m.width * (1 - t * 0.5);
        g.beginPath();
        g.ellipse(m.x, m.y, m.r0 + (m.r1 - m.r0) * (1 - (1 - t) ** 3), (m.r0 + (m.r1 - m.r0) * (1 - (1 - t) ** 3)) * 0.6, 0, 0, TAU);
        g.stroke();
      } else if (m.kind === 'flash') {
        g.globalAlpha = (1 - t) ** 2;
        glowAt(g, m.x, m.y, m.r * (0.6 + 0.4 * t), m.colour);
      } else {
        const a = Math.sin(Math.min(1, t * 4) * Math.PI / 2) * (1 - t), w = m.w * (1 - t * 0.6), grad = g.createLinearGradient(0, m.y - m.h, 0, m.y);
        grad.addColorStop(0, 'rgb(255 255 255 / 0)');
        grad.addColorStop(0.7, m.colour);
        grad.addColorStop(1, '#ffffff');
        g.globalAlpha = a * 0.75;
        g.fillStyle = grad;
        g.fillRect(Math.round(m.x - w / 2), Math.round(m.y - m.h), Math.round(w), m.h);
        g.globalAlpha = a * 0.5;
        glowAt(g, m.x, m.y, w * 1.6, m.colour);
      }
    }
    g.restore();
  }
}

/** A soft round light, added over what is there. */
export function glowAt(g: Painter, x: number, y: number, r: number, colour: string): void {
  const grad = g.createRadialGradient(x, y, 0, x, y, r);
  grad.addColorStop(0, colour);
  grad.addColorStop(1, 'rgb(0 0 0 / 0)');
  g.fillStyle = grad;
  g.fillRect(x - r, y - r, r * 2, r * 2);
}
