// Exercise the real bridge, game wallet, both native engines and a third guest at poker.
import assert from "node:assert/strict";
import { boardPacket, graphicsArgs, watchCast, checkCast } from "./graphics.mjs";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, photos] = process.argv.slice(2);
if (!base) throw Error("Supply the private game URL and an optional capture directory.");
const graphics = process.env.RING_GRAPHICS || "webgl2";
const maximum = process.env.SPLAT_4K === "1";
assert(["classic", "webgl2", "webgpu"].includes(graphics));
if (maximum) assert.notEqual(graphics, "classic");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: [
    ...graphicsArgs(graphics),
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
  ],
});
const url = new URL(base);
if (graphics === "classic") url.searchParams.set("renderer", "classic");
url.searchParams.set("room", "salon-" + (1000000 + Math.floor(Math.random() * 8000000)));
const nativeCast = graphics === "classic" || process.env.RING_NATIVE_ART === "1";
const faults = [],
  views = [];
async function guest(name) {
  const ctx = await browser.newContext({
    hasTouch: !!process.env.RING_TOUCH && name === "Lark",
    viewport: { width: 800, height: 500 },
    deviceScaleFactor: Number(process.env.RING_DPR || 1),
  });
  const page = await ctx.newPage(),
    events = [];
  if (maximum) await page.addInitScript(() => localStorage.setItem("hellcasino-splats", "4k"));
  if (process.env.RING_NATIVE_ART === "1")
    await page.route(/\/lantern\/(salvage|packet|marshal|diver)\.webp$/, route => route.abort());
  await watchCast(page);
  page.on("pageerror", (e) => faults.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "warning" && /Using the Doom view for|Ring renderer/.test(m.text()))
      console.log(m.text());
  });
  page.on("websocket", (ws) => {
    if (new URL(ws.url()).pathname !== "/ws") return;
    let pending = Buffer.alloc(0);
    ws.on("framereceived", ({ payload }) => {
      pending = Buffer.concat([pending, Buffer.from(payload)]);
      while (pending.length >= 3) {
        const n = pending.readUInt16LE(0);
        if (n + 2 > pending.length) break;
        if (pending[2] === 0xad)
          events.push({
            phase: pending[11],
            hp: pending[15],
            enemyHP: pending[16],
            skin: pending[17],
            enemySkin: pending[18],
            gun: pending[19],
            enemyGun: pending[20],
          });
        pending = pending.subarray(2 + n);
      }
    });
  });
  const dest = new URL(url);
  dest.searchParams.set("alias", name);
  await boardPacket(page, dest.href);
  await page.waitForFunction(
    () =>
      document.querySelector("#bank").textContent === "100" && !document.querySelector("#pop").disabled,
  );
  views.push(page);
  return { page, ctx, events };
}
function checkSize(p) {
  return p.waitForFunction(([mode, maximum]) => {
    const ink = document.querySelector("#ringInk");
    if (maximum) {
      const ring = document.querySelector(".lantern-glass:not([hidden])");
      return ring?.width === 4096 && ring.height === 2560 &&
        ink.width === 4096 && ink.height === 2560;
    }
    const pixels = document.querySelector("#scene").clientWidth * devicePixelRatio;
    const width = mode === "classic" ? 640 : Math.min(4096, Math.max(640, Math.ceil(pixels / 16)*16));
    return ink.width === width && ink.height * 8 === width * 5;
  }, [graphics, maximum]);
}
async function route(p, id) {
  await p.locator("#directory").click();
  await p.locator(id).click();
}
async function open(p) {
  await p.locator("#ringSign").click({ timeout: 65000 });
}
async function gear(p, engine, skin, gun, stake) {
  await open(p);
  await p.locator("#ringEngine").selectOption(engine);
  await p.locator("#ringSkin").selectOption({ index: skin });
  await p.locator("#ringLoadout").selectOption(String(gun));
  await p.locator("#ringStake").selectOption(String(stake));
  await p.locator("#ringEnter").click();
}
const bank = async (p, n) =>
  p.waitForFunction((n) => document.querySelector("#bank").textContent === String(n), n);
const field = async (p, selector) => p.locator(selector).textContent();
let frame = 0,
  clipFrame = 0;
async function clip(p, count) {
  if (!photos || !process.env.RING_RECORD) return;
  await mkdir(photos + "/clip", { recursive: true });
  for (let i = 0; i < count; i++) {
    await p.screenshot({
      path: photos + "/clip/" + String(clipFrame++).padStart(3, "0") + ".jpg",
      quality: 89,
    });
    await p.waitForTimeout(55);
  }
}
// WebP requests start on the card. Check the actual draw on each side,
// including after the opponents exchange skins and tools in Moonwake.
async function photo(p, title) {
  if (!photos) return;
  await p.screenshot({
    path: photos + "/" + String(frame++).padStart(3, "0") + "-" + title + ".jpg",
    quality: 88,
  });
}
try {
  if (photos) await mkdir(photos, { recursive: true });
  const [a, b, c] = await Promise.all(["Rook", "Lark", "Dealer"].map(guest));
  const left = a.page,
    right = b.page,
    table = c.page;
  await Promise.all([
    route(left, "#boilerRoute"),
    route(right, "#boilerRoute"),
    table
      .locator("#directory")
      .click()
      .then(() => table.getByRole("button", { name: "Walk to Hold’em Keep", exact: true }).click()),
  ]);
  await table.locator("#sit:visible").click({ timeout: 65000 });
  await table.locator("#solo").click();
  await table.locator("#actions button").first().waitFor();
  await bank(table, 75);
  assert(!(await table.locator("#ringSign").isVisible()));
  await gear(left, "doom", 0, 12, 1);
  await bank(left, 95);
  await left.getByRole("button", { name: "Cancel entry" }).click();
  await bank(left, 100);
  await left.getByRole("button", { name: "Back to deck" }).click();
  await gear(left, "doom", 0, 12, 1);
  await bank(left, 95);
  await gear(right, "build", 1, 4, 1);
  await bank(right, 95);
  for (const [p, renderer] of [
    [left, "doom-software"],
    [right, "jfbuild-software"],
  ]) {
    await p
      .locator(
        '#scene[data-ring-key="boiler-ring"][data-renderer="' +
          renderer +
          '"][data-ring-splats="' +
          graphics +
          '"]',
      )
      .waitFor({ timeout: 30000 });
    await checkSize(p);
    assert(await p.locator("#ringHud").isVisible());
    assert(!(await p.locator("#pop").isVisible()));
  }
  await Promise.all([
    checkCast(left, nativeCast, ...nativeCast ? ["packet"] : ["marshal", "packet", "floor-marshal"]),
    checkCast(right, nativeCast, ...nativeCast ? ["freedoom"] : ["diver", "salvage", "floor-diver"]),
  ]);
  assert(a.events.some((e) => e.phase === 2 && e.enemySkin === 1 && e.gun === 12 && e.enemyGun === 4));
  assert(b.events.some((e) => e.phase === 2 && e.enemySkin === 0 && e.gun === 4));
  await right.locator("#ringView").click();
  await right.locator('#scene[data-ring-key][data-renderer="doom-software"]').waitFor();
  await right.locator("#ringView").click();
  await right.locator('#scene[data-ring-key][data-renderer="jfbuild-software"]').waitFor();
  await photo(right, "build-marine");
  await photo(left, "doom-marshal");
  if (process.env.RING_RECORD) {
    await left.keyboard.down("w");
    await clip(right, 8);
    await left.keyboard.up("w");
    await left.keyboard.down("s");
    await clip(right, 8);
    await left.keyboard.up("s");
  }
  await clip(left, 5);
  if (process.env.RING_TOUCH) {
    const touch = await right.context().newCDPSession(right);
    const send = (type, points) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: points });
    const pad = await right.locator('#pad [data-key="w"]').boundingBox();
    const thumb = { x: pad.x + pad.width / 2, y: pad.y + pad.height / 2, id: 1 };
    const look = { x: 400, y: 245, id: 2 };
    await send("touchStart", [thumb]);
    await send("touchStart", [thumb, look]);
    await send("touchMove", [thumb, { ...look, y: 215 }]);
    await right.waitForFunction(() => +document.querySelector("#scene").dataset.horizon >= 10);
    await send("touchEnd", []);
    await right.keyboard.press("Home");
    const fire = await right.locator("#ringFire").boundingBox();
    await send("touchStart", [{ x: fire.x + fire.width / 2, y: fire.y + fire.height / 2, id: 3 }]);
    try {
      await left.waitForFunction(() => +document.querySelector("#yourHP").textContent < 100);
    } finally {
      await send("touchEnd", []);
    }
  }
  // Both engines implement vertical aim. The HUD and sprites stay aligned when swapping mid-round.
  await left.keyboard.down("PageUp");
  await left.waitForFunction(() => +document.querySelector("#scene").dataset.horizon > 12);
  await left.keyboard.up("PageUp");
  await photo(left, "look-up");
  await left.locator("#ringView").click();
  await left.locator('#scene[data-ring-key][data-renderer="jfbuild-software"]').waitFor();
  await left.keyboard.press("Home");
  await left.locator("#ringView").click();
  await left.locator('#scene[data-ring-key][data-renderer="doom-software"]').waitFor();
  const hp = Number(await field(left, "#theirHP"));
  await left.keyboard.down("Space");
  try {
    await left.waitForFunction((h) => +document.querySelector("#theirHP").textContent < h, hp);
    await clip(left, 10);
    for (let i = 0; i < 5 && !(await left.locator("#ringBill").isVisible()); i++)
      await photo(left, "salvo");
    await left.getByRole("heading", { name: "Round won" }).waitFor({ timeout: 16000 });
  } finally {
    await left.keyboard.up("Space");
  }
  await right.getByRole("heading", { name: "Round lost" }).waitFor();
  await Promise.all([bank(left, 105), bank(right, 95), bank(table, 75)]);
  assert.equal(c.events.length, 0);
  assert(await table.locator("#actions button").first().isVisible());
  await left.getByRole("button", { name: "Back to deck" }).click();
  await right.getByRole("button", { name: "Back to deck" }).click();
  assert(await left.locator("#pop").isVisible());
  assert(!(await left.locator("#pop").isDisabled()));
  await Promise.all([route(left, "#moonwakeRoute"), route(right, "#moonwakeRoute")]);
  await Promise.all(
    [left, right].map((p) =>
      p.getByRole("button", { name: "Moonwake Ring · Fight card" }).waitFor({ timeout: 65000 }),
    ),
  );
  await gear(left, "build", 1, 9, 2);
  await gear(right, "doom", 0, 7, 2);
  await left
    .locator('#scene[data-ring-key="moonwake-ring"][data-ring-splats="' + graphics + '"]')
    .waitFor({ timeout: 30000 });
  await right
    .locator('#scene[data-ring-key="moonwake-ring"][data-ring-splats="' + graphics + '"]')
    .waitFor({ timeout: 30000 });
  // Both clients have already returned to the promenade once.
  await Promise.all([checkSize(left), checkSize(right)]);
  await Promise.all([
    checkCast(left, nativeCast, ...nativeCast ? ["packet","freedoom"] : ["packet", "diver", "floor-diver"]),
    checkCast(right, nativeCast, ...nativeCast ? ["packet", "freedoom"] : ["marshal", "salvage", "floor-marshal"]),
  ]);
  await photo(left, "moonwake-build");
  await photo(right, "moonwake-doom");
  await clip(left, 5);
  if (process.env.RING_RECORD) {
    await left.keyboard.down("x");
    await clip(left, 3);
    await left.keyboard.up("x");
    await right.keyboard.down("w");
    await clip(right, 5);
    await right.keyboard.up("w");
    await clip(right, 4);
  }
  await right.locator("#ringCycle").click();
  assert.equal(await field(right, "#ringGun"), "BFG");
  await right.locator("#ringBreak").click();
  assert(!(await right.locator("#ringStake").isVisible()));
  await right.locator("#ringSkin").selectOption({ index: 1 });
  await right.locator("#ringLoadout").selectOption("14");
  await right.getByRole("button", { name: "Keep playing" }).click();
  await left.waitForFunction(() => document.querySelector("#rivalName").textContent === "Marshal");
  assert.equal(await field(right, "#ringGun"), "Pipe bomb");
  await b.ctx.close();
  await left.getByRole("heading", { name: "Round won" }).waitFor({ timeout: 35000 });
  await bank(left, 130);
  assert.equal(c.events.length, 0);
  assert.deepEqual(faults, []);
  console.log(
    "Both rings, two engines, two skins, pitch, weapon swaps, knockout, 5-chip refund, 10-chip pot and 50-chip disconnect settlement passed. Seated guest received zero arena frames.",
  );
} catch (error) {
  for (const p of views)
    if (!p.isClosed())
      console.error(
        await p.evaluate(() => ({
          bank: document.querySelector("#bank").textContent,
          scene: { ...document.querySelector("#scene").dataset },
          bill:
            document.querySelector("#ringBill").open && document.querySelector("#ringBill").innerText,
          sign: document.querySelector("#ringSign").hidden,
          floor: document.querySelector("#floorStatus").textContent,
          notice: document.querySelector(".notices").innerText,
        })),
      );
  console.error(faults);
  throw error;
} finally {
  await browser.close();
}
