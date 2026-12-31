// Exercise the real WAD and shader without sending movement to the game.
// readPixels follows a forced draw in this turn, before the buffer is presented.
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
  let images = 0, wakes = 0;
  await page.route("**/wake.webp", r => [1,3].includes(++wakes) ? r.continue() : r.abort());
  await page.route("**/waterline.webp", r => ++images <= 2 ? r.continue() : r.abort());
  const url = new URL("/river-test", base);
  await page.route(url.href, r => r.fulfill({ contentType: "text/html", body: "<!doctype html><body>" }));
  await page.goto(url.href);
  const result = await page.evaluate(async () => {
    const [{ default: createDoom }, { resources }, { mapBytes, deck }, { stairCamera, waterline }] = await Promise.all([
      import("/doom/engine.js"), import("/doom/resources.js"), import("/map.js"), import("/lantern/waterline.js"),
    ]);
    const [d, wad] = await Promise.all([createDoom(), resources(mapBytes)]);
    d.FS.writeFile("/doom2.wad", new Uint8Array(wad));
    d._casino_boot();
    if (!d._casino_tick()) throw Error("No MAP01");
    const anchor = document.createElement("canvas");
    document.body.append(anchor);
    const river = waterline({ capture: true });
    const frame = (mode = 14) => {
      d._casino_frame(mode | 2048);
      const ptr = d._casino_sky();
      return ptr ? new Uint8Array(d.HEAPU8.buffer, ptr, 640*400) : null;
    };
    const pose = (x,y,a) => {
      if (!deck.nav.canWalk(x,y)) throw Error("Off the promenade");
      d._casino_pose(x,y,a);
    };
    const counts = [];
    pose(0,-165,90);
    if (river.draw(anchor, frame(), 0, 640)) throw Error("Loaded on boarding");
    if (performance.getEntriesByName(new URL("/lantern/waterline.webp", location.href).href).length)
      throw Error("Unexpected preload");
    pose(1820,3104,0);
    d._casino_frame(14);
    if (d._casino_sky()) throw Error("Legacy frame captured a sky");
    const east = frame().slice();
    if (!east[250] || east[251]) throw Error("Overpainted the top of the brass rail");
    d._casino_peer(0,1870,3104,1,1);
    const active = frame(13);
    if (active.some((v,i) => v !== east[i])) throw Error("The visitor changed a sky column");
    d._casino_peer(0,0,0,0,0);
    d._casino_map(1);
    if (frame()) throw Error("Sky on automap");
    d._casino_map(0);
    d._casino_table(1);
    if (frame()) throw Error("Sky over table");
    d._casino_table(0);
    const pause = () => new Promise(r => setTimeout(r, 50));
    const draw = (mask, yaw, pixels = 640) => river.draw(anchor, mask, yaw, pixels);
    const turn = Math.PI/2;
    for (let i=0; !draw(east, turn); ++i) {
      if (i > 300) throw Error("The shore never appeared");
      await pause();
    }
    const canvas = anchor.previousElementSibling, gl = canvas.getContext("webgl2");
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const adapter = info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
    if (!canvas.classList.contains("waterline") || canvas.width !== 640 || canvas.height !== 400)
      throw Error("Expected a 1:1 mask");
    function read(mask, record=true) {
      const out = new Uint8Array(640*400*4);
      gl.readPixels(0,0,640,400,gl.RGBA,gl.UNSIGNED_BYTE,out);
      if (gl.getError() !== gl.NO_ERROR) throw Error("Could not read the sky");
      let count = 0;
      for (let i=0; i<mask.length; i++) {
        const x = i % 640, y = 399 - Math.floor(i/640);
        if (out[i*4+3] !== mask[x*400+y]) throw Error("Mask mismatch at "+x+","+y);
        if (out[i*4+3]) count++;
      }
      if (record) counts.push(count);
      return out;
    }
    const moon = read(east);
    // Turn through both joins. The heading must wrap with one moon per turn.
    draw(east, -turn);
    const town = read(east);
    draw(east, turn + 2*Math.PI);
    const again = read(east);
    let changed = 0, worst = 0;
    for (let i=0; i<moon.length; i++) {
      if (Math.abs(moon[i] - town[i]) > 20) changed++;
      worst = Math.max(worst, Math.abs(moon[i] - again[i]));
    }
    // One frame of the recorder, with the mask from the live engine.
    // Only the water below the horizon may change over time. Disable
    // motion again and verify the original image byte for byte.
    function exposed(seconds, x=1820) {
      const camera = { x, y:3104, h:41 };
      if (!river.draw(anchor, east, turn, 640, {camera,seconds}) || !river.ready())
        throw Error("Missing reflection");
      return read(east, false);
    }
    const crest = exposed(.25), trough = exposed(.66);
    const moved = exposed(.25,1828);
    const repeated = exposed(.25), still = exposed(null);
    let ripples = 0, parallax = 0;
    for (let i=0; i<moon.length; i++) {
      const above = i >= 200*640*4;
      if (still[i] !== moon[i] || repeated[i] !== crest[i]) throw Error("Non-repeatable exposure");
      if (above && (crest[i] !== moon[i] || trough[i] !== moon[i] || moved[i] !== moon[i]))
        throw Error("Waves above the horizon");
      if (Math.abs(crest[i]-trough[i]) > 3) ++ripples;
      if (Math.abs(crest[i]-moved[i]) > 3) ++parallax;
    }
    // Only entering the landings requests the elevation from the SPZ.
    if (performance.getEntriesByName(new URL("/lantern/wake.webp", location.href).href).length)
      throw Error("Loaded the reflection on the ordinary deck");
    const fore = stairCamera(0,3744,81), aft = stairCamera(0,-3744,81);
    async function waitForLanding(pass) {
      for (let i=0; i<300; ++i) {
        if (pass.draw(anchor,null,0,640,{camera:fore}) && pass.ready()) return;
        await pause();
      }
      throw Error("The moon deck never appeared");
    }
    if (river.approach()) throw Error("Premature landing on a cold cache");
    await waitForLanding(river);
    if (!river.approach()) throw Error("Ready materials did not open the landing");
    // Inspect a mip level from each layer of the uploaded array. A
    // flattened upload can still show a bright reflection from the wheel
    // while losing all the windows, the hull or the far smokestack.
    const activeUnit = gl.getParameter(gl.ACTIVE_TEXTURE);
    gl.activeTexture(gl.TEXTURE9);
    const texture = gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY);
    gl.activeTexture(activeUnit);
    const framebuffer = gl.createFramebuffer(), layers = [];
    gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
    for (let i=0; i<4; i++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,texture,4,i);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
        throw Error("Missing packet layer " + i);
      const mip = new Uint8Array(144*48*4);
      gl.readPixels(0,0,144,48,gl.RGBA,gl.UNSIGNED_BYTE,mip);
      layers.push(mip.filter((v,j) => (j&3) === 3 && v > 32).length);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    gl.deleteFramebuffer(framebuffer);

    const whole = new Uint8Array(640*400).fill(255);
    function onStair(camera, seconds, yaw=0, mask=whole) {
      if (!river.draw(anchor,null,yaw,640,{camera,seconds}) || !river.ready())
        throw Error("Missing water on the stair");
      return read(mask,false);
    }
    river.draw(anchor,null,0,640,{camera:fore,fade:.25});
    if (canvas.style.opacity !== "0.25") throw Error("Lost the doorway fade");
    const open = onStair(fore,null);
    if (canvas.style.opacity !== "1") throw Error("The doorway stayed translucent");
    const aftOpen = onStair(aft,null);
    const bright = onStair(fore,1.9);
    const reset = onStair(fore,null);
    // Head back into the pilothouse. Leave exactly the projected
    // doorway between the carved jambs to the native view, even across the teleport.
    const threshold = whole.slice();
    for (let x=0; x<640; ++x) for (let y=0; y<400; ++y) {
      const h = 41+(199.5-y)*576/320;
      const east = Math.abs((x-319.5)*576/320);
      const crown = 128+51*Math.sqrt(Math.max(0,1-(east/220)**2));
      if (east < 223 && h > -40 && h < crown) threshold[x*400+y]=0;
    }
    const forward = onStair(fore,null,Math.PI,threshold);
    const backward = onStair(aft,null,Math.PI,threshold);
    let wavelets = 0;
    for (let i=0; i<open.length; ++i) {
      if (open[i] !== aftOpen[i] || backward[i] !== forward[i]) throw Error("Visible stair seam");
      if (open[i] !== reset[i]) throw Error("Water kept moving in reduced motion");
      if (i >= 200*640*4 && open[i] !== bright[i]) throw Error("Moving sky above the packet");
      if (Math.abs(open[i]-bright[i]) > 3) wavelets++;
    }
    pose(1880,3104,0);
    const rail = frame(13);
    draw(rail, turn);
    read(rail);
    if (draw(null,turn) || !canvas.hidden) throw Error("Visible without sky");
    if (!draw(rail,turn,1500) || canvas.hidden || canvas.width < 960)
      throw Error("Failed to reopen after a resize");
    const loss = gl.getExtension("WEBGL_lose_context");
    if (loss) {
      loss.loseContext();
      await pause();
      if (draw(rail,turn) || canvas.isConnected) throw Error("Lost device covered the native engine");
    } else river.hide();
    // A failed mirror download leaves the background visible. Compare
    // the two stationary views to isolate the hull and window reflections.
    const quiet = waterline({capture:true});
    await waitForLanding(quiet);
    const dry = anchor.previousElementSibling.getContext("webgl2");
    const bank = new Uint8Array(640*400*4);
    dry.readPixels(0,0,640,400,dry.RGBA,dry.UNSIGNED_BYTE,bank);
    let mirror = 0;
    for (let i=0; i<bank.length; i+=4) {
      if (bank[i+3] !== 255) throw Error("Missing shore after reflection failure");
      if (i >= 200*640*4 && open[i] !== bank[i]) throw Error("Reflections above water");
      if (open[i] - bank[i] > 4) mirror++;
    }
    // An interrupted wake must stay optional. On returning from the
    // main deck the same renderer can recover the full quiet reflection.
    quiet.draw(anchor,null,0,640);
    await waitForLanding(quiet);
    dry.readPixels(0,0,640,400,dry.RGBA,dry.UNSIGNED_BYTE,bank);
    for (let i=0; i<bank.length; ++i)
      if (Math.abs(open[i]-bank[i])>1) throw Error("Reflection did not recover");
    quiet.hide();
    // The last painter sees a refused shore download. Keep the native pixels
    // and avoid issuing a request every frame.
    const blocked = waterline();
    for (let i=0; i<12; i++) {
      if (blocked.approach()) throw Error("An unlit landing covered the native view");
      if (blocked.draw(anchor, rail, turn, 640)) throw Error("Accepted missing art");
      await pause();
    }
    return { adapter, counts, changed, worst, ripples, parallax, wavelets, mirror, layers, lost: !!loss };
  });
  assert.equal(images, 3);
  assert.equal(wakes, 4);
  assert.deepEqual(errors, []);
  assert.deepEqual(result.counts, [153380,153380,153380,176124]);
  assert(result.changed > 100000, "Banks should differ");
  assert(result.worst <= 1, "Full turn should agree to one byte");
  console.log(result);
  assert(result.layers.every(n => n > 50) && new Set(result.layers).size === 4);
  assert(result.mirror > 500 && result.wavelets > 3000, "Expected the reflected paddleboat");
  assert(result.ripples > 1000 && result.parallax > 500, "Expected ripples with time and camera motion");
} finally {
  await browser.close();
}
