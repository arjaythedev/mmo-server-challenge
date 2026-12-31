// Read rendered pixels from the shipping painter. A decoder accepting the
// degree-four header alone does not imply that the shader uses all 24 terms.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { graphicsArgs } from "./graphics.mjs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, backend = "webgl2"] = process.argv.slice(2);
assert(base && ["webgl2", "webgpu"].includes(backend));
const file = new URL("../web/lantern/boiler-ring.spz", import.meta.url);
const packed = await readFile(file);
const reference = gunzipSync(packed);
const splats = reference.readUInt32LE(8);
assert.equal(reference[12], 4);
// Keep positions, rotation, opacity, base colour and the first three bands.
// Each point has 24 RGB coefficients. The last nine make up degree four.
for (let i = 0; i < splats; i++) {
  const offset = 16 + 20 * splats + 72 * i;
  reference.fill(128, offset + 45, offset + 72);
}
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: graphicsArgs(backend),
});
try {
  const page = await browser.newPage();
  const url = new URL("/light-test", base).href;
  await page.route(url, route => route.fulfill({ contentType: "text/html", body: "<canvas></canvas>" }));
  await page.route("**/lantern/without-four.spz", route => route.fulfill({
    contentType: "application/octet-stream", body: gzipSync(reference, { level: 1 }),
  }));
  await page.goto(url);
  // Make a tiny two-pose atlas. Changing the bounced light must never
  // accumulate on the last frame, affect the neighbouring pose or fill
  // the transparent border of a weapon with black.
  const tiles = await page.evaluate(async () => {
    const { drawTile } = await import("/arena/relight.js");
    const atlas = new OffscreenCanvas(4, 2);
    const art = atlas.getContext("2d");
    art.fillStyle = "#406080";
    art.fillRect(2, 0, 2, 2);
    art.clearRect(3, 0, 1, 1);
    const out = new OffscreenCanvas(2, 2).getContext("2d", { willReadFrequently: true });
    function frame(col, levels) {
      out.clearRect(0, 0, 2, 2);
      drawTile(out, atlas, col, 0, 2, 0, 0, 2, levels);
      return [...out.getImageData(0, 0, 2, 2).data];
    }
    const levels = [128, 64, 32, 32, 64, 128];
    return [frame(1, levels), frame(1, levels.slice()), frame(0, levels),
      frame(1, levels.slice(3).concat(levels.slice(0, 3))), frame(1), frame(1, levels)];
  });
  const [first, repeat, empty, reverse, original, restored] = tiles;
  assert.deepEqual(first, [128,96,64,255, 0,0,0,0, 32,96,255,255, 32,96,255,255]);
  assert.deepEqual(repeat, first);
  assert(empty.every(v => v === 0));
  assert.deepEqual(reverse, [32,96,255,255, 0,0,0,0, 128,96,64,255, 128,96,64,255]);
  assert.deepEqual(original.slice(0, 4), [64,96,128,255]);
  assert.deepEqual(restored, first);
  // Sweep coverage on dark and light texels. Compare premultiplied
  // channels since unpremultiplying a faint edge magnifies rounding.
  const edges = await page.evaluate(async () => {
    const { dyeCache } = await import("/lantern/dye.js");
    const atlas = new OffscreenCanvas(256, 2);
    const c = atlas.getContext("2d");
    const swatch = c.createImageData(256, 2);
    for (let i = 0; i < 512; ++i)
      swatch.data.set([34, 102, 180, i % 256], 4*i);
    c.putImageData(swatch, 0, 0);
    const source = c.getImageData(0,0,256,2).data;
    const dye = dyeCache(1);
    const trials = [];
    for (const levels of [[64,64,64,64,64,64], [128,64,32,32,64,128], [48,74,70], [42,31,52]]) {
      const dst = dye(atlas, 0,0,256,2, levels).getContext("2d");
      const pix = dst.getImageData(0,0,256,2).data;
      let coverage = 0, worst = 0;
      for (let i = 0; i < 512; ++i) {
        const alpha = source[4*i+3];
        if (pix[4*i+3] !== alpha) ++coverage;
        for (let k = 0; k < 3; ++k) {
          const gain = levels[(i >= 256 && levels.length === 6 ? 3 : 0) + k];
          const lit = Math.min(255, source[4*i+k]*gain/64);
          worst = Math.max(worst, alpha/255*Math.abs(lit - pix[4*i+k]));
        }
      }
      trials.push({coverage, worst});
    }
    return trials;
  });
  for (const { coverage, worst } of edges) {
    assert.equal(coverage, 0);
    assert(worst <= 3, "Fringe error in shaded pose " + worst);
  }
  const shadows = await page.evaluate(async () => {
    const { groundActors } = await import("/lantern/contact.js");
    const ctx = new OffscreenCanvas(640, 400).getContext("2d", { willReadFrequently: true });
    const mask = new Uint8Array(640 * 400);
    const camera = { x: 0, y: 0, yaw: 0, h: 48, horizon: 0 };
    const actor = { x: 0, y: 160 };
    // Eight units above the main deck. The foot projects to (320, 280).
    function sample(visible, bits) {
      const deck = { staff: [actor], sectorAt: () => ({ floorHeight: 8 }), units: 50,
        nav: { visible: () => visible } };
      ctx.clearRect(0, 0, 640, 400);
      ctx.fillStyle = "white";
      ctx.fillRect(315, 180, 10, 100);
      mask[270 * 640 + 320] = bits;
      groundActors(ctx, mask, camera, 4, deck);
      const column = ctx.getImageData(320, 279, 1, 35).data;
      return [column[0], column[7], column[31], column.at(-1)];
    }
    const samples = [sample(false, 5), sample(true, 1), sample(true, 5)];
    ctx.clearRect(0, 0, 640, 400);
    mask.fill(0);
    for (let y = 270; y <= 279; y++) {
      if (y < 276) mask.fill(5, y * 640 + 305, y * 640 + 312);
      mask.fill(5, y * 640 + 329, y * 640 + 336);
    }
    const deck = { staff: [], sectorAt: () => ({ floorHeight: 8 }), units: 50,
      nav: { visible: () => true } };
    groundActors(ctx, mask, camera, 1, deck, [actor]);
    const at = (x, y) => ctx.getImageData(x, y, 1, 1).data[3];
    return [...samples, [at(308, 276), at(320, 280), at(332, 280), at(308, 280)]];
  });
  const [wall, outside, [foot, center, edge, clear], [left, gap, right, below]] = shadows;
  assert.deepEqual(wall, [255, 0, 0, 0]);
  assert.deepEqual(outside, wall);
  assert.equal(foot, 255, "The sprite remains in front of its shadow");
  assert(center > edge && edge > 0 && clear === 0);
  assert(left > gap && right > gap && left > below, "Each sole touches its own shadow");

  const direction = await page.evaluate(async () => {
    const { shadowAxis, deckShadow } = await import("/lantern/bounce.js");
    const { groundActors, footprint } = await import("/lantern/contact.js");
    // Uniform illumination has no horizontal axis. Each cardinal source
    // casts away from its own cube face, independent of the camera yaw.
    function lamp(face) {
      const samples = new Float32Array(21).fill(.125, 3);
      samples.fill(1, 3+3*face, 6+3*face);
      return { samples, radius: 128 };
    }
    const sample = k => shadowAxis(lamp(k), 0, 0, 0, 50);
    const eye = { lights: new Map([["stairwell", lamp(1)]]), key: "lantern" };
    const stairs = deckShadow(eye, { x: 0, y: 3742 }, 40);
    const original = footprint(320,280,160,200,8);
    const along = footprint(320,280,160,200,8,40,0);
    const reversed = footprint(320,280,160,200,8,-40,0);
    const ctx = new OffscreenCanvas(640,400).getContext("2d", { willReadFrequently: true });
    const mask = new Uint8Array(640*400).fill(1);
    function shadow(k, obstacle, step) {
      const q = { x: 0, y: 160 };
      const deck = { staff: [q], units: 50,
        sectorAt: x => ({ floorHeight: x && step ? 16 : 0 }),
        nav: { visible: (a,b) => b === q || !obstacle } };
      ctx.clearRect(0, 0, 640, 400);
      const camera = { x: 0, y: 0, yaw: 0, h: 40, horizon: 0, key: "test",
        lights: new Map([["test", lamp(k)]]) };
      groundActors(ctx, mask, camera, 1, deck);
      return [270,370].map(x => ctx.getImageData(x,280,1,1).data[3]);
    }
    function pile(n) {
      const actor = { x: 0, y: 160 };
      const deck = { staff: [], units: 50, sectorAt: () => ({ floorHeight: 0 }),
        nav: { visible: () => true } };
      const clothes = {
        owners: new Uint8Array(mask.length).fill(1),
        *actors() {
          for (let owner = n; owner > 0; --owner) yield { ...actor, owner };
        },
      };
      ctx.clearRect(0,0,640,400);
      groundActors(ctx, mask, { x: 0, y: 0, yaw: 0, h: 40, horizon: 0, clothes }, 1, deck);
      return ctx.getImageData(316,280,1,1).data[3];
    }
    return {
      single: pile(1), stacked: pile(64),
      east: sample(0), west: sample(1), south: sample(4), north: sample(5),
      overhead: sample(2) ?? null, stairs, original, along, reversed,
      left: shadow(0), right: shadow(1), blocked: shadow(0,true), raised: shadow(0,false,true),
      flat: shadow(2),
    };
  });
  assert(direction.single > 0 && direction.single < 255);
  assert.equal(direction.stacked, direction.single, "Only visible boots cast a shadow");
  assert(direction.east.x < 0 && direction.west.x > 0 && direction.stairs.x > 0);
  assert(direction.south.y > 0 && direction.north.y < 0);
  assert.equal(direction.overhead, null);
  assert(direction.along.a > direction.original.a);
  assert.deepEqual(direction.along, direction.reversed);
  assert(direction.left[0] > direction.flat[0] + 40);
  assert(direction.right[1] > direction.flat[1] + 40);
  assert.deepEqual(direction.blocked, direction.flat);
  assert.deepEqual(direction.raised, direction.flat);
  const result = await page.evaluate(async gpu => {
    const { landing } = await import("/lantern/paint.js");
    const canvas = document.querySelector("canvas");
    const view = await landing(canvas, gpu, () => { throw Error("Lost graphics context"); });
    const w = 640, h = 400;
    const dest = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
    const pose = [0, -82, 41, 0, w, h, 1];
    let resting, moving;
    async function sample(place) {
      await view.select(place, pose);
      for (let i = 0; i < 6; ++i) {
        view.draw(...pose);
        await new Promise(done => setTimeout(done, 80));
      }
      view.draw(...pose);
      resting = [canvas.width, canvas.height];
      // Wait for a submitted frame. The streaming deck may still have
      // two draws in flight when a slow adapter finishes sorting.
      for (let i=0; ; ++i) {
        if (view.draw(0,-82,41,.001,w,h,1)) break;
        if (i >= 120) throw Error("No frame available for "+place);
        await new Promise(done => setTimeout(done, 25));
      }
      moving = [canvas.width, canvas.height];
      dest.clearRect(0, 0, w, h);
      dest.drawImage(canvas, 0, 0);
      return dest.getImageData(0, 0, w, h).data;
    }
    try {
      await view.select("boiler-ring", pose);
      // This burst runs in a single message, before a GPU completion
      // can make room for another submission.
      const burst = Array.from({ length: 16 }, (_, i) =>
        view.draw(0, -82, 41, .01 * (i + 1), w, h, 1)).filter(Boolean).length;
      const first = await sample("boiler-ring");
      const reduced = await sample("without-four");
      // Put a bulkhead across just the left half of the promenade, 18
      // units ahead of the eye. A depth-only draw must hide the lamps,
      // leave alpha clear and go away again on entering the next room.
      const { barriers } = await import("/lantern/tiles.js");
      barriers.push([-16,-2,0,-2,-96,320]);
      const split = await sample("promenade");
      barriers.pop();
      let hidden = 0, open = 0;
      for (let i=0; i<w*h; ++i) {
        const alpha = split[4*i+3];
        if (i%w < 315 && alpha) ++hidden;
        if (i%w > 325 && alpha > 128) ++open;
      }
      const repeat = await sample("boiler-ring");
      let changed = 0, unstable = 0, visible = 0;
      for (let i = 0; i < first.length; i += 4) {
        if (first[i + 3] < 220) continue;
        visible++;
        const different = other => first[i] !== other[i] ||
          first[i + 1] !== other[i + 1] || first[i + 2] !== other[i + 2];
        if (different(repeat)) unstable++;
        else if (different(reduced)) changed++;
      }
      // At 2× device density a stationary view should still refine.
      // Render an actual turn first so the idle timer starts afresh.
      const dense = [0, -82, 41, .02, w, h, 2];
      await new Promise(done => setTimeout(done, 80));
      view.draw(...dense);
      const turning = [canvas.width, canvas.height];
      await new Promise(done => setTimeout(done, 420));
      view.draw(...dense);
      const settled = [canvas.width, canvas.height];
      return { backend: view.backend, ...view.stats(), visible, changed, unstable, hidden, open,
        resting, moving, turning, settled, burst };
    } finally {
      view.dispose();
    }
  }, backend === "webgpu");
  console.log(result);
  assert.equal(result.backend, backend);
  assert.equal(result.burst, 2);
  assert.equal(result.splats, splats);
  assert.equal(result.degree, 4);
  assert.deepEqual(result.moving, [640, 400]);
  if (process.env.CASINO_VULKAN === "1") {
    assert.deepEqual(result.resting, [1280, 800]);
    assert.deepEqual(result.turning, [1280, 800]);
    assert.deepEqual(result.settled, [2560, 1600]);
  }
  assert(result.visible > 50000);
  assert.equal(result.hidden, 0, "Splats showing through the wall");
  assert(result.open > 25000, "The wall blocked the open half of the deck");
  assert(result.changed > 100 + result.unstable, "Missing degree-four contribution");
  const ferry = await page.evaluate(async gpu => {
    const { landing } = await import("/lantern/paint.js");
    const canvas = document.createElement("canvas");
    const view = await landing(canvas, gpu, () => { throw Error("Lost graphics context"); },
      { capture: true });
    const pose = [0,-3392,81,0,640,400,1];
    const ctx = new OffscreenCanvas(640,400).getContext("2d", {willReadFrequently:true});
    async function frame(t) {
      for (let i=0; i<5; ++i) {
        view.draw(...pose,0,undefined,t);
        await new Promise(done => setTimeout(done,55));
      }
      view.draw(...pose,0,undefined,t);
      ctx.clearRect(0,0,640,400);
      ctx.drawImage(canvas,0,0);
      return ctx.getImageData(0,0,640,400).data;
    }
    try {
      await view.select("lantern", pose);
      const start = await frame(null);
      const moving = await frame(3);
      const still = await frame(null);
      let changed=0, pier=0, reset=0;
      for (let i=0; i<start.length; i+=4) {
        // Smoke rises to the top of the frame. The posts at either edge
        // and the woven floor below the packet should stay perfectly still.
        const x = (i/4)%640, row = Math.floor(i/(640*4));
        for (let c=0; c<4; ++c) {
          if (Math.abs(start[i+c]-moving[i+c])>8) {
            if (x<48 || x>=592 || row>266) ++pier;
            else ++changed;
          }
          if (Math.abs(start[i+c]-still[i+c])>8) ++reset;
        }
      }
      return {changed,pier,reset};
    } finally { view.dispose(); }
  }, backend === "webgpu");
  console.log("Packet motion at anchor",ferry);
  assert(ferry.changed>5000, "The packet stayed fixed to the landing");
  assert.equal(ferry.pier, 0, "The mooring moved the gallery");
  assert.equal(ferry.reset, 0, "Reduced motion did not restore the original hull");
} finally {
  await browser.close();
}
