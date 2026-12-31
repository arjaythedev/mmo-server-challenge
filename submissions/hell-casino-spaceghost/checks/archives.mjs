// Verify the stock bridge's packed responses, fallback and module cache.
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { stat } from "node:fs/promises";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const base = new URL(process.argv[2]);
const browser = await chromium.launch({executablePath:process.env.CHROME_BIN, args:["--no-proxy-server"]});
const paths = ["/maps/hellcasino.wad", "/lantern/renderer.js"];
const {size} = await stat(new URL("../web/maps/hellcasino.wad", import.meta.url));
try {
  for (const mode of ["normal", "unavailable", "damaged", "restricted"]) {
    const page = await browser.newPage();
    page.setDefaultTimeout(120000);
    const hit = [];
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", req => {
      const path = new URL(req.url()).pathname;
      if (paths.includes(path.replace(/\.gz$/, ""))) hit.push(path);
    });
    const url = new URL("/test-boarding", base).href;
    const headers = mode === "restricted" ? {"Content-Security-Policy": "script-src 'self'"} : {};
    await page.route(url, route => route.fulfill({contentType:"text/html", headers,
      body:"<!doctype html><body>"}));
    if (mode === "unavailable" || mode === "damaged") {
      for (const file of paths) await page.route("**"+file+".gz", route => {
        if (mode === "unavailable") return route.fulfill({status:404, body:""});
        // A valid gzip stream with the wrong contents must not be used.
        return route.fulfill({body:gzipSync(file.endsWith(".js")
          ? "globalThis.wrongBundle = true;" : "not a WAD")});
      });
    }
    await page.goto(url);
    const result = await page.evaluate(async () => {
      const [map, lib, walls] = await Promise.all([
        import("/map.js"), import("/lantern/library.js"), import("/lantern/bulkheads.js"),
      ]);
      const scene = new lib.Scene();
      return {bytes:map.mapBytes.byteLength, valid: !!map.deck && scene.isScene &&
        !!lib.WebGPURenderer && !!lib.WebGLRenderer && !!lib.SplatMesh &&
        !!lib.GaussianSplatRenderer && !!walls.treads, wrong: !!globalThis.wrongBundle};
    });
    assert.deepEqual(result, {bytes:size,valid:true,wrong:false});
    for (const path of paths) {
      const fallback = mode === "unavailable" || mode === "damaged" ||
        (mode === "restricted" && path.endsWith(".js"));
      assert.equal(hit.filter(x => x === path + ".gz").length,1);
      assert.equal(hit.filter(x => x === path).length,Number(fallback));
    }
    assert.deepEqual(errors,[]);
    console.log(mode, hit.join(" "));
    await page.close();
  }
} finally {
  await browser.close();
}
