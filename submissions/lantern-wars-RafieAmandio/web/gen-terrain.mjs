// Writes ../terrain.txt from rules.js buildMap() (water and building footprints = '0', everything else = '1'), and checks the
// map rules from docs/CORE.md that this map can break: <= 20% blocked, connected, no dead 10 x 10 window.
// Header 'free 3' / 'hotspot 2'; cells 0 blocked, 1 open, 3 hotspot plot.
//   node web/gen-terrain.mjs          (--dry: check only, leave terrain.txt alone)
// Nothing may be blocked on a square, in its clear band or in a lane (m.zone > 0).
import { writeFileSync } from 'node:fs';
import { buildMap, N, blockedCell, terrainCell, TERRAIN_HEADER, K } from './rules.js';

const t0 = Date.now(), m = buildMap();
const rows = [];
for (let j = 0; j < N; j++) { let s = ''; for (let i = 0; i < N; i++) s += terrainCell(m, j * N + i); rows.push(s); }
if (!process.argv.includes('--dry')) writeFileSync(new URL('../terrain.txt', import.meta.url), [...TERRAIN_HEADER, ...rows].join('\n') + '\n');

const open = p => !blockedCell(m, p);
let nb = 0; for (let p = 0; p < N * N; p++) if (!open(p)) nb++;
const seen = new Uint8Array(N * N), start = m.kind.findIndex((k, p) => open(p)), q = [start]; seen[start] = 1;
for (let h = 0; h < q.length; h++) { const p = q[h], i = p % N, j = (p / N) | 0; for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const x = i + a, y = j + b; if (x < 0 || y < 0 || x >= N || y >= N) continue; const r = y * N + x; if (!seen[r] && open(r)) { seen[r] = 1; q.push(r); } } }
let dead = 0; for (let wy = 0; wy < N; wy += 10) for (let wx = 0; wx < N; wx += 10) { let any = false; for (let y = wy; y < wy + 10 && !any; y++) for (let x = wx; x < wx + 10; x++) if (open(y * N + x)) { any = true; break; } if (!any) dead++; }
let inLane = 0; for (let p = 0; p < N * N; p++) if (m.zone[p] && !open(p)) inLane++;
const count = k => m.kind.reduce((n, v) => n + (v === k), 0);
console.log(`terrain.txt: ${(100 * nb / N / N).toFixed(2)}% blocked, ${q.length === N * N - nb ? 'connected' : `NOT connected (${N * N - nb - q.length} cells cut off)`}, dead windows ${dead}, squares ${m.festivals.length} (blocked on one or in a lane: ${inLane}), bridges ${count(K.BRIDGE)}, roads ${count(K.ROAD)}, ${Date.now() - t0} ms`);
if (nb / N / N > 0.2 || q.length !== N * N - nb || dead || inLane) process.exit(1);
