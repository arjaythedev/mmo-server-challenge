// Exercise the projected relief at native patch scale and on a 4K display.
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
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const url = new URL("/die-test", base);
  await page.route(url.href, r => r.fulfill({contentType:"text/html", body:"<!doctype html><body>"}));
  await page.goto(url.href);
  const result = await page.evaluate(async () => {
    const {loadGratuity} = await import("/lantern/gratuity.js");
    const {coinLight} = await import("/lantern/bounce.js");
    const hand = await loadGratuity();
    const {canvas} = hand;
    // Read a copy. Repeated getImageData on the live canvas can cause
    // a switch to software image scaling halfway through the test.
    const copy = document.createElement("canvas");
    const ctx = copy.getContext("2d",{willReadFrequently:true});
    // Two samples have the same light overhead and behind the observer.
    // Move the incident light from their right side to their left.
    const samples = new Float32Array(2*21);
    for (const [i,s] of [[0,-1],[21,1]]) {
      samples.set([s*160,28,0],i);
      const faces = [.6+.12*s,.6-.12*s,.8,.6,.96,.5];
      samples.set(faces.flatMap(t=>[t,t,t]),i+3);
    }
    const fields = new Map([["promenade",{samples,radius:192}]]);
    const front = coinLight(fields,"promenade",160,0,41,0);
    const left = coinLight(fields,"promenade",160,0,41,Math.PI/2);
    if (!(front[0]>0 && left[0]>0 && front[2]>left[2] && front[3]>left[3]))
      throw Error("The key light did not follow the turn");
    const impressions = [];
    for (const scale of [4,7,8]) {
      copy.width = scale*184;
      copy.height = scale*136;
      ctx.globalCompositeOperation = "copy";
      function pose(x,quiet=false,toss=1) {
        hand.draw(toss,fields,"promenade",x,0,41,0,quiet,scale*640);
        ctx.drawImage(canvas,0,0);
        return ctx.getImageData(0,0,canvas.width,canvas.height).data;
      }
      const west = pose(-160);
      const east = pose(160);
      const still = pose(160,true), reverse = pose(-160,true);
      if (still.some((v,i)=>v!==reverse[i])) throw Error("Glint in reduced motion");
      if (pose(160).some((v,i)=>v!==east[i])) throw Error("Stale coin reflection");
      const released = pose(160,false,2);
      if (pose(-160,false,2).some((v,i)=>v!==released[i])) throw Error("Glint in the open palm");
      let pixels = 0, peak = 0, changed = 0;
      for (let i=0; i<west.length; ++i) {
        const diff = Math.abs(west[i]-east[i]);
        if (diff===0) continue;
        const x = (i>>2)%canvas.width/scale, y = Math.floor((i>>2)/canvas.width)/scale;
        if (x<23 || x>=63 || y>=40 || i%4===3) throw Error("Metal escaped the die");
        // The thumb crosses the face several pixels inside the lower rim.
        if (x>=41 && x<46 && y>=32) throw Error("Glint on the thumb");
        if (diff>12) ++pixels;
        peak = Math.max(peak,diff);
        changed += Math.abs(east[i]-still[i]);
      }
      impressions.push({scale,pixels,peak,changed});
    }
    // A uniform sky carries no information about the light direction.
    samples.fill(.45);
    if (coinLight(fields,"promenade",0,0,41,0)) throw Error("Glint in flat light");
    if (coinLight(undefined,"promenade",0,0,41,0)) throw Error("Glint without a light field");
    return impressions;
  });
  console.log(JSON.stringify(result));
  assert.deepEqual(errors,[]);
  for (const {scale,pixels,peak,changed} of result)
    assert(pixels>50*scale*scale && peak>32 && changed>20000);
} finally {
  await browser.close();
}
