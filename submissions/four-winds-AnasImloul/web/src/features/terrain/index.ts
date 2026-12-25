// The island as you see it: the ground, water and lava, the props and the villages, drawn from the Ninja Adventure
// art that tools/ninja/build.mjs lays out (art/). The island's data and rules are world/'s; this is only how it looks.
// Walkers on the rooftops sort in front of their building and draw raised onto its roof: Terrain.roofAt (world/terrain).

import type { Asset } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { artOf, loadArtFiles, WORLD_PATH, type ArtFiles } from './draw/load.js';
import { TerrainPainter } from './draw/painter.js';

export { artOf, loadArtFiles, type ArtFiles } from './draw/load.js';
export { TerrainPainter } from './draw/painter.js';
export type { Painted, Prop } from './draw/types.js';

const art: Asset<ArtFiles> = { path: WORLD_PATH, load: loadArtFiles };

export default feature({
  name: 'terrain',
  assets: { art },
  install({ render, world }, a) {
    const painter = new TerrainPainter(artOf(world.terrain, a.art));
    render.add('ground', 0, (f) => f.sprites.push(...painter.draw(f.g, f.view, f.tick)));
  },
});
