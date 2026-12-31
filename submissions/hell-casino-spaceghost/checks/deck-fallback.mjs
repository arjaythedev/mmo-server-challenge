// Drop the boarding tile. The native engine must stay visible and the next
// stretch of illuminated deck must work in the same tab and socket.
import assert from "node:assert/strict";
import { boardPacket, graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const url = new URL(process.argv[2]);
url.searchParams.set("renderer", "splat");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: graphicsArgs("webgl2"),
});
try {
  // Delay the map until the deck worker requests its first tile. Nothing
  // should start before New Game, and a failed map must release the worker.
  const interrupted = await browser.newPage({ reducedMotion: "reduce" });
  let workers = 0, started = 0;
  interrupted.on("worker", w => {
    if (w.url().endsWith("/lantern/worker.js")) {
      ++started;
      ++workers;
      w.on("close", () => --workers);
    }
  });
  await interrupted.goto(url.href, { waitUntil: "domcontentloaded", timeout: 65000 });
  await interrupted.locator("#boardPacket").waitFor();
  assert.equal(started, 0);
  let release;
  await interrupted.route("**/maps/hellcasino.wad.gz", r => release(r));
  await interrupted.route("**/maps/hellcasino.wad", r => r.fulfill({status:503, body:""}));
  // Both downloads should start independently. Hold both open to
  // exercise worker cancellation when the map request fails.
  await interrupted.context().route("**/deck/0_0.spz", () => {});
  await interrupted.context().route("**/lantern/renderer.js.gz", () => {});
  const renderer = interrupted.context().waitForEvent("request", {
    predicate: r => r.url().endsWith("/lantern/renderer.js.gz"), timeout: 60000,
  });
  const tile = interrupted.context().waitForEvent("request", {
    predicate: r => r.url().endsWith("/deck/0_0.spz"), timeout: 60000,
  });
  const map = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("The map was never requested")), 60000);
    release = r => { clearTimeout(timeout); resolve(r); };
  });
  // Catch errors from all requests before the click can fail
  // and closing the browser cancels a pending tile request.
  const [request] = await Promise.all([
    map, tile, renderer, interrupted.locator("#boardPacket").click({ timeout: 60000 }),
  ]);
  assert.equal(workers, 1);
  await request.fulfill({ status: 503, body: "" });
  await interrupted.getByText("The gangway could not open.", { exact: false }).waitFor();
  for (let i = 0; workers && i < 100; ++i) await interrupted.waitForTimeout(100);
  assert.equal(workers, 0, "The failed boarding left a deck renderer running");
  assert.equal(started, 1, "Cancelled boarding tried another backend");
  await interrupted.close();

  const page = await browser.newPage({ viewport: { width: 800, height: 500 } });
  const errors = [], sockets = [];
  let failures = 0, stairMissing = false;
  page.on("pageerror", e => errors.push(e.message));
  page.on("websocket", socket => sockets.push(socket.url()));
  await page.context().route("**/deck/0_0.spz", route => {
    if (++failures > 1) return route.continue();
    return route.fulfill({ status: 404, body: "" });
  });
  await page.context().route("**/gilt-stair.spz", route => {
    stairMissing = true;
    return route.fulfill({ status: 404, body: "" });
  });
  await page.addInitScript(() => {
    document.addEventListener("world:floor", ({ detail: d }) => {
      if (d.self) window.north = -d.project(d.self, d.self).z * 50;
    });
  });
  await boardPacket(page, url.href);
  await page.waitForFunction(() => document.querySelector(".deck-glass")?.dataset.ready === "false",
    null, { timeout: 45000 });
  assert.equal(failures, 1);
  assert.equal(await page.locator(".deck-glass").isVisible(), false);
  const scene = page.locator("#scene");
  assert.equal(await scene.getAttribute("data-renderer"), "doom-software");
  const coverage = await scene.evaluate(canvas => {
    const ctx = canvas.getContext("2d");
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let opaque = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] === 255) ++opaque;
    return 4 * opaque / data.length;
  });
  assert(coverage > .98, "The native image disappeared after a failed download");
  const fallback = page.waitForEvent("console", {
    predicate: m => m.text().includes("Using the Doom view for lantern"),
    timeout: 60000,
  });
  await page.locator("#directory").click();
  await page.locator("#lanternRoute").click();
  await Promise.all([
    fallback,
    page.waitForFunction(() => Math.abs(window.north) > 3380, null, { timeout: 60000 }),
  ]);
  assert(stairMissing);
  assert.equal(await scene.getAttribute("data-renderer"), "doom-software");
  assert.equal(await scene.getAttribute("data-landing"), null);
  await page.waitForFunction(() => {
    const glass = document.querySelector(".deck-glass");
    if (glass?.dataset.ready !== "true" || glass.dataset.degree !== "4" ||
        glass.hidden || getComputedStyle(glass).visibility === "hidden") return false;
    const probe = new OffscreenCanvas(16, 10).getContext("2d");
    probe.drawImage(glass, 0, 0, 16, 10);
    const rgba = probe.getImageData(0, 0, 16, 10).data;
    return rgba.some((value, i) => i % 4 === 3 && value > 180);
  }, null, { timeout: 60000 });
  assert.equal(failures, 1);
  // Going back should retry the discarded tile. A bad landing must not
  // suppress the renderer in the pavilion or break the game connection.
  await page.locator("#directory").click();
  await page.getByRole("button", { name: "Walk to Hold’em Keep", exact: true }).click();
  await page.locator('#scene[data-table-world="crown-keep"]').waitFor({ timeout: 60000 });
  await page.locator('.lantern-glass[data-degree="4"]:not([hidden])').waitFor({ timeout: 60000 });
  assert(failures >= 2, "the failed boarding tile was not retried");
  assert.equal(sockets.length, 1);
  assert.deepEqual(errors, []);
  console.log("Missing tile retried, missing landing fell back to Doom, Crown Keep rendered on the same socket");
} finally {
  await browser.close();
}
