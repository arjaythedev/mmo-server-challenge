// Ryo and what it buys: the omikuji fortune (T), the shop and the tea house, the wardrobe (C), the pouch (I) with
// eating (5 to 8), and rewards told as they come.

import { relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { $ } from '../../core/dom.js';
import { CUES } from './cues.js';
import { installFortune } from './fortune/fortune.js';
import { installPouch } from './pouch/pouch.js';
import { animatePreviews } from './previews.js';
import { installMilestones } from './milestones.js';
import { installRewards } from './rewards.js';
import { installShop } from './shop/shop.js';
import { installWardrobe } from './wardrobe/wardrobe.js';

export type { ShopTab } from './shop/rows.js';

const own = relativeTo(import.meta.url);

export default feature({
  name: 'economy',
  markup: {
    fortune: own.html('fortune/fortune.html'),
    shop: own.html('shop/shop.html'),
    wardrobe: own.html('wardrobe/wardrobe.html'),
    pouch: own.html('pouch/pouch.html'),
  },
  styles: [own.css('fortune/fortune.css'), own.css('shop/shop.css'), own.css('wardrobe/wardrobe.css'), own.css('pouch/pouch.css')],
  cues: CUES,
  install(ctx) {
    const { ui } = ctx;
    installRewards(ctx);
    installMilestones(ctx);
    installFortune(ctx);
    installShop(ctx);
    installWardrobe(ctx);
    installPouch(ctx);
    animatePreviews(ctx, $('#shop'), () => ui.panels.isOpen('shop'));
    animatePreviews(ctx, $('#wardrobe'), () => ui.panels.isOpen('wardrobe'));
    animatePreviews(ctx, $('#fortune'), () => !$('#fortune-token').hidden);
  },
});
