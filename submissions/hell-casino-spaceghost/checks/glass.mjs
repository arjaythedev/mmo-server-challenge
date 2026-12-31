// Verify the committed payloads independently of the painter or a GPU.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { inView, neighborhood, promenade } from "../web/lantern/stream.js";
import { size, tiles, bay, aisles, barriers, left as westEdge, right as eastEdge, bottom as southEdge } from "../web/lantern/tiles.js";
import { heading, spanX, spanY } from "../web/lantern/heading.js";
import { riverWalls, shoreline, sight } from "../web/lantern/sight.js";
import { parlors } from "../web/lantern/fittings.js";
import { WadParser } from "../web/vendor/wad-parser.js";
import { wallCharts } from "../web/lantern/charts.js";
import { footprint } from "../web/lantern/contact.js";
import { ambient, lightActors, readLights } from "../web/lantern/bounce.js";
import { rivalPose } from "../web/arena/paint.js";
import { exposure } from "../web/arena/relight.js";
import { bolt, shotMotion } from "../web/arena/light.js";
import { clipDoor, stairExit } from "../web/lantern/clip.js";
import { decodeDeck } from "../web/deck.js";
import { fromMap, salonCenter, toMap } from "../web/coordinates.js";
import { carrier } from "../web/lantern/carrier.js";
import { pavilions } from "../web/lantern/pavilions.js";

for (const [name, w, h] of [
  ["salvage", 3072, 1536], ["packet", 2048, 1536], ["mobs", 1280, 1920],
  ["marshal", 2560, 3072], ["diver", 2560, 3072], ["wardrobe", 3072, 1728], ["portraits", 2048, 1536],
  ...[0,1,2,3].map(color => ["livery-" + color, 1920, 3200]),
  ["floor-crew", 960, 992], ["floor-mint", 1024, 1664],
  ["floor-marshal", 800, 1920], ["floor-diver", 800, 1920], ["floor-mobs", 448, 1344],
  ...[0,1,2,3].map(color => ["floor-guests-" + color, 640, 1920]),
]) {
  const atlas = readFileSync(new URL("../web/lantern/" + name + ".webp", import.meta.url));
  assert.equal(atlas.toString("ascii", 8, 16), "WEBPVP8X", name);
  assert(atlas[20] & 16, name + " alpha");
  assert.equal(atlas.readUIntLE(24, 3) + 1, w, name);
  assert.equal(atlas.readUIntLE(27, 3) + 1, h, name);
}

// Lossless WebP stores dimensions and the alpha flag in the VP8L header.
function lossless(name, w, h, { alpha = true, atlas = false } = {}) {
  const data = readFileSync(new URL("../web/lantern/" + name + ".webp", import.meta.url));
  assert.equal(data.toString("ascii", 8, 16), "WEBPVP8L", name);
  assert.equal(data[20], 0x2f);
  const header = data.readUInt32LE(21);
  assert.equal((header & 0x3fff) + 1, w, name);
  assert.equal(!!(header & (1 << 28)), alpha, name + " alpha");
  const rows = ((header >>> 14) & 0x3fff) + 1;
  if (atlas) {
    assert.equal(rows % h, 0, name + " lighting grid");
    assert(rows >= 3*h && rows <= 32*h, name + " lighting layers");
  } else assert.equal(rows, h, name);
}
for (const [name, w, h] of [
  ["gratuity", 1472, 2176], ["mint", 2560, 1280], ["second-line", 512, 256], ["waterline", 4096, 724],
  ...["transom","castle","semaphore","orangery"].map(name => [name,2172,724]), ["wake", 2304, 4*768],
  ...["HCPLANK","HCPARQ","HCTILE","HCRUNNER","HCDAMASK","HCIRON",
    "MAHOGANY","ROSEWOOD","HCCOFF","HCGLASS"].flatMap(name => [[name,1024,1024],[name+"-2x",2048,2048]]),
  ...["HCRUNNER","MAHOGANY","ROSEWOOD"].map(name => [name+"-4x",4096,4096]),
]) lossless(name, w, h);
lossless("relief", 320, 320, {alpha:false});
lossless("spin", 1280, 640, {alpha:false});

// Every room has an independent angular field and a shadow atlas. The
// stairwell's field occupies the last 56 columns of the promenade.
for (const [name, lights, w, h] of [
  ["promenade", 169, (eastEdge-westEdge)*5+56, aisles.length*2],
  ["stairwell", 42],
  ["crown-keep", 9, 58, 124], ["signal-yard", 12, 58, 124], ["winter-garden", 10, 58, 124],
  ["boiler-ring", 31, 64, 48], ["moonwake-ring", 23, 64, 48],
  ["dead-letter-quay", 48, 256, 192], ["bonded-freight", 48, 256, 192],
]) {
  if (w) lossless(name === "promenade" ? "footlights" : name+"-light", w, h, {atlas:true});
  lossless(name+"-gleam", 512, 65*Math.ceil(lights/8), {alpha:false});
}
assert.equal(readFileSync(new URL("../web/lantern/tip.idx", import.meta.url)).length, 128*128);

for (const nativeMarine of [true, false]) {
  const played = new Set();
  for (let direction = 0; direction < 8; direction++) {
    const p = { x: 0, y: 0, ex: 0, ey: 50, enemyYaw: Math.PI - direction*Math.PI/4,
      rivalFired: -1000, moving: false };
    const side = Math.min(direction, 8-direction);
    const idle = rivalPose(p, 120, false, nativeMarine);
    const mirror = nativeMarine && side > 0 && side < 4 ? direction <= 3 : direction >= 5;
    assert.deepEqual(idle, { side, firing: false, mirror, index: side });
    played.add(idle.index);
    p.moving = true;
    assert.deepEqual(rivalPose(p, 120, true, nativeMarine), idle, "reduce motion");
    for (let step = 0; step < 4; step++) {
      const pose = rivalPose(p, step*120, false, nativeMarine);
      assert.equal(pose.index, 5*(nativeMarine ? step : step+1)+side);
      played.add(pose.index);
    }
    p.rivalFired = 10;
    const aim = rivalPose(p, 159, false, nativeMarine);
    played.add(aim.index);
    assert(aim.firing && aim.index === 5*(nativeMarine ? 4 : 5)+side);
    assert(!rivalPose(p, 160, false, nativeMarine).firing);
  }
  assert.equal(played.size, nativeMarine ? 25 : 30);
}

// Unfolded deck coordinates and the screen-space opening agree from
// either side of the last stair. Looking downriver needs no second view.
assert.equal(stairExit(0, 3550, 65, 0), null);
assert.equal(stairExit(0, -3550, 65, 0), null);
assert.deepEqual(stairExit(0, -3744, 81, Math.PI), stairExit(0, 3744, 81, Math.PI));
for (const x of [-222, 0, 222]) {
  for (const y of [3376, 3744, -3376, -3744]) {
    for (let i = 0; i < 64; i++) {
      const yaw = Math.PI*i/32;
      const view = stairExit(x, y, 41, yaw);
      assert.equal(!!view, Array.from({length: 449}, (_, j) => j-224-x)
        .some(dx => {
          const dy = 3168 - (y < 0 ? y+7488 : y);
          const z = dx*Math.sin(yaw) + dy*Math.cos(yaw);
          return Math.abs(dx*Math.cos(yaw) - dy*Math.sin(yaw)) < z;
        }));
      if (!view) continue;
      assert(!/NaN|Infinity/.test(view.clip));
      assert.equal(view.eye, 41);
    }
  }
}

// The projected floor ellipse should tilt on each side of the lens, flatten
// towards the horizon and preserve its integrated opacity under filtering.
const center = footprint(320, 281, 160, 200, 8);
const left = footprint(120, 281, 160, 200, 8);
const right = footprint(520, 281, 160, 200, 8);
assert.equal(center.b, 0);
assert(left.b < 0 && left.b === -right.b);
assert(left.a === right.a && left.d === right.d);
assert(center.a > center.d && center.d > footprint(320, 200, 160, 200, 8).d);
assert(footprint(320, 365, 80, 200, 8).a > center.a);
assert.equal(footprint(320, 281, 0, 200, 8), undefined);
assert(Math.abs(center.a * center.d * center.opacity -
  256 * Math.hypot(81 / 320, 0.1)) < 1e-8);

// Moving lights preserve flux and lean in the projected direction of
// travel. A shot headed directly down the sight line has no screen streak.
const pt = { x: 320, y: 200, depth: 160 };
const still = bolt(pt, {}, 200, 0, 1, false);
const move = { dx: 16, dy: 0, dz: 8 };
const diagonal = bolt(pt, move, 200, 0, 1, false);
assert(diagonal.a > still.a && diagonal.b < 0);
assert.deepEqual(bolt(pt, move, 200, 0, 1, true), still);
assert.deepEqual(bolt(pt, {dx:0, dy:16, dz:0}, 200, 0, 1, false), still);
assert(Math.abs(diagonal.a*diagonal.d*diagonal.opacity -
  still.a*still.d*still.opacity) < 1e-8);
const plasma = { gun:7, x:3, y:4, z:41 };
const last = { ticks:26, shots:1, rivalShots:2, projectiles:[plasma, plasma] };
const next = { ticks:24, shots:1, rivalShots:3,
  projectiles:[{ ...plasma, x:35, z:57 }, { ...plasma, y:20 }] };
shotMotion(last,next);
assert.deepEqual(next.projectiles[0], { ...plasma, x:35, z:57, ...move });
assert.equal(next.projectiles[1].dy, undefined);
const gap = { ...next, ticks:18, projectiles:[{ ...plasma }] };
shotMotion(last,gap);
assert.equal(gap.projectiles[0].dx, undefined);

// At both ends of an arch, a panel just in front of the threshold must
// disappear while its neighbour beyond the threshold remains visible.
for (const gpu of [true, false]) for (const side of [1, -1]) {
  for (const angle of [-.77, 0, .77]) {
    const yaw = angle + (side > 0 ? 0 : Math.PI);
    const matrix = new Float64Array(16);
    clipDoor(matrix, side * 2, yaw, 60, gpu);
    for (const x of [-.4, 0, .4]) for (const step of [-.01, .01]) {
      const north = side * (2 + step);
      const u = Math.cos(yaw) * x - Math.sin(yaw) * north;
      const w = Math.sin(yaw) * x + Math.cos(yaw) * north;
      const depth = (matrix[2] * u - matrix[10] * w + matrix[14]) / w;
      assert.equal(depth >= (gpu ? 0 : -1) && depth <= 1, step > 0);
    }
  }
}

const directory = new URL("../web/lantern/", import.meta.url);

// The live pass shares the exact probe centres with the Blood baker.
// Each colour channel has a maximum quantization error of half a step.
const packed = readFileSync(new URL("bounce.bin", directory));
const binary = packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength);
const fields = readLights(binary);
assert.throws(() => readLights(binary.slice(0, -1)));
assert.throws(() => readLights(binary.slice(4)), /HCL1/);
for (const index of [4, 5, 7]) {
  const broken = binary.slice(0);
  new DataView(broken).setUint16(index, 0, true);
  assert.throws(() => readLights(broken), /Invalid light field/);
}
const source = JSON.parse(readFileSync(new URL("../doom/lantern/irradiance.json", import.meta.url)));
// No live foreground can walk to the second vessel.
assert(source.packet.length > 100 && !fields.has("packet"));
delete source.packet;
assert.equal(fields.size, Object.keys(source).length);
for (const [name, probes] of Object.entries(source)) {
  const { samples } = fields.get(name);
  assert.equal(samples.length, 21 * probes.length);
  for (const [i, row] of probes.entries()) {
    for (const [k, value] of row.flat().entries()) {
      assert(Math.abs(samples[21*i+k] - value) <= (k < 3 ? 0 : .002501), name);
    }
  }
}
{
  const warm = Array(18).fill(.9), cool = Array(18).fill(.5);
  const field = { radius: 4, samples: [0,41,-2,...warm, 0,41,2,...cool] };
  const cube = new Float32Array(18);
  assert(ambient(field,0,41,0,cube).every(v => Math.abs(v-.7) < 1e-6));
  assert(ambient(field,0,41,20,cube).every(v => v === .5));
  const ink = new Uint32Array(640).fill(0xff908070);
  const mask = new Uint8Array(640).fill(253);
  mask[88] = 2; mask[89] = 5; mask[90] = 1;
  const copy = ink.slice();
  lightActors(copy, ink, mask, 4, null, "lantern", 0,3500,80,0);
  assert.equal(copy[0], ink[0]);
  assert.equal(copy[90], 0);
  lightActors(copy, ink, mask, 4, fields, "lantern", 0,3500,80,0);
  assert.equal(copy[88], 0);
  assert.equal(copy[89], ink[89]);
  assert.equal(copy[90], 0);
  assert.equal(copy[639], copy[0]);
  assert.notEqual(copy[0], ink[0]);
  const local = ink.slice();
  lightActors(local, local, mask, 4, fields, "stairwell", 0,-244,40,0);
  assert.deepEqual(copy, local);

  // Both sides of the repeatable Doom teleport must agree at the crest.
  for (const yaw of [0, .85, Math.PI]) {
    lightActors(copy, ink, mask, 4, fields, "lantern", 0,3744,81,yaw);
    lightActors(local, ink, mask, 4, fields, "lantern", 0,-3744,81,yaw);
    assert.deepEqual(copy, local);
  }

  // The WASM mask is aligned, but a subview can start anywhere. Compare
  // both paths and exercise the skip over transparent groups in place.
  const unaligned = new Uint8Array(641).subarray(1);
  mask.fill(0, 12, 613);
  unaligned.set(mask);
  local.set(ink);
  lightActors(copy, ink, unaligned, 4, fields, "stairwell", 0,-244,40,0);
  lightActors(local, local, mask, 4, fields, "stairwell", 0,-244,40,0);
  assert.equal(copy[16], 0);
  assert.deepEqual(copy, local);

  // A costume only replaces pixels on this side of a wall. Check both
  // source layouts, the edges of a group and a partial last group.
  for (const n of [639, 640]) for (const lighting of [null, fields]) {
    for (const tags of [mask, unaligned]) {
      const owners = new Uint8Array(n);
      owners[0] = 2;
      owners[15] = owners[16] = 1;
      owners[613] = 3;
      owners[n-1] = 64;
      const source = ink.slice(0, n);
      const expected = source.slice();
      lightActors(expected, source, tags.subarray(0, n), 4, lighting, "stairwell", 0,-244,40,0);
      for (let i = 0; i < n; ++i) if (owners[i]) expected[i] = 0;
      for (const buffer of [source.slice(), source]) {
        const visible = new Uint8Array(65);
        lightActors(buffer, source, tags.subarray(0, n), 4, lighting, "stairwell", 0,-244,40,0,
          { owners, visible });
        assert.deepEqual(buffer, expected);
        assert.deepEqual(Array.from(visible.keys()).filter(i => visible[i]), [2, 3, 64]);
      }
    }
  }
  local.set(ink);
  lightActors(local, local, new Uint8Array(640), 3, fields, "stairwell", 0,-244,40,0);
  assert(local.every(x => x === 0));
}
{
  assert.equal(exposure(null), undefined);
  for (const key of ["boiler-ring", "moonwake-ring", "bonded-freight", "dead-letter-quay"]) {
    const field = fields.get(key);
    const dim = exposure(field, 0, 0, 25, 0);
    const fired = exposure(field, 0, 0, 25, 0, .6);
    assert.equal(dim.length, 6);
    assert(dim.every(v => Number.isInteger(v) && v > 0 && v <= 96), key);
    assert(dim.every((v, c) => c < 3 ? fired[c] > v : fired[c] === v), key);
  }
  // A red light to the west and blue to the north. A billboard faces
  // the camera, so west should light it when the camera looks east.
  const field = { radius: 1, samples: [0,0,0, 0,0,0, 1,0,0, 0,0,0, 0,0,0, 0,0,0, 0,0,1] };
  const west = exposure(field, 0, 0, 0, Math.PI/2);
  const north = exposure(field, 0, 0, 0, Math.PI);
  assert(west[0] > west[2]);
  assert(north[2] > north[0]);
}
const wad = readFileSync(new URL("../web/maps/hellcasino.wad", import.meta.url));
const deck = decodeDeck(wad.buffer.slice(wad.byteOffset, wad.byteOffset + wad.byteLength));
// Sample the real terrain at one MOVE intervals. Each stop must have
// a clear sightline and a pair of level feet or a spot in the room.
{
  const terrain = readFileSync(new URL("../terrain.txt", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(2);
  const rooms = [...pavilions.values()].filter(h => h.id <= 3).map(({id, key, halfWidth}) => {
    const { x, y } = deck.places.find(p => p.tag === 100 + id);
    return { x, y, key, width: halfWidth, south: y - 264, north: y + 228 };
  });
  const inside = (room, p) => Math.abs(p.x - room.x) < room.width &&
    p.y > room.south && p.y < room.north;
  let stops = 0, indoor = 0;
  for (const [row, line] of terrain.entries()) for (let col = 0; col < line.length; ++col) {
    if (line[col] !== "7") continue;
    for (let u = 2.5; u < 25; u += 5) for (let v = 2.5; v < 25; v += 5) {
      const cart = { x: col*25 + u, y: row*25 + v };
      const cell = salonCenter(cart), target = toMap(cart, cell, false);
      const here = deck.nav.onDeck(target.x, target.y);
      const stop = carrier(deck, rooms, cart);
      assert(stop, "No chip carrier at " + JSON.stringify(cart));
      ++stops;
      const hall = rooms.find(room => inside(room, here));
      assert.equal(stop.room, hall?.key);
      if (hall) {
        assert(Math.abs(stop.x)+73 < hall.width && Math.abs(stop.y) > 150);
        assert(inside(hall, {x: hall.x+stop.x, y: hall.y+stop.y}));
        ++indoor;
        continue;
      }
      const p = fromMap(stop, cell, false);
      assert.equal(terrain[Math.floor(p.y/25)][Math.floor(p.x/25)], "7");
      assert(deck.nav.visible(here, stop, false));
      for (const side of [-63, 63]) {
        const x = stop.x + side*Math.cos(stop.yaw), y = stop.y + side*Math.sin(stop.yaw);
        const s = deck.sectorAt(x/deck.units, -y/deck.units);
        assert(deck.nav.canWalk(x, y, 0));
        assert(!rooms.some(room => inside(room, {x,y})));
        assert(s.floorHeight === stop.h && s.ceilingHeight >= stop.h+128);
      }
    }
  }
  assert.equal(stops, (8 * 16 + 5 * 32) * 25);
  // At the extreme edge a wall can hide the entire raised platform.
  // The sign must stay in sight, on level decking in the same salon.
  for (const [x, y] of [[700, 717], [7075, 2800], [2917, 2800], [9299.999, 9239.999]]) {
    const cart = { x, y }, cell = salonCenter(cart), target = toMap(cart, cell, false);
    const here = deck.nav.onDeck(target.x, target.y);
    const stop = carrier(deck, rooms, cart);
    assert(stop && deck.nav.visible(here, stop, false));
    assert(Math.hypot(stop.x - here.x, stop.y - here.y) <= 289);
    assert.deepEqual(salonCenter(fromMap(stop, cell, false)), cell);
    for (const side of [-63, 63]) {
      const a = stop.x + side*Math.cos(stop.yaw), b = stop.y + side*Math.sin(stop.yaw);
      assert(deck.nav.canWalk(a, b, 0));
      assert.equal(deck.sectorAt(a/deck.units, -b/deck.units).floorHeight, stop.h);
    }
  }
  assert.equal(carrier(deck, rooms, { x: 680, y: 680 }), undefined);
  assert.equal(carrier(deck, rooms, { x: 2875, y: 750 }), undefined);
  assert(indoor > 0 && indoor < stops);
  assert.equal(carrier(deck, rooms, { x: 1000, y: 1000 }), undefined);
}

const { left: west, bottom, width, height, step } = deck.nav;
assert(tiles.length < 128);
// Water on one side, a walkable tile on the other. In Doom's XY plane
// the right-hand normal of each directed edge points out over the river.
// Compare individual bays so splitting or merging the faces cannot hide
// a reversed edge, a doubled bay, or a hole through to a second wing.
{
  const edges = new Set();
  const open = (x,y) => aisles[y-southEdge]?.some((a,i,row) =>
    i%2 === 0 && a <= x && x < row[i+1]);
  for (let y=southEdge; y<southEdge+aisles.length; ++y) {
    for (let x=westEdge; x<eastEdge; ++x) {
      if (!open(x,y)) continue;
      if (!open(x,y-1)) edges.add(String([x,y,x+1,y]));
      if (!open(x+1,y)) edges.add(String([x+1,y,x+1,y+1]));
      if (!open(x,y+1)) edges.add(String([x+1,y+1,x,y+1]));
      if (!open(x-1,y)) edges.add(String([x,y+1,x,y]));
    }
  }
  const faces = shoreline();
  assert(faces.length > 0 && faces.length < edges.size);
  for (const [a,b,c,d] of faces) {
    assert((a === c) !== (b === d));
    const dx = Math.sign(c-a), dy = Math.sign(d-b);
    for (let x=a,y=b; x!==c || y!==d; x+=dx,y+=dy) {
      assert(edges.delete(String([x,y,x+dx,y+dy])), "Unexpected river edge at "+[x,y]);
    }
  }
  assert.equal(edges.size,0);
  const walls = riverWalls();
  assert.equal(walls.length, faces.length);
  let low = 0;
  for (const [i,[x,y,u,v,head]] of walls.entries()) {
    const [a,b,c,d] = faces[i];
    const dx = Math.sign(u-x), dy = Math.sign(v-y);
    assert(dx === Math.sign(c-a) && dy === Math.sign(d-b));
    if (head === 20) ++low;
    else assert.equal(head,384);
    // Sample each unit between the two endpoints, including corners.
    for (let step=.5; step<Math.abs(u-x)+Math.abs(v-y); step+=1)
      assert(!open(Math.floor((x+step*dx)/bay), Math.floor((y+step*dy)/bay)),
        "Occluder reaches the playable floor at " + [x,y,u,v]);
  }
  assert.equal(low,2);
}

// Each bay of a depth barrier must face an open sector, including
// the short walls either side of a door and the risers of the stair.
assert(barriers.length > 0);
const {faces,charts} = wallCharts();
const pageWidth = eastEdge-westEdge, pageHeight = 2*aisles.length;
const used = new Set();
let splitWalls = 0;
for (let index=0; index<barriers.length; ++index) {
  const [x,y,u,v,foot,head,s,t] = barriers[index];
  assert((x === u) !== (y === v) && foot < head);
  const dx = Math.sign(u-x), dy = Math.sign(v-y);
  const span = Math.abs(x-u)+Math.abs(y-v);
  const id = index+1;
  const depth = Math.ceil((head-foot)/16);
  assert.deepEqual([...charts.subarray(8*id,8*id+8)], [
    (dx ? Math.min(x,u) : Math.min(y,v))*bay,foot,span*bay,head-foot,s,t,depth,span*2,
  ]);
  assert(s >= 4*pageWidth && s+depth <= 5*pageWidth && t >= 0 && t+2*span <= pageHeight);
  for (let a=s; a<s+depth; ++a) for (let b=t; b<t+2*span; ++b) {
    const key = b*pageWidth+a;
    assert(!used.has(key), "Overlapping wall charts");
    used.add(key);
  }
  for (let i=.5; i<Math.abs(x-u)+Math.abs(y-v); ++i) {
    const east = x+dx*i+dy*.5, north = y+dy*i-dx*.5;
    const row = aisles[Math.floor(north)-southEdge];
    assert(row.some((a,k) => !(k%2) && a <= east && east < row[k+1]),
      "Reversed wall at "+[east,north]);
    // Repeat the shader's lookup on both sides of every gap.
    const col = Math.floor(east)-westEdge + (dx ? pageWidth : 0);
    const strip = Math.floor(north)-southEdge + (dy-dx < 0 ? aisles.length : 0);
    const j = 4*(strip*2*pageWidth+col);
    if (faces[j+1]) ++splitWalls;
    for (const h of [foot+.1,head-.1]) {
      const high = faces[j+1] && h > faces[j+2];
      assert.equal(faces[high ? j+1 : j],id,"Wall lookup at "+[east,north,h]);
    }
  }
}
assert(splitWalls > 0 && used.size > 0);
assert.equal(step, bay);
assert(west >= westEdge * bay && west + width * step <= eastEdge * bay);
assert(bottom >= southEdge * bay && bottom + height * step <= (aisles.length + southEdge) * bay);
const floors = new Map();
const origins = new Map();
// Match the committed floor splats to the playable cells of the native BSP.
// A ceiling, a wall or a tile manifest entry alone cannot satisfy this test.
for (let i = 0; i < width * height; ++i) {
  const x = west + (i % width + .5) * step;
  const y = bottom + (Math.floor(i / width) + .5) * step;
  if (deck.nav.canWalk(x, y, 0)) {
    const row = aisles[Math.floor(y / bay) - southEdge];
    const col = Math.floor(x / bay);
    assert(row.some((a, j) => j % 2 === 0 && a <= col && col < row[j+1]), "Missing open sector");
    floors.set(i, deck.sectorAt(x / deck.units, -y / deck.units).floorHeight);
  }
}
const walkable = floors.size;
assert(walkable > 0);
const files = new Map([
  "gilt-stair", "moon-deck", "belle", "crown-keep", "winter-garden", "signal-yard", "chip-cart",
  "boiler-ring", "moonwake-ring", "bonded-freight", "dead-letter-quay",
  "play-bezel", "play-reel", "play-wheel", "play-pearl", "play-ruby", "play-ivory",
].map(key => [key, null]));
for (const [x, y, count] of tiles) {
  const name = "deck/" + x + "_" + y;
  assert(!files.has(name), name);
  assert(count > 0);
  files.set(name, count);
  origins.set(name, [x * size, y * size]);
  assert.equal(neighborhood(x * size, y * size, 0)[0].count, count);
}
const fittings = new Map();
assert.equal(parlors.length, 2);
for (const [x,y,groups] of parlors) {
  const door = deck.places.find(p => p.parlor && p.x === x && p.y === y);
  assert(door);
  for (const [key,tx,ty,half,count,radius] of groups) {
    const name = "deck/" + key;
    assert(!files.has(name) && key.startsWith(door.engine + "-"));
    files.set(name,count);
    fittings.set(name,{half,radius});
  }
}
assert.equal(fittings.size, 30);
for (const {game,x,y,face} of deck.stations) {
  const yaw = face*Math.PI/180;
  // A view towards a machine should not load the opposite bank.
  // This bound includes every fitting in view and the camera tolerance.
  let details = 0;
  for (const t of neighborhood(x, y, 870))
    if (t.half && inView(t, x, y, yaw)) details += t.count;
  assert(details > 10000 && details < 300000, game+" at "+[x,y]);
  for (const reach of [370,870]) {
    const choices = neighborhood(x,y,reach);
    assert.equal(choices[0].distance, 0);
    assert(!choices[0].half, "A fitting cannot satisfy the floor request");
    const matches = choices.filter(t => t.half && t.key.includes(game) && Math.abs(x-t.x)<t.half &&
      Math.abs(y-t.y) < 80 && inView(t,x,y,yaw));
    assert.equal(matches.length, 1, game+" at "+[x,y]);
  }
}
assert(!neighborhood(0,-165,870).some(t => t.half), "Keep parlor assets off the boarding path");
// All 52 faces live in the ship's WAD format. A missing portrait
// or duplicate must never deal the wrong hand.
const cards = readFileSync(new URL("cards.wad", directory));
assert.equal(cards.toString("ascii", 0, 4), "PWAD");
assert.equal(cards.readUInt32LE(4), 53);
const book = new WadParser(cards.buffer.slice(cards.byteOffset,cards.byteOffset+cards.byteLength));
const inks = new Map();
const distinct = new Set();
for (let i = -1; i < 52; ++i) {
  const name = i < 0 ? "STOCK" : "FACE"+i;
  const view = book.getLumpData(book.getLumpByName(name));
  const face = Buffer.from(view.buffer,view.byteOffset,view.byteLength);
  distinct.add(face.toString("base64"));
  inks.set(name,face);
  files.set(name,null);
}
assert.equal(distinct.size, 53);
assert(cards.length < 2500000, "Keep the opening deck small");
for (let i = 0; i < 52; ++i) {
  if (i % 13 >= 9 && i % 13 < 12) files.set("court/face-" + i, null);
}
// Each Revue downloads one complete instrument. The repeated keys,
// signal lamps and fireflies share the same model on the GPU.
const scenery = new Map();
let directories = 0;
for (const [stage, parts] of Object.entries({
  music: ["STAGE","IVORY","PRESSED","CHIME"],
  lights: ["STAGE","BEETLE","WING","GLOW"],
  engine: ["STAGE","BAND","LEVER","SIGNAL"],
  river: ["STAGE","GATE","SHOAL","BOW","GLINTS"],
  finale: ["STAGE","WAKE","WASH"],
  "music-stand": ["BODY","NOTE"],
  "lights-stand": ["BODY","FLY"],
  "engine-stand": ["BODY","NEEDLE","PLUME"],
  "river-stand": ["BODY","LUSTRE"]
})) {
  const wad = readFileSync(new URL("revue/"+stage+".wad", directory));
  assert.equal(wad.toString("ascii",0,4),"PWAD");
  assert.equal(wad.readUInt32LE(4), parts.length, stage);
  const pack = new WadParser(wad.buffer.slice(wad.byteOffset,wad.byteOffset+wad.byteLength));
  directories += 12+parts.length*16;
  for (const part of parts) {
    const key = "revue/"+stage+"/"+part;
    const lump = pack.getLumpByName(part);
    assert(lump,key);
    const view = pack.getLumpData(lump);
    scenery.set(key, Buffer.from(view.buffer,view.byteOffset,view.byteLength));
    files.set(key,null);
  }
}
const courtPrints = new Set();
for (const prefix of ["", "deck/", "court/"]) {
  const local = readdirSync(new URL(prefix, directory)).filter(name => name.endsWith(".spz"));
  for (const name of local) assert(files.has(prefix + name.slice(0, -4)), "Stale cloud " + name);
}
// Each upper return has a rose facing into the aisle and one on either
// side. The front and back carvings straddle the z=320 tile boundary.
const crowns = Array.from({ length: 6 }, () => ({ count: 0, reflected: 0 }));
// Sample the ferns below and the magnolia canopy above each planter.
// The fourth bed became the Glasshouse door.
const beds = new Map([
  ["deck/2_2", { x:1264, z:1136 }],
  ["deck/3_1", { x:2032, z:592 }],
  ["deck/3_2", { x:2032, z:1136 }],
]);
for (const bed of beds.values()) bed.coloured = [0, 0];
const cushions = [0, 0];
const screens = Array.from({length:4}, () => ({ glass:0, shaped:0, reflected:0, metal:0 }));
// Each card contributes its SPZ length below. Count the archive
// header and directory here, exactly once.
let total = 0, bytes = directories + 12 + inks.size*16, fourthOrder = 0;
for (const [name, expected] of files) {
  const packed = inks.get(name) ?? scenery.get(name) ?? readFileSync(new URL(name + ".spz", directory));
  const data = gunzipSync(packed);
  const count = data.readUInt32LE(8);
  assert.equal(data.toString("ascii", 0, 4), "NGSP", name);
  assert.equal(data.readUInt32LE(4), 3);
  const plate = name.startsWith("court/");
  const relief = name.endsWith('-stand/BODY');
  const bits = inks.has(name) || scenery.has(name) || plate ? 16 : 12;
  assert.deepEqual([...data.subarray(12, 16)], [4, bits, 1, 0]);
  assert.equal(data.length, 16 + 92 * count, name);
  if (expected != null) assert.equal(count, expected, name);
  const origin = origins.get(name);
  const bed = beds.get(name);
  let glossy = 0, packet = 0, illuminated = 0;
  for (let i = 0; i < count; ++i) {
    const pos = 16 + 9 * i;
    const remote = name === "belle" && data.readIntLE(pos + 6, 3) < -1400*64;
    if (remote) packet++;
    if (name === "chip-cart") {
      // Keep the clearance checks in carrier.js valid after a rebake.
      assert(Math.abs(data.readIntLE(pos, 3)) <= 73*64);
      assert(Math.abs(data.readIntLE(pos + 6, 3)) <= 24*64);
      assert(data.readIntLE(pos + 3, 3) < 128*64);
    }
    let pane, crown;
    if (fittings.has(name)) {
      // Verify the baked visibility radius after SPZ quantization.
      const { half, radius } = fittings.get(name);
      const x = data.readIntLE(pos, 3)/64, z = data.readIntLE(pos+6,3)/64;
      const scales = 16 + 13*count + 3*i;
      const width = Math.exp(Math.max(data[scales], data[scales+1], data[scales+2])/16 - 10);
      const reach = Math.sqrt(2*Math.log(510)) * 64 * width;
      assert(Math.hypot(x,z) + reach <= radius, name + " would clip at an edge");
      assert(Math.abs(x) <= half);
      assert(Math.abs(data.readIntLE(pos+6,3)) <= 34*64);
      const h = data.readIntLE(pos+3,3)/64;
      assert(h > 0 && h < 85);
    }
    if (origin) {
      // Twelve fractional bits and 64 map units per SPZ unit.
      const east = data.readIntLE(pos, 3) / 64, south = data.readIntLE(pos + 6, 3) / 64;
      assert(Math.abs(east) <= size / 2 && Math.abs(south) <= size / 2);
      // Each face now spans several tiles. Gather by world coordinates.
      const x = origin[0]+east, z = origin[1]-south;
      const height = data.readIntLE(pos + 3, 3) / 64;
      if (bed && height > 39 && height < 138 &&
          Math.abs(x-bed.x) <= 112 && Math.abs(z-bed.z) <= 80) {
        // The leaf normal is the thin local Y axis. Count only coloured
        // fourth-order lobes, excluding grey reflections and diffuse dots.
        const scale = 16 + count*13 + i*3;
        if (data[scale+1]+22 <= Math.min(data[scale],data[scale+2])) {
          const first = 16 + count*20 + i*72 + 45;
          for (let j=first; j<first+27; j+=3) {
            if (data[j] !== data[j+1] || data[j] !== data[j+2]) {
              bed.coloured[height < 74 ? 0 : 1]++;
              break;
            }
          }
        }
      }
      const side = x > 0 ? 1 : 0;
      if (height > 225 && height < 271) {
        if (Math.abs(Math.abs(x)-144) < 15 && z > 284 && z < 288)
          crown = crowns[3*side];
        if (Math.abs(Math.abs(x)-144) < 15 && z > 320 && z < 324)
          crown = crowns[3*side+1];
        if (Math.abs(z-304) < 15 && Math.abs(x) > 124 && Math.abs(x) < 128)
          crown = crowns[3*side+2];
        if (crown) crown.count++;
      }
      if (Math.abs(z) < 64 && Math.abs(x) > 155 && Math.abs(x) < 160 &&
          height > 7 && height < 30) cushions[side]++;
      if (Math.abs(x) >= 128 && Math.abs(x) < 512 && Math.abs(x) % 1 === .5) {
        // The cames stand up to 0.42 units proud of both faces. Check
        // each of the four half-unit grids independently, even at the back.
        const back = z > 304;
        const relief = back ? z - 320.68 : 287.32 - z;
        const h = data.readIntLE(pos + 3, 3) / 64;
        if (relief >= -.02 && relief <= .44 && h > 0 && h < 128 && h % 1 === .5) {
          pane = screens[2*back + (x > 0)];
          pane.glass++;
          if (relief > .2) pane.metal++;
          const scale = 16 + 13*count + 3*i;
          if (data[scale] !== data[scale+1]) pane.shaped++;
        }
      }
      const col = Math.floor((origin[0] + east - west) / step);
      const row = Math.floor((origin[1] - south - bottom) / step);
      const cell = row * width + col;
      if (col >= 0 && col < width && floors.has(cell) && data[16 + 9 * count + i] > 0 &&
          Math.abs(data.readIntLE(pos + 3, 3) / 64 - floors.get(cell)) <= 2)
        floors.delete(cell);
    }
    const q = data.readUInt32LE(16 + 16 * count + 4 * i);
    let length = 0, largest = 0;
    for (const shift of [0, 10, 20]) {
      const component = ((q >>> shift) & 511) / (511 * Math.SQRT2);
      length += component ** 2;
      largest = Math.max(largest, component);
    }
    assert(1 - length + .004 >= largest ** 2, "Invalid rotation in " + name);
    const order4 = 16 + count * 20 + 72 * i + 45;
    for (let j = order4; j < order4 + 27; ++j) {
      if (data[j] !== 128) {
        glossy++;
        if (remote) illuminated++;
        if (pane) pane.reflected++;
        if (crown) crown.reflected++;
        break;
      }
    }
  }
  const point = (i, axis) => data.readIntLE(16 + 9*i + 3*axis, 3) * 64 / (1 << bits);
  if (name.startsWith("FACE")) {
    const id = Number(name.slice(4));
    const rank = id % 13, suit = Math.floor(id / 13);
    if (rank < 9) {
      // Ignore corner indices. Count islands of ink in each column of
      // the finished print, independently of the layout in cardcase.py.
      const columns = Array.from({ length: 3 }, () => new Uint8Array(112));
      for (let i = 0; i < count; ++i) {
        const x = point(i,0), h = point(i,1);
        if (Math.abs(x) > 5.24) continue;
        const channel = 16 + 10*count + 3*i;
        assert.equal(data[channel] > data[channel+1]+15, suit === 1 || suit === 2);
        columns[1 + Math.round(x/3.62)][Math.floor(h*4)+56] = 1;
      }
      let pips = 0;
      for (const line of columns)
        for (let i = 1; i < line.length; i++)
          if (line[i] && !line[i-1]) ++pips;
      assert.equal(pips, rank+2, "Wrong number of pips on " + name);
    } else if (rank === 12) {
      assert(count > 3000, name + " needs the ace engraving");
    } else {
      assert(count > 12000 && count < 35000, name + " needs a compact portrait");
    }
  }
  if (relief) {
    // Recover the base height and full depth of the walk-up model.
    const min = [Infinity,Infinity,Infinity], max = min.map(n => -n);
    for (let i=0; i<count; ++i)
      for (let j=0; j<3; ++j) {
        const p=point(i,j);
        min[j]=Math.min(min[j],p);
        max[j]=Math.max(max[j],p);
      }
    assert(count>10000 && glossy>500 && min[1]>=0 && min[1]<1 && max[1]>53, name);
    assert(max[0]-min[0]>12 && max[2]-min[2]>12, name);
  }
  if (scenery.has(name)) {
    if (name.endsWith("/STAGE")) assert(count > 45000,name);
    else assert(count > 20,name);
  }
  if (plate) {
    // The full engraving keeps the exact rank and corner pips of its
    // matching proof. They precede the painted oval in both models.
    const id = Number(name.slice("court/face-".length));
    assert(count > 200000, "Missing full portrait on " + name);
    const proof = gunzipSync(inks.get("FACE" + id));
    const n = proof.readUInt32LE(8);
    let corner = 0;
    while (corner < n && Math.abs(proof.readIntLE(16 + 9*corner,3)) > 5.8 * 1024) ++corner;
    assert(corner > 300, name + " has no index");
    for (const [prefix,width] of [[0,9], [9,1], [10,3], [13,3], [16,4]]) {
      const start = 16 + count*prefix, small = 16 + n*prefix;
      assert(data.subarray(start, start+corner*width).equals(proof.subarray(small, small+corner*width)), name);
    }
    courtPrints.add(packed.toString("base64"));
  }
  if (name === "play-reel") {
    // Every payoff needs enamel raised above the full cylinder.
    const icons = [0, 0, 0, 0, 0];
    for (let i = 0; i < count; i++) {
      const y = point(i,1), z = point(i,2), a = Math.atan2(y,z);
      const radius = Math.hypot(y,z);
      assert(Math.abs(radius - 76/(2*Math.PI)) < .34);
      if (radius > 76/(2*Math.PI) + .13)
        ++icons[(Math.round(a*5/(2*Math.PI))+5)%5];
    }
    assert(icons.every(n => n > 350));
  }
  if (name === "play-ivory" || name === "play-ruby") {
    // Each pip is rimmed by 64 fine gold dots, just above the die.
    const pips = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < count; i++) {
      for (let axis = 0; axis < 3; axis++) {
        const v = point(i,axis);
        if (Math.abs(v) > 5.62) ++pips[axis + (v < 0 ? 3 : 0)];
      }
    }
    assert.deepEqual(pips.map(n => n/64), [3, 1, 2, 4, 6, 5]);
  }
  if (name === "belle") {
    assert(packet === count && packet > 50000 && illuminated > packet*.3, "Missing reflections on the steamer");
  }
  assert(glossy, "No fourth-order coefficients in " + name);
  if (name === "chip-cart") assert(count > 100000 && glossy > count/2);
  if (fittings.has(name)) assert(count > (name.includes("slots") ? 50000 : 15000) && glossy > count/6, name);
  fourthOrder += glossy;
  total += count;
  bytes += packed.length;
}

for (const [name, {coloured}] of beds) {
  assert(coloured[0] > 1000 && coloured[1] > 1500, "Missing thin foliage on " + name);
}
for (const { count, reflected } of crowns) {
  assert(count > 350 && reflected > 100, "Missing enamel or gold on a beam end");
}
for (const count of cushions) assert(count > 300, "Incomplete upholstered counter");
for (const {glass, metal, shaped, reflected} of screens) {
  assert.equal(glass, 384*128);
  assert(metal > 0 && metal < glass && shaped > glass/2 && reflected > glass/2);
}
assert.equal(floors.size, 0, "Deck cells without a floor splat at the BSP height");
// The projection of a fixed ray must survive a turn, including a
// change of sign at ±π. The visible corners must stay on the canvas.
for (const width of [377, 640, 4096]) {
  for (let i = -160; i <= 160; ++i) {
    const yaw = i / 2000, f = width / 2;
    const m = heading(width, Math.PI, yaw - Math.PI);
    for (const h of [-1, 0, 1]) for (const v of [-1, 0, 1]) {
      const x = Math.tan(Math.atan(h) + yaw) / spanX;
      const y = v / (Math.cos(yaw) - h*Math.sin(yaw)) / spanY;
      const z = m[3] * x * f + m[15];
      assert(Math.abs(x) <= 1 && Math.abs(y) <= 1);
      assert(Math.abs(h - (m[0]*x + m[12]/f)/z) < 1e-12);
      assert(Math.abs(v - m[5]*y/z) < 1e-12);
    }
  }
}
assert.deepEqual(heading(640, 0, 2), heading(640, 0, .08));
assert(heading(0, 0, .07).every(Number.isFinite));

const boarding = sight(0, -165, 0);
const lookingAcross = sight(0, -165, Math.PI / 2);
const forwardStair = tiles.findIndex(([x,y]) => x === 0 && y === Math.round(3743/size));
const aftStair = tiles.findIndex(([x,y]) => x === 0 && y === -Math.round(3743/size));
assert(tiles.length < 128 && !(size % (2*bay)), "sight cell encoding");
assert(boarding[forwardStair] > 0, "Open north sightline must reach the stair");
const centerTile = tiles.findIndex(([x,y]) => x === 0 && y === 0);
assert(boarding[centerTile] > boarding[forwardStair]);
assert(boarding.every(value => Number.isFinite(value) && value >= 0));
assert(lookingAcross.every(value => Number.isFinite(value) && value >= 0));
const facing = neighborhood(0, -165, 870, boarding).filter(t => inView(t, 0, -165, 0));
assert.equal(facing[0].key, "0_0");
assert.equal(facing[1].key, "0_1", "The hall ahead fills more of the screen than the closer wings");
assert.equal(neighborhood(0, -165, 870, lookingAcross)[1].key, "1_0");
const corner = neighborhood(320, 320, 870, sight(320, 320, .4));
assert(corner.slice(0, 4).every(t => t.distance === 0));
assert.equal(boarding[aftStair], 0);
assert.equal(lookingAcross[forwardStair], 0);
assert(!sight(0, 10000, 0).some(Boolean));
assert(!inView({x:0, y:-1800}, 0, 0, 0));
assert(inView({x:0, y:-1800}, 0, 0, Math.PI));
// Opposite corners of the rear tile can pass different side planes.
// No point on that tile can lie in the 90° view, even after a small turn.
for (const [x,y] of [[0,1], [1,0], [0,-1], [-1,0]]) {
  const rear = {x: -size*x, y: -size*y};
  for (const turn of [-.45, 0, .45]) {
    const yaw = Math.atan2(x,y) + turn;
    assert(!inView(rear, -165*x, -165*y, yaw));
    assert(inView(rear, -165*x, -165*y, yaw+Math.PI));
    assert(inView(rear, -450*x, -450*y, yaw), "Keep the padded edge of a tile");
  }
}
// If a corner of the tile is inside the frustum, it must survive culling.
for (let i = 0; i < 120; ++i) {
  const a = i * Math.PI / 60;
  for (const t of neighborhood(85, -123, 1400)) {
    for (const u of [-.5,.5]) for (const v of [-.5,.5]) {
      const dx = t.x + size * u - 85, dy = t.y + size * v + 123;
      const forward = dx * Math.sin(a) + dy * Math.cos(a);
      const sideways = dx * Math.cos(a) - dy * Math.sin(a);
      if (Math.abs(sideways) <= forward) assert(inView(t, 85, -123, a));
    }
  }
}
// Complete four in-flight loads after a teleport and another after disposal.
// Neither the obsolete meshes nor the old room can be attached to the scene.
const turn = () => new Promise(resolve => setImmediate(resolve));
const live = new Set(), waiting = [], allocated = new Set();
const scene = {
  add(mesh) { assert(!live.has(mesh)); live.add(mesh); },
  remove(mesh) { assert(live.delete(mesh)); },
};
function open(key) {
  const mesh = {
    numSplats: files.get(key),
    splats: { getNumSh: () => 4 },
    initialized: new Promise(resolve => waiting.push(resolve)),
    position: { set(x, h, z) {
      if (fittings.has(key)) {
        const fit = parlors.flatMap(p => p[2]).find(t => "deck/" + t[0] === key);
        assert.deepEqual([x*64,-z*64],fit.slice(1,3));
      } else assert.equal(key, "deck/" + (x * 64 / size) + "_" + (-z * 64 / size));
      assert.equal(h, 0);
    } },
    dispose() { assert(!live.has(mesh)); assert(allocated.delete(mesh)); },
  };
  allocated.add(mesh);
  return mesh;
}
// Visit opposite wings on a single renderer. The boarding tile must
// return before any detail load after a jump, even with cached fittings.
// Try the farthest edge of every fitting just inside the last allowed
// step and turn. The stream must keep it, including across the yaw seam.
for (const [, , group] of parlors) {
  for (const [,x,y,half,,radius] of group) {
    const tile = {x,y,half,radius};
    for (let i = 0; i < 48; ++i) {
      const yaw = i*Math.PI/24;
      const edge = yaw + Math.PI/4 + .03499;
      const right = Math.cos(edge), north = -Math.sin(edge);
      const eyeX = x - 387*Math.sin(edge) - (radius+17.999)*right;
      const eyeY = y - 387*Math.cos(edge) - (radius+17.999)*north;
      assert(inView(tile,eyeX,eyeY,yaw));
      assert(!inView(tile,eyeX,eyeY,yaw+Math.PI));
    }
  }
}
const games = promenade(scene, open, () => {}, false);
for (const [x,y,yaw] of [[-1600,-823,Math.PI],[1376,696,0],[0,-165,0]]) {
  games.update(x,y,yaw);
  while (waiting.length) {
    assert(waiting.length <= 4);
    waiting.shift()();
    await turn();
    assert(games.ready());
  }
  assert(games.complete());
  const here = neighborhood(x,y,870,sight(x,y,yaw)).filter(t => inView(t,x,y,yaw));
  assert.equal(games.meshes().length,here.length);
}
games.dispose();
assert.equal(allocated.size,0);
const stream = promenade(scene, open, () => {}, false);
const loaded = stream.prime(0, 0);
assert.equal(waiting.length, 1, "Give the floor underfoot the first transfer");
waiting.shift()();
await loaded;
assert.equal(live.size, 1);
assert(stream.ready());
stream.update(0, 0);
assert.equal(waiting.length, 4);
assert(!stream.complete(), "the camera is ready while adjacent tiles are still loading");
const obsolete = waiting.splice(0);
stream.update(0, 3500);
assert.equal(live.size, 0);
assert(!stream.ready());
const aheadAtStair = neighborhood(0, 3500, 870).filter(t => inView(t, 0, 3500, 0));
assert.equal(waiting.length, Math.min(4, aheadAtStair.length), "A jump should start loading the new view immediately");
assert.equal(allocated.size, waiting.length, "All obsolete meshes should be disposed");
for (const finish of obsolete) finish();
await turn();
assert.equal(live.size, 0);
while (waiting.length) {
  assert(waiting.length <= 4);
  waiting.shift()();
  await turn();
}
assert(stream.ready());
assert(stream.complete());
assert.equal(stream.meshes().length, aheadAtStair.length);
stream.update(0, 3500, Math.PI);
while (waiting.length) {
  waiting.shift()();
  await turn();
}
const south = neighborhood(0, 3500, 870, sight(0, 3500, Math.PI));
assert(south.some(t => t.key === "0_0"));
assert.equal(stream.meshes().length, south.filter(t => inView(t, 0, 3500, Math.PI)).length);
assert(stream.complete());
stream.update(0, 3500, 0);
assert.equal(waiting.length, 0, "The reverse view should stay resident");
stream.update(0, 0);
stream.dispose();
assert.equal(allocated.size, 0, "Disposing the stream must also abort pending loads");
for (const finish of waiting.splice(0)) finish();
await turn();
assert.equal(allocated.size, 0);
assert.equal(waiting.length, 0);
// Jump away and straight back. Neither a late resolution nor an abort
// rejection should clear a new request for the same tile.
for (const software of [false, true]) {
  const pending = [];
  const returning = promenade(scene, key => {
    const mesh = open(key);
    waiting.pop()();
    mesh.initialized = new Promise((resolve, reject) => pending.push({key, resolve, reject}));
    return mesh;
  }, () => {}, software);
  returning.update(0, 0);
  const first = pending.splice(0);
  returning.update(0, -2650, Math.PI);
  const second = pending.splice(0);
  returning.update(0, 0);
  const slots = software ? 1 : 4;
  assert.equal(first.length, slots);
  assert.equal(second.length, slots);
  assert.deepEqual(pending.map(t => t.key), first.map(t => t.key));
  first.forEach((t,i) => i ? t.resolve() : t.reject(Error("cancelled")));
  second.forEach(t => t.resolve());
  await turn();
  assert.equal(live.size, 0);
  assert.equal(pending.length, slots, "A stale completion started another download");
  while (pending.length) {
    for (const t of pending.splice(0)) t.resolve();
    await turn();
  }
  assert(returning.complete());
  returning.dispose();
  assert.equal(allocated.size, 0);
}
// The first four northern tiles can all still be seen from the
// register. Even then, leave room for the floor underfoot.
const corridor = promenade(scene, open, () => {}, false);
corridor.update(0, 2650);
assert.equal(waiting.length, 4);
const northern = waiting.splice(0);
corridor.update(0, 0);
assert.equal(waiting.length, 1, "Resume the three highest-priority transfers");
assert.equal(allocated.size, 4);
waiting.shift()();
await turn();
assert(corridor.ready());
for (const finish of northern) finish();
await turn();
corridor.dispose();
for (const finish of waiting.splice(0)) finish();
await turn();
assert.equal(allocated.size, 0);
// Turn around during the first transfer. A late tile must never draw
// behind the eye. Only hardware keeps the decoded cloud for the return.
for (const software of [false, true]) {
  const ahead = [];
  const glance = promenade(scene, key => {
    const mesh = open(key);
    if (key === "deck/0_1") ahead.push(mesh);
    return mesh;
  }, () => {}, software);
  const boot = glance.prime(0, 64);
  waiting.shift()();
  await boot;
  glance.update(0, 64, 0);
  assert.equal(ahead.length, 1);
  assert.equal(waiting.length, software ? 1 : 4);
  glance.update(0, 64, Math.PI);
  for (const finish of waiting.splice(0)) finish();
  await turn();
  assert(!glance.meshes().includes(ahead[0]));
  assert.equal(live.has(ahead[0]), !software);
  glance.update(0, 64, 0);
  while (waiting.length) {
    for (const finish of waiting.splice(0)) finish();
    await turn();
  }
  assert(glance.complete());
  assert.equal(ahead.length, software ? 2 : 1);
  assert(glance.meshes().includes(ahead.at(-1)));
  glance.dispose();
  assert.equal(allocated.size, 0);
}
// Repeatedly look past either side of the register. The extra tiles
// disappear from the draw list, then return without a fresh download.
const unseen = tiles.find(([x,y]) => x === 0 && y === -1);
const actualCount = unseen[2];
for (const count of [actualCount, 800000]) {
  // A much denser return aisle must have no effect on a player who
  // never turns far enough to request it.
  const visits = new Map();
  const glances = promenade(scene, key => {
    visits.set(key, 1 + (visits.get(key) || 0));
    const mesh = open(key);
    waiting.pop()();
    return mesh;
  }, () => {}, false);
  try {
    unseen[2] = count;
    await glances.prime(0, -165);
    for (const yaw of [0, .55, 0, .55, 0]) {
      glances.update(0, -165, yaw);
      await turn();
      assert(glances.complete());
      const plan = neighborhood(0, -165, 870, sight(0, -165, yaw)).filter(t => inView(t, 0, -165, yaw));
      assert.equal(glances.meshes().length, plan.length);
    }
    assert(!visits.has("deck/0_-1"));
    assert(Math.max(...visits.values()) === 1);
  } finally {
    unseen[2] = actualCount;
    glances.dispose();
  }
  assert.equal(allocated.size, 0);
}
// Reject an invalid LOD as well as a failed transfer. Do not continuously
// reload the same tile. Walking away and back should retry it once.
let requests = 0;
const warnings = [];
const warn = console.warn;
const interrupted = promenade(scene, key => {
  const mesh = open(key);
  if (key === "deck/0_0") {
    if (++requests === 1) mesh.initialized = Promise.reject(Error("transfer failed"));
    if (requests === 2) mesh.splats.getNumSh = () => 0;
  }
  waiting.pop()();
  return mesh;
}, () => {}, true);
try {
  console.warn = (...args) => warnings.push(args);
  await interrupted.prime(0, 0);
  assert(!interrupted.ready());
  assert(!interrupted.complete());
  for (let i = 1; i <= 2; i++) {
    interrupted.update(60, 0);
    await turn();
    assert.equal(requests, i);
    assert(!interrupted.ready());
    interrupted.update(0, 3500);
    await turn();
    assert(interrupted.ready());
    interrupted.update(0, 0);
    await turn();
  }
  assert(interrupted.ready());
  assert.equal(requests, 3);
  assert.equal(warnings.length, 2);
} finally {
  console.warn = warn;
  interrupted.dispose();
}
assert.equal(allocated.size, 0);
assert.equal(courtPrints.size, 12);
console.log({ clouds: files.size, total, fourthOrder, bytes, walkable });
