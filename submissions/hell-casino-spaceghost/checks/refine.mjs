// node checks/refine.mjs http://localhost:8000/ webgpu 4096
// Exercise the public live renderer, including partial convergence,
// camera motion, parking the view and switching scenes.
import assert from "node:assert/strict";
import { graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, backend = "webgpu", size = "4096"] = process.argv.slice(2);
const width = Number(size);
assert([640, 1024, 2048, 4096].includes(width));
assert(["webgl2", "webgpu"].includes(backend));
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, timeout: 120000, args: graphicsArgs(backend),
});
try {
  const page = await browser.newPage();
  const url = new URL("refine", base).href;
  await page.route(url, route => route.fulfill({
    contentType: "text/html", body: "<canvas></canvas>",
  }));
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.text().startsWith("stationary ")) console.log(message.text());
  });
  await page.goto(url);
  const rows = await page.evaluate(async ({ width, backend }) => {
    // Odd dimensions exercise partial compute groups. Include fully
    // covered white to fill all three colour sums and the high alpha bits.
    async function checkMix() {
      const tile = new OffscreenCanvas(19, 11);
      const { webgpu } = await import("/lantern/integrate.js");
      const { webgl } = await import("/lantern/integrate-gl.js");
      let lens, fill, close;
      if (backend === "webgpu") {
        const adapter = await navigator.gpu.requestAdapter();
        const device = await adapter.requestDevice();
        const context = tile.getContext("webgpu");
        context.configure({
          device, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: "premultiplied",
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        });
        fill = clearValue => {
          const encoder = device.createCommandEncoder();
          const pass = encoder.beginRenderPass({ colorAttachments: [{
            view: context.getCurrentTexture().createView(), clearValue, loadOp: "clear", storeOp: "store",
          }] });
          pass.end();
          device.queue.submit([encoder.finish()]);
        };
        close = () => { context.unconfigure(); device.destroy(); };
        lens = (await webgpu(tile, device))();
      } else {
        const { WebGLRenderer } = await import("/lantern/library.js");
        const renderer = new WebGLRenderer({ canvas: tile, alpha: true });
        const gl = renderer.getContext();
        fill = value => { gl.clearColor(...value); gl.clear(gl.COLOR_BUFFER_BIT); };
        close = () => { renderer.dispose(); renderer.forceContextLoss(); };
        lens = webgl(tile, renderer);
      }
      const ctx = new OffscreenCanvas(19, 11).getContext("2d", { willReadFrequently: true });
      const white = [1, 1, 1, 1], black = [0, 0, 0, 1], clear = [0, 0, 0, 0];
      try {
        for (const [samples, wanted] of [
          [Array(16).fill(white), [255, 255, 255, 255]],
          [[white, black, clear, clear], [188, 188, 188, 128]],
          [Array(9).fill(clear), [0, 0, 0, 0]],
          // A partial result must survive a presentation in the middle of a sum.
          [Array(8).fill([1, 0, 0, 1]).concat(Array(8).fill([0, 1, 0, 1])), [188, 188, 0, 255]],
        ]) {
          for (const [i, rgba] of samples.entries()) {
            fill(rgba);
            lens.take(i + 1, i === 1 || i + 1 === samples.length);
          }
          ctx.clearRect(0, 0, 19, 11);
          ctx.drawImage(tile, 0, 0);
          const pixels = ctx.getImageData(0, 0, 19, 11).data;
          if (pixels.some((v, i) => Math.abs(v - wanted[i % 4]) > 2))
            throw Error("Wrong colour or coverage " + pixels.slice(0, 4) + " vs " + wanted);
        }
      } finally {
        lens.dispose();
        close();
      }
    }
    await checkMix();
    const { landing } = await import("/lantern/paint.js");
    const canvas = document.querySelector("canvas");
    let lost = false;
    const view = await landing(canvas, backend === "webgpu", () => { lost = true; }, { reflect: () => {} });
    if (view.backend !== backend) throw Error("Wrong backend");
    if (view.samples !== undefined) throw Error("Capture enabled during play");
    const frame = () => new Promise(done => requestAnimationFrame(done));
    const ctx = new OffscreenCanvas(640, 400).getContext("2d", { willReadFrequently: true });
    function image() {
      ctx.clearRect(0, 0, 640, 400);
      ctx.drawImage(canvas, 0, 0, 640, 400);
      const pixels = ctx.getImageData(0, 0, 640, 400).data;
      let alpha = 0;
      for (let i = 3; i < pixels.length; i += 4) alpha += pixels[i];
      if (alpha < 20000 || lost) throw Error("No coverage or context lost");
      return pixels;
    }
    const views = [
      ["promenade", 0, -165, 41, .012],
      ["lantern", 2, 3870, 81, .15],
      ["crown-keep", -66, -158, 41, .2],
      ["boiler-ring", 0, -82, 41, .03],
      ["promenade", -1904, -3248, 41, 0],
    ];
    const rows = [];
    try {
      for (const [place, x, y, z, yaw] of views) {
        const pose = [x, y, z, yaw, width, width * 5 / 8, 1, 0, undefined, 0];
        await view.select(place, pose);
        const start = performance.now();
        const counts = [];
        let settled;
        do {
          if (view.draw(...pose) && view.stats().complete) {
            const { samples, degree } = view.stats();
            if (degree !== 4) throw Error("Missing fourth-order coefficients");
            counts.push(samples);
            if (samples === 16) {
              settled = image();
              break;
            }
          }
          if (lost || performance.now() - start > 120000) throw Error(place + " stalled " + counts.slice(-16));
          await frame();
        } while (true);
        if (x === -1904) {
          // Against open sky at the south rail, no trim from the next
          // wing can show through the native horizon on the right.
          let sky = 0;
          for (let j=112; j<154; ++j) for (let i=540; i<640; ++i)
            sky += settled[(j*640+i)*4+3];
          if (sky > 4200) throw Error("River view obscured by distant roof " + sky);
        }
        const elapsed = Math.round(performance.now() - start);
        for (let i = 0; i < 6; ++i) {
          await frame();
          if (view.draw(...pose)) throw Error(place + " did not settle");
        }
        let turn;
        pose[3] += .45;
        for (let i = 0; i < 120; i++) {
          if (view.draw(...pose)) {
            if (view.stats().samples !== 1) throw Error(place + " kept samples across motion");
            turn = image();
            break;
          }
          await frame();
        }
        if (!turn) throw Error(place + " missed the turn");
        let change = 0;
        for (let i = 0; i < turn.length; ++i) change += Math.abs(turn[i] - settled[i]);
        if (change < 20000) throw Error(place + " stale projection");
        rows.push(counts.slice(-8));
        console.log("stationary " + [backend, place, elapsed, counts.slice(-8), change].join(" "));
        view.park();
        if (canvas.width > 640 || view.stats().samples !== 1) throw Error("Failed to park " + place);
      }
    } finally {
      view.dispose();
    }
    if (lost) throw Error("Lost device");
    return rows;
  }, { width, backend });
  assert.deepEqual(errors, []);
  assert.equal(rows.length, 5);
  for (const row of rows) assert.deepEqual(row, [2, 4, 6, 8, 10, 12, 14, 16]);
} finally {
  await browser.close();
}
