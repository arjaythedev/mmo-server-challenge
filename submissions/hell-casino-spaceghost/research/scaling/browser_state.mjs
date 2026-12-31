// Compare the actual STATE handlers from two Hell Casino browser revisions.
// Rendering and transport are outside this measurement.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TipReader } from "../../web/tips.js";

function decoder(path) {
  const source = readFileSync(path, "utf8");
  const start = source.indexOf("export function coreFloor(");
  const stop = source.indexOf("\nfunction position()", start);
  assert(start >= 0 && stop > start, "Expected the coreFloor handler in " + path);
  const handler = source.slice(start + "export ".length, stop);
  const people = new Map();
  const make = new Function("people", "tips", "showPop", `
    const separate = false, active = true, own = 123;
    let x = 0, y = 0, cart;
    function draw() {}
    ${handler}
    return coreFloor;
  `);
  return { people, handle: make(people, new TipReader(), () => {}) };
}

const prior = process.argv[2];
assert(prior, "Pass the previous web/lobby.js file as the first argument");
const decoders = {
  before: decoder(prior),
  after: decoder(new URL("../../web/lobby.js", import.meta.url)),
};
const rows = 103;
const frames = Array.from({ length: 32 }, (_, group) => {
  const body = new DataView(new ArrayBuffer(6 + 13 * rows));
  body.setUint32(0, 1234 + group, true);
  body.setUint16(4, rows, true);
  for (let j = 0; j < rows; ++j) {
    const at = 6 + j * 13;
    body.setUint32(at, 0x10000 + ((group * rows + j) % 1200), true);
    body.setFloat32(at + 4, 170.25 + group + 0.5 * j, true);
    body.setFloat32(at + 8, 145.25 + 2 * group - 0.5 * j, true);
  }
  return body;
});

function measure({ handle }, rounds) {
  const start = process.cpuUsage();
  for (let i = 0; i < rounds; ++i) {
    for (const frame of frames) handle(0x82, frame);
  }
  const elapsed = process.cpuUsage(start);
  return (elapsed.user + elapsed.system) / 1000;
}

for (const d of Object.values(decoders)) measure(d, 120);
const rounds = 1500;
const cpuMs = { before: [], after: [] };
for (let i = 0; i < 4; ++i) {
  const order = i % 2 ? ["after", "before"] : ["before", "after"];
  for (const key of order) cpuMs[key].push(measure(decoders[key], rounds));
}
assert.deepEqual(decoders.before.people, decoders.after.people);
console.log(JSON.stringify({
  v8: process.versions.v8,
  rows: rows * frames.length * rounds,
  guests: decoders.after.people.size,
  cpu_ms: cpuMs,
}));
