// Time STATE decoding through the browser's slot map and WAD projection.
// Usage: node research/scaling/passengers.mjs [--browser] [earlier-crowd.mjs]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodeDeck } from "../../web/deck.js";
import * as current from "../../web/doom/crowd.js";
import { trace, run } from "./passenger-trace.mjs";

// Use a new page per version so the JIT only sees one slot allocator.
// Intercept every request. No live server or network access is needed.
async function browserRun(earlier) {
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN,
    args: ["--disable-dev-shm-usage", "--disable-gpu", "--no-first-run"],
  });
  const site = "https://crowd.test";
  const headers = {
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp",
    "cache-control": "no-store",
  };
  const versions = earlier ? ["before", "now", "now", "before"] : ["now"];
  let reference;
  try {
    console.error("Chromium", browser.version());
    console.log("version,people,moving,replaced,ticks,stride,median_us,p95_us,placements,removals,checksum");
    for (const version of versions) {
      const page = await browser.newPage();
      try {
        await page.route("**/*", route => {
          const { origin, pathname } = new URL(route.request().url());
          if (origin !== site) return route.abort();
          if (pathname === "/") {
            return route.fulfill({ headers, contentType: "text/html", body: "<!doctype html>" });
          }
          if (!pathname.startsWith("/web/") && pathname !== "/research/scaling/passenger-trace.mjs") {
            return route.abort();
          }
          const file = new URL("../.." + pathname, import.meta.url);
          return route.fulfill({
            headers,
            path: version === "before" && pathname === "/web/doom/crowd.js" ? earlier : fileURLToPath(file),
            contentType: pathname.endsWith(".wad") ? "application/octet-stream" : "text/javascript",
          });
        });
        await page.goto(site + "/");
        const data = await page.evaluate(async () => {
          if (!crossOriginIsolated) throw Error("Need a high resolution timer");
          const { trace, run } = await import("/research/scaling/passenger-trace.mjs");
          const { decodeDeck } = await import("/web/deck.js");
          const crowd = await import("/web/doom/crowd.js");
          const deck = decodeDeck(await (await fetch("/web/maps/hellcasino.wad")).arrayBuffer());
          run(deck, crowd, 640, trace(640, 32, 0, 400));
          const rows = [];
          for (const params of [
            [7000, 0, 0, 400, 1], [7000, 700, 35, 480, 1], [7000, 7000, 0, 300, 1],
            [28000, 1800, 0, 300, 1], [28000, 1800, 42, 300, 1], [28000, 1800, 42, 300, 941],
          ]) {
            const frames = trace(...params);
            run(deck, crowd, params[0], frames.slice(0, 48));
            const { median, p95, checks } = run(deck, crowd, params[0], frames);
            rows.push({ params, median, p95, checks });
          }
          return rows;
        });
        const checks = data.map(row => row.checks);
        reference ??= checks;
        assert.deepEqual(checks, reference);
        for (const r of data) {
          console.log([version, ...r.params, r.median, r.p95, ...r.checks].join(","));
        }
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}
if (process.argv[2] === "--browser") {
  await browserRun(process.argv[3]);
} else {
  const bytes = readFileSync(new URL("../../web/maps/hellcasino.wad", import.meta.url));
  const deck = decodeDeck(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));

  const before = process.argv[2] && await import(pathToFileURL(process.argv[2]));
  const order = before ? [before, current, current, before] : [current];
  const warm = trace(640, 16, 4, 200);
  for (const version of order) run(deck, version, 640, warm);
  console.log("version,people,moving,replaced,ticks,median_us,p95_us,cpu_us,placements,removals,checksum");
  for (const params of [
    [7000, 0, 0, 360], [7000, 700, 35, 360], [7000, 7000, 0, 360],
    [28000, 1800, 0, 180], [28000, 1800, 42, 180],
  ]) {
    const frames = trace(...params);
    let expected;
    for (const version of order) {
      const { median, p95, cpu, checks } = run(deck, version, params[0], frames);
      expected ??= checks;
      assert.deepEqual(checks, expected);
      console.log([version === current ? "now" : "before", ...params, median, p95, cpu, ...checks].join(","));
    }
  }
}
