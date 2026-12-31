// Deterministic worker backpressure and device loss. The two-client
// browser check runs the real shader pipeline on both presentation paths.
import assert from "node:assert/strict";
import { openTrace } from "../web/doom/trace.js";

let worker;
globalThis.devicePixelRatio = 2;
globalThis.Worker = class {
  messages = [];
  closed = false;
  constructor(url, options) {
    assert(url.pathname.endsWith("/trace-worker.js"));
    assert.equal(options.type, "module");
    worker = this;
  }
  postMessage(message, transfer) {
    assert(!this.closed);
    this.messages.push(structuredClone(message, { transfer }));
  }
  reply(data) { this.onmessage({ data }); }
  terminate() { this.closed = true; }
};

let losses = 0;
function start() {
  const canvas = {
    clientWidth: 800,
    dataset: {},
    transferControlToOffscreen: () => new ArrayBuffer(1),
  };
  const wad = new ArrayBuffer(32);
  const trace = openTrace(canvas, wad, 0, () => losses++, [], false);
  worker.reply({ supported: true });
  assert.equal(wad.byteLength, 0);
  assert.equal(worker.messages[0].wad.byteLength, 32);
  assert.equal(worker.messages[0].width, 1200);
  return { canvas, trace };
}

const { canvas, trace } = start();
assert.equal(canvas.dataset.thread, undefined);
worker.reply({ ready: true });
const view = await trace;
assert.equal(canvas.dataset.thread, "worker");
for (let i = 1; i <= 100; i++) view.draw(i);
assert.equal(worker.messages.length, 2);
worker.reply({ painted: true });
assert.deepEqual(worker.messages.map(m => m.pose), [0, 1, 100]);
worker.reply({ painted: true });
view.draw(101);
assert.equal(worker.messages[3].pose, 101);
view.draw(102);
worker.reply({ lost: true });
worker.reply({ painted: true });
view.draw(103);
assert.equal(worker.messages.length, 4);
assert.equal(losses, 1);
assert(worker.closed);

const unavailable = start();
worker.reply({ ready: false });
assert.equal(await unavailable.trace, null);
assert(worker.closed);

const broken = start();
worker.reply({ error: "Pipeline failed" });
await assert.rejects(broken.trace, /Pipeline failed/);
assert(worker.closed);
assert.equal(losses, 1);
console.log("The tracer transfers the WAD, keeps the newest view and releases failed devices.");
