// Walking: your position runs a few ticks ahead of the server's, predicted with the same core step (predict.ts), and
// layer switches you walk into go out from the server's position.

import { feature } from '../../core/context.js';
import { initialMovement, installMovement } from './model.js';

export type { MovementState } from './model.js';
export type { Spot } from './predict.js';

export default feature({
  name: 'movement',
  state: () => ({ movement: initialMovement() }),
  install(ctx) {
    installMovement(ctx);
  },
});
