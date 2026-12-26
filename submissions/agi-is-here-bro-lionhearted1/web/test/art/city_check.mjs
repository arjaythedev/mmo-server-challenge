// Checks the G-greenways city plan against the server's grids:
//   node test/art/city_check.mjs [mapDir]      (default ../map/G-greenways next to web/)
// - the game's wall grid (game/city.js wallGrid) equals city.txt cell for cell
// - every cell the server lets you walk on looks walkable (no water, no building), every blocked one is a building
// - the avenue cells ('7' in terrain.txt) are road, sidewalk, median or junction in the plan, and nothing else is
import { readFileSync } from 'node:fs';
import { buildCity, N, G, CITY, VENUES } from '../../render/cityplan.js';
import { wallGrid } from '../../game/city.js';

const dir = process.argv[2] || new URL('../../../map/G-greenways/', import.meta.url).pathname;
const cat = JSON.parse(readFileSync(new URL('../../assets/catalog.json', import.meta.url)));
const lines = f => readFileSync(dir + '/' + f, 'utf8').split('\n').filter(l => l.length === N);
const city = lines('city.txt'), terrain = lines('terrain.txt');
const t0 = performance.now(), plan = buildCity(cat), ms = performance.now() - t0;
const walls = wallGrid(plan), ROADY = new Set([G.ROAD, G.PAVE, G.MEDIAN]);
let wallBad = 0, look = 0, water = 0, road = 0; const ex = [];
for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
  const i = y * N + x, g = plan.ground[i], blocked = city[y][x] === '1', t = terrain[y][x];
  if (!!walls[i] !== blocked) { wallBad++; if (ex.length < 5) ex.push(['wall', x, y]); }
  if (blocked !== (g === G.ROOF)) { look++; if (ex.length < 5) ex.push(['look', x, y, g]); }
  if (!blocked && g === G.WATER) water++;
  if ((t === '7') !== (ROADY.has(g) && plan.fixed[i] > 0 && x >= CITY[0] && x < CITY[1] && y >= CITY[0] && y < CITY[1] && !isBay(x, y))) { road++; if (ex.length < 8) ex.push(['road', x, y, t, g]); }
}
function isBay(x, y) { return VENUES.some(v => x >= v.cx - 3 && x <= v.cx + 3 && y >= v.bay.top - 1 && y < v.cy + 27); }
const bad = plan.objects.filter(o => o.k === 'building' && !o.podium).filter(o => { for (let y = o.y; y < o.y + o.h; y++) for (let x = o.x; x < o.x + o.w; x++) if (city[y][x] !== '1') return true; return false; });
console.log(`plan built in ${ms | 0} ms: ${plan.objects.length} objects, ${plan.venues.length} venues`);
console.log(`wall grid vs city.txt: ${wallBad} cells differ`);
console.log(`blocked cells that don't look blocked / walkable cells drawn as a building: ${look}`);
console.log(`buildings poking out of a footprint: ${bad.length}`);
console.log(`avenue cells that don't match terrain.txt: ${road}`);
console.log(`pond cells (water the server lets you walk on): ${water}`);
if (ex.length) console.log('examples', JSON.stringify(ex));
process.exit(wallBad || look || bad.length || road ? 1 : 0);
