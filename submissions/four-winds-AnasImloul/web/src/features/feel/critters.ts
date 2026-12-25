// Village life, on this client only: chickens pecking, cats and a dog idling and wandering, a cow or two grazing near
// each village square and the Hidden Village, scattering when a ninja runs at them; and warm lantern light pooled on
// the squares, flickering. Seeded, so everyone's village looks alike; only those near you are moved and drawn.

import type { Point } from '../../content/data.js';
import type { Context } from '../../core/context.js';
import { glowAt } from '../../render/fx.js';
import { drawAnimal, shadow, SPRITE_SCALE } from '../../render/sprites.js';
import { UNIT } from '../../world/grid.js';
import { allows, glide } from '../../world/move.js';
import { ninjaAt } from '../ninjas/index.js';

declare module '../../core/events.js' {
  interface GameEvents {
    /** A village critter took fright (a chicken squawks). */
    'feel:startled': { name: string; at: Point };
  }
}

type Mode = 'idle' | 'walk' | 'peck' | 'flee';
interface Critter { name: string; home: Point; x: number; y: number; tx: number; ty: number; speed: number; mode: Mode; until: number; right: boolean; t0: number; scaredAt: number }

/** Who lives in a village: sheet name, how many, walking speed (units a second). */
const FOLK: [string, number, number][] = [['Chicken', 4, 22], ['Cat', 1, 26], ['CatOrange', 1, 26], ['Dog', 1, 34], ['Cow', 1, 9]];
const ROAM = 300, NEAR = 1100, FRIGHT = 60;

/** A small seeded random (mulberry32). */
const seeded = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

export function installCritters({ store, render, game, world, bus }: Context): void {
  const me = store.state.player, squares: Point[] = [...game.places.villages.map((v) => v.centre), game.places.hidden.centre];
  const rand = seeded(4141), critters: Critter[] = [];
  const open = (x: number, y: number) => allows(world.terrain.mask, x, y, 0) === 1;

  squares.forEach((home, v) => {
    for (const [name, n, speed] of FOLK) for (let i = 0; i < n; i++) {
      if (name === 'Cow' && v % 2) continue;
      let x = home[0], y = home[1];
      for (let tries = 0; tries < 8; tries++) {
        const a = rand() * Math.PI * 2, d = 100 + rand() * (ROAM - 100);
        x = home[0] + Math.cos(a) * d; y = home[1] + Math.sin(a) * d;
        if (open(x, y)) break;
      }
      critters.push({ name, home, x, y, tx: x, ty: y, speed, mode: 'idle', until: rand() * 3000, right: rand() < 0.5, t0: 0, scaredAt: 0 });
    }
  });

  const decide = (c: Critter, now: number) => {
    const r = Math.random();
    c.t0 = now;
    if (c.name === 'Chicken' && r < 0.4) { c.mode = 'peck'; c.until = now + 800 + Math.random() * 1600; return; }
    if (r < 0.75) { c.mode = 'idle'; c.until = now + 1200 + Math.random() * (c.name === 'Cow' ? 6000 : 3000); return; }
    const a = Math.random() * Math.PI * 2, d = 40 + Math.random() * 120;
    let tx = c.x + Math.cos(a) * d, ty = c.y + Math.sin(a) * d;
    if (Math.hypot(tx - c.home[0], ty - c.home[1]) > ROAM) { tx = c.home[0] + (tx - c.home[0]) * 0.5; ty = c.home[1] + (ty - c.home[1]) * 0.5; }
    if (!open(tx, ty)) { c.mode = 'idle'; c.until = now + 1000; return; }
    Object.assign(c, { tx, ty, mode: 'walk', until: now + 8000 });
  };

  let lastFright = 0, last = 0;
  const fright = (now: number, near: Critter[]) => {
    if (now - lastFright < 200) return;
    lastFright = now;
    const all = store.state.ninjas.all;
    for (const c of near) {
      if (c.mode === 'flee' || c.name === 'Cow') continue;
      for (const n of all.values()) {
        const [nx, ny] = ninjaAt(n, now), dx = c.x - nx, dy = c.y - ny, d = Math.hypot(dx, dy);
        if (d > FRIGHT || d < 0.01) continue;
        if (n.movedAt && now - n.movedAt > 600) continue;
        const k = 70 / d;
        Object.assign(c, { tx: c.x + dx * k, ty: c.y + dy * k, mode: 'flee', until: now + 900, t0: now });
        if (now - c.scaredAt > 2500) { c.scaredAt = now; bus.emit('feel:startled', { name: c.name, at: [c.x, c.y] }); }
        break;
      }
    }
  };

  const move = (c: Critter, now: number, dt: number) => {
    if (now >= c.until) { decide(c, now); return; }
    if (c.mode !== 'walk' && c.mode !== 'flee') return;
    const dx = c.tx - c.x, dy = c.ty - c.y, d = Math.hypot(dx, dy), step = c.speed * (c.mode === 'flee' ? 3 : 1) * dt;
    if (d < 2) { decide(c, now); return; }
    const nx = c.x + (dx / d) * Math.min(d, step), ny = c.y + (dy / d) * Math.min(d, step);
    if (!open(nx, ny)) { c.mode = 'idle'; c.until = now + 800; return; }
    c.x = nx; c.y = ny;
    if (Math.abs(dx) > 0.5) c.right = dx > 0;
  };

  const frame = (c: Critter, now: number) => {
    const t = now - c.t0;
    if (c.mode === 'walk' || c.mode === 'flee') return Math.floor(t / (c.mode === 'flee' ? 90 : 180)) & 1;
    if (c.mode === 'peck') return Math.floor(t / 260) & 1;
    return Math.floor((t + c.home[0]) / 1400) % 5 === 0 ? 1 : 0;
  };

  let near: Critter[] = [];
  render.update(60, (now) => {
    const dt = Math.min(0.1, last ? (now - last) / 1000 : 0);
    last = now;
    if (!me.joined) { near = []; return; }
    const [mx, my] = glide(store.state.movement, now);
    near = critters.filter((c) => Math.abs(c.x - mx) < NEAR && Math.abs(c.y - my) < NEAR);
    fright(now, near);
    for (const c of near) move(c, now, dt);
  });

  render.add('sprites', 26, (f) => {
    for (const c of near) {
      const x = c.x * UNIT, y = c.y * UNIT, hop = c.mode === 'flee' && c.name === 'Chicken' ? -Math.abs(Math.sin((f.now - c.t0) / 70)) * 3 * SPRITE_SCALE : 0;
      f.sprites.push({ base: y, paint: (g) => { shadow(g, x, y, (c.name === 'Cow' ? 9 : 5) * SPRITE_SCALE); drawAnimal(g, c.name, x, y + hop, c.right, frame(c, f.now)); } });
    }
  });

  /** Lantern light on the squares: a ring of warm pools around each, breathing out of step. */
  const lamps: Point[] = squares.flatMap(([x, y]) => [0, 1, 2, 3, 4, 5].map((i): Point => [x + Math.cos(i * 1.047 + 0.4) * 110, y + Math.sin(i * 1.047 + 0.4) * 80]));
  render.add('air', 30, (f) => {
    if (!me.joined) return;
    const v = f.view, g = f.g, was = g.globalCompositeOperation;
    g.globalCompositeOperation = 'lighter';
    lamps.forEach(([lx, ly], i) => {
      const x = lx * UNIT, y = ly * UNIT;
      if (x < v.x - 40 || x > v.x + v.w + 40 || y < v.y - 40 || y > v.y + v.h + 40) return;
      const flick = 0.75 + 0.15 * Math.sin(f.now / 230 + i * 1.7) + 0.1 * Math.sin(f.now / 71 + i);
      glowAt(g, x, y, 26 * SPRITE_SCALE * flick, `rgb(255 170 80 / ${0.16 * flick})`);
    });
    g.globalCompositeOperation = was;
  });
}
