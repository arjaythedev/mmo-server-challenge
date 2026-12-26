// The nine squares against the server's map rules: '3' on exactly the 9 plots of 4 x 4 cells (58-61, 178-181,
// 298-301), nothing blocked within 3 cells of a plot or within 450 units of the lines x or y = 1500, 4500, 7500,
// blocked <= 20%, no lone blocked cells, and terrain.txt up to date.   node web/plaza-check.mjs [reference map]
import { readFileSync } from 'node:fs';
import * as R from './rules.js';
const m = R.buildMap(), N = R.N, rows = Array.from({ length: N }, (_, j) => Array.from({ length: N }, (_, i) => R.terrainCell(m, j * N + i)).join(''));
const read = f => { const l = readFileSync(f, 'utf8').trimEnd().split('\n'); return { head: l.slice(0, 2).join(), rows: l.slice(2) }; };
const plot = c => [58, 178, 298].some(a => c >= a && c <= a + 3), band = c => [58, 178, 298].some(a => c >= a - 3 && c <= a + 6);
const lane = c => [1500, 4500, 7500].some(l => Math.abs((c + 0.5) * 25 - l) < 450);
let wrong = 0, near = 0, inLane = 0, blocked = 0, lone = 0;
for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
  const c = rows[j][i];
  if (!'013'.includes(c) || (c === '3') !== (plot(i) && plot(j))) wrong++;
  if (c !== '0') continue;
  blocked++; if (band(i) && band(j)) near++; if (lane(i) || lane(j)) inLane++;
  if (![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => rows[j + b]?.[i + a] === '0')) lone++;
}
const file = read(new URL('../terrain.txt', import.meta.url)), stale = file.head !== R.TERRAIN_HEADER.join() || file.rows.join() !== rows.join();
let ref = ''; if (process.argv[2]) { const r = read(process.argv[2]); const same = r.rows.every((l, j) => [...l].every((c, i) => (c === '3') === (rows[j][i] === '3'))); ref = `, plots ${same ? 'match' : 'DIFFER from'} the reference`; if (!same) wrong++; }
const ok = !wrong && !near && !inLane && !lone && !stale && blocked <= 0.2 * N * N;
console.log(`wrong cells ${wrong}, blocked near a plot ${near}, in a lane ${inLane}, lone ${lone}, blocked ${(100 * blocked / N / N).toFixed(2)}%, terrain.txt ${stale ? 'STALE' : 'current'}${ref}: ${ok ? 'OK' : 'FAIL'}`);
if (!ok) process.exitCode = 1;
