// The front door: the title and join screen, the clan pick on a first join, and changing clan at the Hidden
// Village's dojo.

import { relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { installChange } from './change/change.js';
import { CUES } from './cues.js';
import { installJoin } from './join/join.js';
import { installPick } from './join/pick.js';
import { installClanModel } from './model.js';

const own = relativeTo(import.meta.url);

export default feature({
  name: 'clan',
  markup: { join: own.html('join/join.html'), 'clan-change': own.html('change/change.html') },
  styles: [own.css('join/join.css'), own.css('cards/cards.css'), own.css('change/change.css')],
  cues: CUES,
  install(ctx) {
    installClanModel(ctx);
    installJoin(ctx);
    installPick(ctx);
    installChange(ctx);
  },
});
