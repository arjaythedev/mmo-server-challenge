// Exercise the actual material shader at a wall 32 units from the camera.
// Hold one fine finish back, then fail another. Neither may hide the wood
// already drawn by the regular array. Both engines use this surface pass.
import assert from "node:assert/strict";
import { graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, widthText = "4096"] = process.argv.slice(2);
const width = Number(widthText);
assert([2048,4096].includes(width));
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, timeout:120000, args: graphicsArgs("webgl2"),
});
let release, finish;
const pending = new Promise(resolve => { finish = resolve; });
const held = new Promise(resolve => { release = resolve; });
try {
  const page = await browser.newPage();
  const errors = [], fetches = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => {
    if (m.type() === "error" || m.type() === "warning") console.log(m.text().slice(0,140));
  });
  await page.route(/\/lantern\/[^/]+-[24]x\.webp$/, async route => {
    const name = new URL(route.request().url()).pathname.split("/").pop();
    fetches.push(name);
    if (name === "HCPLANK-2x.webp") {
      await held;
      await route.continue();
    } else if (name === "HCRUNNER-4x.webp") {
      await pending;
      await route.continue();
    } else if (name === "HCRUNNER-2x.webp" || name === "MAHOGANY-2x.webp" ||
               name.startsWith("ROSEWOOD-")) await route.continue();
    else await route.abort();
  });
  const url = new URL("/close-test", base).href;
  await page.route(url, route => route.fulfill({ contentType: "text/html", body: "<canvas></canvas>" }));
  await page.goto(url);
  await page.exposeFunction("release", release);
  await page.exposeFunction("finish", finish);
  const result = await page.evaluate(async width => {
    const { waterline } = await import("/lantern/waterline.js");
    const plate = waterline({capture:true});
    const anchor = document.querySelector("canvas");
    const mask = new Uint8Array(640*400).fill(1), facets = new Uint8Array(1024);
    const start = performance.now();
    function draw(size, layer, x = 0) {
      facets.set([layer,1,32,0],4);
      plate.draw(anchor, mask, 0, size, {
        sky:false, facets, finishes:1<<(layer-1), camera:{x,y:0,h:40},
      });
      const canvas = anchor.previousElementSibling;
      if (!canvas || canvas.hidden) return;
      const gl = canvas.getContext("webgl2");
      const program = gl.getParameter(gl.CURRENT_PROGRAM);
      const coverage = gl.getUniformLocation(program,"detailed");
      if (!coverage) throw Error("Expected the material program");
      const slots = gl.getUniform(program, gl.getUniformLocation(program,"inlaid"));
      return { gl, fine:gl.getUniform(program,coverage), slots, ready:plate.ready() };
    }
    async function wait(size, layer, until) {
      for (;;) {
        const frame = draw(size,layer);
        if (frame && until(frame)) return frame;
        if (performance.now()-start > 120000) throw Error("Missing finish " + layer);
        await new Promise(resolve => setTimeout(resolve,50));
      }
    }
    const w = 1024, h = 512;
    function sample({ gl }) {
      const data = new Uint8Array(w*h*4);
      gl.readPixels((width-w)/2,(gl.canvas.height-h)/2,w,h,gl.RGBA,gl.UNSIGNED_BYTE,data);
      if (gl.getError() !== gl.NO_ERROR) throw Error("Failed readback");
      for (let i=3; i<data.length; i+=4)
        if (Math.abs(data[i]-194)>1) throw Error("Unexpected coverage");
      return data;
    }
    let timedOut = false;
    // Simulate a request that does not fail or make progress. Wait for
    // the actual network deadline before moving to another material.
    if (width === 2048) {
      const original = window.fetch;
      window.fetch = (url, options) => {
        if (!String(url).endsWith("/HCPARQ-2x.webp")) return original(url,options);
        return new Promise((_,reject) => {
          options.signal.addEventListener("abort", () => {
            timedOut = true;
            reject(options.signal.reason);
          }, {once:true});
        });
      };
    }
    const small = await wait(640,1,p => p.ready);
    if (small.fine) throw Error("Fine texture on small surface");
    const first = await wait(width,1,() => true);
    if (first.gl.canvas.width < 2048) return { software:true };
    if (first.ready || first.fine) throw Error("Reported a pending texture as complete");
    const low = sample(first);
    await window.release();
    const loaded = await wait(width,1,p => p.ready);
    if (loaded.fine !== 1) throw Error("Did not upgrade the plank texture");
    const high = sample(loaded);
    const step = 23;
    const shifted = sample(draw(width,1,step*64/width));
    let changed = 0, moved = 0, aligned = 0;
    for (let y=0; y<h; ++y) for (let x=0; x<w-step; ++x) for (let c=0; c<3; ++c) {
      const i = (y*w+x)*4+c;
      if (low[i] !== high[i]) ++changed;
      moved += Math.abs(shifted[i]-high[i]);
      aligned += Math.abs(shifted[i]-high[i+4*step]);
    }
    if (width === 2048) {
      const stalled = await wait(width,2,p => p.ready);
      if (stalled.fine || !timedOut) throw Error("Stalled texture did not time out");
      sample(stalled);
    }
    const failure = await wait(width,3,p => p.ready);
    if (failure.fine) throw Error("Claimed a missing layer");
    sample(failure);
    const again = sample(await wait(width,1,p => p.ready));
    if (again.some((x,i) => x !== high[i])) throw Error("Fallback changed the previous surface");
    const mid = await wait(width,4,p => p.fine === 8);
    const cloth = sample(mid);
    if (width === 2048) {
      if (!mid.ready || mid.slots[0] !== -1) throw Error("Unneeded large finish");
    } else {
      if (mid.ready || mid.slots[0] !== -1) throw Error("Pending large finish");
      await window.finish();
      const sharp = await wait(width,4,p => p.ready);
      if (sharp.slots[0] !== 3) throw Error("No large runner");
      const detail = sample(sharp);
      let dye = 0;
      for (let i=0; i<detail.length; ++i) if (detail[i] !== cloth[i]) ++dye;
      if (dye < 10000) throw Error("Runner did not change");
      const oak = await wait(width,7,p => p.ready);
      if (oak.fine !== 64 || oak.slots[1] !== -1) throw Error("Expected regular mahogany");
      sample(oak);
      const rose = await wait(width,8,p => p.ready);
      if (rose.fine !== 128 || rose.slots[2] !== 7) throw Error("No large rosewood");
      sample(rose);
      const revisit = sample(await wait(width,4,p => p.ready));
      if (revisit.some((x,i) => x !== detail[i])) throw Error("Lost the runner");
    }
    return {width, changed, moved, aligned};
  }, width);
  console.log(result);
  assert.deepEqual(errors,[]);
  if (result.software) {
    assert.deepEqual(fetches,[]);
  } else {
    const expected = ["HCPLANK-2x.webp","HCTILE-2x.webp","HCRUNNER-2x.webp"];
    if (width === 4096) expected.push("HCRUNNER-4x.webp","MAHOGANY-2x.webp",
      "MAHOGANY-4x.webp","ROSEWOOD-2x.webp","ROSEWOOD-4x.webp");
    assert.deepEqual(fetches,expected);
    assert(result.changed > 50000 && result.moved > 100000 && result.aligned < result.moved*.2);
  }
} finally {
  release();
  finish();
  await browser.close();
}
