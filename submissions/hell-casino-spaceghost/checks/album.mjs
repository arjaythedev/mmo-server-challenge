// Distinguish inspecting a captured card from the server's equip action.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, backend = "webgpu", photos] = process.argv.slice(2);
assert(base && ["webgpu", "webgl2"].includes(backend));
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: graphicsArgs(backend),
  timeout: 90000,
});
try {
  const page = await browser.newPage({ viewport: { width: 940, height: 840 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(60000);
  const url = new URL("album-test", base).href;
  if (photos) await mkdir(photos, { recursive: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "warning") console.log(m.text().slice(0, 110));
  });
  await page.route(url, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `
    <!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css">
    <link rel="stylesheet" href="saloon.css"><link rel="stylesheet" href="gaming-floor.css">
    <div id="scene" hidden></div><input id="splatSetting" type="checkbox" hidden checked>
    <dialog id="register" style="width:min(640px,94vw)">
      <details id="cardCase"><summary>Captured cards <span id="caseCount"></span></summary>
        <p id="caseEquipment"></p><div id="caseCollection"></div></details>
      <div id="ringCharm" hidden></div>
      <section id="hands" style="padding:12px 0"><div class="cardFan" id="cards"></div></section>
    </dialog>`,
    }),
  );
  let sheets = 0,
    decks = 0;
  let failSheet = false,
    failModel = false;
  await page.route("**/lantern/impressions.webp", (route) => {
    ++sheets;
    return failSheet ? route.fulfill({ status: 404 }) : route.continue();
  });
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/lantern/cards.wad", async (route) => {
    ++decks;
    if (decks === 1) await pending;
    return failModel ? route.fulfill({ status: 404 }) : route.continue();
  });
  const hardware = process.env.CASINO_VULKAN === "1";
  const plates = [];
  let releaseQueen;
  const delayed = new Promise((resolve) => {
    releaseQueen = resolve;
  });
  await page.route("**/lantern/court/*.spz", async (route) => {
    const id = Number(/face-(\d+)\.spz$/.exec(route.request().url())[1]);
    plates.push(id);
    if (id === 10) await delayed;
    if (id === 24) return route.fulfill({ status: 404 });
    if (id === 35) return route.fulfill({ path: "web/lantern/play-pearl.spz" });
    return route.continue();
  });
  async function setup() {
    await page.goto(url);
    await page.evaluate(async (gpu) => {
      const { cardCase } = await import("./card-case.js");
      const { cardFan } = await import("./cards.js");
      document.querySelector("#scene").dataset.deckSplats = gpu;
      window.actions = [];
      window.bag = cardCase((op, n, writer) => {
        const bytes = new Uint8Array(n);
        writer(new DataView(bytes.buffer), 0);
        actions.push([op, ...bytes]);
      });
      window.snapshot = (id) => {
        const bytes = new Uint8Array(122);
        bytes[0] = id;
        bytes[1] = 255;
        for (const i of [1, 10, 24, 35, 51]) bytes[18 + i] = (i % 8) + 1;
        bag.snapshot(new DataView(bytes.buffer));
      };
      window.deal = () => cardFan(document.querySelector("#cards"), [255, 8, 9, 23, 37, 51]);
      snapshot(10);
      document.querySelector("#register").showModal();
    }, backend);
  }
  await setup();
  assert.equal(sheets + decks, 0);
  await page.evaluate(() => deal());
  await page.locator("html.illustratedPack").waitFor();
  assert.equal(decks, 0);
  const back = page.locator("#cards .back");
  assert.equal(await back.evaluate((x) => x.dataset.card), "255");
  assert.equal(await back.getAttribute("aria-label"), "Face down");
  assert.equal(await back.locator("b").count(), 0);
  assert.equal(await page.locator("#cards [data-card='8'] b").textContent(), "10");
  // Leave while the compressed file is in flight, then return to it.
  const started = page.waitForRequest("**/lantern/cards.wad");
  const summary = page.locator("#cardCase summary");
  await summary.click();
  await started;
  await summary.click();
  await page.locator("#casePortrait").waitFor({ state: "hidden" });
  await summary.click();
  await page.locator("#casePortrait").waitFor();
  release();
  const display = page.locator("#casePortrait"),
    live = display.locator("canvas[data-degree='4']");
  await live.waitFor();
  assert.equal(decks, 1);
  assert.equal(sheets, 1);
  assert.equal(await display.locator("figcaption strong").textContent(), "Q of clubs");
  const [width, height] = await live.evaluate((node) => [node.width, node.height]);
  if (process.env.CASINO_VULKAN) assert.equal(height, 4096);
  if (hardware) {
    const choose = async (index) => page.locator("#caseCollection button").nth(index).focus();
    const count = () => live.evaluate((node) => Number(node.dataset.splats));
    const compact = () =>
      page.waitForFunction(() => {
        const n = Number(document.querySelector("#casePortrait canvas")?.dataset.splats);
        return n > 0 && n < 200000;
      });
    // The queen should be completely playable before the large download.
    await compact();
    const queen = await count();
    await choose(0);
    await page.waitForFunction(
      (n) => Number(document.querySelector("#casePortrait canvas")?.dataset.splats) < n - 8000,
      queen,
    );
    const three = await count();
    const arrived = page.waitForResponse("**/court/face-10.spz");
    releaseQueen();
    await (await arrived).finished();
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    assert.equal(await count(), three);
    assert.equal(await display.locator("figcaption strong").textContent(), "3 of clubs");
    const warn = () =>
      page.waitForEvent("console", {
        predicate: (m) => m.text().includes("Keeping the compact portrait"),
      });
    // Both a missing plate and a valid SPZ with the wrong subject
    // should keep the self-contained model already on the table.
    for (const index of [2, 3]) {
      const fallback = warn();
      await choose(index);
      await fallback;
      await compact();
    }
    await choose(1);
    await page.waitForFunction(
      () => Number(document.querySelector("#casePortrait canvas")?.dataset.splats) > 200000,
    );
    if (process.env.CASINO_VULKAN === "1")
      await page.locator("#casePortrait canvas[data-samples='16']").waitFor();
    assert.deepEqual(plates, [10, 24, 35]);
  } else releaseQueen();
  const shot = async (name) => {
    if (photos) await page.screenshot({ path: photos + "/" + name + ".png" });
  };
  await shot("case");
  const open = display.getByRole("button", { name: "Enlarge" });
  const panel = page.locator("#caseStudy");
  const current = panel.locator("strong");
  await open.click();
  assert.equal(await current.textContent(), "Q of clubs");
  assert((await live.boundingBox()).height > 630);
  await shot("portrait");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await current.textContent(), "3 of clubs");
  await panel.getByRole("button", { name: "Previous captured card" }).click();
  assert.equal(await current.textContent(), "A of spades");
  await page.keyboard.press("ArrowRight");
  assert.equal(await current.textContent(), "3 of clubs");
  await panel.getByRole("button", { name: "Next captured card" }).click();
  assert.equal(await current.textContent(), "Q of clubs");
  assert.deepEqual(await page.evaluate(() => actions), []);
  assert.equal(decks, 1);
  assert.equal(sheets, 1);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert(await page.locator("#register[open]").count());
  await display.locator(".mount canvas").waitFor();
  const front = await live.screenshot();
  await display.locator(".cardTurn").click();
  assert.equal(await display.locator(".cardTurn").getAttribute("aria-pressed"), "true");
  assert(!front.equals(await live.screenshot()));
  await shot("rose");
  const last = page.locator("#caseCollection button").last();
  await last.focus();
  assert.equal(await display.locator("figcaption strong").textContent(), "A of spades");
  assert.deepEqual(await page.evaluate(() => actions), []);
  await last.click();
  assert.deepEqual(await page.evaluate(() => actions), [[0xb0, 2, 51]]);
  assert.equal(await last.getAttribute("aria-pressed"), "false");
  await page.evaluate(() => snapshot(51));
  assert.equal(await last.getAttribute("aria-pressed"), "true");
  await page.setViewportSize({ width: 350, height: 700 });
  await display.scrollIntoViewIfNeeded();
  await shot("case-small");
  assert(await display.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
  await open.click();
  assert((await live.boundingBox()).width < 350);
  await shot("portrait-small");
  await panel.getByRole("button", { name: "Close enlarged view" }).click();
  await display.locator(".mount canvas").waitFor();
  await open.click();
  await page.evaluate(() => document.getElementById("register").close());
  await panel.waitFor({ state: "hidden" });
  await live.waitFor({ state: "detached" });
  await page.evaluate(() => document.getElementById("register").showModal());
  await display.scrollIntoViewIfNeeded();
  await live.waitFor();
  assert.equal(decks, 1, "Reopening the case should keep the compressed deck");
  assert.equal(sheets, 1);
  await page.evaluate(() => document.getElementById("register").close());
  await live.waitFor({ state: "detached" });

  failModel = failSheet = true;
  const missedWad = page.waitForResponse("**/lantern/cards.wad");
  const missedSheet = page.waitForResponse("**/lantern/impressions.webp");
  await setup();
  await page.evaluate(() => deal());
  await page.locator("#cardCase summary").click();
  await Promise.all([missedWad, missedSheet]);
  assert.equal(decks, 2);
  assert.equal(await live.count(), 0);
  assert.equal(await page.locator(".illustratedPack").count(), 0);
  assert(await display.locator(".cardPips, .courtMark").isVisible());
  await display.locator(".cardTurn").click();
  assert(await display.locator(".playingCard.back").isVisible());
  await open.click();
  await page.evaluate(() => bag.reset());
  await panel.waitFor({ state: "hidden" });
  assert(!(await display.isVisible()));
  assert.deepEqual(errors, []);
  console.log("Verified portrait, back, focus, equip, reset and both art fallbacks", width, height);
} finally {
  await browser.close();
}
