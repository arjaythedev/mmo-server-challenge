// Exercise the table instruments in isolation, including face orientation
// after a rapid second wager. checks/parlors.mjs plays against the server.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, backend = "webgpu", album] = process.argv.slice(2);
assert(["webgpu", "webgl2"].includes(backend));
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: graphicsArgs(backend),
  timeout: 90000,
});
try {
  if (album) await mkdir(album, { recursive: true });
  const page = await browser.newPage({
    viewport: { width: album ? 2560 : 640, height: album ? 944 : 236 },
    reducedMotion: "reduce",
  });
  const errors = [],
    files = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (e) => {
    if (e.type() === "warning") console.log(e.text().slice(0, 168));
  });
  page.on("request", (r) => {
    if (/play-\w+\.spz$/.test(r.url())) files.push(r.url().split("/").at(-1));
  });
  await page.route("**/counter.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>
      <link rel="stylesheet" href="gaming-floor.css">
      <body style="margin:0"><div id="scene" hidden></div>
      <input type="checkbox" checked hidden id="splatSetting">
      <div id="parlorStage"><canvas width="640" height="236"></canvas>
      <div id="parlorHands"><span class="hand"></span><span class="hand"></span></div></div>`,
    }),
  );
  await page.goto(new URL("counter.html", base).href);
  await page.evaluate(async () => {
    const { parlorArt } = await import("./parlor-art.js");
    window.art = parlorArt();
    art.reset("slots");
    art.reveal(1, 0, 4);
  });
  assert.equal(files.length, 0);
  await page.evaluate(async (backend) => {
    document.querySelector("#scene").dataset.deckSplats = backend;
    const { GaussianSplatRenderer, SplatMesh } = await import("./lantern/library.js");
    const { WadParser } = await import("./vendor/wad-parser.js");
    const lookup = WadParser.prototype.getLumpByName;
    window.dealt = [];
    WadParser.prototype.getLumpByName = function (key) {
      if (key.startsWith("FACE")) dealt.push(key);
      return lookup.call(this, key);
    };
    const orig = GaussianSplatRenderer.prototype.update;
    window.framesDrawn = [];
    GaussianSplatRenderer.prototype.update = async function (options) {
      const result = await orig.call(this, options);
      framesDrawn.push(
        options.scene.children
          .filter((m) => m instanceof SplatMesh)
          .map((m) => ({
            r: m.rotation.toArray(),
            visible: m.visible,
            m: m.matrixWorld.toArray(),
            ink: m.children.filter((child) => child instanceof SplatMesh).map((child) => child.numSplats),
          })),
      );
      return result;
    };
  }, backend);
  const pieces = page.locator("#parlorStage .pieces");
  const snapshot = async (name) => {
    if (album) await page.screenshot({ path: album + "/" + name + ".png" });
  };
  const wheel = [
    0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31,
    9, 22, 18, 29, 7, 28, 12, 35, 3, 26,
  ];
  const index = (angle, n) => ((Math.round((angle * n) / (Math.PI * 2)) % n) + n) % n;
  function face({ m }) {
    // The third row measures how much each local axis points at the eye.
    const axes = [m[2], m[6], m[10]],
      n = axes.findIndex((v) => Math.abs(v) > 0.92);
    assert(n >= 0);
    const pip = [3, 1, 2][n];
    return axes[n] > 0 ? pip : 7 - pip;
  }
  const cases = {
    slots: Array.from({ length: 5 }, (_, i) => [i, (i + 1) % 5, (i + 2) % 5]),
    dice: Array.from({ length: 6 }, (_, i) => [i + 1, 6 - i]),
    roulette: Array.from({ length: 37 }, (_, i) => [(i * 23) % 37]),
  };
  for (const [game, results] of Object.entries(cases)) {
    await page.evaluate((game) => art.reset(game), game);
    await pieces.waitFor({ timeout: 55000 });
    const info = await pieces.evaluate((el) => [
      el.width,
      el.height,
      el.dataset.degree,
      el.dataset.splats,
    ]);
    console.log(game, info);
    assert.equal(info[2], "4");
    assert(+info[3] > 10000);
    if (process.env.CASINO_VULKAN === "1") assert.equal(info[0], 4096);
    for (const [i, target] of results.entries()) {
      await page.evaluate((values) => {
        framesDrawn.length = 0;
        art.reveal(...values);
      }, target);
      await page.waitForFunction(() => framesDrawn.length);
      const state = await page.evaluate(() => framesDrawn.at(-1));
      if (game === "slots") {
        assert.deepEqual(
          state.slice(1).map(({ r }) => index(r[0], 5)),
          target,
        );
      } else if (game === "dice") {
        assert.deepEqual(state.map(face), target);
      } else {
        assert(state[1].visible);
        assert.equal(index(state[1].r[1], 37), 0);
        assert.equal(wheel[index(state[0].r[1], 37)], target[0]);
      }
      if (i < 3 || i === 4) await snapshot(game + "-" + i);
    }
    if (process.env.CASINO_VULKAN === "1") {
      await page.locator("#parlorStage .pieces[data-samples='16']").waitFor();
    }
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.evaluate(
      ([a, b]) => {
        framesDrawn.length = 0;
        art.reveal(...a);
        setTimeout(() => art.reveal(...b), 120);
      },
      [results[0], results[1]],
    );
    await page.waitForTimeout(1400);
    const poses = await page.evaluate(() => framesDrawn);
    assert(poses.length > 1);
    const last = poses.at(-1);
    if (game === "slots")
      assert.deepEqual(
        last.slice(1).map(({ r }) => index(r[0], 5)),
        results[1],
      );
    if (game === "dice") assert.deepEqual(last.map(face), results[1]);
    if (game === "roulette") assert.equal(wheel[index(last[0].r[1], 37)], results[1][0]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    if (game === "slots" && backend === "webgl2") {
      // Hold both fences past the last frame of a reduced-motion wager.
      // The result has to reach the screen even with no further requests.
      await page.evaluate(() => {
        const proto = WebGL2RenderingContext.prototype;
        window.waitSync = proto.clientWaitSync;
        window.held = 0;
        proto.clientWaitSync = function () {
          ++window.held;
          return this.TIMEOUT_EXPIRED;
        };
        framesDrawn.length = 0;
        art.reveal(2, 3, 4);
      });
      await page.waitForFunction(() => held >= 3);
      await page.evaluate(() => {
        framesDrawn.length = 0;
        art.reveal(4, 0, 3);
        WebGL2RenderingContext.prototype.clientWaitSync = waitSync;
      });
      await page.waitForFunction(() => framesDrawn.length > 0);
      const end = await page.evaluate(() => framesDrawn.at(-1));
      assert.deepEqual(
        end.slice(1).map(({ r }) => index(r[0], 5)),
        [4, 0, 3],
      );
    }
    await page.evaluate(() => art.stop());
    assert.equal(await pieces.count(), 0);
    console.log(game, results.length, "outcomes,", poses.length, "moving poses");
  }
  assert.equal(files.length, 6);
  assert.equal(new Set(files).size, 6);
  await page.evaluate(() => art.reset("war"));
  await pieces.waitFor({ timeout: 55000 });
  if (process.env.CASINO_VULKAN === "1")
    await page.locator("#parlorStage .pieces[data-samples='16']").waitFor();
  await snapshot("backs");
  assert.equal(await page.locator("#parlorHands").isHidden(), true);
  const pairs = [
    [11, 10],
    [38, 51],
    [8, 18],
    [48, 33],
    [12, 26],
  ];
  const rest = Array.from({ length: 52 }, (_, i) => i).filter((i) => !pairs.flat().includes(i));
  while (rest.length) pairs.push(rest.splice(0, 2));
  for (const [i, pair] of pairs.entries()) {
    await page.evaluate((values) => {
      framesDrawn.length = dealt.length = 0;
      art.reveal(...values);
    }, pair);
    const detailed = pair.map((id) => process.env.CASINO_VULKAN === "1" && id % 13 >= 9 && id % 13 < 12);
    await page.waitForFunction(
      (required) =>
        framesDrawn.some(
          (row) =>
            row.length === 2 &&
            row.every(
              (card, n) =>
                card.ink.length === 1 && card.ink[0] > (required[n] ? 200000 : 0) && card.m[10] > 0.97,
            ),
        ),
      detailed,
    );
    assert.deepEqual(
      await page.evaluate(() => dealt),
      pair.map((n) => "FACE" + n),
    );
    if (i < 5) await snapshot("war-" + i);
  }
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => {
    framesDrawn.length = 0;
    dealt.length = 0;
    art.reveal(9, 50);
  });
  await page.waitForFunction(() => framesDrawn.some(([a]) => a.m[10] < -0.4));
  await page.waitForFunction(() => framesDrawn.at(-1)?.every((a) => a.m[10] > 0.99));
  if (process.env.CASINO_VULKAN === "1")
    assert.deepEqual(await page.evaluate(() => dealt), [], "Use both cached portraits directly");
  // Remove a number card. A court card may still have a full portrait.
  // Missing ink must leave the right cards visible on the felt, even
  // when the blank was decoded and a previous hand already showed.
  const missing = page.waitForEvent("console", (m) => m.text().includes("Missing FACE46"));
  await page.evaluate(async () => {
    const { WadParser } = await import("./vendor/wad-parser.js");
    const lookup = WadParser.prototype.getLumpByName;
    WadParser.prototype.getLumpByName = function (name) {
      if (name !== "FACE46") return lookup.call(this, name);
    };
    art.reveal(2, 46);
  });
  await missing;
  await page.locator("#parlorHands").waitFor();
  assert.deepEqual(await page.locator(".hand").evaluateAll((rows) => rows.map((r) => r.dataset.hand)), [
    "2",
    "46",
  ]);
  await page.evaluate(() => art.stop());
  assert.equal(await pieces.count(), 0);
  console.log("High Card, 52 faces and missing ink passed");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/play-reel.spz", (route) => route.fulfill({ status: 404, body: "" }));
  const failed = page.waitForEvent("console", (m) => m.text().includes("Using flat table art"));
  await page.evaluate(() => {
    art.reset("dice");
    art.reset("slots");
    art.reveal(4, 0, 3);
  });
  await failed;
  await snapshot("flat");
  assert.equal(await pieces.count(), 0);
  assert(await page.locator("#parlorStage canvas").isVisible());
  await page.evaluate(() => {
    delete document.querySelector("#scene").dataset.deckSplats;
    art.reset("war");
    art.reveal(12, 48);
  });
  assert.deepEqual(await page.locator(".hand").evaluateAll((rows) => rows.map((r) => r.dataset.hand)), [
    "12",
    "48",
  ]);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
