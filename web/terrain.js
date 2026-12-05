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
