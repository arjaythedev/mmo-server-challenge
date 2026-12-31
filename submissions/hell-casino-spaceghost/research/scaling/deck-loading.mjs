// Estimate which parts of a cold view appear first, independently of network timing.
// Draw both loading orders with the same camera, lit SPZ meshes and WebGPU renderer.
import { stat } from "node:fs/promises";
import { graphicsArgs } from "../../checks/graphics.mjs";
import { tiles } from "../../web/lantern/tiles.js";
import { parlors } from "../../web/lantern/fittings.js";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const base = process.argv[2] || "http://127.0.0.1:8080";
const bytes = {};
const names = tiles.map(([x, y]) => x + "_" + y);
for (const [, , fittings] of parlors) {
  for (const [key] of fittings) names.push(key);
}
for (const name of names) {
  const file = new URL("../../web/lantern/deck/" + name + ".spz", import.meta.url);
  bytes[name] = (await stat(file)).size;
}
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  args: graphicsArgs("webgpu"),
});
try {
  const page = await browser.newPage();
  page.on("pageerror", e => console.error(e.message));
  const start = new URL("/screening", base).href;
  await page.route(start, route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  // Hold a reference to the real meshes for this page only. Both imports of
  // the underlying module have the same URL. No production debug interface.
  await page.route(new URL("/lantern/stream.js", base).href, route => route.fulfill({
    contentType: "application/javascript",
    body: `import { promenade as create } from "./stream.js?study";
      export function promenade(scene, makeMesh, ...args) {
        // Several cabinets and their floor can occupy one 640-unit tile.
        // Use the archive key for both the mesh and its byte budget.
        const keys = window.floorKeys = new WeakMap();
        return window.floorView = create(scene, (name, bytes) => {
          const mesh = makeMesh(name, bytes);
          keys.set(mesh, name.slice("deck/".length));
          return mesh;
        }, ...args);
      }`,
  }));
  await page.goto(start);
  const result = await page.evaluate(async bytes => {
    const [{ landing }, { bay, aisles, bottom }, { sight }, { neighborhood, inView },
      { default: createDoom }, { resources }, { mapBytes }] = await Promise.all([
      import("/lantern/paint.js"), import("/lantern/tiles.js"), import("/lantern/sight.js"),
      import("/lantern/stream.js?study"), import("/doom/engine.js"),
      import("/doom/resources.js"), import("/map.js"),
    ]);
    const doom = await createDoom();
    doom.FS.writeFile("/doom2.wad", new Uint8Array(await resources(mapBytes)));
    doom._casino_boot();
    if (!doom._casino_tick()) throw Error("No MAP01");
    const canvas = document.createElement("canvas");
    document.body.append(canvas);
    const view = await landing(canvas, true, () => { throw Error("Lost device"); }, { capture: true });
    if (view.backend !== "webgpu") throw Error("This comparison requires WebGPU");
    const w = 1024, h = 640;
    const ctx = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
    const wait = () => new Promise(ok => setTimeout(ok, 24));
    await view.select("promenade", [0, -165, 41, 0, w, h, 1]);
    const cells = [];
    for (const [y, row] of aisles.entries()) {
      for (let i = 0; i < row.length; i += 2) {
        for (let x = row[i]; x < row[i+1]; ++x)
          cells.push([(x + .5) * bay, (y + bottom + .5) * bay]);
      }
    }
    let seed;
    function random() {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    }
    function error(ref, pixels) {
      let total = 0;
      for (let i = 0; i < ref.length; ++i) total += Math.abs(ref[i] - pixels[i]);
      return total / ref.length;
    }
    const order = Object.keys(bytes);
    const scores = {};
    async function measure(x, y, yaw) {
      const eye = doom._casino_pose(x, y, 90 - yaw * 180 / Math.PI);
      const pose = [x, y, eye, yaw, w, h, 1];
      for (let i = 0; ; ++i) {
        view.draw(...pose);
        await wait();
        if (view.stats().complete) break;
        if (i >= 400) throw Error("Could not load the whole view");
      }
      if (canvas.width !== w || canvas.height !== h) throw Error("Unexpected rendering resolution");
      const current = neighborhood(x, y, 870, sight(x, Math.min(y, 3743), yaw))
        .filter(tile => inView(tile, x, y, yaw));
      // Distance ties used to follow the order of the tile manifest.
      const old = [...current].sort((a, b) => a.distance - b.distance ||
        order.indexOf(a.key) - order.indexOf(b.key));
      const meshes = new Map(window.floorView.meshes().map(m =>
        [window.floorKeys.get(m), m]));
      if (!current.length || meshes.size !== current.length ||
          current.some(t => !bytes[t.key] || meshes.get(t.key)?.numSplats !== t.count))
        throw Error("Deck model selection mismatch at " + [x, y, yaw]);
      async function image(keys) {
        for (const [key, mesh] of meshes) mesh.visible = keys.includes(key);
        view.draw(...pose);
        await wait();
        view.draw(...pose);
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(canvas, 0, 0);
        const p = ctx.getImageData(0, 0, w, h).data;
        for (let i = 0; i < p.length; i += 4)
          for (let c = 0; c < 3; ++c) p[i+c] *= p[i+3] / 255;
        return p;
      }
      const all = current.map(t => t.key);
      const ref = await image(all);
      if (!ref.some(v => v)) throw Error("Blank reference");
      const cache = new Map([[all.slice().sort().join(), 0]]);
      const remaining = all.slice(1).reduce((s, k) => s + bytes[k], 0);
      for (const budget of [3, 5, .25, .5, .75]) {
        if (budget >= all.length || !remaining) continue;
        const name = budget < 1 ? (100 * budget) + "% of remaining bytes" : budget + " models";
        const pair = [];
        for (const list of [old, current]) {
          const keys = [list[0].key];
          let left = remaining * budget;
          for (const { key } of list.slice(1)) {
            if (budget < 1 ? bytes[key] > left : keys.length >= budget) break;
            keys.push(key);
            left -= bytes[key];
          }
          const tag = keys.sort().join();
          if (!cache.has(tag)) cache.set(tag, error(ref, await image(keys)));
          pair.push(cache.get(tag));
        }
        (scores[name] ??= []).push(pair);
      }
      if (error(ref, await image(all)) > .01) throw Error("Unstable reference");
    }
    for (const [initial, count] of [[1597, 64], [2767091, 96]]) {
      seed = initial;
      for (let i = 0; i < count; ++i)
        await measure(...cells[Math.floor(random() * cells.length)], 2 * Math.PI * random());
    }
    view.dispose();
    return scores;
  }, bytes);
  for (const [budget, pairs] of Object.entries(result)) {
    const avg = i => pairs.reduce((s, p) => s+p[i], 0) / pairs.length;
    const wins = pairs.filter(([a, b]) => b < a).length;
    const losses = pairs.filter(([a, b]) => a < b).length;
    console.log(budget, pairs.length, "views, mean absolute error in premultiplied RGBA",
      avg(0).toFixed(3), "->", avg(1).toFixed(3), "improved", wins, "regressed", losses);
  }
} finally {
  await browser.close();
}
