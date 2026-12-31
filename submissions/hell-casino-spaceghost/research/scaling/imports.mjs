// Time the map and renderer module graphs on two stock bridges.
import assert from "node:assert/strict";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [raw, packed, suites="12/80/3,100/40/3"] = process.argv.slice(2);
if (!packed) throw Error("Supply the original and the packed bridge addresses");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, args:["--no-proxy-server"], timeout: 120000,
});
let mapSize;
try {
  for (const run of suites.split(",")) {
    const [mbps, latency, rounds] = run.split("/").map(Number);
    assert(mbps > 0 && latency >= 0 && Number.isInteger(rounds) && rounds > 0);
    const samples = [[],[]];
    for (const useGz of "0110".repeat(rounds)) {
      const site = [raw,packed][useGz];
      const page = await browser.newPage();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.setCacheDisabled", {cacheDisabled:true});
      const url = new URL("/test-loading", site).href;
      await page.route(url, route => route.fulfill({
        contentType:"text/html", body:"<!doctype html><title>Boarding</title>"}), {times:1});
      await page.goto(url);
      await cdp.send("Network.emulateNetworkConditions", {
        offline:false, latency, downloadThroughput:mbps*125000, uploadThroughput:mbps*125000,
      });
      const timings = await page.evaluate(async () => {
        performance.clearResourceTimings();
        const start = performance.now();
        const result = {};
        await Promise.all([
          import("/map.js").then(({mapBytes, deck}) => {
            result.wad = Math.round(performance.now()-start);
            result.mapBytes = mapBytes.byteLength;
            if (!deck || !result.mapBytes) throw Error("Missing map");
          }),
          import("/lantern/paint.js").then(({landing}) => {
            result.renderer = Math.round(performance.now()-start);
            if (!landing) throw Error("Missing renderer");
          }),
        ]);
        result.end = Math.round(performance.now()-start);
        const files = performance.getEntriesByType("resource")
          .filter(r => r.name.startsWith(location.origin+"/") && !r.name.endsWith("/favicon.ico"));
        result.body = files.reduce((sum,item) => sum+item.encodedBodySize,0);
        result.requests = files.map(r => [new URL(r.name).pathname,r.encodedBodySize,
          Math.round(r.startTime-start),Math.round(r.duration)]);
        return result;
      });
      mapSize ??= timings.mapBytes;
      assert.equal(timings.mapBytes, mapSize);
      const a = Number(useGz);
      timings.mbps = mbps;
      timings.latency = latency;
      timings.archive = !!a;
      console.log(JSON.stringify(timings));
      samples[a].push(timings.end);
      for (const name of ["/maps/hellcasino.wad","/lantern/renderer.js"]) {
        assert.equal(timings.requests.filter(([file]) => file === name).length,1-a);
        assert.equal(timings.requests.filter(([file]) => file === name+".gz").length,a);
      }
      await page.close();
    }
    const [plain, zipped] = samples.map(a => {
      a.sort((x,y)=>x-y);
      return (a[a.length/2-1]+a[a.length/2])/2;
    });
    console.log(JSON.stringify({mbps,latency,samples,plain,zipped,gain:100-100*zipped/plain}));
  }
} finally { await browser.close(); }
