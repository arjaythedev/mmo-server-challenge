// Check the shipped gallery without a game server. An optional argument
// selects a self-contained export, which must work offline too.
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright-core"
);
const local = process.argv[2];
const assets = dirname(fileURLToPath(new URL("../web/compare.html", import.meta.url)));
const origin = "https://compare.test";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: ["--disable-dev-shm-usage", "--disable-gpu"],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1344, height: 976 },
    reducedMotion: "reduce",
  });
  const faults = [], requested = [];
  page.setDefaultTimeout(60_000);
  page.on("pageerror", (e) => faults.push(e.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") faults.push(msg.text().slice(0, 120));
  });
  await page.route(/^https?:/, async (route) => {
    const url = new URL(route.request().url());
    const name = url.pathname;
    if (local || url.origin !== origin ||
        !/^\/(compare\.html|comparison\/[a-z0-9-]+\.webp)$/.test(name)) {
      faults.push(url.href);
      return route.abort();
    }
    requested.push(name);
    await route.fulfill({ path: join(assets, name) });
  });
  await page.goto(local ? pathToFileURL(resolve(local)).href : origin + "/compare.html");
  const choices = page.locator("nav button");
  const waitFor = (n) => page.waitForFunction(
    (i) => document.querySelectorAll("nav button")[i]?.getAttribute("aria-current") === "true",
    n,
  );
  await waitFor(0);
  assert.equal(await choices.count(), 24);
  const fullViews = () => requested.filter((path) => /-(first|now)\.webp$/.test(path));
  if (!local) assert.equal(fullViews().length, 2, "fetch just the selected pair");

  const scenes = new Set();
  for (let i = 0; i < 24; i++) {
    if (i) await page.keyboard.press("ArrowDown");
    await waitFor(i);
    const { title, sizes, difference } = await page.evaluate(() => {
      const images = ["old", "fresh"].map((id) => document.getElementById(id));
      const ctx = new OffscreenCanvas(64, 40).getContext("2d", { willReadFrequently: true });
      const [a, b] = images.map((image) => {
        ctx.drawImage(image, 0, 0, 64, 40);
        return ctx.getImageData(0, 0, 64, 40).data;
      });
      return {
        title: document.getElementById("title").textContent,
        sizes: images.map((x) => [x.naturalWidth, x.naturalHeight]),
        difference: a.reduce((sum, x, j) => sum + Math.abs(b[j] - x), 0) / (64 * 40 * 3),
      };
    });
    assert.deepEqual(sizes, [[3840, 2400], [3840, 2400]], title);
    assert(difference > 4, "missing or duplicate image in " + title);
    const hash = new URL(page.url()).hash;
    assert.equal(hash, "#" + title.toLowerCase().replace(/[^a-z0-9]+/g, "-"));
    scenes.add(hash);
  }
  assert.equal(scenes.size, 24);
  if (!local) assert.equal(new Set(fullViews()).size, 48);
  await page.keyboard.press("ArrowDown");
  await waitFor(0);

  const stage = page.locator("#stage"), range = page.locator("#slide");
  for (const [id, value] of [["before", "100"], ["after", "0"], ["after", "38"]]) {
    await page.locator("#" + id).click();
    assert.equal(await range.inputValue(), value);
  }
  await page.keyboard.press("ArrowRight");
  assert.equal(await range.inputValue(), "41");
  const { x, y, width, height } = await stage.boundingBox();
  async function drag(from, to) {
    await page.mouse.move(x + width * from, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width * to, y + height / 2, { steps: 3 });
    await page.mouse.up();
  }
  await drag(0.41, 0.33);
  assert.equal(await range.inputValue(), "33");
  await page.keyboard.press("z");
  await drag(0.70, 0.80);
  const pan = await stage.evaluate((node) => node.style.getPropertyValue("--x"));
  assert.equal(Math.round(parseFloat(pan)), 40);
  await page.keyboard.press("f");
  assert(!await page.locator("header").isVisible());
  await page.locator("#return").click();
  assert(await page.locator("header").isVisible());
  await page.keyboard.press("Escape");

  for (const [width, height] of [
    [390, 844], [320, 640], [800, 550], [1024, 720], [1920, 1080], [2560, 1440],
  ]) {
    await page.setViewportSize({ width, height });
    await choices.last().click();
    await waitFor(23);
    const fits = await page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      return document.documentElement.scrollWidth <= innerWidth + 1 &&
        box("main").right <= innerWidth && box("#before").right <= box("#after").left;
    });
    assert(fits, "overlap or page overflow at width " + width);
    await choices.first().click();
    await waitFor(0);
  }

  await page.evaluate(() => { location.hash = "high-card"; });
  await waitFor(23);
  await page.reload();
  await waitFor(23);
  await page.evaluate(() => { location.hash = "unknown"; });
  await waitFor(0);
  assert.deepEqual(faults, []);
  console.log("Verified all 24 pairs, bookmarks, wipe, zoom, pan, focus and compact layouts.");
} finally {
  await browser.close();
}
