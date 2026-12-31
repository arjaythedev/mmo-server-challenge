// Record a silent, deterministic camera tour with the same WAD, engines and SPZ clouds as the game.
// Serve web/ locally, then pass its base URL and an empty output directory, or - to pipe PNGs.
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const [base, output] = process.argv.slice(2);
if (!base || !output) throw Error("Supply the web root URL and an output directory or -.");
const pipe = output === "-";
const log = pipe ? console.error : console.log;
const revue = process.env.REVUE === "1";
const gallery = process.env.GALLERY === "1";
const samples = Number(process.env.SPLAT_GRID || 4);
const resolve = process.env.SPLAT_RESOLVE || (gallery ? "cpu" : "auto");
if (!["cpu", "auto", "gpu"].includes(resolve)) throw Error("SPLAT_RESOLVE must be auto, cpu or gpu.");
if (![1, 2, 3, 4].includes(samples)) throw Error("SPLAT_GRID must be an integer from 1 to 4.");
const frames = gallery ? 60 : Number(process.env.FPS || 30);
const width = Number(process.env.WIDTH || 3840);
const height = (width * 5) / 8;
if (!Number.isInteger(frames) || frames <= 0 || !Number.isInteger(width) ||
    width < 16 || width > 4096 || width % 16)
  throw Error("FPS must be a positive integer and WIDTH a multiple of 16 up to 4096.");
// One shot per line. Camera keys are local east, north, heading in radians.
// The two far ends of MAP01 meet at the crest of the stairs.
// The short programme uses both deck engines. Keep the camera above
// walkable MAP01 floor and the lens level with a standing passenger.
const revueShots = [
  ["promenade", 3, [-1876, 868, -1.27], [-1930, 978, -1.87], null, "music"],
  ["promenade", 3, [1568, 883, 1.765], [1730, 799, 1.26], "build", "lights"],
  ["promenade", 3, [97, -2256, 3.55], [-21, -2374, 2.94], null, "engine"],
  ["promenade", 2.5, [-114, 2838, .25], [53, 2958, -.17], "build", "river"],
  ["promenade", 2.5, [68, 3065, -.45], [-24, 3098, .24], null, "river"],
  ["promenade", 4, [1664, 3036, 1.40], [1900, 3168, 1.59], "build", "boat"],
];
const shots = revue ? revueShots : [
  ["promenade", 3.3, [-30, -245, 0.18], [35, -114, -0.14]],
  ["promenade", 2.6, [-24, 178, 0.23], [35, 350, 0.34], "tip"],
  ["promenade", 2.8, [115, 113, .45], [207, 182, .73]],
  ["crown-keep", 2.8, [-99, -175, 0.35], [-36, -142, 0.11]],
  ["promenade", 2.5, [434, -2308, 1.31], [460, -2418, 1.82], "build"],
  ["boiler-ring", 2.1, [0, -82, 0]],
  ["signal-yard", 2.2, [88, -163, -0.51], [0, -136, 0.03]],
  ["bonded-freight", 2.1, [8, -368, -0.32], [6, -288, 0.22], "build"],
  ["dead-letter-quay", 2.1, [-228, 25, 1.42], [-147, 3, 1.62], "build"],
  ["winter-garden", 2.4, [-72, -166, 0.26], [8, -133, -0.08]],
  ["moonwake-ring", 2.4, [0, -82, 0], null, "build"],
  ["lantern", 3.7, [14, 3446, -0.05], [-3, 3870, 0.15]],
  ["lantern", 2.8, [0, -3530, 0.58], [20, -3380, -0.18]],
  ["promenade", 3.0, [-1910, -1322, -2.71], [-1965, -1464, -2.34], "build"],
  ["promenade", 2.5, [1655, 1334, -2.12], [1562, 1396, -2.47]],
  ["promenade", 2.5, [-85, 712, .16], [39, 877, -.08]],
  ["promenade", 3.0, [1680, 3028, -1.01], [1592, 3180, -1.39], "build"],
  ["promenade", 3.2, [1740, 3130, 1.1], [1864, 3088, 1.55]],
];
// Sample the same shutter centres as the before/after gallery. These are
// local, zero-based offsets on the 60 fps camera track, independent of PICK.
const plates = revue ? [91, 92, 111, 41, 95, 110] : [85, 118, 72, 72, 64, 54, 56, 54, 54, 109, 61, 35, 127, 77, 64, 64, 77, 82];
// The six stationary parlor portraits belong to the gallery. Preserve
// timing and shot numbers in the 48-second film.
if (gallery && !revue) {
  for (const [pose, mode] of [
    [[-1600, -823, Math.PI]], // River Bells
    [[-1536, -744, 0]], // Single Zero
    [[-1552, -821, 3.66], "build"], // The Lever
    [[1088, 852, 0], "build"], // Under Glass
    [[1536, 632, 0], "build"], // Over and Under
    [[1376, 696, 0]], // High Card
  ]) {
    shots.push(["promenade", 1, pose, pose, mode]);
    plates.push(29);
  }
}
if (gallery && (plates.length !== shots.length ||
    plates.some((p, i) => p < 0 || p >= Math.round(shots[i][1] * frames))))
  throw Error("A gallery pose no longer fits its shot.");
const driver = fileURLToPath(new URL("../../build/duel", import.meta.url));
const duels = revue ? [] : [0, 1].map(site => [...execFileSync(driver, [String(site)])]);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  headless: true,
  timeout: 120000,
  args: process.env.CASINO_VULKAN === "1"
    ? (await import("../../checks/graphics.mjs")).graphicsArgs("webgpu")
    : ["--no-proxy-server", "--enable-unsafe-webgpu", "--disable-gpu-watchdog"],
});
try {
  const p = await browser.newPage({ viewport: { width, height } });
  p.setDefaultNavigationTimeout(120000);
  p.on("console", (m) => {
    if (["warning", "error"].includes(m.type())) log(m.text().slice(0, 156));
  });
  p.on("pageerror", (e) => console.error(e.message));
  await p.route(new URL("screening", base).href, (r) =>
    r.fulfill({
      contentType: "text/html",
      body: '<!doctype html><body><span id="ringTarget" hidden></span></body>',
    }),
  );
  await p.goto(new URL("screening", base).href);
  log(
    await p.evaluate(
      async ({ width, height, duels, revue, samples, resolve }) => {
        const [
          { default: createDoom },
          { resources },
          { deck, mapBytes },
          { landing },
          { pavilionCamera, stairCamera, waterline },
          { groundActors },
          { lightActors, loadLights },
          { installDie, loadGratuity },
          { loadWardrobe },
          { openBuild },
          { tableRooms },
          { rings, readState },
          { ringPainter, loadCast, warmCast },
          { plate: castPlate },
          { shotMotion },
        ] = await Promise.all(
          [
            "doom/engine",
            "doom/resources",
            "map",
            "lantern/paint",
            "lantern/waterline",
            "lantern/contact",
            "lantern/bounce",
            "lantern/gratuity",
            "lantern/wardrobe",
            "build-engine/view",
            "table-rooms",
            "arena/game",
            "arena/paint",
            "arena/cast-art",
            "arena/light",
          ].map((file) => import("/" + file + ".js")),
        );
        const [doom, iwad, build, lights, gratuity, wardrobe] = await Promise.all([
          createDoom(), resources(mapBytes), openBuild(), loadLights(), loadGratuity(), loadWardrobe(),
        ]);
        await Promise.all([installDie(doom), wardrobe.warmFloor()]);
        doom.FS.writeFile("/doom2.wad", new Uint8Array(iwad));
        doom._casino_boot();
        if (!doom._casino_tick()) throw Error("No MAP01");
        const canvas = document.createElement("canvas");
        document.body.append(canvas);
        const view = await landing(canvas, true, () => {
          throw Error("lost WebGPU context");
        }, { capture: true });
        if (view.backend !== "webgpu") throw Error("The recorder requires synchronous WebGPU sorting");
        const surfaces = waterline({ capture: true });
        const video = new OffscreenCanvas(width, height).getContext("2d");
        const photograph = samples > 1 && (await import("/lantern/photograph.js")).photograph;
        let plateGlass;
        function exposeGlass() {
          if (samples === 1) return canvas;
          if (resolve !== "cpu" && view.samples(samples)) return canvas;
          if (resolve === "gpu") throw Error("GPU accumulation unavailable");
          plateGlass ??= photograph(canvas, view, samples);
          return plateGlass();
        }
        const meter = new OffscreenCanvas(32, 20).getContext("2d", { willReadFrequently: true });
        function glassDrawn() {
          meter.clearRect(0, 0, 32, 20);
          meter.drawImage(canvas, 0, 0, 32, 20);
          const data = meter.getImageData(0, 0, 32, 20).data;
          // A clear GPU canvas has zero alpha. The window and sky passes
          // can fill most of a valid shot on their own, so sample for
          // visible splats without requiring them to dominate the picture.
          let covered = 0;
          for (let i = 3; i < data.length; i += 4) if (data[i] > 150) covered++;
          return covered >= 16;
        }
        const plate = new OffscreenCanvas(640, 400).getContext("2d");
        const base = plate.createImageData(640, 400),
          front = plate.createImageData(640, 400);
        const bg = new Uint32Array(base.data.buffer),
          fg = new Uint32Array(front.data.buffer);
        // Sample the same two private states as the game. Seat two sees
        // seat one's yaw, which isn't sent back to the aiming player.
        const ink = document.createElement("canvas");
        const paint = ringPainter(ink);
        function playback(bytes) {
          const data = new Uint8Array(bytes);
          const states = [];
          let fired = -1000, rivalFired = -1000;
          for (let i = 0; i < data.length; i += 96) {
            const p = readState(new DataView(data.buffer, i, 48));
            const turn = readState(new DataView(data.buffer, i + 48, 48)).enemyYaw;
            const prev = states.at(-1);
            if (prev) {
              if (p.shots !== prev.shots) fired = states.length * 50;
              if (p.rivalShots !== prev.rivalShots) rivalFired = states.length * 50;
              shotMotion(prev, p);
            }
            states.push({ ...p, fired, rivalFired, horizon: 0, yaw: turn > Math.PI ? turn - Math.PI*2 : turn });
          }
          return now => {
            const i = Math.floor(now / 50);
            const a = states[i], b = states[i+1];
            const t = now/50 - i;
            const mix = (x, y) => x + (y - x)*t;
            const p = { ...a, walking: a.x !== b.x || a.y !== b.y, moving: a.ex !== b.ex || a.ey !== b.ey };
            for (const field of ["x", "y", "ex", "ey", "yaw"]) p[field] = mix(a[field], b[field]);
            p.projectiles = a.projectiles.map((shot, j) => {
              const next = b.projectiles[j];
              if (shot.gun < 0 || next.gun !== shot.gun) return shot;
              return { ...shot, x: mix(shot.x,next.x), y: mix(shot.y,next.y), z: mix(shot.z,next.z) };
            });
            return p;
          };
        }
        const bouts = duels.map(playback);
        // Ask the live scenery for the models and their occlusion shapes.
        // The final stop is a completed playbill, so the Belle is afloat.
        const { deckFrame, standFrame } = await import("/lantern/stand-frame.js");
        let scenery, subject, stand, spot;
        if (revue) {
          const { revueActs } = await import("/revue-acts.js");
          const { revueScenery } = await import("/revue-world.js");
          ({ stand } = await import("/lantern/bandstand.js"));
          const pins = revueActs(deck).map(act => ({ act, where: act.place }));
          scenery = revueScenery(deck, { pins, shipAfloat: () => true }, p => {
            const dx = p.x - spot.x, dy = p.y - spot.y;
            const depth = dx * spot.sin + dy * spot.cos;
            return depth > 8
              ? { depth, x: .5 + (dx * spot.cos - dy * spot.sin) / (2 * depth) }
              : null;
          });
        }
        function aim(pose, seconds) {
          if (!scenery) return;
          const [x, y, , yaw] = pose;
          spot = { x, y, sin: Math.sin(yaw), cos: Math.cos(yaw) };
          scenery.refresh(spot);
          const models = scenery.models();
          if (!deck.nav.canWalk(x, y) || !models?.some(p => p.kind === subject))
            throw Error("Lost sight of " + subject + " at " + [x,y,yaw].join(", "));
          pose.push(0, undefined, seconds, undefined, models);
        }
        // A storage stall can outlast the first transfer and its retry.
        // Hold the exact simulation pose instead of emitting a partial frame.
        const maxPolls = 1800;
        function ready(state) {
          return state.complete && (!scenery || ((state.stands & stand[subject]) &&
            (subject === "boat" || standFrame(canvas,subject))));
        }
        let room, arena, mode, key, clock, bout;
        function camera([x, y, yaw]) {
          if (key === "lantern") {
            if (y > 3744) y -= 7488;
            doom._casino_room_bounds(-224, 224, y > 0 ? 3168 : -3744, y > 0 ? 3744 : -3168);
          }
          const xx = Math.round(x + (room?.x ?? 0)),
            yy = Math.round(y + (room?.y ?? 0));
          const eye = doom._casino_pose(xx, yy, 90 - (yaw * 180) / Math.PI);
          return { pose: [x, y, arena && !arena.wide ? 41 : eye, yaw, width, height, 1], xx, yy, eye, yaw };
        }
        window.place = async ([name, , first, , feature, closeup]) => {
          subject = closeup;
          mode = feature;
          key = name;
          clock = 0;
          arena = rings.find((r) => r.key === key);
          room = arena || tableRooms.find((t) => t.key === key);
          bout = bouts[rings.indexOf(arena)];
          if (bout) {
            loadCast();
            warmCast(false);
            for (let i = 0; !["marshal","diver","packet","salvage","floor-marshal","floor-diver"].every(castPlate); ++i) {
              if (i >= 300) throw Error("Missing ring artwork");
              await new Promise(done => setTimeout(done, 80));
            }
          }
          doom._casino_ring(arena ? 1 : 0, 0);
          if (room?.width)
            doom._casino_room_bounds(
              room.x - room.width,
              room.x + room.width,
              room.y - 264,
              room.y + 228,
            );
          else doom._casino_room_bounds(0, 0, 0, 0);
          const { pose } = camera(first);
          aim(pose, 0);
          await view.select(name, pose);
          let count = -1,
            stable = 0;
          for (let i = 0; i < maxPolls && stable < 10; i++) {
            view.draw(...pose);
            await new Promise((done) => setTimeout(done, 65));
            const state = view.stats();
            stable = ready(state) && count === state.splats ? stable + 1 : 0;
            count = state.splats;
          }
          if (stable < 10) throw Error("Unready splat view " + name);
          if (canvas.width !== width || canvas.height !== height)
            throw Error("Adapter cannot record at full resolution");
          return view.stats();
        };
        window.expose = async (t) => {
          const [, seconds, a, b] = window.shot;
          const time = Math.floor(35 * t * seconds);
          const u = t * (0.5 + t * (1.5 - t));
          const now = t*seconds*1000;
          const duel = bout?.(now);
          const location = duel ? [duel.x, duel.y, duel.yaw] : a.map((v, i) => v + u * (b[i] - v));
          const { xx, yy } = camera(location);
          while (clock < time) {
            if (mode === "tip" && clock === Math.floor(seconds * 35 * 0.66))
              doom._casino_toss(xx, yy, 80, 480, 1, 0);
            doom._casino_tick();
            clock++;
          }
          const { pose, eye, yaw } = camera(location);
          const hand = doom._casino_hand();
          const outside = key === "promenade" || arena?.wide;
          const off = doom._casino_frame(6 | (hand ? 8 : 0) | (arena ? 0 : wardrobe.mode) |
            (outside ? 2048 | 4096 : 0));
          const heap = doom.HEAPU8.buffer;
          const sky = outside && doom._casino_sky();
          const planes = outside && doom._casino_floor();
          const maskPtr = sky || planes;
          const pixels = new Uint32Array(heap, off, bg.length);
          const spans = maskPtr && new Uint8Array(heap, maskPtr, bg.length);
          const aboard = key === "lantern";
          if (aboard || (room && !arena)) pose.push(0,undefined,now/1000);
          aim(pose, now / 1000);
          const venue = pavilionCamera(key,pose[0],pose[1],pose[2]);
          const layered = spans || aboard || (venue && !venue.hall.wide);
          const surfaceView = {
            sky: !!sky || aboard || !!venue?.hall?.vista,
            camera: aboard ? stairCamera(pose[0],pose[1],eye) : venue || {x:pose[0],y:pose[1],h:eye},
            seconds: now/1000,
            facets: planes && new Uint8Array(heap, doom._casino_facets(), 1024),
            finishes: planes ? doom._casino_finishes() : 0,
          };
          if (subject === "boat") surfaceView.camera.crossing = true;
          // A move can expose a new material or a new tile. Hold the
          // simulation still and draw both layers in the same event turn.
          for (let i=0; ; ++i) {
            view.draw(...pose);
            if (venue || aboard) surfaceView.camera.image = standFrame(canvas,key);
            else if (key === "promenade") surfaceView.camera.image = deckFrame(canvas,subject);
            if (layered) surfaces.draw(canvas,spans,yaw,width,surfaceView);
            if (ready(view.stats()) && (!layered || surfaces.ready()) && glassDrawn()) break;
            if (i >= maxPolls) {
              throw Error("Missing scenery " + JSON.stringify({
                key, t, view: view.stats(), surfaces: !layered || surfaces.ready(), glass: glassDrawn(),
              }));
            }
            await new Promise(done => setTimeout(done,65));
          }
          const mask = new Uint8Array(heap, doom._casino_sprite_mask(), bg.length);
          const layer = room?.width || key === "lantern" ? 4 : 1;
          bg.set(mode === "build" ? build.draw(xx, yy, eye, yaw) : pixels);
          const clothes = !arena && wardrobe.prepare(doom);
          if (!arena) lightActors(fg, pixels, mask, layer, lights, key,
            xx - (room?.x ?? 0), yy - (room?.y ?? 0), eye, yaw, clothes);
          plate.putImageData(base, 0, 0);
          // Filter the native backdrop as in the live glass layers.
          // The indexed actor mask stays sharp above the scenery.
          video.imageSmoothingEnabled = true;
          video.drawImage(plate.canvas, 0, 0, width, height);
          video.imageSmoothingEnabled = false;
          if (layered) video.drawImage(canvas.previousElementSibling,0,0,width,height);
          // Keep the clock, floor, actor masks and engine poses fixed.
          video.drawImage(exposeGlass(), 0, 0, width, height);
          if (duel) {
            paint(duel, now, true, false, null, lights.get(key), width);
            video.drawImage(ink, 0, 0, width, height);
          } else if (!arena) {
            const cast = wardrobe.draw(clothes, lights, key, room, yaw, width,
              {x:pose[0],y:pose[1],h:eye,fittings:view.stats().fittings,
                instruments: scenery?.instruments(view.stats().stands)});
            plate.putImageData(front, 0, 0);
            groundActors(cast || plate, mask,
              { x: xx, y: yy, h: eye, yaw, horizon: 0, lights, key, origin: room, clothes }, layer, deck);
            if (cast) video.drawImage(cast.canvas, 0, 0, width, height);
            video.drawImage(plate.canvas, 0, 0, width, height);
            if (hand) {
              gratuity.draw(hand, lights, key, pose[0], pose[1], eye, yaw, false, width);
              video.imageSmoothingEnabled = true;
              const k = width/640;
              video.drawImage(gratuity.canvas, 438*k,264*k,184*k,136*k);
            }
          }
          return video.canvas.convertToBlob({ type: "image/png" }).then(async (blob) => {
            const reader = new FileReader();
            const result = new Promise((resolve, reject) => {
              reader.onload = () => resolve(reader.result.split(",")[1]);
              reader.onerror = reject;
            });
            reader.readAsDataURL(blob);
            return result;
          });
        };
        return [view.backend, build.sectors, samples * samples, resolve];
      },
      { width, height, duels, revue, samples, resolve },
    ),
  );
  if (!pipe) await mkdir(output, { recursive: true });
  let frame = 0;
  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i];
    if (process.env.PICK && !process.env.PICK.split(",").includes(String(i))) continue;
    const length = Math.round(shot[1] * frames);
    log(i, shot[0], frame, await p.evaluate((shot) => window.place((window.shot = shot)), shot));
    const start = gallery ? plates[i] : 0;
    const end = gallery ? start + 1 : length;
    for (let j = start; j < end; ++j) {
      const png = await p.evaluate((t) => window.expose(t), (j + 0.5) / length);
      const bytes = Buffer.from(png, "base64");
      if (pipe) {
        // Wait for the encoder before requesting the next high-resolution frame.
        if (!process.stdout.write(bytes)) await once(process.stdout, "drain");
      } else {
        await writeFile(output + "/" + String(frame).padStart(5, "0") + ".png", bytes);
      }
      frame++;
    }
  }
  log(frame + " frames");
} finally {
  await browser.close();
}
