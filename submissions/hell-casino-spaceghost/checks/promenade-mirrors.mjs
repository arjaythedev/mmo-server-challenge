// Node checks the reflection stream and the actual SPZ rows. A bridge
// URL adds GPU coverage against the MAP01 floor mask and signed heights.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { deckReflections } from "../web/lantern/deck-reflections.js";
import { tileCloud } from "../web/lantern/mirror-cloud.js";
import { deckFrame, receiveStand } from "../web/lantern/stand-frame.js";
import { promenade } from "../web/lantern/stream.js";
import { tiles } from "../web/lantern/tiles.js";
import { parlors } from "../web/lantern/fittings.js";
import { graphicsArgs } from "./graphics.mjs";

const tick = () => new Promise(done => setImmediate(done));
async function lifetime() {
  const canvas = {}, log = [], queue = [];
  const publish = frame => {
    log.push([frame.tile,!!frame.vertices]);
    receiveStand(canvas,frame);
  };
  const coat = deckReflections({name:"deck/0_0",bytes:new Uint8Array([31])},
    publish,bytes => new Promise(done => queue.push({bytes,done})));
  const tile = {x:0,y:0,count:100,key:"0_0"};
  const a = {}, b = {}, mesh = new Map();
  const first = await coat.source("deck/0_0");
  assert.equal(first[0],31);
  coat.retain(a,tile,first);
  mesh.set(tile.key,a);
  coat.presented(mesh,0,0);
  assert.equal(coat.ready(),false);
  // Cancel during decompression, then revisit the very same tile.
  coat.release(a);
  coat.retain(b,tile,new Uint8Array([71]));
  mesh.set(tile.key,b);
  coat.presented(mesh,0,0);
  queue.shift().done(new Int32Array(24));
  await tick();
  assert.equal(log.length,0);
  assert.equal(queue[0].bytes[0],71);
  queue.shift().done(new Int32Array(48));
  await tick();
  const panel = deckFrame(canvas);
  assert.equal(panel.panels[0].vertices.length,48);
  receiveStand(canvas,{kind:"harp",pose:new Float32Array(8),vertices:new Int32Array(24)});
  const combined = deckFrame(canvas,"harp");
  assert.equal(combined.live.kind,"harp");
  assert.equal(panel.panels,combined.panels);
  coat.presented(mesh,1,1);
  assert.equal(deckFrame(canvas,"harp"),combined);
  assert.equal(coat.ready(),true);
  coat.release(b);
  assert.equal(deckFrame(canvas),undefined);
  assert.equal(deckFrame(canvas,"harp"),combined.live);
  assert.deepEqual(log,[["0_0",true],["0_0",false]]);

  // Reverse one sector before and after its first presentation.
  // A previously hidden mesh earns no space until it was drawn.
  const frames = [];
  const area = deckReflections(null,m => frames.push([m.tile,!!m.vertices]),async () => new Int32Array(24));
  const near = {visible:true}, across = {visible:false}, other = {visible:true};
  const set = new Map([["near",near],["across",across],["other",other]]);
  area.retain(near,{key:"near",count:350000,x:0,y:0},first);
  area.retain(across,{key:"across",count:320000,x:128,y:0},first);
  area.retain(other,{key:"other",count:300000,x:256,y:0},first);
  area.presented(set,0,0);
  await tick();
  assert.deepEqual(frames,[["near",true],["other",true]]);
  near.visible=false;
  across.visible=true;
  area.presented(set,24,0);
  await tick();
  assert.deepEqual(frames.slice(2),[["near",false],["across",true]]);
  area.presented(set,3392,0);
  assert.deepEqual(frames.slice(4),[["other",false],["across",false]]);

  // For a stationary guest, new music poses don't mean new tiles.
  let updates = 0;
  const direct = {
    source:async () => first, retain() {}, release() {}, ready:() => true,
    presented() { ++updates; },
  };
  const make = name => {
    const count=tiles.find(([a,b])=>name==="deck/"+a+"_"+b)[2];
    return {numSplats:count, splats:{getNumSh:()=>4}, position:{set(){}}, dispose(){}};
  };
  const deck = promenade({add(){},remove(){}},make,()=>{},false,direct);
  await deck.prime(0,-165);
  deck.update(0,-165,0);
  await tick();
  deck.presented();
  for (let i=0;i<40;++i) {
    deck.update(0,-165,.0001*i);
    deck.presented();
  }
  assert.equal(updates,1);
  deck.update(0,-165,Math.PI);
  await tick();
  deck.presented();
  assert.equal(updates,2);
  deck.dispose();

  // Cancellation before SplatMesh exists must abort the request.
  let cancelled = 0;
  const stalled = {
    source(name,signal) {
      return new Promise((ok,fail) => signal.addEventListener("abort",() => {
        cancelled++;
        fail(signal.reason);
      }));
    },
  };
  const stream = promenade({},() => assert.fail("stale mesh"),()=>{},false,stalled);
  const pending = stream.prime(0,-165);
  stream.dispose();
  await pending;
  assert.equal(cancelled,1);
}

async function verify(key,count) {
  const bytes = await readFile(new URL("../web/lantern/deck/"+key+".spz",import.meta.url));
  const packed = await tileCloud(bytes);
  const raw = gunzipSync(bytes);
  assert.equal(raw.readUInt32LE(8),count);
  const rows = [];
  for (let i=0;i<count;++i) if (raw.readIntLE(19+9*i,3)>-36*64+51) rows.push(i);
  rows.sort((a,b)=>raw.readIntLE(19+9*b,3)-raw.readIntLE(19+9*a,3));
  assert.equal(packed.length,24*rows.length);
  const data = Buffer.from(packed.buffer);
  for (let j=0; j<rows.length; ++j) {
    const i=rows[j], at=24*j;
    for (let k=0; k<3; ++k)
      assert.equal(packed[at+k],raw.readIntLE(16+9*i+3*k,3)*16);
    assert.equal(packed[at+3],raw.readInt32LE(16+16*count+4*i));
    assert.equal(packed[at+4]&0xffffff,raw.readUIntLE(16+13*count+3*i,3));
    assert.equal(packed[at+4]>>>24,raw[16+9*count+i]);
    assert.equal(packed[at+5],raw.readUIntLE(16+10*count+3*i,3));
    const src=16+20*count+72*i, dst=96*j+24;
    assert.equal(data.compare(raw,src,src+72,dst,dst+72),0,"SH4");
  }
  return rows.length;
}

await lifetime();
const [base,backend="webgpu"] = process.argv.slice(2);
if (!base) {
  let count = 0;
  for (const [x,y,n] of tiles) count += await verify(x+"_"+y,n);
  for (const [,,group] of parlors)
    for (const [key,,,,n] of group) count += await verify(key,n);
  console.log("Promenade reflection instances",count);
}
if (base) {
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
  const browser = await chromium.launch({
    executablePath:process.env.CHROME_BIN, args:graphicsArgs(backend),
  });
  try {
    const page = await browser.newPage();
    const errors = [], fetched = [];
    page.on("pageerror",e => errors.push(e.message));
    page.on("request", req => {
      const file = new URL(req.url()).pathname.split("/").pop();
      if (file.endsWith(".spz")) fetched.push(file);
    });
    const url = new URL("/promenade-test",base);
    await page.route(url.href,r => r.fulfill({ contentType:"text/html",body:"<!doctype html><body>" }));
    await page.goto(url.href);
    const coverage = await page.evaluate(async ({backend}) => {
      const [{landing},{deckFrame},{waterline}] = await Promise.all([
        import("/lantern/paint.js"), import("/lantern/stand-frame.js"), import("/lantern/waterline.js"),
      ]);
      const anchor = document.createElement("canvas");
      document.body.append(anchor);
      const floor = waterline({capture:true});
      const errors = [];
      const view = await landing(anchor,backend==="webgpu",() => errors.push("lost"),{capture:true});
      if (view.backend !== backend) throw Error("Wrong backend "+view.backend);
      const pause = () => new Promise(done => setTimeout(done,40));
      const [{default:createDoom},{resources},{mapBytes}] = await Promise.all([
        import("/doom/engine.js"), import("/doom/resources.js"), import("/map.js"),
      ]);
      const [d,wad] = await Promise.all([createDoom(),resources(mapBytes)]);
      d.FS.writeFile("/doom2.wad", new Uint8Array(wad));
      d._casino_boot();
      if (!d._casino_tick()) throw Error("No MAP01");
      async function read(camera,stage,yaw=0) {
        for (let i=0; i<250; ++i) {
          floor.draw(anchor,stage?.mask,yaw,640,{camera,sky:false,...stage});
          if (!floor.ready()) { await pause(); continue; }
          const gl = anchor.previousElementSibling.getContext("webgl2");
          const data = new Uint8Array(640*400*4);
          gl.readPixels(0,0,640,400,gl.RGBA,gl.UNSIGNED_BYTE,data);
          if (gl.getError() || gl.isContextLost()) throw Error("Surface read failed");
          return data;
        }
        throw Error("Surface didn't load for "+[camera.x,camera.y]);
      }
      // Face east along each stair. A single red splat projects
      // to the middle of the tread from 48 units above its boards.
      async function tread(z,y) {
        const mask = new Uint8Array(640*400).fill(1);
        const facets = new Uint8Array(1024);
        const layer = z>0 ? 2 : 6;
        facets.set([layer,2,z&255,(z>>8)&255],4);
        const stage = {mask,facets,finishes:1<<(layer-1)};
        async function color(red) {
          const vertices = new Int32Array(24);
          const bytes = new Uint8Array(vertices.buffer);
          vertices.set([144*1024,(z+64)*1024,-y*1024,3<<30]);
          bytes.set([109,109,109,255,red,128,128,0],16);
          bytes.fill(128,24);
          const pose = new Float32Array([0,0,0,1,0,0,0,1]);
          const image = {room:-2,panels:[{vertices,pose}]};
          return read({x:-144,y,h:z+48,image},stage,Math.PI/2);
        }
        const a = await color(0), b = await color(255);
        let gain = 0, moment = 0;
        for (let i=0; i<a.length; i+=4) {
          const delta = b[i]-a[i];
          gain += delta;
          moment += delta*(Math.floor(i/2560)+.5);
        }
        if (gain<=0 || Math.abs(moment/gain-(200-320*112/288))>2)
          throw Error("Incorrect projection "+[z,gain,moment/gain]);
      }

      // A moving stand uses a separate, scissored patch of the same
      // texture. Retain the deck and verify it after two stand poses.
      async function duet() {
        const mask = new Uint8Array(640*400).fill(1);
        const facets = new Uint8Array(1024);
        facets.set([3,2,0,0],4);
        const stage = {mask,facets,finishes:4};
        const pose = new Float32Array([0,0,0,1,0,0,0,1]);
        function sample(x,y,z,red,green) {
          const data = new Int32Array(24);
          data.set([x*1024,z*1024,-y*1024,3<<30]);
          const raw = new Uint8Array(data.buffer);
          raw.set([109,109,109,255,red,green,128,0],16);
          raw.fill(128,24);
          return data;
        }
        const panels = [{vertices:sample(148,137,64,255,19),pose}];
        const vertices = sample(0,0,42,0,255);
        const moving = y => ({vertices,pose:new Float32Array([90,0,-y,1,0,0,0,1])});
        const snap = live => read({x:-144,y:128,h:48,image:{room:-2,panels,live}},stage,Math.PI/2);
        // A pause or a resize can change the projection density
        // without changing the panels, pose, eye position or view angle.
        const eye = {x:-144,y:128,h:48,image:{room:-2,panels}};
        const low = await read(eye,stage,Math.PI/2);
        const gl = anchor.previousElementSibling.getContext("webgl2");
        const allocate = gl.texImage2D, sizes = [];
        gl.texImage2D = function(...args) {
          if (this.getParameter(this.ACTIVE_TEXTURE)===this.TEXTURE13 && args.length===9)
            sizes.push(args[3],args[4]);
          return allocate.apply(this,args);
        };
        // At 4K a moved instrument may reuse the deck's large projection.
        // Read a small patch around its first reflection. Leaving the deck
        // untouched must still clear the entire old instrument.
        function patch(live) {
          const camera = {...eye,image:{...eye.image,live}};
          floor.draw(anchor,mask,Math.PI/2,3840,{camera,sky:false,...stage});
          const pixels = new Uint8Array(128*128*4);
          const scale = 1920/(90-camera.x);
          const u = Math.round(1920+(camera.y-98)*scale);
          const v = Math.round(1200-(camera.h+42)*scale);
          gl.readPixels(u-64,v-64,128,128,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
          if (gl.drawingBufferWidth!==3840 || gl.getError()) throw Error("Resize failed");
          return pixels;
        }
        let base;
        try {
          const clear = patch();
          const left = patch(moving(98));
          const right = patch(moving(190));
          if (!left.some((v,i)=>i%4===1 && v>clear[i]+4))
            throw Error("No high resolution reflection");
          if (right.some((v,i)=>v!==clear[i])) throw Error("Trail on turning");
          base = await read(eye,stage,Math.PI/2);
        } finally {
          gl.texImage2D = allocate;
        }
        if (sizes.join()!=="3200,2048,2432,1280") throw Error("Unexpected mirror sizes "+sizes);
        if (base.some((v,i)=>v!==low[i])) throw Error("Stale lighting after resize");
        const a = await snap(moving(98));
        const b = await snap(moving(190));
        const c = await snap();
        let green = 0, travel = 0;
        for (let i=1; i<base.length; i+=4) {
          green += Math.max(0,a[i]-base[i]);
          travel += Math.abs(a[i]-b[i]);
          for (let k=i-1;k<=i+2;k++) if (c[k]!==base[k])
            throw Error("Instrument left a trail at "+k);
        }
        if (!green || !travel) throw Error("Missing instrument over deck "+[green,travel]);
      }

      const result = [];
      try {
        const pose = [0,-165,41,0,1280,800,1];
        await view.select("promenade",pose);
        if (anchor.width<=960) {
          if (deckFrame(anchor)) throw Error("Software deck acquired a mirror");
          return "software";
        }
        for (const [z,y] of [[0,128],[12,2592],[24,2656],[-12,-2528],[-24,-2592],[-36,-2656]])
          await tread(z,y);
        await duet();
        for (const [x,y,yaw] of [[0,-165,0],[60,-165,0],[0,-165,0],
              [0,2350,0],[0,-2320,Math.PI],[-1270,-690,Math.PI]]) {
          const h = d._casino_pose(x,y,90-yaw*180/Math.PI);
          d._casino_frame(2048|4096);
          const take=(ptr,n)=>new Uint8Array(d.HEAPU8.buffer,ptr,n).slice();
          const stage={mask:take(d._casino_floor(),640*400),facets:take(d._casino_facets(),1024),
            finishes:d._casino_finishes()};
          for(let i=0;;i++) {
            view.draw(x,y,h,yaw,1280,800,1);
            if (view.stats().complete) break;
            if (i===600) throw Error("Waiting on promenade "+[x,y]);
            await pause();
          }
          const image = deckFrame(anchor);
          if (!image?.panels.length) throw Error("Missing deck light "+[x,y]);
          const n = image.panels.reduce((total,p)=>total+p.vertices.length/24,0);
          if (n>655360) throw Error("Tile budget exceeded");
          const a = await read({x,y,h},stage,yaw);
          const b = await read({x,y,h,image},stage,yaw);
          const changed = {};
          for (let i=0;i<a.length;i++) if (a[i]!==b[i]) {
            const pixel=i>>2;
            const code = stage.mask[(pixel%640)*400+399-Math.floor(pixel/640)];
            const off = 4*code;
            const z = (stage.facets[off+2]<<16|stage.facets[off+3]<<24)>>16;
            if (i%4===3 || stage.facets[off+1]!==2 || ![1,2,3,6].includes(stage.facets[off]))
              throw Error("Changed a wall or matte finish "+[x,y,code,i]);
            changed[z]=(changed[z]||0)+1;
          }
          if (!Object.keys(changed).length) throw Error("No reflection "+[x,y]);
          result.push({x,y,n,changed});
        }
        if (result[0].changed[0]!==result[2].changed[0]) throw Error("Changed on return");
      } finally {
        view.dispose();
      }
      if (deckFrame(anchor) || errors.length) throw Error("Failed to release tiles");
      return result;
    },{backend});
    assert.deepEqual(errors,[]);
    assert.equal(fetched.filter(name=>name==="0_0.spz").length,1,"first tile fetched twice");
    console.log("Promenade",backend,JSON.stringify(coverage));
  } finally {
    await browser.close();
  }
}
