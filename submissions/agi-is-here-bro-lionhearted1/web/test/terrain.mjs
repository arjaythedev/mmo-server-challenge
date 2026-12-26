// The shipped terrain.txt against the client city: every cell a walker can't enter on the server (layer 0 not allowed)
// must be a wall in data/city.txt, so client prediction stops first, and spawns and opportunities (which avoid
// city.txt walls) never land where the server blocks walking. Venue plazas must be walkable.
//   node web/test/terrain.mjs
import { readFileSync } from 'node:fs';
import { buildCity, VENUES } from '../render/cityplan.js';

const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
const rows = read('../../terrain.txt').split('\n').filter(l => /^[0-9A-Fa-f]+$/.test(l) && l.length > 20);
const city = read('../../data/city.txt').split('\n').filter(l => l.length);
const N = rows.length, CELL = 10000 / N;
let fail = 0;
const check = (ok, msg) => { if (!ok) { fail++; if (fail <= 10) console.log('FAIL', msg); } };

check(N === city.length, `grid sizes differ: terrain ${N}, city ${city.length}`);
let blocked = 0, extra = 0;
for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
  const walk = parseInt(rows[r][c], 16) & 1, wall = city[r][c] === '1';
  if (!walk) { blocked++; check(wall, `cell ${c},${r}: server blocks walking but city.txt has no wall`); }
  else if (wall) extra++;
}
buildCity(JSON.parse(read('../assets/catalog.json')));
for (const v of VENUES) {
  const c = Math.floor(v.x / CELL), r = Math.floor(v.y / CELL);
  check(parseInt(rows[r][c], 16) & 1, `venue ${v.name || ''} at ${v.x},${v.y} is not walkable`);
  if (v.bay?.stop) {
    const s = v.bay.stop, bc = Math.floor(s.x / CELL), br = Math.floor(s.y / CELL);
    check(parseInt(rows[br][bc], 16) & 1, `venue ${v.name || ''} drop-off at ${s.x},${s.y} is not walkable`);
  }
}
console.log(`terrain: ${blocked} cells block walkers, all walls in city.txt; city.txt has ${extra} more walls the server allows (client-only)`);
console.log(fail ? `${fail} problems` : 'terrain.txt and the client city agree');
process.exit(fail ? 1 : 0);
