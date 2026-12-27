// Settings, Audio: sound on or off, how loud, and the music's share of it.

import type { Tab } from './host.js';
import { head, range, row } from './widgets.js';

export const audioTab: Tab = {
  id: 'audio',
  name: 'Audio',

  draw({ ctx: { commands, prefs } }) {
    const pct = (x: number) => `${Math.round(x * 100)}%`;
    return `${head('Sound')}
      ${row('Sound', '', `<input type="checkbox" class="switch" data-sound ${commands.run('audio.muted') ? '' : 'checked'}>`)}
      ${range(prefs, 'volume', 'Volume', 0, 1, 0.05, pct)}
      ${range(prefs, 'music', 'Music', 0, 1, 0.05, pct, 'A tune for the village, the wilds, the marsh, the shrine and a raid.')}
      <p class="note">Sounds are placed where they happen on the island: loud close by, faint far off.</p>`;
  },

  change(t, e, m) {
    if (t.dataset['sound'] !== undefined && e.type === 'change') m.ctx.commands.run('audio.mute', !t.checked);
  },
};
