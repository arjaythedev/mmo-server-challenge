// Measure the projection at a known point on the 550-unit cylinder, then
// exercise real skies, the model's wake and a failed transfer in one view.
import assert from "node:assert/strict";
import { graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base] = process.argv.slice(2);
if (!base) throw Error("Pass the local game URL");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN, args: graphicsArgs("webgl2"),
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const url = new URL("/survey-window",base);
  await page.route(url.href,r => r.fulfill({contentType:"text/html",body:"<!doctype html><body>"}));
  await page.goto(url.href);
  const result = await page.evaluate(async () => {
    const {waterline,pavilionCamera} = await import("/lantern/waterline.js");
    const wait = () => new Promise(resolve => setTimeout(resolve,40));
    const target = document.createElement("canvas");
    target.width = 2172;
    target.height = 724;
    const c = target.getContext("2d");
    c.fillRect(0,0,2172,724);
    c.fillStyle = "#f00";
    c.fillRect(1078,0,16,724);
    c.globalCompositeOperation = "lighter";
    c.fillStyle = "#0f0";
    c.fillRect(0,383,2172,16);
    const field = await new Promise(resolve => target.toBlob(resolve));
    const counts = {}, load = window.fetch;
    let failed = false;
    window.fetch = async (input,...args) => {
      const name = new URL(input,location).pathname.split("/").pop();
      counts[name] = (counts[name] || 0) + 1;
      if (name === "castle.webp") return new Response(field);
      if (name === "orangery.webp" && counts[name] === 1) {
        failed = true;
        return new Response("",{status:503});
      }
      return load(input,...args);
    };
    const anchor = document.createElement("canvas");
    document.body.append(anchor);
    const sky = waterline({capture:true});
    async function render(camera,yaw = 0,seconds = null) {
      for (let n=0; n<300; ++n) {
        sky.draw(anchor,null,yaw,640,{camera,seconds});
        if (sky.ready()) {
          const gl = anchor.previousElementSibling.getContext("webgl2");
          const data = new Uint8Array(640*400*4);
          gl.readPixels(0,0,640,400,gl.RGBA,gl.UNSIGNED_BYTE,data);
          if (gl.getError() !== gl.NO_ERROR) throw Error("Window readback failed");
          for (let i=3; i<data.length; i+=4)
            if (data[i]!==255) throw Error("Hole in "+camera.hall.key+" at "+(i>>2));
          return data;
        }
        await wait();
      }
      throw Error("Timeout in "+camera.hall.key);
    }
    const centres = [];
    for (const [x,y,h,pitch] of [[0,0,41,0], [160,-171,34,0], [-160,89,41,0], [0,-110,41,28]]) {
      const data = await render(pavilionCamera("crown-keep",x,y,h,pitch));
      const end = 550-y;
      const u = 320-320*x/end, v = 200-pitch+320*(87-h)/end;
      function centre(at) {
        let weight = 0, sum = 0;
        for (let i=-10; i<=10; ++i) {
          const sample = at(i);
          weight += sample;
          sum += i*sample;
        }
        if (weight < 650) throw Error("Missing fiducial mark");
        return sum/weight+.5;
      }
      const p = 4*(640*Math.floor(v)+Math.floor(u));
      const horizontal = Math.floor(u)+centre(i=>data[p+i*4]);
      const vertical = Math.floor(v)+centre(i=>data[p+i*4*640+1]);
      if (Math.hypot(horizontal-u,vertical-v) > .8)
        throw Error("Misplaced skyline "+[u,v,horizontal,vertical]);
      centres.push([Math.round(horizontal),Math.round(vertical)]);
    }
    // A failed front must not put a different room in front of the deck.
    for (let i=0; !failed && i<150; ++i) {
      if (sky.approach("winter-garden")) throw Error("Stale view on failed visit");
      await wait();
    }
    if (!failed || sky.approach("winter-garden")) throw Error("Expected a failed visit");
    sky.approach("signal-yard");
    const cabin = pavilionCamera("signal-yard",0,-215,41);
    const quiet = await render(cabin,Math.PI);
    const wave = await render(cabin,Math.PI,1.9);
    const again = await render(cabin,Math.PI);
    let moved = 0;
    for (let i=0; i<wave.length; ++i) {
      if (Math.abs(quiet[i]-again[i])>1) throw Error("Unstable quiet wake");
      if (Math.abs(quiet[i]-wave[i])>15) {
        if (i>=640*200*4) throw Error("Reflected boat above the horizon");
        moved++;
      }
    }
    sky.approach("winter-garden");
    const garden = pavilionCamera("winter-garden",0,-92,41);
    for (const angle of [-Math.PI/2,0,Math.PI/2]) await render(garden,angle);
    for (const tilt of [-70,0,48]) await render(pavilionCamera("moonwake-ring",0,-57,41,tilt),1.1,1.2);
    return {centres,moved,counts};
  });
  assert.deepEqual(errors,[]);
  assert.ok(result.moved>1200,JSON.stringify(result));
  for (const name of ["castle","semaphore","waterline","wake"])
    assert.equal(result.counts[name+".webp"],1,name);
  assert.equal(result.counts["orangery.webp"],2);
  // A table can be in sight for many frames while the native engine
  // still draws the deck. Deny its assets and exercise both paths every
  // frame. A fallback draw isn't a fresh visit.
  await page.reload();
  const attempts = await page.evaluate(async () => {
    const {waterline,pavilionCamera} = await import("/lantern/waterline.js");
    const plate = waterline({capture:true});
    const anchor = document.body.appendChild(document.createElement("canvas"));
    const mask = new Uint8Array(640*400);
    const deck = { camera:{x:0,y:0,h:41},sky:false,facets:new Uint8Array(1024),finishes:1 };
    const key = "winter-garden";
    const assets = ["waterline","orangery","winter-garden-light","winter-garden-gleam","HCTILE"];
    const attempts = Object.fromEntries(assets.map(name=>[name,0]));
    const load = window.fetch;
    let outage = true;
    window.fetch = async (url,...args) => {
      const name = new URL(url,location).pathname.split("/").pop().replace(/\.webp$/,"");
      if (Object.hasOwn(attempts,name)) {
        ++attempts[name];
        if (outage) return new Response("",{status:503});
      }
      return load(url,...args);
    };
    const wait = () => new Promise(r=>setTimeout(r,35));
    for (let n=0;n<200;++n) {
      if (plate.approach(key)) throw Error("Premature glass while offline");
      plate.draw(anchor,mask,0,640,deck);
      await wait();
      if (n>=10 && Object.values(attempts).every(Boolean)) break;
    }
    if (!Object.values(attempts).every(x=>x===1))
      throw Error("Redundant or missing fetch on the threshold "+JSON.stringify(attempts));
    // Step back onto the promenade before returning to this very table.
    plate.draw(anchor,mask,0,640,deck);
    outage = false;
    for (let n=0;n<250;++n) {
      if (plate.approach(key)) {
        const camera = pavilionCamera(key,0,-98,41);
        if (plate.draw(anchor,null,0,640,{camera}) && plate.ready()) return attempts;
      } else plate.draw(anchor,mask,0,640,deck);
      await wait();
    }
    throw Error("The table did not recover "+JSON.stringify(attempts));
  });
  for (const [key,n] of Object.entries(attempts)) assert.equal(n,2,key);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({centres:result.centres,moved:result.moved,attempts}));
} finally {
  await browser.close();
}
