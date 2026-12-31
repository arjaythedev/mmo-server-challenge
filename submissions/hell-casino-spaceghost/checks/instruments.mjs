// Verify the miniature sets independently of network play. In the live
// revue check a passenger walks to every instrument and plays the acts.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { graphicsArgs } from "./graphics.mjs";
import { firefly, leverPosition, sweetSpot } from "../web/revue-art.js";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, backend = "webgpu", photos] = process.argv.slice(2);
assert(base && ["webgpu", "webgl2"].includes(backend));
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: graphicsArgs(backend),
  timeout: 90000,
});
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 540 } });
  page.setDefaultTimeout(55000);
  if (photos) await mkdir(photos, { recursive: true });
  const errors = [],
    packs = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "warning") console.log(m.text().slice(0, 135));
  });
  const url = new URL("orchestra.html", base).href;
  await page.route(url, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>
    <link rel="stylesheet" href="style.css"><link rel="stylesheet" href="revue.css">
    <style>body,#revueWindow {padding:0; border:0; margin:0; width:100%}</style>
    <div id="scene" hidden></div><input id="splatSetting" type="checkbox" hidden checked>
    <div id="revueWindow"><canvas id="revueScene" width="320" height="108"></canvas></div>`,
    }),
  );
  let release,
    missing = false;
  const stalled = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/lantern/revue/*.wad", async (route) => {
    packs.push(route.request().url().split("/").at(-1));
    if (packs.length === 1) await stalled;
    if (missing) return route.fulfill({ status: 404 });
    return route.continue();
  });
  await page.goto(url);
  await page.evaluate(async () => {
    const { instrument } = await import("./revue-display.js");
    window.display = instrument(document.getElementById("revueScene"));
    window.before = (kind) => ({
      kind,
      time: 370,
      caught: 0,
      light: 1,
      progress: 0,
      lane: 1,
      gateStart: 0,
      gateLength: 2200,
      sequence: [2, 0, 1],
      mode: "play",
      afloat: true,
    });
    await display.start(before("music"), false);
  });
  const box = page.locator("#revueScene"),
    live = page.locator("#revueWindow canvas.instrument");
  assert.equal(packs.length, 0);
  const opening = page.waitForRequest("**/revue/music.wad");
  await page.evaluate(async (backend) => {
    const { GaussianSplatRenderer, SplatMesh } = await import("./lantern/library.js");
    const update = GaussianSplatRenderer.prototype.update;
    GaussianSplatRenderer.prototype.update = async function (options) {
      const result = await update.call(this, options);
      const models = options.scene.children.filter((m) => m instanceof SplatMesh);
      window.shown = models.map((m) => {
        const p = m.position.clone().project(options.camera);
        return {
          x: 160 * (1 + p.x),
          y: 54 * (1 - p.y),
          angle: -m.rotation.z,
          type: models.findIndex((t) => t.splats === m.splats),
          on: m.visible,
        };
      });
      return result;
    };
    document.getElementById("scene").dataset.deckSplats = backend;
  }, backend);
  await opening;
  assert.equal(await live.count(), 0);
  assert.equal(await box.evaluate((x) => x.width), 320);
  await page.evaluate(() => display.close());
  release();
  const photo = async (name) => {
    if (photos) await page.screenshot({ path: photos + "/" + name + ".png" });
  };
  async function pose(state, still = false) {
    return page.evaluate(
      async ([state, still]) => {
        await display.draw({ ...before(state.kind), ...state }, still);
        return shown;
      },
      [state, still],
    );
  }
  const closeTo = (a, b) => assert(Math.abs(a - b) < 0.002, String(a) + " should be " + b);
  const visible = (s, i) => s.filter((m) => m.on && m.type === i);
  for (const kind of ["music", "lights", "engine", "river", "finale"]) {
    await page.evaluate((k) => display.start(before(k), false), kind);
    await live.waitFor();
    const size = await live.evaluate((node) => [
      node.width,
      node.height,
      node.dataset.degree,
      +node.dataset.splats,
    ]);
    console.log(kind, ...size);
    assert.equal(size[2], "4");
    assert(size[3] > 45000);
    if (process.env.CASINO_VULKAN === "1") assert.deepEqual(size.slice(0, 2), [4096, 1382]);
    assert(await box.evaluate((c) => c.width === 1280 && document.elementFromPoint(110, 90) === c));
    if (process.env.CASINO_VULKAN === "1") {
      await page.locator("#revueWindow canvas.instrument[data-samples='16']").waitFor();
      const reset = await page.evaluate(async kind => {
        await display.draw({ ...before(kind), time: 190 }, true);
        return document.querySelector("#revueWindow .instrument").dataset.samples;
      }, kind);
      assert.equal(reset, "1");
    }
    if (kind === "music") {
      for (let light = -1; light < 3; ++light) {
        const frame = await pose({ kind, light });
        assert.equal(visible(frame, 1).length, light < 0 ? 3 : 2);
        assert.equal(visible(frame, 2).length, Number(light >= 0));
        if (light >= 0) closeTo(visible(frame, 2)[0].x, 69 + light * 91);
        if (light === 1) await photo(kind);
      }
    } else if (kind === "lights") {
      for (const time of [0, 370, 1640, 3952]) {
        const frame = await pose({ kind, time });
        const insects = visible(frame, 1);
        assert.equal(insects.length, 3);
        assert.equal(visible(frame, 2).length, 6);
        let ready = 0;
        for (let j = 0; j < 3; ++j) {
          const spot = firefly(j, time);
          closeTo(insects[j].x, spot.x);
          closeTo(insects[j].y, spot.y);
          ready += Number(spot.y < 63);
        }
        assert.equal(visible(frame, 3).length, ready);
        if (time === 370) await photo(kind);
      }
      const caught = await pose({ kind, caught: 5 });
      assert.equal(visible(caught, 1).length, 1);
      assert.equal(visible(caught, 2).length, 2);
    } else if (kind === "engine") {
      for (const [time, progress] of [
        [0, 0],
        [810, 0],
        [2145, 1],
        [4030, 2],
      ]) {
        const frame = await pose({ kind, time, progress });
        closeTo(frame[1].angle / (0.64 * Math.PI) + 0.5, sweetSpot(progress));
        closeTo(frame[2].angle / (0.64 * Math.PI) + 0.5, leverPosition(time));
        assert.equal(visible(frame, 3).length, progress);
        if (time === 810) await photo(kind);
      }
    } else if (kind === "river") {
      for (const [progress, lane] of [
        [0, 1],
        [1, 2],
        [2, 0],
      ]) {
        const frame = await pose({ kind, time: 1100, progress, lane });
        closeTo(frame[1].x, 63 + 97 * [2, 0, 1][progress]);
        closeTo(frame[1].y, 53.5);
        closeTo(frame[3].x, 63 + 97 * lane);
        assert.equal(visible(frame, 2).length, 2);
        if (progress === 0) await photo(kind);
      }
    } else {
      assert(!(await pose({ kind, afloat: false }))[2].on);
      const a = await pose({ kind, time: 100 }, true);
      const b = await pose({ kind, time: 6000 }, true);
      assert.deepEqual(a, b);
      assert(a[2].on && a[3].on);
      assert(!(await pose({ kind, afloat: false }))[3].on);
      assert.notDeepEqual(b, await pose({ kind, time: 6000 }));
      await photo(kind);
    }
    await page.evaluate(() => display.close());
    assert.equal(await live.count(), 0);
    assert.equal(await box.evaluate((c) => c.width), 320);
  }
  assert.deepEqual(packs, [
    "music.wad",
    "music.wad",
    "lights.wad",
    "engine.wad",
    "river.wad",
    "finale.wad",
  ]);
  missing = true;
  const fallback = page.waitForEvent("console", (m) => m.text().includes("Using flat revue art"));
  await page.evaluate(() => display.start(before("engine"), false));
  await fallback;
  assert.equal(await live.count(), 0);
  assert(await box.evaluate((c) => c.getContext("2d").getImageData(160, 43, 1, 1).data[3] === 255));
  assert.deepEqual(errors, []);
  console.log("Instrument poses, projected input targets, motion, cancellation and fallback passed.");
} finally {
  await browser.close();
}
