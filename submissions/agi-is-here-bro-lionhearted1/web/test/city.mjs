// Exports the city's solid cells (web/game/city.js) to data/city.txt for the server's spawn and opportunity rules.
// Run after the art's city layout changes:  node web/test/city.mjs      Check it is current:  node web/test/city.mjs --check
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { buildCity } from '../render/cityplan.js';
import { wallGrid, toText } from '../game/city.js';

const cat = JSON.parse(readFileSync(new URL('../assets/catalog.json', import.meta.url)));
const out = new URL('../../data/city.txt', import.meta.url);
const text = toText(wallGrid(buildCity(cat)));
if (process.argv.includes('--check')) {
  const ok = existsSync(out) && readFileSync(out, 'utf8') === text;
  console.log(ok ? 'data/city.txt matches the city plan' : 'data/city.txt is stale: run node web/test/city.mjs');
  process.exit(ok ? 0 : 1);
}
writeFileSync(out, text);
const solid = [...text].filter(c => c === '1').length;
console.log(`data/city.txt: ${solid} solid cells (${(solid / 1600).toFixed(1)}%)`);
