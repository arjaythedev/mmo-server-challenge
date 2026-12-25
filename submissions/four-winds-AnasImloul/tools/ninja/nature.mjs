// The wild: trees, groves, bamboo, rocks, shrubs and flowers by region, thick where a forest noise says and thin in the
// open, and the flat ground details (tufts, pebbles, bones) drawn into the ground. Nothing here blocks anyone: props
// are looks only, so the open ground stays open for the crowd.

import { prop } from './villages.mjs';
import { G, L, R, fbm, h } from './model.mjs';

const W = (list) => list.flatMap(([k, n]) => [[k, n]]);
const TABLES = {
  [R.STORM]: W([['pine_snow', 6], ['pine_snowy', 5], ['tree_snow', 3], ['grove_pinesnow', 1.5], ['grove_pinesnowy', 1.5], ['grove_snow', 1], ['bigtree_snow', 0.7], ['rock_snow_big', 0.8], ['snow_rocks', 1.2], ['snow_pile', 1.5], ['snowball', 0.6], ['rock_snowy', 1], ['crystal_blue', 0.3]]),
  [R.LEAF]: W([['tree_green', 3], ['tree_olive', 2], ['tree_pink', 3], ['grove_pink', 0.8], ['grove_green', 0.8], ['bigtree_pink', 1], ['bigtree_green', 0.8], ['bush_green', 2], ['bush_green2', 1], ['shrub0', 1], ['shrub3', 1], ['shrub6', 1], ['sunflower', 0.6], ['redflower', 0.6], ['whiteflower', 0.6], ['clover', 0.6], ['fern', 1], ['tallgrass', 1]]),
  [R.EMBER]: W([['palm', 2], ['palm2', 2], ['palm_trio', 0.6], ['palm_trio2', 0.6], ['palm_sprout', 1.5], ['palm_sprout2', 1], ['rock_orange', 1.5], ['rock_brown', 1], ['rock_split', 1], ['rocks_brown', 0.4], ['tree_dead', 0.5], ['bush_orange', 0.6]]),
  [R.TIDE]: W([['palm', 2], ['palm2', 1.5], ['tree_olive', 2], ['tree_olive2', 2], ['tree_green', 1], ['bush_orange', 1], ['bush_orange2', 1], ['shrub1', 1], ['shrub4', 1], ['sunflower', 0.5], ['redflower', 0.5], ['rock_teal', 0.5], ['grove_olive', 0.5], ['palm_sprout', 1]]),
  [R.HIDDEN]: W([['tree_pink', 3], ['bigtree_pink', 1.2], ['tree_green', 2], ['bigtree_autumn', 0.8], ['tree_roots', 1], ['grove_pink', 0.5], ['bush_green', 2], ['shrub2', 1], ['shrub5', 1], ['whiteflower', 0.8], ['redflower', 0.8], ['clover', 0.6], ['fern2', 1]]),
  [R.MARSH]: W([['tree_dead', 4], ['grove_dead', 0.8], ['stump', 2], ['stump_big', 1], ['crystal_purple', 1], ['gem_bush', 1], ['gem_bush2', 1], ['rock_teal', 1], ['rock_teal2', 1], ['shrub9', 1], ['shrub11', 1]]),
};
const VOLCANO = W([['spire', 3], ['spire2', 3], ['spire_big', 1.2], ['spire_grey', 1], ['lava_rock', 1], ['lava_rock2', 1], ['boulder_dark', 1]]);
const BAMBOO = W([['bamboo', 5], ['bamboo_short', 3], ['tree_green', 1]]);
const FLAT = {
  [R.STORM]: ['tuftsnow0', 'tuftsnow1', 'tuftsnow2', 'tuftsnow3', 'tuftsnow5'], [R.LEAF]: ['tuft0', 'tuft1', 'tuft2', 'tuft3', 'tuft5', 'tuft6', 'bits8'],
  [R.EMBER]: ['bits1', 'bits2', 'bits4', 'bones', 'skull_sand', 'bits3'], [R.TIDE]: ['tuft1', 'tuft4', 'tuft2', 'bits5'],
  [R.HIDDEN]: ['tuft0', 'tuft2', 'tuft6', 'bits8', 'bits0'], [R.MARSH]: ['skull', 'bone', 'bits7', 'bits6', 'tuft7'],
};
/** On sand anywhere, sand's own details. */
const SANDY = ['bits1', 'bits2', 'bits3', 'bits4'];

const choose = (list, u) => {
  const total = list.reduce((s, [, n]) => s + n, 0);
  let v = u * total;
  for (const [k, n] of list) if ((v -= n) < 0) return k;
  return list[0][0];
};

export function nature(w) {
  const forest = fbm(81, 22, 3), bamboo = fbm(82, 12, 2), near = (x, y) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -2; dx <= 2; dx++) if (w.in(x + dx, y + dy) && w.taken[w.i(x + dx, y + dy)]) return true;
    return false;
  };
  for (let y = 2; y < G - 1; y++) for (let x = 1; x < G - 1; x++) {
    const i = w.i(x, y), reg = w.region[i];
    if (reg === R.SEA || !w.isLand(x, y) || w.road[i] || w.clear[i] || w.roof[i] || w.taken[i]) continue;
    const f = forest(x, y), volcanic = w.land[i] === L.ROCK;
    const dense = reg === R.HIDDEN ? 0.2 : reg === R.MARSH ? 0.16 : 0.26;
    const p = f > 0.6 ? dense : f > 0.5 ? 0.06 : 0.018;
    if (h(x, y, 83) >= p) continue;
    const list = volcanic ? VOLCANO : reg === R.LEAF && bamboo(x, y) > 0.62 ? BAMBOO : TABLES[reg];
    if (near(x, y)) continue;
    prop(w, choose(list, h(x, y, 84)), x, y);
  }
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
    const i = w.i(x, y), reg = w.region[i];
    if (reg === R.SEA || !w.isLand(x, y) || w.roof[i] || w.taken[i] || h(x, y, 85) > 0.035) continue;
    const list = w.land[i] === L.LSAND || w.land[i] === L.SAND ? SANDY : FLAT[reg];
    w.props.push({ k: list[Math.floor(h(x, y, 86) * list.length)], x: x * 16 + 8, y: y * 16 + 14 });
  }
}
