// What main.ts needs to start that isn't a feature: the island's data (with a plain stand-in while the island is
// being rebuilt), what the camera follows, and fitting the canvas to the window.

import type { Bus } from './core/events.js';
import type { Store } from './core/store.js';
import type { Renderer, Camera } from './render/renderer.js';
import type { PrefStore } from './settings/prefs.js';
import { GRID } from './world/grid.js';
import { glide } from './world/move.js';
import { loadTerrain } from './world/terrain/load.js';
import type { Terrain } from './world/terrain/map.js';

/** The island's data; if its files can't be read, open ground everywhere (layers 0 and 1), so the game still runs. */
export async function loadIsland(): Promise<Terrain> {
  try {
    return await loadTerrain();
  } catch (e) {
    console.warn('the island did not load, playing on open ground:', e);
    return { mask: new Uint8Array(GRID * GRID).fill(3), free: 3, maskAt: () => 3 } as unknown as Terrain;
  }
}

/** What the view follows: you, once you're in the world, on your layer; and whether it may shake. */
export function cameraOn(store: Store, prefs: PrefStore): Camera {
  const joined = () => store.state.player.joined, mv = () => store.state.movement;
  return {
    target: (now) => (joined() ? glide(mv(), now) : null),
    stand: () => (joined() ? mv().to : null),
    plane: () => (joined() ? mv().auth?.layer ?? 0 : 0),
    shakes: () => prefs.get('shake') && !prefs.calm(),
  };
}

/** Fits the game to the window: the canvas, then the HUD's pixel sizes, telling the HUD when those changed. */
export function fit(render: Renderer, bus: Bus, prefs: PrefStore): void {
  const px = prefs.px, pad = prefs.padPx;
  render.resize();
  prefs.apply();
  if (prefs.px !== px || prefs.padPx !== pad) bus.emit('view:resized', { hudPx: prefs.px !== px, padPx: prefs.padPx !== pad });
}
