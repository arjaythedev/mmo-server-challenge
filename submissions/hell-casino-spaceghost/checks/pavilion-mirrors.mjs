// Verify the actual SPZ samples independently of the direct-view renderer.
// A bridge URL adds the GPU checks for the three table rooms, both rings, the quays and the stairs.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { hallCloud, stairCloud } from "../web/lantern/mirror-cloud.js";
import { visibleTreads } from "../web/lantern/silver.js";
import { graphicsArgs } from "./graphics.mjs";

// Sample the full gallery, including diagonal views over the inside
// edges of risers. A candidate pass may paint extra boards, but every
// horizontal hit on the wood must have its height in the draw list.
function checkTreads() {
  let hits = 0, skipped = 0;
  for (const side of [-1,1]) for (const d of [3,114,128,137,180,217,235,271,356,472]) {
    const y = side*d;
    const h = 41-8*[128,160,192,224,256].filter(edge => d>edge).length;
    for (const x of [-180,0,114]) for (let turn=0; turn<16; ++turn) {
      const yaw = Math.PI*turn/8;
      const s = Math.sin(yaw), c = Math.cos(yaw);
      const mask = visibleTreads(x,y,h,yaw);
      if (mask!==63) ++skipped;
      for (let row=0; row<30; ++row) for (let col=0; col<96; ++col) {
        const lateral = (col+.5)/48-1;
        const north = c-s*lateral;
        for (let k=0; k<=5; ++k) {
          const t = (h+8*k)*48/(29.5-row);
          const v = Math.abs(y+north*t);
          if (v>(k===5 ? 576 : 128+32*k)) continue;
          const u = Math.abs(x+(s+c*lateral)*t);
          if (u>=65 && u<=223 && (!k || v>=96+32*k)) {
            hits |= 1<<k;
            if (!(mask & (1<<k))) throw Error("Culled visible tread "+[k,x,y,h,yaw]);
          }
          break;
        }
      }
    }
  }
  assert.equal(hits,63);
  assert.ok(skipped>0);
}
checkTreads();

const rooms = ["crown-keep","signal-yard","winter-garden","boiler-ring","moonwake-ring",
  "bonded-freight","dead-letter-quay"];
const visible = {};
async function compare(...keys) {
  const archives = await Promise.all(keys.map(key =>
    readFile(new URL("../web/lantern/"+key+".spz",import.meta.url))));
  const stairs = keys.length === 2;
  const vertices = await (stairs ? stairCloud(...archives) : hallCloud(archives[0]));
  const bytes = Buffer.from(vertices.buffer);
  const sources = archives.map(source => gunzipSync(source));
  const rows = [];
  for (const raw of sources) {
    const count = raw.readUInt32LE(8);
    for (let i=0; i<count; ++i) {
      const h = raw.readIntLE(19+i*9,3);
      let height = 0;
      if (stairs) {
        const d = Math.abs(raw.readIntLE(22+i*9,3))/64;
        for (const edge of [128,160,192,224,256]) if (d>edge) height -= 8;
      }
      if (h>64*height+51) rows.push({raw,count,i,h});
    }
  }
  rows.sort((a,b) => b.h-a.h);
  assert.equal(bytes.length,96*rows.length);
  for (let j=0; j<rows.length; ++j) {
    const {raw,count,i} = rows[j], k = 24*j;
    for (let d=0;d<3;++d) assert.equal(vertices[k+d],raw.readIntLE(16+i*9+d*3,3)*16);
    assert.equal(vertices[k+3],raw.readInt32LE(16+16*count+4*i));
    assert.equal(vertices[k+4]&0xffffff,raw.readUIntLE(16+13*count+3*i,3));
    assert.equal(vertices[k+4]>>>24,raw[16+9*count+i]);
    assert.equal(vertices[k+5],raw.readUIntLE(16+10*count+3*i,3));
    const old = 16+20*count+72*i, now = j*96+24;
    assert.equal(bytes.compare(raw,old,old+72,now,now+72),0,"SH4 coefficients");
  }
  return rows.length;
}
for (const key of rooms) visible[key] = await compare(key);
visible.lantern = await compare("gilt-stair","moon-deck");
console.log("Reflected Gaussians",visible);

const one = Buffer.alloc(16+92);
one.write("NGSP");
one.writeUInt32LE(3,4);
one.writeUInt32LE(1,8);
one[12] = 4;
one[13] = 12;
await assert.rejects(hallCloud(gzipSync(one)),/Empty/);
one[13] = 16;
await assert.rejects(hallCloud(gzipSync(one)),/Unsupported/);
one[13] = 12;
one.writeUInt32LE(500001,8);
await assert.rejects(hallCloud(gzipSync(one)),/Unsupported/);

const [base,backend = "webgl2"] = process.argv.slice(2);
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
    const url = new URL("/mirror-test",base);
    await page.route(url.href,r => r.fulfill({ contentType:"text/html",body:"<!doctype html><body>" }));
    await page.goto(url.href);
    const coverage = await page.evaluate(async ({rooms,visible,backend}) => {
      const [{landing},{standFrame},{waterline,pavilionCamera,stairCamera}] = await Promise.all([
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
      function quay(key,x,y) {
        d._casino_ring(1,0);
        const north = key==="dead-letter-quay" ? 2240 : 0;
        const h = d._casino_pose(4800+x,north+y,90);
        d._casino_frame(2048|4096);
        if (!d._casino_floor()) throw Error("No native quay surfaces");
        const take = (ptr,n) => new Uint8Array(d.HEAPU8.buffer,ptr,n).slice();
        return { h, mask:take(d._casino_floor(),640*400), facets:take(d._casino_facets(),1024),
          finishes:d._casino_finishes() };
      }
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
        throw Error("Surface didn't load for "+(camera.hall?.key || "lantern"));
      }
      // Project a single Gaussian onto a mask containing one floor.
      // The map's north wall at y=768 must completely obscure a sample
      // placed beyond it, even though its reflection would land inside.
      async function probe(key,x,y,z,target,blocked=false) {
        const eye = pavilionCamera(key,x,y,z+48);
        const layer = z===6 || z===12 ? 2 : 6;
        const stage = {mask:new Uint8Array(640*400).fill(1),
          facets:new Uint8Array(1024),finishes:1<<(layer-1)};
        stage.facets.set([layer,2,z,0],4);
        async function tint(red) {
          const vertices = new Int32Array(24);
          const bytes = new Uint8Array(vertices.buffer);
          vertices.set([x*1024,(z+64)*1024,-target*1024,3<<30]);
          bytes.set([109,109,109,255,red,128,128,0],16);
          bytes.fill(128,24);
          const pose = new Float32Array([0,0,0,1,0,0,0,1]);
          return read({...eye,image:{room:eye.hall.id,vertices,pose}},stage);
        }
        const a=await tint(0), b=await tint(255);
        let light=0, at=0;
        for (let i=0; i<a.length; ++i) {
          const gain = b[i]-a[i];
          if (!gain) continue;
          if (i%4 || gain<0 || blocked) throw Error("Light leaked at "+[key,x,y,z,target,i]);
          light += gain;
          at += gain*(Math.floor(i/2560)+.5);
        }
        const expect = 200 - 320*(48+64)/(target-y);
        if (!blocked && (!light || Math.abs(at/light-expect)>2))
          throw Error("Reflected height "+[key,z,at/light,expect]);
      }
      // A change of resolution can happen without a step or turn.
      // Keep the very same frame, then return to the first density.
      async function resize(camera,stage,yaw,shape) {
        const before = await read(camera,stage,yaw);
        const gl = anchor.previousElementSibling.getContext("webgl2");
        const allocate = gl.texImage2D, sizes = [];
        gl.texImage2D = function(...args) {
          if (this.getParameter(this.ACTIVE_TEXTURE)===this.TEXTURE13 && args.length===9)
            sizes.push(args[3],args[4]);
          return allocate.apply(this,args);
        };
        try {
          floor.draw(anchor,stage?.mask,yaw,3840,{camera,sky:false,...stage});
          if (gl.drawingBufferWidth!==3840 || gl.getError()) throw Error("Resize failed");
          if (camera.image.room>0 && camera.image.room<=5) {
            // A small turn can reuse a cropped atlas. A turn the
            // other way must project again. Compare the same view
            // on both sides of the bearing cache boundary.
            function turn(angle) {
              floor.draw(anchor,stage?.mask,angle,3840,{camera,sky:false,...stage});
              const pixels = new Uint8Array(3840*256*4);
              gl.readPixels(0,144,3840,256,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
              if (gl.getError() || gl.isContextLost()) throw Error("Turn failed");
              return pixels;
            }
            const reused = turn(yaw+.1745);
            turn(yaw-.8);
            const fresh = turn(yaw+.1745);
            if (fresh.some((v,i)=>v!==reused[i])) throw Error("Reflection clipped on turn");
          }
          const after = await read(camera,stage,yaw);
          if (after.some((v,i)=>v!==before[i])) throw Error("Stale reflection after resize");
          if (sizes.join()!==shape) throw Error("Unexpected mirror sizes "+sizes+" for "+shape);
        } finally {
          gl.texImage2D = allocate;
        }
      }
      const coverage = {};
      try {
        let prior;
        // Return to the first room while its splat mesh is still cached.
        for (const key of [rooms[0],rooms[3],rooms[0],rooms[1],rooms[2],rooms[5],rooms[6],rooms[4]]) {
          const wide = key === "bonded-freight" || key === "dead-letter-quay";
          const y = wide ? -324 : key.endsWith("-ring") ? -82 : -205;
          await view.select(key,[0,y,41,0,1280,800,1]);
          if (prior && standFrame(anchor,prior)) throw Error("Previous room still present");
          prior = key;
          const frame = standFrame(anchor,key);
          if (anchor.width <= 960) {
            if (frame) throw Error("Software device allocated a reflection");
            coverage[key] = "software";
            continue;
          }
          if (frame?.vertices.length !== visible[key]*24) throw Error("Missing cloud for "+key);
          const delta = async x => {
            const stage = wide && quay(key,x,y);
            const eye = pavilionCamera(key,x,y,stage ? stage.h : 41);
            const a = await read(eye,stage);
            const b = await read({...eye,image:frame},stage);
            let changed = 0;
            const diffs = new Int16Array(a.length);
            for (let i=0;i<a.length;++i) {
              if (a[i]===b[i]) continue;
              if (i%4===3 || i>=640*200*4 || !a[i-i%4+3]) throw Error("Reflection outside floor");
              if (stage) {
                const pixel = i>>2;
                const code = stage.mask[(pixel%640)*400+399-Math.floor(pixel/640)];
                if (stage.facets[4*code+1] !== 2) throw Error("Painted outside a quay floor");
              }
              changed++;
              diffs[i] = b[i]-a[i];
            }
            if (changed < 1000) throw Error("No floor reflection for "+key);
            return {changed,diffs};
          };
          const a = await delta(0), moved = await delta(29), again = await delta(0);
          if (!moved.diffs.some((v,i)=>Math.abs(v-a.diffs[i])>4)) throw Error("Static reflection");
          if (again.diffs.some((v,i)=>Math.abs(v-a.diffs[i])>1)) throw Error("Unstable reflection");
          if (wide) {
            await probe(key,0,416,0,704);
            await probe(key,0,416,0,920,true);
            await probe(key,0,-224,6,64);
            await probe(key,0,-148,12,200);
            if (key === "bonded-freight")
              for (const rise of [8,16,24]) await probe(key,-912-4*rise,0,rise,320);
          }
          if (!coverage[key]) {
            const stage = wide && quay(key,0,y);
            const eye = pavilionCamera(key,0,y,stage ? stage.h : 41);
            await resize({...eye,image:frame},stage,0,
              wide ? "3840,2304,1920,1152" : "2304,2304,1152,1152");
          }
          coverage[key] = a.changed;
        }
        // One continuous walk over both SPZ halves. Check every tread
        // on both sides of the seam. The centre runner stays matte.
        await view.select("lantern",[0,3424,41,0,1280,800,1]);
        const frame = standFrame(anchor,"lantern");
        if (anchor.width > 960) {
          if (frame?.vertices.length !== visible.lantern*24) throw Error("Missing stair cloud");
          for (const side of [-1,1]) {
            const levels = [0,0,0,0,0,0];
            for (const distance of [367,304,265,208,118,30]) {
              let step = 0;
              for (const edge of [128,160,192,224,256]) if (distance>edge) step++;
              const yaw = side>0 ? Math.PI : 0;
              const eye = stairCamera(19,side*(distance-3744),81-step*8);
              if (eye.y !== distance*side) throw Error("Discontinuous landing");
              const a = await read(eye,null,yaw);
              const b = await read({...eye,image:frame},null,yaw);
              if (distance===304) await resize({...eye,image:frame},null,yaw,"3072,2432,1536,1216");
              for (let row=0; row<400; ++row) for (let col=0; col<640; ++col) {
                const i = 4*(row*640+col);
                if (a[i+3] !== b[i+3]) throw Error("Landing alpha changed");
                if (a[i]===b[i] && a[i+1]===b[i+1] && a[i+2]===b[i+2]) continue;
                if (row>=200) throw Error("Reflection above landing floor");
                // Intersect the camera ray with each horizontal plane,
                // then test its bounds independently of the shaders.
                let k = 0;
                for (; k<=5; ++k) {
                  const t = (eye.h-40+8*k)*320/(199.5-row);
                  const y = Math.abs(distance-t);
                  const x = eye.x-side*t*(col-319.5)/320;
                  if (t<=0 || y>(k===5 ? 576 : 128+32*k)+.01) continue;
                  if (Math.abs(x)<64.99 || Math.abs(x)>223.01 || (k>0 && y<95.99+32*k))
                    throw Error("Reflection outside the wood "+[side,distance,k,x,y]);
                  ++levels[k];
                  break;
                }
                if (k>5) throw Error("No tread at reflected pixel");
              }
            }
            if (levels.some(n=>n<100)) throw Error("Missing tread "+levels);
            coverage[side===1 ? "moon-deck" : "gilt-stair"] = levels;
          }
        } else if (frame) throw Error("Software device allocated a stair cloud");
      } finally {
        view.dispose();
      }
      if (standFrame(anchor,"lantern") || errors.length) throw Error("Failed to release mirror");
      return coverage;
    },{rooms,visible,backend});
    assert.deepEqual(errors,[]);
    for (const key of [...rooms,"gilt-stair","moon-deck","belle"]) assert.equal(fetched.filter(f=>f===key+".spz").length,1,key);
    console.log("Floor-only RGB changes",backend,coverage);
  } finally {
    await browser.close();
  }
}
