// node checks/photograph.mjs http://localhost:8000/ webgpu 4096 [gpu]
// Compare one, four and sixteen samples per pixel against a native
// render at four times the width and height. The test injects a crop
// control so a 4K field of view never needs a 16K hardware buffer.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, backend = "webgpu", size = "4096", resolve = "cpu"] = process.argv.slice(2);
const width = +size;
assert(["cpu","gpu"].includes(resolve));
assert([640,1024,2048,4096].includes(width));
assert(["webgl2","webgpu"].includes(backend));
const source = await readFile(new URL("../web/lantern/paint.js",import.meta.url),"utf8");
const hook = "      get cartSplats()";
assert.equal(source.split(hook).length,2);
const code = source.replace(hook,
    "      crop(area) {\n"+
    "        camera.setViewOffset(...area);\n"+
    "        dirty = true;\n"+
    "      },\n"+hook);
const browser = await chromium.launch({
  executablePath:process.env.CHROME_BIN, timeout:120000, args:graphicsArgs(backend),
});
try {
  const page = await browser.newPage();
  page.setDefaultNavigationTimeout(120000);
  const url = new URL("exposure", base).href;
  await page.route(url, route => route.fulfill({ contentType:"text/html", body:"<canvas></canvas>" }));
  await page.route("**/lantern/control.js", route => route.fulfill({
    contentType:"text/javascript", body:code,
  }));
  page.on("console", m => { if (m.text().startsWith("test ")) console.log(m.text()); });
  await page.goto(url);
  const result = await page.evaluate(async ({width,backend,resolve}) => {
    const { landing } = await import("/lantern/control.js");
    const { photograph } = await import("/lantern/photograph.js");
    // One pixel sees black, white and two transparent samples. It must
    // keep half coverage and average in linear light (sRGB 188).
    const tile = new OffscreenCanvas(1, 1);
    const tint = tile.getContext("2d");
    const test = photograph(tile, {
      samples(grid, collect) {
        if (grid !== 2) throw Error("Grid size changed");
        tint.fillStyle = "white";
        tint.fillRect(0, 0, 1, 1);
        collect();
        tint.fillStyle = "black";
        tint.fillRect(0, 0, 1, 1);
        collect();
        tint.clearRect(0, 0, 1, 1);
        collect();
        collect();
      },
    }, 2);
    for (let k = 0; k < 2; ++k) {
      const [r,g,b,a] = test().getContext("2d").getImageData(0,0,1,1).data;
      if (Math.abs(r-188)>1 || r!==g || r!==b || a!==128)
        throw Error("Wrong linear mix or coverage " + [r,g,b,a]);
    }
    const canvas = document.querySelector("canvas");
    let lost = false;
    const view = await landing(canvas,backend==="webgpu",()=>{ lost = true; },
      { capture:true, reflect:()=>{} });
    if (view.backend !== backend) throw Error("Wrong backend");
    const delay = ms => new Promise(done => setTimeout(done,ms));
    const poses = [
      ["promenade",0,-165,41,.012,.5,.37],
      ["promenade",167,153,41,.67,.46,.47],
      ["promenade",1664,3036,41,1.4,.5,.44],
      ["lantern",2,3870,81,.15,.43,.43],
      ["lantern",0,-3392,81,0,.5,.39],
      ["crown-keep",-66,-158,41,.2,.43,.36],
      ["signal-yard",56,-169,41,-.23,.51,.54],
      ["winter-garden",0,-154,41,.11,.36,.42],
      ["boiler-ring",0,-82,41,.03,.5,.41],
      ["moonwake-ring",10,-89,41,-.1,.54,.35],
      ["bonded-freight",6,-339,41,-.18,.4,.4],
      ["dead-letter-quay",-213,17,41,1.55,.48,.63],
    ];
    // Keep full camera coverage for the small view. At 4K examine a
    // 768 by 480 crop inside the same frustum without a 16K allocation.
    const w = width>1024 ? 768 : width, h = w*5/8;
    const linear = Array.from({length:256}, (_,i) => {
      const v = i/255;
      return v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4;
    });
    const scales = [1,4].map(scale => {
      const ctx = new OffscreenCanvas(w*scale,h*scale).getContext("2d",
        {willReadFrequently:true,alpha:true});
      return {scale,ctx};
    });
    const glass = [];
    function capture(key, grid, factor, x0, y0) {
      const {ctx,scale} = scales[factor];
      view.crop([width*scale, width*5/8*scale,x0*scale,y0*scale,w*scale,h*scale]);
      if (!view.draw(...key,w*scale,h*scale,1,0,undefined,0) || lost || canvas.width!==w*scale)
        throw Error("Incomplete hardware draw at " + w*scale);
      ctx.clearRect(0,0,w*scale,h*scale);
      let source = canvas;
      if (grid > 1) {
        if (resolve === "gpu") {
          if (!view.samples(grid)) throw Error("GPU accumulation unavailable");
        } else {
          const getPlate = glass[grid] ??= photograph(canvas, view, grid);
          source = getPlate();
        }
      }
      ctx.drawImage(source,0,0);
      const data = ctx.getImageData(0,0,w*scale,h*scale).data;
      const pixels = new Float32Array(w*h*4);
      let alpha = 0;
      // Measure alpha as well as composited radiance. Do not give the
      // arbitrary colours behind transparent texels any weight.
      for (let y=0; y<h*scale; ++y) {
        const dst = Math.floor(y/scale)*w, row = y*scale*w;
        for (let x=0; x<w*scale; ++x) {
          const i = 4*(row+x), j = 4*(dst+Math.floor(x/scale));
          const a = data[i+3]/(scale*scale);
          pixels[j] += linear[data[i]]*a;
          pixels[j+1] += linear[data[i+1]]*a;
          pixels[j+2] += linear[data[i+2]]*a;
          pixels[j+3] += a;
          alpha += a;
        }
      }
      if (alpha<10000) throw Error("Empty sample for " + key);
      return pixels;
    }
    // The slightly shifted second pose measures temporal error. Ignore
    // the guard band, where a crop may omit neighbouring Gaussians.
    const values = [1, 2, 4];
    const samples = [];
    try {
      for (const [place,x,y,z,yaw,cx,cy] of poses) {
        const x0 = width===w ? 0 : Math.round(width*cx-w/2);
        const y0 = width===w ? 0 : Math.round(width*5/8*cy-h/2);
        const row = values.map(grid => ({grid,area:0,error:0,flicker:0,outliers:0}));
        const last = values.map(() => new Float32Array(w*h*4));
        const details = [];
        for (const frame of [0,1]) {
          const camera = [x,y,z,yaw+frame*.94/width];
          const pose = [...camera,w,h,1,0,undefined,0];
          view.crop([w,h,0,0,w,h]);
          if (!frame) await view.select(place,pose);
          for (let k=0; k<1200; ++k) {
            view.draw(...pose);
            if (lost) throw Error("Context lost");
            if (view.stats().complete && k>=4) break;
            await delay(40);
          }
          const stats = view.stats();
          if (!stats.complete || stats.degree!==4) throw Error(place);
          // Allow the depth order of the new heading to settle.
          await delay(100);
          const ref = capture(camera,1,1,x0,y0);
          const guard = width>w ? 42 : 1;
          for (const [k,opt] of row.entries()) {
            const draw = capture(camera,opt.grid,0,x0,y0);
            const prior = last[k];
            let error=0, diff=0, outliers=0, count=0;
            for (let y=guard; y<h-guard; ++y) {
              for (let i=4*(y*w+guard); i<4*((y+1)*w-guard); ++i) {
                const d=draw[i]-ref[i];
                error += d*d;
                if (frame) diff += (d-prior[i])**2;
                prior[i]=d;
                if (Math.abs(d)>12) ++outliers;
                ++count;
              }
            }
            opt.area+=count;
            opt.error+=error;
            opt.flicker+=diff;
            opt.outliers+=outliers;
          }
          details.push(stats.splats);
        }
        const a=row[0];
        console.log("test "+[place,...details,...row.map(t=>(t.error/a.error).toFixed(3)),
          "|",...row.map(t=>(t.flicker/a.flicker).toFixed(3))].join(" "));
        samples.push({place,x,y,z,yaw,details,row});
      }
    } finally { view.dispose(); }
    return {width,backend,samples};
  },{width,backend,resolve});
  const totals = result.samples[0].row.map(({grid},i) => {
    const sum = field => result.samples.reduce((n,s)=>n+s.row[i][field],0);
    const area = sum("area");
    return [grid,sum("error")/area,2*sum("flicker")/area,sum("outliers")];
  });
  console.log("TOTAL",backend,width,JSON.stringify(totals),resolve);
  // Leave headroom for backend differences in blending and rounding.
  const [plain,,plate] = totals;
  assert(plain[1]>0 && plain[2]>0);
  assert(plate[1] < plain[1] * .6, "No spatial improvement");
  assert(plate[2] < plain[2] * .85, "No temporal improvement");
  assert(plate[3] <= plain[3], "More large errors than the single sample");
  assert(result.samples.length===12);
} finally {
  await browser.close();
}
