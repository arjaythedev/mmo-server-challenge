import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { quality } from "../web/check.js";
for (const [kind, seed, inputs, elapsed, expected] of JSON.parse(
  await readFile(new URL("check-vectors.json", import.meta.url)),
)) {
  assert.equal(quality(kind, seed, inputs, elapsed), expected);
}
console.log("Browser verifier passed all shared timing vectors.");
