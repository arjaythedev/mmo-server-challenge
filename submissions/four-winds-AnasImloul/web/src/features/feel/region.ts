// A region's name card when you walk into a new one of the island's 16 (content regionOf): its name, and whose banner
// flies over it. At most one every 15 s, so running along a border stays quiet.

import { clanOf, regionName, regionOf } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import { esc } from '../../core/dom.js';
import { glide } from '../../world/move.js';

const GAP_MS = 15000, EVERY_MS = 400;

export function installRegion({ store, render, game, ui }: Context): void {
  const me = store.state.player;
  let region = -1, shownAt = -GAP_MS, last = 0;

  render.update(95, (now) => {
    if (!me.joined || now - last < EVERY_MS) return;
    last = now;
    const [x, y] = glide(store.state.movement, now), r = regionOf(x, y);
    if (r === region) return;
    const first = region < 0;
    region = r;
    if (first || now - shownAt < GAP_MS) return;
    shownAt = now;
    const flies = store.state.shrine.banners[r] ?? -1, c = flies >= 0 ? clanOf(game, flies) : null;
    const sub = !c ? 'No banner flies here yet' : flies === me.clan ? `Your <b style="color:${c.colour}">${esc(c.name)}</b> banner flies here` : `The <b style="color:${c.colour}">${esc(c.name)}</b> banner flies here`;
    ui.notify.banner(regionName(r), sub, 'region');
  });
}
