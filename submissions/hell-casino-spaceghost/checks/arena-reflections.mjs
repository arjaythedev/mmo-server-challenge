// Exercise both boards, the quays, the cast, and local replacements.
import assert from "node:assert/strict";
import { graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base] = process.argv.slice(2);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: graphicsArgs("classic"), timeout: 120000,
});
try {
  const page = await browser.newPage();
  const url = new URL("underfoot", base).href;
  await page.route(url, r => r.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto(url);
  const result = await page.evaluate(async () => {
    const [{ ringMirror }, { plate, mobReflection, setMobArt }, { ringPainter, warmCast }] =
      await Promise.all(["reflection","cast-art","paint"].map(f => import("/arena/"+f+".js")));
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 400;
    const c = canvas.getContext("2d", { willReadFrequently: true });
    function count(lo, hi = 400) {
      const data = c.getImageData(0,lo,640,hi-lo).data;
      let n = 0;
      for (let k = 3; k < data.length; k += 4) if (data[k]) ++n;
      return n;
    }
    const p = { x:0, y:-82, yaw:0, horizon:0, ex:0, ey:70, enemyYaw:Math.PI,
      rivalFired:0, rivalSkin:0, site:0, projectiles:[] };
    const eye = 41, pt = { x:320, y:200+320*eye/152, floor:0, depth:152 };
    const clear = () => c.clearRect(0,0,640,400);
    const test = document.createElement("canvas");
    test.width = 160;
    test.height = 320;
    const ink = test.getContext("2d");
    ink.fillStyle = "red";
    ink.fillRect(16,176,64,128);
    ink.fillStyle = "blue";
    ink.fillRect(80,176,64,128);
    const pixel = (x,y) => c.getImageData(x,y,1,1).data;
    // Shift the camera back. The ray crosses the rim, boards and rim
    // again, then leaves the floor entirely.
    const outside = { ...p, y:-200 };
    const sole = 200+eye*320/300;
    const here = { ...pt, y:sole, depth:300 };
    const rim = ringMirror(c,outside,eye);
    rim(here, sole, 160, null, test, 0);
    if (!pixel(280,245)[0] || !pixel(350,290)[2] || pixel(320,240)[3] ||
        pixel(300,340)[3] || pixel(300,325)[3] <= pixel(300,270)[3])
      throw Error("Rim or deck bounds");
    clear();
    rim(here, sole-14, 160, null, test, 0, true);
    if (!pixel(280,272)[2] || pixel(315,256)[3]) throw Error("Facing or hovering");
    const columns = new Uint8Array(640*400), planes = new Uint8Array(1024);
    planes.set([6,2,232,255, 3,2,0,0, 4,2,232,255], 4);
    columns.fill(1);
    columns.fill(2,400*300,400*310);
    columns.fill(3,400*315,400*320);
    const quay = ringMirror(c,{ ...p, layout:{} },eye-24,{ columns, planes });
    clear();
    quay({ ...pt,floor:-24 },pt.y,128,null,test,0);
    if (!pixel(296,306)[3] || pixel(301,306)[3] || pixel(317,306)[3] ||
        pixel(323,285)[3] || !pixel(325,302)[3]) throw Error("Quay clipping");
    clear();
    const scene = ringPainter(canvas,true);
    scene(p,500,true,false);
    // A plate must be both complete and the right size before use.
    warmCast(true);
    warmCast(false);
    const names = ["diver","marshal","mobs"];
    for (let i = 0; !names.every(n => plate(n) && plate("floor-"+n)); ++i) {
      if (i > 600) throw Error("Cast never loaded");
      await new Promise(r => setTimeout(r,20));
    }
    const ring = ringMirror(c,p,eye);
    let poses = 0, min = Infinity;
    for (const name of names) {
      const mob = name === "mobs";
      const n = mob ? 24 : 30;
      for (let i = 0; i < n; ++i) {
        clear();
        ring(pt,pt.y,114,null,plate("floor-"+name),i,false,mob);
        const total = count(287);
        if (total < 110 || count(0,285)) throw Error("Wrong pose "+name+"/"+i+" ("+total+")");
        ++poses;
        min = Math.min(total,min);
      }
    }
    // Exercise the actual painter, including pillar occlusion and the
    // rising and falling ghosts on the submerged quay.
    const coverage = [];
    for (const rivalSkin of [0,1]) {
      scene({ ...p,rivalSkin },500,true,false);
      coverage.push(count(323));
    }
    // The return portal redraws Doom. Keep its surface map out of
    // the foreground quay even if it changes between scene and cast.
    columns.fill(2);
    const quayView = { ...p,layout:{ PIER:[] } };
    scene(quayView,500,true,false,() => columns.fill(3),null,640,null,{columns,planes});
    coverage.push(count(323));
    scene(quayView,500,true,false,null,null,640,null,{columns,planes});
    if (count(323)) throw Error("Carpet on quay");
    scene({ ...p,x:78,ex:78 },500,true,false);
    if (count(0)) throw Error("Pillar leak");
    for (const kind of [2,5]) {
      scene({ ...p,site:3,mobs:[{kind,id:1,hp:10,x:0,y:70,stride:0}] },500,true,false);
      coverage.push(count(323));
    }
    if (!mobReflection(2,true) || mobReflection(2,true) === mobReflection(2,false))
      throw Error("Drowned palette");
    setMobArt(0,test,[false,false,true]);
    if (mobReflection(2,true) || !mobReflection(1,true) || !mobReflection(5,false))
      throw Error("Stock reflection under local pack");
    return { poses, min, coverage };
  });
  console.log("Arena reflections", result);
  assert.equal(result.poses, 84);
  assert(result.coverage.every(n => n > 100));
} finally {
  await browser.close();
}
