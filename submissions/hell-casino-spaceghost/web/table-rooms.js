import { deck } from "./layout.js";

// Each interior occupies its actual table's footprint in the authoritative salon.
// Distances are in Doom units, with north increasing y.
export const tableSouth = -264, tableNorth = 228;
export const tableRooms = [
  ["crown-keep", "Crown Keep", 232],
  ["signal-yard", "The Signal Yard", 232],
  ["winter-garden", "Celeste’s Winter Garden", 188],
].map(([key, name, width], kind) => {
  const anchor = deck.anchors.get(101 + kind);
  const x = anchor.x * deck.units,
    y = -anchor.z * deck.units;
  return {
    key,
    name,
    kind,
    x,
    y,
    width,
    south: y + tableSouth,
    north: y + tableNorth,
    chairs: [
      { x, y: y - 132 },
      { x, y: y + 144 },
    ],
    outside: { x, y: y + tableSouth - 76 },
  };
});

export function closestChair(room, point) {
  return point.y > room.y ? room.chairs[1] : room.chairs[0];
}

// Positive inside the pavilion. Walk in or out across any navigable edge.
export function tableDepth(room, point) {
  return Math.min(room.width - Math.abs(point.x - room.x), point.y - room.south, room.north - point.y);
}

export function nearestTable(point) {
  let nearest = tableRooms[0], depth = tableDepth(nearest, point);
  for (let i = 1; i < tableRooms.length; i++) {
    const candidate = tableDepth(tableRooms[i], point);
    if (candidate > depth) {
      nearest = tableRooms[i];
      depth = candidate;
    }
  }
  return nearest;
}
