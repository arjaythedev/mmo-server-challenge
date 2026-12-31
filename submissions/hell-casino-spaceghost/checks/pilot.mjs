// Exercise guided movement against the stock bridge. The first walk starts
// a deliberately long browser frame. The worker still has to send the stop.
import assert from "node:assert/strict";
import { frameReader, moveFrame } from "../web/bridge.js";
import { watchBridge } from "./bridge.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");

const moves = Buffer.concat([Buffer.from(moveFrame(3, 1, -1)), Buffer.from(moveFrame(4, 0, 0))]);
for (let split = 0; split <= moves.length; split++) {
  const frames = [];
  const accept = frameReader((op, d) => frames.push([op, d.getUint32(0,true), d.getFloat32(4,true), d.getFloat32(8,true)]));
  assert(accept(Uint8Array.from(moves.subarray(0,split)).buffer));
  assert(accept(Uint8Array.from(moves.subarray(split)).buffer));
  assert.deepEqual(frames, [[2,3,1,-1], [2,4,0,0]]);
  assert(!accept(new Uint8Array([0,0]).buffer));
}

const browser = await chromium.launch({executablePath:process.env.CHROME_BIN, headless:true});
try {
  for (const blockWorker of [false, true]) {
    const page = await browser.newPage();
    const sent = [], ended = [], errors = [];
    let opened = 0;
    page.on("pageerror", e => errors.push(e.message));
    if (blockWorker) await page.route("**/pilot.js", route => route.abort());
    watchBridge(page, {
      open() { opened++; },
      sent(op, b) {
        if (op === 2) sent.push([b.readUInt32LE(), b.readFloatLE(4), b.readFloatLE(8)]);
      },
      received(op, b) { if (op === 0x87) ended.push(b.readUInt32LE(4)); },
    });

    // An inert same-origin page keeps this independent of the game menu.
    await page.goto(new URL("layout.js", process.argv[2]).href);
    const result = await page.evaluate(async block => {
      const { openBridge, frameReader, moveFrame } = await import("/bridge.js");
      const url = new URL("/ws", location.href);
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const socket = openBridge(url, true);
      let seq = -1;
      const read = frameReader((op, d) => { if (op === 0x87) seq = d.getUint32(4, true); });
      socket.onmessage = e => read(e.data);
      socket.onopen = () => socket.send(new Uint8Array([7,0,1,5,80,105,108,111,116]).buffer);
      socket.onclose = () => {};
      const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
      async function waitFor(n) {
        const deadline = performance.now() + 15000;
        while (seq !== n) {
          if (performance.now() > deadline) throw Error("Waiting for MOVE " + n + ", received " + seq);
          await pause(10);
        }
      }

      await waitFor(0);
      const direct = !socket.guide;
      if (block) {
        socket.send(moveFrame(1, 1, 0));
        await waitFor(1);
        socket.send(moveFrame(2, 0, 0));
      } else {
        socket.guide(moveFrame(1, 1, 0), moveFrame(2, 0, 0), 3);
        const until = performance.now() + 900;
        while (performance.now() < until) {} // Block the page, including timers.
      }
      await waitFor(2);
      if (!block) {
        socket.guide(moveFrame(3, 0, 1), moveFrame(4, 0, 0), 10);
        socket.send(moveFrame(5, 0, -1));
        await waitFor(5);
        await pause(750);
        socket.send(moveFrame(6, 0, 0));
        await waitFor(6);
      }
      socket.close();
      return direct;
    }, blockWorker);
    assert.equal(result, blockWorker);
    assert.equal(opened, 1);
    assert.deepEqual(errors, []);
    const steps = ended.filter(seq => seq === 1).length;
    if (!blockWorker) {
      assert(steps > 0 && steps <= 5, "Three planned steps, got " + steps);
      assert.deepEqual(sent, [[1,1,0], [2,0,0], [3,0,1], [5,0,-1], [6,0,0]]);
    } else assert.deepEqual(sent, [[1,1,0], [2,0,0]]);
    console.log(blockWorker ? "Direct socket fallback passed." :
      `Three requested steps, ${steps} observed during a 900 ms stall. Manual steering took over.`);
    await page.close();
  }
} finally {
  await browser.close();
}
