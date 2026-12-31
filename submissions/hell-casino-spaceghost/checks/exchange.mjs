// Start the stock bridge and tide-bot on a fresh server before running.
// The crowd, layer acknowledgements and positions all come over /ws.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { boardPacket, graphicsArgs } from "./graphics.mjs";
import { watchBridge, untilFrame } from "./bridge.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, backend = "webgpu", engine = "doom", album] = process.argv.slice(2);
if (!base) throw Error("Supply a game URL with background clients.");
assert(["doom", "build"].includes(engine));
assert(["webgl2", "webgpu"].includes(backend));
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, args: graphicsArgs(backend), timeout: 90000,
});
try {
  const width = Number(process.env.WIDTH || 1280);
  assert(Number.isInteger(width) && width >= 640 && width <= 4096 && width%16 === 0);
  const page = await browser.newPage({viewport: {width, height: width*5/8}});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const requests = [];
  page.on("request", req => {
    if (req.url().endsWith("/chip-cart.spz")) requests.push(req.url());
  });
  let sockets = 0, last, gaps = 0, ticks = 0, rows = 0, layer, cart, self;
  watchBridge(page, {
    open() { ++sockets; },
    received(op, data) {
      if (op === 0x82) rows += data.readUInt16LE(4);
      if (op === 0x86) cart = [data.readFloatLE(4), data.readFloatLE(8)];
      if (op !== 0x87) return;
      const tick = data.readUInt32LE(0);
      if (last !== undefined && ((tick-last) >>> 0) !== 1) ++gaps;
      last = tick;
      self = [data.readFloatLE(8), data.readFloatLE(12)];
      layer = data[17];
      ++ticks;
    },
  });
  await page.addInitScript(() => {
    localStorage.setItem("hellcasino-splats", "4k");
    document.addEventListener("world:floor", ({detail}) => {
      window.exchange = detail.exchange;
      window.besideCart = detail.self && !detail.guided &&
        !document.querySelector("#cashierPlatform").hidden;
    });
    document.addEventListener("world:heading", ({detail}) => {
      window.aim = detail.yaw;
      if (window.headings) window.headings.set(detail.yaw, performance.now());
    });
    // A native foreground paint can reuse the last view. Measure the
    // first actual splat submission at each new heading separately.
    // view.js allows one outstanding draw per worker. A busy GPU can
    // acknowledge a message without submitting the requested pose.
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message, ...transfer) {
      if (window.framesAt && message?.pose && !message.place) {
        const yaw = message.pose[3];
        ++window.requests;
        const reply = ({data}) => {
          if (!("rendered" in data)) return;
          this.removeEventListener("message", reply);
          if (!window.framesAt || !data.rendered) return;
          if (data.wide) ++window.expanded;
          window.shown = yaw;
          ++window.submitted;
          if (window.headings.has(yaw) && !window.latency.has(yaw))
            window.latency.set(yaw, performance.now() - window.headings.get(yaw));
        };
        this.addEventListener("message", reply);
      }
      return send.call(this, message, ...transfer);
    };
    // Count native foreground draws, independent of both the server
    // tick clock and the offscreen splat worker's submission rate.
    const put = CanvasRenderingContext2D.prototype.putImageData;
    CanvasRenderingContext2D.prototype.putImageData = function(...args) {
      if (window.framesAt && this.canvas.id === "scene") {
        const {passengers, passengerPixels} = this.canvas.dataset;
        window.framesAt.push(performance.now());
        window.nearby.push(Number(passengers));
        window.pixels.push(Number(passengerPixels));
        const transform = window.deck?.style.transform;
        if (transform && window.shown !== undefined && window.aim !== undefined) {
          const m = new DOMMatrix(transform);
          const delta = window.aim - window.shown;
          const yaw = Math.atan2(Math.sin(delta), Math.cos(delta));
          const correction = Math.atan2(-2*m.m41/innerWidth, m.m44);
          window.errors.push([Math.abs(yaw), Math.abs(yaw-correction)]);
        }
      }
      return put.apply(this, args);
    };
  });
  const url = new URL(base);
  url.searchParams.set("renderer", engine === "build" ? "build" : "splat");
  await boardPacket(page, url.href);
  const renderer = engine === "build" ? "jfbuild-software" : "doom-software";
  const layerView = page.locator('.deck-glass[data-ready="true"][data-degree="4"]:not([hidden])');
  const stand = page.locator('canvas[data-cart-splats][data-ready="true"][data-degree="4"]:not([hidden])');
  const ready = async () => {
    await page.locator('#scene[data-renderer="'+renderer+'"][data-deck-splats="'+backend+'"]')
      .waitFor({timeout:60000});
    await layerView.waitFor({timeout:60000});
  };
  await ready();
  const route = async button => {
    await page.locator("#directory").click();
    await page.locator(button).click();
    if (await page.locator('#register').isVisible()) await page.locator('#register .close').click();
  };
  async function photograph(name) {
    if (!album) return;
    await mkdir(album, {recursive:true});
    const cdp = await page.context().newCDPSession(page);
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
    await cdp.detach();
    await writeFile(album+"/"+name+".png", Buffer.from(data, "base64"));
  }
  // The platform, still and turn must refer to the same server stop.
  // Leave 20 seconds for all three. If we board late, wait for HOTSPOT
  // and take the guide to the next one. Never hold the cart in place.
  for (let visit = 0; ; ++visit) {
    await route("#cartRoute");
    await page.waitForFunction(() => window.besideCart && window.exchange &&
      Number(document.querySelector("#scene").dataset.passengers) >= 25,
      null, {timeout:155000});
    await stand.waitFor({timeout:30000});
    if (last % 1200 < 800) break;
    assert.equal(visit, 0, "Could not reach a stop in time for a turn");
    const previous = cart;
    await untilFrame(() => cart !== previous);
  }
  const first = cart;
  const distance = Math.hypot(self[0]-cart[0], self[1]-cart[1]);
  assert(distance <= 5, "The guide must reach the current exchange");
  assert.equal(layer, 2);
  await route("#cashierPlatform");
  await untilFrame(() => layer === 1);
  const { size, cartSplats, room } = await stand.evaluate(canvas => ({
    size: [canvas.width, canvas.height], cartSplats: +canvas.dataset.cartSplats,
    room: canvas.classList.contains("deck-glass") ? "promenade" : "pavilion",
  }));
  assert(cartSplats > 100000);
  await photograph("arrival");
  if (process.env.CASINO_VULKAN === "1") assert.deepEqual(size, [4096,2560]);
  await page.evaluate(() => {
    window.headings = new Map();
    window.latency = new Map();
    window.deck = document.querySelector(".deck-glass");
    window.expanded = window.requests = window.submitted = 0;
    window.errors = [];
    window.nearby = [];
    window.pixels = [];
    window.framesAt = [performance.now()];
  });
  const start = { ticks, rows };
  const continuous = process.env.CONTINUOUS_TURN === "1";
  if (continuous) {
    // Request a full revolution over 6.5 seconds through the game's
    // mouse-look handler. Do not wait for a splat submission between poses.
    await page.evaluate(async () => {
      const canvas = document.getElementById("scene");
      await canvas.requestPointerLock();
      if (document.pointerLockElement !== canvas) throw Error("Mouse look unavailable");
      const start = performance.now();
      let previous = 0;
      try {
        while (true) {
          const now = await new Promise(done => requestAnimationFrame(done));
          const progress = Math.min(1, Math.max(0, (now - start) / 6500));
          const x = Math.round(progress * 2 * Math.PI / .0035);
          if (x !== previous)
            document.dispatchEvent(new MouseEvent("mousemove", { movementX: x - previous }));
          previous = x;
          if (progress === 1) break;
        }
      } finally {
        document.exitPointerLock();
      }
    });
  } else {
    for (let i = 0; i < 26; ++i) {
      await page.keyboard.press("x");
      await page.waitForTimeout(250);
    }
  }
  const sample = await page.evaluate(() => {
    const times = [...window.framesAt, performance.now()];
    delete window.framesAt;
    const gaps = times.slice(1).map((t,i) => t-times[i]).sort((a,b) => a-b);
    const ms = times.at(-1) - times[0];
    const delays = [...window.latency.values()].sort((a,b) => a-b);
    return {
      headings: window.headings.size,
      wideDraws: window.expanded, wideFrames: window.errors.length,
      yawErrors: [0, 1].map(i => window.errors.length
        ? +(window.errors.reduce((n,e) => n+e[i],0) / window.errors.length).toFixed(6) : null),
      workerRequests: window.requests, splatDraws: window.submitted, drawnHeadings: delays.length,
      turnP95ms: delays.length ? +delays[Math.ceil(.95*delays.length)-1].toFixed(1) : null,
      guests: Math.max(...window.nearby),
      framesWithGuests: window.pixels.filter(n => n > 0).length,
      frames: window.nearby.length, ms: Math.round(ms),
      splatSubmissionsPerSecond: +(1000*window.submitted/ms).toFixed(1),
      foregroundFPS: +(1000*window.nearby.length/ms).toFixed(1),
      gapP95ms: +gaps[Math.ceil(.95*gaps.length)-1].toFixed(1),
      gapMaxMs: +gaps.at(-1).toFixed(1),
    };
  });
  console.log(JSON.stringify({engine, backend, room, cartSplats, first, width, size, continuous, ...sample,
    ticks: ticks-start.ticks, rows: rows-start.rows, gaps, sockets}));
  assert.deepEqual(cart, first, "Cart moved during the turn");
  assert(sample.headings >= 24);
  if (sample.workerRequests) assert(sample.drawnHeadings > 0,
    "No requested turn resulted in a Gaussian draw");
  assert(sample.guests >= 25 && sample.framesWithGuests > 0);
  assert(ticks > start.ticks && rows > start.rows);
  await route("#cashierPlatform");
  await untilFrame(() => layer === 2);
  // The server moves the stop every 60 seconds. The selected route
  // visits a different salon on the next leg. No trip or reload needed.
  await page.waitForFunction(() => !window.exchange &&
    !document.querySelector("canvas[data-cart-splats]:not([hidden])"), null, {timeout:75000});
  assert.notDeepEqual(cart, first);
  await photograph("departure");
  console.log(JSON.stringify({ticks, rows, gaps, sockets, requests: requests.length, next: cart}));
  assert.equal(requests.length, 1);
  assert.equal(gaps, 0);
  assert.equal(sockets, 1);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
