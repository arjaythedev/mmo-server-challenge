import { decodeDeck } from "./deck.js";
import { inflate } from "./gzip.js";

async function readMap(response) {
  const mapBytes = await response.arrayBuffer();
  return {mapBytes, deck: decodeDeck(mapBytes)};
}

async function load() {
  const file = new URL("maps/hellcasino.wad", import.meta.url);
  try {
    return await readMap(await inflate(new URL(file.href + ".gz")));
  } catch {
    // The native WAD also works on servers without the packed copy.
    const response = await fetch(file);
    if (!response.ok) throw Error("The steamboat WAD could not be loaded.");
    return readMap(response);
  }
}

export const {mapBytes, deck} = await load();
