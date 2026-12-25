// The season board (K): each clan's shrines taken, KOs and banners flying now, its Kage crowned over its portrait,
// your clan marked; the wheel of the elements (who your jutsu hits hardest and who hits you), and your own record.

import { clanOf, hunterOf, nextRank, preyOf, rankName, spriteName } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import { $, esc, maybe } from '../../core/dom.js';
import { faceArt } from '../../render/sprites.js';
import { icon, ICONS } from '../../ui/icons.js';

declare module '../../ui/panels.js' {
  interface GamePanels { war: void }
}

declare module '../../core/commands.js' {
  interface GameCommands { war: () => void }
}

const SPOTS = [[50, 14], [86, 50], [50, 86], [14, 50]] as const;
const ORDINAL = ['1st', '2nd', '3rd', '4th'];

function wheel(ctx: Context): string {
  const { game, store } = ctx, me = store.state.player, order = [0];
  while (order.length < 4) order.push(clanOf(game, order[order.length - 1]!).beats & 3);
  const arrows = order.map((c, i) => {
    const [x0, y0] = SPOTS[i]!, [x1, y1] = SPOTS[(i + 1) % 4]!, a = Math.atan2(y1 - y0, x1 - x0);
    const mx = x0 + (x1 - x0) * 0.55, my = y0 + (y1 - y0) * 0.55, tip = (d: number, t: number) => `${mx + Math.cos(a + t) * d},${my + Math.sin(a + t) * d}`;
    return `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" stroke="${clanOf(game, c).colour}" stroke-width="2.5" stroke-dasharray="4 2"/>`
      + `<polygon points="${tip(6, 0)} ${tip(5, 2.4)} ${tip(5, -2.4)}" fill="${clanOf(game, c).colour}" stroke="#2c1c19" stroke-width="0.8"/>`;
  }).join('');
  const nodes = order.map((c, i) => {
    const k = clanOf(game, c), [x, y] = SPOTS[i]!;
    return `<span class="wb-node${c === me.clan ? ' mine' : ''}" style="--c:${k.colour};left:${x}%;top:${y}%" title="${esc(k.name)}: ${esc(k.jutsu)}">${esc(k.name)}</span>`;
  }).join('');
  return `<svg viewBox="0 0 100 100" aria-hidden="true">${arrows}</svg>${nodes}`;
}

export function installBoard(ctx: Context): void {
  const { bus, commands, game, store, ui } = ctx, s = store.state.shrine, me = store.state.player;
  commands.register('war', () => ui.panels.toggle('war'));
  const el = maybe('#war');
  if (!el) return;
  const lead = $('#war-lead', el), clans = $('#war-clans', el), ring = $('#war-cycle .wb-ring', el), cycleNote = $('#war-cycle .wb-note', el);
  const stats = $('#war-me .wb-stats', el), bar = $('#war-me .wb-next', el), meNote = $('#war-me .wb-note', el);

  const render = () => {
    const season = s.season, banners = [0, 0, 0, 0];
    for (const c of s.banners) if (c >= 0) banners[c & 3]!++;
    const score = (c: number) => (season.shrines[c] ?? 0) * 1000 + banners[c]! * 10 + (season.kos[c] ?? 0) / 1000;
    const places = [0, 1, 2, 3].sort((a, b) => score(b) - score(a));
    const top = places[0]!, any = (season.shrines[top] ?? 0) + banners[top]! > 0;
    lead.textContent = !any ? 'The season is young. Take the first shrine!' : top === me.clan ? `${clanOf(game, top).name} leads the season. Keep it!` : `${clanOf(game, top).name} leads the season. Bring them down!`;
    lead.style.color = any ? clanOf(game, top).colour : '';
    clans.innerHTML = game.clans.map((k) => {
      const c = k.id & 3, kage = season.kages[c] ?? '', place = places.indexOf(c);
      return `<div class="wb-clan${c === me.clan ? ' mine' : ''}${place === 0 && any ? ' first' : ''}" style="--c:${k.colour}">
        <span class="wb-place">${ORDINAL[place]}</span>${c === me.clan ? '<span class="wb-you">You</span>' : ''}
        <span class="wb-face${kage ? '' : ' empty'}"><i class="wb-crown"></i><img class="px" src="${faceArt(spriteName(k.sprite))}" alt=""></span>
        <b class="wb-name">${esc(k.name)}</b>
        <span class="wb-kage">${kage ? `Kage ${esc(kage)}` : 'No Kage yet'}</span>
        <span class="wb-nums">${icon(ICONS.moon, 24)}<span title="Shrines taken this season">${season.shrines[c] ?? 0}</span>
          ${icon(ICONS.shuriken, 24)}<span title="Knockouts this season">${season.kos[c] ?? 0}</span>
          ${icon(ICONS.stamp, 24)}<span title="Banners flying now">${banners[c]}</span></span>
      </div>`;
    }).join('');
    ring.innerHTML = wheel(ctx);
    const mine = clanOf(game, me.clan), prey = preyOf(game, me.clan), hunter = hunterOf(game, me.clan), j = game.combat.jutsu;
    cycleNote.innerHTML = `Your ${esc(mine.jutsu)} hits <b style="color:${prey.colour}">${esc(prey.name)}</b> x${j.prey_mult}. `
      + `It hits <b style="color:${hunter.colour}">${esc(hunter.name)}</b> x${j.hunter_mult}. Duels are neutral.`;
    const next = nextRank(game, me.merit);
    stats.innerHTML = [['Rank', rankName(game, me.rank)], ['Merit', me.merit], ['Knockouts', me.kos], ['Shrines taken', me.shrines], ['KO streak', me.streak]]
      .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
    const from = game.ranks[me.rank]?.merit ?? 0, span = next ? (next.rank.merit ?? 0) - from : 0;
    const pct = next && span > 0 ? Math.max(0, Math.min(100, (100 * (me.merit - from)) / span)) : 100;
    bar.style.setProperty('--pct', `${pct}%`);
    meNote.textContent = next ? `${next.need} merit to ${next.rank.name}` : 'Top of the ranks: become your clan\'s Kage this season.';
  };

  ui.panels.register({ id: 'war', open: render });
  const again = () => { if (ui.panels.isOpen('war')) render(); };
  for (const e of ['shrine:season', 'shrine:banners', 'player:profile', 'player:rank'] as const) bus.on(e, again);
}
