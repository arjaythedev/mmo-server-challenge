// The news feed, left under the vitals: who knocked out whom (names in their clans' colours, bounties in gold),
// bounties raised and claimed, raids, fallen oni and duels. The rare big ones get a banner too.

import { clanOf } from '../../../content/fourwinds.js';
import { faceArt } from '../../../render/sprites.js';
import type { Context } from '../../../core/context.js';
import { $, esc } from '../../../core/dom.js';
import { ICONS, icon } from '../../../ui/icons.js';
import type { News } from '../model.js';

const LINES = 5, STAY_MS = 9000, BIG_STAY_MS = 14000;
const SKULL = faceArt('Skull');

export function installNews({ bus, game, ui }: Context): void {
  const box = $('#news');

  const who = (name: string, clan: number) => `<b style="--c:${clan >= 0 ? clanOf(game, clan).colour : '#f2b866'}">${esc(name)}</b>`;
  const img = (src: string) => `<img class="px" src="${src}" alt="">`;

  const line = (n: News): { html: string; cls: string } | null => {
    const A = who(n.a, n.aClan), B = who(n.b, n.bClan);
    switch (n.kind) {
      case 'ko':
        return { html: `${img(SKULL)}<span>${A} knocked out ${B}${n.n > 0 ? ` <em>+${n.n} ryo bounty</em>` : ''}</span>`, cls: n.n > 0 ? 'big' : '' };
      case 'bounty-raised':
        return { html: `${icon(ICONS.ryo, 10)}<span>A bounty of <em>${n.n} ryo</em> hangs over ${A}</span>`, cls: '' };
      case 'bounty-claimed':
        return { html: `${icon(ICONS.ryo, 10)}<span>${B} claimed <em>${n.n} ryo</em> on ${A}'s head</span>`, cls: 'big' };
      case 'raid-begins':
        return { html: `${img(SKULL)}<span><em>${esc(n.extra)}</em> marches on the ${B} village!</span>`, cls: 'raid' };
      case 'oni-falls':
        return { html: `${icon(ICONS.bigChest, 10)}<span>The oni falls!${n.b ? ` ${B} struck hardest;` : ''} ${n.n} ninja${n.n === 1 ? '' : 's'} share the chest</span>`, cls: 'big' };
      case 'village-reached':
        return { html: `${img(SKULL)}<span>The oni reached the ${B} village${n.n > 0 ? `: <em>${n.n} banner${n.n === 1 ? '' : 's'}</em> lost` : ''}</span>`, cls: 'raid' };
      case 'duel-begins':
        return { html: `${icon('items/Projectile/Kunai.png', 10)}<span>${A} and ${B} duel${n.n > 0 ? ` for <em>${n.n} ryo</em>` : ''}</span>`, cls: '' };
      default:
        return null;
    }
  };

  const banner = (n: News) => {
    if (n.kind === 'bounty-claimed') ui.notify.banner('Bounty claimed', `${n.b} took ${n.n} ryo for ${n.a}`, 'gold');
  };

  bus.on('social:news', (n) => {
    const l = line(n);
    if (!l) return;
    const p = document.createElement('p');
    p.className = `nw ${l.cls}${n.mine ? ' mine' : ''}`;
    p.innerHTML = l.html;
    box.prepend(p);
    while (box.children.length > LINES) box.lastElementChild?.remove();
    setTimeout(() => { p.classList.add('gone'); setTimeout(() => p.remove(), 900); }, n.big || n.mine ? BIG_STAY_MS : STAY_MS);
    if (n.big) banner(n);
  });
}
