// Species registry: merges the shore / nearshore / offshore suites in
// their original order, so FISH_NAMES keeps its historical ordering.

import { S as nearshore } from './species-nearshore.js';
import { S as offshore, GENERIC } from './species-offshore.js';
import { S as shore } from './species-shore.js';

export const SPECIES = { ...shore, ...nearshore, ...offshore };
export { GENERIC };
