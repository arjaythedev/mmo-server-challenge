// A turn in place has a known projective transform. Hold one worker
// request in flight, photograph the native compositor, then let the
// worker draw precisely the same heading and compare the two images.
import assert from "node:assert/strict";
import { graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, backend = "webgpu", size = "4096"] = process.argv.slice(2);
const width = Number(size);
assert([1280,2048,4096].includes(width));
assert(["webgl2","webgpu"].includes(backend));
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, timeout: 120000, args: graphicsArgs(backend),
});
try {
  const page = await browser.newPage({ viewport: { width, height: width*5/8 } });
  page.setDefaultTimeout(120000);
  const url = new URL("bearing", base).href;
  await page.route(url, route => route.fulfill({
    contentType:"text/html", body:"<style>body{margin:0;overflow:hidden;background:#092330}canvas{width:100vw;height:100vh}</style><body>",
  }));
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => {
    if (!["info","debug"].includes(m.type())) console.log("note",m.text().slice(0,140));
  });
  await page.goto(url);
  const starting = await page.evaluate(async ({backend,width}) => {
    let waiting, release, ack = 0, shown, moving;
    const pause = () => new Promise(done => requestAnimationFrame(done));
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message,...args) {
      if (!message.pose || message.place) return original.call(this,message,...args);
      const response = ({data}) => {
        if (!("rendered" in data)) return;
        this.removeEventListener("message",response);
        ++ack;
        if (data.rendered) {
          shown = message.pose[3];
          if (moving) {
            moving.draws++;
            moving.wide += Number(!!data.wide);
          }
        }
      };
      this.addEventListener("message",response);
      if (waiting) release = () => original.call(this,message,...args);
      else return original.call(this,message,...args);
    };
    const { openLantern } = await import("/lantern/view.js");
    const view = await openLantern(() => { throw Error("Device lost"); }, "promenade");
    document.body.append(view.canvas);
    const canvas = view.canvas;
    const draw = yaw => view.draw(0,-165,41,yaw,width,width*5/8,1);
    async function render(yaw, settle) {
      const start = performance.now();
      do {
        await pause();
        const count = ack;
        draw(yaw);
        while (ack === count) {
          if (performance.now()-start>120000) throw Error("No worker reply");
          await pause();
        }
        if (shown===yaw && canvas.dataset.ready==="true" &&
            (!settle || (canvas.width===Math.min(4096, 2*width) && performance.now()-start>1500))) break;
        if (performance.now()-start>120000) throw Error("Did not render " + yaw);
      } while (true);
      await pause();
    }
    window.hold = async yaw => {
      waiting = true;
      draw(yaw);
      if (!release) throw Error("Did not hold turn");
      await pause();
      return canvas.style.transform;
    };
    window.resume = async yaw => {
      waiting = false;
      const count = ack;
      release();
      release = undefined;
      const start = performance.now();
      while (count === ack) {
        if (performance.now() - start > 60000) throw Error("Did not resume");
        await pause();
      }
      if (shown !== yaw) await render(yaw);
      await pause();
      return canvas.width;
    };
    window.spin = async () => {
      const start = performance.now();
      let frames = 0, error = 0, residual = 0, corrected = 0;
      moving = {draws:0, wide:0};
      while (true) {
        await pause();
        const elapsed = performance.now()-start;
        if (elapsed>=6500) break;
        const yaw = 2*Math.PI*elapsed/6500;
        draw(yaw);
        if (shown === undefined) continue;
        const delta = yaw-shown;
        const offset = Math.atan2(Math.sin(delta),Math.cos(delta));
        const m = new DOMMatrix(canvas.style.transform || undefined);
        const move = Math.atan2(-m.m41/(width/2),m.m44);
        if (Math.abs(move)>.001) ++corrected;
        error += Math.abs(offset);
        residual += Math.abs(offset-move);
        frames++;
      }
      const stats = {...moving,frames,corrected,unshifted:error/frames,remaining:residual/frames};
      moving = undefined;
      return stats;
    };
    window.stop = async () => {
      await render(0,true);
      const dimensions = [canvas.width,canvas.height,canvas.style.transform];
      view.park();
      const start = performance.now();
      while (canvas.width !== 640 || canvas.height !== 400) {
        if (performance.now() - start > 30000) throw Error("Did not park");
        await pause();
      }
      await render(0, true);
      if (canvas.width !== dimensions[0]) throw Error("Did not restore the full view");
      view.dispose();
      return dimensions;
    };
    await render(0,true);
    await render(.04,false);
    return {backend:view.backend,width:canvas.width,count:canvas.dataset.splats};
  }, {backend,width});
  assert.equal(starting.backend,backend);
  console.log("start",starting);
  const shot = async () => (await page.screenshot({timeout:120000})).toString("base64");
  assert.equal(starting.width, width*760/640);
  for (const yaw of [.02,.09,.03,.105]) {
    const old = await shot();
    const transform = await page.evaluate(yaw => window.hold(yaw), yaw);
    assert.match(transform,/matrix3d/);
    const aligned = await shot();
    assert.equal(await page.evaluate(yaw => window.resume(yaw),yaw),starting.width);
    const target = await shot();
    const result = await page.evaluate(async ({list,width}) => {
      const height = width * 5 / 8;
      const frames = await Promise.all(list.map(async bytes => {
        const img = new Image();
        img.src = "data:image/png;base64," + bytes;
        await img.decode();
        if (img.width !== width || img.height !== height) throw Error("Screenshot resized");
        const ctx = new OffscreenCanvas(width,height).getContext("2d", {willReadFrequently:true});
        ctx.drawImage(img,0,0);
        return ctx.getImageData(0,0,width,height).data;
      }));
      const [before,after,wanted] = frames;
      let a=0,b=0,edgeA=0,edgeB=0;
      for (let i=0;i<before.length;i+=4) {
        const x=i/4%width, y=Math.floor(i/(4*width));
        const edge = x<width*.05 || y<height*.05 || x>=width*.95 || y>=height*.95;
        for (let j=i;j<i+3;j++) {
          const u=Math.abs(before[j]-wanted[j]), v=Math.abs(after[j]-wanted[j]);
          a+=u;
          b+=v;
          if (edge) { edgeA+=u; edgeB+=v; }
        }
      }
      return [a,b,edgeA,edgeB];
    }, {list:[old,aligned,target],width});
    console.log("matched",backend,width,yaw,result);
    assert(result[1] < result[0]*.50 && result[3] < result[2]*.50);
  }
  const spin = await page.evaluate(() => window.spin());
  console.log("turn",backend,width,JSON.stringify(spin));
  assert(spin.draws > 0);
  assert.deepEqual(await page.evaluate(() => window.stop()), [Math.min(4096,width*2),Math.min(4096,width*2)*5/8,""]);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
