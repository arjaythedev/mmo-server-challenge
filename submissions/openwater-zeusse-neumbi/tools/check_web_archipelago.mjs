// Rust/JS parity check: web/terrain.js mirror vs crates/common/src/archipelago.rs
// and data/archipelago_terrain.txt. Run: node tools/check_web_archipelago.mjs
import fs from 'node:fs';
import {
  ATOLLS, SQUARE_CELLS, ORIGINS, CELL, GRID, loadMap, allowedAt, LAYER_OPEN, LAYER_ANCHOR,
} from '../web/terrain.js';

const fail = (msg) => { console.error(`FAIL: ${msg}`); process.exit(1); };
const rust = fs.readFileSync(new URL('../crates/common/src/archipelago.rs', import.meta.url), 'utf8');
const m = rust.match(/const ATOLL_NAMES: \[&str; 16\] = \[([\s\S]*?)\];/);
if (!m) fail('ATOLL_NAMES not found in archipelago.rs');
const names = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
if (names.length !== 16) fail(`Rust ATOLL_NAMES has ${names.length} names, want 16`);
if (SQUARE_CELLS !== 4) fail(`SQUARE_CELLS=${SQUARE_CELLS}, want 4`);
if (JSON.stringify(ORIGINS) !== JSON.stringify([18, 138, 258, 378])) fail(`ORIGINS=${ORIGINS}`);
if (ATOLLS.length !== 16) fail(`ATOLLS.length=${ATOLLS.length}, want 16`);
const centres = [500, 3500, 6500, 9500];
for (let i = 0; i < 16; i++) {
  const a = ATOLLS[i], cx = centres[i % 4], cy = centres[Math.floor(i / 4)];
  if (a.name !== names[i] || a.cx !== cx || a.cy !== cy) {
    fail(`ATOLLS[${i}] = (${a.name}, ${a.cx}, ${a.cy}) want (${names[i]}, ${cx}, ${cy})`);
  }
}

const text = fs.readFileSync(new URL('../data/archipelago_terrain.txt', import.meta.url), 'utf8');
if (loadMap(text, { matchGeometry: true }) !== true) fail('loadMap(matchGeometry) rejected data/archipelago_terrain.txt');
const inOrigins = (v) => ORIGINS.some((o) => v >= o && v < o + SQUARE_CELLS);
let anchors = 0;
for (let r = 0; r < GRID; r++) {
  for (let c = 0; c < GRID; c++) {
    const x = (c + 0.5) * CELL, y = (r + 0.5) * CELL;
    if (!allowedAt(x, y, LAYER_OPEN)) fail(`layer 0 disallowed at cell (${c}, ${r})`);
    const want = inOrigins(c) && inOrigins(r);
    const got = allowedAt(x, y, LAYER_ANCHOR);
    if (got !== want) fail(`layer 1 at cell (${c}, ${r}): got ${got}, want ${want}`);
    if (got) anchors++;
  }
}
if (anchors !== 256) fail(`anchor cells=${anchors}, want 256`);

const stale = [];
for (let r = 0; r < GRID; r++) {
  const row = new Array(GRID).fill('1');
  for (const oy of [68, 188, 308]) if (r >= oy && r < oy + 7) {
    for (const ox of [68, 188, 308]) for (let c = ox; c < ox + 7; c++) row[c] = '3';
  }
  stale.push(row.join(''));
}
const staleText = `free 3\nhotspot 2\n${stale.join('\n')}\n`;
if (loadMap(staleText, { matchGeometry: true }) !== false) fail('stale 9-atoll map accepted');
if (!allowedAt(500, 500, LAYER_ANCHOR)) fail('rejected stale map overwrote cells');
console.log(`check_web_archipelago: PASS 16 atolls, names/centres match Rust, ${GRID * GRID} cells checked, ${anchors} anchor cells, stale 9-atoll map rejected`);
