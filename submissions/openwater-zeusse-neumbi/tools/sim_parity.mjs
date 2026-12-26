// Prints fight replays from web/sim.js for the cases on stdin (JSON lines),
// so `cargo test -p tide` can check the JS and Rust sims agree bit for bit.
import { replay } from '../web/sim.js';
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  const c = JSON.parse(line);
  const r = replay(c.seed, c.p, c.toggles);
  console.log(JSON.stringify([r.result === 'landed' ? 1 : 0, r.ticks]));
}
