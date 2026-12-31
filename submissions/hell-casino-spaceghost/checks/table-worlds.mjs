// Walk the real floor, buy a hand at each table, stand up and return across the open floor.
import assert from "node:assert/strict";
import { boardPacket, graphicsArgs } from "./graphics.mjs";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright-core"
);
const [base, mode = "webgl2", photos] = process.argv.slice(2);
if (!base || !["classic", "webgl2", "webgpu"].includes(mode))
  throw Error("Supply a game URL, renderer and optional screenshot directory");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: graphicsArgs(mode),
});
const page = await browser.newPage({ viewport: { width: 1040, height: 650 } });
const sockets = [],
  faults = [];
page.on("websocket", (socket) => sockets.push(new URL(socket.url()).pathname));
page.on("pageerror", (e) => faults.push(e.message));
await page.addInitScript(() => {
  document.addEventListener("world:heading", ({ detail }) => { window.tableYaw = detail.yaw; });
  document.addEventListener("world:floor", ({ detail }) => {
    if (!detail.self) return;
    const pos = detail.project(detail.self, detail.self);
    window.tablePose = {
      x: pos.x * 50,
      y: -pos.z * 50,
      salon: detail.room.key,
      layer: detail.layer,
      guided: detail.guided,
    };
  });
});
// Schedule keyup from the press, without waiting for Chromium to finish a
// frame and acknowledge keydown. The authoritative clock keeps running.
async function stride(key, ms) {
  const down = page.keyboard.down(key);
  await new Promise(resolve => setTimeout(resolve, ms));
  await Promise.all([down, page.keyboard.up(key)]);
}
async function cross(key, predicate, arg) {
  for (let i = 0; i < 16; i++) {
    await stride(key, 95);
    await page.waitForTimeout(150);
    if (await page.evaluate(predicate, arg)) return;
  }
  assert.fail("did not cross the threshold with " + key);
}
// Release before waiting for a response. A single step on the outer deck
// covers 94 map units. Waiting for the GPU and a round trip with the key
// held can walk straight through the far side of the pavilion.
async function sidestep(sign, tickMs) {
  const [start, east] = await page.evaluate(() =>
    [window.tablePose.x, Math.cos(window.tableYaw || 0) > 0 ? 1 : -1],
  );
  // A press and release can land in the same server tick. Also let any
  // second step arrive before choosing the origin of the return walk.
  const key = sign === east ? "d" : "a";
  for (let i = 0; i < 4; i++) {
    await stride(key, tickMs + 4);
    await page.waitForTimeout(250);
    const x = await page.evaluate(() => window.tablePose.x);
    if (sign * (x - start) > 12) return;
    assert(Math.abs(x - start) <= 12, "sidestep moved in the wrong direction");
  }
  assert.fail("no movement from lateral input");
}
async function painted() {
  if (mode === "classic") return;
  const colors = await page.waitForFunction(
    () => {
      const glass = document.querySelector(".lantern-glass:not([hidden])");
      if (glass?.dataset.degree !== "4" || !document.body.classList.contains("splat-table"))
        return false;
      const ctx = new OffscreenCanvas(32, 20).getContext("2d");
      ctx.drawImage(glass, 0, 0, 32, 20);
      const pixels = ctx.getImageData(0, 0, 32, 20).data;
      const opaque = new Set();
      for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i + 3] > 160)
          opaque.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
      return opaque.size > 32 && opaque.size;
    },
    null,
    { polling: 150, timeout: 45000 },
  );
  assert((await colors.jsonValue()) > 32);
  assert.equal(
    await page.locator("#scene").getAttribute("data-renderer"),
    "gaussian-splat-" + mode,
  );
}
async function photograph(name) {
  if (!photos) return;
  // The worker presents asynchronously after the server confirms the seat.
  await page.waitForTimeout(300);
  await page.screenshot({ path: photos + "/" + name + ".jpg", quality: 87 });
}
try {
  const url = new URL(base);
  if (mode === "classic") url.searchParams.set("renderer", "classic");
  await boardPacket(page, url.href);
  await page.waitForFunction(
    () => !document.querySelector("#voyage").hidden && Number(document.querySelector("#scene").dataset.frames) > 0 &&
      window.tablePose && !document.querySelector("#pop").disabled,
  );
  // Wait for the cold renderer to finish before holding a movement key.
  // The server keeps walking even while the browser compiles shaders.
  if (mode !== "classic") {
    await page.locator('.deck-glass[data-ready="true"][data-degree="4"]:not([hidden])')
      .waitFor({ timeout: 60000 });
  }
  if (photos) await mkdir(photos, { recursive: true });
  const start = await page.evaluate(() => window.tablePose);
  // The spawn faces north between the poker tables. Walk sideways through
  // the open aisle, well away from the old south doorway, then walk back.
  if (Math.abs(start.x) < 55 && Math.abs(start.y + 165) < 55) {
    await cross("a", () => document.querySelector("#scene").dataset.tableWorld === "crown-keep");
    assert(Math.abs((await page.evaluate(() => window.tablePose.y)) + 165) < 60);
    await painted();
    await cross("d", () => !document.querySelector("#scene").dataset.tableWorld);
  }
  // The optional presence gateway steps every 100 ms, the stock bridge
  // every 50 ms. A 46 ms tap can miss every tick on the slower clock.
  const tickMs = await page.evaluate(async () =>
    (await import("/lobby.js")).separate ? 100 : 50,
  );
  const rooms = [
    ["Hold’em Keep", "crown-keep"],
    ["Five-Card Front", "signal-yard"],
    ["The Widow’s Twenty-One", "winter-garden"],
  ];
  for (const [name, key] of rooms) {
    await page.locator("#directory").click();
    await page
      .getByRole("button", { name: "Walk to " + name, exact: true })
      .click();
    await page.locator('#scene[data-table-world="' + key + '"]').waitFor();
    await page.locator("#sit:visible").waitFor();
    await painted();
    await page.waitForFunction(() => !window.tablePose.guided);
    // Arrival can put the chair on either side. Take the first step
    // towards its centre so even a two-tick press fits on the floor.
    const direction = await page.evaluate(async key => {
      const { tableRooms } = await import("/table-rooms.js");
      return window.tablePose.x <= tableRooms.find(room => room.key === key).x ? 1 : -1;
    }, key);
    await sidestep(direction, tickMs);
    assert.equal(
      await page.locator("#scene").getAttribute("data-table-world"),
      key,
    );
    await sidestep(-direction, tickMs);
    assert.equal(await page.locator("#scene").getAttribute("data-table-world"), key);
    if (await page.locator("#walkChair").isVisible())
      await page.locator("#walkChair").click();
    await page.locator("#sit:visible").waitFor();
    await photograph(key);
    if (key === "signal-yard") {
      await page.locator("#chairMark").click();
      await page.waitForFunction(
        () =>
          window.tablePose.y > 70 && !document.querySelector("#seat").hidden,
      );
    }
    assert(await page.locator("#revueCard").isEnabled());
    await page.locator("#sit").click();
    await page.waitForFunction(() => document.querySelector("#revueCard").disabled);
    if (key === "winter-garden") {
      await page.locator('#widowTable[data-phase="1"]').waitFor();
      await page.locator("#widowActions button").first().click();
      await page.locator('#widowActions button[data-key="s"]').waitFor();
      await painted();
      if (mode !== "classic") assert.equal(await page.locator(".hud").isVisible(), false);
      await photograph("seated-garden");
      await page.locator("#widowLeave").click();
      await page.getByRole("button", { name: /^Forfeit / }).click();
      await page.locator("#widowTable").waitFor({ state: "hidden" });
    } else {
      await page.locator("#solo").click();
      await page.locator("#actions button").first().waitFor();
      assert((await page.locator("#pokerMine .playingCard").count()) >= 2);
      await painted();
      if (key === "crown-keep") await photograph("seated-keep");
      await page.locator("#leave").click();
      await page.getByRole("button", { name: "Confirm forfeit" }).click();
      await page.locator("#returnPortal").waitFor();
    }
    assert.equal(
      await page.locator("#scene").getAttribute("data-table-world"),
      key,
    );
    assert(await page.locator("#revueCard").isEnabled());
    if (key === "crown-keep") {
      // The underlying salon receives continuous movement in both directions across the arch.
      await cross(
        "s",
        () =>
          !document.querySelector("#scene").dataset.tableWorld &&
          window.tablePose.y < -276,
      );
      await cross(
        "w",
        (k) => document.querySelector("#scene").dataset.tableWorld === k,
        key,
      );
    }
    if (key === "signal-yard") {
      await page.locator("#doorMark:visible").waitFor();
      await photograph("return-portal");
      await page.locator("#doorMark").click();
    } else await page.locator("#returnPortal").click();
    await page.waitForFunction(
      () =>
        !document.querySelector("#scene").dataset.tableWorld &&
        window.tablePose.y < -282,
    );
    const end = await page.evaluate(() => window.tablePose);
    assert.equal(end.salon, start.salon);
    assert.equal(end.layer, start.layer);
    console.log(key, "walked, seated, played and returned to", end.salon);
  }
  assert.deepEqual(sockets, ["/ws"]);
  assert.deepEqual(faults, []);
} catch (error) {
  console.error(
    "Last deck state",
    await page.evaluate(() => ({
      ...window.tablePose,
      scene: { ...document.querySelector("#scene").dataset },
      location: document.querySelector("#locationName").textContent,
      message: document.querySelector("#feedback").textContent,
    })),
  );
  throw error;
} finally {
  await browser.close();
}
