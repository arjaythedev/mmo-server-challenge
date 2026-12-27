// The Moon Shrine on the ground: the hall with its moon orb, the torii and two stone lanterns, the 200-unit ring in
// moonlight (or in the leading clan's colour, ringed by each clan's share), a shaft of moonlight over it, the beam
// when it rises and the burst when its bell rings.

import type { Context } from '../../core/context.js';
import { CELL } from '../../world/grid.js';
import { glowAt } from '../../render/fx.js';
import type { Painter } from '../../render/painter.js';
import type { Sprite } from '../../render/renderer.js';
import { colourOf, K, MOON, MOON_DEEP, MOON_GOLD, px } from './look.js';
import { bellLeft, meterLive, shares } from './model.js';

export interface SiteArt { torii: HTMLImageElement; hall: HTMLImageElement; altar: HTMLImageElement }

const TAU = Math.PI * 2, RISE_MS = 4200;

function lantern(g: Painter, x: number, y: number): void {
  const s = K, r = (a: number, b: number, w: number, h: number, c: string) => { g.fillStyle = c; g.fillRect(Math.round(x + a * s), Math.round(y + b * s), w * s, h * s); };
  r(-3, -1, 7, 2, '#5b5560');
  r(-1, -6, 3, 5, '#8e8794');
  r(-3, -11, 7, 5, '#8e8794');
  r(-2, -10, 5, 3, '#ffe9a8');
  r(-4, -13, 9, 2, '#6c6672');
  r(-1, -14, 3, 1, '#6c6672');
}

/** A prop with its foot centred at (x, base), drawn whole at scale 1 so a tall one fades when someone is behind it. */
function prop(img: HTMLImageElement, x: number, base: number): Sprite {
  const w = img.width * K, h = img.height * K, left = Math.round(x - w / 2), top = Math.round(base - h);
  return K === 1 ? { base, img, x: left, y: top } : { base, paint: (g) => g.drawImage(img, left, top, w, h) };
}

export function installSite(ctx: Context, art: SiteArt): void {
  const { bus, render, effects, store } = ctx, s = store.state.shrine;
  // The capture ring follows the server point. The hall and gate stay aligned with the platform.
  const court = () => {
    const b = ctx.world.terrain.buildingAt(s.x, s.y);
    if (!b) return { x: px(s.x), y: px(s.y) };
    const [left, top, width, height, depth] = b;
    return { x: (left + width / 2) * CELL, y: (top + height - depth / 2) * CELL };
  };
  let rose = -1e9, takenAt = -1e9, takenColour = MOON;

  const near = (f: { view: { x: number; y: number; w: number; h: number } }, x: number, y: number, m: number) =>
    x > f.view.x - m && x < f.view.x + f.view.w + m && y > f.view.y - m && y < f.view.y + f.view.h + m;

  render.add('ground', 22, (f) => {
    if (!s.known) return;
    const x = px(s.x), y = px(s.y), r = px(s.radius);
    if (!near(f, x, y, r + 8)) return;
    const g = f.g, now = f.now, live = meterLive(s, now), lead = live ? s.leader : -1;
    const colour = colourOf(ctx, lead), soon = bellLeft(s, now) < 10_000, beat = soon ? 0.5 + 0.5 * Math.sin(now / 110) : 0;
    g.save();
    const disc = g.createRadialGradient(x, y, r * 0.2, x, y, r);
    disc.addColorStop(0, 'rgb(220 232 255 / 0.10)');
    disc.addColorStop(1, lead >= 0 ? `${colour}33` : 'rgb(170 190 255 / 0.16)');
    g.fillStyle = disc;
    g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
    g.lineCap = 'butt';
    const spin = now / 5200, dashes = 36;
    g.strokeStyle = colour;
    g.globalAlpha = 0.75 + 0.25 * beat;
    g.lineWidth = 2 * K;
    for (let i = 0; i < dashes; i++) {
      const a = spin + (i / dashes) * TAU;
      g.beginPath(); g.arc(x, y, r, a, a + TAU / dashes * 0.55); g.stroke();
    }
    g.globalAlpha = 0.5;
    g.lineWidth = K;
    g.beginPath(); g.arc(x, y, r - 5 * K, 0, TAU); g.stroke();
    g.fillStyle = MOON;
    for (let i = 0; i < 8; i++) {
      const a = -spin * 1.7 + (i / 8) * TAU, gx = x + Math.cos(a) * (r - 11 * K), gy = y + Math.sin(a) * (r - 11 * K);
      g.globalAlpha = 0.55 + 0.35 * Math.sin(now / 300 + i);
      g.fillRect(Math.round(gx - K), Math.round(gy - 2 * K), 2 * K, 4 * K);
      g.fillRect(Math.round(gx - 2 * K), Math.round(gy - K), 4 * K, 2 * K);
    }
    if (live) {
      let a = -Math.PI / 2;
      g.globalAlpha = 0.95;
      g.lineWidth = 3 * K;
      shares(s.points).forEach((share, c) => {
        if (share <= 0) return;
        g.strokeStyle = colourOf(ctx, c);
        g.beginPath(); g.arc(x, y, r + 4 * K, a, a + share * TAU); g.stroke();
        a += share * TAU;
      });
    }
    if (soon) {
      g.globalAlpha = 0.35 * beat;
      g.strokeStyle = MOON_GOLD;
      g.lineWidth = 3 * K;
      g.beginPath(); g.arc(x, y, r * (0.3 + 0.7 * ((now % 1000) / 1000)), 0, TAU); g.stroke();
    }
    g.restore();
  });

  render.add('sprites', 30, (f) => {
    if (!s.known) return;
    const { x, y } = court();
    if (!near(f, x, y, 120 * K)) return;
    const hy = y - 40 * K, ty = y + 64 * K;
    f.sprites.push(prop(art.hall, x, hy), prop(art.altar, x, y - 35 * K), prop(art.torii, x, ty));
    for (const side of [-1, 1]) {
      const lx = x + side * 30 * K, ly = y + 60 * K;
      f.sprites.push({ base: ly, paint: (g) => lantern(g, lx, ly) });
    }
  });

  render.add('air', 30, (f) => {
    if (!s.known) return;
    const { x, y } = court(), g = f.g, now = f.now;
    const since = now - rose, rising = since < RISE_MS;
    if (!rising && !near(f, x, y, 160 * K)) return;
    g.save();
    g.globalCompositeOperation = 'lighter';
    const top = f.view.y - 20, shaft = rising ? 1 - since / RISE_MS : 0;
    const w = (14 + 30 * shaft) * K, beam = g.createLinearGradient(0, top, 0, y);
    beam.addColorStop(0, 'rgb(180 200 255 / 0)');
    beam.addColorStop(0.75, `rgb(200 215 255 / ${0.10 + 0.45 * shaft})`);
    beam.addColorStop(1, `rgb(240 246 255 / ${0.18 + 0.6 * shaft})`);
    g.fillStyle = beam;
    const sway = Math.sin(now / 900) * K;
    g.fillRect(Math.round(x - w / 2 + sway), top, Math.round(w), Math.max(0, y - top));
    g.globalAlpha = 0.5 + 0.2 * Math.sin(now / 400);
    glowAt(g, x, y - 49 * K, 18 * K, MOON_DEEP);
    for (const side of [-1, 1]) {
      g.globalAlpha = 0.55 + 0.25 * Math.sin(now / 90 + side * 3);
      glowAt(g, x + side * 30 * K, y + 51 * K, 9 * K, '#ffc860');
    }
    const flare = now - takenAt;
    if (flare < 2500) {
      g.globalAlpha = 1 - flare / 2500;
      glowAt(g, x, y, (40 + flare / 20) * K, takenColour);
    }
    g.restore();
  });

  let motes = 0;
  render.update(30, (now) => {
    if (!s.known || now < motes || !meterLive(s, now)) return;
    motes = now + 260;
    const a = Math.random() * TAU, d = Math.random() * px(s.radius);
    effects.emit(1, px(s.x) + Math.cos(a) * d, px(s.y) + Math.sin(a) * d, { colours: [MOON, colourOf(ctx, s.leader)], speed: 4, lift: 14, gravity: -6, life: 2, size: K, glow: true, twinkle: 6, floor: false });
  });

  bus.on('shrine:rose', ({ x, y }) => {
    rose = performance.now();
    const gx = px(x), gy = px(y);
    effects.pillar(gx, gy, 260 * K, 40 * K, 2.6, '#cfe0ff');
    effects.ring(gx, gy, 6 * K, px(s.radius), 1.4, MOON, 3);
    effects.flash(gx, gy, 60 * K, 1.2, MOON_DEEP);
    effects.emit(50, gx, gy - 10 * K, { colours: ['#ffffff', MOON, MOON_DEEP], speed: 60, lift: 120, gravity: 20, drag: 1.2, life: 2.2, size: K, glow: true, twinkle: 8, floor: false });
  });

  bus.on('shrine:taken', ({ clan }) => {
    takenAt = performance.now();
    takenColour = colourOf(ctx, clan);
    const gx = px(s.x), gy = px(s.y);
    effects.ring(gx, gy, 4 * K, px(s.radius) * 1.2, 1.2, takenColour, 4);
    effects.ring(gx, gy, 2 * K, px(s.radius) * 0.7, 0.9, MOON_GOLD, 2);
    effects.pillar(gx, gy, 200 * K, 30 * K, 1.8, takenColour);
    effects.emit(80, gx, gy - 6 * K, { colours: [takenColour, MOON_GOLD, '#ffffff'], speed: 110, lift: 140, gravity: 120, drag: 0.6, life: 2.4, size: 2 * K, twinkle: 10, floor: true });
  });
}
