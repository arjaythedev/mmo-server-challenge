// The banner map under the minimap: the island's 16 regions in a 4 x 4, each in the colour of the clan whose banner
// flies over it, the shrine's region ringed in moonlight, yours dotted, cells flashing as banners change hands, and
// each clan's count beneath. A click opens the war board. If the world map takes banners ('map.banners'), it gets them.

import { clanOf, regionName, regionOf } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import { $, maybe, replay } from '../../core/dom.js';
import { glide } from '../../world/move.js';

declare module '../../core/commands.js' {
  interface GameCommands { 'map.banners': (regions: readonly number[]) => void }
}

export function installStrip(ctx: Context): void {
  const { bus, commands, game, render, store } = ctx, s = store.state.shrine, me = store.state.player;
  const toMap = () => { if (commands.has('map.banners')) commands.run('map.banners', s.banners); };
  bus.on('shrine:banners', toMap);
  bus.on('player:joined', toMap);
  setTimeout(toMap, 0);

  const el = maybe('#war-strip');
  if (!el) return;
  const grid = $('.ws-grid', el), counts = $('.ws-counts', el);
  grid.innerHTML = Array.from({ length: 16 }, () => '<i class="ws-cell"></i>').join('');
  counts.innerHTML = game.clans.map((c) => `<span class="ws-count" style="color:${c.colour}" title="${c.name}"><i></i><b>0</b></span>`).join('');
  const cells = [...grid.children] as HTMLElement[], tallies = [...counts.children] as HTMLElement[];
  el.addEventListener('click', () => commands.run('war'));
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') commands.run('war'); });

  const paint = () => {
    const n = [0, 0, 0, 0];
    cells.forEach((cell, r) => {
      const c = s.banners[r] ?? -1;
      if (c >= 0) n[c & 3]!++;
      cell.style.setProperty('--c', c >= 0 ? clanOf(game, c).colour : '');
      cell.classList.toggle('held', c >= 0);
      cell.classList.toggle('mine', c >= 0 && c === me.clan);
      cell.title = `${regionName(r)}: ${c >= 0 ? `${clanOf(game, c).name} banner` : 'no banner yet'}`;
    });
    tallies.forEach((t, c) => { t.querySelector('b')!.textContent = String(n[c]); t.classList.toggle('mine', c === me.clan); });
  };
  paint();
  bus.on('shrine:banners', ({ changed }) => { paint(); for (const r of changed) if (cells[r]) replay(cells[r], 'flash'); });
  bus.on('player:profile', paint);

  let shrineAt = -1, youAt = -1;
  render.onFrame(25, (now) => {
    const sr = s.known ? regionOf(s.x, s.y) : -1;
    if (sr !== shrineAt) { cells[shrineAt]?.classList.remove('shrine'); cells[sr]?.classList.add('shrine'); shrineAt = sr; }
    const at = me.joined ? glide(store.state.movement, now) : null, yr = at ? regionOf(at[0], at[1]) : -1;
    if (yr !== youAt) { cells[youAt]?.classList.remove('you'); cells[yr]?.classList.add('you'); youAt = yr; }
  });
}
