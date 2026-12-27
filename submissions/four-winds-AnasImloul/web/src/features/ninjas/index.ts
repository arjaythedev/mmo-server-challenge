// The ninjas in view, you among them: where they are, how they look, their names and ranks, bounties, spirits,
// smoke, duels and pets.

import { feature } from '../../core/context.js';
import { initialNinjas, installNinjas } from './model.js';
import { installNinjaView } from './view.js';

export { ninjaAt, type Ninja, type NinjasState } from './model.js';

export default feature({
  name: 'ninjas',
  state: () => ({ ninjas: initialNinjas() }),
  install(ctx) {
    installNinjas(ctx);
    installNinjaView(ctx);
  },
});
