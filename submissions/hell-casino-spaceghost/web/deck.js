import { WadParser } from "./vendor/wad-parser.js";
import { navigation } from "./navigation.js";
const units = 50;
// Port of PointOnVectorSide / PointInSubsector from the MIT 3DO Doom release.
// Coordinates here are map units. The disk BSP uses a high-bit leaf index.
function side(x, y, node) {
  const dx = x - node.x,
    dy = y - node.y;
  if (!node.dx) return Number(dx <= 0 ? node.dy > 0 : node.dy < 0);
  if (!node.dy) return Number(dy <= 0 ? node.dx < 0 : node.dx > 0);
  return Number(dy * node.dx >= dx * node.dy);
}
export function deckLayout(wad) {
  const lump = (name) => wad.getLumpData(wad.getLumpByName(name));
  const places = JSON.parse(new TextDecoder().decode(lump("HCPLACES")));
  const anchors = new Map(
    places.map((p) => [p.tag, { x: p.x / units, z: -p.y / units }]),
  );
  const nav = navigation(lump("HCNAV"));
  const games = wad.getLumpByName("HCGAMES");
  return {
    units,
    places,
    basin: JSON.parse(new TextDecoder().decode(lump("HCBASIN"))),
    anchors,
    nav,
    stations: games ? JSON.parse(new TextDecoder().decode(wad.getLumpData(games))) : [],
    staff: JSON.parse(new TextDecoder().decode(lump("HCSTAFF"))),
  };
}
export function decodeDeck(buffer) {
  const wad = new WadParser(buffer),
    map = wad.parseLevel("MAP01");
  const data = wad.getLumpData(wad.getLumpByName("NODES")),
    nodes = [];
  if (data.byteLength % 28) throw Error("Expected a classic Doom BSP");
  for (let offset = 0; offset < data.byteLength; offset += 28) {
    nodes.push({
      x: data.getInt16(offset, true),
      y: data.getInt16(offset + 2, true),
      dx: data.getInt16(offset + 4, true),
      dy: data.getInt16(offset + 6, true),
      child: [
        data.getUint16(offset + 24, true),
        data.getUint16(offset + 26, true),
      ],
    });
  }
  function sectorAt(x, z) {
    const mx = x * units,
      my = -z * units;
    let n = nodes.length ? nodes.length - 1 : 0x8000;
    while (!(n & 0x8000)) {
      const node = nodes[n];
      n = node.child[side(mx, my, node)];
    }
    const seg = map.segs[map.subsectors[n & 0x7fff].firstSeg],
      line = map.linedefs[seg.linedef];
    return map.sectors[
      map.sidedefs[seg.direction ? line.leftSidedef : line.rightSidedef].sector
    ];
  }
  const t = map.things.find((t) => t.type === 1);
  return {
    map,
    ...deckLayout(wad),
    sectorAt,
    spawn: {
      x: t.x / units,
      z: -t.y / units,
      yaw: ((90 - t.angle) * Math.PI) / 180,
    },
  };
}
