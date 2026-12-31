// node checks/waves.mjs http://localhost:8000/ webgpu 4096
// Compare an animated frame before and after the surrounding room is resolved.
// Use the actual canvas on both sides of the scissor boundary.
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, backend = "webgpu", size = "4096"] = process.argv.slice(2);
const width = Number(size);
assert([640, 1024, 2048, 4096].includes(width));
assert(["webgl2", "webgpu"].includes(backend));
const code = await readFile(new URL("../web/lantern/paint.js", import.meta.url), "utf8");
const hook = "        lens.outside(collected, moving);";
assert.equal(code.split(hook).length, 2);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, timeout: 120000, args: graphicsArgs(backend),
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(120000);
  await page.route("**/lantern/wave-control.js", route => route.fulfill({
    contentType: "text/javascript",
    body: code.replace(hook, "        window.beforeResolve(collected, moving);\n" + hook),
  }));
  const url = new URL("waves", base).href;
  await page.route(url, route => route.fulfill({
    contentType: "text/html", body: "<canvas></canvas>",
  }));
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.text().startsWith("waves ")) console.log(message.text());
  });
  await page.goto(url);
  const rows = await page.evaluate(async ({ width, backend }) => {
    const { landing } = await import("/lantern/wave-control.js");
    const canvas = document.querySelector("canvas");
    let lost = false;
    const view = await landing(canvas, backend === "webgpu", () => { lost = true; }, { reflect: () => {} });
    if (view.backend !== backend) throw Error("Wrong backend");
    const height = width * 5 / 8;
    const ctx = new OffscreenCanvas(width,height).getContext("2d", { willReadFrequently: true });
    function image() {
      if (canvas.width !== width || canvas.height !== height) throw Error("Unexpected size");
      ctx.clearRect(0,0,width,height);
      ctx.drawImage(canvas,0,0);
      return new Uint32Array(ctx.getImageData(0,0,width,height).data.buffer);
    }
    let before, outside, probe;
    window.beforeResolve = (samples, region) => {
      if (samples !== 16 || !probe) return;
      before = image();
      outside = new Uint8Array(width*height);
      region.outside((x,y,w,h) => {
        for (let j = y; j < y+h; ++j) outside.fill(1,j*width+x,j*width+x+w);
      });
    };
    const rows = [];
    try {
      for (const [place, x, y, z, yaw, subject] of [
        ["lantern",2,3870,81,.15],
        ["promenade",1664,3036,41,1.40,{ kind:"boat" }],
        ["promenade",0,-165,41,0,{ kind:"music", x:0, y:-42, h:0, face:180 }],
        ["promenade",0,-165,41,0,{ kind:"lights", x:0, y:-42, h:0, face:180 }],
        ["promenade",0,-165,41,0,{ kind:"engine", x:0, y:-42, h:0, face:180 }],
        ["promenade",0,-165,41,0,{ kind:"river", x:0, y:-42, h:0, face:180 }],
        ["crown-keep",-32,-120,41,Math.PI],
      ]) {
        const pose = [x,y,z,yaw,width,height,width===4096 ? 1 : .5,0,undefined,0,undefined,
          subject && [subject]];
        await view.select(place, pose);
        const start = performance.now();
        let count = 0, first, reference;
        do {
          await new Promise(resolve => requestAnimationFrame(resolve));
          if (lost || performance.now()-start>120000) throw Error("Stalled at " + [place,subject?.kind,count]);
          pose[9] += .05;
          before = null;
          probe = !count || count === 12;
          if (!view.draw(...pose)) continue;
          const state = view.stats();
          if (!state.complete || (subject && !state.stands) || state.samples !== 16) continue;
          if (probe) {
            if (!before) throw Error("Did not isolate the moving model");
            const present = image();
            let restored = 0, coverage = 0, moving = 0, drift = 0, leaked = 0;
            for (let i = 0; i < outside.length; ++i) {
              if (outside[i]) {
                ++coverage;
                if (before[i] !== present[i]) ++restored;
                if (first && first[i] !== present[i]) ++drift;
                if (reference && reference[i] !== before[i]) ++leaked;
              } else {
                if (before[i] !== present[i]) throw Error("A moving pixel was overwritten");
                if (first && first[i] !== present[i]) ++moving;
              }
            }
            const size = Math.round(coverage*1000/outside.length)/10;
            console.log("waves", backend, width, subject?.kind || place, count, size, restored, moving, drift, leaked);
            if (drift || leaked) throw Error("Movement outside the scissor bounds");
            if (restored < 100 || coverage < outside.length*.25)
              throw Error("Empty surroundings");
            if (first && !moving) throw Error("Animation stopped");
            reference = before;
            first = present;
          }
          ++count;
        } while (count <= 12);
        rows.push(count);
        pose[3] += .05;
        while (!view.draw(...pose)) {
          if (lost || performance.now()-start>120000) throw Error("Motion stalled");
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        if (view.stats().samples !== 1) throw Error("Old view still visible");
        view.park();
      }
    } finally { view.dispose(); }
    return rows;
  }, {width, backend});
  assert.deepEqual(errors, []);
  assert.deepEqual(rows,[13,13,13,13,13,13,13]);
} finally {
  await browser.close();
}
