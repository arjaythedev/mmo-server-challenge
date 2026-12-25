/** Loads the island's data: the core map (data/terrain.txt) and island.json beside this module. Its art is features/terrain's. */

import { loadText, relativeTo } from '../../core/assets.js';
import { Terrain } from './map.js';
import type { IslandFile } from './types.js';

const ISLAND = relativeTo(import.meta.url).json<IslandFile>('island.json');

export async function loadTerrain(): Promise<Terrain> {
  const [core, island] = await Promise.all([loadText('data/terrain.txt'), ISLAND.load()]);
  return new Terrain(core, island);
}
