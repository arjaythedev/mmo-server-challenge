// Compare only the loader modules. Keep the scene, renderer, view and
// hardware identical, and give each new page a fresh URL for every file.
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { graphicsArgs } from "../../checks/graphics.mjs";
import { neighborhood, inView } from "../../web/lantern/stream.js";
import { sight } from "../../web/lantern/sight.js";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [mode, delay = "130", repeats = "4", prior] = process.argv.slice(2);
assert(["webgpu", "webgl2"].includes(mode), "Choose webgpu or webgl2 on hardware");
assert(Number.isInteger(+delay) && +delay >= 0 && Number.isInteger(+repeats) && +repeats > 0);

const origin = new URL("../../web/lantern/", import.meta.url);
const visible = neighborhood(0, -165, 870, sight(0, -165, 0)).filter(t => inView(t, 0, -165, 0));
const files = visible.map(t => "deck/" + t.key + ".spz").sort();
const total = visible.reduce((n, t) => n + t.count, 0);
const versions = prior ? ["before", "now"] : ["now"];
const scripts = ["paint.js", "stream.js", "worker.js"];
const samples = [];
let sample;
const server = http.createServer(async (req, res) => {
  if (req.url === "/") {
    res.setHeader("Content-Type", "text/html");
    return res.end("<!doctype html><title>Boarding</title><body>");
  }
  const match = req.url.match(/^\/(\d+)\/(gzip\.js|vendor\/wad-parser\.js|lantern\/(?:[\w-]+\.js|renderer\.js\.gz|deck\/-?\d+_-?\d+\.spz))$/);
  if (!match || +match[1] !== samples.length) return res.writeHead(404).end();
  const file = match[2].replace(/^lantern\//, ""), js = file.endsWith(".js");
  if (file.endsWith(".spz")) sample.tiles.push(file);
  if (file === "renderer.js" || file === "renderer.js.gz") sample.renderers.push(file);
  const old = sample.version === "before" && scripts.includes(file);
  try {
    const path = old ? resolve(prior, file) : new URL("../" + match[2], origin);
    let body = await readFile(path);
    // Reproduce the original scheduling experiment with the same raw
    // renderer on both sides. A standalone run uses the shipping loader.
    if (prior && js && file !== "renderer.js") {
      body = Buffer.from(body.toString().replaceAll('"./library.js"', '"./renderer.js"'));
    }
    if (old && file === "worker.js" && body.includes("painted: true,")) {
      // 968410e acknowledged a request as "painted" even for a static
      // camera. Adapt that reply to the current view.js message format.
      body = Buffer.from(body.toString()
        .replace("view.draw(...data.pose);", "const rendered = view.draw(...data.pose);")
        .replace("painted: true,", "rendered,"));
    }
    setTimeout(() => {
      if (res.destroyed) return;
      res.writeHead(200, {
        "Cache-Control": "no-store", "Content-Length": body.length,
        "Content-Type": js ? "text/javascript" : "application/octet-stream",
      });
      res.end(body);
    }, +delay);
  } catch {
    res.writeHead(404).end();
  }
});

async function measure({ prefix, total }) {
  const { openLantern } = await import(prefix + "/lantern/view.js");
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  let lost = false;
  const view = await openLantern(() => { lost = true; }, "promenade");
  try {
    const first = elapsed();
    const stats = view.canvas.dataset;
    const initial = Number(stats.splats);
    document.body.append(view.canvas);
    let half;
    while (Number(stats.splats) < total) {
      if (lost || elapsed() > 120000) throw Error("Incomplete boarding view");
      if (2 * Number(stats.splats) >= total) half ??= elapsed();
      view.draw(0, -165, 41, 0, 960, 600, 1);
      await new Promise(requestAnimationFrame);
    }
    const full = elapsed();
    if (lost || stats.degree !== "4" || stats.ready !== "true" || Number(stats.splats) !== total)
      throw Error("Incomplete lighting");
    return { backend: view.backend, first, initial, half: half ?? full, full };
  } finally {
    view.dispose();
  }
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, args: graphicsArgs(mode), timeout: 120000,
});
try {
  await new Promise(ok => server.listen(0, "127.0.0.1", ok));
  const url = "http://127.0.0.1:" + server.address().port;
  // Alternate order within a browser. The driver may cache compiled shaders.
  for (let i = 0; i < +repeats; ++i) {
    for (const version of i % 2 ? [...versions].reverse() : versions) {
      sample = { version, tiles: [], renderers: [] };
      const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
      page.on("response", res => {
        if (!res.ok()) console.warn("Boarding request failed", res.status(), res.url());
      });
      await page.goto(url, { timeout: 90000 });
      const data = await page.evaluate(measure, { prefix: "/" + samples.length, total });
      assert.equal(data.backend, mode);
      assert.deepEqual(sample.tiles.sort(), files);
      assert.deepEqual(sample.renderers, [prior ? "renderer.js" : "renderer.js.gz"]);
      console.log(version, JSON.stringify(data));
      samples.push({ version, ...data });
      await page.close();
    }
  }
} finally {
  server.close();
  server.closeAllConnections();
  await browser.close();
}

for (const version of versions) {
  const group = samples.filter(s => s.version === version);
  const median = key => {
    const ns = group.map(s => s[key]).sort((a, b) => a - b);
    return (ns[Math.floor((ns.length - 1) / 2)] + ns[Math.floor(ns.length / 2)]) / 2;
  };
  console.log(mode, delay, version, "medians", JSON.stringify({
    first: median("first"), initial: median("initial"), half: median("half"), full: median("full"),
  }));
}
