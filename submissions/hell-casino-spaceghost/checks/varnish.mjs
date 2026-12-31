// Reflect one red fixture in a known tile floor. Moving the observer by
// x must move its mirror image by -320*x/depth at the native resolution.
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
  const errors = [], warnings = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", msg => { if (msg.text().includes("Keeping the broad reflections")) warnings.push(msg.text()); });
  const url = new URL("/varnish-test", base);
  await page.route(url.href, r => r.fulfill({contentType:"text/html", body:"<!doctype html><body>"}));
  await page.goto(url.href);
  const {atlas, tile} = await page.evaluate(() => {
    const page = document.createElement("canvas");
    page.width = 512;
    page.height = 65;
    const ctx = page.getContext("2d");
    ctx.fillStyle = "black";
    ctx.fillRect(0,0,512,65);
    // Lamp (0,280,96), radius 600. Only red radiance. Ground at height 0.
    for (const [i,p] of [0,280,96,600].entries()) {
      const k = p*4 + (i === 3 ? 0 : 32768);
      ctx.fillStyle = "rgb("+[k%256,k>>8,i === 0 ? 120 : 0]+")";
      ctx.fillRect(i,0,1,1);
    }
    ctx.fillStyle = "rgb(255,128,0)";
    ctx.fillRect(0,1,64,64);
    const atlas = page.toDataURL().split(",")[1];
    page.width = page.height = 1024;
    ctx.fillStyle = "rgb(96,96,96)";
    ctx.fillRect(0,0,1024,1024);
    return {atlas, tile:page.toDataURL().split(",")[1]};
  });
  await page.route("**/HCTILE.webp", r => r.fulfill({contentType:"image/png", body:Buffer.from(tile,"base64")}));
  let visits = 0;
  await page.route("**/promenade-gleam.webp", r => ++visits === 1
    ? r.fulfill({contentType:"image/png", body:Buffer.from(atlas,"base64")}) : r.abort());
  const result = await page.evaluate(async () => {
    const {cartLights} = await import("/lantern/carrier.js");
    const {waterline} = await import("/lantern/waterline.js");
    const facets = new Uint8Array(1024), mask = new Uint8Array(640*400).fill(1);
    facets[5] = 2;
    let stamps = 0;
    const draw = WebGL2RenderingContext.prototype.drawArraysInstanced;
    WebGL2RenderingContext.prototype.drawArraysInstanced = function(...args) {
      stamps++;
      return draw.apply(this,args);
    };
    async function tour() {
      const anchor = document.createElement("canvas"), plate = waterline({capture:true});
      document.body.append(anchor);
      async function take(x, yaw, layer = 3, gleam, image) {
        facets[4] = layer;
        for (let i=0;i<250;++i) {
          plate.draw(anchor,mask,yaw,640,{facets,finishes:1<<(layer-1),camera:{x,y:0,h:48,gleam,image},sky:false});
          if (plate.ready()) {
            const gl = anchor.previousElementSibling.getContext("webgl2");
            const pixels = new Uint8Array(640*200*4);
            gl.readPixels(0,0,640,200,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
            if (gl.getError() || !pixels[3]) throw Error("Missing floor");
            return pixels;
          }
          await new Promise(done => setTimeout(done,40));
        }
        throw Error("Missing lighting response");
      }
      const start = await take(0,0);
      const n = stamps;
      await take(0,.25);
      if (stamps !== n) throw Error("Repainted reflection on turning");
      const right = await take(64,0);
      const carpet = await take(64,0,4);
      const draws = stamps-n;
      // Keep the eye, finish and mask fixed across arrival and departure.
      // The second tour withholds the room lights. The cart must still work.
      function lights(clear, yaw=0) {
        const shadows = cartLights({nav:{visible:()=>clear}}, {x:64,y:280,h:0,yaw});
        let step = shadows.next();
        while (!step.done) step = shadows.next();
        return step.value;
      }
      const rack = lights(true);
      const before = await take(64,0);
      const withCart = await take(64,0,3,rack);
      const lit = stamps;
      await take(64,.1,3,rack);
      if (stamps !== lit) throw Error("Repainted the cart on turning");
      const rug = await take(64,0,4,rack);
      const blocked = await take(64,0,3,lights(false));
      // Turn off all five bulbs, keeping their visibility maps. Check the
      // contact and the reflected brass 8 units below the virtual floor.
      const posts = [];
      for (const yaw of [0, Math.PI/2]) {
        const frame = lights(true, yaw);
        for (let i=0; i<5; ++i) for (let j=0; j<3; ++j)
          frame.atlas[4*(64*i+j)+2] = 0;
        for (const x of [0, 64]) {
          const plain = x ? before : start;
          const pixels = await take(x,0,3,frame);
          // With the lamps off, an occluded cart should leave contact
          // shadows alone. A transparent cloud stands in for a fully
          // occluded model. Do not move the eye between these captures.
          const pose = new Float32Array(16);
          pose.set([0,0,0,1,0,0,0,1,64,0,-280,1,0,0,0,1]);
          const vertices = new Int32Array(24);
          vertices[1] = 48*1024;
          vertices[3] = 3<<30;
          const table = {vertices,pose,moving:true,room:1};
          const deck = {panels:[],carrier:{vertices,pose,fitting:true},room:-2};
          for (const cloud of [table,deck]) {
            const shadow = await take(x,0,3,frame,cloud);
            let dark = 0;
            for (let i=0; i<shadow.length; ++i) {
              if (shadow[i]>plain[i]) throw Error("Duplicate cart profile at "+i);
              if (shadow[i]+4<plain[i]) ++dark;
            }
            if (!dark) throw Error("No cart contacts under the model");
          }
          const restored = await take(x,0,3,frame);
          if (restored.some((v,i)=>v!==pixels[i])) throw Error("Missing cart fallback");
          for (const end of [-63,63]) {
            const depth = 280+end*Math.sin(yaw);
            const u = Math.floor(320+320*(64+end*Math.cos(yaw)-x)/depth);
            const v = Math.floor(200-320*48/depth);
            const sample = (y,channel) => {
              const k = (640*y+u)*4+channel;
              return pixels[k]-plain[k];
            };
            const reflected = Math.floor(200-320*56/depth);
            let foot = 0;
            for (let y=v-1;y<=v+1;++y) foot = Math.min(foot,sample(y,0));
            posts.push([foot,sample(reflected,0),sample(reflected,2)]);
          }
        }
      }
      await take(64,0,3,rack);
      const gone = await take(64,0);
      if (rug.some((v,i) => v !== carpet[i])) throw Error("Cart on carpet");
      if (before.some((v,i) => v !== blocked[i] || v !== gone[i])) throw Error("Stray reflections");
      let reflections = 0;
      for (let i=1; i<before.length; i+=4) if (withCart[i]-before[i] >= 8) ++reflections;
      // Hold everything fixed except the 4th-order red coefficient.
      // One 8 x 2 x 2 Gaussian sits 64 units above the floor. A quarter
      // turn around Z must swap its long and short axes in the mirror.
      async function probe(x, spin, band) {
        const vertices = new Int32Array(24);
        const bytes = new Uint8Array(vertices.buffer);
        vertices[1] = 64*1024;
        vertices[3] = (3<<30) | (spin ? 511 : 0);
        bytes.set([127,105,105,255,130,128,128,0],16);
        bytes.fill(128,24);
        bytes[24+19*3] = band;
        const pose = new Float32Array(40);
        pose.set([0,0,-280,1,0,0,0,1]);
        return take(x,0,3,undefined,{vertices,pose});
      }
      const mirror = [];
      for (const [x,spin] of [[0,false],[64,true]]) {
        const dark = await probe(x,spin,128);
        const bright = await probe(x,spin,255);
        let ox=0,oy=0,xx=0,yy=0,mass=0, peak=0;
        for (let i=0;i<bright.length;++i) {
          const gain = bright[i]-dark[i];
          if (!gain) continue;
          if (gain<0 || i%4) throw Error("A red harmonic affected another channel");
          const a=(i/4)%640+.5, b=Math.floor(i/2560)+.5;
          mass+=gain;
          ox+=gain*a;
          oy+=gain*b;
          xx+=gain*a*a;
          yy+=gain*b*b;
          peak=Math.max(peak,gain);
        }
        ox/=mass;
        oy/=mass;
        mirror.push({x:ox,y:oy,xx:xx/mass-ox*ox,yy:yy/mass-oy*oy,mass,peak});
      }
      const bare = await take(64,0);
      if (bare.some((v,i)=>v!==right[i])) throw Error("Departed stand still visible");
      plate.hide();
      return {start,right,carpet,draws,reflections,posts,mirror};
    }
    const lit = await tour(), plain = await tour();
    if (lit.carpet.some((v,i) => v !== plain.carpet[i])) throw Error("Gloss on carpet");
    function focus(image, reference) {
      // Locate the core, excluding the deliberately broader penumbra.
      let peak = 0, count = 0, x = 0, y = 0;
      for (let i=0;i<image.length;i+=4) peak = Math.max(peak,image[i]-reference[i]);
      for (let i=0;i<image.length;i++) {
        const diff = image[i]-reference[i];
        if (diff === 0) continue;
        if (diff < 0 || i%4) throw Error("The red fixture affected another channel");
        if (diff < .86*peak) continue;
        x += ((i/4)%640+.5)*diff;
        y += (Math.floor(i/(640*4))+.5)*diff;
        count += diff;
      }
      return {x:x/count, y:y/count, count,peak};
    }
    return {first:focus(lit.start,plain.start), second:focus(lit.right,plain.right),
      moved:lit.draws, unlit:plain.draws, reflections:[lit.reflections,plain.reflections],
      posts:[...lit.posts,...plain.posts],mirror:[lit.mirror,plain.mirror]};
  });
  console.log(JSON.stringify(result));
  assert.deepEqual(errors,[]);
  assert.equal(visits,2);
  for (const pair of result.mirror) {
    for (const [j,spot] of pair.entries()) {
      assert(spot.peak>5 && spot.mass>500);
      assert(Math.abs(spot.x-(320-320*64*j/280))<4);
      assert(Math.abs(spot.y-(200-320*112/280))<5);
      assert(j ? spot.yy>2*spot.xx : spot.xx>2*spot.yy);
    }
  }
  assert.equal(warnings.length,1);
  assert.equal(result.moved,1);
  assert.equal(result.unlit,0);
  for (const n of result.reflections) assert(n>250);
  for (const [contact,red,blue] of result.posts) {
    assert(contact < -5, "Missing contact under the post");
    assert(red > 10 && red > blue, "Missing brass reflection");
  }
  for (const [pos,offset] of [[result.first,0],[result.second,64]]) {
    assert(pos.peak>35 && pos.count>2000 && Math.abs(pos.x-(320-320*offset/280))<6);
    assert(Math.abs(pos.y-(200-320*(48+96)/280))<7);
  }
} finally {
  await browser.close();
}
