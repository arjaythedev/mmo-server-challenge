// The Ninja Adventure sheets (render/ninja/, CC0) and how to cut and draw them. Characters are 4 columns (down, up,
// left, right) by 7 rows of 16 px: rows 0 to 3 walk, 4 throw, 5 jump, 6 the odd poses (hurt, item held up, two
// specials). Monsters are 4 by 4 of 16 px, columns as the characters'. Animals are two 16 px-ish frames side on,
// looking left. Bosses are strips of frames facing you; the dragon is drawn in segments (oni.ts). A sheet that is
// not there yet draws nothing (and on the first frame they are loading).

import { relativeTo } from '../core/assets.js';
import { CELL } from '../world/grid.js';
import type { Painter } from './painter.js';

const own = relativeTo(import.meta.url);

/** The URL of a file in render/ninja/, for <img> in markup (portraits, shop previews). */
export const ninjaArt = (path: string): string => own.url(`ninja/${path}`);
/** A character's portrait (Faceset), by its sprite name (NinjaRed). */
export const faceArt = (name: string): string => ninjaArt(`face/${name}.png`);
/** A character's whole sheet, by its sprite name. */
export const charArt = (name: string): string => ninjaArt(`char/${name}.png`);

export const uiSheetPath = (path: string): string => `../../ui/ninja/${path}`;

const cache = new Map<string, HTMLImageElement>();

/** A sheet by its path under render/ninja/, or null while it loads or if it isn't there. */
export function sheet(path: string): HTMLImageElement | null {
  let i = cache.get(path);
  if (!i) { i = new Image(); i.src = ninjaArt(path); cache.set(path, i); }
  return i.complete && i.naturalWidth ? i : null;
}

/** Game pixels per sprite pixel: a 16 px sprite stands one cell (25 units) tall. */
export const SPRITE_SCALE = Math.max(1, Math.round(CELL / 16));

/** The sheet column for a wire facing (0 down, 1 left, 2 right, 3 up). */
export const COLUMN = [0, 2, 3, 1] as const;

/** A character's pose: walking (frame 0 to 3; idle is frame 0), throwing, jumping, hurt, holding something up. */
export type Pose = 'walk' | 'throw' | 'jump' | 'hurt' | 'item';

export const charName = (name: string): string => name;

/** Draws a character standing at foot (x, y): pose, facing, walk frame. */
export function drawChar(g: Painter, name: string, x: number, y: number, facing: number, pose: Pose, frame = 0, k = SPRITE_SCALE): boolean {
  const img = sheet(`char/${charName(name)}.png`);
  if (!img) return false;
  const col = COLUMN[facing & 3];
  let sx = col * 16, sy = (frame & 3) * 16;
  if (pose === 'throw') sy = 4 * 16;
  else if (pose === 'jump') sy = 5 * 16;
  else if (pose === 'hurt') { sx = 0; sy = 6 * 16; }
  else if (pose === 'item') { sx = 16; sy = 6 * 16; }
  g.drawImage(img, sx, sy, 16, 16, Math.round(x - 8 * k), Math.round(y - 15 * k), 16 * k, 16 * k);
  return true;
}

/** Draws a yokai (a 4 x 4 monster sheet) at foot (x, y). */
export function drawMonster(g: Painter, name: string, x: number, y: number, facing: number, frame: number, k = SPRITE_SCALE): boolean {
  const img = sheet(`monster/${name}.png`);
  if (!img) return false;
  g.drawImage(img, COLUMN[facing & 3] * 16, (frame & 3) * 16, 16, 16, Math.round(x - 8 * k), Math.round(y - 15 * k), 16 * k, 16 * k);
  return true;
}

/** Draws an animal (two frames side on, looking left; `right` mirrors it) at foot (x, y). */
export function drawAnimal(g: Painter, name: string, x: number, y: number, right: boolean, frame: number, k = SPRITE_SCALE): boolean {
  const img = sheet(`animal/${name}.png`);
  if (!img) return false;
  const w = img.naturalWidth / 2, h = img.naturalHeight;
  g.save();
  g.translate(Math.round(x), Math.round(y));
  if (right) g.scale(-1, 1);
  g.drawImage(img, (frame & 1) * w, 0, w, h, Math.round(-w / 2) * k, (-h + 1) * k, w * k, h * k);
  g.restore();
  return true;
}

/** Draws frame `n` of a horizontal strip of frames `w` px wide, centred on (x, y) or with its foot at (x, y). */
export function drawStrip(g: Painter, path: string, w: number, n: number, x: number, y: number, k = SPRITE_SCALE, foot = false): boolean {
  const img = sheet(path);
  if (!img) return false;
  const count = Math.max(1, Math.floor(img.naturalWidth / w)), h = img.naturalHeight, i = ((n % count) + count) % count;
  g.drawImage(img, i * w, 0, w, h, Math.round(x - (w * k) / 2), Math.round(foot ? y - h * k : y - (h * k) / 2), w * k, h * k);
  return true;
}

/** How many frames a strip of frames `w` px wide holds (1 while it loads). */
export const framesIn = (path: string, w: number): number => { const i = sheet(path); return i ? Math.max(1, Math.floor(i.naturalWidth / w)) : 1; };

/** Draws a whole small image (an item icon, a part of the dragon) centred on (x, y), turned by `angle`. */
export function drawTurned(g: Painter, path: string, x: number, y: number, angle: number, k = SPRITE_SCALE, alpha = 1): boolean {
  const img = sheet(path);
  if (!img) return false;
  g.save();
  g.translate(Math.round(x), Math.round(y));
  g.rotate(angle);
  if (alpha < 1) g.globalAlpha *= alpha;
  g.drawImage(img, (-img.naturalWidth * k) / 2, (-img.naturalHeight * k) / 2, img.naturalWidth * k, img.naturalHeight * k);
  g.restore();
  return true;
}

/** A soft shadow under someone's feet. */
export function shadow(g: Painter, x: number, y: number, r: number): void {
  g.fillStyle = 'rgb(16 12 10 / 0.3)';
  g.beginPath();
  g.ellipse(Math.round(x), Math.round(y), r, Math.max(2, r * 0.4), 0, 0, Math.PI * 2);
  g.fill();
}

/** A clan ring on the ground at someone's feet, in the clan's colour. */
export function clanRing(g: Painter, x: number, y: number, r: number, colour: string, alpha = 0.85): void {
  g.save();
  g.globalAlpha *= alpha;
  g.strokeStyle = colour;
  g.lineWidth = Math.max(1, SPRITE_SCALE);
  g.beginPath();
  g.ellipse(Math.round(x), Math.round(y), r, Math.max(2, r * 0.42), 0, 0, Math.PI * 2);
  g.stroke();
  g.restore();
}

/** A health bar over someone: pct of it full. */
export function healthBar(g: Painter, x: number, y: number, pct: number, w = 22, colour?: string): void {
  const h = Math.max(3, SPRITE_SCALE * 2);
  g.fillStyle = 'rgb(20 12 14 / 0.85)';
  g.fillRect(Math.round(x - w / 2) - 1, Math.round(y) - 1, w + 2, h + 2);
  g.fillStyle = colour ?? (pct > 50 ? '#8fd16a' : pct > 25 ? '#f0c040' : '#e5533d');
  g.fillRect(Math.round(x - w / 2), Math.round(y), Math.max(1, Math.round((w * pct) / 100)), h);
}
