// Exercise private single-player actors, both native views, conversations and a seated observer.
import assert from "node:assert/strict";
import { meet } from "./crew.mjs";
import { boardPacket, graphicsArgs, watchCast, checkCast } from "./graphics.mjs";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, photos] = process.argv.slice(2);
if (!base) throw Error("Supply the game URL and an optional directory for screenshots.");
const graphics = process.env.RING_GRAPHICS || "webgl2";
assert(["classic", "webgl2", "webgpu"].includes(graphics));
const nativeArt = graphics === "classic" || process.env.RING_NATIVE_ART === "1";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: [
    ...graphicsArgs(graphics),
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
  ],
});
const url = new URL(base);
url.searchParams.set("room", "salon-" + (1000000 + Math.floor(Math.random() * 8000000)));
url.searchParams.set("renderer", graphics === "classic" ? "classic" : "splat");
const errors = [],
  packets = { sent: [], received: [] };
async function passenger(name) {
  const ctx = await browser.newContext({
    viewport: { width: 880, height: 550 },
    deviceScaleFactor: Number(process.env.RING_DPR || 1),
    hasTouch: !!process.env.RING_TOUCH,
  });
  const page = await ctx.newPage();
  if (name === "Moss") {
    await watchCast(page);
    if (process.env.RING_NATIVE_ART === "1")
      await page.route("**/lantern/mobs.webp", route => route.abort());
  }
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("websocket", (ws) => {
    if (new URL(ws.url()).pathname !== "/ws") return;
    for (const [direction, event] of [
      ["sent", "framesent"],
      ["received", "framereceived"],
    ]) {
      let rest = Buffer.alloc(0);
      ws.on(event, ({ payload }) => {
        rest = Buffer.concat([rest, Buffer.from(payload)]);
        while (rest.length >= 3) {
          const length = rest.readUInt16LE(0);
          if (!length || length + 2 > rest.length) break;
          if ([0xac, 0xad].includes(rest[2])) packets[direction].push([name, rest[2]]);
          rest = rest.subarray(length + 2);
        }
      });
    }
  });
  const dest = new URL(url);
  dest.searchParams.set("alias", name);
  await boardPacket(page, dest.href);
  await page.waitForFunction(
    () =>
      document.querySelector("#bank").textContent === "100" && !document.querySelector("#pop").disabled,
  );
  return page;
}
async function go(p, id) {
  await p.locator("#directory").click();
  await p.locator(id).click();
}
async function scenery(p, key) {
  await p.locator(`#scene[data-ring-key="${key}"][data-ring-splats="${graphics}"]`)
    .waitFor({ timeout: 45000 });
  if (graphics !== "classic")
    await p.locator('.lantern-glass[data-ready="true"][data-degree="4"]:visible').waitFor();
}
let seq = 0;
async function record(p, n) {
  if (!photos) return;
  for (let i = 0; i < n; i++) {
    await p.screenshot({ path: photos + "/" + String(seq++).padStart(3, "0") + ".jpg", quality: 88 });
    await p.waitForTimeout(85);
  }
}
let fighter;
try {
  if (photos) await mkdir(photos, { recursive: true });
  const table = await passenger("Mae");
  await table.locator("#directory").click();
  await table.getByRole("button", { name: "Walk to Hold’em Keep", exact: true }).click();
  await table.locator("#sit:visible").click({ timeout: 65000 });
  await table.locator("#solo").click();
  await table.locator("#actions button").first().waitFor();
  fighter = await passenger("Moss");
  const f = fighter;
  await f.bringToFront();
  await meet(f, "Grand Saloon", "Ada");
  await f.keyboard.press("h");
  await f.locator("#crewTalk[open]").waitFor();
  assert.match(await f.locator("#crewLine").textContent(), /deck plan/);
  await f.locator("#crewAsk").click();
  const directions = await f.locator("#crewLine").textContent();
  assert.match(directions, /boarding drill.*Furnace Club/);
  assert.match(directions, /Glasshouse.*Last Lantern.*Dead Letter Quay/);
  await f.locator("#crewBye").click();
  await meet(f, "Crown Keep", "Lucien");
  await f.locator("#crewSign").click();
  assert.match(await f.locator("#crewBerth").textContent(), /Crown Keep/);
  await f.locator("#crewBye").click();
  await meet(f, "Boiler Ring", "Nell");
  await f.locator("#crewSign").click();
  await f.locator("#crewAsk").click();
  await record(f, 8);
  // Both actions become available when the guided walk enters the fighting floor.
  if (await f.locator("#crewCard").isVisible()) await f.locator("#crewCard").click();
  else {
    await f.locator("#crewBye").click();
    await f.locator("#ringSign").click({ timeout: 65000 });
  }
  await f.locator("#ringEvent").selectOption("boarding");
  assert(!(await f.locator("#ringBuyIn").isVisible()));
  await f.locator("#ringLoadout").selectOption("5");
  if (!nativeArt) {
    // The drill card starts loading its own sheet before entry.
    await f.waitForFunction(() => performance.getEntriesByType("resource")
      .some(r => r.name.endsWith("/lantern/mobs.webp")));
  }
  await f.locator("#ringEnter").click();
  await f.locator('#scene[data-renderer="doom-software"][data-ring-key="boiler-ring"]').waitFor();
  await scenery(f, "boiler-ring");
  await checkCast(f, nativeArt, "mobs");
  await f.waitForFunction(() => document.querySelector("#theirHP").textContent === "2 aboard");
  assert(!(await f.locator("#crewSign").isVisible()));
  assert(!(await f.locator("#pop").isVisible()));
  await record(f, 10);
  if (process.env.RING_TOUCH) {
    const cdp = await f.context().newCDPSession(f);
    const fire = await f.locator("#ringFire").boundingBox();
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: fire.x + fire.width / 2, y: fire.y + fire.height / 2 }],
    });
    await f.waitForFunction(() => document.querySelector("#theirHP").textContent === "1 aboard");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  } else {
    await f.keyboard.down("Space");
    await f.waitForFunction(() => document.querySelector("#theirHP").textContent === "1 aboard");
    await f.keyboard.up("Space");
  }
  await record(f, 5);
  await f.locator("#ringView").click();
  await f.locator('#scene[data-renderer="jfbuild-software"][data-level="HELLBOAT.MAP"]').waitFor();
  await f.keyboard.down("x");
  await f.waitForTimeout(210);
  await f.keyboard.up("x");
  await record(f, 12);
  await f.locator("#ringBreak").click();
  assert.equal(await f.locator("#ringTitle").textContent(), "Drill paused");
  const time = await f.locator("#ringClock").textContent();
  await f.waitForTimeout(1100);
  assert.equal(await f.locator("#ringClock").textContent(), time);
  await f.locator("#ringLoadout").selectOption("18");
  await f.locator("#ringEnter").click();
  assert.equal(await f.locator("#ringGun").textContent(), "Freezethrower");
  await f.locator("#ringBreak").click();
  await f.getByRole("button", { name: "End drill", exact: true }).click();
  assert.match(await f.locator("#ringTerms").textContent(), /Boarding Party · 1 boarder repelled/);
  await f.locator("#ringEnter").click();
  await go(f, "#moonwakeRoute");
  await f.locator("#ringSign").click({ timeout: 65000 });
  await f.locator("#ringEvent").selectOption("lantern");
  await f.locator("#ringEngine").selectOption("build");
  const packs = [process.env.DOOM_ART, process.env.DUKE_ART].filter(Boolean);
  if (packs.length) {
    await f.locator("#ringArt summary").click();
    const uploads = [];
    const watch = (r) => {
      if (["POST", "PUT", "PATCH"].includes(r.method())) uploads.push(r.url());
    };
    f.on("request", watch);
    await f.locator("#monsterFiles").setInputFiles({
      name: "incomplete.grp",
      mimeType: "application/octet-stream",
      buffer: Buffer.alloc(32),
    });
    await f.waitForFunction(() =>
      document.querySelector("#monsterArtState").textContent.includes("Could not read"),
    );
    await f.locator("#monsterFiles").setInputFiles(packs);
    await f.waitForFunction(() =>
      document.querySelector("#monsterArtState").textContent.includes("art aboard"),
    );
    f.off("request", watch);
    assert.deepEqual(uploads, []);
    const status = await f.locator("#monsterArtState").textContent();
    assert(!status.includes("Could not"), status);
    if (process.env.DUKE_ART) assert(status.includes("Duke 3D"));
    if (process.env.DOOM_ART) assert(status.includes("Doom"));
    console.log(status);
  }
  await f.locator("#ringEnter").click();
  await f.locator('#scene[data-renderer="jfbuild-software"][data-ring-key="moonwake-ring"]').waitFor();
  await scenery(f, "moonwake-ring");
  await f.waitForFunction(() => document.querySelector("#ringPot").textContent === "Last Lantern");
  // A player who stays on the centerline actually takes damage and loses the run.
  await f.waitForFunction(() => +document.querySelector("#yourHP").textContent < 100);
  await f.waitForFunction(
    () => document.querySelector("#ringTitle").textContent === "Overrun",
    {},
    { timeout: 85000 },
  );
  await f.locator("#ringEnter").click();
  if (process.env.SOLO_CAMPAIGN) {
    // Read the same crosshair name a player sees and turn with the game's Q/X controls.
    // This plays a full additional campaign without direct access to simulation state.
    await f.locator("#ringSign").click();
    await f.locator("#ringEvent").selectOption("boarding");
    await f.locator("#ringEngine").selectOption("build");
    await f.locator("#ringLoadout").selectOption("12");
    await f.locator("#ringEnter").click();
    await f.locator("#ringHud:visible").waitFor();
    await f.keyboard.down("Space");
    let turning = false,
      lastName = "",
      seen = new Set(),
      lastPhoto = 0,
      viewChanged = false;
    const limit = Date.now() + 125000;
    while (Date.now() < limit && (await f.locator("#ringHud").isVisible())) {
      const [name, wave] = await f.evaluate(() => [
        document.querySelector("#ringTarget").textContent,
        document.querySelector("#rivalName").textContent,
      ]);
      if (name) seen.add(name);
      const turn = !name && wave !== "Catch your breath";
      if (turn !== turning) {
        if (turn) await f.keyboard.down("x");
        else await f.keyboard.up("x");
        turning = turn;
      }
      if (wave === "Wave 3 / 3" && !viewChanged) {
        await f.locator("#ringView").click();
        viewChanged = true;
      }
      if (photos && ((name && name !== lastName) || Date.now() - lastPhoto > 600)) {
        await record(f, 1);
        lastPhoto = Date.now();
      }
      lastName = name;
      await f.waitForTimeout(24);
    }
    await f.keyboard.up("x");
    await f.keyboard.up("Space");
    assert.equal(await f.locator("#ringTitle").textContent(), "Deck secured", [...seen].join(", "));
    assert.match(await f.locator("#ringTerms").textContent(), /7 boarders repelled/);
    console.log("Cleared all three boarding waves with live ring controls in both native renderers.", [
      ...seen,
    ]);
    await record(f, 4);
    await f.locator("#ringEnter").click();
  }
  assert.equal(await f.locator("#bank").textContent(), "100");
  assert.equal(await table.locator("#bank").textContent(), "75");
  assert(await table.locator("#actions button").first().isVisible());
  assert(!(await table.locator("#ringSign").isVisible()));
  await meet(f, "Glasshouse", "Pearl");
  await f.locator("#crewSign").click();
  await f.locator("#crewAsk").click();
  assert.match(await f.locator("#crewLine").textContent(), /ferry watch/);
  assert.equal(await f.locator("#crewCard").textContent(), "Walk to Last Lantern");
  await f.locator("#crewCard").click();
  await f.locator('#scene[data-ring-key="dead-letter-quay"]').waitFor({timeout: 55000});
  await scenery(f, "dead-letter-quay");
  assert.match(await f.locator("#ringPot").textContent(), /Last Lantern/);
  assert(!(await f.locator("#ringBill").isVisible()));
  assert.deepEqual(packets, { sent: [], received: [] });
  assert.deepEqual(errors, []);
  console.log(
    "Four crew conversations, the ferry watch doorway, both solo events and native renderers, a kill, pause, weapon change, withdrawal and defeat passed. Both wallets and the poker hand held. Zero arena frames sent or received.",
  );
} catch (e) {
  if (fighter && photos) await fighter.screenshot({ path: photos + "/failure.png" }).catch(() => {});
  console.error(errors);
  throw e;
} finally {
  await browser.close();
}
