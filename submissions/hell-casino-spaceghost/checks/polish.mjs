// Exercise the floor response alone, then pass actual MAP01 poses and
// column clips through the wardrobe. No server population is required.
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
  const url = new URL("polish", base).href;
  await page.route(url, r => r.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto(url);
  const result = await page.evaluate(async () => {
    const { costumeMirror, floorMask, chipCast } = await import("/lantern/costume-mirror.js");
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 400;
    const c = canvas.getContext("2d", { willReadFrequently: true });
    const rows = new Int32Array(650);
    const columns = new Uint8Array(640*400), planes = new Uint8Array(1024);
    const map = { columns, planes }, eye = { h: 16 }, white = Array(6).fill(64);
    for (let id = 1; id <= 6; ++id) planes.set([id,2,232,255],id*4); // -24
    planes.set([3,2,0,0],28); // step
    planes.set([3,1,232,255],32); // wall
    rows[0] = 12;
    rows[1] = 296;
    rows[2] = 343;
    rows[9] = -24*65536;
    rows.fill(400<<16,10);
    function run(mirror, flip = false) {
      c.clearRect(0,0,640,400);
      mirror.reflect(c, map, eye, rows, 0, flip ? 344 : 296, 168, flip ? -1 : 1, 1, white);
      return (x,y) => c.getImageData(x,y,1,1).data;
    }
    let requested = 0;
    const paint = costumeMirror(async (_name, w, h) => {
      ++requested;
      const sheet = document.createElement("canvas");
      sheet.width = w;
      sheet.height = h;
      const p = sheet.getContext("2d");
      p.fillStyle = "red";
      p.fillRect(0,0,64,192);
      p.fillStyle = "blue";
      p.fillRect(64,0,64,192);
      p.fillStyle = "lime";
      p.fillRect(0,192,128,192);
      return sheet;
    });
    columns.fill(4);
    run(paint);
    if (requested) throw Error("Costume download over the runner");
    columns.fill(3);
    // A break in one column must leave the rest of that column intact.
    for (const [j, code] of [0,1,2,3,4,5,6,7,8,255].entries())
      columns.fill(code,(300+j)*400+250,(300+j)*400+265);
    rows[10+310] = 250<<16;
    rows[10+311] |= 241;
    await paint.warm(12);
    const pixel = run(paint);
    for (let x = 300; x < 310; ++x) {
      const code = columns[x*400+252], p = pixel(x,252);
      if ([1,2,6].includes(code) ? !p[1] : code === 3 ? !p[0] : p[3])
        throw Error("Wrong finish " + code);
      if (!pixel(x,249)[3] || !pixel(x,265)[3]) throw Error("Broken column");
    }
    if (pixel(310,250)[3] || pixel(311,251)[3] || pixel(318,239)[3] ||
        pixel(295,246)[3] || pixel(344,246)[3] || !pixel(320,240)[3])
      throw Error("Clip leaked past the sole, wall or patch");
    if (!pixel(314,249)[0] || !run(paint,true)(314,249)[2])
      throw Error("Reversed facing");
    eye.horizon = 8;
    if (run(paint)(320,247)[3] || !pixel(320,248)[3]) throw Error("Shifted exit view");
    eye.horizon = 0;
    let attempts = 0;
    const unavailable = costumeMirror(async () => { ++attempts; throw Error("Blocked sheet"); });
    run(unavailable);
    await Promise.resolve();
    if (run(unavailable)(320,250)[3] || attempts !== 1) throw Error("Missing sheet fallback");
    rows[0] = 112;
    run(unavailable);
    await Promise.resolve();
    if (run(unavailable)(320,308)[3] || attempts !== 2) throw Error("Missing coin sheet");
    rows.fill(400<<16,10);
    const names = [];
    const mirror = costumeMirror(async (name,w,h,priority) => {
      names.push(name);
      const img = new Image();
      img.src = "/lantern/" + name + ".webp";
      await img.decode();
      if (img.width !== w || img.height !== h || priority !== "low") throw Error(name);
      return img;
    });
    let min = Infinity;
    for (let pose = 0; pose < 112; ++pose) {
      rows[0] = pose;
      rows[2] = pose < 12 ? 359 : 343;
      await mirror.warm(pose);
      for (const id of [1,3]) {
        columns.fill(id);
        run(mirror);
        const data = c.getImageData(296,240,64,84).data;
        let coverage = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i]) ++coverage;
        if (coverage < 150) throw Error("Empty reflection " + pose + "/" + id);
        min = Math.min(min, coverage);
      }
    }
    // Put the coin above the iron landing. Its reflection crosses the
    // lower step at a different height and never sticks to the wall.
    rows[1] = 313;
    rows[2] = 326;
    rows.fill(400<<16,10);
    await mirror.warm(112);
    function die(angle, lift, material, panel) {
      rows[0] = 112+angle;
      columns.fill(material);
      const background = panel ? 232 : 280;
      const shift = eye.horizon || 0;
      c.clearRect(0,0,640,400);
      mirror.reflect(c, panel || map, eye, rows, 0, 313, background+shift-2*lift-8, 2, 2, white);
      const centre = background+shift+2*lift;
      const bytes = c.getImageData(280,centre-36,80,72).data;
      let mass = 0, moment = 0, variance = 0;
      for (let i = 0; i < bytes.length; i+=4) {
        const dy = Math.floor(i/320)+.5-36, alpha = bytes[i+3];
        mass += alpha;
        moment += dy*alpha;
        variance += dy*dy*alpha;
      }
      return { mass, centre: moment/mass, spread: variance/mass,
        alpha: (x,y) => c.getImageData(x,y,1,1).data[3] };
    }
    const turns = [];
    for (let j = 0; j < 8; ++j) {
      const tile = die(j, 14, 3);
      if (Math.abs(tile.centre) > .3 || !tile.mass) throw Error("Off centre at angle " + j);
      turns.push(tile.mass);
    }
    if (turns[4] > .36*turns[0] || turns[4] < .07*turns[0]) throw Error("Missing rim");
    const tile = die(0,38,3), steel = die(0,38,6), wood = die(0,38,1);
    if (!(wood.spread > steel.spread && steel.spread > tile.spread))
      throw Error("Floor slopes ignored");
    for (const m of [0,4,5,7,8,255]) if (die(0,14,m).mass) throw Error("Off floor " + m);
    rows[10+320] = 307<<16;
    const edge = die(0,14,3);
    if (edge.alpha(320,308) || !edge.alpha(319,308)) throw Error("Wall clip");
    rows[10+320] = 400<<16;
    eye.horizon = 5;
    if (!die(0,14,3).alpha(320,313)) throw Error("Shifted landing");
    eye.horizon = 0;
    planes.set([3,2,244,255],36); // stair at -12
    if (!die(0,14,9).alpha(320,260)) throw Error("Wrong step height");
    const panel = new Path2D();
    panel.rect(0,0,320,400);
    const table = { panel, material: 3, clip: () => 400 };
    const inside = die(0,17,0,table);
    if (!inside.alpha(319,266) || inside.alpha(320,266)) throw Error("Table bounds");
    if (die(0,17,0,{ ...table, clip: () => 290 }).mass) throw Error("Behind chair");
    // Remove the mirror sheet entirely. The projected die still shades
    // cloth and metal, and remains clipped to the correct stair tread.
    const up = { across: 0, forward: 0 };
    function shade(lift, material, axis=up, panel) {
      rows[0] = 112;
      columns.fill(material);
      c.clearRect(0,0,640,400);
      const sole = panel ? 232 : 280;
      unavailable.reflect(c,panel || map,eye,rows,0,313,sole-2*lift-8,2,2,white,axis);
      return (x=320,y=sole) => c.getImageData(x,y,1,1).data[3];
    }
    const close = shade(4,4)();
    if (close < 45 || close !== shade(4,3)() || close !== shade(4,6)() ||
        !(close > shade(10,5)() && shade(10,5)() > shade(22,5)()))
      throw Error("Shadow did not soften with height");
    for (const code of [0,7,8,255]) if (shade(4,code)()) throw Error("Shadow on wall " + code);
    if (shade(32,4)() || shade(-1,3)()) throw Error("Shadow outside throw");
    rows[10+320] = 279<<16;
    const clipped = shade(4,4);
    if (clipped() || !clipped(319)) throw Error("Shadow through the wall");
    rows[10+320] = 400<<16;
    const chair = shade(4,0,up,table);
    if (chair() || !chair(319) || shade(4,0,up,{ ...table, clip: () => 300 })(319))
      throw Error("Table shadow clip");
    const side = shade(7,3,{ across: .4, forward: 0 });
    if (side(313) >= side(325)) throw Error("Shadow ignored the lamp");
    const flat = chipCast(0,320,160,200,40,4,up);
    const edgeOn = chipCast(Math.PI/2,320,160,200,40,4,up);
    if (flat.x !== 320 || flat.y !== 280 || flat.axes.a < 2*edgeOn.axes.a ||
        flat.axes.d >= edgeOn.axes.d) throw Error("Coin axle");
    const tilt = chipCast(Math.PI/8,320,160,200,40,4,up).axes;
    const turn = chipCast(-Math.PI/8,320,160,200,40,4,up).axes;
    if (!(tilt.b < 0 && tilt.b === -turn.b)) throw Error("Die rotation");
    // A different half vector should move the glint across the same
    // surface. Check the front, the reeded edge, and both quarter turns.
    const { spinLight } = await import("/lantern/gratuity.js");
    const { chipLight } = await import("/lantern/bounce.js");
    const wheel = new Image();
    wheel.src = "/lantern/spin.webp";
    await wheel.decode();
    if (wheel.naturalWidth !== 1280 || wheel.naturalHeight !== 640)
      throw Error("Unexpected spinning normals");
    const metal = spinLight(wheel);
    function energy(angle, ray) {
      const stamp = metal(angle, ray);
      const pixels = stamp.getContext("2d").getImageData(0,0,320,320).data;
      let total = 0;
      for (let i = 3; i < pixels.length; i += 4) total += pixels[i];
      if (pixels[3] || pixels[pixels.length-1]) throw Error("Light outside silhouette");
      return total;
    }
    const straight = [0,0,1024,255], east = [724,0,724,255], west = [-724,0,724,255];
    if (!(energy(2,east) > energy(2,west)*2 && energy(6,west) > energy(6,east)*2 &&
          energy(0,straight) > energy(4,straight) && energy(4,straight) > 0))
      throw Error("Incorrect normal rotation");
    const glints = [];
    for (let t = 0; t < 8; ++t) {
      const initial = energy(t,straight);
      if (initial <= 0 || energy(t,[0,0,1024,0]) || energy(t,straight) !== initial)
        throw Error("Stale reflection " + t);
      glints.push(initial);
    }
    const samples = new Float32Array(21);
    samples.fill(1,3,6);
    const lamp = new Map([["probe", { samples, radius: 64 }]]);
    const beam = angle => chipLight(lamp,"probe",0,0,0,angle).ray[0];
    if (!(beam(0) > 0 && beam(Math.PI) < 0) || chipLight(null,"missing",0,0,0,0).ray)
      throw Error("Stale direction");

    const [{ default: createDoom }, { resources }, { mapBytes }, { loadWardrobe },
      { lightActors, loadLights }, { deck }] = await Promise.all([
      "doom/engine","doom/resources","map","lantern/wardrobe","lantern/bounce","layout",
    ].map(file => import("/" + file + ".js")));
    const [doom, wad, wardrobe, lights] = await Promise.all([
      createDoom(), resources(mapBytes), loadWardrobe(), loadLights(),
    ]);
    doom.FS.writeFile("/doom2.wad", new Uint8Array(wad));
    doom._casino_boot();
    if (!doom._casino_tick()) throw Error("No MAP01");
    doom._casino_frame(6);
    if (floorMask(doom, doom.HEAPU8.buffer)) throw Error("Stale floor");
    await wardrobe.warmFloor();
    const lit = new Uint32Array(640*400);
    // At the first viewpoint the runner and the rail hide all polished
    // faces under the nearby cast. Then face the tiled aisle from three angles.
    const counts = [];
    for (const [x,y,angle] of [[0,-165,90],[532,346,0],[548,160,36],[760,124,90]]) {
      if (!deck.nav.canWalk(x,y)) throw Error("Camera outside the aisle");
      const h = doom._casino_pose(x,y,angle), yaw = (90-angle)*Math.PI/180;
      const ptr = doom._casino_frame(6 | 4096 | wardrobe.mode), mem = doom.HEAPU8.buffer;
      const clothes = wardrobe.prepare(doom);
      if (!clothes?.floor) throw Error("Missing cast or floor");
      let reflected = 0;
      lightActors(lit, new Uint32Array(mem,ptr,lit.length),
        new Uint8Array(mem, doom._casino_sprite_mask(),lit.length),
        1,lights,"promenade",x,y,h,yaw,clothes);
      function draw(cast) {
        const ctx = wardrobe.draw(cast,lights,"promenade",null,yaw,640,{x,y,h});
        return ctx?.getImageData(0,0,640,400).data;
      }
      const a = draw({ ...clothes, floor: null }), b = draw(clothes);
      if (!a) throw Error("Unlit wardrobe");
      const { columns, planes } = clothes.floor;
      for (let i = 0; i < lit.length; ++i) {
        if (b[4*i+3] <= a[4*i+3]) continue;
        const k = 4*columns[(i%640)*400+Math.floor(i/640)];
        if (planes[k+1] !== 2 || ![1,2,3,6].includes(planes[k])) throw Error("Off floor");
        ++reflected;
      }
      counts.push(reflected);
    }
    const { installDie } = await import("/lantern/gratuity.js");
    await installDie(doom);
    if (!(wardrobe.mode & 512)) throw Error("Missing die");
    // Follow a real throw in the tiled aisle. Leave all actors in the
    // depth test, then isolate the visible coin on the wardrobe layer.
    const throws = [];
    doom._casino_toss(650,346,792,346,0,1);
    for (let age = 0; age <= 17; ++age) {
      if (age) doom._casino_tick();
      const x = 532, y = 346, yaw = Math.PI/2;
      const h = doom._casino_pose(x,y,0);
      const ptr = doom._casino_frame(6 | 4096 | wardrobe.mode), mem = doom.HEAPU8.buffer;
      const cast = wardrobe.prepare(doom);
      lightActors(lit, new Uint32Array(mem,ptr,lit.length),
        new Uint8Array(mem, doom._casino_sprite_mask(),lit.length),
        1,lights,"promenade",x,y,h,yaw,cast);
      let coin;
      for (let j = 0; j < cast.n; ++j) {
        if (cast.rows[j*650] < 112) cast.visible[j+1] = 0;
        else if (cast.visible[j+1]) coin = j*650;
      }
      if (coin === undefined) { throws.push(null); continue; }
      if (cast.rows[coin] !== 112+age%8 || [...cast.actors()].length) throw Error("Coin pose");
      const ctx = wardrobe.draw(cast,lights,"promenade",null,yaw,640,{x,y,h});
      const rgba = ctx.getImageData(0,0,640,400).data;
      const sy = cast.rows[coin+5]/65536;
      const mid = cast.rows[coin+6]/65536+4*sy;
      let count = 0;
      const { columns, planes } = cast.floor;
      for (let k = 640*Math.ceil(mid+5*sy); k < lit.length; ++k) {
        if (!rgba[4*k+3]) continue;
        const p = 4*columns[(k%640)*400+Math.floor(k/640)];
        if (planes[p+1] !== 2 || planes[p] < 1 || planes[p] > 6) throw Error("Airborne light");
        // Only the reflection has colour. A black cast may reach the runner.
        if (rgba[4*k] || rgba[4*k+1] || rgba[4*k+2]) {
          if (![1,2,3,6].includes(planes[p])) throw Error("Airborne reflection");
          ++count;
        }
      }
      throws.push(count);
    }
    doom._casino_tick();
    // See each dealer over the table and then from the same side.
    // Inspect the cast layer below the pose so a shadow or an upright
    // patch cannot be mistaken for reflected embroidery.
    const { tableRooms } = await import("/table-rooms.js");
    const tables = [];
    for (const room of tableRooms) {
      const { x, y, width, key } = room;
      doom._casino_room_bounds(x-width,x+width,y-264,y+228);
      for (const [east,north,angle] of [[0,-194,90],[-98,120,0]]) {
        if (!deck.nav.canWalk(x+east,y+north)) throw Error("Outside "+key);
        const h = doom._casino_pose(x+east,y+north,angle);
        const yaw = (90-angle)*Math.PI/180;
        const ptr = doom._casino_frame(6 | wardrobe.mode), mem = doom.HEAPU8.buffer;
        const clothes = wardrobe.prepare(doom);
        if (!clothes) throw Error("No dealer "+key);
        lightActors(lit, new Uint32Array(mem,ptr,lit.length),
          new Uint8Array(mem,doom._casino_sprite_mask(),lit.length),
          4,lights,key,east,north,h,yaw,clothes);
        const ctx = wardrobe.draw(clothes,lights,key,room,yaw,640,{ x:east,y:north,h,fade:1 });
        if (!ctx) throw Error("Hidden dealer "+key);
        const first = clothes.visible.indexOf(1)-1;
        const sole = 200 + h*clothes.rows[650*first+5]/65536;
        const rgba = ctx.getImageData(0,0,640,400).data;
        let reflected = 0;
        for (let k = 4*640*Math.ceil(sole+4)+3; k < rgba.length; k+=4)
          if (rgba[k]) ++reflected;
        tables.push(reflected);
      }
    }
    return { names, min, counts, tables, turns, throws, glints };
  });
  assert.deepEqual(result.names, ["floor-crew", ...[0,1,2,3].map(i => "floor-guests-"+i), "floor-mint"]);
  console.log("112 costumes, 8 angles, 18 tics", result);
  const visible = result.throws.filter(n => n !== null);
  assert(visible.length >= 16 && visible.every(n => n > 5));
  assert.equal(result.counts[0], 0);
  assert(result.tables.every((n,i) => i%2 ? n > 50 : n === 0));
  assert(result.counts.slice(1).every(n => n > 1000));
} finally {
  await browser.close();
}
