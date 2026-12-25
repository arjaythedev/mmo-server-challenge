// Oni raids: the alerts, the oni's health bar, the arrow to it. (The raid music is the feel feature's director's.)

import { relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { installAlerts } from './alerts.js';
import { installArrow } from './arrow.js';
import { installBar } from './bar/bar.js';
import { CUES } from './cues.js';
import { initialRaid, installRaid } from './model.js';

export { raidOn, type RaidInfo } from './model.js';

const own = relativeTo(import.meta.url);

export default feature({
  name: 'raid',
  markup: { 'raid-bar': own.html('bar/bar.html') },
  styles: [own.css('bar/bar.css')],
  cues: CUES,
  state: () => ({ raid: initialRaid() }),
  install(ctx) {
    installRaid(ctx);
    installBar(ctx);
    installAlerts(ctx);
    installArrow(ctx);
  },
});
