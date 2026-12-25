// The minimap, top right: the island round you, the five villages in their clans' colours, your clan's ninjas, its
// rally pings, the Moon Shrine with its ring (an arrow at the edge when it's off the map), the oni of a raid, and you.
// Under it, where you are and the way to the shrine. A click opens the whole map.

import { clanOf, regionName, regionOf } from '../../../content/fourwinds.js';
import type { CommandName } from '../../../core/commands.js';
import type { Context } from '../../../core/context.js';
import { $, esc } from '../../../core/dom.js';
import { MODE } from '../../../net/index.js';
import { GRID } from '../../../world/grid.js';
import { glide } from '../../../world/move.js';
import { dot, edgeArrow, islandPicture, moon, ring, you } from './draw.js';

/** Cells across the minimap (25 units a cell), and how often it is redrawn. */
const SPAN = 72, EVERY_MS = 100, CELL_UNITS = 25;
const COMPASS = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'];

export function installMinimap(ctx: Context): void {
  const { store, game, render, world, commands, prefs } = ctx, me = store.state.player;
  const canvas = $<HTMLCanvasElement>('#mb-canvas'), g = canvas.getContext('2d')!, region = $('#mb-region'), goal = $('#mb-goal');
  let island: HTMLCanvasElement | null = null, last = 0, caption = '';

  $('#mb').addEventListener('click', () => { if (commands.has('map' as CommandName)) (commands.run as (n: string) => void)('map'); });

  const frame = (now: number) => {
    const dpr = devicePixelRatio || 1, p = Math.max(1, Math.round(prefs.px * dpr * 0.75)), size = SPAN * p;
    if (canvas.width !== size) { canvas.width = canvas.height = size; canvas.style.width = canvas.style.height = `${size / dpr}px`; }
    island ??= islandPicture(world.terrain as never, GRID);
    const mv = store.state.movement, [mx, my] = glide(mv, now), ox = mx / CELL_UNITS - SPAN / 2, oy = my / CELL_UNITS - SPAN / 2;
    const at = (x: number, y: number): [number, number] => [(x / CELL_UNITS - ox) * p, (y / CELL_UNITS - oy) * p];
    const inside = ([x, y]: [number, number], m = 3 * p) => x >= m && y >= m && x <= size - m && y <= size - m;
    const c = size / 2, rim = c - 5 * p, toward = (x: number, y: number) => Math.atan2(y - my, x - mx);
    const pulse = 0.5 + 0.5 * Math.sin(now / 260);

    g.imageSmoothingEnabled = false;
    g.fillStyle = '#2d697b';
    g.fillRect(0, 0, size, size);
    g.drawImage(island, ox, oy, SPAN, SPAN, 0, 0, size, size);

    for (const v of game.places.villages) { const q = at(v.centre[0], v.centre[1]); if (inside(q, 0)) dot(g, q[0], q[1], 3, clanOf(game, v.clan).colour, p); }
    const hv = at(game.places.hidden.centre[0], game.places.hidden.centre[1]);
    if (inside(hv, 0)) dot(g, hv[0], hv[1], 3, '#f2eaf1', p);

    const s = store.state.shrine;
    if (s.known) {
      const q = at(s.x, s.y), lead = s.leader >= 0 ? clanOf(game, s.leader).colour : '#ffe18d';
      ring(g, q[0], q[1], (s.radius / CELL_UNITS) * p, lead, p, 0.55 + 0.45 * pulse);
      if (inside(q)) moon(g, q[0], q[1], 3, p, pulse);
      else edgeArrow(g, c, c, rim, toward(s.x, s.y), '#ffd95e', p, 4 + pulse);
    }

    for (const n of store.state.ninjas.all.values()) {
      if (n.id === me.id || n.flags.clan !== me.clan) continue;
      const [nx, ny] = glide(n, now), q = at(nx, ny);
      if (inside(q, 0)) dot(g, q[0], q[1], 1, clanOf(game, me.clan).colour, p);
    }

    for (const r of store.state.rally?.pings ?? []) {
      if (r.until < now) continue;
      const q = at(r.x, r.y), col = clanOf(game, me.clan).colour;
      if (inside(q)) { ring(g, q[0], q[1], (2 + ((now / 90) % 6)) * p, col, p, 1 - ((now / 90) % 6) / 6); dot(g, q[0], q[1], 2, col, p); }
      else edgeArrow(g, c, c, rim, toward(r.x, r.y), col, p, 3);
    }

    const raid = store.state.raid;
    if (raid.state === 'coming' || raid.state === 'marching') {
      const oni = [...store.state.mobs.all.values()].find((m) => m.id === raid.oni || m.kind >= 100);
      const v = game.places.villages.find((x) => x.clan === raid.clan);
      const [tx, ty] = oni ? glide(oni, now) : v ? v.centre : [mx, my];
      const q = at(tx, ty);
      if (inside(q)) { ring(g, q[0], q[1], (3 + 2 * pulse) * p, '#e0394c', p); dot(g, q[0], q[1], oni ? 3 : 2, '#e0394c', p); }
      else edgeArrow(g, c, c, rim, toward(tx, ty), '#e0394c', p, 3 + pulse);
    }

    const goal = store.state.map?.goal;
    if (goal) {
      const [x, y] = goal.at, q = at(x, y);
      if (inside(q)) ring(g, q[0], q[1], 5 * p, '#78ffe0', p, 1);
      else edgeArrow(g, c, c, rim - 7 * p, toward(x, y), '#78ffe0', p, 4);
    }
    you(g, c, c, mv.facing, me.mode === MODE.spirit ? '#79b8ce' : clanOf(game, me.clan).colour, p);
    words(mx, my, now);
  };

  const words = (x: number, y: number, now: number) => {
    const named = (world.terrain as { regionName?: (x: number, y: number) => string }).regionName?.(x, y) || regionName(regionOf(x, y));
    const s = store.state.shrine;
    let line = '';
    if (me.mode === MODE.spirit) line = `<span class="mb-spirit">A spirit: back in ${Math.max(0, Math.ceil((me.spiritUntil - now) / 1000))}s</span>`;
    else if (s.known) {
      const d = Math.hypot(s.x - x, s.y - y);
      line = d <= s.radius ? '<span class="mb-in">In the shrine\'s ring: hold it!</span>' : `Moon Shrine <b>${COMPASS[Math.round(Math.atan2(s.y - y, s.x - x) / (Math.PI / 4)) & 7]}</b> ${Math.round(d / 10) * 10} paces`;
    } else line = 'Find the Moon Shrine\'s light';
    const html = `${esc(named)}|${line}`;
    if (html === caption) return;
    caption = html;
    region.textContent = named;
    goal.innerHTML = line;
  };

  render.onFrame(80, (now) => {
    if (!me.joined || now - last < EVERY_MS) return;
    last = now;
    frame(now);
  });
}
