/** The island's shared data file (island.json, written by tools/ninja/build.mjs) and the view rectangle. */

/** A building, in cells: its picture's corner and size, and how many bottom rows are its footprint (its roof, layer 1). */
export type BuildingCells = [x: number, y: number, w: number, h: number, depth: number];

export interface IslandFile {
  /** Region names by number (world/terrain/kinds.ts). */
  regions: string[];
  /** Each row of cells' regions, run-length coded: a region digit then its run, e.g. "6:12,3:40". */
  rows: string[];
  buildings: BuildingCells[];
}

export interface View { x: number; y: number; w: number; h: number }
