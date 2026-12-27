import type { Point } from '../../content/data.js';
import { clanOf, spriteName, type Game } from '../../content/fourwinds.js';
import { ninjaArt } from '../../render/sprites.js';

export const bossName = (g: Game, boss: number): string => g.oni.bosses[boss]?.name ?? 'The oni';

/** The URL of a boss's portrait. */
export const bossFace = (g: Game, boss: number): string => ninjaArt(`boss/${spriteName(g.oni.bosses[boss]?.sprite ?? 'Boss/GiantRedSamurai')}/Faceset.png`);

/** A boss's portrait as an image, for drawing on the canvas. */
const faces = new Map<string, HTMLImageElement>();
export function bossFaceImage(g: Game, boss: number): HTMLImageElement | null {
  const src = bossFace(g, boss);
  let i = faces.get(src);
  if (!i) { i = new Image(); i.src = src; faces.set(src, i); }
  return i.complete && i.naturalWidth ? i : null;
}

/** The raided village: its clan's name and colour, its shrine (where the oni heads) and the lair it comes from. */
export function villageOf(g: Game, clan: number): { name: string; colour: string; shrine: Point; lair: Point } {
  const c = clanOf(g, clan), v = g.places.villages.find((x) => x.clan === clan) ?? g.places.villages[0]!;
  return { name: c.name, colour: c.colour, shrine: v.shrine, lair: v.lair };
}
