// What lingers: caltrops strewn on the ground, a smoke bomb's cloud, and the second jutsu (Ember's fire trail, Tide's
// healing rain, Leaf's rooting grove, Storm's chain lightning jumping from foe to foe).

import type { Point } from '../../../content/data.js';
import { drawTurned } from '../../../render/sprites.js';
import { ART, bolt, disc, fade, ICON, K, loop, once, px, rng, tint } from './draw.js';
import type { Kit } from './stage.js';

/** Caltrops scattered across radius r (units) for ms, starting `delay` ms from now. */
export function caltrops(kit: Kit, at: Readonly<Point>, r: number, ms: number, delay: number, seed: number): void {
  const x = px(at[0]), y = px(at[1]), R = px(r), rand = rng(seed);
  const spikes = Array.from({ length: 11 }, () => { const a = rand() * Math.PI * 2, d = Math.sqrt(rand()) * R * 0.85; return [x + Math.cos(a) * d, y + Math.sin(a) * d, rand() * 6] as const; });
  kit.stage.add({
    ms,
    ground(g, t) {
      const a = fade(t, ms, 600, 150);
      g.globalAlpha = a * 0.55;
      disc(g, x, y, R, tint('#d0b090', 0.7), 1, tint('#5a3a22', 0.12));
      for (const [sx, sy, spin] of spikes) { g.globalAlpha = a; drawTurned(g, ICON.caltrop, sx, sy, spin, 0.9); }
    },
  }, delay);
}

/** A smoke bomb going off at `at`: a burst, a ring of smoke rolling out, and haze drifting up. */
export function smoke(kit: Kit, at: Readonly<Point>): void {
  const x = px(at[0]), y = px(at[1]);
  kit.stage.add({ ms: 8 * 70, ground(g, t) { g.globalAlpha = 0.85; once(g, ART.smokeRing, t, 70, x, y, K * 2.6); } });
  kit.stage.add({ ms: 6 * 95, air(g, t) { g.globalAlpha = 0.9 * fade(t, 6 * 95, 200); once(g, ART.smoke, t, 95, x, y - 8 * K, K * 2.2); } });
  kit.fx.emit(26, x, y - 6 * K, { colours: ['#f2f2f6', '#c4c4cc', '#8a8a96'], speed: 70, spread: 10, lift: 24, gravity: -8, drag: 2, life: 1.4, size: 4, alpha: 0.6 });
}

/** Ember's fire trail: flames racing out from `o` along `angle` for `len` units, burning for ms. */
export function fireTrail(kit: Kit, o: Readonly<Point>, angle: number, len: number, width: number, ms: number, seed: number): void {
  const dx = Math.cos(angle), dy = Math.sin(angle), x0 = px(o[0]), y0 = px(o[1]), L = px(len), W = px(width), rand = rng(seed);
  const flames = Array.from({ length: Math.max(3, Math.round(len / 9)) }, (_, i) => {
    const d = (i + 0.5) * (L / Math.max(3, Math.round(len / 9))), side = (rand() - 0.5) * W * 0.7;
    return { x: x0 + dx * d - dy * side, y: y0 + dy * d + dx * side, t0: (d / L) * 260, ph: rand() * 1000, k: K * (1.1 + rand() * 0.6) };
  });
  let ember = 0;
  kit.stage.add({
    ms,
    ground(g, t) {
      g.globalAlpha = fade(t, ms, 700) * 0.5;
      g.translate(x0, y0);
      g.rotate(angle);
      const grad = g.createLinearGradient(0, -W / 2, 0, W / 2);
      grad.addColorStop(0, 'rgb(255 120 40 / 0)');
      grad.addColorStop(0.5, 'rgb(255 110 40 / 0.45)');
      grad.addColorStop(1, 'rgb(255 120 40 / 0)');
      g.fillStyle = grad;
      g.fillRect(0, -W / 2, Math.min(L, (t / 260) * L), W);
    },
    air(g, t, f) {
      const a = fade(t, ms, 700);
      for (const fl of flames) {
        if (t < fl.t0) continue;
        g.globalAlpha = a * Math.min(1, (t - fl.t0) / 120);
        loop(g, ART.fire, t + fl.ph, 80, fl.x, fl.y, fl.k, true);
      }
      if (f.now - ember > 90 && t < ms - 500) {
        ember = f.now;
        const fl = flames[Math.floor(Math.random() * flames.length)]!;
        kit.fx.emit(2, fl.x, fl.y, { colours: ['#fff0a0', '#ffa040', '#e8553f'], speed: 10, lift: 50, gravity: -10, life: 0.8, size: 1, glow: true, twinkle: 12, floor: false });
      }
    },
  });
}

/** Tide's healing rain: a soft pool where rain falls and green sparkles rise, for ms. */
export function healingRain(kit: Kit, at: Readonly<Point>, r: number, ms: number, seed: number): void {
  const x = px(at[0]), y = px(at[1]), R = px(r), rand = rng(seed);
  const drops = Array.from({ length: 30 }, () => { const a = rand() * Math.PI * 2, d = Math.sqrt(rand()) * R; return { x: x + Math.cos(a) * d, y: y + Math.sin(a) * d * 0.95, ph: rand() * 520 }; });
  let glint = 0;
  kit.stage.add({
    ms,
    ground(g, t) {
      const a = fade(t, ms, 600, 250);
      g.globalAlpha = a;
      disc(g, x, y, R, tint('#8ff0c8', 0.45), 1.5, tint('#3f8de8', 0.12));
      g.globalAlpha = a * (0.5 + 0.2 * Math.sin(t / 300));
      disc(g, x, y, R * 0.6, tint('#bfffe0', 0.25), 1);
      for (const d of drops) {
        const u = ((t + d.ph) % 520) / 520;
        if (u < 0.82) continue;
        g.globalAlpha = a * (1 - (u - 0.82) / 0.18) * 0.7;
        g.strokeStyle = '#cfeeff';
        g.lineWidth = 1;
        g.beginPath();
        g.ellipse(d.x, d.y, 2 + (u - 0.82) * 22, 1 + (u - 0.82) * 9, 0, 0, Math.PI * 2);
        g.stroke();
      }
    },
    air(g, t, f) {
      const a = fade(t, ms, 600, 250);
      g.strokeStyle = '#b8e2ff';
      g.lineWidth = 1;
      for (const d of drops) {
        const u = ((t + d.ph) % 520) / 520;
        if (u >= 0.82) continue;
        const h = (1 - u / 0.82) * 70 * K * 0.5;
        g.globalAlpha = a * 0.75;
        g.beginPath();
        g.moveTo(d.x + h * 0.15, d.y - h);
        g.lineTo(d.x + h * 0.15 - 1.5, d.y - h + 5 * K);
        g.stroke();
      }
      if (f.now - glint > 140 && t < ms - 400) {
        glint = f.now;
        const d = drops[Math.floor(Math.random() * drops.length)]!;
        kit.fx.emit(3, d.x, d.y, { colours: ['#eaffd8', '#93e07a', '#4fbf6a'], speed: 6, lift: 36, gravity: -6, life: 1.1, size: 1, glow: true, twinkle: 10, floor: false });
      }
    },
  });
}

/** Leaf's rooting grove: thorny vines rise round a circle and hold whoever stands in it, for ms. */
export function rootingGrove(kit: Kit, at: Readonly<Point>, r: number, ms: number, seed: number): void {
  const x = px(at[0]), y = px(at[1]), R = px(r), rand = rng(seed), n = 9;
  const vines = Array.from({ length: n }, (_, i) => { const a = (i / n) * Math.PI * 2 + rand() * 0.3; return { x: x + Math.cos(a) * R * 0.9, y: y + Math.sin(a) * R * 0.9, ph: rand() * 900, d: rand() * 260 }; });
  let leaf = 0;
  kit.stage.add({
    ms,
    ground(g, t) {
      const a = fade(t, ms, 700, 200);
      g.globalAlpha = a;
      disc(g, x, y, R, tint('#5fbf4a', 0.6), 2, tint('#2e5a1e', 0.18));
      g.globalAlpha = a * 0.5;
      g.strokeStyle = '#2e7a2a';
      g.lineWidth = 2;
      g.beginPath();
      for (let i = 0; i <= 48; i++) {
        const u = (i / 48) * Math.PI * 2, rr = R * (0.82 + 0.06 * Math.sin(u * 9 + t / 400));
        g.lineTo(x + Math.cos(u) * rr, y + Math.sin(u) * rr);
      }
      g.stroke();
    },
    air(g, t, f) {
      const a = fade(t, ms, 700);
      for (const v of vines) {
        if (t < v.d) continue;
        g.globalAlpha = a;
        if (t - v.d < 8 * 60) once(g, ART.plant, t - v.d, 60, v.x, v.y, K * 1.3, true);
        else loop(g, ART.plant, t + v.ph, 140, v.x, v.y, K * 1.3, true);
      }
      if (f.now - leaf > 160 && t < ms - 500) {
        leaf = f.now;
        const a2 = Math.random() * Math.PI * 2, d = Math.random() * R;
        kit.fx.emit(2, x + Math.cos(a2) * d, y + Math.sin(a2) * d, { colours: ['#c8f08a', '#5fbf4a'], speed: 14, lift: 20, gravity: 10, drag: 1, life: 1.4, size: 2 });
      }
    },
  });
}

/** Storm's chain lightning: a bolt from the caster to where it lands, crackling there. */
export function chainStrike(kit: Kit, o: Readonly<Point>, at: Readonly<Point>, seed: number): void {
  const x0 = px(o[0]), y0 = px(o[1]) - 10 * K, x = px(at[0]), y = px(at[1]);
  kit.stage.add({
    ms: 380,
    air(g, t, f) {
      g.globalAlpha = fade(t, 380, 200);
      bolt(g, x0, y0, x, y - 6 * K, '#f0c53a', seed, f.now, 2);
      once(g, ART.thunder, t, 45, x, y, K * 1.6, true);
    },
  });
  kit.fx.flash(x, y, 40 * K, 0.25, '#fff4b0');
}

/** One jump of the chain: a bolt from one foe to the next. */
export function chainJump(kit: Kit, a: Readonly<Point>, b: Readonly<Point>, seed: number): void {
  const x0 = px(a[0]), y0 = px(a[1]) - 8 * K, x1 = px(b[0]), y1 = px(b[1]) - 8 * K;
  kit.stage.add({ ms: 320, air(g, t, f) { g.globalAlpha = fade(t, 320, 180); bolt(g, x0, y0, x1, y1, '#f0c53a', seed, f.now, 2); } });
  kit.fx.emit(10, x1, y1, { colours: ['#ffffff', '#fff4a0', '#f0c53a'], speed: 60, lift: 30, gravity: 120, life: 0.35, size: 1, glow: true });
}
