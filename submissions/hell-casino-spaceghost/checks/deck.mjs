import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import integrity from "../web/lantern/renderer-hash.js";
import { WadParser } from "../web/vendor/wad-parser.js";
import { decodeDeck } from "../web/deck.js";
import { blitSprite } from "../web/revue-world.js";
import { approachDistance, eyeHeight, halfOpening, crossDoor, throughDoor, ringMouth } from "../web/arena/portals.js";
import { deckStride, strideLimit, fromMap, salonCenter, toMap } from "../web/coordinates.js";
import { doors } from "../web/rooms.js";
const file = await readFile(
  new URL("../web/maps/hellcasino.wad", import.meta.url),
);
const packedMap = await readFile(new URL("../web/maps/hellcasino.wad.gz", import.meta.url));
const packedRenderer = await readFile(new URL("../web/lantern/renderer.js.gz", import.meta.url));
assert.equal(integrity, "sha384-" + createHash("sha384").update(packedRenderer).digest("base64"));
assert.deepEqual(gunzipSync(packedMap), file);
assert.deepEqual(gunzipSync(packedRenderer),
  await readFile(new URL("../web/lantern/renderer.js", import.meta.url)));
const deck = decodeDeck(
  file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
);
const register = await readFile(
  new URL("../web/maps/register.wad", import.meta.url),
);
const small = new WadParser(
  register.buffer.slice(
    register.byteOffset,
    register.byteOffset + register.byteLength,
  ),
);
const full = new WadParser(
  file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
);
for (const [name, source] of [
  ["M_DOOM", "menu-logo.lmp"],
  ...Array.from({ length: 3 }, (_, i) => [
    "DEMO" + (i + 1),
    "demos/salon" + (i + 1) + ".lmp",
  ]),
]) {
  const d = full.getLumpData(full.getLumpByName(name));
  const expected = await readFile(
    new URL("../doom/" + source, import.meta.url),
  );
  assert.deepEqual(
    Buffer.from(d.buffer, d.byteOffset, d.byteLength),
    expected,
    name + " is packed into the PWAD",
  );
}
for (const name of ["HCNAV", "HCPLACES", "HCSTAFF", "HCGAMES", "HCBASIN"]) {
  const bytes = (wad) => {
    const d = wad.getLumpData(wad.getLumpByName(name));
    return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  };
  assert.deepEqual(bytes(small), bytes(full));
}
assert.equal(deck.map.name, "MAP01");
assert(deck.map.subsectors.length > 1);
assert.equal(deck.sectorAt(deck.spawn.x, deck.spawn.z).tag, 1);
// Either end of the stair must be climbable in Doom. Check both edges of
// every tread against the decoded BSP, including both teleport destinations.
for (const side of [-1, 1]) {
  for (const x of [-211, 0, 211]) {
    let last = 0;
    for (let d = 560; d > -128; d -= 32) {
      const y = side * (3744 - d);
      const h = deck.sectorAt(x/deck.units, -y/deck.units).floorHeight;
      assert.equal(h, Math.max(0, Math.min(40, 8 * Math.floor((288-d)/32))), [x,y].join(","));
      assert(h === last || h === last + 8);
      last = h;
    }
    assert.equal(last, 40);
  }
}
// The last waypoint must cross the door, even from the outer edge of
// the preceding waypoint's acceptance circle in protocol coordinates.
const salon = { x: 5000, y: 5000 };
// A frame stall cannot hold a key through the arch and the wall behind it.
// Check both approaches on all four doors and the clear run without a door.
const arches = deck.places.filter(place => place.portal);
assert.equal(arches.length, 4);
for (const gate of arches) {
  for (const side of [1, -1]) {
    const p = fromMap({x: gate.x, y: gate.y + side * approachDistance}, salon, false);
    const [dx, dy] = deckStride(deck.nav, p, 0, -side);
    const ticks = strideLimit(deck.nav, arches, p, dx, dy);
    const step = n => toMap({x: p.x + 5 * n * dx, y: p.y + 5 * n * dy}, salon, false);
    assert.equal(ticks, 2, gate.name);
    assert(crossDoor(step(1), step(2), gate));
    assert.equal(strideLimit(deck.nav, arches, p, 0, 0), 0);
  }
}
const landing = fromMap({x: 1218, y: 508}, salon, false);
assert.equal(strideLimit(deck.nav, arches, landing, 0, -1), 2);
assert.equal(strideLimit(deck.nav, [], landing, 0, -1), 3);
// The bridge can acknowledge several held-key ticks after a stalled frame.
// Include the partition north of boarding, both stretched outer decks and
// cells where a normalized five-unit MOVE can overshoot the nearest floor.
const stride = (p, x, y) => {
  const [dx, dy] = deckStride(deck.nav, p, x, y);
  return { x: Math.fround(p.x + 5 * dx), y: Math.fround(p.y + 5 * dy) };
};
let recovered = 0;
for (let row = -3743; row < 3743; row += 16) {
  for (let col = -2687; col < 2687; col += 16) {
    if (deck.nav.canWalk(col, row)) continue;
    const safe = deck.nav.onDeck(col, row);
    if (Math.hypot(safe.x - col, safe.y - row) > 172) continue;
    let p = fromMap({ x: col, y: row }, salon, false);
    assert.deepEqual(deckStride(deck.nav, p, 0, 0), [0, 0]);
    for (let tick = 0; tick < 12; ++tick) {
      p = stride(p, 0, -1);
      const q = toMap(p, salonCenter(p), false);
      if (deck.nav.canWalk(q.x, q.y)) break;
      assert(tick < 11, "stuck at " + col + ", " + row);
    }
    ++recovered;
  }
}
assert(recovered > 30000);
for (const sign of [-1, 1]) {
  const start = fromMap({ x: 0, y: sign * 3700 }, salon, false);
  const end = stride(start, 0, sign);
  assert.equal(salonCenter(end).y, salon.y - sign * 400);
  assert.deepEqual(stride(end, 0, -sign), {
    x: Math.fround(start.x), y: Math.fround(start.y),
  });
}
// Wall sliding also tests the full step after rejecting one axis.
for (const x of [88, 107, 120]) {
  const start = fromMap({ x, y: -60 }, salon, false);
  for (const dy of [-1, 0, 1]) {
    const end = stride(start, 1, dy);
    assert(deck.nav.visible({ x, y: -60 }, toMap(end, salon, false)));
  }
}
// A final MOVE can settle within 28 map units (24 on WebRTC), or within
// 2.6 protocol units in the challenge. The latter covers several cells.
// A pier or a machine between the arrival and the stop hides its prompt.
for (const tag of [203, 301, 302, 303, 304, 305, 306, 307, 403]) {
  const stop = deck.places.find(place => place.tag === tag);
  assert(deck.nav.canWalk(stop.x, stop.y), stop.name + " needs a clear aisle");
  const center = fromMap(stop, salon, false);
  for (let angle = 0; angle < 360; angle++) {
    const a = angle * Math.PI / 180;
    const edge = (p, r) => ({ x: p.x + r * Math.cos(a), y: p.y + r * Math.sin(a) });
    const protocol = toMap(edge(center, 2.6), salon, false);
    assert(deck.nav.visible(protocol, stop), stop.name + " protocol approach " + angle);
    assert(deck.nav.visible(edge(stop, 28), stop), stop.name + " deck approach " + angle);
  }
}
for (const gate of deck.places.filter(p => p.portal)) {
  assert(deck.staff.some(s => s.area === gate.parlor && s.greeting), gate.name + " has a host");
  const from = { x: gate.x, y: gate.y - approachDistance };
  const to = { x: gate.x, y: gate.y + approachDistance };
  assert.deepEqual(deck.nav.path(from, to), [to]);
  const begin = fromMap(from, salon, false), end = fromMap(to, salon, false);
  for (let i = 0; i < 360; i++) {
    const angle = i * Math.PI / 180;
    const edge = (p, r) => toMap({
      x: p.x + r * Math.cos(angle), y: p.y + r * Math.sin(angle)
    }, salon, false);
    assert(crossDoor(edge(begin, 3.8), to, gate), gate.portal + " approach " + i);
    assert(edge(end, 2.6).y > gate.y, gate.portal + " must finish beyond the arch");
  }
}
for (const [mode, engine] of [["boarding", "doom"], ["lantern", "build"]]) {
  const gate = deck.places.find(p => p.portal === mode);
  assert.equal(gate.engine, engine);
  assert(Math.abs(gate.x) > 900 && gate.parlor);
  const from = { x: gate.x, y: gate.y-100 }, to = { x: gate.x, y: gate.y+100 };
  const contact = { x: gate.x, y: gate.y };
  for (const [a,b] of [[from,to],[to,from],[from,contact]]) assert.deepEqual(crossDoor(a,b,gate),contact);
  assert.equal(crossDoor(contact, from, gate), null);
  assert.equal(crossDoor(from, from, gate), null);
  assert.equal(crossDoor({...from,x:gate.x+halfOpening},{...to,x:gate.x+halfOpening},gate), null);
  assert.equal(crossDoor({x:gate.x-80,y:gate.y-2},{x:gate.x+80,y:gate.y-2},gate),null);
  assert(deck.nav.visible(from,to));
  const landing = throughDoor(contact, gate, ringMouth);
  assert.deepEqual(landing,{...ringMouth,h:eyeHeight});
  assert.deepEqual(throughDoor(throughDoor(from,gate,ringMouth),ringMouth,gate),{...from,h:eyeHeight});
}
for(const [site,originY] of [["extraction",0],["hunt",2240]]) {
  const gate=deck.places.find(p=>p.portal===site);
  assert.equal(gate.engine,"build");
  assert(deck.nav.visible({x:gate.x,y:gate.y-95},{x:gate.x,y:gate.y+82}));
  const sector=(x,y)=>deck.sectorAt((4800+x)/deck.units,-(originY+y)/deck.units);
  for(const [x,y] of [...deck.basin.LAND,...deck.basin.CACHE,...deck.basin.EXIT]) assert(sector(x,y).floorHeight<=24);
  for(const [x,y,xx,yy] of deck.basin.PIER) assert(sector((x+xx)/2,(y+yy)/2).floorHeight>=144);
}
assert.deepEqual(deck.basin.BOUNDS,[[-1024,-768,1024,768]]);
assert.equal(deck.stations.length,30);
assert.equal(deck.stations.filter(s=>s.game==="slots").length,24);
// Each native cabinet has one complete instruction plate over its keys.
// The remaining three faces must be wood, including the two narrow ends.
const machineFronts = new Set();
for (const line of deck.map.linedefs) {
  if (line.leftSidedef < 0) continue;
  const a = deck.map.vertices[line.startVertex], b = deck.map.vertices[line.endVertex];
  const sides = [line.rightSidedef, line.leftSidedef].map(i => deck.map.sidedefs[i]);
  for (let i = 0; i < 2; i++) {
    if (deck.map.sectors[sides[1-i].sector].floorHeight !== 85) continue;
    const {sector, xOffset, lowerTexture} = sides[i];
    if (deck.map.sectors[sector].floorHeight === 27) {
      assert.match(lowerTexture, /^MODWALL[12]$/);
      assert.equal(xOffset, 0);
      assert.equal(a.y, b.y);
      assert.equal(Math.abs(b.x-a.x), 64);
      machineFronts.add([(a.x+b.x)/2, a.y].join());
    } else assert.equal(lowerTexture, "PANEL3");
  }
}
assert.equal(machineFronts.size, 24);
for (const {x,y,face,game} of deck.stations)
  if (game === "slots") assert(machineFronts.has([x,y+(face === 180 ? -73 : 76)].join()));
for(const station of deck.stations){
  assert(deck.nav.canWalk(station.x,station.y), JSON.stringify(station));
  assert(deck.nav.path({x:0,y:-165}, station).length, station.game+" has a route");
}
for (const tag of [101, 102, 103, 201, 202, 203]) {
  const p = deck.anchors.get(tag);
  assert(p);
  assert.equal(deck.sectorAt(p.x, p.z).tag, tag);
}
for (const limit of [625n, 999999999999999999n]) {
  for (const n of [1n, 13n, 404n, limit - 10n, limit]) {
    const [next, mirror] = doors(n, limit === 625n);
    assert(next >= 1n && next <= limit);
    assert.equal(doors(mirror, limit === 625n)[1], n);
  }
}
console.log(
  deck.map.name,
  deck.map.sectors.length,
  "sectors,",
  deck.map.subsectors.length,
  "subsectors, all three tables, three passages and mirror return routes passed",
);

const grid = await readFile(new URL("../presence/deck.bin", import.meta.url));
const marker = file.indexOf(grid);
assert(marker >= 12, "Both transports must use the shipped WAD walk grid");
const positions = await readFile(
  new URL("../presence/staff.bin", import.meta.url),
);
assert.equal(positions.length, deck.staff.length * 4);
for (const [i, p] of deck.staff.entries()) {
  assert.equal(positions.readInt16LE(4 * i), p.x);
  assert.equal(positions.readInt16LE(4 * i + 2), p.y);
}
// Every named stop has someone within a short walk. Every host has an
// approachable sprite and an individually written conversation in both map views.
const registerBytes=await readFile(new URL("../web/maps/register.wad",import.meta.url));
const registerWad=new WadParser(registerBytes.buffer.slice(registerBytes.byteOffset,registerBytes.byteOffset+registerBytes.byteLength));
const crewLump=registerWad.getLumpData(registerWad.getLumpByName("HCSTAFF"));
assert.deepEqual(JSON.parse(new TextDecoder().decode(crewLump)),deck.staff);
for(const stop of deck.places){
  assert(deck.staff.some(m=>Math.hypot(m.x-stop.x,m.y-stop.y)<=9*deck.nav.step),stop.name);
}
assert.equal(new Set(deck.staff.map(m=>m.area)).size,deck.staff.length);
for (const m of deck.staff) {
  for(const key of ["area","name","greeting","question","answer"]) assert(m[key]?.length,m.area+" "+key);
  assert(Number.isInteger(m.portrait) && m.portrait>=0 && m.portrait<12);
  assert(deck.map.things.some(t=>t.x===m.x && t.y===m.y),m.name);
  assert([[0,-72],[0,72],[72,0],[-72,0]].some(([dx,dy])=>{
    const stand={x:m.x+dx,y:m.y+dy};
    return deck.nav.canWalk(stand.x,stand.y) && deck.nav.visible(stand,m,false) &&
           deck.nav.path({x:0,y:-165},stand).length;
  }),m.name+" accessible");
}
for (const stop of deck.places.filter((p) => p.tag >= 203)) {
  const route = deck.nav.path({ x: 0, y: -165 }, stop);
  assert(route.length > 0, stop.name);
  let previous = { x: 0, y: -165 };
  for (const segment of route) {
    assert(deck.nav.visible(previous, segment), stop.name);
    previous = segment;
  }
}
assert(deck.map.linedefs.some((l) => l.specialType === 97));
assert(deck.map.sectors.some((s) => s.specialType === 9));
console.log(
  "All physical routes, shared staff, repeatable Doom stair teleports and secret sector passed.",
);

// A painted boat crosses the river sky, behind staff and the player's hand.
// Exercise both an opaque classic framebuffer and a transparent WebGPU layer.
const pixels = new Uint32Array(640 * 400),
  mask = new Uint8Array(pixels.length);
const tile = {
  width: 2,
  height: 2,
  words: Uint32Array.of(0xff0000ff, 0x80ff0000, 0xffffffff, 0),
};
const floorColor = 0xff008000;
pixels.fill(floorColor);
mask.set([1, 2, 3, 0], 0);
assert(blitSprite(pixels, mask, tile, 0, 0, 4, 4, 1));
assert.deepEqual(
  [...pixels.slice(0, 4)],
  [floorColor, 0xff0000ff, floorColor, 0xff804000],
);
assert.equal(pixels[640], floorColor, "the gunwale clips the next row");
pixels.fill(0);
assert(blitSprite(pixels, mask, tile, -3, 0, 4, 4, 4));
assert.equal(pixels[0], 0, "the hand covers the translucent edge");
mask[0] = 2;
assert(blitSprite(pixels, mask, tile, -3, 0, 4, 4, 4));
assert.equal(pixels[0], 0x80ff0000, "the GPU background keeps straight alpha");
assert.equal(
  pixels[3 * 640],
  0,
  "transparent trim leaves the background intact",
);
console.log(
  "Foreground, sky, rail and translucent edges passed for the revue sprites.",
);
