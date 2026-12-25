// The island's layers: climbing on shrine platforms, hints that point the way, and stepping onto
// water and lava once their scrolls are learnt (walking does the switching: features/movement).

import { feature } from '../../core/context.js';
import { installClimb } from './climb.js';
import { CUES } from './cues.js';
import { installSteps } from './steps.js';

export default feature({
  name: 'layers',
  cues: CUES,
  install(ctx) {
    installClimb(ctx);
    installSteps(ctx);
  },
});
