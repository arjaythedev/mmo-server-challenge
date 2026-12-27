// Four Winds' island, built from data/fourwinds.json and the Ninja Adventure art (art/free/ninja, CC0):
//
//   node tools/ninja/build.mjs            the world, its checks and previews
//
// Writes terrain.txt (and data/terrain.txt, which the browser fetches), and what the client draws in
// web/src/features/terrain/art/: ground.png (every distinct 16 px ground tile; moving ones FRAMES in a row),
// cells.png (one pixel a cell: R + 256 G its tile), props.png (the standing things' sheet) and world.json (the
// sheet's kinds and every prop); web/src/world/terrain/island.json (each cell's region, each platform); and the
// map's chart in web/src/features/map/.
// Previews go to art/test/ninja/ (gitignored).

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Img, writePNG } from '../lib.mjs';
import { ROOT } from './art.mjs';
import { chart } from './chart.mjs';
import { finish, island } from './island.mjs';
import { follow, maskText, terrainMask, validate } from './mask.mjs';
import { G, R } from './model.mjs';
import { nature } from './nature.mjs';
import { closeup, overview, save } from './preview.mjs';
import { shrines, sites } from './shrines.mjs';
import { packSheet } from './sprites.mjs';
import { FRAMES, compose } from './tiles.mjs';
import { villages } from './villages.mjs';

const ART = join(ROOT, 'web', 'src', 'features', 'terrain', 'art'), MAP = join(ROOT, 'web', 'src', 'features', 'map');
const t0 = performance.now();

const w = island();
villages(w);
nature(w);
finish(w);
shrines(w);

const ground = compose(w), cols = 32, atlas = new Img(cols * 16, Math.ceil(ground.tiles.length / cols) * 16);
ground.tiles.forEach((t, n) => atlas.draw(t, (n % cols) * 16, Math.floor(n / cols) * 16));
const cells = new Img(G, G);
for (let i = 0; i < G * G; i++) cells.set(i % G, (i / G) | 0, [ground.index[i] & 255, ground.index[i] >> 8, 0, 255]);

const used = [...new Set(w.props.map((p) => p.k))].sort(), sheet = packSheet(used);
const props = w.props.map((p) => [sheet.ids.get(p.k), Math.round(p.x), Math.round(p.y)]).sort((a, b) => a[2] - b[2] || a[1] - b[1]);
const mask = terrainMask(w), check = validate(mask);

mkdirSync(ART, { recursive: true });
writePNG(join(ART, 'ground.png'), atlas);
writePNG(join(ART, 'cells.png'), cells);
writePNG(join(ART, 'props.png'), sheet.img);
const world = {
  _comment: 'Written by tools/ninja/build.mjs. One cell (25 units) is one 16 px tile. ground.png holds the tiles, cols a row; a cell whose tile is animStart or later moves: it shows tile + (animation frame % frames). cells.png: tile = R + 256 G. kinds: cuts of props.png, (ax, ay) the foot inside a frame, frames side by side; flat ones are drawn into the ground. props: [kind, x, y] in px, the foot; buildings are kinds too, sorted at their bottom edge.',
  tile: 16, grid: G, cols, animStart: ground.animStart, frames: FRAMES, tiles: ground.tiles.length,
  kinds: sheet.kinds.map((k) => [k.name, k.x, k.y, k.w, k.h, k.ax, k.ay, k.frames, k.flat ? 1 : 0, k.sort]),
  props: props.flat(),
};
writeFileSync(join(ART, 'world.json'), JSON.stringify(world) + '\n');
const rows = [...Array(G)].map((_, y) => {
  const runs = [];
  for (let x = 0; x < G; x++) { const r = w.region[y * G + x], last = runs[runs.length - 1]; if (last && last[0] === r) last[1]++; else runs.push([r, 1]); }
  return runs.map(([r, n]) => `${r}:${n}`).join(',');
});
const islandFile = {
  _comment: 'Written by tools/ninja/build.mjs: each row of cells\' regions run-length coded (region:count), region names by number, and climbable shrine platforms in cells [x, y, w, h, depth]: its picture, whose bottom depth rows are its roof (layer 1 in terrain.txt).',
  regions: ['Ember lands', 'Tide coast', 'Leaf forest', 'Storm peaks', 'Hidden Village', 'Yokai Marsh', 'Sea'],
  rows,
  buildings: sites.map(([x, y]) => [x - 1, y - 2, 3, 4, 3]),
};
writeFileSync(join(ROOT, 'web', 'src', 'world', 'terrain', 'island.json'), JSON.stringify(islandFile) + '\n');
const text = maskText(mask);
writeFileSync(join(ROOT, 'terrain.txt'), text);
writeFileSync(join(ROOT, 'data', 'terrain.txt'), text);
const map = chart(w, ground, sheet);
writePNG(join(MAP, 'chart.png'), map);

console.log(`island in ${Math.round(performance.now() - t0)} ms: ${ground.tiles.length} ground tiles (${ground.tiles.length - ground.animStart} moving), ${props.length} props of ${used.length} kinds, ${w.buildings.length} buildings`);
console.log(`terrain: layers 0/1/2/3 on ${check.layers.join(' / ')} cells, ${check.blocked} blocked (${((100 * check.blocked) / (G * G)).toFixed(2)}%), ${check.states} states`);
if (check.errs.length) { console.log(`INVALID: ${check.errs.join('; ')}`, check.unreachedFree); process.exitCode = 1; } else console.log('terrain: valid (blocked share, windows, connectivity, free-layer connectivity, hotspot cells)');
const f = follow(mask);
console.log(`crowd: ${f.jumps} jumps over 5 seeds, walk / straight (Manhattan) mean ${f.mean.toFixed(3)}, worst ${f.worst.toFixed(3)}, ${f.late} jumps longer than ~53 s of walking, ${f.redraws} hotspot redraws`);

save('overview.png', overview(ground, 2));
save('chart.png', map);
const shots = { hidden: [178, 176], ember: [176, 328], tide: [20, 178], leaf: [326, 178], storm: [176, 28], marsh: [262, 262], harbour: [8, 200], volcano: [130, 340] };
const named = { img: sheet.img, kinds: Object.fromEntries(sheet.kinds.map((k) => [k.name, k])) };
for (const [name, [cx, cy]] of Object.entries(shots)) save(`close-${name}.png`, closeup(ground, named, w.props, cx, cy, 52, 40, 0, 1));
console.log(`previews: art/test/ninja/ (${Object.keys(shots).length} close-ups, overview, chart); regions ${Object.keys(R).length}`);
