// Submit a small continuous turn faster than the painter can finish at 4K.
// Measure completed frames and the age of their poses at observed completion.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { graphicsArgs } from "../../checks/graphics.mjs";
import { neighborhood, inView } from "../../web/lantern/stream.js";
import { sight } from "../../web/lantern/sight.js";

// The small turn stays inside one selection. Include every SH4 model
// in the boarding view, even when an artist rebakes a deck tile.
const start = neighborhood(0, -165, 870, sight(0, -165, 0)).filter(t => inView(t, 0, -165, 0));
const expected = start.reduce((n, t) => n + t.count, 0);
assert(expected > 0);
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, prior, repeats = "2"] = process.argv.slice(2);
assert(base && Number.isInteger(+repeats) && +repeats > 0);
// Make the comparison and the depth pass share one instance of Three.
const before = prior && (await readFile(prior, "utf8"))
  .replace('"./renderer.js"', '"./library.js"');
const versions = before ? ["before", "now"] : ["now"];

async function measure() {
  const { landing } = await import("/lantern/paint.js");
  const canvas = document.body.appendChild(document.createElement("canvas"));
  let lost = false;
  const view = await landing(canvas, false, () => { lost = true; });
  const now = () => performance.now();
  const wait = ms => new Promise(ok => setTimeout(ok, ms));
  const pose = (i, w) => [0, -165, 41, .015*Math.sin(i/31), w, w*5/8, 1];
  try {
    await view.select("promenade", pose(0,1280));
    const gl = canvas.getContext("webgl2");
    for (let j=0; !view.stats().complete; j++) {
      if (j>800 || lost) throw Error("Incomplete view");
      view.draw(...pose(0,1280));
      await wait(50);
    }
    const data = [];
    const pixel = new Uint8Array(4);
    for (const width of [1280,4096]) {
      // Warm the pipeline and drain earlier work before starting the clock.
      for (let i=0; i<6; i++) {
        view.draw(...pose(i,width));
        gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        await wait(28);
      }
      if (canvas.width !== width) throw Error("This check needs hardware WebGL2");
      const { splats, degree } = view.stats();
      const queue = [], delays = [];
      function collect() {
        while (queue.length) {
          const [sync,time] = queue[0];
          const state = gl.clientWaitSync(sync,0,0);
          if (state === gl.WAIT_FAILED) throw Error("Invalid WebGL fence");
          if (state === gl.TIMEOUT_EXPIRED) return;
          gl.deleteSync(sync);
          delays.push(now()-time);
          queue.shift();
        }
      }
      let peak = 0, poses = 0;
      const start = now();
      do {
        collect();
        const time = now();
        if (view.draw(...pose(++poses,width))) {
          queue.push([gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0), time]);
          gl.flush();
          peak = Math.max(peak, queue.length);
        }
        await wait(Math.max(0,10+time-now()));
      } while (now()-start < 2800);
      const end = now();
      while (queue.length) {
        if (now()-end>12000 || lost) throw Error("Failed to drain the queue");
        await wait(5);
        collect();
      }
      const done = now();
      if (gl.getError() !== gl.NO_ERROR || lost || !delays.length) throw Error("No completed view");
      delays.sort((a,b) => a-b);
      const percentile = p => +delays[Math.floor(delays.length*p)].toFixed(1);
      data.push({ width, splats, degree, poses, completed: delays.length, peak,
        perSecond: +(1000*delays.length/(done-start)).toFixed(1),
        p50: percentile(.50), p95: percentile(.95), drain: Math.round(done-end) });
    }
    return data;
  } finally {
    view.dispose();
  }
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, args: graphicsArgs("webgl2"),
});
try {
  for (let i=0; i<+repeats; i++) {
    for (const version of i%2 ? [...versions].reverse() : versions) {
      const page = await browser.newPage({ viewport: {width:1280,height:800} });
      const url = new URL("/frames", base);
      await page.route(url.href, r => r.fulfill({contentType:"text/html",body:"<!doctype html><body>"}));
      if (version === "before") await page.route(new URL("/lantern/paint.js", base).href,
        r => r.fulfill({contentType:"text/javascript", body:before}));
      await page.goto(url.href);
      const results = await page.evaluate(measure);
      for (const frame of results) {
        assert.equal(frame.degree, 4);
        assert.equal(frame.splats, expected);
        console.log(version, JSON.stringify(frame));
      }
      await page.close();
    }
  }
} finally {
  await browser.close();
}
