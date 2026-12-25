// You, as the server tells it: joining, your profile, vitals, cooldowns and rewards. Your hearts and purse are the
// HUD's (features/hud); what a reward looks like is the feature it belongs to.

import { feature } from '../../core/context.js';
import { CUES } from './cues.js';
import { initialPlayer, installPlayer } from './model.js';

export type { Cooldown, CooldownKey, PlayerState, Snapshot } from './model.js';

export default feature({
  name: 'player',
  state: () => ({ player: initialPlayer() }),
  cues: CUES,
  install(ctx) {
    installPlayer(ctx);
  },
});
