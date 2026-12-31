// Exercise the attract screen before and after a real multiplayer join.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright-core"
);
const [base, photos] = process.argv.slice(2);
if (!base)
  throw Error("Supply a game URL and optionally a screenshot directory.");
const url = new URL(base);
url.searchParams.set("renderer", "classic");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: ["--no-proxy-server", "--disable-dev-shm-usage"],
});
const errors = [];
const focus = (page) => page.evaluate(() => document.activeElement.id);
async function photo(page, name) {
  if (photos)
    await page.screenshot({
      path: photos + "/" + name + ".jpg",
      type: "jpeg",
      quality: 89,
    });
}
async function opened(page) {
  await page.waitForFunction(
    () =>
      !document.getElementById("voyage").hidden &&
      +document.getElementById("scene").dataset.frames > 2 &&
      document.getElementById("status").textContent === "Aboard",
  );
}
async function moving(page) {
  await page.waitForFunction(() => {
    const v = document.getElementById("attractReel");
    return !v.paused && v.currentTime > 0.18 && v.videoWidth > 0;
  });
}
try {
  if (photos) await mkdir(photos, { recursive: true });
  const desktop = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "no-preference",
  });
  const p = await desktop.newPage(),
    requests = [];
  let sockets = 0;
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("websocket", () => sockets++);
  p.on("request", (r) => requests.push(new URL(r.url()).pathname));
  await p.goto(url.href);
  await moving(p);
  const [width, height] = await p.locator("#attractReel").evaluate((v) => [
    v.videoWidth,
    v.videoHeight,
  ]);
  assert.deepEqual([width, height], [1920, 1200]);
  assert.equal(await focus(p), "boardPacket");
  assert.equal(await p.locator("#mainList button").count(), 4);
  for (const name of ["New Game", "Options", "Read This!", "Watch Demo"]) {
    assert(await p.getByRole("button", { name, exact: true }).isVisible());
  }
  await photo(p, "boarding");
  async function pixels() {
    return p.locator("video").evaluate((v) => {
      const c = document.createElement("canvas");
      c.width = 24;
      c.height = 15;
      const g = c.getContext("2d");
      g.drawImage(v, 0, 0, 24, 15);
      return Array.from(g.getImageData(0, 0, 24, 15).data).join(",");
    });
  }
  const a = await pixels();
  await p.waitForTimeout(500);
  assert.notEqual(await pixels(), a);
  await p.keyboard.press("ArrowDown");
  assert.equal(await focus(p), "menuOptions");
  await p.keyboard.press("Enter");
  await p.locator("#optionsMenu").waitFor();
  const sound = p.getByRole("checkbox", { name: "Sound effects" });
  assert(await sound.isChecked());
  await sound.uncheck();
  assert.equal(
    await p.evaluate(() => localStorage.getItem("packet-table-sound")),
    "off",
  );
  const motion = p.getByRole("checkbox", { name: "Menu demo" });
  await motion.focus();
  await p.keyboard.press("Enter");
  assert(!(await motion.isChecked()));
  assert(await p.locator("video").evaluate((v) => v.paused));
  await p.keyboard.press("ArrowRight");
  await moving(p);
  const splats = p.getByRole("checkbox", { name: "4K Gaussian splats" });
  assert(await splats.isChecked(), "First desktop visit should use 4K");
  await motion.focus();
  await p.keyboard.press("ArrowDown");
  assert.equal(await focus(p), "splatSetting");
  await p.keyboard.press("Enter");
  assert(!(await splats.isChecked()));
  await p.keyboard.press("ArrowRight");
  assert(await splats.isChecked());
  assert.equal(await p.evaluate(() => localStorage.getItem("hellcasino-splats")), "4k");
  await photo(p, "options");
  await p.keyboard.press("ArrowLeft");
  assert(!(await splats.isChecked()));
  assert.equal(await p.evaluate(() => localStorage.getItem("hellcasino-splats")), "auto");
  await p.keyboard.press("Escape");
  assert.equal(await focus(p), "menuOptions");
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  await p.locator("#titleGuide").waitFor();
  await p.keyboard.press("ArrowUp");
  assert.equal(await focus(p), "compareShip");
  await photo(p, "help");
  const nextTab = p.waitForEvent("popup");
  await p.keyboard.press("Enter");
  const gallery = await nextTab;
  await gallery.waitForURL(new URL("compare.html", url).href);
  await gallery.locator('input[type="range"]').waitFor({ state: "attached" });
  assert(await gallery.evaluate(() => window.opener === null));
  await gallery.close();
  await p.bringToFront();
  await p.keyboard.press("ArrowDown");
  assert(await p.locator("#titleGuide .menuBack").evaluate(el => el === document.activeElement));
  await p.keyboard.press("Escape");
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  await p.locator("#demoReturn").waitFor();
  assert(await p.locator("#menuFrame").isHidden());
  const length = await p.locator("video").evaluate((v) => {
    const d = v.duration;
    v.currentTime = d - 0.25;
    return d;
  });
  assert(Math.abs(length - 48) < .1);
  await p.waitForFunction(
    () =>
      document.querySelector("video").currentTime < 1 &&
      !document.querySelector("video").paused,
  );
  await p.keyboard.press("Space");
  await p.locator("#mainList").waitFor();
  // A video may resume playback several times as it buffers. Those
  // events must not postpone the idle tour.
  await p.evaluate(() => {
    setTimeout(() => document.querySelector("video").dispatchEvent(new Event("playing")), 10000);
  });
  await p.locator("#demoReturn").waitFor({ timeout: 25000 });
  await p.keyboard.press("Enter");
  await p.locator("#mainList").waitFor();
  assert.equal(sockets, 0);
  assert(
    !requests.some((path) =>
      /\/(?:game\.js|engine\.wasm|freedoom-base\.gz|hellcasino\.wad(?:\.gz)?|renderer\.js(?:\.gz)?|deployment\.json|[^/]+\.spz)$/.test(
        path,
      ),
    ),
  );
  const sheets = ["saloon.css", "revue.css", "arena/arena.css", "gaming-floor.css"];
  const count = name => requests.filter(path => path.endsWith("/" + name)).length;
  assert(sheets.every(name => count(name) === 0), "Title loaded game-only CSS");
  assert(!requests.some(path => path.includes("/comparison/")));
  await p.locator("#boardPacket").click();
  await opened(p);
  assert(sheets.every(name => count(name) === 1), "Missing or repeated game styles");
  const engine = ["doom/freedoom-base.gz", "doom/engine.wasm", "maps/hellcasino.wad.gz"];
  assert.equal(count("maps/hellcasino.wad"), 0);
  assert(engine.every(name => count(name) === 1), "Missing or repeated game data");
  assert(await p.evaluate(() => Array.from(document.querySelectorAll("link[rel=stylesheet]"))
    .every(link => !!link.sheet)));
  assert.equal(sockets, 1);
  assert.equal(await p.locator("#bank").textContent(), "100");
  assert(!(await p.locator("#widowTable").evaluate((d) => d.open)));
  assert(await p.locator("video").evaluate((v) => v.paused));
  assert.equal(await p.locator("#attractReel source[src]").count(), 0);
  assert(!requests.some(path => path.endsWith(".spz")), "Classic mode downloaded splats");
  await p.keyboard.press("Escape");
  await p.getByRole("button", { name: "Resume Game" }).waitFor();
  await moving(p);
  await p.keyboard.press("Escape");
  await opened(p);
  assert.equal(sockets, 1);
  assert(sheets.every(name => count(name) === 1), "Resume requested styles twice");
  await p.locator("#openMenu").click();
  await p.reload();
  await p.getByRole("button", { name: "New Game" }).waitFor();
  assert(!(await p.locator("#splatSetting").isChecked()), "Saved Auto should override the desktop default");
  assert.equal(sockets, 1);
  // Hold the ship's WAD while the base archive and WASM start. Joining
  // before all three succeed would leave a ghost behind the title screen.
  const started = Promise.all(engine.map(name => p.waitForRequest(
    r => new URL(r.url()).pathname.endsWith("/" + name),
  )));
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  await p.route("**/maps/hellcasino.wad.gz", route => release(route), { times: 1 });
  await p.route("**/maps/hellcasino.wad", route => route.fulfill({status:503, body:""}), {times:1});
  await p.getByRole("button", { name: "New Game" }).click();
  const [map] = await Promise.all([blocked, started]);
  assert.equal(sockets, 1);
  await map.fulfill({ status: 503, body: "" });
  await p.getByText("The gangway could not open.", { exact: false }).waitFor();
  assert.equal(sockets, 1, "Map failure opened another connection");
  await p.getByRole("button", { name: "New Game" }).click();
  await opened(p);
  assert.equal(sockets, 2);
  await desktop.close();
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  const m = await phone.newPage(),
    media = [];
  m.on("pageerror", (e) => errors.push(e.message));
  m.on("request", (r) => {
    if (/riverboat-demo\.(mp4|webm)/.test(r.url())) media.push(r.url());
  });
  await m.goto(url.href);
  await m.locator("#boardPacket").waitFor();
  await photo(m, "boarding-mobile");
  assert(await m.locator("video").evaluate((v) => v.paused));
  await m.locator("#menuOptions").tap();
  const quality = m.getByRole("checkbox", { name: "4K Gaussian splats" });
  assert(!(await quality.isChecked()), "Touch screens start in Auto");
  await quality.tap();
  assert(await quality.isChecked());
  await m.reload();
  await m.locator("#menuOptions").tap();
  assert(await quality.isChecked(), "4K selection should survive a reload");
  await m.locator("#optionsMenu .menuBack").tap();
  await m.locator("#menuGuide").tap();
  for (const [width, height] of [[390, 844], [667, 320], [320, 568]]) {
    await m.setViewportSize({width, height});
    const links = await m.locator("#titleGuide .menuItem").evaluateAll(items =>
      items.map(el => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
      }),
    );
    assert.deepEqual(links, [true,true], "Help actions must fit on a phone");
  }
  await m.setViewportSize({width: 390, height: 844});
  await m.locator("#titleGuide .menuBack").tap();
  assert.equal(media.length, 0);
  const bounds = await m.locator("#mainList button").evaluateAll((bs) =>
    bs.map((b) => {
      const r = b.getBoundingClientRect();
      return (
        r.left >= 0 &&
        r.right <= innerWidth &&
        r.top >= 0 &&
        r.bottom <= innerHeight &&
        r.height >= 44
      );
    }),
  );
  assert(bounds.every(Boolean));
  await m.getByRole("button", { name: "Watch Demo" }).tap();
  await moving(m);
  await m.locator("#demoReturn").tap();
  assert(await m.locator("video").evaluate((v) => v.paused));
  let cssRequests = 0;
  await m.route("**/revue.css", route => {
    if (++cssRequests === 1) return route.fulfill({ status: 503, body: "" });
    return route.continue();
  });
  await m.locator("#boardPacket").tap();
  await opened(m);
  assert.equal(cssRequests, 2);
  const loaded = await m.evaluate(() => Array.from(document.styleSheets,
    s => s.href && new URL(s.href).pathname).filter(Boolean));
  assert.deepEqual(loaded.slice(0, 5), ["style.css", ...sheets].map(name => "/" + name));
  await phone.close();
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      demoSeconds: +length.toFixed(2),
      looped: true,
      idleAttract: true,
      menuConnections: 0,
      newGameAndResume: true,
      touchAndReducedMotion: true,
    }),
  );
} finally {
  await browser.close();
}
