/**
 * The world's grid: a tile and a cell are both 16 world px (one 25-unit core cell is one 16 px tile, so a unit is
 * 0.64 px at scale 1), cells across, world px per unit, and the tile animation step.
 */

export const TILE = 16, CELL = 16, GRID = 400, TILES = GRID, UNIT = CELL / 25, FRAME_MS = 150;
