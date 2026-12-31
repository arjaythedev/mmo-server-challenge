// Exercise the browser's chart against the public map, then optionally
// board a fresh challenge server and walk a route through the stock bridge.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { platformStride } from "../web/coordinates.js";
import { boardwalk } from "../web/boardwalk.js";
import { watchBridge, untilFrame } from "./bridge.mjs";
import { boardPacket, graphicsArgs } from "./graphics.mjs";

const map = readFileSync(new URL("../terrain.txt", import.meta.url), "utf8");
const packed = readFileSync(new URL("../web/maps/quays.txt.gz", import.meta.url));
assert.equal(gunzipSync(packed).toString(), map);
const chart = boardwalk(map);
assert.throws(() => boardwalk(map.replace("free 3", "free 7")));
assert.throws(() => chart.path({ x: 0, y: 0 }, { x: 0, y: 0 }), /chart/);
const cartCells = [];
for (let i = 0; i < chart.floor.length; ++i)
  if (chart.floor[i] === "7") cartCells.push(i);
const cell = x => Math.min(399, Math.floor(x / 25));
const open = (x, y) => chart.floor[cell(y) * 400 + cell(x)] !== "4";
let steps = 0, landings = 0;
for (let j = 0; j < cartCells.length; j += 5) {
  const k = cartCells[j];
  const to = { x: (k % 400 + .5) * 25, y: (Math.floor(k / 400) + .5) * 25 };
  for (let n = 0; n < 8; ++n) {
    const i = j * 8 + n;
    const start = { x: (1013 * i) % 10001, y: 10000 - (779 * i) % 10001 };
    const path = chart.path(start, to);
    if (!open(start.x, start.y)) ++landings;
    let { x, y } = path[0];
    assert.ok(open(x, y));
    // Quantize the heading as the lobby does, allowing a five-unit
    // stride's rounding error at a turn.
    for (const goal of path.slice(1)) {
      const dx = goal.x - x, dy = goal.y - y;
      const distance = Math.hypot(dx, dy);
      if (distance <= 4) continue;
      const vx = Math.round(dx / distance * 127), vy = Math.round(dy / distance * 127);
      const length = Math.hypot(vx, vy);
      for (let i = 0; i < Math.round(distance / 5); ++i) {
        x = Math.fround(x + 5 * vx / length);
        y = Math.fround(y + 5 * vy / length);
        assert.ok(open(x, y), "The guide crossed a rail");
        ++steps;
      }
      assert.ok(Math.hypot(goal.x - x, goal.y - y) <= 4);
    }
    assert.ok(Math.hypot(to.x - x, to.y - y) <= 5);
  }
}
assert.ok(landings && steps > 100000);
console.log("Verified", steps, "public steps and", landings, "arrivals from above railings.");

// Corners, exact seams and sub-unit offsets. Model the server's float
// heading normalization and one complete MOVE after the confirmed stop.
let corrections = 0;
const f = Math.fround;
for (const x of [700, 2875, 9275]) for (const y of [2800, 9275]) {
  for (const u of [0, .001, 1.5, 12, 24.999]) for (const v of [0, .001, 1.5, 12, 24.999]) {
    const cart = {x: f(x + u), y: f(y + v)};
    const inside = (a, b) => a >= x && a < x + 25 && b >= y && b < y + 25;
    assert.equal(platformStride(cart, cart), undefined);
    for (const d of [.002, .5, 2.9, 4.998, 5]) for (let angle = 0; angle < 128; ++angle) {
      const p = {
        x: f(cart.x + d * Math.cos(angle * Math.PI / 64)),
        y: f(cart.y + d * Math.sin(angle * Math.PI / 64)),
      };
      if (inside(p.x, p.y) || Math.hypot(cart.x - p.x, cart.y - p.y) > 5) continue;
      const [dx, dy] = platformStride(p, cart).map(f);
      const len = f(Math.sqrt(f(f(dx * dx) + f(dy * dy))));
      const a = f(p.x + f(5 * f(dx / len))), b = f(p.y + f(5 * f(dy / len)));
      assert.ok(inside(a, b), "Guide missed the edge of the platform");
      assert.ok(Math.hypot(cart.x - a, cart.y - b) <= 5);
      ++corrections;
    }
  }
}
assert.ok(corrections > 10000);
console.log("Verified", corrections, "headings at platform edges.");

const [base, backend = "classic", picture] = process.argv.slice(2);
if (base) {
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN, args: graphicsArgs(backend), timeout: 90000,
  });
  try {
    const page = await browser.newPage({ viewport: {width: 1280, height: 880} });
    const errors = [], rejected = [], layers = [];
    page.on("pageerror", e => errors.push(e.message));
    let pass = false, layer, cart, self, distance, steps = 0, last, gaps = 0;
    watchBridge(page, {
      received(op, b) {
        if (op === 0xb3) pass = b[0] === 2;
        if (op === 0x86) cart = [b.readFloatLE(4), b.readFloatLE(8)];
        if (op === 0x88 && b[0] === 4) rejected.push(b[1]);
        if (op !== 0x87) return;
        const tick = b.readUInt32LE();
        if (last !== undefined && tick !== last + 1) ++gaps;
        last = tick;
        if (layer !== b[17]) layers.push(b[17]);
        layer = b[17];
        self = [b.readFloatLE(8), b.readFloatLE(12)];
        if (layer === 0) {
          if (!open(...self)) errors.push("Walked on a rail");
          ++steps;
        }
        if (cart) distance = Math.hypot(cart[0] - self[0], cart[1] - self[1]);
      },
    });
    await boardPacket(page, base);
    await untilFrame(() => pass && layer === 2 && cart);
    const register = page.locator("#directory");
    const button = page.locator("#quayRoute");
    await register.click();
    await page.locator("#quayBook summary").click();
    await page.waitForFunction(() => !document.querySelector("#quayRoute").disabled);
    const canvas = page.locator("#quays");
    const box = await canvas.boundingBox();
    assert.ok(box && box.width > 260 && Math.abs(box.width - box.height) < 1);
    for (const item of ["#quays", "#quayRoute"]) {
      const inside = await page.locator(item).evaluate(el => {
        const d = el.closest("dialog").getBoundingClientRect();
        const r = el.getBoundingClientRect();
        return r.top >= d.top && r.bottom <= d.bottom;
      });
      assert.ok(inside, item + " must be visible inside the register");
    }
    if (picture) await page.screenshot({ path: picture });
    console.log("Walking from", self, "to", cart, await page.locator("#quayRange").innerText());
    await button.click();
    await untilFrame(() => layer === 0);
    await page.keyboard.press("w");
    await untilFrame(() => layer === 2);
    await register.click();
    await button.click();
    await untilFrame(() => layer === 0);
    const start = last;
    const deadline = Date.now() + 180000;
    while (layer !== 2 && last - start < 3300 && Date.now() < deadline) await page.waitForTimeout(100);
    console.log({ layers, steps, distance, gaps, rejected, errors, self, cart });
    assert.ok(layer === 2 && steps > 100 && distance <= 5);
    assert.equal(chart.floor[cell(self[1]) * 400 + cell(self[0])], "7");
    await page.waitForFunction(() => !document.querySelector("#cashierPlatform").hidden);
    assert.deepEqual(layers.slice(-5), [2, 0, 2, 0, 2]);
    assert.deepEqual(rejected, []);
    assert.deepEqual(errors, []);
    assert.equal(gaps, 0);
  } finally {
    await browser.close();
  }
}
