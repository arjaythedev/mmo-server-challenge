// Two separate browser contexts observe the live network snapshot and Doom's wall-clipped sprite columns.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright-core"
);
const [target, shots] = process.argv.slice(2);
if (!target)
  throw Error("Supply a game URL and optionally a screenshot directory.");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: [
    "--no-proxy-server",
    "--enable-unsafe-webgpu",
    "--enable-unsafe-swiftshader",
    "--use-angle=swiftshader",
    "--use-vulkan=swiftshader",
    "--enable-features=Vulkan",
    "--disable-gpu-watchdog",
  ],
});
const room = "salon-" + (10000 + Math.floor(Math.random() * 90000));
const read = (p) =>
  p.evaluate(() => ({
    room: document.getElementById("roomNo").textContent,
    bank: document.getElementById("bank").textContent,
    mode: document.getElementById("floorStatus").textContent,
    render: document.getElementById("scene").dataset.renderer,
    peers: +document.getElementById("scene").dataset.passengers,
    pixels: +document.getElementById("scene").dataset.passengerPixels,
    frames: +document.getElementById("scene").dataset.frames,
    here: window.networkPose,
    other: window.peerPose,
    yaw: window.facing,
    headingToPeer: window.bearing,
  }));
async function board(name, classic) {
  const ctx = await browser.newContext({
    viewport: { width: 800, height: 520 },
    deviceScaleFactor: 1,
  });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => console.error(name, e.message));
  p.on("console", (m) => {
    if (
      m.type() === "error" ||
      m.text().includes("Using Doom software rendering:")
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
      const peer = Array.from(d.people).find(
        ([id, q]) => id !== d.own && Number.isFinite(q.x),
      );
      if (!peer) return;
      window.peerPose = { x: peer[1].x, y: peer[1].y };
      const a = d.project(d.self, d.self),
        b = d.project(peer[1], d.self);
      window.bearing = Math.atan2(b.x - a.x, a.z - b.z);
    });
  });
  const u = new URL(target);
  if (classic || process.env.REQUIRE_WEBGPU)
    u.searchParams.set("renderer", classic ? "classic" : "webgpu");
  u.searchParams.set("room", room);
  u.searchParams.set("name", name);
  await p.goto(u.href, { waitUntil: "domcontentloaded" });
  await p.locator("#boardPacket").click();
  await p.waitForFunction(
    () =>
      document.querySelector("#status").textContent === "Aboard" &&
      +document.querySelector("#scene").dataset.frames > 1,
    null,
    { timeout: 45000, polling: 100 },
  );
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
  await face(a);
  const start = await read(a);
  await a.keyboard.down("s");
  await a.waitForTimeout(410);
  await a.keyboard.up("s");
  await b.waitForFunction(
    (old) =>
      Math.hypot(window.peerPose.x - old.x, window.peerPose.y - old.y) > 8,
    start.here,
    { timeout: 8000, polling: 100 },
  );
  await face(a);
  await face(b);
  if (process.env.REQUIRE_WEBGPU)
    await b.waitForFunction(
      () =>
        document.querySelector("#scene").dataset.renderer ===
        "webgpu-doom-pathtracer",
      null,
      { timeout: 30000, polling: 100 },
    );
  const first = await read(a),
    second = await read(b);
  assert.equal(first.render, "doom-software");
  assert.equal(first.room, second.room);
  for (const s of [first, second]) {
    assert(s.pixels > 10);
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
    await other.waitForFunction(
      () =>
        document.getElementById("popStatus").textContent.includes("tipped you"),
      null,
      { timeout: 10000, polling: 75 },
    );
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
  console.log(
    JSON.stringify(
      {
        map: "MAP01",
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
