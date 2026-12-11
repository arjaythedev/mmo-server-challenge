import { decodeDeck } from "./deck.js";
const response = await fetch(new URL("maps/hellcasino.wad", import.meta.url));
if (!response.ok) throw Error("The steamboat WAD could not be loaded.");
export const mapBytes = await response.arrayBuffer();
export const deck = decodeDeck(mapBytes);
