// Word of a new shrine: a banner naming its region, how far and which way, so the next race starts at once.

import { regionName, regionOf } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import { esc, maybe } from '../../core/dom.js';
import { compass } from './model.js';
import { standing } from './look.js';

/** The bell's banner (taken.ts) is up this long; the next shrine's word waits for it. */
const AFTER_TAKEN_MS = 5800;
/** The bell's news and the new shrine's come together; which shows first is settled after this. */
const SETTLE_MS = 300;

export function installRise(ctx: Context): void {
  const { bus, ui } = ctx;
  bus.on('shrine:rose', ({ x, y, first }) => {
    const where = regionName(regionOf(x, y));
    const way = () => {
      const at = standing(ctx, performance.now());
      return at ? `${Math.round(Math.hypot(x - at[0], y - at[1])).toLocaleString('en')} units ${compass(x - at[0], y - at[1])}` : '';
    };
    if (first) { const w = way(); ui.notify.toast(`The Moon Shrine stands in <b>${esc(where)}</b>${w ? `, ${esc(w)}` : ''}`, 'gold'); return; }
    const rise = () => { const w = way(); ui.notify.banner(`The Moon Shrine rises in ${where}!`, w ? `Run! ${esc(w)}` : 'Run to it!', 'region'); };
    window.setTimeout(() => { if (maybe('#taken')?.hidden === false) window.setTimeout(rise, AFTER_TAKEN_MS); else rise(); }, SETTLE_MS);
  });
}
