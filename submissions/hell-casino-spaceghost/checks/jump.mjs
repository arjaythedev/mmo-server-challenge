// Keep every outgoing transfer open, then jump to the north stair and back.
// The new floor must arrive before the old HTTP responses get any bytes.
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { graphicsArgs } from "./graphics.mjs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const software = (process.argv[2] || "software") === "software";
const backend = software ? "webgl2" : process.argv[2];
assert(["webgpu", "webgl2"].includes(backend));
const origin = new URL("../web/lantern/", import.meta.url);
const pending = [];
const cancelled = [];
const arrivals = [];
let fault, retried = false;
let holding = true, stallFloor = false, stalled = 0, released = 0;
const server = http.createServer(async (req, res) => {
  if (req.url === "/") {
    res.setHeader("Content-Type", "text/html");
    return res.end("<!doctype html><body>");
  }
  // Exercise the same compressed renderer and WAD reader as the game.
  if (!/^\/([\w-]+\.js|renderer\.js\.gz|vendor\/wad-parser\.js|deck\/-?\d+_-?\d+\.spz)$/.test(req.url))
    return res.writeHead(404).end();
  const file = req.url.slice(1), js = file.endsWith(".js");
  if (stallFloor && file === "deck/0_0.spz") {
    ++stalled;
    res.on("close", () => ++released);
    return;
  }
  const tile = file.endsWith(".spz");
  if (tile && holding && file !== "deck/0_0.spz") {
    pending.push(file);
    res.on("close", () => cancelled.push(file));
    return;
  }
  if (file==="deck/1_-5.spz" && fault) {
    ++fault.requests;
    const status = fault.failures.shift();
    if (status==="stall") {
      const test = fault;
      res.on("close", () => { test.released = true; });
      return;
    }
    if (status) return res.writeHead(status).end();
  }
  if (!software && file==="deck/0_5.spz" && !retried) {
    retried = true;
    return res.writeHead(503).end();
  }
  if (tile) arrivals.push(file);
  try {
    const shared = file === "vendor/wad-parser.js" || file === "gzip.js";
    const body = await readFile(new URL(shared ? "../"+file : file, origin));
    res.writeHead(200, {
      "Cache-Control": "no-store", "Content-Length": body.length,
      "Content-Type": js ? "text/javascript" : "application/octet-stream",
    });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});

if (software) {
  process.env.CASINO_VULKAN = "0";
  // An external Vulkan override can silently force a hardware adapter.
  delete process.env.VK_DRIVER_FILES;
  delete process.env.VK_ICD_FILENAMES;
}
const args = graphicsArgs(backend);
if (software) args.push("--use-gl=angle", "--use-angle=swiftshader");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, args, timeout: 120000,
});
try {
  await new Promise(ok => server.listen(0, "127.0.0.1", ok));
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://127.0.0.1:" + server.address().port);
  const info = await page.evaluate(async () => {
    const { openLantern } = await import("/view.js");
    window.glass = await openLantern(() => { window.lost = true; }, "promenade");
    document.body.appendChild(glass.canvas);
    return { backend: glass.backend, ...glass.canvas.dataset };
  });
  console.log(info);
  assert.equal(info.backend, backend);
  assert.equal(info.ready, "true");
  const slots = software ? 1 : 4;
  for (let i=0; pending.length < slots && i<300; ++i) await page.waitForTimeout(50);
  assert.equal(pending.length, slots, "Expected all tile downloads to be busy");
  console.log("Stalled", pending);
  async function jump(y) {
    const state = await page.evaluate(async y => {
      const start = performance.now();
      let left = false;
      const observe = new MutationObserver(() => {
        if (glass.canvas.dataset.ready === "false") left = true;
      });
      observe.observe(glass.canvas, { attributes: true, attributeFilter: ["data-ready"] });
      while (!window.lost && performance.now()-start < 20000) {
        glass.draw(0,y,41,0,960,600,1);
        await new Promise(requestAnimationFrame);
        const { ready, degree, splats } = glass.canvas.dataset;
        if (left && ready === "true" && degree === "4") {
          observe.disconnect();
          return { ms: Math.round(performance.now()-start), splats };
        }
      }
      throw Error("The new floor did not open at " + y);
    }, y);
    console.log("Arrived at", y, state);
  }
  holding = false;
  await jump(3500);
  assert(arrivals.includes("deck/0_5.spz"));
  assert.equal(retried,!software);
  for (let i=0; cancelled.length < slots && i<200; ++i) await page.waitForTimeout(25);
  console.log("Cancelled", cancelled);
  assert.deepEqual(cancelled.sort(), pending.sort());
  await jump(-165);
  assert.equal(arrivals.filter(t => t === "deck/0_0.spz").length, 2);
  // Stall a worker pose while the previously displayed tile is ready.
  // Idle views may stand still forever. A new camera crossing half a
  // tile must release the old image until a matching pose is drawn.
  const hold = await page.evaluate(async () => {
    const send = Worker.prototype.postMessage;
    let release;
    Worker.prototype.postMessage = function(message, ...transfer) {
      if (message.pose && !message.place) {
        release = () => send.call(this, message, ...transfer);
        return;
      }
      return send.call(this, message, ...transfer);
    };
    const draw = y => glass.draw(0, y, 41, 0, 960, 600, 1);
    try {
      for (let i = 0; !release && i < 240; ++i) {
        draw(-165);
        await new Promise(requestAnimationFrame);
      }
      if (!release) throw Error("Expected a worker pose");
      const watch = async y => {
        const start = performance.now();
        do {
          draw(y);
          await new Promise(requestAnimationFrame);
        } while (performance.now()-start < 300);
        return glass.canvas.dataset.ready;
      };
      const idle = await watch(-165);
      window.previousCount = glass.canvas.dataset.splats;
      return [idle, await watch(3500)];
    } finally {
      Worker.prototype.postMessage = send;
      release?.();
    }
  });
  assert.deepEqual(hold, ["true", "false"], "Old floor must yield to the native camera");
  await page.waitForFunction(() => {
    glass.draw(0, 3500, 41, 0, 960, 600, 1);
    return glass.canvas.dataset.ready === "true" &&
      glass.canvas.dataset.splats !== window.previousCount;
  });
  assert.deepEqual(errors, []);
  await page.evaluate(() => glass.dispose());
  await page.close();

  // Some browsers run the painter on the page. Abort its first tile
  // while the HTTP response is still open, as on a failed WAD load.
  const direct = await browser.newPage({ viewport: { width:800, height:500 } });
  await direct.addInitScript(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen", {value:undefined});
  });
  await direct.goto("http://127.0.0.1:" + server.address().port);
  stallFloor = true;
  await direct.evaluate(async () => {
    const { openLantern } = await import("/view.js");
    const controller = window.attempt = new AbortController();
    openLantern(() => {}, "promenade", controller.signal).then(deck => {
      deck.dispose();
      window.outcome = "opened";
    }, error => { window.outcome = error.name; });
  });
  for (let i = 0; !stalled && i < 600; ++i) await direct.waitForTimeout(50);
  assert.equal(stalled, 1);
  await direct.evaluate(() => attempt.abort());
  for (let i = 0; !released && i < 120; ++i) await direct.waitForTimeout(50);
  assert.equal(released, 1, "Cancelling the direct renderer should release its first tile");
  await direct.waitForFunction(() => window.outcome, null, { timeout: 6000 });
  assert.equal(await direct.evaluate(() => window.outcome), "AbortError");
  stallFloor = false;
  assert.equal(stalled, 1, "Aborted boarding should not retry another backend");
  // A turn near the engine room exposes this tile after boarding.
  // Exercise the same fetch path with a stalled read, an outage and
  // a missing file. The replacement bytes must decode as a real cloud.
  async function recover(failures) {
    fault = {failures, requests:0};
    const answer = await direct.evaluate(async () => {
      const { deckReflections } = await import("/deck-reflections.js");
      const { tileCloud } = await import("/mirror-cloud.js");
      const tile = deckReflections(null, () => {});
      try {
        const bytes = await tile.source("deck/1_-5", new AbortController().signal, true);
        const vertices = await tileCloud(bytes);
        return vertices.length > 0 ? "loaded" : "empty";
      } catch (error) {
        return error.status;
      }
    });
    return [answer, fault.requests];
  }
  assert.deepEqual(await recover([404]), [404, 1]);
  assert.deepEqual(await recover([503, 503]), [503, 2]);
  assert.deepEqual(await recover([503]), ["loaded", 2]);
  assert.deepEqual(await recover([408]), ["loaded", 2]);
  if (!software) {
    assert.deepEqual(await recover(["stall"]), ["loaded", 2]);
    assert.equal(fault.released, true, "The stalled capture still owns a connection");
  }
  // Leaving while the first response is being handled must cancel
  // the retry even if there is no longer a fetch to abort.
  fault = {failures:[503], requests:0};
  const cancelledRetry = await direct.evaluate(async () => {
    const { deckReflections } = await import("/deck-reflections.js");
    const tile = deckReflections(null, () => {});
    const controller = new AbortController();
    const send = window.fetch;
    window.fetch = async (...args) => {
      const result = await send(...args);
      setTimeout(() => controller.abort(), 0);
      return result;
    };
    try {
      await tile.source("deck/1_-5", controller.signal);
    } catch (error) {
      return error.name;
    } finally {
      window.fetch = send;
    }
  });
  assert.equal(cancelledRetry, "AbortError");
  assert.equal(fault.requests, 1);
  fault = null;
  console.log("Recovered the interrupted engine room tile.");
  await direct.close();
} finally {
  server.close();
  server.closeAllConnections();
  await browser.close();
}
