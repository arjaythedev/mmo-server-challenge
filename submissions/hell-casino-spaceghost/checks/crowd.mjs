// Exercise the actual browser slot map and Doom's clipped sprite pass.
// The synthetic positions keep this independent of server admission timing.
import assert from "node:assert/strict";
import { graphicsArgs } from "./graphics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base] = process.argv.slice(2);
if (!base) throw Error("Supply the game URL");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: graphicsArgs("classic"),
});
try {
  const page = await browser.newPage();
  const url = new URL("crowd-check", base).href;
  await page.route(url, (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  const requested = [];
  await page.route("**/lantern/livery-*.webp", route => {
    const color = Number(route.request().url().match(/livery-(\d+)/)[1]);
    requested.push(color);
    return color === 2 ? route.abort() : route.continue();
  });
  await page.goto(url);
  const stats = await page.evaluate(async () => {
    const [{ default: createDoom }, { resources }, { mapBytes }, { createCrowd, trackPeople }] =
      await Promise.all(["doom/engine", "doom/resources", "map", "doom/crowd"]
        .map((file) => import("/" + file + ".js")));
    const [doom, iwad] = await Promise.all([createDoom(), resources(mapBytes)]);
    doom.FS.writeFile("/doom2.wad", new Uint8Array(iwad));
    doom._casino_boot();
    if (!doom._casino_tick()) throw Error("No MAP01");
    // MAP01's north exit switch is a masked wall. Seen from the gangway
    // it projects right behind the purser's hand in the first shot.
    doom._casino_pose(-22, -229, 81.9);
    const backstage = mode => {
      const addr = doom._casino_frame(mode), mem = doom.HEAPU8.buffer;
      return {
        pixels: new Uint32Array(mem, addr, 640*400).slice(),
        mask: new Uint8Array(mem, doom._casino_sprite_mask(), 640*400).slice(),
      };
    };
    // D_Display updates the palette on first entry.
    doom._casino_frame(10);
    const native = backstage(10), glass = backstage(14);
    if (glass.mask.includes(1)) throw Error("Masked wall in the lit actor pass");
    // The chandelier and sconces intentionally change between modes. Check
    // the switch under the outstretched hand on its own.
    let wall = 0;
    for (let y = 192; y <= 200; ++y) for (let x = 271; x <= 282; ++x) {
      const i = y*640+x;
      if (native.mask[i] !== 1 || glass.mask[i] >>> 3) continue;
      if (native.pixels[i] !== glass.pixels[i] || glass.mask[i])
        throw Error("Masked switch must stay in the backdrop");
      ++wall;
    }
    if (!wall) throw Error("North exit switch missing from native shot");
    // The centre of SW1WOOD is a flat composite. Reading its pixels
    // as post lengths paints horizontal stripes past the wood backing.
    doom._casino_pose(0, 3168, 90);
    const panel = backstage(10);
    for (const x of [256, 384]) {
      let detailed = 0;
      for (let y = 30; y < 100; ++y) {
        const mid = y*640+x;
        if (new Set(panel.pixels.subarray(mid-26, mid+26)).size > 3) ++detailed;
      }
      if (detailed < 25 || panel.mask[260*640+x])
        throw Error("North switch lost its relief or bled onto the steps");
    }
    doom._casino_pose(0, -165, 90);
    const crowd = createCrowd(doom, (p) => p), people = new Map();
    let projects = 0;
    const origin = { x: 0, y: 0 };
    const floor = {
      people, own: 0, self: { x: 0, y: -165 }, origin,
      project(q) { ++projects; return { x: q.x, y: q.y - origin.y }; },
    };
    function frame() {
      const off = doom._casino_frame(6);
      const pixels = new Uint32Array(doom.HEAPU8.buffer, off, 640 * 400);
      let hash = 0;
      for (const p of pixels) hash = Math.imul(hash ^ p, 16777619);
      return { hash, pixels: doom._casino_peer_pixels() };
    }

    const empty = frame();
    const mark = { x: 0, y: 120 };
    people.set(1, mark);
    crowd.sync(floor);
    const single = frame();
    const { lightActors, loadLights } = await import("/lantern/bounce.js");
    const field = await loadLights();
    const off = doom._casino_frame(6);
    const painted = new Uint32Array(doom.HEAPU8.buffer, off, 640 * 400);
    const mask = new Uint8Array(doom.HEAPU8.buffer, doom._casino_sprite_mask(), painted.length);
    const lit = new Uint32Array(painted.length);
    lightActors(lit, painted, mask, 1, field, "promenade", 0, -165, 41, 0);
    const depth = Math.round(31 * 285 / (285 + 256));
    let glove = 0, bodies = 0;
    for (let i = 0; i < lit.length; i++) {
      if (!!lit[i] !== !!(mask[i] & 1)) throw Error("Light crossed the native mask");
      if (lit[i] === painted[i]) continue;
      if (mask[i] >>> 3 === 31) glove++;
      if (mask[i] >>> 3 === depth) bodies++;
    }
    const { loadWardrobe } = await import("/lantern/wardrobe.js");
    const wardrobe = await loadWardrobe();
    if (wardrobe.notes) throw Error("Duet loaded before the first guest");
    function costumes(mode = wardrobe.mode) {
      const address = doom._casino_frame(14 | mode);
      const n = doom._casino_costumes();
      if (n < 1 || n > 64) throw Error("Unbounded cast " + n);
      const mem = doom.HEAPU8.buffer;
      const pixels = new Uint32Array(mem, address, lit.length);
      const tags = new Uint8Array(mem, doom._casino_sprite_mask(), lit.length);
      const owners = new Uint8Array(mem, doom._casino_cloth(), lit.length);
      const slots = new Int32Array(mem, doom._casino_wardrobe(), n*650);
      lightActors(lit, pixels, tags, 1, field, "promenade", 0, -165, 41, 0);
      const before = lit.slice();
      const clothes = wardrobe.prepare(doom);
      lightActors(lit, pixels, tags, 1, field, "promenade", 0, -165, 41, 0, clothes);
      const actors = [...clothes.actors()];
      const expected = [];
      for (let i=n-1; i>=0; --i)
        if (slots[650*i] < 112 && clothes.visible[i+1]) expected.push(i+1);
      if (actors.length !== expected.length || actors.some(({ x, y, owner }, j) =>
        owner !== expected[j] || x*65536 !== slots[(owner-1)*650+7] ||
        y*65536 !== slots[(owner-1)*650+8])) throw Error("Incorrect list of shadow casters");
      const canvas = wardrobe.draw(clothes, field, "promenade", null, 0, 1280);
      if (!canvas || canvas.canvas.hidden || canvas.canvas.width !== 1280)
        throw Error("Missing display-resolution actors");
      for (let i = 0; i < lit.length; i++) {
        if (owners[i] > n || (owners[i] && !(tags[i] & 1)) ||
            lit[i] !== (owners[i] ? 0 : before[i])) throw Error("Costume crossed Doom's mask");
      }
      const rgba = canvas.getImageData(0,0,1280,800).data;
      const seen = new Set();
      let coverage = 0, onCloth = 0, native = 0, coin = 0, gilded = 0;
      for (let i = 0; i < owners.length; ++i) {
        if (!owners[i]) {
          if (lit[i] && tags[i] >>> 3 === depth) ++native;
          continue;
        }
        const slot = slots[(owners[i]-1)*650];
        if (slot < 0 || slot >= 120) throw Error("Missing pose " + slot);
        const at = 4*(2*(i%640)+2560*Math.floor(i/640));
        if (slot >= 112) {
          ++coin;
          if (rgba[at+3]) ++gilded;
        }
        if (rgba[at+3]) ++onCloth;
        seen.add(slot);
        ++coverage;
      }
      if (coverage < 250 || onCloth < .55*coverage)
        throw Error("Misaligned silhouettes " + onCloth + "/" + coverage);
      return { n, seen: [...seen], coverage, onCloth, native, coin, gilded };
    }
    async function ready(colors) {
      for (let i = 0; (wardrobe.mode >>> 5 & 15) !== colors || !wardrobe.notes; i++) {
        if (i === 400) throw Error("Missing costume colours " + wardrobe.mode);
        await new Promise(done => setTimeout(done, 50));
      }
    }
    const cold = costumes();
    await ready(2);
    {
      const { drawSecondLine } = await import("/lantern/gratuity.js");
      const panel = new OffscreenCanvas(400, 192).getContext("2d");
      panel.scale(4, 4);
      function duet(t, quiet, sheet = wardrobe.notes) {
        panel.clearRect(0, 0, 100, 48);
        drawSecondLine(panel, sheet, { x: 50/640, y: 28/400, depth: 100 }, t, quiet);
        if (panel.getTransform().a !== 4 || panel.globalAlpha !== 1)
          throw Error("Duet changed the costume canvas");
        return panel.getImageData(0, 0, 400, 192).data;
      }
      const still = duet(0, true);
      let gold = 0, jade = 0;
      for (let i = 0; i < still.length; i += 4) {
        if (still[i+3] > 192 && still[i] > still[i+2]+60) gold++;
        if (still[i+3] > 192 && still[i+1] > still[i]+60) jade++;
      }
      if (!gold || !jade)
        throw Error("Missing gold or jade duet");
      const same = pixels => still.every((v,i) => v === pixels[i]);
      if (!same(duet(1.7, true)) || same(duet(1.7, false)) ||
          !duet(0, false, null).some(Boolean) || duet(2.4, false).some(Boolean))
        throw Error("Duet motion, fade or fallback");
    }
    const clothes = costumes();
    if (cold.native <= clothes.native || cold.seen.some(id => id >= 12))
      throw Error("A guest lost the native pose while the sheet was loading");
    people.set(2, { x: 76, y: 120 });
    crowd.sync(floor);
    const partial = costumes();
    if (partial.native <= clothes.native) throw Error("Blocked sheet hid a guest");
    people.delete(2);
    crowd.sync(floor);
    // At identical scale and position the first linked passenger is drawn
    // last, as in Doom's original stable sort. Use all four translations.
    const stack = doom._casino_capacity();
    for (let i = 2; i <= stack; ++i) people.set(i, { ...mark });
    crowd.sync(floor);
    const together = frame();
    const front = crowd.passengers.length;
    const packed = costumes();
    // The missing brown coat stays in Doom while the other three load.
    await ready(11);
    projects = 0;
    crowd.sync(floor);
    const cached = projects;
    floor.origin.y = 500;
    crowd.sync(floor);
    const rebased = frame();
    floor.origin.y = 0;
    people.clear();
    crowd.sync(floor);
    const leave = frame();

    // Fill the server's entire slot space. A late join in the last slot
    // must remain visible even when the first arrivals stand behind us.
    const capacity = doom._casino_capacity();
    for (let i = 1; i < capacity; ++i) people.set(i, { x: i % 80, y: -300 });
    people.set(capacity, mark);
    const wire = trackPeople(people);
    function deliver() {
      crowd.sync({ ...floor, delta: wire.take() });
    }
    deliver();
    const slots = new Set(crowd.passengers.map((p) => p.slot)).size;
    const late = frame();
    wire.leave(capacity);
    // INFO can precede a usable STATE by one or more ticks.
    people.set(capacity + 1, { name: "arrival" });
    deliver();
    const gone = frame();
    if (crowd.passenger(capacity) || crowd.passenger(capacity + 1))
      throw Error("Duet followed a departed or unplaced guest");
    wire.state(capacity + 1, mark.x, mark.y);
    deliver();
    const reused = frame();
    wire.state(capacity + 1, 24, mark.y);
    deliver();
    if (crowd.passenger(capacity + 1)?.x !== 24)
      throw Error("Duet did not follow a moving guest");
    const walkCycle = [];
    for (let step = 0; step < 4; ++step) {
      if (step) for (let tick = 0; tick < 4; ++tick) doom._casino_tick();
      walkCycle.push(costumes().seen.find(id => id >= 12));
    }
    const walking = frame();
    deliver();
    const stopped = frame();
    const standingCoat = costumes();
    crowd.sync({ ...floor, self: null });
    const reset = frame();
    // Do not draw the low-resolution patch underneath the large pose.
    doom._casino_frame(14);
    const separate = new Uint8Array(doom.HEAPU8.buffer, doom._casino_sprite_mask(), 640*400);
    if (separate.some(v => v >>> 3 === 31)) throw Error("Two hands in the same frame");
    const { installDie, loadGratuity } = await import("/lantern/gratuity.js");
    const hand = await loadGratuity();
    const poses = [];
    function pose() {
      const state = doom._casino_hand();
      hand.draw(state, field, "promenade", 0, -165, 41, 0, false);
      if (hand.canvas.hidden !== !state) throw Error("Hand layer visibility");
      const c = hand.canvas.getContext("2d");
      if (c.getImageData(0,0,1,1).data[3]) throw Error("Opaque glove background");
      if (state === 1 && !c.getImageData(172,82,1,1).data[3]) throw Error("Missing coin");
      if (state === 2 && !c.getImageData(272,85,1,1).data[3]) throw Error("Missing thumb");
      if (state) {
        for (const scale of [4,8,6,4]) {
          hand.draw(state, field, "promenade", 0, -165, 41, 0, false, scale*640);
          if (hand.canvas.width !== 184*scale || hand.canvas.height !== 136*scale)
            throw Error("Hand raster size");
          const coverage = (x,y) => c.getImageData(x*scale, y*scale, 1,1).data[3];
          if (coverage(165,131) < 240 || coverage(181,131) || coverage(165,112))
            throw Error("Clipped cuff or stray thread");
          if (!coverage(state === 1 ? 43 : 68, 21)) throw Error("Glove moved on resize");
        }
      }
      poses.push(state);
    }
    pose();
    doom._casino_toss(0, -165, 0, 100, 1, 0);
    pose();
    const originalTip = frame();
    await installDie(doom);
    const mintedTip = frame();
    if (mintedTip.hash === originalTip.hash) throw Error("Die did not change the projected tip");
    if (frame().hash !== mintedTip.hash) throw Error("Drawing advanced the coin clock");
    for (let i = 0; !(wardrobe.mode & 512); ++i) {
      if (i === 400) throw Error("Missing coin atlas");
      await new Promise(done => setTimeout(done, 50));
    }
    if (costumes(wardrobe.mode & ~512).coin) throw Error("Missing indexed fallback");
    const spin = [];
    for (let tick = 0; tick < 8; ++tick) {
      const { seen, coin, gilded } = costumes();
      if (!coin || gilded < .80*coin)
        throw Error("Coin clipped off the die at tic " + tick + " (" + gilded + "/" + coin + ")");
      spin.push(seen.find(slot => slot >= 112));
      doom._casino_tick();
    }
    pose();
    doom._casino_tick();
    pose();
    doom._casino_table(1);
    pose();
    doom._casino_table(0);
    doom._casino_map(1);
    pose();
    doom._casino_map(0);
    doom._casino_ring(1, 0);
    pose();
    doom._casino_ring(0, 0);
    pose();
    // Fill several rows at the desk. The same camera sees through
    // small gaps between the nearest guests. All poses are marked as
    // decoded for this native test, irrespective of network timing.
    let rng = 413497;
    const random = () => (rng = (Math.imul(rng,1664525)+1013904223) >>> 0)/4294967296;
    for (let i = 0; i < 2048; ++i) {
      const a = random()*2*Math.PI, r = Math.sqrt(random());
      doom._casino_peer(i, Math.round(Math.cos(a)*r*64), Math.round(Math.sin(a)*r*26)-37, 1, i+1);
    }
    doom._casino_pose(0,-165,90);
    const desk = backstage(14);
    function dressed(mode) {
      const { pixels, mask } = backstage(mode);
      const n = doom._casino_costumes(), heap = doom.HEAPU8.buffer;
      if (n !== 64) throw Error("Display budget changed");
      const owners = new Uint8Array(heap, doom._casino_cloth(), mask.length);
      const rows = new Int32Array(heap, doom._casino_wardrobe(), n*650);
      let area = 0, lastScale = 0;
      for (let i = 0; i < n; ++i) {
        const scale = rows[650*i+5];
        if (scale < lastScale) throw Error("Reordered actors");
        lastScale = scale;
      }
      for (let i = 0; i < mask.length; ++i) {
        if (desk.mask[i] !== mask[i]) throw Error("Different silhouette");
        if (!owners[i]) {
          if (pixels[i] !== desk.pixels[i]) throw Error("Missing native sprite");
          continue;
        }
        const slot = (owners[i]-1)*650, x = i%640, y = Math.floor(i/640);
        const clip = rows[slot+10+x];
        if (owners[i] > n || !(mask[i]&1) || x<rows[slot+1] || x>rows[slot+2] ||
            y < (clip&65535) || y >= (clip>>>16)) throw Error("Invalid owner or clipped costume");
        ++area;
      }
      return area;
    }
    const closest = dressed(1022), selected = dressed(14 | wardrobe.mode | (15<<5));
    if (selected <= closest) throw Error("No additional detail on the crowded floor");
    return { closest, selected, clothes, packed, spin, walkCycle, standingCoat, empty, single, glove, bodies, poses, front, stack, together, cached, rebased, leave, slots,
      capacity, late, gone, reused, walking, stopped, reset, remaining: crowd.passengers.length };
  });
  assert.deepEqual(requested.sort(), [0,1,2,3], "Each translation should be requested once");
  const { empty, single, together, stack, capacity, walking, stopped } = stats;
  const guest = id => id >= 12;
  const pose = id => Math.floor((id-12)%25/5);
  assert(stats.clothes.seen.some(id => guest(id) && pose(id) === 0));
  assert(stats.clothes.seen.some(id => !guest(id)));
  assert.equal(stats.packed.n, 64);
  assert(stats.packed.seen.some(guest));
  assert.deepEqual(stats.walkCycle.map(pose), [1,2,3,4]);
  assert(stats.standingCoat.seen.some(id => guest(id) && pose(id) === 0));
  assert.deepEqual(stats.spin, [112,113,114,115,116,117,118,119]);
  assert.deepEqual(stats.poses, [1,2,2,1,0,0,0,1]);
  assert.equal(empty.pixels, 0);
  assert.ok(single.pixels > 0);
  assert.ok(stats.glove > 0 && stats.bodies > 0, "Both sprite depths receive the room light");
  assert.notEqual(single.hash, empty.hash);
  assert.equal(stats.front, stack);
  assert.equal(together.pixels, stack * single.pixels);
  assert.equal(together.hash, single.hash);
  assert.equal(stats.cached, 0);
  assert.deepEqual(stats.rebased, empty);
  assert.deepEqual(stats.leave, empty);
  assert.equal(capacity, 65536);
  assert.equal(stats.slots, capacity);
  assert.equal(stats.late.pixels, single.pixels);
  assert.deepEqual(stats.gone, empty);
  assert.deepEqual(stats.reused, single);
  assert.ok(walking.pixels && stopped.pixels);
  assert.notEqual(walking.hash, stopped.hash);
  assert.equal(stats.reset.pixels, 0);
  assert.equal(stats.remaining, 0);
  // The gameplay check deliberately blocks the brown coat. Decode all
  // four here to verify the 100 poses, including their alpha channels.
  await page.unroute("**/lantern/livery-*.webp");
  const suits = await page.evaluate(async () => {
    const cell = document.createElement("canvas");
    cell.width = 384;
    cell.height = 640;
    const pen = cell.getContext("2d", {willReadFrequently:true});
    const cuts = Array.from({length:25}, () => []);
    let smallestDifference = Infinity, poses = 0;
    for (let colour = 0; colour < 4; ++colour) {
      const image = new Image();
      image.src = "/lantern/livery-"+colour+".webp";
      await image.decode();
      for (let i = 0; i < 25; ++i) {
        pen.clearRect(0,0,384,640);
        pen.drawImage(image,(i%5)*384,Math.floor(i/5)*640,384,640,0,0,384,640);
        const rgba = pen.getImageData(0,0,384,640).data;
        const cut = new Uint8Array(384*640);
        let count = 0, last = -1;
        for (let j = 0; j < cut.length; ++j) {
          if (rgba[4*j+3] < 128) continue;
          if (j%384 === 0 || j%384 === 383) throw Error("Coat touches another pose");
          cut[j] = 1;
          last = j;
          ++count;
        }
        const sole = Math.floor(last/384);
        if (sole < 584 || sole > 610 || count < 32000 || count > 156000)
          throw Error("Unexpected silhouette " + [colour,i,sole,count]);
        for (const prior of cuts[i]) {
          let difference = 0;
          for (let k=0; k<cut.length; ++k) difference += cut[k]^prior[k];
          smallestDifference = Math.min(smallestDifference,difference);
        }
        cuts[i].push(cut);
        ++poses;
      }
    }
    return {poses, smallestDifference};
  });
  assert.equal(suits.poses,100);
  assert(suits.smallestDifference>1000, "Two guests share the same silhouette");
  console.log(suits);
  console.log(JSON.stringify(stats));
} finally {
  await browser.close();
}
