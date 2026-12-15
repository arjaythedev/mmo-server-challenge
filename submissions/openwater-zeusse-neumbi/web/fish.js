// Fish art. Hand-tuned flat-vector side profiles (facing left) of
// 23 Gulf of Mexico species. No dependencies, no external assets.
//
//   fishSvg(speciesName, { width = 260, silhouette = false }) -> SVG string
//   FISH_NAMES -> every species drawn here
//
// This module is a thin entry point; the implementation lives in
// web/fish/ (geometry.js, species-*.js, registry.js, render.js).

import { SPECIES } from './fish/registry.js';

export const FISH_NAMES = Object.keys(SPECIES);
export { fishSvg } from './fish/render.js';
