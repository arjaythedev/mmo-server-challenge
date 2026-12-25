// What goes off: a bomb's and a dynamite crate's fuse and blast, and the clan jutsu landing after its telegraph ring,
// each clan's in its element (Ember flames, Tide a water pillar, Leaf vines and rock spikes, Storm a lightning strike).

import type { Point } from '../../../content/data.js';
import { drawTurned } from '../../../render/sprites.js';
import { ART, bolt, disc, fade, K, loop, once, px, rng, tint } from './draw.js';
import type { Kit } from './stage.js';

/** A blast of radius r (units) at `at`: fireball, flash, a shockwave ring, embers and smoke, a scorch left behind. */
export function explosion(kit: Kit, at: Readonly<Point>, r: number, big = false): void {
  const x = px(at[0]), y = px(at[1]), R = px(r), k = Math.max(K, (R * 1.7) / ART.explosion.w);
  kit.stage.add({
    ms: 2600,
    ground(g, t) {
      g.globalAlpha = 0.4 * fade(t, 2600, 1400);
      g.fillStyle = '#1c120c';
      g.beginPath();
      g.ellipse(x, y, R * 0.55, R * 0.4, 0, 0, Math.PI * 2);
      g.fill();
    },
  });
  const bursts: [number, number, number, number][] = big
    ? [[0, 0, 0, 1], [-0.45, -0.2, 120, 0.7], [0.45, 0.15, 200, 0.7], [0.05, 0.4, 300, 0.6]]
    : [[0, 0, 0, 1]];
  for (const [ox, oy, delay, s] of bursts) {
    kit.stage.add({ ms: 9 * 55, air(g, t) { once(g, ART.explosion, t, 55, x + ox * R, y + oy * R, k * s, true); } }, delay);
  }
  kit.fx.flash(x, y - 6 * K, R * 1.4, big ? 0.55 : 0.35, '#ffd27a');
  kit.fx.ring(x, y, 4, R, 0.45, '#ffb04a', 3);
  if (big) kit.fx.ring(x, y, R * 0.3, R * 1.35, 0.7, '#ff7a3a', 4);
  kit.fx.emit(big ? 60 : 30, x, y, { colours: ['#fff2b0', '#ffb04a', '#e8553f', '#5a2a1a'], speed: R * 2.2, lift: 90, gravity: 220, life: 0.9, size: 2, glow: true });
  kit.fx.emit(big ? 26 : 12, x, y, { colours: ['#7a6e66', '#4a4440', '#2e2a28'], speed: R * 0.9, spread: R * 0.4, lift: 30, gravity: -10, drag: 1.5, life: 1.6, size: 4, alpha: 0.55 });
  kit.jolt(at[0], at[1], big ? 9 : 5);
}

/** A tool that sits and burns down: the icon, its fuse spitting sparks, and a warning ring that pulses faster. */
export function fuse(kit: Kit, icon: string, at: Readonly<Point>, r: number, ms: number, delay: number): void {
  const x = px(at[0]), y = px(at[1]), R = px(r);
  let spark = 0;
  kit.stage.add({
    ms,
    ground(g, t) {
      const u = t / ms, beat = Math.sin((t / 1000) * Math.PI * 2 * (1.5 + u * 7)) * 0.5 + 0.5;
      g.globalAlpha = (0.18 + 0.35 * u) * (0.6 + 0.4 * beat);
      disc(g, x, y, R, '#ff5a3a', 1.5, tint('#ff3a1a', 0.06 + 0.1 * u));
    },
    air(g, t, f) {
      const u = t / ms, shake = u > 0.75 ? Math.sin(t / 18) * K * (u - 0.75) * 4 : 0;
      drawTurned(g, icon, x + shake, y - 6 * K, 0, K);
      if (u > 0.7 && Math.floor(t / 90) % 2 === 0) {
        g.globalCompositeOperation = 'lighter';
        g.globalAlpha = 0.6;
        drawTurned(g, icon, x + shake, y - 6 * K, 0, K);
      }
      if (f.now - spark > 45) {
        spark = f.now;
        kit.fx.emit(2, x + 3 * K, y - 12 * K, { colours: ['#fff6c0', '#ffc24a', '#ff6a2a'], speed: 26, lift: 34, gravity: 90, life: 0.35, size: 1, glow: true, floor: false });
      }
    },
  }, delay);
}

/** The jutsu's telegraph: a ring in the clan's colour closing on the spot, a rune turning in it. */
function telegraph(kit: Kit, x: number, y: number, R: number, ms: number, colour: string): void {
  kit.stage.add({
    ms,
    ground(g, t) {
      const u = t / ms;
      g.globalAlpha = 0.25 + 0.55 * u;
      disc(g, x, y, R * (1.35 - 0.35 * u), colour, 2, tint(colour, 0.08 + 0.12 * u));
      g.globalAlpha = 0.6 * u;
      disc(g, x, y, R * u, tint(colour, 0.8), 1);
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.7;
      loop(g, ART.circle, t, 70, x, y, K * 1.4);
    },
  });
}

/** Where the jutsu's pieces stand around the spot: the centre and a ring of n. */
const around = (x: number, y: number, R: number, n: number, seed: number): [number, number, number][] => {
  const r = rng(seed), out: [number, number, number][] = [[x, y, 0]];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + r() * 0.5, d = R * (0.45 + r() * 0.3);
    out.push([x + Math.cos(a) * d, y + Math.sin(a) * d, 40 + r() * 140]);
  }
  return out;
};

/** The clan jutsu: after `delay` ms of telegraph, the element erupts across radius r (units) at `at`. */
export function jutsu(kit: Kit, element: string, at: Readonly<Point>, r: number, delay: number, seed: number): void {
  const x = px(at[0]), y = px(at[1]), R = px(r), colour = kit.colour(element);
  telegraph(kit, x, y, R, delay, colour);
  kit.stage.later(delay, () => {
    kit.fx.ring(x, y, R * 0.2, R * 1.1, 0.5, colour, 3);
    kit.fx.flash(x, y - 8 * K, R * 1.2, 0.4, tint(colour, 0.9));
    kit.jolt(at[0], at[1], 3);
    if (element === 'fire') fire(kit, x, y, R, seed);
    else if (element === 'water') water(kit, x, y, R, seed);
    else if (element === 'leaf') leaf(kit, x, y, R, seed);
    else if (element === 'thunder') thunder(kit, x, y, R, seed);
  });
}

function fire(kit: Kit, x: number, y: number, R: number, seed: number): void {
  for (const [px0, py0, d] of around(x, y, R, 6, seed)) {
    const k = d ? K * 1.6 : K * 2.6;
    kit.stage.add({ ms: 8 * 75, air(g, t) { once(g, ART.flam, t, 75, px0, py0, k, true); } }, d);
  }
  kit.fx.emit(40, x, y, { colours: ['#fff0a0', '#ffb040', '#e8553f', '#6a2a1a'], speed: R * 1.4, spread: R * 0.5, lift: 70, gravity: -20, drag: 1, life: 1.1, size: 2, glow: true, twinkle: 14 });
}

function water(kit: Kit, x: number, y: number, R: number, seed: number): void {
  for (const [px0, py0, d] of around(x, y, R, 4, seed)) {
    const k = d ? K * 1.3 : K * 2.4;
    kit.stage.add({ ms: 9 * 70, air(g, t) { once(g, ART.pillar, t, 70, px0, py0, k, true); } }, d);
  }
  kit.fx.emit(46, x, y, { colours: ['#e8f6ff', '#8fd0ff', '#3f8de8'], speed: R * 1.6, lift: 140, gravity: 320, life: 0.9, size: 2, glow: true });
  kit.fx.ring(x, y, R * 0.4, R * 1.2, 0.8, '#bfe6ff', 2);
}

function leaf(kit: Kit, x: number, y: number, R: number, seed: number): void {
  kit.stage.add({ ms: 10 * 65, air(g, t) { once(g, ART.spike, t, 65, x, y, K * 1.8, true); } });
  for (const [px0, py0, d] of around(x, y, R, 6, seed).slice(1)) {
    kit.stage.add({ ms: 8 * 70, air(g, t) { once(g, ART.plant, t, 70, px0, py0, K * 1.4, true); } }, d * 0.6);
  }
  kit.fx.emit(30, x, y, { colours: ['#c8f08a', '#5fbf4a', '#2e7a2a'], speed: R * 1.2, spread: R * 0.4, lift: 60, gravity: 60, drag: 1.2, life: 1.3, size: 2 });
  kit.fx.emit(14, x, y, { colours: ['#8a7a66', '#5a4e42'], speed: R, lift: 80, gravity: 260, life: 0.8, size: 2 });
}

function thunder(kit: Kit, x: number, y: number, R: number, seed: number): void {
  const strikes = around(x, y, R, 2, seed);
  for (const [sx, sy, d] of strikes) {
    const big = d === 0;
    kit.stage.add({
      ms: 420,
      air(g, t, f) {
        g.globalAlpha = fade(t, 420, 240);
        bolt(g, sx + (big ? 0 : 6), sy - 220, sx, sy - 4, '#f0c53a', seed + d, f.now, big ? 3 : 2);
        once(g, ART.thunder, t, 50, sx, sy, big ? K * 2.4 : K * 1.5, true);
      },
    }, d);
    if (!big) kit.stage.later(d, () => kit.fx.flash(sx, sy, R * 0.6, 0.25, '#fff4b0'));
  }
  kit.fx.flash(x, y - 20 * K, R * 2, 0.3, '#fffbe0');
  kit.fx.emit(36, x, y, { colours: ['#ffffff', '#fff4a0', '#f0c53a'], speed: R * 2, lift: 60, gravity: 200, life: 0.5, size: 1, glow: true, twinkle: 30 });
}
