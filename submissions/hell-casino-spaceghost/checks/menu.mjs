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
  await photo(p, "options");
  await p.keyboard.press("Escape");
  assert.equal(await focus(p), "menuOptions");
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  await p.locator("#titleGuide").waitFor();
  await photo(p, "help");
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
  assert(length > 10);
  await p.waitForFunction(
    () =>
      document.querySelector("video").currentTime < 1 &&
      !document.querySelector("video").paused,
  );
  await p.keyboard.press("Space");
  await p.locator("#mainList").waitFor();
  await p.locator("#demoReturn").waitFor({ timeout: 25000 });
  await p.keyboard.press("Enter");
  await p.locator("#mainList").waitFor();
  assert.equal(sockets, 0);
  assert(
    !requests.some((path) =>
      /\/(?:game\.js|engine\.wasm|freedoom-base\.gz|hellcasino\.wad|deployment\.json)$/.test(
        path,
      ),
    ),
  );
  await p.locator("#boardPacket").click();
  await opened(p);
  assert.equal(sockets, 1);
  assert.equal(await p.locator("#bank").textContent(), "100");
  assert(!(await p.locator("#widowTable").evaluate((d) => d.open)));
  assert(await p.locator("video").evaluate((v) => v.paused));
  await p.keyboard.press("Escape");
  await p.getByRole("button", { name: "Resume Game" }).waitFor();
  await moving(p);
  await p.keyboard.press("Escape");
  await opened(p);
  assert.equal(sockets, 1);
  await p.locator("#openMenu").click();
  await p.reload();
  await p.getByRole("button", { name: "New Game" }).waitFor();
  assert.equal(sockets, 1);
  await p.route(
    "**/maps/hellcasino.wad",
    (request) => request.fulfill({ status: 503, body: "" }),
    { times: 1 },
  );
  await p.getByRole("button", { name: "New Game" }).click();
  await p.getByText("The gangway could not open.", { exact: false }).waitFor();
  await p.getByRole("button", { name: "New Game" }).click();
  await opened(p);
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
