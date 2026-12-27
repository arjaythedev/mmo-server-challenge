// The things that stand on the island, cut from the pack: every kind with its source, where its foot is and how many
// cells it takes, packed into one sheet (props.png) the client draws from. Buildings are kinds too, made here from
// house pieces (a dojo with its sign, say).

import { join } from 'node:path';
import { moonCourt } from './shrines.mjs';
import { Img } from '../lib.mjs';
import { ROOT, T, cut, sheet } from './art.mjs';

const N = 'TilesetNature', H = 'TilesetHouse', D = 'TilesetDesert', E = 'TilesetElement', FD = 'TilesetFloorDetail', VO = 'TilesetVolcano', VA = 'TilesetVillageAbandoned';

/**
 * Kinds by name: [sheet, x, y, w, h] in tiles (or px with `px`), `foot` cells [w, h] it takes at its bottom
 * (centred), `flat` when drawn into the ground, `frames` when its cells run left to right, `sort` px added to its
 * base (negative sorts it behind walkers at its foot).
 */
export const KINDS = {
  // Trees and groves.
  tree_olive: [N, 0, 0, 2, 2], pine: [N, 2, 0, 2, 2], tree_dead: [N, 4, 0, 2, 2], tree_roots: [N, 6, 0, 2, 2],
  pine_snowy: [N, 8, 0, 2, 2], pine_snow: [N, 10, 0, 2, 2], tree_snow: [N, 12, 0, 2, 2], tree_pink: [N, 14, 0, 2, 2],
  tree_green: [N, 16, 0, 2, 2], tree_olive2: [N, 18, 0, 2, 2],
  grove_pine: [N, 0, 2, 4, 3, { foot: [3, 1] }], grove_green: [N, 4, 2, 4, 3, { foot: [3, 1] }], grove_snow: [N, 8, 2, 4, 3, { foot: [3, 1] }],
  grove_pink: [N, 12, 2, 4, 3, { foot: [3, 1] }], grove_green2: [N, 16, 2, 4, 3, { foot: [3, 1] }], grove_olive: [N, 20, 2, 4, 3, { foot: [3, 1] }],
  grove_dead: [N, 0, 5, 4, 3, { foot: [3, 1] }], grove_pinesnowy: [N, 4, 5, 4, 3, { foot: [3, 1] }], grove_pinesnow: [N, 8, 5, 4, 3, { foot: [3, 1] }],
  rocks_brown: [N, 12, 5, 4, 3, { foot: [3, 1] }], rocks_grey: [N, 16, 5, 4, 3, { foot: [3, 1] }],
  bigtree_pink: [N, 0, 18, 3, 3, { foot: [1, 1] }], bigtree_green: [N, 3, 18, 3, 3, { foot: [1, 1] }], bigtree_snow: [N, 6, 18, 3, 3, { foot: [1, 1] }], bigtree_autumn: [N, 9, 18, 3, 3, { foot: [1, 1] }],
  tree_small: [N, 6, 8, 2, 2], stump_big: [N, 0, 8, 2, 2], stump_orange: [N, 2, 8, 2, 2], stump: [N, 4, 8, 1, 1], sign: [N, 5, 8, 1, 1],
  bamboo: [N, 11, 8, 1, 3], bamboo_short: [N, 12, 9, 1, 2],
  bush_orange: [N, 9, 8, 1, 1], bush_orange2: [N, 9, 9, 1, 1], bush_green: [N, 10, 8, 1, 1], bush_green2: [N, 10, 9, 1, 1],
  ...Object.fromEntries([...Array(12)].map((_, k) => [`shrub${k}`, [N, k, 10, 1, 1]])),
  sunflower: [N, 0, 11, 1, 1], sunflower2: [N, 1, 11, 1, 1], clover: [N, 2, 11, 1, 1], redflower: [N, 3, 11, 1, 1],
  fern: [N, 4, 11, 1, 1], fern2: [N, 5, 11, 1, 1], whiteflower: [N, 6, 11, 1, 1], tallgrass: [N, 7, 11, 1, 1], bush_light: [N, 8, 11, 1, 1], bush_light2: [N, 9, 11, 1, 1],
  rock_blue_big: [N, 0, 12, 2, 2], rock_snow_big: [N, 2, 12, 2, 2], rock_snowy: [N, 4, 12, 1, 1], snowball: [N, 5, 12, 1, 1],
  crystal_rock: [N, 6, 12, 1, 1], rock_teal: [N, 7, 12, 1, 1], rock_teal2: [N, 8, 12, 1, 1], snow_rocks: [N, 9, 12, 1, 1], snow_pile: [N, 10, 12, 1, 1],
  rock_brown: [N, 4, 13, 1, 1], rock_orange: [N, 5, 13, 1, 1], rock_split: [N, 6, 13, 1, 1],
  crystal_red: [N, 0, 14, 1, 1], crystal_blue: [N, 1, 14, 1, 1], crystal_purple: [N, 2, 14, 1, 1], crystal_green: [N, 3, 14, 1, 1],
  gem_bush: [N, 4, 15, 1, 1], gem_bush2: [N, 5, 15, 1, 1], gem_bush3: [N, 4, 16, 1, 1], gem_bush4: [N, 4, 17, 1, 1],
  // Volcano.
  spire: [VO, 4, 4, 1, 2], spire2: [VO, 5, 4, 1, 2], spire_big: [VO, 6, 4, 2, 2, { foot: [1, 1] }], spire_grey: [VO, 8, 4, 2, 2, { foot: [1, 1] }],
  lava_rock: [VO, 0, 4, 1, 1], lava_rock2: [VO, 2, 4, 1, 1], boulder_dark: [VO, 10, 7, 1, 1],
  // Desert.
  palm_trio: [D, 10, 4, 4, 3, { foot: [2, 1] }], palm_trio2: [D, 10, 7, 4, 3, { foot: [2, 1] }], palm: [D, 10, 10, 2, 2, { foot: [1, 1] }], palm2: [D, 12, 10, 2, 2, { foot: [1, 1] }],
  palm_sprout: [D, 14, 10, 1, 1], palm_sprout2: [D, 14, 11, 1, 1], well: [D, 0, 3, 2, 2, { foot: [2, 1] }], fountain_lion: [D, 0, 6, 2, 3, { foot: [2, 2] }],
  stall_red: [D, 2, 10, 2, 2, { foot: [2, 1] }], stall_yellow: [D, 4, 10, 2, 2, { foot: [2, 1] }], bones: [D, 17, 11, 1, 1, { flat: true }], skull_sand: [D, 16, 11, 1, 1, { flat: true }],
  // Village things.
  torii: [H, 0, 5, 3, 2, { foot: [3, 1], sort: -2 }], moon: [null, 0, 0, 10, 10, { flat: true }],
  pillar: [H, 0, 15, 1, 2], buddha: [H, 1, 15, 2, 3, { foot: [2, 1] }], statue_orb: [H, 3, 15, 2, 2, { foot: [2, 1] }], statue_monk: [H, 5, 15, 2, 2, { foot: [2, 1] }],
  statue_frog: [H, 3, 17, 2, 2, { foot: [2, 1] }], statue_ninja: [H, 5, 17, 2, 2, { foot: [2, 1] }], statue_small: [H, 7, 15, 1, 2],
  arch: [H, 29, 20, 3, 3, { foot: [3, 1], sort: -2 }],
  ...Object.fromEntries(['white', 'red', 'grey', 'green', 'brown', 'purple', 'yellow'].map((c, k) => [`banner_${c}`, [H, 22 + k, 20, 1, 2]])),
  crate: [E, 0, 0, 1, 1], barrel: [E, 1, 0, 1, 1], pot: [E, 4, 0, 1, 1], sack: [E, 1, 1, 1, 1], sack2: [E, 2, 1, 1, 1], chest: [E, 3, 1, 1, 1],
  basket: [E, 4, 1, 1, 1], cart: [E, 0, 3, 2, 2, { foot: [2, 1] }], cart2: [E, 2, 3, 2, 2, { foot: [2, 1] }], signboard: [E, 11, 1, 3, 1, { foot: [3, 1] }],
  scarecrow: [E, 15, 0, 1, 1], laundry: [E, 14, 2, 2, 2, { foot: [2, 1] }], hay: [E, 12, 4, 1, 1], logs: [E, 8, 2, 2, 1],
  // Ground details, drawn flat into the ground.
  ...Object.fromEntries([...Array(13)].map((_, k) => [`bits${k}`, [FD, k, 0, 1, 1, { flat: true }]])),
  skull: [FD, 13, 0, 1, 1, { flat: true }], bone: [FD, 14, 0, 1, 1, { flat: true }],
  ...Object.fromEntries([...Array(8)].map((_, k) => [`tuft${k}`, [FD, k, 2, 1, 1, { flat: true }]])),
  ...Object.fromEntries([...Array(8)].map((_, k) => [`tuftsnow${k}`, [FD, k, 3, 1, 1, { flat: true }]])),
  // Animated.
  ...Object.fromEntries(['Red', 'Blue', 'Green', 'Yellow', 'White'].map((c) => [`flag_${c.toLowerCase()}`, [join(ROOT, 'web/src/render/ninja/flags', `flag-${c.toLowerCase()}.png`), 0, 0, 1, 1, { frames: 4 }]])),
  watermill: ['Backgrounds/Animated/WaterMill/Watermill_A_34x36.png', 0, 0, 34, 36, { px: true, frames: 3, foot: [2, 1] }],
  boat: ['Backgrounds/Vehicles/Boat.png', 0, 0, 80, 32, { px: true, foot: [0, 0], sort: -16 }],
  // Buildings: footprints are their bottom `depth` rows; door columns are counted from the left.
  house_orange: [H, 0, 0, 4, 3, { building: { depth: 2 } }], house_sand: [H, 4, 0, 4, 3, { building: { depth: 2 } }], house_orange2: [H, 8, 0, 4, 3, { building: { depth: 2 } }],
  elder: [H, 12, 0, 4, 3, { building: { depth: 2 } }], shop: [H, 16, 0, 3, 3, { building: { depth: 2 } }], teahouse: [H, 19, 0, 4, 3, { building: { depth: 2 } }],
  house_round: [H, 23, 0, 3, 3, { building: { depth: 2 } }], house_wood: [H, 26, 0, 3, 3, { building: { depth: 2 } }], house_brown: [H, 29, 0, 4, 4, { building: { depth: 3 } }],
  house_small: [H, 19, 19, 3, 3, { building: { depth: 2 } }], hut_orange: [H, 0, 7, 3, 3, { building: { depth: 2 } }], hut_straw: [H, 3, 7, 3, 3, { building: { depth: 2 } }],
  igloo: [H, 0, 11, 3, 3, { building: { depth: 2 } }], igloo2: [H, 3, 11, 3, 3, { building: { depth: 2 } }], igloo3: [H, 6, 11, 3, 3, { building: { depth: 2 } }],
  pagoda: [H, 25, 7, 4, 7, { building: { depth: 3 } }], dojo: [H, 25, 14, 4, 5, { building: { depth: 3 }, sign: [H, 4, 4, 2, 1, 1, 0] }],
  dome_house: [D, 0, 0, 3, 3, { building: { depth: 2 } }], dome_tower: [D, 3, 0, 3, 5, { building: { depth: 3 } }], sand_house: [D, 6, 0, 4, 3, { building: { depth: 2 } }],
  sand_house2: [D, 6, 3, 4, 4, { building: { depth: 2 } }],
  hut_moss: [VA, 0, 0, 3, 3, { building: { depth: 2 } }],
};

/** A kind's picture, frames side by side. */
export function picture(name) {
  const [src, x, y, w, h, o = {}] = KINDS[name], k = o.px ? 1 : T, fw = w * k, fh = h * k;
  const img = name === 'moon' ? moonCourt() : cut(src, x * k, y * k, fw * (o.frames ?? 1), fh);
  if (o.sign) { const [s, sx, sy, sw, sh, dx, dy] = o.sign; img.draw(cut(s, sx * T, sy * T, sw * T, sh * T), dx * T, (h - 1 - dy) * T - 4); }
  return { img, w: fw, h: fh, frames: o.frames ?? 1 };
}

/** The cells a kind takes at its foot, [w, h], and whether it is a building ({ depth }). */
export function footOf(name) {
  const [, , , w, h, o = {}] = KINDS[name], k = o.px ? T : 1;
  if (o.building) return { w: w / (o.px ? T : 1), h: o.building.depth, building: true };
  const f = o.foot ?? [Math.max(1, Math.round(w / k / 2)), 1];
  return { w: f[0], h: f[1], building: false };
}

/**
 * Packs the kinds used into one sheet, rows of equal height first: { img, kinds: [{ name, x, y, w, h, ax, ay,
 * frames, flat, sort }] } with (ax, ay) the foot inside a frame. `ids` maps a name to its index.
 */
export function packSheet(names) {
  const pics = names.map((n) => ({ n, ...picture(n) })).sort((a, b) => b.h - a.h || a.n.localeCompare(b.n));
  const W = 1024, kinds = [], ids = new Map();
  let x = 0, y = 0, row = 0;
  for (const p of pics) {
    const fw = p.w * p.frames;
    if (x + fw > W) { x = 0; y += row; row = 0; }
    p.x = x; p.y = y;
    x += fw;
    row = Math.max(row, p.h);
  }
  const img = new Img(W, y + row);
  for (const p of pics) {
    img.draw(p.img, p.x, p.y);
    const o = KINDS[p.n][5] ?? {};
    ids.set(p.n, kinds.length);
    kinds.push({ name: p.n, x: p.x, y: p.y, w: p.w, h: p.h, ax: Math.floor(p.w / 2), ay: p.h, frames: p.frames, flat: !!o.flat, sort: o.sort ?? 0 });
  }
  return { img, kinds, ids };
}

export { sheet };
