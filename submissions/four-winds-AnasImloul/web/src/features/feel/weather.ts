// Weather where you stand (model.ts weatherAt), drawn over the world: snow and a pale mist in the north, cherry
// petals drifting in the east, ash falling and embers rising near the volcano, rain with splashes and fog over the
// Yokai Marsh, a few leaves on the wind elsewhere. The pack's particle strips (render/ninja/fx/Particle), pooled and
// capped, spawned only in view; fewer with calm motion.

import type { Context } from '../../core/context.js';
import type { Painter } from '../../render/painter.js';
import { drawStrip, sheet, SPRITE_SCALE } from '../../render/sprites.js';
import { glide } from '../../world/move.js';
import { weatherAt, type Mix } from './model.js';

type Kind = 'snow' | 'petal' | 'leaf' | 'rain' | 'splash' | 'ash' | 'ember';

interface Bit { kind: Kind; x: number; y: number; vx: number; vy: number; age: number; life: number; frame: number; sway: number }

/** Each kind's strip (path, frame width, frames, frames a second; 0: a fixed frame picked at birth). */
const STRIP: Partial<Record<Kind, [string, number, number, number]>> = {
  snow: ['fx/Particle/Snow.png', 8, 7, 0], petal: ['fx/Particle/LeafPink.png', 12, 6, 6], leaf: ['fx/Particle/Leaf.png', 12, 6, 6],
  rain: ['fx/Particle/Rain.png', 8, 3, 12], splash: ['fx/Particle/RainOnFloor.png', 8, 3, 12], ember: ['fx/Particle/Fire.png', 12, 8, 10],
};

/** Births a second at full strength. */
const RATE: Record<keyof Mix, number> = { snow: 45, petals: 14, ash: 22, rain: 110, leaves: 4 };
const CAP = 260, FOG = 'fx/Environment/Fog.png';

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

export function installWeather({ store, render, prefs, game }: Context): void {
  const me = store.state.player, bits: Bit[] = [], owed: Record<keyof Mix, number> = { snow: 0, petals: 0, ash: 0, rain: 0, leaves: 0 };
  let mix: Mix = { snow: 0, petals: 0, ash: 0, rain: 0, leaves: 0 }, last = 0, fogX = 0;

  const born = (kind: Kind, x: number, y: number): Bit => {
    const b: Bit = { kind, x, y, vx: 0, vy: 0, age: 0, life: 4, frame: 0, sway: rnd(0, 6.28) };
    switch (kind) {
      case 'snow': Object.assign(b, { vx: rnd(-6, 6), vy: rnd(12, 26), life: rnd(4, 7), frame: Math.floor(rnd(0, 4)) }); break;
      case 'petal': case 'leaf': Object.assign(b, { vx: rnd(-28, -14), vy: rnd(8, 18), life: rnd(4, 6) }); break;
      case 'rain': Object.assign(b, { vx: -30, vy: rnd(240, 300), life: rnd(0.25, 0.7) }); break;
      case 'splash': Object.assign(b, { life: 0.25 }); break;
      case 'ash': Object.assign(b, { vx: rnd(-5, 5), vy: rnd(6, 14), life: rnd(4, 7) }); break;
      case 'ember': Object.assign(b, { vx: rnd(-6, 6), vy: rnd(-30, -16), life: rnd(1, 2) }); break;
    }
    return b;
  };

  const spawn = (key: keyof Mix, dt: number, v: { x: number; y: number; w: number; h: number }) => {
    owed[key] += RATE[key] * mix[key] * dt * (prefs.get('reducedMotion') ? 0.35 : 1);
    while (owed[key] >= 1) {
      owed[key] -= 1;
      if (bits.length >= CAP) { owed[key] = 0; return; }
      const x = rnd(v.x - 16, v.x + v.w + 16), y = rnd(v.y - 16, v.y + v.h);
      if (key === 'snow') bits.push(born('snow', x, y));
      else if (key === 'petals') bits.push(born('petal', x, y));
      else if (key === 'leaves') bits.push(born('leaf', x, y));
      else if (key === 'rain') bits.push(born('rain', x, y));
      else bits.push(born(Math.random() < 0.3 ? 'ember' : 'ash', x, Math.random() < 0.3 ? rnd(v.y + v.h * 0.5, v.y + v.h + 8) : y));
    }
  };

  const draw = (g: Painter, b: Bit, t: number) => {
    const fade = Math.min(1, b.age / 0.4, (b.life - b.age) / 0.5);
    if (fade <= 0) return;
    g.globalAlpha = fade * (b.kind === 'ember' ? 0.8 : b.kind === 'rain' ? 0.6 : 0.9);
    if (b.kind === 'ash') { g.fillStyle = '#5a5250'; g.fillRect(Math.round(b.x), Math.round(b.y), SPRITE_SCALE, SPRITE_SCALE); return; }
    const s = STRIP[b.kind]!, n = s[3] ? Math.floor((t + b.sway) * s[3]) : b.frame;
    drawStrip(g, s[0], s[1], n, b.x, b.y, SPRITE_SCALE);
  };

  /** A tinted veil and drifting fog over the view, for rain, snow and ash. */
  const veil = (g: Painter, v: { x: number; y: number; w: number; h: number }, dt: number) => {
    const tint: [string, number][] = [['20 30 52', 0.16 * mix.rain], ['220 232 255', 0.07 * mix.snow], ['110 40 18', 0.09 * mix.ash]];
    for (const [rgb, a] of tint) if (a > 0.005) { g.fillStyle = `rgb(${rgb} / ${a})`; g.fillRect(v.x, v.y, v.w, v.h); }
    const fogA = Math.max(0.3 * mix.rain, 0.14 * mix.snow), img = fogA > 0.01 ? sheet(FOG) : null;
    if (!img) return;
    fogX = (fogX + dt * (prefs.get('reducedMotion') ? 2 : 8)) % (img.naturalWidth * 2);
    const w = img.naturalWidth * 2, h = img.naturalHeight * 2, x0 = Math.floor((v.x - fogX) / w) * w + fogX, y0 = Math.floor(v.y / h) * h;
    g.globalAlpha = fogA;
    for (let x = x0; x < v.x + v.w; x += w) for (let y = y0; y < v.y + v.h; y += h) g.drawImage(img, x, y, w, h);
    g.globalAlpha = 1;
  };

  render.add('air', 70, (f) => {
    if (!me.joined) { bits.length = 0; return; }
    const dt = Math.min(0.1, last ? (f.now - last) / 1000 : 0), t = f.now / 1000, v = f.view, g = f.g;
    last = f.now;
    const aim = weatherAt(glide(store.state.movement, f.now), game.yokai.marsh), k = Math.min(1, dt * 0.8);
    mix = { snow: mix.snow + (aim.snow - mix.snow) * k, petals: mix.petals + (aim.petals - mix.petals) * k, ash: mix.ash + (aim.ash - mix.ash) * k, rain: mix.rain + (aim.rain - mix.rain) * k, leaves: mix.leaves + (aim.leaves - mix.leaves) * k };
    for (const key of Object.keys(RATE) as (keyof Mix)[]) spawn(key, dt, v);
    veil(g, v, dt);
    const keep: Bit[] = [];
    for (const b of bits) {
      b.age += dt;
      b.x += (b.vx + (b.kind === 'snow' || b.kind === 'ash' ? Math.sin(t * 1.3 + b.sway) * 8 : b.kind === 'petal' || b.kind === 'leaf' ? Math.sin(t * 2 + b.sway) * 12 : 0)) * dt;
      b.y += b.vy * dt;
      const out = b.x < v.x - 40 || b.x > v.x + v.w + 40 || b.y < v.y - 40 || b.y > v.y + v.h + 40;
      if (b.age < b.life && !out) keep.push(b);
      else if (b.kind === 'rain' && !out) keep.push(born('splash', b.x, b.y));
    }
    bits.length = 0;
    bits.push(...keep);
    const add = g.globalCompositeOperation;
    for (const b of bits) {
      g.globalCompositeOperation = b.kind === 'ember' ? 'lighter' : add;
      draw(g, b, t);
    }
    g.globalCompositeOperation = add;
    g.globalAlpha = 1;
  });
}
