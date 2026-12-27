// The bell rings: the winning clan's banner unfurls with its Kage's face ("Ember takes Cherry Ridge!"), petals in its
// colours rain where you stand, and if you were in the ring, your share of ryo and scrolls pops up under it.

import { clanOf, regionName, spriteName } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import { $, esc, maybe } from '../../core/dom.js';
import { faceArt } from '../../render/sprites.js';
import { icon, ICONS } from '../../ui/icons.js';
import { colourOf, K, MOON_GOLD, px, standing } from './look.js';

const SHOW_MS = 5200;

export function installTaken(ctx: Context): void {
  const { bus, game, effects, render } = ctx;
  const el = maybe('#taken');
  if (!el) return;
  const face = $<HTMLImageElement>('.tk-face img', el), title = $('.tk-title', el), sub = $('.tk-sub', el);
  const loot = $('.tk-loot', el), ryo = $('.tk-ryo', el), scrolls = $('.tk-scrolls', el);
  let hide = 0, gone = 0;

  bus.on('shrine:taken', ({ clan, region, ryo: r, scrolls: sc, mine }) => {
    const where = regionName(region), c = clan >= 0 ? clanOf(game, clan) : null;
    el.style.setProperty('--clan', colourOf(ctx, clan));
    el.classList.toggle('nobody', !c);
    el.classList.toggle('mine', mine);
    face.src = c ? faceArt(spriteName(c.sprite)) : '';
    title.textContent = c ? `${c.name} takes ${where}!` : 'Nobody held the ring';
    sub.textContent = r || sc ? (mine ? 'Victory · Held at the bell' : 'Participation · In the ring')
      : mine ? 'Your clan won · No ring reward' : 'Stand in the ring at the bell for ryo';
    ryo.innerHTML = r > 0 ? `${icon(ICONS.ryo, 30)}+${esc(r)}` : '';
    scrolls.innerHTML = sc > 0 ? `${icon(ICONS.scroll, 30)}+${esc(sc)}` : '';
    loot.hidden = r <= 0 && sc <= 0;
    el.classList.remove('out');
    el.hidden = true;
    void el.offsetWidth;
    el.hidden = false;
    clearTimeout(hide); clearTimeout(gone);
    hide = window.setTimeout(() => el.classList.add('out'), SHOW_MS);
    gone = window.setTimeout(() => { el.hidden = true; }, SHOW_MS + 520);

    const at = standing(ctx, performance.now());
    if (!at || !c) return;
    const x = px(at[0]), y = px(at[1]), colours = [c.colour, MOON_GOLD, '#ffffff', c.colour];
    for (let i = 0; i < 4; i++) {
      window.setTimeout(() => effects.emit(mine ? 40 : 16, x + (Math.random() - 0.5) * 160 * K, y - 90 * K, {
        colours, speed: 30, spread: 1, lift: 0, gravity: 40, drag: 1.6, life: 2.6, size: (mine ? 2 : 1) * K, twinkle: 7, floor: false,
      }), i * 240);
    }
    if (mine) {
      effects.ring(x, y, 4 * K, 40 * K, 0.8, MOON_GOLD, 3);
      render.jolt(at[0], at[1], 3);
    }
  });
}
