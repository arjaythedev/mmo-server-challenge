// Enter the Build deck on foot, turn with a captured mouse, and play at a splat table.
import assert from "node:assert/strict";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, photo] = process.argv.slice(2);
if (!base) throw Error("Supply the game URL and an optional screenshot path.");
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN,
  args: ["--no-proxy-server", "--disable-webgpu", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const requests = [], sockets = [], errors = [];
  page.context().on("request", r => requests.push(new URL(r.url()).pathname));
  page.on("websocket", w => sockets.push(new URL(w.url()).pathname));
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => {
    document.addEventListener("world:heading", e => { window.heading = e.detail.yaw; });
    document.addEventListener("world:floor", ({ detail: d }) => {
      if (!d.self) return;
      const p = d.project(d.self,d.self);
      window.aboard = { room: d.room.key, layer: d.layer, x: p.x*50, y: -p.z*50 };
    });
  });
  await page.goto(base);
  await page.locator("#boardPacket").click();
  await page.waitForFunction(() => window.aboard && +document.querySelector("#scene").dataset.frames > 1);
  const initial = await page.evaluate(() => window.aboard);
  assert.equal(await page.locator("#scene").getAttribute("data-portals"), null, "boarding aisle is clear");
  const scene = page.locator("#scene");
  const here = { x: 410, y: 345 };
  await page.mouse.click(here.x, here.y);
  await page.waitForFunction(() => document.pointerLockElement === document.querySelector("#scene"));
  const yaw = await page.evaluate(() => window.heading);
  await page.mouse.move(here.x+45, here.y, {steps: 3});
  await page.waitForFunction(old => Math.abs(window.heading-old) > .06, yaw);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.pointerLockElement && !document.querySelector("#voyage").hidden);
  await page.locator("#directory").click();
  await page.locator("#buildRoute").click();
  await page.locator('#scene[data-renderer="jfbuild-software"]').waitFor({timeout:60000});
  const sectors = await page.evaluate(async () => (await import("/map.js")).deck.map.sectors.length);
  assert.equal(+(await scene.getAttribute("data-build-sectors")), sectors);
  assert.equal(await scene.getAttribute("data-level"), "HELLBOAT.MAP");
  const gallery = await page.evaluate(() => window.aboard);
  assert(Math.abs(gallery.y+2368) < 285 && Math.abs(gallery.x-496) < 250);
  if (photo) await page.screenshot({ path: photo, quality: 90 });
  assert.equal(requests.filter(p => p.endsWith("/build-engine/engine.wasm")).length, 1);
  assert.equal(requests.filter(p => p.endsWith("/build-engine/hellboat.grp.gz")).length, 1);
  await page.locator("#directory").click();
  await page.getByRole("button", { name: "Walk to Hold’em Keep", exact:true }).click();
  await page.locator('#scene[data-table-world="crown-keep"][data-renderer="gaussian-splat-webgl2"]').waitFor({timeout:60000});
  await page.locator("#sit").click();
  await page.locator("#solo").click();
  await page.locator("#actions button").first().waitFor();
  await page.locator("#leave").click();
  await page.getByRole("button",{name:"Confirm forfeit"}).click();
  await page.locator("#returnPortal").click();
  await page.locator('#scene[data-renderer="jfbuild-software"]:not([data-table-world])').waitFor();
  await page.locator("#directory").click();
  await page.getByRole("button",{name:"Return to the original deck"}).click();
  await page.locator('#scene[data-renderer="doom-software"]').waitFor();
  const last = await page.evaluate(() => window.aboard);
  assert.equal(last.room, initial.room);
  assert.equal(last.layer, initial.layer);
  assert.deepEqual(sockets, ["/ws"]);
  assert.deepEqual(errors, []);
  console.log("Mouse look, matching native Build sectors, a splat poker hand, and return on the same game connection passed.");
} finally { await browser.close(); }
