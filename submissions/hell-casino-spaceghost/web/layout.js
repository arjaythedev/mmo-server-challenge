import { WadParser } from "./vendor/wad-parser.js";
import { deckLayout } from "./deck.js";
const response = await fetch(new URL("maps/register.wad", import.meta.url));
if (!response.ok) throw Error("The passage register could not be opened.");
export const deck = deckLayout(new WadParser(await response.arrayBuffer()));
