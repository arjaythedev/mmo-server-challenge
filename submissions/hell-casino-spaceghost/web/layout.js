import { WadParser } from "./vendor/wad-parser.js";
import { deckLayout } from "./deck.js";
const response = await fetch(new URL("maps/register.wad", import.meta.url));
if (!response.ok) throw Error("The passage register could not be opened.");
export const deck = deckLayout(new WadParser(await response.arrayBuffer()));

// The brass gauge board in the starboard aisle of the paddlewheel gallery.
export const buildBoard = { x: 496, y: -2368 };

export const enginePortals = deck.places.filter((place) => place.portal);
