// The Moon Shrine: where it rises, its capture meter, the bell, the banners it wins and the season's board. Drawn on
// the ground with its ring and beam, told at the top of the screen and at its edge, and celebrated when it's taken.

import { relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { installArrow } from './arrow.js';
import { CUES } from './cues.js';
import { installMeter } from './meter.js';
import { initialShrine, installShrine } from './model.js';
import { installRise } from './rise.js';
import { installSite } from './site.js';
import { installTaken } from './taken.js';

export { compass, meterLive, PERIOD_TICKS, type ShrineState } from './model.js';

const own = relativeTo(import.meta.url);

export default feature({
  name: 'shrine',
  assets: { torii: own.png('art/torii.png'), hall: own.png('art/hall.png'), altar: own.png('art/altar.png') },
  markup: { 'shrine-meter': own.html('meter/meter.html'), taken: own.html('taken/taken.html') },
  styles: [own.css('meter/meter.css'), own.css('taken/taken.css')],
  state: () => ({ shrine: initialShrine() }),
  cues: CUES,
  install(ctx, art) {
    installShrine(ctx);
    installSite(ctx, art);
    installMeter(ctx);
    installArrow(ctx);
    installRise(ctx);
    installTaken(ctx);
  },
});
