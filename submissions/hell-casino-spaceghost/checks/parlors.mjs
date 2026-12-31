// Walk to each kind of furniture from the register and settle against the real rack.
import assert from "node:assert/strict";
import { boardPacket, graphicsArgs } from "./graphics.mjs";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, backend = "classic", album] = process.argv.slice(2);
assert(["webgl2", "webgpu", "classic"].includes(backend));
const glass = backend !== "classic";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: graphicsArgs(backend),
  timeout: 90000,
});
try {
  if (album) await mkdir(album, { recursive: true });
  const page = await browser.newPage({
    viewport: glass ? { width: 1280, height: 800 } : { width: 960, height: 600 },
    deviceScaleFactor: album ? 2 : 1,
  });
  page.setDefaultTimeout(60000);
  const pieces = page.locator("#parlorStage .pieces[data-degree='4']");
  const sockets = [],
    assets = [];
  page.on("websocket", (socket) => sockets.push(new URL(socket.url()).pathname));
  page.on("request", (r) => {
    const name = new URL(r.url()).pathname;
    if (/\/play-\w+\.spz$|cards\.wad$|\/deck\/(doom|build)-/.test(name)) assets.push(name);
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", {
      value: async (invite) => {
        window.capturedInvite = invite.url;
      },
    });
    document.addEventListener("world:floor", ({ detail }) => (window.walking = detail.guided));
  });
  const url = new URL(base);
  url.searchParams.set("renderer", glass ? "splat" : "classic");
  url.searchParams.set("name", "Dealer");
  await boardPacket(page, url.href);
  if (glass) {
    assert(await page.locator("#splatSetting").isChecked(), "Full resolution from a fresh desktop profile");
    assert.equal(await page.evaluate(() => localStorage.getItem("hellcasino-splats")), null);
  }
  await page.waitForFunction(() => document.querySelector("#bank").textContent === "100");
  for (const [kind, title, parlor] of [
    ["slots", "River Bells", 0],
    ["roulette", "Single-zero roulette", 0],
    ["dice", "Over and Under", 1],
    ["war", "High Card", 1],
  ]) {
    // The register can guide either native engine to either parlor.
    // Change engines on foot at the gallery halfway through the tour.
    if (glass && kind === "dice") {
      await page.locator("#directory").click();
      await page.locator("#buildRoute").click();
      await page.locator('#scene[data-renderer="jfbuild-software"]').waitFor({ timeout: 60000 });
      await page.waitForFunction(() => !window.walking);
    }
    await page.locator("#directory").click();
    if (!(await page.locator("#parlorRoutes").evaluate((el) => el.open)))
      await page.locator("#parlorRoutes summary").click();
    await page
      .locator("#parlorRoutes section")
      .nth(parlor)
      .getByRole("button", { name: title, exact: true })
      .click();
    await page.waitForFunction(
      (title) => {
        const sign = document.querySelector("#parlorSign");
        return !window.walking && !sign.hidden && sign.textContent.startsWith(title);
      },
      title,
      { timeout: 45000 },
    );
    const engine = parlor === 0 ? "doom" : "build";
    if (glass) {
      const renderer = parlor === 0 ? "doom-software" : "jfbuild-software";
      await page
        .locator('#scene[data-renderer="' + renderer + '"][data-deck-splats="' + backend + '"]')
        .waitFor({ timeout: 60000 });
    }
    await page.keyboard.press("e");
    await page.locator("#parlorSeat[open]").waitFor();
    assert.equal(await page.locator("#parlorTitle").textContent(), title);
    assert(await page.locator("#ringHud").isHidden());
    if (glass) {
      await pieces.waitFor({ timeout: 60000 });
      const capacity = await pieces.evaluate((el) => [el.width, +el.dataset.splats]);
      assert(capacity[1] > 10000);
      if (process.env.CASINO_VULKAN === "1") assert.equal(capacity[0], 4096);
      assert(
        assets.some((path) => path.includes("/" + engine + "-" + kind)),
        kind,
      );
    } else assert.equal(await pieces.count(), 0);
    const before = +(await page.locator("#bank").textContent());
    await page.locator("#parlorPlay").click();
    await page.waitForFunction(() => document.querySelector("#parlorResult").textContent.length);
    assert.match(await page.locator("#parlorResult").textContent(), / — /, kind);
    const round = await page.locator("#parlorResult").textContent();
    const gross = /([0-9]+) chips returned/.exec(round);
    const expected = before - 1 + (gross ? +gross[1] : +round.includes("Chip returned"));
    await page.waitForFunction(
      (n) =>
        +document.querySelector("#bank").textContent === n &&
        +document.querySelector("#parlorRack").textContent === n,
      expected,
    );
    console.log(kind, round, before, "->", expected);
    if (glass) {
      await page.waitForFunction(() => !document.querySelector("#parlorPlay").disabled);
      assert(await pieces.isVisible());
    }
    if (album) {
      await page.waitForTimeout(850);
      await page.screenshot({ path: album + "/" + kind + ".png" });
    }
    await page.getByRole("button", { name: "Stand up from the parlor" }).click();
    await pieces.waitFor({ state: "detached" });
  }
  await page.locator("#directory").click();
  await page.locator("#shareRoom").click();
  const invite = new URL(await page.evaluate(() => window.capturedInvite));
  assert.equal(invite.searchParams.get("room"), new URL(page.url()).searchParams.get("room"));
  assert(!invite.searchParams.has("name") && !invite.searchParams.has("renderer"));
  if (!glass) assert.deepEqual(assets, []);
  assert.deepEqual(sockets, ["/ws"]);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
