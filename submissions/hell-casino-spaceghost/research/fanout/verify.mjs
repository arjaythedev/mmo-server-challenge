// Independent client decoder and encoder interoperability tests.
// node verify.mjs /path/to/generated/codec.mjs
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const { default: bend } = await import(pathToFileURL(resolve(process.argv[2])).href);
const count = (mask) => {
  let n = 0;
  for (let bits = mask >>> 0; bits; bits = (bits & (bits - 1)) >>> 0) n++;
  return n;
};
const has = (mask, i) => ((mask >>> i) & 1) === 1;

function encode(rows, tick, present, near, flagged) {
  const list = rows.reduceRight((tail, row) => ({ $: "Con", head: { $: "Row", ...row }, tail }), { $: "Nil" });
  const bytes = [];
  for (let v = bend.encode(list, tick, 9, 7, present, near, flagged); v.$ === "Con"; v = v.tail) {
    assert(Number.isInteger(v.head) && v.head >= 0 && v.head < 256);
    bytes.push(v.head);
  }
  return Uint8Array.from(bytes);
}

function fields(bytes, offset, n, width) {
  const words = [];
  let pos = offset * 8;
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let bit = 0; bit < width; bit++, pos++) {
      v |= ((bytes[pos >>> 3] >>> (pos & 7)) & 1) << bit;
    }
    words.push(v);
  }
  if ((pos & 7) && (bytes[pos >>> 3] >>> (pos & 7))) throw Error("nonzero padding");
  return words;
}

// A packet is independently decodable against the installed roster.
// Coordinate values returned here use 1/64 units so cell centers are exact.
function decode(bytes, roster) {
  if (bytes.length < 24) throw Error("short header");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [tick, block, epoch, present, near, flagged] = Array.from({ length: 6 }, (_, i) => v.getUint32(i * 4, true));
  if (block !== roster.block || epoch !== roster.epoch) throw Error("unknown roster");
  if ((present & ~roster.valid) || ((near | flagged) & ~present)) throw Error("bad masks");
  const fineOffset = 24 + Math.ceil(20 * count(present) / 8);
  const flagOffset = fineOffset + Math.ceil(6 * count(near) / 8);
  if (bytes.length !== flagOffset + count(flagged)) throw Error("wrong length");
  const coarse = fields(bytes, 24, count(present), 20);
  const fine = fields(bytes, fineOffset, count(near), 6);
  const updates = [];
  let c = 0, f = 0, a = flagOffset;
  for (let i = 0; i < 32; i++) {
    if (!has(present, i)) continue;
    const xy = coarse[c++];
    let x64 = (xy & 1023) * 16, y64 = (xy >>> 10) * 16;
    if (has(near, i)) {
      const lo = fine[f++];
      x64 += (lo & 7) * 2 + 1;
      y64 += (lo >>> 3) * 2 + 1;
    } else {
      x64 += 8;
      y64 += 8;
    }
    updates.push({ id: roster.ids[i], x64, y64, flags: has(flagged, i) ? bytes[a++] : 0 });
  }
  return { tick, updates };
}

const roster = { block: 9, epoch: 7, valid: 0xffffffff, ids: Array.from({ length: 32 }, (_, i) => 7000 + i * 13) };
let seed = 19;
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed;
}
const rows = Array.from({ length: 32 }, (_, i) => ({
  x: i === 0 ? 0 : random() & 8191,
  y: i === 0 ? 8191 : random() & 8191,
  flags: (i % 255) + 1,
}));

// Hand-derived byte vectors cover endianness, column padding and the top slot.
const one = encode(rows, 10, 1, 1, 1);
assert.deepEqual([...one.slice(24)], [0x00, 0xfc, 0x0f, 0x38, 0x01]);
assert.deepEqual(decode(one, roster).updates[0], { id: 7000, x64: 1, y64: 16383, flags: 1 });
assert.equal(encode(rows, 10, 0xffffffff, 0x55555555, 0x01010101).length, 120);
assert.equal(encode(rows, 10, 1, 1, 0).length, 28);
assert.equal(encode(rows, 10, 0xffffffff, 0xffffffff, 0xffffffff).length, 160);
const cases = [[0, 0, 0], [0x80000000, 0x80000000, 0x80000000],
  [0xffffffff, 0, 0], [0xffffffff, 0xffffffff, 0xffffffff]];
for (let i = 0; i < 2048; i++) {
  const present = random();
  cases.push([present, (present & random()) >>> 0, (present & random()) >>> 0]);
}
for (const [present, near, flagged] of cases) {
  const bytes = encode(rows, 0xdeadbeef, present, near, flagged);
  const { tick, updates } = decode(bytes, roster);
  assert.equal(tick, 0xdeadbeef);
  assert.equal(updates.length, count(present));
  let n = 0;
  for (let i = 0; i < 32; i++) {
    if (!has(present, i)) continue;
    const center = q => has(near, i) ? q * 2 + 1 : Math.floor(q / 8) * 16 + 8;
    assert.deepEqual(updates[n++], {
      id: roster.ids[i], x64: center(rows[i].x), y64: center(rows[i].y),
      flags: has(flagged, i) ? rows[i].flags : 0,
    });
  }
}
// Start with world-space f32s. Test at the tile origin, just below the far
// edge, and on both sides of quantization boundaries at a nonzero origin.
const ox = 4096, oy = 4864;
const offsets = [0, 255.999, 37.249, 37.25, 37.251, 89.030, 89.03125, 89.032];
const positions = Array.from({ length: 32 }, (_, i) => ({
  $: "Position", x: Math.fround(ox + offsets[i % 8]),
  y: Math.fround(oy + offsets[7 - i % 8]), flags: i + 1,
}));
const source = positions.reduceRight((tail, head) => ({ $: "Con", head, tail }), { $: "Nil" });
const prepared = [];
for (let row = bend.prepare(source, ox, oy); row.$ === "Con"; row = row.tail) {
  prepared.push({ x: row.head.x, y: row.head.y, flags: row.head.flags });
}
for (const near of [0, 0xffffffff]) {
  const decoded = decode(encode(prepared, 17, 0xffffffff, near, 0xffffffff), roster);
  const limit = near ? 1 / 64 : 1 / 8;
  for (const [i, update] of decoded.updates.entries()) {
    assert.equal(update.flags, positions[i].flags);
    assert(Math.abs(ox + update.x64 / 64 - positions[i].x) <= limit);
    assert(Math.abs(oy + update.y64 / 64 - positions[i].y) <= limit);
  }
}

assert.throws(() => decode(one, { ...roster, epoch: 8 }), /unknown roster/);
assert.throws(() => decode(one, { ...roster, valid: 0 }), /bad masks/);
assert.throws(() => decode(one.slice(0, -1), roster), /wrong length/);
const badMask = one.slice();
badMask[16] = 2;
assert.throws(() => decode(badMask, roster), /bad masks/);
const badPadding = one.slice();
badPadding[26] |= 0x10;
assert.throws(() => decode(badPadding, roster), /padding/);
console.log(`Passed ${cases.length} mask combinations, golden bytes, world-space error bounds and invalid-block checks.`);
