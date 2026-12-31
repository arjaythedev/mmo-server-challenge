// Exercise the instruments through their public controls and trade real coins between browsers.
import assert from "node:assert/strict";
import { boardPacket, graphicsArgs } from "./graphics.mjs";
const graphics = process.env.REVUE_GRAPHICS || "classic";
assert(["webgpu", "webgl2", "classic"].includes(graphics));
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright-core"
);
const [base, mode = "all", photo] = process.argv.slice(2);
if (!base || !["all", "duet", "solo"].includes(mode))
  throw Error(
    "Supply a game URL, optional all/solo/duet, and an optional finale screenshot path.",
  );
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || undefined,
  headless: true,
  timeout: 90000,
  args: [
    "--no-sandbox",
    ...graphicsArgs(graphics),
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
  ],
});
const url = new URL(base);
url.searchParams.set("room", "salon-" + (100000 + (Date.now() % 800000)));
url.searchParams.set("renderer", graphics === "classic" ? "classic" : "splat");
const faults = [];
async function board(ctx, name) {
  const p = await ctx.newPage();
  // Keep the twenty-second idle reel from hiding New Game while
  // multiple browsers start. menu.mjs tests playback and returning.
  await p.addInitScript(() => localStorage.setItem("hellcasino-menu-demo", "off"));
  await p.addInitScript(() =>
    document.addEventListener("world:floor", ({ detail: d }) => {
      if (d.self) {
        const q = d.project(d.self, d.self);
        window.lastDeck = {
          room: d.room.key,
          walking: d.guided,
          x: Math.round(q.x * 50),
          y: Math.round(-q.z * 50),
        };
      }
    }),
  );
  await p.addInitScript(() =>
    document.addEventListener(
      "world:heading",
      (e) => (window.eyeYaw = e.detail.yaw),
    ),
  );
  p.on("pageerror", (e) => faults.push(e.message));
  const address = new URL(url);
  address.searchParams.set("name", name);
  await boardPacket(p, address.href);

  await p.locator("#scene[data-renderer]").waitFor({ timeout: 45000 });
  await p.locator("#pop:enabled").waitFor({ timeout: 30000 });
  assert.deepEqual(
    await p.locator(".world-labels .revue-pin span").allTextContents(),
    ["♫", "✧", "⚙", "⚓", "♢"],
  );
  return p;
}
async function standReady(p, flag) {
  await p.waitForFunction(
    async (bit) => {
      const canvas = document.querySelector(".deck-glass:not([hidden])");
      if (canvas?.dataset.ready !== "true" || !(Number(canvas.dataset.stands) & bit))
        return false;
      if (bit === 16) return true;
      // Read the frame from the page, even when a worker owns the
      // canvas. This catches detached buffers or lost pose messages.
      const { standFrame } = await import("/lantern/stand-frame.js");
      const kind = { 1: "music", 2: "lights", 4: "engine", 8: "river" }[bit];
      const frame = standFrame(canvas, kind);
      return !!frame && frame.pose.length === 40 && frame.vertices.length >= 30000 * 24;
    },
    flag,
    { timeout: 45000 },
  );
}

async function tapRelief(p, bit) {
  await standReady(p, bit);
  // Aim at the organ's jade stop, heron's breast, pressure dial and
  // wheel hub. Project world coordinates with the game's emitted yaw.
  await p.waitForTimeout(350);
  const at = await p.evaluate((bit) => {
    const [x, y, z] = {
      1: [-2074, 928, 79],
      2: [1828, 831, 34],
      4: [0, -2476, 44],
      8: [0, 3192, 37],
    }[bit];
    const dx = x - window.lastDeck.x,
      dy = y - window.lastDeck.y;
    const yaw = window.eyeYaw;
    const f = dx * Math.sin(yaw) + dy * Math.cos(yaw);
    const frame = document.querySelector("#scene");
    const r = frame.getBoundingClientRect();
    const px =
      r.left +
      r.width * (0.5 + (dx * Math.cos(yaw) - dy * Math.sin(yaw)) / (2 * f));
    const py = r.top + r.height * (0.5 - ((z - 41) * 0.8) / f);
    const top = document.elementFromPoint(px, py);
    return {
      px,
      py,
      top: top?.id,
      x: window.lastDeck.x,
      y: window.lastDeck.y,
      yaw,
    };
  }, bit);

  assert.equal(at.top, "scene");
  if (photo)
    await p.screenshot({
      path: photo.replace(/\.jpg$/i, "-stand-" + bit + ".jpg"),
      quality: 94,
      type: "jpeg",
    });
  await p.mouse.click(at.px, at.py);
  await p.locator("#revueStage:visible").waitFor({ timeout: 4500 });
}

async function checkPrompts(p) {
  // Beau can stand beside the garden. Both buttons must work in that case.
  const blocked = await p
    .locator(".nearby-actions button:visible")
    .evaluateAll((buttons) =>
      buttons
        .filter((b) => {
          const box = b.getBoundingClientRect();
          return (
            document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            ) !== b
          );
        })
        .map((b) => b.id),
    );
  assert.deepEqual(blocked, [], "another prompt covered a deck action");
}
async function walk(p, title) {
  await p.bringToFront();
  if (await p.locator("#revueStage").isVisible())
    await p.locator("#revueLeave").click();
  await p.locator("#revueCard").click();
  await p.locator("#revueRoutes button").filter({ hasText: title }).click();
  await p.locator("#register").waitFor({ state: "hidden" });
  if (!(await p.locator("#revueStage").isVisible())) {
    await p
      .locator("#revuePlay:visible")
      .filter({
        hasText: title.startsWith("The Belle") ? "Hail the Belle" : title,
      })
      .waitFor({ timeout: 70000 })
      .catch(async (error) => {
        console.error(
          "Walk to",
          title,
          "ended at",
          await p.evaluate(() => [
            window.lastDeck,
            document.querySelector("#floorStatus").textContent,
            document.querySelector("#revueToast").textContent,
            document.activeElement?.id,
          ]),
        );
        throw error;
      });
    assert.equal(await p.evaluate(() => window.lastDeck.walking), false);
    if (title === "Ghost-Light Garden") {
      const size = p.viewportSize();
      for (const viewport of [
        { width: 390, height: 760 },
        { width: 667, height: 375 },
        size,
      ]) {
        await p.setViewportSize(viewport);
        await checkPrompts(p);
      }
    }
    const target = {
      "Ghost-Light Garden": 2,
      "Wake the Paddlewheel": 4,
      "The Dead Channel": 8,
    }[title];
    if (
      target &&
      graphics !== "classic" &&
      !(await p.evaluate(() => navigator.maxTouchPoints))
    )
      await tapRelief(p, target);
    else if (
      title === "The Borrowed Tune" &&
      !(await p.evaluate(() => navigator.maxTouchPoints))
    )
      await p.keyboard.press("g");
    else await p.locator("#revuePlay").click();
  }
  await p.locator("#revueStage:visible").waitFor();
  assert.equal(await p.locator("#revueName").innerText(), title);
  const effect = p.locator("#revueWindow canvas.instrument[data-degree='4']");
  if (graphics === "classic") assert.equal(await effect.count(), 0);
  else {
    await effect.waitFor({ timeout: 60000 });
    assert.equal(
      await p.locator("#scene").getAttribute("data-deck-splats"),
      graphics,
    );
    if (photo && !(await p.evaluate(() => navigator.maxTouchPoints)))
      await p.screenshot({
        path: photo.replace(/\.jpg$/i, "-" + title.split(" ").at(-1) + ".jpg"),
        type: "jpeg",
        quality: 92,
      });
  }
}
async function stamps(p, n) {
  await p.waitForFunction(
    (n) => document.querySelector("#revueCount").textContent === n + "/4",
    n,
  );
}
async function tapOrgan(p) {
  // Find a patch of the actual painted pipes in the presented Doom frame.
  // Picking a visible sprite keeps the test independent of the camera angle.
  await p.evaluate(async () => {
    const path = new URL("art/revue/music.webp", location.href);
    const image = await createImageBitmap(await (await fetch(path)).blob());
    const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
    ctx.drawImage(image, 0, 0);
    const rgba = ctx.getImageData(0, 0, image.width, image.height).data;
    window.pipeColors = new Set(
      new Uint32Array(rgba.buffer).filter((c) => c >>> 24 === 255),
    );
    image.close();
  });
  const handle = await p.waitForFunction(
    () => {
      const c = document.querySelector("#scene"),
        box = c.getBoundingClientRect();
      const rgba = c
        .getContext("2d")
        .getImageData(0, 0, c.width, c.height).data;
      const pixels = new Uint32Array(rgba.buffer);
      for (let y = 8; y < c.height - 4; y += 3) {
        for (let x = 5; x < c.width - 4; x += 3) {
          const i = y * c.width + x;
          const colors = [
            i - 2,
            i,
            i + 2,
            i - 2 * c.width,
            i + 2 * c.width,
            i + c.width + 1,
            i - c.width - 1,
          ].map((at) => pixels[at]);
          if (
            new Set(colors).size < 4 ||
            !colors.every((color) => window.pipeColors.has(color))
          )
            continue;
          const px = box.left + ((x + 0.5) * box.width) / c.width,
            py = box.top + ((y + 0.5) * box.height) / c.height;
          if (document.elementFromPoint(px, py) === c) return [px, py];
        }
      }
      return false;
    },
    undefined,
    { timeout: 15000, polling: 300 },
  );
  const [x, y] = await handle.jsonValue();
  await handle.dispose();
  await p.mouse.click(x, y);
  await p.locator("#revueStage:visible").waitFor();
  assert.equal(await p.locator("#revueName").innerText(), "The Borrowed Tune");
}
async function solo(p) {
  // Arriving at the rail should not lock out other walking directions.
  await p.locator("#directory").click();
  await p
    .getByRole("button", { name: "Walk to Hold’em Keep", exact: true })
    .click();
  await p.locator('#scene[data-table-world="crown-keep"]').waitFor();
  await p.locator("#sit:visible").waitFor();
  await p.waitForFunction(() => !window.lastDeck.walking);
  assert(await p.locator("#revueCard").isEnabled());
  await walk(p, "The Borrowed Tune");
  await p.locator("#revueLeave").click();
  await p.waitForTimeout(700);
  if (graphics === "classic") await tapOrgan(p);
  else await tapRelief(p, 1);
  assert.equal(
    await p.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .some((e) => e.name.endsWith("/belle.webp")),
    ),
    false,
  );
  if (photo)
    await p.screenshot({
      path: photo.replace(/\.jpg$/i, "-calliope.jpg"),
      type: "jpeg",
      quality: 89,
    });
  // Separate the first performance from the replay. The device may
  // still be presenting the original tune while a screenshot is saved.
  await p.locator("#revueLine").filter({ hasText: "Your turn" }).waitFor();
  await p.evaluate(() => {
    window.heardKeys = [];
    new MutationObserver(() => {
      const text = document.querySelector("#revueLine").textContent;
      const match = /^The pianist plays (low|middle|high)\./.exec(text);
      if (match)
        window.heardKeys.push(["low", "middle", "high"].indexOf(match[1]) + 1);
    }).observe(document.querySelector("#revueLine"), { childList: true });
  });
  await p.getByRole("button", { name: "Hear again" }).click();
  await p.locator("#revueLine").filter({ hasText: "Your turn" }).waitFor();
  const pitches = await p.evaluate(() => window.heardKeys);
  assert.equal(pitches.length, 3);
  await p.keyboard.press(String((pitches[0] % 3) + 1));
  await p.locator("#revueLine").filter({ hasText: "Your turn" }).waitFor();
  await stamps(p, 0);
  for (const k of pitches) {
    if (graphics === "classic") await p.keyboard.press(String(k));
    else {
      const bounds = await p.locator("#revueScene").boundingBox();
      await p.mouse.click(
        bounds.x + (bounds.width * (69 + (k - 1) * 91)) / 320,
        bounds.y + (bounds.height * 89) / 108,
      );
    }
  }
  await stamps(p, 1);
  await p.keyboard.press("Escape");
  assert.equal(await p.locator("#voyage").isVisible(), true);
  await walk(p, "Ghost-Light Garden");
  for (let i = 0; i < 3; i++) {
    const key = p.locator("#revueKeys button").nth(i);
    await key.click();
  }
  await stamps(p, 2);
  await walk(p, "Wake the Paddlewheel");
  for (let i = 0; i < 2; i++) {
    await p.waitForFunction(
      () =>
        document.querySelector("#revueKeys button")?.dataset.ready === "true",
    );
    await p.keyboard.press("1");
    if (i === 0)
      await p
        .locator("#revueLine")
        .filter({ hasText: "One wheel awake" })
        .waitFor();
  }
  await stamps(p, 3);
  await walk(p, "The Dead Channel");
  for (let i = 0; i < 3; i++) {
    await p.waitForFunction((i) => {
      const text = document.querySelector("#revueLine").textContent;
      return (
        (i === 0 || text.includes(i + " bends passed")) &&
        text.includes("pilot calls")
      );
    }, i);
    const call = (await p.locator("#revueLine").innerText()).match(
      /pilot calls (port|middle|starboard)/,
    )[1];
    await p.keyboard.press(
      String(["port", "middle", "starboard"].indexOf(call) + 1),
    );
  }
  await stamps(p, 4);
  await p.reload();
  await p.locator("#scene[data-renderer]").waitFor({ timeout: 45000 });
  await p.locator("#pop:enabled").waitFor();
  await p.locator("#revueCard:enabled").waitFor();
  await stamps(p, 4);
  await walk(p, "The Belle of Yesterday");
  await p
    .locator("#revueLine")
    .filter({ hasText: "Every passenger at her rail" })
    .waitFor();
  await p.getByRole("button", { name: "Sound her whistle" }).click();
  await p
    .locator('#scene[data-ghost-packet="visible"]')
    .waitFor({ timeout: 30000 });
  if (graphics !== "classic") await standReady(p, 16);
  if (photo) await p.screenshot({ path: photo, type: "jpeg", quality: 89 });
  await p.locator("#revueLeave").click();
  if (photo) {
    // First face the packet at the gunwale, then step across the deck.
    if (graphics !== "classic") {
      await standReady(p, 16);
      await p.waitForTimeout(760);
      await p.screenshot({
        path: photo.replace(/\.jpg$/i, "-ship.jpg"),
        type: "jpeg",
        quality: 95,
      });
    }
    await p.keyboard.down("d");
    await p.waitForTimeout(180);
    await p.keyboard.up("d");
    await p.waitForTimeout(graphics === "classic" ? 250 : 1850);
    await p.locator('#scene[data-ghost-packet="visible"]').waitFor();
    await p.screenshot({
      path: photo.replace(/\.jpg$/i, "-rail.jpg"),
      type: "jpeg",
      quality: 89,
    });
  }
  await walk(p, "The Belle of Yesterday");
  await p.getByRole("button", { name: "Start a new playbill" }).click();
  await stamps(p, 0);
  console.log(
    "Solo melodies, three ghost lights, both engine strokes, three piloting bends, persistent stamps, the ghost packet and a new playbill passed.",
  );
}
async function duet(a, b) {
  await walk(a, "The Borrowed Tune");
  await a.locator("#revuePartner").click();
  await a
    .locator("#revueToast")
    .filter({ hasText: "Meet a passenger at The Orpheum" })
    .waitFor();
  await stamps(a, 0);
  await walk(b, "The Borrowed Tune");
  for (const p of [a, b])
    await p.waitForFunction(
      () => parseInt(document.querySelector("#guests").textContent) >= 2,
    );
  await a.locator("#revuePartner").click();
  await b
    .locator("#revueToast")
    .filter({ hasText: "calls for a duet" })
    .waitFor({ timeout: 12000 });
  await stamps(a, 0);
  await stamps(b, 0);
  await b.locator("#revuePartner").tap();
  for (const p of [a, b]) {
    await stamps(p, 1);
    await p.locator("#revueLine").filter({ hasText: "Duet signed" }).waitFor();
    assert.equal(await p.locator("#bank").innerText(), "100");
    await p.locator("#revueLeave").click();
    await p.locator("#revueCard").click();
    await p
      .locator("#revueRoutes button.stamped")
      .filter({ hasText: "♫ The Borrowed Tune" })
      .waitFor();
    await p.locator("#register .close").click();
  }
  await walk(a, "The Belle of Yesterday");
  await walk(b, "The Belle of Yesterday");
  for (const p of [a, b]) {
    await p
      .locator("#revueLine")
      .filter({ hasText: "Four stamps call your own sailing" })
      .waitFor();
    assert.equal(
      (await p.locator("#scene").getAttribute("data-ghost-packet")) ===
        "visible",
      false,
    );
  }
  await b.locator("#revuePartner").tap();
  await a
    .locator("#revueToast")
    .filter({ hasText: "calls for the Belle" })
    .waitFor();
  await a.locator("#revuePartner").click();
  for (const p of [a, b]) {
    await p.locator("#revueLine").filter({ hasText: "one minute" }).waitFor();
    await p
      .locator('#scene[data-ghost-packet="visible"]')
      .waitFor({ timeout: 30000 });
    if (graphics !== "classic") await standReady(p, 16);
    await stamps(p, 1);
    assert.equal(await p.locator("#bank").innerText(), "100");
  }
  console.log(
    "Two passengers signed a duet through two-way tips and both saw the summoned riverboat from the rail on " +
      base,
  );
}
try {
  if (mode !== "duet") {
    const ctx = await browser.newContext({
      viewport: photo
        ? { width: 1664, height: 1040 }
        : { width: 1000, height: 625 },
    });
    try {
      await solo(await board(ctx, "Lulu"));
    } finally {
      await ctx.close();
    }
  }
  if (mode !== "solo") {
    const ctx1 = await browser.newContext({
      viewport: { width: 800, height: 500 },
    });
    const ctx2 = await browser.newContext({
      viewport: { width: 390, height: 760 },
      isMobile: true,
      hasTouch: true,
    });
    try {
      let a = await board(ctx1, "Velma");
      const b = await board(ctx2, "Cleo");
      if (
        (await a.locator("#roomNo").innerText()) !==
        (await b.locator("#roomNo").innerText())
      ) {
        await a.close();
        a = await board(ctx1, "Velma");
      }
      await duet(a, b);
    } finally {
      await ctx1.close();
      await ctx2.close();
    }
  }
  assert.deepEqual(faults, []);
} finally {
  await browser.close();
}
