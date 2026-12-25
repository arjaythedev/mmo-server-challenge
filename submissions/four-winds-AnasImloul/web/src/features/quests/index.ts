// The elders' daily tasks: your clan's elder with portrait and dialogue box (F by the elder, J anywhere), and the
// tracker that keeps the tasks under way in view.

import { relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { CUES } from './cues.js';
import { installElder } from './elder/elder.js';
import { initialQuests, installQuestsModel } from './model.js';
import { installGuide } from './track/guide.js';
import { installTrack } from './track/track.js';

export type { QuestsState } from './model.js';

const own = relativeTo(import.meta.url);

export default feature({
  name: 'quests',
  markup: { quests: own.html('elder/elder.html'), 'quest-track': own.html('track/track.html') },
  styles: [own.css('elder/elder.css'), own.css('track/track.css')],
  state: () => ({ quests: initialQuests() }),
  cues: CUES,
  install(ctx) {
    installQuestsModel(ctx);
    installElder(ctx);
    installTrack(ctx);
    installGuide(ctx);
  },
});
