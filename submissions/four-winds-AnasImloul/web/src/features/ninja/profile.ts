import { clanOf, rankName, spriteName } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import { esc } from '../../core/dom.js';
import type { Account } from '../../net/index.js';
import { charName, faceArt } from '../../render/sprites.js';
import { icon, ICONS } from '../../ui/icons.js';
import { drawBadge, games } from '../../ui/standings.js';

export function profile(panel: HTMLElement, { game, store }: Context, account: Account) {
  const me = store.state.player, clan = clanOf(game, me.clan);
  const portrait = faceArt(charName(spriteName(game.outfits[me.outfit]?.sprite ?? clan.sprite)));
  const stat = (art: string, label: string, value: number) =>
    `<div>${icon(art, 24)}<span>${label}</span><b>${value.toLocaleString()}</b></div>`;
  panel.innerHTML = `<div class="nj-grid"><section>
    <div class="nj-sky"><canvas width="144" height="66"></canvas><img class="px" src="${portrait}" alt=""></div>
    <h2>${esc(me.name)}</h2><p class="clan${me.clan & 3}">${esc(clan.name)} · ${esc(rankName(game, me.rank))}</p>
    <article>${stat(ICONS.merit, 'Merit', me.merit)}${stat(ICONS.shuriken, 'KOs', me.kos)}${stat(ICONS.stamp, 'Shrines', me.shrines)}</article>
    </section><section><h3>${icon(ICONS.cup, 32)} Dojo records</h3>
    ${games.map(([id, title,, color]) => `<div class="nj-row"><canvas width="16" height="16"></canvas><span>${title}</span>
      <b style="color:${color}">${account.scores[id]?.toLocaleString() || '·'}</b></div>`).join('')}
    <small>Personal bests verified on the island</small></section></div>
    <button class="nj-foot" data-go="recovery">${icon(ICONS.key, 26)}${!account.enabled ? 'Session only' : account.protected ?
      'Recovery key active' : 'Protect your ninja'}<span>Recovery ›</span></button>`;
  panel.querySelectorAll<HTMLCanvasElement>('.nj-row canvas').forEach((el, i) => drawBadge(el, games[i]));
  const g = panel.querySelector('canvas')!.getContext('2d')!;
  const rect = (color: string, x: number, y: number, w: number, h: number) => {
    g.fillStyle = color;
    g.fillRect(x, y, w, h);
  };
  ['#29244e','#403264','#634279','#995481','#db7282','#ffad85'].forEach((c, i) => rect(c, 0, i * 8, 144, 9));
  for (let i = 0; i < 31; i++) rect('#ffddbc', i * 41 % 144, i * i % 23, 1, 1);
  for (let y = -10; y <= 10; y++) {
    const r = Math.round(Math.sqrt(105 - y * y));
    rect('#ffe098', 111 - r, 22 + y, r * 2, 1);
  }
  for (let x = 0; x < 144; x++) {
    rect('#713e66', x, Math.round(42 + 7 * Math.sin(x / 8)), 1, 30);
    rect('#392d55', x, Math.round(50 - 6 * Math.cos(x / 7)), 1, 24);
  }
  for (let i = 0; i < 3; i++) {
    const y = 24 + i * 10;
    rect('#211e39', 17 - i, y, 10 + i * 2, 14);
    for (let j = 0; j < 5; j++) rect('#211e39', 22 - j * 2 - i, y + j, 2 + j * 4 + i * 2, 2);
    for (let j = 0; j < 3; j++) rect('#ffd482', 18 + j * 3, y + 6, 2, 2);
  }
  rect('#211e39', 22, 16, 1, 10);
  for (let x = 0; x < 144; x++) rect('#191b32', x, 54 + Math.round(5 * Math.sin(x / 6)), 1, 20);
}
