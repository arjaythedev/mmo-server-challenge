// Two distinct browser guests use the shipped controls and walk through the actual native portals.
import assert from "node:assert/strict";
import { meet } from "./crew.mjs";
import { boardPacket, graphicsArgs } from "./graphics.mjs";
import { mkdir } from "node:fs/promises";
import { canStand, wallDepth } from "../web/arena/district.js";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, photos] = process.argv.slice(2);
if (photos) await mkdir(photos, { recursive: true });
const graphics = process.env.RING_GRAPHICS || "webgl2";
assert(["webgl2", "webgpu"].includes(graphics));
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: [
    ...graphicsArgs(graphics),
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
  ],
});
const errors = [],
  room = process.env.QUAY_ROOM || "salon-" + Math.floor(1000000 + Math.random() * 9000000);
let serial = 0,
  movie = 0;
async function motion(page, label, n) {
  if (!photos || !process.env.QUAY_REEL) return;
  const out = photos + "/reel";
  await mkdir(out, { recursive: true });
  for (let i = 0; i < n; i++) {
    await page.screenshot({
      path: out + "/" + String(++movie).padStart(4, "0") + "-" + label + ".jpg",
      quality: 84,
      type: "jpeg",
    });
    await sleep(90);
  }
}
async function photo(page, name) {
  if (photos)
    await page.screenshot({
      path: photos + "/" + String(++serial).padStart(2, "0") + "-" + name + ".jpg",
      type: "jpeg",
      quality: 86,
    });
}
function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}
async function until(fn, ms = 25000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw Error("Timed out waiting for " + fn);
    await sleep(55);
  }
}
async function guest(name) {
  const p = await browser.newPage({ viewport: { width: 960, height: 600 } }),
    guest = { p, states: 0, decks: 0 };
  p.on("request", r => { if (r.url().endsWith("/cards.wad")) guest.decks++; });
  p.setDefaultTimeout(35000);
  await p.addInitScript(() => {
    document.addEventListener("world:floor", ({detail}) => { window.walking = detail.guided; });
  });
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("websocket", (ws) => {
    if (new URL(ws.url()).pathname !== "/ws") return;
    for (const event of ["framereceived", "framesent"]) {
      let rest = Buffer.alloc(0);
      ws.on(event, ({ payload }) => {
        rest = Buffer.concat([rest, Buffer.from(payload)]);
        while (rest.length >= 3) {
          const size = rest.readUInt16LE(0) + 2;
          if (rest.length < size) return;
          const op = rest[2],
            b = rest.subarray(3, size);
          if (op === 0xad && b.length >= 60) {
            guest.states++;
            guest.state = {
              site: b[9],
              phase: b[8],
              result: b[11],
              token: b.readUInt32LE(),
              x: b.readInt16LE(20),
              y: b.readInt16LE(22),
              hp: b[12],
              cash: b[50],
              rival: b[52],
              caches: b[49],
              mobs: b[59],
              kills: b[58],
              earned: b[51],
              crew: Array.from({ length: b[59] }, (_, i) => [
                b.readInt16LE(62 + i * 8),
                b.readInt16LE(64 + i * 8),
              ]),
            };
          }
          if (op === 0xac && b[0] === 1) guest.angle = (b.readUInt16LE(9) * Math.PI) / 32768;
          rest = rest.subarray(size);
        }
      });
    }
  });
  const url = new URL(base);
  url.searchParams.set("name", name);
  url.searchParams.set("room", room);
  url.searchParams.set("renderer", process.env.QUAY_RENDERER || "classic");
  await boardPacket(p, url.href);
  await p.waitForFunction(
    () => document.querySelector("#bank").textContent === "100" && !document.querySelector("#pop").disabled,
  );
  return guest;
}
async function portal(g, key, site, host) {
  if (host) {
    await meet(g.p, ...host);
    await g.p.locator("#crewSign").click();
    assert.equal(await g.p.locator("#crewBerth").textContent(), host[0]);
    await g.p.locator("#crewAsk").click();
    assert.equal(await g.p.locator("#crewCard").textContent(),
      "Walk to " + (key === "extraction" ? "Bonded Freight" : "Dead Letter Quay"));
    await g.p.locator("#crewCard").click();
  } else {
    await g.p.locator("#dukeShortcut").click();
    await g.p.locator('#dukeRoutes button[data-duke="' + key + '"]').click();
  }
  await g.p
    .locator(
      "#scene[data-renderer='jfbuild-software'][data-ring-key='" +
        (site === 2 ? "bonded-freight" : "dead-letter-quay") +
        "']",
    )
    .waitFor({ timeout: 55000 });
  await until(() => g.state?.site === site && g.state.phase === 2);
}
function route(layout, from, to) {
  const [xmin, ymin, xmax, ymax] = layout.BOUNDS[0],
    w = (xmax - xmin) / 32,
    h = (ymax - ymin) / 32;
  const cell = ([x, y]) => Math.floor((x - xmin) / 32) + w * Math.floor((y - ymin) / 32);
  const center = (n) => [xmin + 16 + (n % w) * 32, ymin + 16 + Math.floor(n / w) * 32];
  const start = cell(from),
    end = cell(to),
    prev = new Map([[start, null]]),
    queue = [start];
  for (let i = 0; i < queue.length && !prev.has(end); i++) {
    const n = queue[i];
    for (const k of [n - w, n + w, n - 1, n + 1]) {
      if (
        k < 0 ||
        k >= w * h ||
        Math.abs((k % w) - (n % w)) > 1 ||
        prev.has(k) ||
        !canStand(layout, ...center(k))
      )
        continue;
      prev.set(k, n);
      queue.push(k);
    }
  }
  assert(prev.has(end), "reachable landmark");
  const points = [to];
  for (let at = end; at !== start; at = prev.get(at)) points.push(center(at));
  return points.reverse();
}
async function walk(g, layout, to, done) {
  const p = g.p,
    keyNames = ["w", "d", "s", "a"];
  const end = Date.now() + 35000;
  const held = new Set();
  try {
    while (!done()) {
      if (Date.now() > end) throw Error("Landmark route stopped at " + JSON.stringify(g.state));
      const { x, y } = g.state;
      const path = route(layout, [x, y], to);
      let next = path[0];
      for (const at of path) {
        const dx = at[0] - x,
          dy = at[1] - y;
        const reach = Math.hypot(dx, dy),
          nx = (dy / Math.max(1, reach)) * 13,
          ny = (-dx / Math.max(1, reach)) * 13;
        if (wallDepth(layout, x + nx, y + ny, dx, dy) <= 1 || wallDepth(layout, x - nx, y - ny, dx, dy) <= 1)
          break;
        next = at;
      }
      const aim = Math.atan2(next[0] - x, next[1] - y) - (g.angle ?? 0);
      const sector = (Math.round(aim / (Math.PI / 4)) + 16) % 8,
        keys = new Set([keyNames[Math.floor(sector / 2)], keyNames[Math.ceil(sector / 2) % 4]]);
      for (const k of held)
        if (!keys.has(k)) {
          await p.keyboard.up(k);
          held.delete(k);
        }
      for (const k of keys)
        if (!held.has(k)) {
          await p.keyboard.down(k);
          held.add(k);
        }
      await sleep(115);
    }
  } finally {
    for (const k of held) await p.keyboard.up(k);
  }
}
async function earnBounty(g, layout) {
  const p = g.p;
  await p.keyboard.press("]");
  await p.keyboard.press("]");
  let turn;
  await p.keyboard.down("f");
  try {
    const deadline = Date.now() + 45000;
    while (g.state.phase === 2 && !g.state.earned && Date.now() < deadline) {
      const { x, y, crew } = g.state;
      const nearby = crew
        .filter(([xx, yy]) => wallDepth(layout, x, y, xx - x, yy - y) > 1)
        .sort((a, b) => Math.hypot(a[0] - x, a[1] - y) - Math.hypot(b[0] - x, b[1] - y))[0];
      const offset = nearby ? Math.atan2(nearby[0] - x, nearby[1] - y) - (g.angle || 0) : 0;
      const delta = Math.atan2(Math.sin(offset), Math.cos(offset));
      const key = Math.abs(delta) < 0.12 ? null : delta < 0 ? "q" : "x";
      if (key !== turn) {
        if (turn) await p.keyboard.up(turn);
        if (key) await p.keyboard.down(key);
        turn = key;
      }
      await sleep(65);
    }
  } finally {
    if (turn) await p.keyboard.up(turn);
    await p.keyboard.up("f");
  }
  assert(g.state.earned > 0, "A hunter can earn a real wallet credit before being overrun.");
}
async function sit(g, game, title) {
  const p = g.p;
  await p.locator("#directory").click();
  if (!(await p.locator("#parlorRoutes").evaluate((d) => d.open)))
    await p.locator("#parlorRoutes summary").click();
  await p
    .locator('#parlorRoutes button[data-game="' + game + '"]')
    .first()
    .click();
  await p.waitForFunction(
    (t) => {
      const s = document.querySelector("#parlorSign");
      return !window.walking && !s.hidden && s.textContent.startsWith(t);
    },
    title,
    { timeout: 45000 },
  );
  await p.locator("#parlorSign").waitFor();
  await p.keyboard.press("e");
  await p.locator("#parlorSeat[open]").waitFor();
}
try {
  const [a, b] = await Promise.all([guest("Ramona"), guest("Felix")]);
  await sit(a, "war", "High Card");
  await a.p.locator("#parlorStake").selectOption("5");
  for (let tries = 0; tries < 18; tries++) {
    const before = +(await a.p.locator("#bank").textContent());
    await a.p.locator("#parlorPlay").click();
    await a.p.waitForFunction(() => document.querySelector("#parlorPlay").disabled === false);
    const line = await a.p.locator("#parlorResult").textContent();
    const gross = Number(/(\d+) chips returned/.exec(line)?.[1] || 0);
    assert.equal(+(await a.p.locator("#bank").textContent()), before - 5 + gross);
    if (gross > 5) {
      await a.p.locator("#parlorCapture").filter({hasText: /^Captured /}).waitFor();
      break;
    }
  }
  assert.match(await a.p.locator("#parlorCapture").textContent(), /Captured/);
  await photo(a.p, "high-card");
  await motion(a.p, "hand", 5);
  await a.p.getByRole("button", { name: "Stand up from the parlor" }).click();
  await a.p.locator("#directory").click();
  await a.p.locator("#cardCase summary").click();
  await a.p.locator("#caseCollection [aria-pressed=true]").waitFor();
  if (process.env.QUAY_RENDERER === "splat") {
    const portrait = a.p.locator("#casePortrait");
    await portrait.scrollIntoViewIfNeeded();
    await portrait.locator("canvas[data-degree='4']").waitFor({timeout:60000});
    const card = await portrait.locator("figcaption strong").textContent();
    assert((await a.p.locator("#caseEquipment").textContent()).includes(card));
    await portrait.locator(".cardTurn").click();
    await portrait.locator("button[aria-pressed=true]").waitFor();
    await portrait.locator(".cardTurn").click();
    await portrait.locator("button[aria-pressed=false]").waitFor();
    await portrait.getByRole("button", {name:"Enlarge"}).click();
    await photo(a.p, "enlarged-card");
    await a.p.keyboard.press("Escape");
    await portrait.locator(".mount canvas").waitFor();
    assert.equal(a.decks, 1, "One deck shared by High Card and the case");
  }
  await photo(a.p, "card-case");
  const equipped = await a.p.locator("#caseEquipment").textContent();
  await a.p.locator("#register").evaluate((d) => d.close());
  console.log("A five-chip hand captured and equipped a server-dealt card.");
  const layout = await a.p.evaluate(async () => (await import("/layout.js")).deck.basin);
  await Promise.all([portal(a, "extraction", 2), portal(b, "extraction", 2, ["The Orpheum", "Odette"])]);
  await until(() => a.state.rival && b.state.rival);
  assert.equal(a.state.token, b.state.token);
  assert(Math.hypot(a.state.x - b.state.x, a.state.y - b.state.y) > 500);
  const before = +(await a.p.locator("#bank").textContent());
  if (process.env.QUAY_RENDERER === "splat") await a.p.locator(`#scene[data-ring-splats=${graphics}]`).waitFor();
  await photo(a.p, "freight-landing");
  const target = layout.CACHE.reduce((u, v) =>
    Math.hypot(a.state.x - u[0], a.state.y - u[1]) < Math.hypot(a.state.x - v[0], a.state.y - v[1]) ? u : v,
  );
  await Promise.all([walk(a, layout, target, () => a.state.cash > 0), motion(a.p, "freight", 17)]);
  await photo(a.p, "salvage");
  await walk(a, layout, layout.EXIT[0], () => a.state.phase === 3);
  assert.equal(a.state.result, 7);
  await a.p.waitForFunction((n) => +document.querySelector("#bank").textContent === n, before + a.state.cash);
  assert.equal(b.state.phase, 2);
  await b.p.locator("#ringBreak").click();
  await b.p.locator("#ringLeave").click();
  await b.p.locator("#ringHud").waitFor({ state: "hidden" });
  await sit(b, "roulette", "Single-zero roulette");
  const quiet = b.states;
  await b.p.locator("#parlorPlay").click();
  await motion(b.p, "wheel", 6);
  await b.p.waitForTimeout(850);
  await photo(b.p, "roulette");
  console.log("Two players landed apart in one extraction instance and a load reached the lift.");
  const huntingRack = +(await a.p.locator("#bank").textContent());
  await portal(a, "hunt", 3, ["Silver Service", "Augustin"]);
  await until(() => a.state.mobs >= 1);
  if (process.env.QUAY_RENDERER === "splat") await a.p.locator(`#scene[data-ring-splats=${graphics}]`).waitFor();
  await motion(a.p, "approach", 8);
  await a.p.keyboard.down("f");
  await Promise.all([sleep(1600), motion(a.p, "hunt", 12)]);
  await a.p.keyboard.up("f");
  await photo(a.p, "hunt");
  await earnBounty(a, layout);
  await until(() => a.state.phase === 3, 65000);
  assert.equal(a.state.result, 9);
  assert.equal(+(await a.p.locator("#bank").textContent()), huntingRack + a.state.earned);
  assert.equal(b.states, quiet);
  await a.p.reload();
  await a.p.waitForFunction(
    (text) => document.querySelector("#caseEquipment").textContent === text,
    equipped,
    { timeout: 35000 },
  );
  assert.deepEqual(errors, []);
  console.log(
    "Overrun preserved " +
      a.state.earned +
      " earned hunt coin(s). The seated guest received no hunt frames. The equipped card returned after reconnect.",
  );
} finally {
  await browser.close();
}
