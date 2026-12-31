// Exercise all seven private rooms on one compositor. Compare projection to
// physical boundaries or MAP01's own mask, including raised and lowered aim.
import assert from "node:assert/strict";
import { graphicsArgs } from "./graphics.mjs";
import { tableClip } from "../web/lantern/pavilions.js";
// Walk from the aisle behind the dealer to the far edge of the felt.
for (const kind of [0,1,2]) {
  const seat = {x:0,y:-140,h:41};
  const clip = tableClip({kind},seat,0);
  const far = 140+(kind===2 ? 61 : 81);
  assert.ok(Math.abs(clip(320,284,202)-(200+14.6*320/far))<.01);
  assert.equal(clip(320,48),400);
  assert.equal(tableClip({kind},{...seat,fade:0},0)(320,284,202),202);
  const aisle = tableClip({kind},{x:-180,y:144,h:41},Math.PI/2);
  assert.equal(aisle(320,180,204),400);
  const behind = tableClip({kind},{x:0,y:210,h:41},Math.PI);
  assert.ok(behind(320,66) > 220 && behind(320,66) < 238);
}
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base] = process.argv.slice(2);
if (!base) throw Error("Pass a game URL on a local bridge");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, args: graphicsArgs("webgl2"),
});
try {
  const page = await browser.newPage();
  const errors = [], fetches = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", req => {
    const name = new URL(req.url()).pathname.split("/").pop();
    if (/^(.*-(light|gleam)\.webp|footlights\.webp|waterline\.webp|quays\.js)$/.test(name)) fetches.push(name);
  });
  const url = new URL("/pavilion-test",base);
  await page.route(url.href, r => r.fulfill({ contentType:"text/html", body:"<!doctype html><body>" }));
  await page.route("**/winter-garden-light.webp", r => r.abort(), {times:1});
  await page.goto(url.href);
  const counts = await page.evaluate(async () => {
    const [{default:createDoom},{resources},{mapBytes},{waterline,pavilionCamera}] = await Promise.all([
      import("/doom/engine.js"), import("/doom/resources.js"), import("/map.js"), import("/lantern/waterline.js"),
    ]);
    const [d,wad] = await Promise.all([createDoom(),resources(mapBytes)]);
    d.FS.writeFile("/doom2.wad", new Uint8Array(wad));
    d._casino_boot();
    if (!d._casino_tick()) throw Error("No MAP01");
    const anchor = document.createElement("canvas"), plate = waterline({capture:true});
    document.body.append(anchor);
    const pause = () => new Promise(done => setTimeout(done,40));
    const counts = {};
    async function render(camera, yaw = 0, mask, options = {}) {
      for (let i=0; i<250; ++i) {
        if (plate.draw(anchor,mask,yaw,640,{camera,sky:false,...options}))
          throw Error("Replaced the painted sky");
        if (plate.ready()) {
          const gl = anchor.previousElementSibling.getContext("webgl2");
          const data = new Uint8Array(640*400*4);
          gl.readPixels(0,0,640,400,gl.RGBA,gl.UNSIGNED_BYTE,data);
          if (gl.getError() !== gl.NO_ERROR) throw Error("Cannot read surface");
          return data;
        }
        await pause();
      }
      throw Error("Timeout in "+camera.hall.key);
    }
    async function room(name, pitch = 0) {
      const ring = name.endsWith("-ring");
      const eye = pavilionCamera(name,0,ring ? -64 : -98,41,pitch);
      const data = await render(eye);
      let n = 0, sum = 0;
      for (let line=0; line<400; line++) {
        const slope = (line+.5-200+pitch)/320;
        const z = slope > 0 ? 164 : ring ? .14 : 0;
        const t = (z-eye.h)/slope, y = eye.y+t;
        const inside = ring ? slope < 0 && Math.abs(y)<106 : y<228;
        const width = ring ? 146 : name==="winter-garden" ? 188 : 232;
        for (let x=0; x<640; x++) {
          const u = (x+.5-320)*t/320, i = 4*(line*640+x);
          const expected = inside && Math.abs(u) <= width;
          if (!!data[i+3] !== expected && Math.abs(Math.abs(u)-width) > .01)
            throw Error("Edge leak "+[name,x,line,pitch]);
          if (data[i+3]) {
            n++;
            sum += data[i]+data[i+1]+data[i+2];
          }
        }
      }
      if (n < 9000 || sum < 30*n) throw Error("Empty pavilion "+name);
      counts[name] = n;
      return data;
    }
    // No stale colour or field from the last room when a new one fails.
    let failed = false;
    const warn = console.warn;
    console.warn = (...args) => {
      if (args[0]==="Keeping native paint") failed = true;
      else warn(...args);
    };
    const first = await room("crown-keep");
    for (let i=0;i<150 && !failed;i++) {
      plate.draw(anchor,null,0,640,{camera:pavilionCamera("winter-garden",0,-98,41),sky:false});
      if (plate.ready() || !anchor.previousElementSibling.hidden) throw Error("Stale room");
      await pause();
    }
    console.warn = warn;
    if (!failed) throw Error("Missing field went undetected");
    await room("signal-yard");
    await room("winter-garden");
    const warm = await room("boiler-ring",-31);
    const cold = await room("moonwake-ring",-31);
    if (!cold.some((v,i)=>Math.abs(v-warm[i])>20)) throw Error("Reused other ring light");
    await room("boiler-ring",52);
    for (const [name,north] of [["bonded-freight",0],["dead-letter-quay",2240]]) {
      let n = 0, colour = 0;
      for (const pitch of [-50,0,47]) {
        d._casino_ring(1,pitch);
        const h = d._casino_pose(4800,north-324,90);
        d._casino_frame(2048|4096);
        const slice = (ptr,size) => new Uint8Array(d.HEAPU8.buffer,ptr,size).slice();
        if (!d._casino_floor()) throw Error("No MAP01 surfaces "+name);
        const mask = slice(d._casino_floor(),640*400);
        const facets = slice(d._casino_facets(),1024);
        const eye = pavilionCamera(name,0,-324,h,pitch);
        const data = await render(eye,0,mask,{facets,finishes:d._casino_finishes()});
        for (let i=0; i<mask.length; i++) {
          const off = 4*((399-i%400)*640+Math.floor(i/400));
          const alpha = data[off+3];
          if (mask[i]===0 || mask[i]===255) {
            if (alpha) throw Error("Painted outside MAP01 mask");
          } else {
            const axis = facets[4*mask[i]+1];
            const code = mask[i]*4;
            const z = facets[code+2] + 256*facets[code+3];
            const lift = axis===2 && facets[code]===2 && (z===6 || z===12);
            const density = axis<2 || lift ? .984 : axis===3 ? .87 : .92;
            if (Math.abs(alpha-255*density)>1.5)
              throw Error("Quay coverage "+[name,pitch,i,alpha,axis]);
            n++;
            colour += data[off]+data[off+1]+data[off+2];
          }
        }
      }
      if (n < 50000 || colour < 30*n) throw Error("Empty quay "+name);
      counts[name] = n;
    }
    const last = await room("crown-keep");
    if (first.some((v,i)=>Math.abs(v-last[i])>1)) throw Error("Lost field on return");
    return counts;
  });
  assert.deepEqual(errors,[]);
  assert.deepEqual(fetches.sort(), [
    ...Object.keys(counts).flatMap(key => [key+"-light.webp", key+"-gleam.webp"]),
    "winter-garden-light.webp", "quays.js",
  ].sort());
  console.log(JSON.stringify(counts));
} finally {
  await browser.close();
}
