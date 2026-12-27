// The interface's pixel art from the Ninja Adventure pack (ui/ninja/, CC0): item icons, emotes, keycaps and the
// rest, as <img> for markup strings. Scaled up without smoothing, so they stay crisp.

import { relativeTo } from '../core/assets.js';

const own = relativeTo(import.meta.url);

/** The URL of a file in ui/ninja/. */
export const uiArt = (path: string): string => own.url(`ninja/${path}`);

/** A pixel image from ui/ninja/ as an <img>, `size` px wide (its height follows). */
export const icon = (path: string, size = 32, cls = '', title = ''): string =>
  `<img class="px ${cls}" src="${uiArt(path)}" width="${size}" alt="${title}"${title ? ` title="${title}"` : ''}>`;

/** An item's icon as the table names it ('Items/Food/Onigiri'). */
export const itemIcon = (tablePath: string, size = 32, cls = ''): string => icon(`items/${tablePath.replace(/^Items\//, '')}.png`, size, cls);

/** Emote 0 to 29's bubble. */
export const emoteArt = (emote: number): string => uiArt(`Emote/emote${emote + 1}.png`);

/** Common icons by meaning. */
export const ICONS = {
  ryo: 'items/Treasure/GoldCoin.png', scroll: 'items/Other/Letter.png', heart: 'Receptacle/IconHeart.png', fortune: 'items/Other/Clover.png',
  moon: 'items/Other/Moon.png', chest: 'items/Treasure/LittleTreasureChest.png', bigChest: 'items/Treasure/BigTreasureChest.png', cup: 'items/Treasure/GoldCup.png',
  key: 'items/Treasure/GoldKey.png', merit: 'items/Symbol/Upgrade.png', heal: 'items/Symbol/Heal.png', vision: 'items/Symbol/Vision.png', note: 'items/Symbol/Note.png', sun: 'items/Symbol/Sun.png',
  shuriken: 'items/Projectile/Shuriken.png', smoke: 'skill/Spell/Mist.png', stamp: 'items/Other/Stamp.png', letter: 'items/Other/Letter2.png',
} as const;
