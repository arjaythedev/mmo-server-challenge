import { createDrill } from "./arena/solo.js";
import { eyeHeight, ringMouth, throughDoor, doorOutline, paintDoor } from "./arena/portals.js";
import { rings } from "./arena/game.js";
import { wallDepth } from "./arena/district.js";
import { clearLine } from "./arena/geometry.js";
import { ringPainter, loadCast } from "./arena/paint.js";
import createDoom from "./doom/engine.js";
import { resources, coinSound } from "./doom/resources.js";
import { deck, mapBytes } from "./map.js";
import { revueScenery } from "./revue-world.js";
import { separate, tableRoom } from "./lobby.js";
import { tableRooms, tableSouth, tableNorth, tableDepth, nearestTable, closestChair } from "./table-rooms.js";
import { hasStair } from "./rooms.js";
import { buildBoard, enginePortals } from "./layout.js";

const scale = deck.units,
  toRad = Math.PI / 180;
const marks = [
  ["holdTab", 101, 58],
  ["studTab", 102, 58],
  ["widowTab", 103, 65],
  ["nextDoor", 201, 67],
  ["mirrorDoor", 202, 67],
  ["bell", 203, 60],
];
const bound = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function mapPosition(q) {
  return { x: Math.round(q.x * scale), y: Math.round(-q.z * scale) };
}

export async function createWorld(canvas, interact, revue, arena) {
  const [doom, iwad] = await Promise.all([createDoom(), resources(mapBytes)]);
  const report = coinSound();
  doom.FS.writeFile("/doom2.wad", new Uint8Array(iwad));
  doom._casino_boot();
  if (!doom._casino_tick()) throw Error("Doom did not enter MAP01");
  canvas.width = 640;
  canvas.height = 400;
  const surface = canvas.getContext("2d");
  let image, pixels, spriteMask;
  let drawRing, wasInRing = false, ringImage, ringBuildImage;
  let buildJob, lastRingPose = {};

  const voyageView = document.getElementById("voyage"),
    supperView = document.getElementById("widowTable");
  const traced = document.getElementById("traced");
  let lantern = null, lanternBase, lanternSurface, foreground, foregroundPixels;
  let openingLantern, glassKey, wantedGlass, onLanding = false, tableGlass = false;
  const failedGlass = new Set();
  let build, loadingBuild, aboardBuild = false, leftGallery = true, requestedBuild = false;
  const buildRoute = document.getElementById("buildRoute");
  let gpu = null,
    inMap = false,
    table = null,
    chair = null,
    seated = false,
    floor = null;
  let yaw = deck.spawn.yaw,
    position = { x: 0, y: -165 },
    eye = 41,
    last = 0,
    tickTime = 0;
  let anchor = null,
    anchorAt = 0,
    floorKey = "",
    vx = 0,
    vy = 0,
    nextPins = 0;
  let viewWidth = innerWidth,
    viewHeight = innerHeight;
  new ResizeObserver(([entry]) => {
    viewWidth = entry.contentRect.width;
    viewHeight = entry.contentRect.height;
    nextPins = 0;
  }).observe(canvas);
  let frames = 0,
    localTips = 0,
    bursts = 0,
    slotSerial = 0,
    pointer = null,
    dragged = false,
    pointerType = "";
  const slots = new Map(),
    free = [];
  let duet = null;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const doorPins = enginePortals.map((where) => ({
    where, h: 100, el: document.querySelector('.duke-pin[data-duke="' + where.portal + '"]'),
  }));
  const pins = [
    ...doorPins,
    ...marks.map(([id, tag, h]) => ({
      el: document.getElementById(id),
      where: mapPosition(deck.anchors.get(tag)),
      table: tag >= 101 && tag <= 103,
      h,
    })),
    { el: document.getElementById("buildMark"), where: buildBoard, h: 65 },
    ...revue.pins,
  ];
  const scenery = revueScenery(deck, revue, point);
  function heading() {
    document.dispatchEvent(
      new CustomEvent("world:heading", { detail: { yaw, eye: true } }),
    );
  }
  function camera() {
    return {
      position: { x: position.x / 64, y: eye / 64, z: position.y / 64 },
      direction: { x: Math.sin(yaw), y: 0, z: Math.cos(yaw) },
      up: { x: 0, y: 1, z: 0 },
      fov: (2 * Math.atan(100 / 160)) / toRad,
    };
  }
  function rendererName() {
    if (arena.active()) {
      traced.hidden = true;
      if (lanternBase) lanternBase.hidden = true;
      if (lantern) lantern.canvas.hidden = glassKey !== canvas.dataset.ringKey;
      document.body.classList.remove("splat-table");
      return;
    }
    const glassView = !!lantern && !inMap && (onLanding || tableGlass);
    const tracedView = !!gpu && !aboardBuild && !inMap && !glassView;
    traced.hidden = !tracedView;
    if (lanternBase) lanternBase.hidden = !glassView;
    if (lantern) lantern.canvas.hidden = !glassView;
    canvas.dataset.renderer = glassView
      ? "gaussian-splat-" + lantern.backend
      : aboardBuild && !inMap ? "jfbuild-software"
      : tracedView
      ? "webgpu-doom-pathtracer"
      : "doom-software";
    canvas.dataset.level = aboardBuild && !inMap && !glassView ? "HELLBOAT.MAP" : "MAP01";
    document.body.classList.toggle("splat-table", tableGlass && !!tableRoom && glassView);
  }
  function roomBounds() {
    if (tableRoom) {
      const { x, y, width } = tableRoom;
      doom._casino_room_bounds(x-width, x+width, y+tableSouth, y+tableNorth);
    } else doom._casino_room_bounds(0,0,0,0);
    rendererName();
  }
  document.addEventListener("tableworld", roomBounds);
  roomBounds();
  function classic() {
    const old = gpu;
    gpu = null;
    rendererName();
    old?.close();
  }
  // The CPU renderer is immediately playable while WebGPU compiles and submits a real first frame.
  const quality = new URL(location.href).searchParams.get("renderer") || "auto";
  const useGlass = quality === "auto" || quality === "splat" || quality === "build";
  function setBuild(active) {
    aboardBuild = active;
    requestedBuild = false;
    document.getElementById("feedback").textContent = active
      ? "Aboard the Build-engine Hellboat." : "Back on the original promenade.";
    if (active) canvas.dataset.buildSectors = String(build.sectors);
    else delete canvas.dataset.buildSectors;
    buildRoute.textContent = active ? "Return to the original deck" : "Walk to the Build-engine Hellboat";
    rendererName();
  }
  function gallery(x, y) {
    return Math.abs(x-buildBoard.x) < 190 && Math.abs(y-buildBoard.y) < 206;
  }
  function loadBuild() {
    if (build) return Promise.resolve(build);
    if (!buildJob) buildJob = import("./build-engine/view.js").then(m => m.openBuild())
      .then(engine => (build = engine)).finally(() => { buildJob = null; });
    return buildJob;
  }
  function prepareRing(ring, engine) {
    loadCast();
    warmLantern(ring.key);
    if (engine === "build") loadBuild().catch(error => {
      document.getElementById("feedback").textContent = "JFBuild could not open. The Doom view is available.";
      console.warn("Ring renderer:", error.message);
    });
  }
  async function requireRing(ring, engine, spawn, yaw) {
    // MAP01 is already running when a passenger can walk. Duke loads on first sight.
    if (engine === "doom") return;
    const native = await loadBuild();
    const x = ring.x + spawn.x, y = ring.y + spawn.y;
    const height = deck.sectorAt(x / scale, -y / scale).floorHeight + eyeHeight;
    if (!native.draw(x, y, height, yaw)) throw Error("JFBuild could not draw this ring.");
  }
  function visitBuild() {
    if (loadingBuild) return;
    leftGallery = false;
    loadingBuild = (async () => {
      try {
        await loadBuild();
        if (!voyageView.hidden && (gallery(position.x, position.y) || quality === "build") &&
            build.draw(position.x, position.y, eye, yaw)) setBuild(true);
      } catch (error) {
        document.getElementById("feedback").textContent = "The Build deck could not open. The promenade is available.";
        console.warn("Build deck:", error.message);
      }
    })().finally(() => { loadingBuild = null; });
  }
  function buildPassage() {
    if (aboardBuild) {
      leftGallery = false;
      setBuild(false);
      return false;
    }
    requestedBuild = true;
    leftGallery = true;
    return true;
  }
  function loseLantern() {
    const old = lantern;
    lantern = null;
    onLanding = false;
    tableGlass = false;
    delete canvas.dataset.landing;
    rendererName();
    old?.dispose();
  }
  function warmLantern(key = "lantern") {
    if (!useGlass || failedGlass.has(key)) return;
    if (wantedGlass === key) return openingLantern;
    wantedGlass = key;
    // Serialize selection so a fast turn can supersede queued loads. A single
    // canvas, graphics device and shader pipeline survive every crossing.
    const task = Promise.resolve(openingLantern).then(async () => {
      if (wantedGlass !== key || glassKey === key) return;
      glassKey = null;
      onLanding = tableGlass = false;
      rendererName();
      if (lantern) {
        await lantern.select(key);
      } else {
        const { openLantern } = await import("./lantern/view.js");
        let view;
        const lost = () => {
          if (!view || lantern !== view) return;
          failedGlass.add(wantedGlass);
          wantedGlass = glassKey = null;
          loseLantern();
        };
        view = await openLantern(lost, key);
        lantern = view;
      }
      glassKey = key;
      if (!lanternBase) {
        lanternBase = document.createElement("canvas");
        lanternBase.width = 640;
        lanternBase.height = 400;
        lanternBase.setAttribute("aria-hidden", "true");
        lanternBase.className = "lantern-base";
        lanternSurface = lanternBase.getContext("2d", { alpha: false });
        foreground = new ImageData(640, 400);
        foregroundPixels = new Uint32Array(foreground.data.buffer);
      }
      if (!lantern.canvas.isConnected) canvas.before(lanternBase, lantern.canvas);
      rendererName();
    }).catch((e) => {
      failedGlass.add(key);
      console.warn("Using the Doom view for " + key, e.message);
    });
    openingLantern = task;
    return task;
  }
  if (navigator.gpu && quality !== "classic" && quality !== "splat") {
    const fixtures = deck.map.things
      .filter((t) => t.type === 59 || t.type === 2028)
      .map((t) => {
        const sector = deck.sectorAt(t.x / scale, -t.y / scale);
        const height =
          t.type === 59 ? sector.ceilingHeight - 115 : sector.floorHeight + 46;
        return { x: t.x / 64, y: height / 64, z: t.y / 64 };
      });
    import("./doom/pathtracer.js")
      .then((m) =>
        m.traceDeck(
          traced,
          iwad,
          camera(),
          classic,
          fixtures,
          quality === "webgpu",
        ),
      )
      .then((r) => {
        if (r) {
          gpu = r;
          rendererName();
        }
      })
      .catch((error) =>
        console.warn("Using Doom software rendering:", error.message),
      );
  }
  function point(q, height) {
    const dx = q.x - position.x,
      dy = q.y - position.y,
      forward = dx * Math.sin(yaw) + dy * Math.cos(yaw);
    if (forward < 8) return null;
    return {
      x: 0.5 + (dx * Math.cos(yaw) - dy * Math.sin(yaw)) / (2 * forward),
      y: (100 - ((height - eye) * 160) / forward) / 200,
      depth: forward,
    };
  }
  function sync(detail) {
    floor = detail;
    if (detail.self && !seated) {
      const q = mapPosition(detail.project(detail.self, detail.self));
      const key =
        detail.room.key + "/" + detail.room.annex + "/" + detail.layer;
      if (
        !anchor ||
        key !== floorKey ||
        Math.hypot(q.x - position.x, q.y - position.y) > 190
      ) {
        if (key !== floorKey) duet = null;
        position = q;
        vx = vy = 0;
      }
      if (!anchor || key !== floorKey || q.x !== anchor.x || q.y !== anchor.y)
        anchorAt = performance.now();
      anchor = q;
      floorKey = key;
    }
    for (const [id, slot] of slots) {
      if (detail.self && detail.people.has(id) && id !== detail.own) continue;
      doom._casino_peer(slot, 0, 0, 0, 0);
      slots.delete(id);
      free.push(slot);
    }
    if (detail.self)
      for (const [id, q] of detail.people) {
        if (id === detail.own || !Number.isFinite(q.x) || !Number.isFinite(q.y))
          continue;
        let slot = slots.get(id);
        if (slot === undefined) {
          if (!free.length && slotSerial >= 1024) continue;
          slot = free.length ? free.pop() : slotSerial++;
          slots.set(id, slot);
        }
        const loc = mapPosition(detail.project(q, detail.self));
        doom._casino_peer(slot, loc.x, loc.y, 1, id);
      }
    canvas.dataset.passengers = String(slots.size);
  }
  function setTable(t, lane, preview = null) {
    const next = t?.kind ?? preview;
    if (seated && next === null) anchor = null;
    seated = next !== null;
    if (
      seated &&
      ((!table && chair === null) || next !== (table?.kind ?? chair))
    ) {
      const room = tableRooms[next];
      position = closestChair(room, anchor || position);
      yaw = position.y > room.y ? Math.PI : 0;
      heading();
      if (inMap) toggleMap();
    }
    if (seated) releaseMouse();
    table = t;
    chair = preview;
    doom._casino_table(seated ? 1 : 0);
  }
  function toggleMap() {
    if (seated && !inMap) return;
    inMap = !inMap;
    if (inMap) releaseMouse();
    doom._casino_map(Number(inMap));
    rendererName();
  }
  function look(amount) {
    if (!seated && !inMap) {
      yaw += amount;
      yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
      heading();
    }
  }
  function aim(fraction = 0.5) {
    if (!floor?.self) return;
    let best = Infinity,
      id;
    function test(key, loc) {
      const distance = Math.hypot(loc.x - position.x, loc.y - position.y);
      if (distance > 315 || distance < 5) return;
      const screen = point(loc, 42);
      if (!screen || !deck.nav.visible(position, loc, false)) return;
      const miss = Math.abs(screen.x - fraction);
      if (miss > Math.min(0.26, 0.08 + 16 / distance)) return;
      const score = miss + distance * 0.00012;
      if (score < best) {
        best = score;
        id = key;
      }
    }
    for (const [key, q] of floor.people)
      if (key !== floor.own && Number.isFinite(q.x))
        test(key, mapPosition(floor.project(q, floor.self)));
    deck.staff.forEach((npc, i) => test(0xffff0000 + i, npc));
    return id;
  }
  function releaseMouse() {
    if (document.pointerLockElement === canvas) document.exitPointerLock();
  }
  // Release the mouse for menus, the chat composer and keyboard-only navigation.
  const panels = [voyageView, document.getElementById("chatPanel"), ...document.querySelectorAll("dialog")];
  const panelObserver = new MutationObserver(() => {
    if (voyageView.hidden || !panels[1].hidden || document.querySelector("dialog[open]")) releaseMouse();
  });
  for (const panel of panels) panelObserver.observe(panel, { attributes: true, attributeFilter: ["hidden", "open"] });
  document.addEventListener("pointerlockchange", () => {
    document.body.classList.toggle("mouse-look", document.pointerLockElement === canvas);
  });
  document.addEventListener("mousemove", (e) => {
    if (document.pointerLockElement === canvas) {
      if (arena.active()) arena.look(e.movementX * .0035, e.movementY * .9);
      else look(e.movementX * .0035);
    }
  });
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || (!e.isPrimary && !(arena.active() && e.pointerType === "touch" && !pointer))) return;
    pointerType = e.pointerType;
    dragged = false;
    if (pointerType === "mouse") return;
    pointer = { x: e.clientX, y: e.clientY, id: e.pointerId };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (pointer?.id !== e.pointerId) return;
    const delta = e.clientX - pointer.x;
    const dy = e.clientY - pointer.y;
    if (Math.abs(delta) > 1 || (arena.active() && Math.abs(dy) > 1)) {
      dragged = true;
      if (arena.active()) arena.look(delta * .008, dy * 1.05);
      else look(delta * .008);
      pointer.y = e.clientY;
      pointer.x = e.clientX;
    }
  });
  canvas.addEventListener("lostpointercapture", (e) => { if (pointer?.id === e.pointerId) pointer = null; });
  canvas.addEventListener("click", (e) => {
    if (dragged || inMap || e.button !== 0) return;
    const locked = document.pointerLockElement === canvas;
    const b = canvas.getBoundingClientRect();
    const fx = locked ? .5 : (e.clientX - b.left) / b.width;
    const fy = locked ? .5 : (e.clientY - b.top) / b.height;
    if (table) {
      interact("lane", bound(Math.floor(fx * 3), 0, 2));
      return;
    }
    if (seated) return;
    if (!arena.busy() && scenery.use(fx * 640, fy * 400)) return;
    if (!seated && pointerType === "mouse" && !locked && canvas.requestPointerLock) {
      canvas.requestPointerLock()?.catch(() => {
        document.getElementById("feedback").textContent = "Mouse look unavailable. Turn with Q and X.";
      });
      return;
    }
    if (!arena.busy()) interact("tip", aim(fx) ?? 0);
  });
  document.addEventListener("keydown", (e) => {
    if (
      document.getElementById("voyage").hidden ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.repeat ||
      document.querySelector("dialog[open]")
    )
      return;
    const k = e.key.toLowerCase();
    if (k === "v") toggleMap();
    else if (k === "q" || k === "x") look(k === "q" ? -0.24 : 0.24);
  });
  document.getElementById("view").onclick = toggleMap;
  document.addEventListener("world:face", (e) => {
    yaw = e.detail;
    heading();
  });
  function emitBurst(e) {
    if (seated) return;
    const from = mapPosition(e.from),
      to = mapPosition(e.to),
      local = e.actor === floor?.own;
    doom._casino_toss(
      from.x,
      from.y,
      to.x,
      to.y,
      Number(local),
      Number(!!e.ground),
    );
    if (local) canvas.dataset.tips = String(++localTips);
    canvas.dataset.coins = String(++bursts);
    report(local ? 0.075 : 0.035);
  }
  function secondLine(e) {
    duet = {
      at: performance.now(),
      dancers: [mapPosition(e.from), mapPosition(e.to)],
    };
  }
  function drawDuet(now) {
    const t = (now - duet.at) / 1000;
    if (!floor?.self || seated || t >= 2.4) {
      duet = null;
      return;
    }
    if (inMap) return;
    for (const dancer of duet.dancers) {
      if (!deck.nav.visible(position, dancer, false)) continue;
      const p = point(dancer, 59);
      if (!p || p.x < 0 || p.x > 1) continue;
      const ax = p.x * 640,
        ay = p.y * 400;
      for (let i = 0; i < 5; i++) {
        const phase = i * 1.26 + (reducedMotion.matches ? 0 : t * 1.9);
        const x = Math.round(ax + Math.cos(phase) * (15 + i * 3));
        const y = Math.round(
          ay + Math.sin(phase) * 7 - (reducedMotion.matches ? 9 : t * 13),
        );
        surface.fillStyle = i % 2 ? "#a8dbc1" : "#ffe59e";
        surface.fillRect(x - 2, y, 4, 2);
        surface.fillRect(x + 1, y - 6, 1, 7);
        surface.fillRect(x + 2, y - 6, 3, 2);
      }
    }
  }
  document.addEventListener("world:stride", ({ detail }) => {
    vx = detail.x;
    vy = detail.y;
    if (anchor) anchorAt = performance.now();
  });
  const lenses = new Map();
  let previewRequested = false, handLayer, handPixels, handImage;
  function viewCanvas() {
    const c = document.createElement("canvas");
    c.width = 640; c.height = 400;
    return c;
  }
  function paintWindow(ctx, gate, camera, outline, returning, now, previewGlass) {
    const native = (returning ? !aboardBuild : gate.engine === "doom") ? doom : build;
    if (!native) return false;
    const name = returning ? "promenade" : gate.portal;
    let lens = lenses.get(name);
    if (!lens) {
      const canvas = viewCanvas(), actors = returning || gate.portal==="extraction" || gate.portal==="hunt" ? null : viewCanvas();
      lens = { canvas, ctx: canvas.getContext("2d", {alpha: false}), at: -Infinity,
        actors, paint: actors && ringPainter(actors, true), drill: actors && createDrill(gate.portal, rings[gate.ring].wide ? deck.basin : null) };
      lenses.set(name, lens);
    }
    const ring = rings[gate.ring];
    const v = returning ? throughDoor(camera, ringMouth, gate) : throughDoor(camera, gate, ringMouth);
    if (returning && anchor) {
      const weight = bound(Math.abs(camera.y - ringMouth.y) / 28, 0, 1);
      v.x = anchor.x + weight * (v.x - anchor.x);
      v.y = anchor.y + weight * (v.y - anchor.y);
    }
    // The final strides update with the walking camera. Distant openings share a lower budget.
    const x = Math.round(v.x + (returning ? 0 : ring.x)), y = Math.round(v.y + (returning ? 0 : ring.y));
    const moving = x !== lens.x || y !== lens.y || camera.yaw !== lens.yaw || camera.horizon !== lens.horizon;
    const interval = moving ? (outline.distance < 110 ? 0 : 65) : 110;
    if (now - lens.at >= interval || lens.gate !== gate || previewGlass !== lens.glass) {
      let frame;
      if (native === doom) {
        doom._casino_ring(returning ? -1 : 1, camera.horizon);
        doom._casino_pose(x, y, 90 - camera.yaw / toRad);
        const address = doom._casino_frame(0);
        frame = new Uint32Array(doom.HEAPU8.buffer, address, 640*400);
      } else {
        const height = deck.sectorAt(x / scale, -y / scale).floorHeight + v.h;
        frame = native.draw(x, y, height, camera.yaw, camera.horizon);
      }
      if (frame) {
        if (lens.image?.data.buffer !== frame.buffer || lens.image.data.byteOffset !== frame.byteOffset)
          lens.image = new ImageData(new Uint8ClampedArray(frame.buffer, frame.byteOffset, frame.byteLength), 640, 400);
        lens.ctx.putImageData(lens.image, 0, 0);
      }
      if (returning && native !== doom && frame) {
        // The Build deck also carries Doom's wall-clipped public passengers and staff.
        doom._casino_ring(-1, camera.horizon);
        doom._casino_pose(x,y,90 - camera.yaw / toRad);
        const off = doom._casino_frame(2), memory = doom.HEAPU8.buffer;
        const mask = new Uint8Array(memory, doom._casino_sprite_mask(), 640*400);
        const actors = new Uint32Array(memory,off,640*400);
        lens.composite ||= new ImageData(640,400);
        const rgba = lens.words ||= new Uint32Array(lens.composite.data.buffer);
        for (let i=0; i<rgba.length; i++) rgba[i] = mask[i] & 1 ? actors[i] : frame[i];
        lens.ctx.putImageData(lens.composite,0,0);
      }
      if (native === doom || returning) {
        doom._casino_ring(returning ? 1 : 0, returning ? camera.horizon : 0);
        doom._casino_pose(returning ? ring.x + camera.x : position.x, returning ? ring.y + camera.y : position.y,
          90 - camera.yaw / toRad);
        lastRingPose.x = undefined;
      }
      if (!frame) return false;
      if (previewGlass) {
        lantern.draw(v.x, v.y, v.h, camera.yaw, 640, 400, 1, camera.horizon);
        lens.ctx.drawImage(lantern.canvas, 0, 0, 640, 400);
      }
      if (lens.actors) {
        lens.paint({...v, yaw: camera.yaw, horizon: camera.horizon, site: gate.ring,
          layout: ring.wide ? deck.basin : null, flags: 0, mobs: lens.drill.mobs, projectiles: []}, now, previewGlass, reducedMotion.matches);
        lens.ctx.drawImage(lens.actors, 0, 0);
      }
      Object.assign(lens, {at: now, gate, x, y, yaw: camera.yaw, horizon: camera.horizon, glass: previewGlass});
    }
    paintDoor(ctx, outline, lens.canvas, gate.engine === "build");
    return true;
  }
  function paintExit(ctx, p, now) {
    const camera = { x: p.x, y: p.y, h: p.flags & 2 ? 20 : p.flags & 4 ? 49 : eyeHeight, yaw: p.yaw, horizon: p.horizon };
    const outline = doorOutline(camera, ringMouth);
    const clear = p.layout ? wallDepth(p.layout,p.x,p.y,ringMouth.x-p.x,ringMouth.y-p.y)>1 : clearLine(p.x,p.y,ringMouth.x,ringMouth.y);
    if (outline && clear && paintWindow(ctx, p.portal, camera, outline, true, now, false)) {
      canvas.dataset.portals = "promenade";
      return ctx.isPointInPath(outline.path, 320, 200);
    }
    delete canvas.dataset.portals;
    return false;
  }
  function captureHand() {
    // The native Doom hand occupies the lower right. Preserve its silhouette at the film.
    if (!handLayer) {
      handLayer = document.createElement("canvas");
      handLayer.width = 202; handLayer.height = 136;
      handImage = new ImageData(202, 136);
      handPixels = new Uint32Array(handImage.data.buffer);
    }
    for (let y = 0; y < 136; y++) {
      let i = (264 + y) * 640 + 438;
      for (let j = y * 202, end = j + 202; j < end; j++, i++)
        handPixels[j] = spriteMask[i] & 4 ? pixels[i] : 0;
    }
    handLayer.getContext("2d").putImageData(handImage, 0, 0);
  }
  function arenaFrame(now) {
    const p = arena.sample(now);
    const x = Math.round(p.ring.x + p.x), y = Math.round(p.ring.y + p.y);
    const eyeHeight = p.flags & 2 ? 20 : p.flags & 4 ? 49 : 41;
    if (!wasInRing || p.first) {
      wasInRing = true;
      if (inMap) toggleMap();
      canvas.dataset.ringKey = p.ring.key;
      delete canvas.dataset.portalSplats;
      warmLantern(p.ring.key);
      drawRing ||= ringPainter(document.getElementById("ringInk"));
      rendererName();
    }
    doom._casino_ring(p.flags & 2 ? 2 : p.flags & 4 ? 3 : 1, p.horizon);
    const floorEye = doom._casino_pose(x, y, 90 - p.yaw/toRad);
    const isBuild = p.engine === "build" && !!build;
    const bg = isBuild && build.draw(x, y, floorEye-41+eyeHeight, p.yaw, p.horizon);
    if (bg) {
      lastRingPose.x = undefined;
      if (ringBuildImage?.data.buffer !== bg.buffer)
        ringBuildImage = new ImageData(new Uint8ClampedArray(bg.buffer,bg.byteOffset,bg.byteLength),640,400);
      surface.putImageData(ringBuildImage,0,0);
    } else {
      // Static scenery only changes when the camera moves or an animated flat advances.
      const animation = Math.floor(now / 110);
      if (p.first || lastRingPose.x !== x || lastRingPose.y !== y || lastRingPose.yaw !== p.yaw ||
          lastRingPose.horizon !== p.horizon || lastRingPose.eye !== eyeHeight || lastRingPose.animation !== animation ||
          ringImage?.data.buffer !== doom.HEAPU8.buffer) {
        const address = doom._casino_frame(0), memory = doom.HEAPU8.buffer;
        if (ringImage?.data.buffer !== memory)
          ringImage = new ImageData(new Uint8ClampedArray(memory,address,640*400*4),640,400);
        lastRingPose = {x,y,yaw:p.yaw,horizon:p.horizon,eye:eyeHeight,animation};
      }
      surface.putImageData(ringImage,0,0);
    }
    const name = bg ? "jfbuild-software" : "doom-software";
    if (canvas.dataset.renderer !== name || p.first) {
      canvas.dataset.renderer = name;
      canvas.dataset.level = bg ? "HELLBOAT.MAP" : "MAP01";
    }
    const glass = !!lantern && glassKey === p.ring.key;
    if (glass) {
      lantern.canvas.hidden = false;
      lantern.canvas.style.opacity = "1";
      lantern.draw(p.x,p.y,eyeHeight,p.yaw,viewWidth,viewHeight,devicePixelRatio || 1,p.horizon);
    }
    const backend = glass ? lantern.backend : "classic";
    if (canvas.dataset.ringSplats !== backend) canvas.dataset.ringSplats = backend;
    drawRing(p,now,glass,reducedMotion.matches,p.portal && p.site!==2 ? paintExit : null);
    if (++frames % 5 === 0) {
      canvas.dataset.frames = String(frames);
      canvas.dataset.horizon = String(p.horizon);
    }
  }
  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden || voyageView.hidden || (supperView.open && tableRoom?.kind !== 2)) {
      last = 0;
      return;
    }
    const elapsed = last ? Math.min(100, now - last) : 17;
    tickTime += elapsed;
    last = now;
    while (tickTime >= 1000 / 35) {
      doom._casino_tick();
      tickTime -= 1000 / 35;
    }
    if (arena.active()) { arenaFrame(now); return; }
    if (wasInRing) {
      wasInRing = false; doom._casino_ring(0,0);
      delete canvas.dataset.ringKey; delete canvas.dataset.horizon; delete canvas.dataset.ringSplats;
      rendererName();
    }
    if (anchor && !seated) {
      const lead = Math.max(0, Math.min(100, now - anchorAt)) / 1000;
      const prediction = { x: anchor.x + vx * lead, y: anchor.y + vy * lead };
      const dest =
        (vx || vy) && deck.nav.visible(anchor, prediction)
          ? prediction
          : anchor;
      const amount = 1 - Math.exp(-elapsed / 28);
      position = {
        x: position.x + (dest.x - position.x) * amount,
        y: position.y + (dest.y - position.y) * amount,
      };
    }
    eye = doom._casino_pose(
      Math.round(position.x),
      Math.round(position.y),
      90 - yaw / toRad,
    );
    const inGallery = gallery(position.x, position.y);
    if (!inGallery && quality !== "build") leftGallery = true;
    if (!aboardBuild && leftGallery && floor?.self && !seated && !inMap &&
        (quality === "build" || (inGallery && (requestedBuild || quality === "auto")))) visitBuild();
    const north = position.y > 0;
    const passageOpen = floor?.self && hasStair(floor.room.number, north, separate);
    const along = Math.abs(position.y);
    const room = tableRoom;
    const nearby = room || nearestTable(position);
    const windows = [];
    let nearestWindow;
    const deckCamera = { ...position, h: eye, yaw, horizon: 0 };
    if (floor?.self && !room && !inMap && !seated) {
      for (const gate of enginePortals) {
        if (arena.clearingDoor(gate)) continue;
        const outline = doorOutline(deckCamera, gate);
        if (!outline || !deck.nav.visible(position, gate, false)) continue;
        windows.push({ gate, outline });
      }
      windows.sort((a, b) => b.outline.distance - a.outline.distance);
      nearestWindow = windows.at(-1);
      if (!previewRequested && windows.some(({gate}) => gate.engine === "build")) {
        previewRequested = true;
        loadBuild().catch(() => {}); // A crossing retries a failed preview load.
      }
    }
    if (nearestWindow?.outline.distance < 145 && !arena.openingDoor())
      warmLantern(rings[nearestWindow.gate.ring].key);
    else if (floor?.self && !inMap && !arena.openingDoor() && tableDepth(nearby, position) > -72) warmLantern(nearby.key);
    else if (passageOpen && !seated && !inMap && Math.abs(position.x) < 560 && along > 2850)
      warmLantern();
    const visibleLanding = !!(lantern && glassKey === "lantern" && passageOpen && !inMap && !seated &&
      along > 3328 && Math.abs(position.x) < 223);
    const insideGlass = !!(lantern && room && glassKey === room.key && !inMap);
    if (onLanding !== visibleLanding || tableGlass !== insideGlass) {
      onLanding = visibleLanding;
      tableGlass = insideGlass;
      rendererName();
    }
    const glass = onLanding || tableGlass;
    if (glass) {
      const opacity = onLanding ? Math.min(1, (along - 3328) / 48, (223 - Math.abs(position.x)) / 12)
        : seated ? 1 : bound(tableDepth(room, position) / 42, 0, 1);
      if (lantern.canvas.style.opacity !== String(opacity)) lantern.canvas.style.opacity = String(opacity);
      try {
        lantern.draw(position.x - (room?.x || 0), position.y - (room?.y || 0),
          tableGlass && seated ? 34 : eye, yaw, viewWidth, viewHeight, devicePixelRatio || 1);
      } catch (error) {
        console.warn("Lantern Glass render:", error.message);
        failedGlass.add(glassKey);
        loseLantern();
      }
    }
    if (onLanding) {
      const name = north ? "gilt-stair" : "moon-deck";
      if (canvas.dataset.landing !== name) canvas.dataset.landing = name;
    }
    else if (canvas.dataset.landing) delete canvas.dataset.landing;
    const masked = !!gpu && !aboardBuild && !inMap && !glass;
    if (masked) gpu.draw(camera());
    if (!tableRoom && !seated && !inMap && now >= nextPins) scenery.refresh(position);
    const withProps = !tableRoom && !seated && !inMap && scenery.hasVisible();
    const off = doom._casino_frame(masked ? 1 : windows.length || withProps || glass || (aboardBuild && !inMap) ? 2 : 0);
    const memory = doom.HEAPU8.buffer;
    if (!image || image.data.buffer !== memory) {
      image = new ImageData(
        new Uint8ClampedArray(memory, off, 640 * 400 * 4),
        640,
        400,
      );
      pixels = new Uint32Array(memory, off, 640 * 400);
      spriteMask = new Uint8Array(
        memory,
        doom._casino_sprite_mask(),
        640 * 400,
      );
    }
    if (aboardBuild && !inMap) {
      // Share Doom's wall-clipped people, moving tips and dealer hand with the
      // Build sectors. Both cameras follow the same authoritative floor position.
      const background = build.draw(position.x, position.y, eye, yaw);
      if (background) {
        for (let i = 0; i < pixels.length; i++)
          if (!(spriteMask[i] & 1)) pixels[i] = background[i];
      }
    }
    const packetVisible =
      withProps &&
      scenery.draw(pixels, spriteMask, now, !reducedMotion.matches);
    if (glass && lantern) {
      lanternSurface.putImageData(image, 0, 0);
      // Keep wall-clipped passengers, coins and the player's hand above the splats.
      const layer = tableRoom ? 4 : 1;
      for (let i = 0; i < pixels.length; ++i)
        foregroundPixels[i] = spriteMask[i] & layer ? pixels[i] : 0;
      surface.putImageData(foreground, 0, 0);
    } else {
      surface.putImageData(image, 0, 0);
    }
    let previewBackend;
    if (windows.length) {
      const handVisible = windows.some(({outline: o}) => o.x + o.width > 438 && o.y + o.height > 264);
      if (handVisible) captureHand();
      const live = [];
      for (const win of windows) {
        const splats = win === nearestWindow && win.outline.distance < 145 && glassKey === rings[win.gate.ring].key && !!lantern;
        if (splats) previewBackend = lantern.backend;
        if (paintWindow(surface, win.gate, deckCamera, win.outline, false, now, splats)) live.push(win.gate.portal);
      }
      if (handVisible) surface.drawImage(handLayer, 438, 264);
      const names = live.join(" ");
      if (canvas.dataset.portals !== names) canvas.dataset.portals = names;
    } else if (canvas.dataset.portals) delete canvas.dataset.portals;
    if (previewBackend !== canvas.dataset.portalSplats) {
      if (previewBackend) canvas.dataset.portalSplats = previewBackend;
      else delete canvas.dataset.portalSplats;
    }
    if ((canvas.dataset.ghostPacket === "visible") !== packetVisible)
      canvas.dataset.ghostPacket = packetVisible ? "visible" : "hidden";
    if (duet) drawDuet(now);
    revue.paint(now);
    frames++;
    if (frames === 1 || frames % 5 === 0) {
      canvas.dataset.frames = String(frames);
      canvas.dataset.passengerPixels = String(doom._casino_peer_pixels());
    }
    if (now < nextPins) return;
    nextPins = now + 55;
    const exploring = tableRoom && !seated && !inMap;
    const doorPoint = exploring && point({ x: tableRoom.x, y: tableRoom.y + tableSouth }, 69);
    const opposite = tableRoom?.chairs[position.y < tableRoom.y ? 1 : 0];
    const seatPoint = exploring && point(opposite, 49);
    if (doorPoint && seatPoint && Math.abs(doorPoint.x - seatPoint.x) * viewWidth < 115 &&
        Math.abs(doorPoint.y - seatPoint.y) * viewHeight < 40) {
      seatPoint.y = doorPoint.y + 40 / viewHeight;
    }
    for (const [id, spot] of [["doorMark", doorPoint], ["chairMark", seatPoint]]) {
      const pin = document.getElementById(id);
      pin.hidden = !spot || spot.x < .08 || spot.x > .92 || spot.y < .14 || spot.y > .78;
      if (pin.hidden) continue;
      pin.style.visibility = "visible";
      pin.style.left = spot.x * 100 + "%";
      pin.style.top = spot.y * 100 + "%";
    }
    const occupied = [];
    for (const pin of pins) {
      const p = point(pin.where, pin.h);
      const isDoor = !!pin.where.portal;
      const visible =
        !seated &&
        !inMap &&
        (!aboardBuild || pin.where !== buildBoard) &&
        !tableRoom &&
        p &&
        p.depth < 980 &&
        deck.nav.visible(
          position,
          { x: pin.where.x, y: pin.where.y - (pin.table ? 132 : 0) },
          false,
        ) &&
        p.x > (isDoor ? .03 : .09) &&
        p.x < (isDoor ? .97 : .9) &&
        p.y > 0.12 &&
        p.y < 0.75 &&
        !occupied.some(
          (q) =>
            Math.abs(p.x - q.x) * viewWidth < (isDoor ? 80 : 103) &&
            Math.abs(p.y - q.y) * viewHeight < 27,
        );
      pin.el.style.visibility = visible ? "visible" : "hidden";
      if (visible) {
        occupied.push(p);
        const left = p.x * 100 + "%";
        pin.el.style.left = isDoor ? "clamp(3.1rem," + left + ",calc(100% - 3.1rem))" : left;
        const top = p.y * 100 + "%";
        pin.el.style.top = isDoor ? "max(var(--portal-label-clearance)," + top + ")" : top;
      }
    }
  }
  rendererName();
  heading();
  requestAnimationFrame(frame);
  return {
    prepareRing, requireRing, get heading() { return yaw; }, get aboardBuild() { return aboardBuild; },
    warmLantern,
    buildPassage,
    sync,
    setTable,
    aim,
    emitBurst,
    secondLine,
    clearPops() {
      duet = null;
    },
  };
}
