import { nextRank, rankName, spriteName } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import { $, esc } from '../../core/dom.js';
import { ICONS, icon } from '../../ui/icons.js';
import { pretty, RARITY } from './model.js';
import { animatePreviews, charCanvas, petCanvas } from './previews.js';

export function installMilestones(ctx: Context): void {
  const { bus, store, game, ui } = ctx;
  const banner = $('#banner');
  animatePreviews(ctx, banner, () => !banner.hidden && banner.classList.contains('milestone'));
  const show = (title: string, label: string, art: string, detail: string, tier = 4) => {
    ui.notify.banner(title, `<span class="award-art">${art}</span><span class="award-label tier-${tier}">${esc(label)}</span>${detail}`, 'milestone');
  };
  bus.on('player:rank', ({ rank }) => {
    const merit = store.state.player.merit, next = nextRank(game, merit);
    const goal = next ? `<b>${next.need} merit</b> to ${esc(next.rank.name)}`
      : rank >= 3 ? 'Defend your clan lead' : 'Lead your clan to become Kage';
    show(rankName(game, rank), 'Rank up', icon(ICONS.merit, 32), `${merit} merit · ${goal}`);
  });
  const unlock = (kind: 'pet' | 'outfit', id: number) => {
    const item = (kind === 'pet' ? game.pets : game.outfits)[id];
    if (!item || item.rarity < 2) return;
    const art = kind === 'pet' ? petCanvas : charCanvas;
    show(pretty(item.sprite), `${RARITY[item.rarity]} ${kind} unlocked`, art(spriteName(item.sprite), 48),
      `Wardrobe ${ui.ctl('C', '')} · ${kind === 'pet' ? 'Choose companion' : 'Equip outfit'}`, item.rarity);
  };
  bus.on('economy:token', ({ outfit, fromFortune }) => { if (!fromFortune) unlock('outfit', outfit); });
  bus.on('economy:bought', ({ kind, id }) => { if (kind === 'pet' || kind === 'outfit') unlock(kind, id); });
}
