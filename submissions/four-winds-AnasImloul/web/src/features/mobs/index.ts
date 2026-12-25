// The yokai of the marsh and the raiding oni: where they are and how they look. Fighting them is combat's; the raid's
// alerts and its big health bar are the raid feature's.

import { feature } from '../../core/context.js';
import { initialMobs, installMobs } from './model.js';
import { installMobView } from './view.js';

export { isOni, mobAt, drawnMobAt, type Mob, type MobsState } from './model.js';

export default feature({
  name: 'mobs',
  state: () => ({ mobs: initialMobs() }),
  install(ctx) {
    installMobs(ctx);
    installMobView(ctx);
  },
});
