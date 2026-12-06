// Port of crates/common/src/terrain.rs. The client only uses it for drawing
// and for picking sensible clicks; the server decides what's legal.

export const WORLD = 10000;
export const SHORE_WIDTH = 500;
export const OFFSHORE_X = 4500;
export const TOWN_COUNT = 10;
export const PIER_LENGTH = 200;
export const DOCK_DY = 40, DOCK_HALF_WIDTH = 10, DOCK_LENGTH = 60, BUILDING_INLAND = 60;
const TAU = Math.PI * 2;

export const coastX = (y) => 1000 + 120 * Math.sin(TAU * y / 2500) + 60 * Math.sin(TAU * y / 900);
export const townY = (i) => 500 + 1000 * i;
export const nearestTown = (y) => Math.max(0, Math.min(TOWN_COUNT - 1, Math.round((y - 500) / 1000)));
export const buildingPos = (i) => [coastX(townY(i)) - BUILDING_INLAND, townY(i)];
export function dockRect(i) {
  const dy = townY(i) + DOCK_DY;
  const cx = coastX(dy);
  return [cx - 5, cx + DOCK_LENGTH, dy - DOCK_HALF_WIDTH, dy + DOCK_HALF_WIDTH];
}
export function onDock(x, y) {
  const [x0, x1, y0, y1] = dockRect(nearestTown(y - DOCK_DY));
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}
export function pierYs() {
  const out = [];
  for (let y = 250; y <= WORLD; y += 500) out.push(y);
  return out;
}
export function onPier(x, y) {
  const k = Math.round((y - 250) / 500);
  if (k < 0) return false;
  const py = 250 + 500 * k;
  if (py > WORLD || Math.abs(y - py) > 4) return false;
  const cx = coastX(py);
  return x >= cx - 5 && x <= cx + PIER_LENGTH;
}
export const isLand = (x, y) => x < coastX(y);
export function zoneAt(x, y) {
  if (x < coastX(y) + SHORE_WIDTH) return 0;
  if (x < OFFSHORE_X) return 1;
  return 2;
}
export const isOpenWater = (x, y) => !isLand(x, y) && !onPier(x, y) && !onDock(x, y);
export const inBounds = (x, y) => x >= 0 && y >= 0 && x <= WORLD && y <= WORLD;

// ------------------------------------------------------------ core terrain
// The core terrain map (docs/CORE.md -> Terrain), the same file the server
// and the bots load: 400 lines of 400 hex digits, one per 25 x 25 cell, each
// a bitmask of the layers allowed there. Tidepool: layer 0 on foot, 1 in a
// boat; '1' land and piers, '2' open water, '3' docks (where you launch).
export const LAYER_FOOT = 0, LAYER_BOAT = 1;
const CELL = 25, GRID = 400;
let cells = null;
export function loadMap(text) {
  const lines = text.split('\n').map((l) => l.replace(/\r$/, '')).filter((l, i, a) => l.length || i < a.length - 1);
  if (lines.length < GRID) return false;
  const c = new Uint8Array(GRID * GRID);
  for (let r = 0; r < GRID; r++) for (let k = 0; k < GRID; k++) c[r * GRID + k] = parseInt(lines[r][k], 16) || 0;
  cells = c;
  return true;
}
const f32 = Math.fround;
export function cellOf(x, y) {
  const c = Math.min(GRID - 1, Math.max(0, Math.floor(f32(f32(x) / CELL))));
  const r = Math.min(GRID - 1, Math.max(0, Math.floor(f32(f32(y) / CELL))));
  return r * GRID + c;
}
// Without the map file (it failed to load), fall back to the geometry it was made from.
export function allowedAt(x, y, layer) {
  if (cells) return ((cells[cellOf(x, y)] >> layer) & 1) === 1;
  if (layer === LAYER_FOOT) return isLand(x, y) || onPier(x, y) || onDock(x, y);
  if (layer === LAYER_BOAT) return isOpenWater(x, y) || onDock(x, y);
  return false;
}
// Can you switch between foot and boat here? (a dock cell)
export const canLaunch = (x, y) => allowedAt(x, y, LAYER_FOOT) && allowedAt(x, y, LAYER_BOAT);
// Port of core::step_terrain (crates/common/src/core.rs), in f32 like the server:
// one tick of movement on `layer`, sliding along or stopping at cells it can't enter.
export function stepTerrain(x, y, dx, dy, layer) {
  const S = 5;
  const clamp = (v) => Math.min(WORLD, Math.max(0, v));
  const tx = clamp(f32(x + f32(dx * S))), ty = clamp(f32(y + f32(dy * S)));
  if (allowedAt(tx, ty, layer)) return [tx, ty];
  if (dx !== 0 && allowedAt(tx, y, layer)) return [tx, y];
  if (dy !== 0 && allowedAt(x, ty, layer)) return [x, ty];
  return [x, y];
}
