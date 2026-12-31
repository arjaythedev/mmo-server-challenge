// Walk through both parlor doorways using the public player's real keyboard or touch pad.
import assert from "node:assert/strict";
import { boardPacket, graphicsArgs } from "./graphics.mjs";
import { watchBridge } from "./bridge.mjs";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, photos] = process.argv.slice(2);
if (!base) throw Error("Supply the game URL and an optional screenshot directory.");
if (photos) await mkdir(photos, { recursive: true });
const gpu = process.env.PORTAL_WEBGPU === "1";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: graphicsArgs(gpu ? "webgpu" : "webgl2"),
});
const errors = [], arenaPackets = [];
let frames = 0;

async function board({ touch = false, renderer, blockMap = false, mapRequest } = {}) {
  const page = await browser.newPage({ hasTouch: touch, isMobile: touch,
    viewport: touch ? { width: 390, height: 780 } : { width: 960, height: 600 } });
  page.setDefaultTimeout(gpu ? 35000 : 20000);
  page.on("pageerror", e => errors.push(e.message));
  watchBridge(page, {sent(op) { if (op === 0xac) arenaPackets.push(op); }});
  await page.addInitScript(() => {
    window.openedCard = false;
    document.addEventListener("world:heading", e => { window.deckYaw = e.detail.yaw; });
    new MutationObserver(ms => {
      if (ms.some(m => m.target.id === "ringBill" && m.attributeName === "open")) window.openedCard = true;
      if (ms.some(m => m.target.id === "ringHud" && m.attributeName === "hidden") &&
          document.querySelector("#ringHud").hidden) window.returnPose = window.deckPose;
    }).observe(document, {subtree: true, attributes: true, attributeFilter: ["open", "hidden"]});
    document.addEventListener("world:floor", ({detail: d}) => {
      if (!d.self) return;
      const p = d.project(d.self, d.self);
      window.deckPose = {x: p.x * 50, y: -p.z * 50, room: d.room.key, layer: d.layer, guided: d.guided};
    });
  });
  const url = new URL(base);
  url.searchParams.set("room", "salon-" + (1000000 + Math.floor(Math.random() * 8000000)));
  if (renderer) url.searchParams.set("renderer", renderer);
  if (mapRequest) await page.route("**/build-engine/hellboat.grp.gz", mapRequest);
  if (blockMap) await page.route("**/build-engine/hellboat.grp.gz", r => r.abort());
  await boardPacket(page, url.href, touch ? "touch" : "keyboard");
  try {
    await page.waitForFunction(() => window.deckPose && document.querySelector("#bank").textContent === "100");
  } catch (cause) {
    const state = await page.evaluate(() => ({deck: window.deckPose, note: document.querySelector("#boardingNote").textContent,
      bank: document.querySelector("#bank").textContent, focus: document.activeElement?.id}));
    throw Error("Boarding stopped " + JSON.stringify({renderer, state, errors}), {cause});
  }
  await page.waitForFunction(() => +document.querySelector("#scene").dataset.frames > 0);
  // The server can carry a held movement key across an entire salon during
  // a cold shader compile. Exercise the controls once the floor is visible.
  if (renderer !== "classic") {
    await page.locator('.deck-glass[data-ready="true"][data-degree="4"]:not([hidden])')
      .waitFor({timeout: 60000});
  }
  return page;
}
async function movement(page, touch) {
  if (!touch) return (key, down) => down ? page.keyboard.down(key) : page.keyboard.up(key);
  const device = await page.context().newCDPSession(page);
  return async (key, down) => {
    const r = await page.locator('#pad [data-key="' + key + '"]').boundingBox();
    assert(r, "touch movement pad is visible");
    await device.send("Input.dispatchTouchEvent", {type: down ? "touchStart" : "touchEnd",
      touchPoints: down ? [{x: r.x + r.width / 2, y: r.y + r.height / 2}] : []});
  };
}
const pose = page => page.evaluate(() => window.deckPose);
async function stage(page, mode, range = 195) {
  const gate = await page.evaluate(async ({mode,range}) => {
    const {enginePortals,deck} = await import("/layout.js"), {walkOnDeck} = await import("/lobby.js");
    const gate = enginePortals.find(g => g.portal === mode);
    walkOnDeck(gate.x/deck.units, -(gate.y-range)/deck.units, 0);
    return gate;
  },{mode,range});
  await page.waitForFunction(({gate,range}) => {
    const p=window.deckPose;
    return !p.guided && Math.abs(p.x-gate.x)<72 && p.y<gate.y-24 && Math.abs(p.y-gate.y+range)<125;
  },{gate,range},{timeout:45000});
  return gate;
}
async function faceMouth(page, x, y, touch = false) {
  const {deckPose: p, deckYaw: yaw} = await page.evaluate(() => ({deckPose: window.deckPose, deckYaw: window.deckYaw}));
  const angle = Math.atan2(x - p.x, y - p.y) - yaw;
  const turn = Math.atan2(Math.sin(angle), Math.cos(angle));
  if (Math.abs(turn) < (touch ? .08 : .12)) return;
  if (!touch) {
    const taps = Math.round(turn / .24);
    for (let i = 0; i < Math.abs(taps); i++) await page.keyboard.press(taps < 0 ? "q" : "x");
    return;
  }
  // Drag the view toward the destination and keep movement on the touch pad.
  const device = await page.context().newCDPSession(page);
  const scene = await page.locator("#scene").boundingBox();
  const start = {x: scene.x + scene.width / 2, y: scene.y + scene.height * .53};
  const swipes = Math.max(1, Math.ceil(Math.abs(turn / .008) / (scene.width * .3)));
  const end = {x: start.x + turn / (.008 * swipes), y: start.y};
  for (let i = 0; i < swipes; i++) {
    await device.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [start]});
    await device.send("Input.dispatchTouchEvent", {type: "touchMove", touchPoints: [end]});
    await device.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
  }
  await device.detach();
}
async function cross(page, move, key, until, linger = 0) {
  await move(key, true);
  try {
    await page.waitForFunction(until, null, {polling: 10});
    if (linger) await page.waitForTimeout(linger);
  } catch (cause) {
    const state = await page.evaluate(() => ({deck: window.deckPose, view: {...document.querySelector("#scene").dataset},
      target: document.querySelector("#ringTarget").textContent, notice: document.querySelector("#portalNotice").textContent}));
    throw Error("Walking with " + key + " stopped at " + JSON.stringify(state), {cause});
  } finally { await move(key, false); }
}
async function cameraRoll(page, work) {
  if (!photos) return work();
  let running = true;
  const record = async () => {
    while (running) {
      await page.screenshot({ path: photos + "/" + String(frames++).padStart(3, "0") + ".jpg", quality: 90 });
      await page.waitForTimeout(90);
    }
  };
  const done = record();
  try { await work(); } finally { running = false; await done; }
}
async function checkWindow(page, returning) {
  await page.waitForFunction((returning) => {
    // A slow renderer can finish after the player has crossed the doorway.
    if (!returning && !document.querySelector("#ringHud").hidden) return true;
    const glass = document.querySelector((returning ? ".deck-glass" : ".lantern-glass") + ".portal-glass");
    const base = glass?.previousElementSibling;
    const actors = document.querySelector("canvas.portal-actors");
    const width = Math.min(innerWidth, innerHeight*8/5);
    if (returning ? actors : (!actors || actors.previousElementSibling !== glass ||
        actors.style.clipPath !== glass.style.clipPath || actors.width < width)) return false;
    return base?.classList.contains("portal-base") && glass.dataset.degree === "4" &&
      !glass.hidden && glass.style.clipPath.startsWith("polygon(") &&
      base.style.clipPath === glass.style.clipPath &&
      base.width === 640 && base.height === 400 && glass.width >= width && glass.height >= width*5/8;
  }, returning);
}
async function walkGame(mode, {touch = false, retry = false, renderer, aisle = false} = {}) {
  const page = await board({touch, renderer, blockMap: retry});
  const move = await movement(page, touch);
  const start = await pose(page);
  if (aisle) {
    assert.equal(await page.locator("#scene").getAttribute("data-portals"), null, "clear boarding aisle");
    await faceMouth(page, 0, 100);
    await cross(page, move, "w", () => window.deckPose.y > 75);
    await cross(page, move, "s", () => window.deckPose.y < -110);
    assert(await page.locator("#ringHud").isHidden(), "the aisle between entrances stays public");
  }
  const gate = await stage(page, mode);
  await cameraRoll(page, async () => {
    if (photos) await page.waitForTimeout(450);
    const mouthX = gate.x;
    await faceMouth(page, mouthX, gate.y, touch);
    const hud = page.locator("#ringHud");
    const live = page.locator('#scene[data-portals~="'+mode+'"]');
    if (retry && mode === "lantern") assert.equal(await live.count(),0,"an unavailable engine supplies no preview");
    else await live.waitFor();

    if (renderer !== "classic") {
      // Stage on the near side in short strides. A software GPU can spend
      // several location ticks drawing one frame while the touch pad is down.
      for (let i = 0; i < 16; i++) {
        const here = await pose(page);
        if (Math.hypot(here.x - mouthX, here.y - gate.y) < 132 || await hud.isVisible()) break;
        await move("w", true);
        await new Promise(resolve => setTimeout(resolve, here.layer === 0 ? 96 : 48));
        await move("w", false);
        await page.waitForTimeout(155);
      }
      if (await hud.isHidden()) {
        await faceMouth(page, mouthX, gate.y, touch);
        // A slow device can carry a held pad across the film in one update.
        // In that case the first visible splats belong to the active ring.
        await page.waitForFunction(backend => document.querySelector("#scene").dataset.portalSplats === backend ||
          !document.querySelector("#ringHud").hidden, gpu ? "webgpu" : "webgl2");
        if (!touch) {
          await checkWindow(page, false);
          if (photos) await page.waitForTimeout(550);
        }
      }
    }
    if (retry && mode === "lantern") {
      await cross(page, move, "w", () => document.querySelector("#portalNotice").textContent.includes("could not open"));
      assert(await page.locator("#ringHud").isHidden());
      await page.unroute("**/build-engine/hellboat.grp.gz");
      await stage(page, mode, 140);
      await faceMouth(page, gate.x, gate.y);
    }
    await cross(page, move, "w", () => !document.querySelector("#ringHud").hidden, 320);
    const entry = await pose(page);
    const ring = mode === "boarding" ? "boiler-ring" : "dead-letter-quay";
    const level = gate.engine === "doom" ? "MAP01" : "HELLBOAT.MAP";
    const native = gate.engine === "doom" ? "doom-software" : "jfbuild-software";
    await page.locator('#scene[data-renderer="'+native+'"][data-level="'+level+'"][data-ring-key="' + ring + '"]').waitFor();
    if (renderer !== "classic") await page.locator('#scene[data-ring-splats="' + (gpu ? "webgpu" : "webgl2") + '"]').waitFor();
    await page.waitForFunction(() => parseInt(document.querySelector("#theirHP").textContent) > 0);
    assert.equal(await page.locator("#ringPot").textContent(), mode === "boarding" ? "Boarding Party" : "Last Lantern · 0 / 3 lamps relit");
    const turnToExit = !touch && !gpu;
    if (turnToExit) {
      await page.keyboard.down("f");
      await page.waitForTimeout(460);
      await page.keyboard.up("f");
      // Key turning advances at 2.2 rad/s. Turn around first, then line
      // up the arch with short taps if the release missed a frame.
      await page.keyboard.press("x", {delay: Math.round(Math.PI / 2.2 * 1000)});
      for (let i = 0; i < 40; ++i) {
        await page.waitForTimeout(85);
        if (await page.locator("#ringTarget").textContent() === "Promenade") break;
        await page.keyboard.press("q", {delay: 74});
      }
      await page.waitForFunction(() => document.querySelector("#ringTarget").textContent === "Promenade");
      await page.locator('#scene[data-portals="promenade"]').waitFor();
      if (renderer !== "classic") {
        await page.locator('#scene[data-portal-splats="webgl2"]').waitFor();
        await checkWindow(page, true);
      }
      if (photos) await page.waitForTimeout(400);
    }
    // Also exercise walking back along the arrival stride. Software WebGPU
    // can skip a centered crosshair frame while the simulation keeps running.
    await cross(page, move, turnToExit ? "w" : "s", () => document.querySelector("#ringHud").hidden);
    await page.locator("#scene:not([data-ring-key])").waitFor();
    assert.equal(await page.locator(".deck-glass.portal-glass").count(), 0, "unclip the deck on return");
    // Backing out can immediately put the outward view in frame again.
    // There may be actors, but only in that window, under the same clip.
    const cast = await page.evaluate(() => {
      const actors = document.querySelector(".portal-actors");
      if (!actors) return true;
      const glass = document.querySelector(".lantern-glass.portal-glass");
      return !!glass && glass.nextElementSibling === actors &&
        glass.style.clipPath.startsWith("polygon(") && actors.style.clipPath === glass.style.clipPath;
    });
    assert(cast, "only show actors in a visible doorway");
    await page.getByText(/Back on the promenade ·/).waitFor();
    // A held key continues moving after return. Sample the actual crossing,
    // before a slow browser can deliver the test driver's keyup/touchend.
    const end = await page.evaluate(() => window.returnPose);
    assert.equal(end.room, start.room, JSON.stringify({start, entry, end}));
    assert.equal(end.layer, start.layer, JSON.stringify({start, entry, end}));
    assert(Math.hypot(end.x - entry.x, end.y - entry.y) < 45, "back at the held public position " + JSON.stringify({entry, end}));
    assert.equal(await page.locator("#bank").textContent(), "100");
    assert.equal(await page.evaluate(() => window.openedCard), false, "a crossing never opened a dialog");
    if (photos) await page.waitForTimeout(480);
    if (!photos && renderer !== "classic") {
      await faceMouth(page, end.x, end.y - 1000, touch);
      await page.waitForFunction(() => !document.querySelector(".portal-glass, .portal-actors, .portal-base"));
    }
  });
  await page.close();
  console.log(mode, touch ? "touch pad" : "keyboard", renderer || "auto", retry ? "with native-map retry" : "", "passed");
}
try {
  await walkGame("boarding", {aisle: true, renderer: gpu ? "splat" : undefined});
  await walkGame("lantern", {renderer: "build"});
  if (!photos) {
    await walkGame("lantern", {touch: true});
    await walkGame("boarding", {renderer: "classic", retry: true});
    await walkGame("lantern", {renderer: "classic", retry: true});
    let releaseMap;
    const pending = new Promise(resolve => { releaseMap = resolve; });
    const waiting = await board({renderer: "classic", mapRequest: async route => {
      await pending;
      await route.continue();
    }});
    const move = await movement(waiting, false);
    const gate = await stage(waiting, "lantern");
    await faceMouth(waiting, gate.x, gate.y);
    // Block rendering immediately after the key reaches the v1 movement
    // handler. A held forward input would travel through two partitions.
    await waiting.evaluate(async () => {
      if ((await import("/lobby.js")).separate) return;
      window.addEventListener("keydown", e => {
        if (e.code !== "KeyW") return;
        const resume = performance.now() + 700;
        while (performance.now() < resume) {}
      }, {once: true});
    });
    await cross(waiting, move, "w", () => document.querySelector("#portalNotice").textContent.startsWith("Opening"));
    await cross(waiting, move, "s", () => document.querySelector("#portalNotice").textContent === "Back on the promenade." && window.deckPose.y < 650);
    releaseMap();
    // A delayed keyup can carry the player back as far as the centre aisle.
    // Walk back to the same approach and aim again before the second crossing.
    await stage(waiting, "lantern");
    await faceMouth(waiting, gate.x, gate.y);
    await cross(waiting, move, "w", () => !document.querySelector("#ringHud").hidden);
    await waiting.locator('#scene[data-level="HELLBOAT.MAP"][data-ring-key="dead-letter-quay"]').waitFor();
    await waiting.close();
    // The optional directory walks the same floor and crosses the actual shell.
    const guided = await board({renderer: "classic"});
    await guided.locator("#dukeShortcut").click();
    await guided.locator('#dukeRoutes button[data-duke="lantern"]').click();
    await guided.locator('#scene[data-ring-key="dead-letter-quay"][data-level="HELLBOAT.MAP"]').waitFor();
    assert.equal(await guided.evaluate(() => window.openedCard), false);
    await guided.close();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(arenaPackets, []);
  console.log("Live engine doorways, private combat and same-deck returns passed.");
} finally { await browser.close(); }
