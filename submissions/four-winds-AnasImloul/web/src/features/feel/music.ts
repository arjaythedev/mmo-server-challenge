// The music director: twice a second it asks where you are (model.ts moodAt) and, once a new mood has held a moment,
// cross-fades to its track.

import type { Point } from '../../content/data.js';
import type { Context } from '../../core/context.js';
import { MODE } from '../../net/index.js';
import { glide } from '../../world/move.js';
import { mobAt } from '../mobs/index.js';
import { meterLive } from '../shrine/index.js';
import { moodAt, settleMs, type Mood, type Where } from './model.js';

const EVERY_MS = 500;

export function installMusic({ store, render, game, commands }: Context): void {
  const me = store.state.player, villages: Point[] = [...game.places.villages.map((v) => v.centre), game.places.hidden.centre];
  let playing: Mood | null = null, want: Mood | null = null, since = 0, last = -EVERY_MS;

  const where = (now: number): Where => {
    const r = store.state.raid, s = store.state.shrine, oni = r.oni ? store.state.mobs.all.get(r.oni) : undefined;
    const village = game.places.villages.find((v) => v.clan === r.clan)?.shrine ?? villages[0]!;
    return {
      joined: me.joined, spirit: me.mode === MODE.spirit, at: glide(store.state.movement, now),
      raid: r.state === 'marching' ? { oni: oni ? mobAt(oni, now) : null, village } : null,
      shrine: s.known ? { at: [s.x, s.y], reach: game.shrine.meter_reach, live: meterLive(s, now) } : null,
      villages, marsh: game.yokai.marsh,
    };
  };

  render.update(90, (now) => {
    if (now - last < EVERY_MS) return;
    last = now;
    const m = moodAt(where(now), playing);
    if (m === playing) { want = null; return; }
    if (m !== want) { want = m; since = now; }
    if (now - since < settleMs(m) && playing !== null) return;
    playing = m;
    want = null;
    commands.run('audio.music', m);
  });
}
