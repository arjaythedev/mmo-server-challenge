// What comes your way, told: rewards gathered into one toast (+60 ryo · +1 scroll · +3 merit), food and tools
// dropped, outfit tokens with the outfit's portrait, and coins that fly when you spend or earn.

import { pretty, num } from './model.js';
import { spriteName } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import { esc } from '../../core/dom.js';
import { faceArt } from '../../render/sprites.js';
import { icon, ICONS, itemIcon, uiArt } from '../../ui/icons.js';

/** Coins flying from a box on the page to another (or up and away), for spending and earning. */
export function flyCoins(from: DOMRect, to: DOMRect | null, n = 8): void {
  if (document.body.classList.contains('calm')) return;
  const x0 = from.left + from.width / 2, y0 = from.top + from.height / 2;
  const x1 = to ? to.left + to.width / 2 : x0, y1 = to ? to.top + to.height / 2 : y0 - 120;
  for (let i = 0; i < n; i++) {
    const c = document.createElement('img');
    c.className = 'eco-coin';
    c.src = uiArt(ICONS.ryo);
    document.body.append(c);
    const dx = (Math.random() - 0.5) * 80, dy = -30 - Math.random() * 50;
    c.animate([
      { transform: `translate(${x0}px, ${y0}px) scale(0.6)`, opacity: 0 },
      { transform: `translate(${x0 + dx}px, ${y0 + dy}px) scale(1.3)`, opacity: 1, offset: 0.35 },
      { transform: `translate(${x1}px, ${y1}px) scale(0.8)`, opacity: to ? 1 : 0 },
    ], { duration: 650 + i * 45, easing: 'cubic-bezier(.3,.1,.4,1)', delay: i * 25 }).onfinish = () => c.remove();
  }
}

export function installRewards({ bus, game, ui, store }: Context): void {
  const me = store.state.player;
  let bag: string[] = [], timer = 0, lastFortune = -1e9;
  bus.on('economy:pull', () => { lastFortune = performance.now(); });
  bus.on('economy:fortune', () => { lastFortune = performance.now(); });
  const add = (part: string) => {
    bag.push(part);
    clearTimeout(timer);
    timer = window.setTimeout(() => { ui.notify.toast(bag.join(' <span class="eco-dot">·</span> '), 'gold'); bag = []; }, 260);
  };

  bus.on('player:reward', ({ kind, id, amount }) => {
    switch (kind) {
      case 'ryo': if (amount > 0) add(`${icon(ICONS.ryo, 16)} <b class="coin">+${num(amount)}</b> ryo`); break;
      case 'scrolls': if (amount > 0) add(`${icon(ICONS.scroll, 16)} +${amount} scroll${amount === 1 ? '' : 's'}`); break;
      case 'merit': if (amount > 0) add(`${icon(ICONS.merit, 16)} +${amount} merit`); break;
      case 'food': {
        const f = game.food[id];
        if (f) add(`${itemIcon(f.icon, 16)} +${amount || 1} ${esc(f.name)}`);
        break;
      }
      case 'tool': {
        const t = game.combat.tools[id];
        if (t) add(`${itemIcon(t.icon, 16)} +${amount || 1} ${esc(t.name)}`);
        break;
      }
      case 'outfit': bus.emit('economy:token', { outfit: id, fromFortune: performance.now() - lastFortune < 3000 }); break;
      default: break;
    }
  });

  bus.on('economy:token', ({ outfit, fromFortune }) => {
    if (fromFortune) return;
    const o = game.outfits[outfit];
    if (!o || o.rarity >= 2) return;
    ui.notify.toast(`<img class="px eco-face" src="${faceArt(spriteName(o.sprite))}" alt=""> New outfit unlocked: <b>${esc(pretty(o.sprite))}</b>. Wear it with ${ui.ctl('C', 'the wardrobe')}.`, 'gold');
  });

  bus.on('player:learnt', ({ bit }) => {
    const s = game.scrolls[bit];
    if (!s) return;
    const what = bit === 0 ? 'Walk on water now.' : bit === 1 ? 'Cross the lava fields now.' : `${esc(game.clans[me.clan & 3]?.second ?? 'Your second jutsu')} is yours: ${ui.ctl('R', 'tap the second jutsu')}.`;
    ui.notify.banner(`${s.name} learnt`, what);
  });
}
