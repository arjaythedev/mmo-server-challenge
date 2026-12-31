// Compare the browser pass to the actual Doom spans. Read before the
// compositor presents the drawing buffer, using a new pose for each read.
import assert from "node:assert/strict";
import { graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base] = process.argv.slice(2);
if (!base) throw Error("Pass the game URL on a local bridge");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, args: graphicsArgs("webgl2"),
});
try {
  const page = await browser.newPage();
  const errors = [], fetches = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", req => {
    const name = new URL(req.url()).pathname.split("/").pop();
    if (/^(HC[A-Z]+|MAHOGANY|ROSEWOOD|transom|footlights|waterline)\.webp$/.test(name)) fetches.push(name);
  });
  // A missing patch must not suppress other surfaces or change the mask.
  await page.route("**/HCPLANK.webp", r =>
    fetches.filter(name => name === "HCPLANK.webp").length === 1 ? r.continue() : r.abort());
  const url = new URL("/flat-test", base);
  await page.route(url.href, r => r.fulfill({contentType:"text/html", body:"<!doctype html><body>"}));
  await page.goto(url.href);
  const result = await page.evaluate(async () => {
    const [{default: createDoom}, {resources}, {mapBytes}, {waterline}] = await Promise.all([
      import("/doom/engine.js"), import("/doom/resources.js"), import("/map.js"), import("/lantern/waterline.js"),
    ]);
    const [d, wad] = await Promise.all([createDoom(), resources(mapBytes)]);
    d.FS.writeFile("/doom2.wad", new Uint8Array(wad));
    d._casino_boot();
    if (!d._casino_tick()) throw Error("No MAP01");
    const anchor = document.createElement("canvas");
    document.body.append(anchor);
    const capture = (mode = 14) => {
      d._casino_frame(mode | 4096);
      const ptr = d._casino_floor();
      return ptr ? new Uint8Array(d.HEAPU8.buffer, ptr,640*400).slice() : null;
    };
    function pose(x,y,degrees=90) {
      const h = d._casino_pose(x,y,degrees);
      d._casino_frame(14 | 2048);
      if (d._casino_floor() || d._casino_finishes()) throw Error("Floor on a legacy frame");
      const mask = capture();
      const finishes = d._casino_finishes();
      if (!mask || !finishes || d._casino_sky()) throw Error("Missing floor");
      const facets = new Uint8Array(d.HEAPU8.buffer,d._casino_facets(),1024).slice();
      return {x,y,h,mask,finishes,facets,yaw:(90-degrees)*Math.PI/180};
    }
    const planks = pose(-1936,-2448);
    d._casino_peer(0,-1936,-2372,1,1);
    if (capture(13).some((v,i) => v !== planks.mask[i])) throw Error("Visitor clipped the floor");
    d._casino_peer(0,0,0,0,0);
    d._casino_map(1);
    if (capture()) throw Error("Floor on automap");
    d._casino_map(0);
    d._casino_table(1);
    if (capture()) throw Error("Floor over table");
    d._casino_table(0);
    const plate = waterline(), pause = () => new Promise(r => setTimeout(r,40));
    function read(pass, camera, x) {
      const {mask,y,h,finishes,facets,yaw} = camera;
      if (pass.draw(anchor,mask,yaw,640,{camera:{x,y,h},sky:false,finishes,facets}))
        throw Error("A floor-only draw replaced the sky");
      const canvas = anchor.previousElementSibling;
      if (!canvas || canvas.hidden) return null;
      if (canvas.width !== 640 || canvas.height !== 400) throw Error("Not a native size mask");
      const gl = canvas.getContext("webgl2");
      const data = new Uint8Array(640*400*4);
      gl.readPixels(0,0,640,400,gl.RGBA,gl.UNSIGNED_BYTE,data);
      if (gl.getError() !== gl.NO_ERROR) throw Error("Could not read a frame");
      return data;
    }
    const counts = new Array(11).fill(0);
    async function coverage(pass, camera, skip = 0) {
      for (let i=0; i<250; ++i) {
        const data = read(pass,camera,camera.x+i*.02);
        let waiting = !data;
        if (data) for (let k=0; k<camera.mask.length; ++k) {
          const code = camera.mask[k];
          const layer = camera.facets[4*code], axis = camera.facets[4*code+1];
          const offset = 4*((399-k%400)*640+Math.floor(k/400));
          const alpha = data[offset+3];
          if (code && (layer < 1 || layer > counts.length || axis > 3 || !(camera.finishes & 1<<(layer-1))))
            throw Error("Unexpected material "+code);
          if (!code || layer === skip) {
            if (alpha) throw Error("Painted outside a loaded surface");
          } else if (!alpha) waiting = true;
          else {
            const density = layer === 11 ? 1 : axis < 2 ? .76 : (axis === 3 ? .87 : .92);
            if (Math.abs(alpha-255*density)>1.5) throw Error("Unexpected opacity "+alpha);
          }
        }
        if (!waiting) {
          for (const code of camera.mask) {
            const layer = camera.facets[4*code];
            if (layer && layer !== skip) ++counts[layer-1];
          }
          return;
        }
        await pause();
      }
      throw Error("Unpainted spans at "+[camera.x,camera.y]);
    }
    await coverage(plate,planks);
    const names = ["HCPLANK","HCPARQ","HCTILE","HCRUNNER","HCDAMASK","HCIRON",
      "MAHOGANY","ROSEWOOD","HCCOFF","HCGLASS","transom"];
    const requests = performance.getEntriesByType("resource").map(e => e.name.split("/").pop());
    for (const [i,name] of names.entries()) {
      if (requests.includes(name+".webp") !== !!(planks.finishes & 1<<i))
        throw Error("Load order for "+name);
    }

    // A lateral step of 23 pixels at this depth must move the grain by
    // 23 pixels. View-dependent illumination can still change slightly.
    function tracking(camera, line, units, surface = 0) {
      const shift = 23, before = read(plate,camera,camera.x);
      const after = read(plate,camera,camera.x+shift*units);
      let aligned = 0, fixed = 0, n = 0;
      for (let x=0; x<640-shift; x++) {
        const at = 400*x + 399-line;
        if (surface && (camera.mask[at] !== surface || camera.mask[at+400*shift] !== surface)) continue;
        const k = (640*line+x)*4;
        if (!before[k+3] || !before[k+shift*4+3]) continue;
        for (let j=k; j<k+3; j++) {
          aligned += Math.abs(before[j+shift*4]-after[j]);
          fixed += Math.abs(before[j]-after[j]);
          ++n;
        }
      }
      return {n,aligned:aligned/n,fixed:fixed/n};
    }
    const deck = tracking(planks,50,planks.h/(200-50-.5));
    const upper = pose(-1872,-272);
    await coverage(plate,upper);
    const line = 321, coffer = upper.mask[320*400+399-line];
    if (upper.facets[4*coffer+1]!==3) throw Error("Expected a ceiling");
    const height = new DataView(upper.facets.buffer).getInt16(4*coffer+2,true);
    const ceiling = tracking(upper,line,(height-upper.h)/(line+.5-200),coffer);
    for (const q of [[-464,-1808],[-464,-1808,180],[-48,1552],[1744,-1584],
                     [-1040,-2448],[2150,1300,180],[1184,1336,0]]) {
      await coverage(plate,pose(...q));
    }
    const panel = pose(1744,-1584,270);
    await coverage(plate,panel);
    const code = panel.mask[0];
    if (!code || panel.facets[code*4+1]!==1 || panel.mask.some(v => v!==code))
      throw Error("Expected the south wall");
    const intercept = new DataView(panel.facets.buffer).getInt16(code*4+2,true);
    const wall = tracking(panel,154,(intercept-panel.y)/320);
    // Three WAD patches share one continuous transom. View the same
    // mullion from either side at equal depth and check the mirror image.
    const glass = pose(224,208);
    const back = pose(224,400,270);
    for (const window of [glass,back]) {
      await coverage(plate,window);
      const id = window.mask[320*400+200];
      if (window.facets[id*4] !== 11 || window.facets[id*4+1] !== 1)
        throw Error("Expected a transom on both faces");
    }
    const picture = tracking(glass,200,80/320,glass.mask[320*400+199]);
    const left = read(plate,glass,glass.x);
    const right = read(plate,back,back.x);
    let reflected = 0, reversed = 0;
    for (let i=16; i<624; ++i) {
      const u = 4*(200*640+i), v = 4*(200*640+639-i);
      reflected += Math.abs(left[u]-right[v]);
      reversed += Math.abs(left[u]-right[u]);
    }
    if (reflected > reversed*.4 || reversed < 5000)
      throw Error("Transom orientation "+[reflected,reversed]);
    // A lift or a door may move without changing the shape of the mask.
    // Change only the intercept, then put back the original plane.
    const moved = {...panel,facets:panel.facets.slice()};
    new DataView(moved.facets.buffer).setInt16(code*4+2,intercept-12,true);
    const initial = read(plate,panel,panel.x);
    const middle = read(plate,moved,panel.x);
    const restored = read(plate,panel,panel.x);
    if (!initial.some((v,i) => Math.abs(v-middle[i]) > 5) || initial.some((v,i) => v!==restored[i]))
      throw Error("Reused a stale wall position");
    plate.hide();
    const fresh = waterline();
    const mixed = pose(-1040,-2448);
    if ((mixed.finishes & 33) !== 33) throw Error("Expected contiguous iron and teak");
    await coverage(fresh,mixed,1);
    return {counts,deck,wall,ceiling,picture,reflected,reversed};
  });
  assert.deepEqual(errors, []);
  assert.equal(fetches.filter(name => name === "HCPLANK.webp").length,2);
  assert.equal(fetches.filter(name => name === "waterline.webp").length,0);
  assert.equal(fetches.filter(name => name === "transom.webp").length,1);
  console.log(JSON.stringify(result));
  assert(result.counts.every(n => n>90000));
  for (const {n,aligned,fixed} of [result.deck,result.wall,result.ceiling,result.picture])
    assert(n > 1000 && fixed > 2 && aligned < fixed*.2, JSON.stringify(result));
} finally {
  await browser.close();
}
