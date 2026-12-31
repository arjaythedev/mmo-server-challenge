// Compare two compatible Doom builds on the same floor with the same passengers.
// No game sessions or bot processes are involved. Run this on a local bridge.
import { readFile } from "node:fs/promises";
import { graphicsArgs } from "../../checks/graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, reference, option] = process.argv.slice(2);
if (!reference) throw Error("Supply the game URL and the earlier engine.wasm");
const prior = await readFile(reference);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: graphicsArgs("classic"),
});
try {
  const p = await browser.newPage();
  const url = new URL("overdraw-test", base);
  await p.route(url.href, r => r.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await p.route("**/reference.wasm", r => r.fulfill({ contentType: "application/wasm", body: prior }));
  await p.goto(url.href);
  const summary = await p.evaluate(async option => {
    const wardrobe = option === "--wardrobe" ? "forward" : option === "--wardrobe-reverse" ? "reverse" : null;
    const [{ default: createDoom }, { resources }, { mapBytes, deck }] = await Promise.all([
      import("/doom/engine.js"), import("/doom/resources.js"), import("/map.js"),
    ]);
    const wad = new Uint8Array(await resources(mapBytes));
    const builds = [];
    for (const path of ["/reference.wasm", "/doom/engine.wasm"]) {
      const wasmBinary = await (await fetch(path)).arrayBuffer();
      const d = await createDoom({ wasmBinary });
      d.FS.writeFile("/doom2.wad", wad);
      d._casino_boot();
      if (!d._casino_tick()) throw Error("No MAP01");
      d._casino_pose(0, -165, 90);
      d._casino_frame(6);
      builds.push(d);
    }
    const [old, current] = builds;
    const attempts = [];
    // Mode 2046 requests the wider search with all sheets available.
    // Engines predating that mode ignore the additional bit. A changed
    // choice of actors can change the backing pixels but never the mask.
    if (wardrobe) {
      let last = 0;
      for (const [n, room, samples] of [
        [8,"room",120], [128,"floor",80], [512,"room",55], [1024,"floor",33],
        [1500,"room",36], [2048,"desk",24], [4096,"room",18], [600,"group",24],
        [16384,"floor",8], [28000,"room",21], [65536,"pile",9],
      ]) {
        let seed = 413497;
        const random = () => ((seed = (Math.imul(seed,1664525)+1013904223) >>> 0) / 4294967296);
        for (let i=0; i<n; ++i) {
          const a = random()*2*Math.PI, r = Math.sqrt(random());
          let x = Math.round(Math.cos(a)*r*375), y = Math.round(Math.sin(a)*r*170+72);
          if (room === "desk") { x = Math.round(x*.17); y = Math.round(y*.15)-48; }
          if (room === "group") { x = Math.round(x*.09); y = Math.round(y*.1)-100; }
          if (room === "floor") { x = Math.round(x*2.1); y = Math.round(y*1.9)-35; }
          if (room === "pile") { x = 0; y = 120; }
          for (const d of builds) d._casino_peer(i,x,y,1,i+1);
        }
        for (let i=n; i<last; ++i) for (const d of builds) d._casino_peer(i,0,0,0,0);
        last = n;
        let silhouette;
        function survey(d) {
          d._casino_pose(0,-165,90);
          d._casino_frame(2046);
          d._casino_frame(2046);
          const mask = new Uint8Array(d.HEAPU8.buffer, d._casino_sprite_mask(), 640*400);
          const owners = new Uint8Array(d.HEAPU8.buffer, d._casino_cloth(), mask.length);
          const poses = d._casino_costumes(), seen = new Set();
          let pixels = 0;
          for (let i=0; i<mask.length; ++i) {
            if (silhouette && mask[i] !== silhouette[i]) throw Error("Changed foreground at " + i);
            if (!owners[i]) continue;
            if (owners[i] > poses) throw Error("Bad owner " + owners[i]);
            ++pixels;
            seen.add(owners[i]);
          }
          silhouette = mask.slice();
          const times = [];
          for (let t=0; t<samples; ++t) {
            d._casino_pose(0,-165,90+4*Math.sin(t/2));
            const start = performance.now();
            d._casino_frame(2046);
            times.push(performance.now()-start);
          }
          times.sort((a,b) => a-b);
          return { pixels, visible: seen.size, median: times[samples>>1] };
        }
        const pair = (wardrobe === "reverse" ? [current,old] : builds).map(survey);
        if (wardrobe === "reverse") pair.reverse();
        attempts.push({ n, room, samples, baseline: pair[0], current: pair[1] });
      }
      return { attempts };
    }
    // Compare all pixels and ownership in matching modes. Earlier engines
    // only support the 64-pose search, so keep it as the default.
    const dressed = option === "--check-wardrobe" ? 2046 : 1022;
    let frames = 0, bytes = 0;
    function compare(n, mode, angle) {
      const context = [n, mode, angle].join("/");
      const [a,b] = builds.map(d => d._casino_frame(mode));
      const equal = (name, left, right) => {
        if (left !== right) throw Error(context + " " + name + " " + left + " != " + right);
        return left;
      };
      function check(name, x, y, size) {
        const first = old.HEAPU8, second = current.HEAPU8;
        for (let i = 0; i < size; ++i) {
          if (first[x+i] !== second[y+i]) throw Error(context + " " + name + " byte " + i);
        }
        bytes += size;
      }
      check("frame", a, b, 640*400*4);
      if (mode & 3) check("mask", old._casino_sprite_mask(), current._casino_sprite_mask(), 640*400);
      const count = equal("poses", old._casino_costumes(), current._casino_costumes());
      if (count) {
        check("owners", old._casino_cloth(), current._casino_cloth(), 640*400);
        check("clips", old._casino_wardrobe(), current._casino_wardrobe(), count*650*4);
      }
      ++frames;
      return equal("coverage", old._casino_peer_pixels(), current._casino_peer_pixels());
    }
    for (const [n,rx,ry,y0,k] of [
      [8,375,170,72,48], [128,788,323,-35,48], [512,375,170,72,24],
      [1500,375,170,72,16], [2048,64,26,-48,12], [4096,375,170,72,10],
      [28000,375,170,72,5], [65536,0,0,120,3],
    ]) {
      let seed = 413497;
      const random = () => ((seed = (Math.imul(1664525,seed)+1013904223) >>> 0) / 4294967296);
      for (let i=0; i<n; ++i) {
        const a = random()*2*Math.PI, r = Math.sqrt(random());
        const x = Math.round(Math.cos(a)*r*rx), y = Math.round(Math.sin(a)*r*ry+y0);
        for (const d of builds) d._casino_peer(i, x, y, 1, i+1);
      }
      // Include the exit switch, railings, coins and the native fallback.
      const dense = n > 4096;
      if (!dense) for (const d of builds) d._casino_toss(0,-165,24,145,0,0);
      for (const mode of dense ? [6,dressed] : [0,1,2,6,14,30,62,510,dressed]) {
        const angle = mode === dressed ? 90 : 81.9;
        for (const d of builds) {
          d._casino_tick();
          d._casino_pose(angle === 90 ? 0 : -22, angle === 90 ? -165 : -229, angle);
        }
        compare(n, mode, angle);
      }
      const projected = compare(n, dressed, 90);
      const times = [[],[]];
      for (let turn=0; turn<k; ++turn) {
        const angle = 90+4*Math.sin(turn/2);
        for (const d of builds) d._casino_pose(0,-165,angle);
        for (const i of turn%2 ? [1,0] : [0,1]) {
          const d = builds[i], start = performance.now();
          d._casino_frame(dressed);
          times[i].push(performance.now()-start);
        }
        compare(n,dressed,angle);
      }
      const values = times.map(row => {
        row.sort((a,b) => a-b);
        return { median: row[Math.floor(row.length/2)], p95: row[Math.ceil(.95*row.length)-1] };
      });
      attempts.push({ n, projected, samples: k, baseline: values[0], current: values[1] });
    }
    // Exercise wall cutouts at arbitrary yaw with passengers on both
    // sides of the same partitions, including partially loaded coats.
    const { nav } = deck;
    const n = 960;
    for (const d of builds) {
      for (let i=n; i<65536; ++i) d._casino_peer(i,0,0,0,0);
    }
    let key = 1543;
    function pick(m) {
      key = (Math.imul(key,1664525)+1013904223) >>> 0;
      return Math.floor(m*key/4294967296);
    }
    const axis = (base,count) => base + nav.step*(pick(count)+0.5);
    for (let pose=0; pose<48; ++pose) {
      let x, y;
      do {
        x = axis(nav.left,nav.width);
        y = axis(nav.bottom,nav.height);
      } while (!nav.canWalk(x,y));
      const angle = pick(3600)/10;
      for (let i=0; i<n; ++i) {
        const a = x+pick(801)-400, b = y+pick(801)-400;
        for (const d of builds) d._casino_peer(i,a,b,1,i+1);
      }
      for (const d of builds) {
        d._casino_pose(x,y,angle);
        d._casino_tick();
      }
      for (const mode of [2,62,dressed]) compare(n,mode,angle);
    }
    return { frames, bytes, attempts };
  }, option);
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await browser.close();
}
