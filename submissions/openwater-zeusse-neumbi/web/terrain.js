// Port of crates/common/src/archipelago.rs (+ the core terrain map in
// crates/common/src/core.rs). The client only uses it for drawing and for
// picking sensible clicks; the server decides what's legal.

export const WORLD = 10000;
export const CELL = 25;
export const GRID = 400;
export const SQUARE_CELLS = 4; // S: Reef Atoll edge in cells (100 x 100 u)
export const S_CELLS = SQUARE_CELLS;
export const ORIGINS = [18, 138, 258, 378]; // 4x4 atoll square origins (cells)
export const ZONE0_MAX = 450;
export const ZONE1_MAX = 1150;
export const TOWN_RADIUS = 140;
export const SPAWN_CLEARANCE = 600;
export const FREE_MASK = 3, HOTSPOT_MASK = 2;
export const ZONE_REEF_SHALLOWS = 0, ZONE_MID_SEA = 1, ZONE_ABYSSAL = 2;
export const ZONE_NAMES = ['Reef Shallows', 'Mid-Sea Channels', 'Abyssal Deep'];

// Centre (world units) of the square whose origin cell is `origin`, for S cells.
export const centreOf = (origin, s = SQUARE_CELLS) => (origin + s / 2) * CELL;
export const centerOf = centreOf;

const NAMES = ['Coral Keys', 'Pelican Shoal', 'Siren Atoll', 'Driftwood Cay', 'Tidebreaker', 'Emerald Reef', 'Gale Harbor', 'Amber Shoal', 'Sunken Spire', 'Marlin Cay', 'Kraken Reach', 'Pearl Basin', 'Stormwatch', 'Cobalt Reef', 'Trident Key', 'Abyssal Gate'];
// The 16 named Reef Atolls, row-major over y origins then x origins.
export const ATOLLS = NAMES.map((name, i) => ({
  name, index: i,
  cx: centreOf(ORIGINS[i % 4]), cy: centreOf(ORIGINS[Math.floor(i / 4)]),
  x: centreOf(ORIGINS[i % 4]), y: centreOf(ORIGINS[Math.floor(i / 4)]),
}));

/** (index, distance) of the nearest atoll centre: destructures like a Rust
 * tuple and also carries .index/.dist/.d/.name/.cx/.cy for convenience. */
export function nearestAtoll(x, y) {
  let bi = 0, bd = Infinity;
  for (let i = 0; i < ATOLLS.length; i++) {
    const a = ATOLLS[i], d = Math.hypot(x - a.cx, y - a.cy);
    if (d < bd) { bi = i; bd = d; }
  }
  const a = ATOLLS[bi], out = [bi, bd];
  out.index = bi; out.i = bi; out.dist = bd; out.d = bd;
  out.name = a.name; out.cx = a.cx; out.cy = a.cy; out.x = a.cx; out.y = a.cy;
  return out;
}
export const nearest_atoll = nearestAtoll;

/** Casting zone: <=450 Reef Shallows, 450..=1150 Mid-Sea, >1150 Abyssal. */
export function zoneAt(x, y) {
  const d = nearestAtoll(x, y)[1];
  if (d <= ZONE0_MAX) return ZONE_REEF_SHALLOWS;
  if (d <= ZONE1_MAX) return ZONE_MID_SEA;
  return ZONE_ABYSSAL;
}
export const zone_at = zoneAt;
/** Shop reach: within 140u of any Reef Atoll centre. */
export const atTown = (x, y) => nearestAtoll(x, y)[1] <= TOWN_RADIUS;
export const at_town = atTown;
/** Open water: anywhere inside the world bounds. */
export const isOpenWater = (x, y) => x >= 0 && y >= 0 && x <= WORLD && y <= WORLD;
export const is_open_water = isOpenWater;
export const inBounds = isOpenWater;

// ------------------------------------------------------------ core terrain
// 400 lines of 400 hex digits, one per 25x25 cell, each a bitmask of the
// layers allowed there, after optional `free` / `hotspot` header lines.
// Archipelago: '1' (layer 0, open sea) everywhere, '3' (layers 0+1) is the
// 16 Reef Atoll squares. Layers: 0 = sailing on open water, 1 = anchored at
// a Reef Atoll / floating Fish Market.
export const LAYER_OPEN = 0, LAYER_ANCHOR = 1;
export const LAYER_FOOT = LAYER_OPEN, LAYER_SKIFF = LAYER_ANCHOR;
export const LAYER_BAY = 2, LAYER_OFFSHORE = 3;
// Boats never gate terrain layers in the Archipelago (no locked layers on
// the map); vessel level gates casting zones instead (see zoneAt).
export const boatLayer = () => LAYER_OPEN;
let cells = null;
function matchesGeometry(c) {
  const want = ORIGINS.length * ORIGINS.length * SQUARE_CELLS * SQUARE_CELLS;
  let anchors = 0;
  for (let r = 0; r < GRID; r++) for (let col = 0; col < GRID; col++) {
    const v = c[r * GRID + col];
    if ((v & 1) !== 1) return false;
    const hot = (v & 2) !== 0;
    const inSq = ORIGINS.some((ox) => col >= ox && col < ox + SQUARE_CELLS)
      && ORIGINS.some((oy) => r >= oy && r < oy + SQUARE_CELLS);
    if (hot !== inSq) return false;
    if (hot) anchors++;
  }
  return anchors === want;
}
export function loadMap(text, { matchGeometry = false } = {}) {
  if (!text) return false;
  const lines = text.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.length && !/^(free|hotspot)\s/.test(l));
  if (lines.length < GRID) return false;
  const c = new Uint8Array(GRID * GRID);
  for (let r = 0; r < GRID; r++) for (let k = 0; k < GRID; k++) c[r * GRID + k] = parseInt(lines[r][k], 16) || 0;
  if (matchGeometry && !matchesGeometry(c)) return false;
  cells = c;
  return true;
}
const f32 = Math.fround;
export function cellOf(x, y) {
  const c = Math.min(GRID - 1, Math.max(0, Math.floor(f32(f32(x) / CELL))));
  const r = Math.min(GRID - 1, Math.max(0, Math.floor(f32(f32(y) / CELL))));
  return r * GRID + c;
}
function inAtollSquare(x, y) {
  const half = SQUARE_CELLS * CELL / 2;
  const a = ATOLLS[nearestAtoll(x, y)[0]];
  return Math.abs(x - a.cx) <= half && Math.abs(y - a.cy) <= half;
}
// Without the map file, fall back to the geometry it was made from: open
// sea on layer 0 everywhere, anchored layer 1 only inside an atoll square.
export function allowedAt(x, y, layer) {
  if (cells) return ((cells[cellOf(x, y)] >> layer) & 1) === 1;
  if (!isOpenWater(x, y)) return false;
  if (layer === LAYER_OPEN) return true;
  if (layer === LAYER_ANCHOR) return inAtollSquare(x, y);
  return false;
}
// Can you anchor here? (a Reef Atoll cell: layers 0 and 1 both allowed)
export const canAnchor = (x, y) => allowedAt(x, y, LAYER_OPEN) && allowedAt(x, y, LAYER_ANCHOR);
export const canLaunch = canAnchor;
// Port of core::step_terrain, in f32 like the server: one tick of movement
// on `layer`, sliding along or stopping at cells it can't enter.
export function stepTerrain(x, y, dx, dy, layer) {
  const STEP = 5;
  const clamp = (v) => Math.min(WORLD, Math.max(0, v));
  const tx = clamp(f32(x + f32(dx * STEP))), ty = clamp(f32(y + f32(dy * STEP)));
  if (allowedAt(tx, ty, layer)) return [tx, ty];
  if (dx !== 0 && allowedAt(tx, y, layer)) return [tx, y];
  if (dy !== 0 && allowedAt(x, ty, layer)) return [x, ty];
  return [x, y];
}
// Load the terrain map: /data/terrain.txt first (the self-contained
// submission copy), falling back cleanly to /data/archipelago_terrain.txt
// (the root repo layout). Never throws.
export async function loadTerrainData() {
  for (const url of ['/data/terrain.txt', '/data/archipelago_terrain.txt', 'data/terrain.txt', 'data/archipelago_terrain.txt']) {
    try {
      const r = await fetch(url);
      if (r.ok && loadMap(await r.text(), { matchGeometry: true })) return true;
    } catch { /* try the next location */ }
  }
  return false;
}
