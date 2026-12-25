/** The island art's file (art/world.json, written by tools/ninja/build.mjs) and what the painter makes of it. */

export type { View } from '../../../world/terrain/types.js';

/** A cut of props.png: name, corner, frame size, foot inside a frame, frames side by side, drawn flat, base offset. */
export type KindRow = [name: string, x: number, y: number, w: number, h: number, ax: number, ay: number, frames: number, flat: 0 | 1, sort: number];

export interface WorldArtFile {
  tile: number;
  grid: number;
  /** Tiles a row in ground.png. */
  cols: number;
  /** Tiles from here on move: a cell shows tile + (animation frame % frames). */
  animStart: number;
  frames: number;
  tiles: number;
  kinds: KindRow[];
  /** [kind, x, y] triples, flat, in world px: each prop's foot. */
  props: number[];
}

/** A standing thing as the painter keeps it: its cut and where its picture's corner is, in world px. */
export interface Prop { kind: number; name: string; x: number; y: number; w: number; h: number; sx: number; sy: number; frames: number; base: number; foot: [number, number] }

/** Something the painter hands the sprite pass that paints itself. */
export interface Painted { base: number; paint: (g: import('../../../render/painter.js').Painter) => void }

/** The island's art as loaded: world.json, the ground tiles, the props' sheet, and each cell's tile from cells.png. */
export interface ArtFiles { world: WorldArtFile; ground: HTMLImageElement; props: HTMLImageElement; cells: Uint16Array }
