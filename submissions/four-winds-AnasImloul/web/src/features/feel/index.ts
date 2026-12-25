// The game's feel: music that follows where you are and what's happening, weather by region, village critters and
// lantern light, and each region's name as you walk into it.

import { feature } from '../../core/context.js';
import { installCritters } from './critters.js';
import { CUES } from './cues.js';
import { installMusic } from './music.js';
import { installRegion } from './region.js';
import { installWeather } from './weather.js';

export default feature({
  name: 'feel',
  cues: CUES,
  install(ctx) {
    installMusic(ctx);
    installWeather(ctx);
    installCritters(ctx);
    installRegion(ctx);
  },
});
