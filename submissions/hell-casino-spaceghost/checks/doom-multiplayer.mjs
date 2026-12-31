// Two separate browser contexts observe the live network snapshot and Doom's wall-clipped sprite columns.
import assert from "node:assert/strict";
import { boardPacket, graphicsArgs } from "./graphics.mjs";
import { watchBridge } from "./bridge.mjs";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright-core"
);
const [target, shots] = process.argv.slice(2);
if (!target)
  throw Error("Supply a game URL and optionally a screenshot directory.");
// By default compare a classic client with the automatic renderer. Also
// exercise two simultaneous full-resolution decks on the same adapter.
const splat = process.env.REQUIRE_SPLATS;
if (splat && splat !== "webgl2" && splat !== "webgpu")
  throw Error("REQUIRE_SPLATS must be webgl2 or webgpu");
const traceThread = process.env.TRACE_THREAD;
if (traceThread && (!["worker", "main"].includes(traceThread) || splat))
  throw Error("TRACE_THREAD must be worker or main and requires the automatic deck");
const requireTrace = traceThread || process.env.REQUIRE_WEBGPU;
// On a WebRTC deployment exercise reliable events with the old route
// deliberately unavailable, then test a pair with one legacy client.
const rtcTips = process.env.RTC_TIPS;
if (rtcTips && !["reliable", "mixed", "legacy"].includes(rtcTips))
  throw Error("RTC_TIPS must be reliable, mixed or legacy");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: graphicsArgs(splat || "webgpu"),
});
const room = "salon-" + (10000 + Math.floor(Math.random() * 90000));
const receipts = new WeakMap();
const read = (p) =>
  p.evaluate(() => ({
    room: document.getElementById("roomNo").textContent,
    bank: document.getElementById("bank").textContent,
    mode: document.getElementById("floorStatus").textContent,
    render: document.getElementById("scene").dataset.renderer,
    deck: document.querySelector("#scene").dataset.deckSplats,
    tip: document.querySelector("#popStatus").textContent,
    coins: +document.querySelector("#scene").dataset.coins,
    traceThread: document.querySelector("#traced").dataset.thread,
    peers: +document.getElementById("scene").dataset.passengers,
    pixels: +document.getElementById("scene").dataset.passengerPixels,
    frames: +document.getElementById("scene").dataset.frames,
    here: window.networkPose,
    range: window.range,
    other: window.peerPose,
    yaw: window.facing,
    headingToPeer: window.bearing,
  }));
async function board(name, classic) {
  const ctx = await browser.newContext({
    viewport: { width: 800, height: 520 },
    deviceScaleFactor: 1,
  });
  if (traceThread === "main") await ctx.addInitScript(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen",
      { value: undefined });
  });
  if (rtcTips) await ctx.addInitScript(({ mode, name }) => {
    const old = mode === "mixed" && name === "Jules";
    const expected = old || mode === "legacy" ? "lobby-v1" : "chat-v1";
    const counts = window.tipChannels = { sent: 0, received: 0, wrong: 0 };
    const create = RTCPeerConnection.prototype.createDataChannel;
    RTCPeerConnection.prototype.createDataChannel = function(label, options) {
      const dc = create.call(this, label, old && label === "chat-v1" ? {} : options);
      const send = dc.send.bind(dc);
      dc.send = data => {
        if (data instanceof ArrayBuffer && data.byteLength === 5 && new Uint8Array(data)[0] === 1) {
          if (label !== expected) { counts.wrong++; return; }
          counts.sent++;
        }
        send(data);
      };
      dc.addEventListener("message", e => {
        if (e.data instanceof ArrayBuffer && e.data.byteLength === 9 && new Uint8Array(e.data)[0] === 0xf1) {
          if (label !== expected) {
            counts.wrong++;
            e.stopImmediatePropagation();
          } else counts.received++;
        }
      });
      return dc;
    };
  }, { mode: rtcTips, name });
  const p = await ctx.newPage();
  const tips = [];
  receipts.set(p, tips);
  watchBridge(p, {
    received(op, body) {
      if (op === 0xa5 && body.length === 12)
        tips.push([body.readUInt32LE(), body.readUInt32LE(4), body.readUInt32LE(8)]);
    },
  });
  p.on("pageerror", (e) => console.error(name, e.message));
  p.on("console", (m) => {
    if (
      m.type() === "error" ||
      m.text().includes("Using Doom software rendering:") || m.text().includes("Using the native")
    )
      console.error(name, m.text().slice(0, 500));
  });
  await p.addInitScript(() => {
    document.addEventListener(
      "world:heading",
      (e) => (window.facing = e.detail.yaw),
    );
    document.addEventListener("world:floor", ({ detail: d }) => {
      if (!d.self) return;
      window.networkPose = { x: d.self.x, y: d.self.y };
      // Walk down the middle of the runner. Turning before moving can
      // put the camera inside a pavilion that hides the other guest.
      const start = window.walkFrom;
      if (start && Math.hypot(d.self.x-start.x, d.self.y-start.y) >= 36) {
        window.walkFrom = null;
        window.dispatchEvent(new KeyboardEvent("keyup", { key: "s" }));
      }
      const peer = Array.from(d.people).find(
        ([id, q]) => id !== d.own && Number.isFinite(q.x),
      );
      if (!peer) return;
      window.peerPose = { x: peer[1].x, y: peer[1].y };
      const a = d.project(d.self, d.self),
        b = d.project(peer[1], d.self);
      window.range = Math.hypot(b.x - a.x, a.z - b.z) * 50;
      window.bearing = Math.atan2(b.x - a.x, a.z - b.z);
    });
  });
  const u = new URL(target);
  if (splat) u.searchParams.set("renderer", "splat");
  else if (classic || requireTrace)
    u.searchParams.set("renderer", classic ? "classic" : "webgpu");
  u.searchParams.set("room", room);
  u.searchParams.set("name", name);
  await boardPacket(p, u.href);
  await p.waitForFunction(
    () =>
      document.querySelector("#status").textContent === "Aboard" &&
      +document.querySelector("#scene").dataset.frames > 1,
    null,
    { timeout: 45000, polling: 100 },
  );
  if (splat) {
    // Let both renderers compile the shaders before sending movement.
    await p.waitForFunction(backend =>
      document.querySelector("#scene").dataset.deckSplats === backend &&
      document.querySelector('.deck-glass[data-ready="true"]:not([hidden])')?.dataset.degree === "4",
      splat, { timeout: 60000, polling: 100 });
  }
  return p;
}
async function face(p) {
  await p.bringToFront();
  for (let i = 0; i < 17; i++) {
    const s = await read(p);
    const delta = Math.atan2(
      Math.sin(s.headingToPeer - s.yaw),
      Math.cos(s.headingToPeer - s.yaw),
    );
    if (Math.abs(delta) < 0.13) break;
    await p.keyboard.press(delta < 0 ? "q" : "x");
  }
  await p.waitForFunction(
    () => Number(document.querySelector("#scene").dataset.passengerPixels) > 10,
    null,
    { timeout: 8000, polling: 75 },
  );
}
try {
  let a = await board("Belle", true);
  const b = await board("Jules", false);
  if (
    (await read(a)).mode === "Challenge world" &&
    (await read(a)).room !== (await read(b)).room
  ) {
    await a.context().close();
    a = await board("Belle", true);
  }
  for (const p of [a, b])
    await p.waitForFunction(
      () =>
        +document.querySelector("#scene").dataset.passengers === 1 &&
        window.peerPose,
      null,
      { polling: 100 },
    );
  await a.bringToFront();
  await a.locator("#scene").focus();
  const start = await read(a);
  await a.evaluate(p => { window.walkFrom = p; }, start.here);
  await a.keyboard.down("s");
  try {
    await a.waitForFunction(() => !window.walkFrom, null, { timeout: 8000 });
  } finally {
    await a.keyboard.up("s");
  }
  await b.waitForFunction(
    (old) =>
      Math.hypot(window.peerPose.x - old.x, window.peerPose.y - old.y) > 8,
    start.here,
    { timeout: 8000, polling: 100 },
  );
  await face(a);
  await face(b);
  if (splat) {
    for (const p of [a, b]) {
      await p.bringToFront();
      await p.waitForFunction(backend =>
        document.querySelector("#scene").dataset.deckSplats === backend &&
        document.querySelector('.deck-glass[data-ready="true"]:not([hidden])')?.dataset.degree === "4" &&
        document.querySelector("canvas.wardrobe:not([hidden])")?.width >= 800,
        splat, { timeout: 45000, polling: 100 }).catch(async error => {
        console.error(await read(p), await p.evaluate(() => Array.from(
          document.querySelectorAll("canvas.wardrobe, canvas.deck-glass"),
          c => [c.className, c.hidden, c.width, c.height, {...c.dataset}])));
        throw error;
      });
    }
  } else if (requireTrace)
    await b.waitForFunction(
      () =>
        document.querySelector("#scene").dataset.renderer ===
        "webgpu-doom-pathtracer" &&
        document.querySelector("#scene").dataset.deckSplats === "webgpu" &&
        document.querySelector(".deck-glass:not([hidden])")?.dataset.degree === "4",
      null,
      { timeout: 60000, polling: 100 },
    );
  const first = await read(a),
    second = await read(b);
  if (!splat) assert.equal(first.render, "doom-software");
  if (traceThread) assert.equal(second.traceThread, traceThread);
  assert.equal(first.room, second.room);
  for (const s of [first, second]) {
    assert(s.pixels > 10);
    assert(s.range > 5 && s.range <= 315, JSON.stringify(s));
    assert.equal(s.peers, 1);
    assert.equal(s.bank, "100");
  }
  if (shots) {
    await mkdir(shots, { recursive: true });
    await a.screenshot({
      path: shots + "/belle.jpg",
      type: "jpeg",
      quality: 88,
    });
    await b.screenshot({
      path: shots + "/jules.jpg",
      type: "jpeg",
      quality: 88,
    });
  }
  for (const [p, other] of [
    [a, b],
    [b, a],
  ]) {
    await p.bringToFront();
    await p.locator("#scene").focus();
    await p.keyboard.press(p === a ? "Space" : "f");
    // Chromium can suspend a hidden recipient while two GPU contexts are
    // active. Observe the receipt in the tab that actually displays it.
    await other.bringToFront();
    await other.waitForFunction(
      () =>
        document.getElementById("popStatus").textContent.includes("tipped you"),
      null,
      { timeout: 10000, polling: 75 },
    ).catch(async error => {
      console.error(await read(p), receipts.get(p), await read(other), receipts.get(other));
      throw error;
    });
    assert.equal((await read(other)).bank, "100");
  }
  if (shots) {
    await a.screenshot({
      path: shots + "/tip.jpg",
      type: "jpeg",
      quality: 88,
    });
  }
  const coinFlights = await Promise.all(
    [a, b].map(async (p) => {
      await p.waitForFunction(
        () => +document.querySelector("#scene").dataset.coins >= 2,
      );
      return p.locator("#scene").evaluate((scene) => ({
        seen: +scene.dataset.coins,
        thrown: +scene.dataset.tips,
      }));
    }),
  );
  for (const passenger of coinFlights) {
    assert.equal(passenger.seen, 2);
    assert.equal(passenger.thrown, 1);
  }
  if (first.mode === "Challenge world") {
    assert.equal(receipts.get(a).length, 2, "Expected both reliable guest tips");
    assert.deepEqual(receipts.get(a), receipts.get(b));
    const [[actor, hit], [sender, target]] = receipts.get(a);
    assert.notEqual(actor, hit);
    assert.deepEqual([sender, target], [hit, actor]);
  }
  if (rtcTips) {
    for (const p of [a, b])
      assert.deepEqual(await p.evaluate(() => window.tipChannels), { sent: 1, received: 2, wrong: 0 });
  }
  console.log(
    JSON.stringify(
      {
        map: "MAP01",
        rtcTips,
        url: target,
        clients: [first, second],
        movementObserved: Math.hypot(
          start.here.x - first.here.x,
          start.here.y - first.here.y,
        ),
        twoWayTips: true,
        coinFlights,
        finalRacks: [(await read(a)).bank, (await read(b)).bank],
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
