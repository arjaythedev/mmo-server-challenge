// Exercise the two ends of MAP01 using the same register, keys and stock bridge as a player.
import assert from "node:assert/strict";
import { boardPacket, graphicsArgs } from "./graphics.mjs";
import { watchBridge } from "./bridge.mjs";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright-core"
);

const [base, backend = "webgl2", pictures] = process.argv.slice(2);
if (!base || !["webgpu", "webgl2", "classic"].includes(backend))
  throw Error(
    "Pass the stock bridge URL, webgl2/webgpu/classic and an optional screenshot directory.",
  );
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: graphicsArgs(backend),
});
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const errors = [],
    requests = [],
    sockets = [];
  page.on("pageerror", (e) => errors.push(e.message));
  if (backend === "classic") {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "gpu", { value: undefined });
      // Exercise the direct socket and its delayed-stop correction too.
      Object.defineProperty(window, "Worker", { value: undefined });
      Object.defineProperty(
        HTMLCanvasElement.prototype,
        "transferControlToOffscreen",
        { value: undefined },
      );
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, ...opts) {
        return kind.includes("webgl")
          ? null
          : original.call(this, kind, ...opts);
      };
    });
  }
  page.context().on("request", (r) => requests.push(r.url()));
  const motion = [];
  let ack;
  watchBridge(page, {
    sent(op, data) {
      if (op !== 2) return;
      motion.push([data.readUInt32LE(), data.readFloatLE(4), data.readFloatLE(8)]);
      if (motion.length > 6) motion.shift();
    },
    received(op, data) {
      if (op === 0x87) ack = [data.readUInt32LE(), data.readUInt32LE(4)];
    },
  });
  page.on("websocket", (s) => sockets.push(s.url()));
  await page.addInitScript(() => {
    document.addEventListener("world:floor", ({ detail: d }) => {
      if (!d.self) return;
      const where = d.project(d.self, d.self);
      window.landingPose = {
        y: -where.z * 50,
        guided: d.guided,
        room: Number(d.room.number),
        layer: d.layer,
        tickX: d.self.x,
        tickY: d.self.y,
      };
      const stop = window.stopOnArrival;
      if (stop && stop.room === window.landingPose.room && stop.layer === d.layer) {
        // Release on the first reported crossing. A round trip through the
        // test driver can leave W held for an entire second during a GPU stall.
        window.stopOnArrival = null;
        window.dispatchEvent(new KeyboardEvent("keyup", { key: stop.key }));
      }
    });
  });
  const url = new URL(base);
  url.searchParams.delete("renderer");
  const maximum = process.env.SPLAT_4K === "1";
  if (maximum) {
    assert.notEqual(backend, "classic");
    await page.addInitScript(() => localStorage.setItem("hellcasino-splats", "4k"));
  }
  async function checkBackingSize(selector) {
    if (maximum) await page.waitForFunction(selector => {
      const view = document.querySelector(selector);
      return view?.width === 4096 && view.height === 2560;
    }, selector, { timeout: 30000 });
  }
  // Start once the menu module has run. Waiting for every title asset
  // can leave an idle tab in the full-screen tour before this click.
  await boardPacket(page, url.href);
  await page.waitForFunction(
    () =>
      window.landingPose &&
      +document.querySelector("#scene").dataset.frames > 1,
  );
  const hasSplats = backend !== "classic";
  const scene = page.locator("#scene");
  if (hasSplats) {
    await page.waitForFunction((mode) => {
      const canvas = document.querySelector(".deck-glass:not([hidden])");
      if (document.querySelector("#scene").dataset.deckSplats !== mode ||
          canvas?.dataset.degree !== "4" || +canvas.dataset.splats < 1)
        return false;
      const meter = new OffscreenCanvas(32, 20).getContext("2d");
      meter.drawImage(canvas, 0, 0, 32, 20);
      const rgba = meter.getImageData(0, 0, 32, 20).data;
      let covered = 0;
      for (let i = 3; i < rgba.length; i += 4) if (rgba[i] > 150) ++covered;
      return covered > 100;
    }, backend, { timeout: 45000 });
    assert(requests.some(u => u.endsWith("/deck/0_0.spz")));
    // A silent fallback would buy the entire library a second time.
    assert(requests.some(u => u.endsWith("/lantern/renderer.js.gz")));
    assert(!requests.some(u => u.endsWith("/lantern/renderer.js")));
    await checkBackingSize(".deck-glass");
    assert(!requests.some(u => /\/deck\/0_-[4-6]\.spz$/.test(u)), "unseen aft deck was loaded on boarding");
    if (pictures) {
      await mkdir(pictures, { recursive: true });
      await page.screenshot({ path: pictures + "/boarding.jpg", quality: 95 });
    }
    await page.keyboard.press("v");
    assert.equal(await scene.getAttribute("data-deck-splats"), null);
    assert.equal(await page.locator(".deck-glass").isVisible(), false);
    await page.keyboard.press("v");
    assert.equal(await scene.getAttribute("data-deck-splats"), backend);
  }
  assert(
    !requests.some(u => /\/(gilt-stair|moon-deck|belle|crown-keep|signal-yard|winter-garden)\.spz$/.test(u)),
    "idle boarding fetched a stair, the passing boat or a table pavilion",
  );
  assert(
    !requests.some(u => /\/(castle|semaphore|orangery)\.webp$/.test(u)),
    "idle boarding fetched the table scenery",
  );
  const separate = await page.evaluate(async () => (await import("/lobby.js")).separate);
  const initial = await page.evaluate(() => window.landingPose);
  if (!hasSplats && !separate) {
    // Delay the first stop until one tick has actually crossed the seam.
    // The register should bring the guest back to the original landing.
    await page.evaluate((room) => {
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (data instanceof ArrayBuffer && data.byteLength === 15) {
          const frame = new DataView(data);
          if (frame.getUint8(2) === 2 && !frame.getFloat32(7, true) && !frame.getFloat32(11, true)) {
            WebSocket.prototype.send = send;
            const release = () => {
              if (window.landingPose.room === room) return;
              window.crossedBeforeStop = true;
              document.removeEventListener("world:floor", release);
              send.call(this, data);
            };
            document.addEventListener("world:floor", release);
            release();
            return;
          }
        }
        send.call(this, data);
      };
    }, initial.room);
  }
  await page.locator("#directory").click();
  await page.locator("#lanternRoute").click();
  await page.waitForFunction(
    () => !window.landingPose.guided && Math.abs(window.landingPose.y) > 3350,
    null,
    { timeout: 60000 },
  ).catch(async error => {
    console.error({ initial, motion, ack, sockets, errors,
      current: await page.evaluate(() => window.landingPose) });
    throw error;
  });
  await page.waitForTimeout(700);
  const start = await page.evaluate(() => window.landingPose);
  if (!hasSplats && !separate)
    assert(await page.evaluate(() => window.crossedBeforeStop), "stop arrived without crossing the seam");
  assert.equal(start.room, initial.room, "guided approach changed salons");
  assert.equal(start.layer, initial.layer, "guided approach changed decks");
  const north = start.y > 0;
  // The stock world folds into the next row of 25 salons. On WebRTC
  // the same physical threshold moves to the next deck in this salon.
  const other = separate
    ? { room: initial.room, layer: initial.layer + (north ? 1 : -1) }
    : { room: initial.room + (north ? -25 : 25), layer: initial.layer + (north ? -25 : 25) };
  const mode = hasSplats ? "gaussian-splat-" + backend : "doom-software";
  // The guided walk can reach the landing while a cold graphics pipeline compiles.
  await page.waitForFunction((m) => document.querySelector("#scene").dataset.renderer === m,
    mode, { timeout: 45000 });
  assert.equal(await scene.getAttribute("data-renderer"), mode);
  assert.equal(await scene.getAttribute("data-deck-splats"), north || !hasSplats ? null : backend);
  if (hasSplats) {
    assert.equal(await page.locator(".lantern-glass").getAttribute("data-degree"), "4");
    for (const file of ["gilt-stair.spz", "moon-deck.spz", "belle.spz"])
      assert(
        requests.some((u) => u.endsWith(file)),
        file,
      );
  }
  async function backing(wheelhouse) {
    // Only the pilothouse end has a view back into MAP01. Read the
    // actual pixels through the projected opening on both landings.
    await page.waitForFunction(visible => {
      const deck = document.querySelector(".deck-glass");
      if (!visible) return deck?.hidden;
      if (deck?.hidden || deck?.dataset.ready !== "true" || !deck.style.clipPath.startsWith("polygon("))
        return false;
      const ctx = new OffscreenCanvas(32,20).getContext("2d");
      ctx.drawImage(deck, 0,0,32,20);
      const data = ctx.getImageData(14,9,4,2).data;
      // A step can move the horizon through the middle samples. Integrate
      // coverage over the window so its opaque sign and gauzy floor both count.
      let coverage = 0;
      for (let i=3; i<data.length; i+=4) coverage += data[i];
      return coverage >= 8*150;
    }, wheelhouse, { timeout: 45000 });
    if (maximum) {
      if (wheelhouse) await checkBackingSize(".deck-glass");
      else await page.waitForFunction(() => {
        const deck = document.querySelector(".deck-glass");
        return deck?.hidden && deck.width === 640 && deck.height === 400;
      });
    }
  }
  async function witness(isNorth) {
    if (!hasSplats) return;
    const name = isNorth ? "gilt-stair" : "moon-deck";
    try {
      await page.waitForFunction(
        (n) => document.querySelector("#scene").dataset.landing === n,
        name,
      );
    } catch (cause) {
      const pose = await page.evaluate(() => ({
        ...window.landingPose, ...document.querySelector("#scene").dataset,
      }));
      throw Error("Missed " + name + " at " + JSON.stringify(pose), { cause });
    }
    await checkBackingSize(".lantern-glass");
    // Check actual pixels from both layers. The 3D splats trace the rails
    // and the hem. The woven field directly beneath them lives on waterline.
    const color = await page.waitForFunction(
      (warm) => {
        const canvas = document.querySelector(".lantern-glass");
        const ground = document.querySelector(".waterline");
        if (!canvas || canvas.hidden || !ground || ground.hidden) return false;
        const meter = new OffscreenCanvas(32, 20);
        const ctx = meter.getContext("2d");
        ctx.drawImage(canvas, 0, 0, 32, 20);
        // The glass must cover part of the vault even where its more
        // transparent stitches let the wool of the carpet show through.
        const vault = ctx.getImageData(4, 1, 24, 5).data;
        if (vault.filter((v,i) => i%4 === 3 && v > 180).length < 12) return false;
        ctx.globalCompositeOperation = "destination-over";
        ctx.drawImage(ground, 0, 0, 32, 20);
        // Damask and gilt alternate underfoot. Sample across the runner so a
        // single glint on a stair nosing cannot stand in for the carpet color.
        const rgba = ctx.getImageData(12, 14, 8, 5).data;
        const rgb = [0, 0, 0];
        let count = 0, opposite = 0;
        for (let i=0; i<rgba.length; i+=4) {
          if (rgba[i+3] < 180) continue;
          const red = rgba[i] > 1.4*rgba[i+1], jade = rgba[i+1] > 1.2*rgba[i];
          if (warm ? jade : red) opposite++;
          if (!(warm ? red : jade)) continue;
          for (let c=0; c<3; c++) rgb[c] += rgba[i+c];
          count++;
        }
        return count >= 6 && count > opposite && rgb.map(sum => Math.round(sum/count));
      },
      isNorth,
      { polling: "raf", timeout: 20000 },
    );
    console.log(name, "rendered RGB", await color.jsonValue());
    await backing(!north);
    if (pictures)
      await page.screenshot({
        path: pictures + "/" + name + ".jpg",
        quality: 90,
      });
  }
  await witness(north);
  if (hasSplats) {
    for (let i=0; i<13; i++) await page.keyboard.press("q");
    await backing(north);
    if (pictures) await page.screenshot({path: pictures + "/return.jpg", quality: 95});
    for (let i=0; i<13; i++) await page.keyboard.press("x");
    await backing(!north);
  }
  await page.keyboard.press("v");
  assert.equal(await scene.getAttribute("data-renderer"), "doom-software");
  await page.keyboard.press("v");
  async function cross(key, target) {
    await page.evaluate(stop => { window.stopOnArrival = stop; }, { ...target, key });
    await page.keyboard.down(key);
    try {
      await page.waitForFunction(({room, layer}) =>
        window.landingPose.room === room && window.landingPose.layer === layer, target, {
        polling: 20,
        timeout: 8000,
      });
    } finally {
      await page.keyboard.up(key);
      await page.evaluate(() => { window.stopOnArrival = null; });
    }
  }
  await cross("w", other);
  await witness(!north);
  await cross("s", initial);
  const end = await page.evaluate(() => window.landingPose);
  assert.equal(end.room, initial.room);
  assert.equal(end.layer, initial.layer);
  assert.equal(sockets.length, 1);
  assert.equal(new URL(sockets[0]).pathname, "/ws");
  assert.deepEqual(errors, []);
  console.log(
    mode,
    "crossed",
    initial.room, initial.layer,
    "→",
    other.room, other.layer,
    "→",
    initial.room, initial.layer,
    separate ? "via WebRTC" : "through one stock bridge connection",
  );
} finally {
  await browser.close();
}
