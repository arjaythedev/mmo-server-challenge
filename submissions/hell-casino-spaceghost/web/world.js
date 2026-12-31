import { createDrill } from "./arena/solo.js";
import { carrier, cartLights } from "./lantern/carrier.js";
import { stairExit } from "./lantern/clip.js";
import { hideLayer } from "./lantern/idle.js";
import { quality, useGlass, takeDeck, splatRatio } from "./lantern/boarding.js";
import { eyeHeight, ringMouth, throughDoor, doorOutline, paintDoor, portalLayers } from "./arena/portals.js";
import { rings } from "./arena/game.js";
import { wallDepth } from "./arena/district.js";
import { clearLine } from "./arena/geometry.js";
import { ringPainter, loadCast, warmCast } from "./arena/paint.js";
import { groundActors } from "./lantern/contact.js";
import { pavilions } from "./lantern/pavilions.js";
import { pavilionCamera, stairCamera, waterline } from "./lantern/waterline.js";
import { loadWardrobe } from "./lantern/wardrobe.js";
import { installDie, loadGratuity, drawSecondLine } from "./lantern/gratuity.js";
import { loadLights, lightActors } from "./lantern/bounce.js";
import { createCrowd } from "./doom/crowd.js";
import { coinSound } from "./doom/resources.js";
import { deck } from "./map.js";
import { stand } from "./lantern/bandstand.js";
import { deckFrame, standFrame, withCart } from "./lantern/stand-frame.js";
import { revueScenery } from "./revue-world.js";
import { separate, tableRoom } from "./lobby.js";
import { tableRooms, tableSouth, tableDepth, nearestTable, closestChair } from "./table-rooms.js";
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

export function createWorld(canvas, interact, revue, arena, [doom, iwad]) {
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
  let lantern = null, lanternBase, lanternSurface, foreground, foregroundPixels, gratuity, wardrobe;
  let deckGlass = null, deckRequested = false, deckOverlap = false;
  const river = useGlass && doom._casino_sky ? waterline() : null;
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
  let pixelRatio = 1,
    viewWidth = innerWidth,
    viewHeight = innerHeight;
  new ResizeObserver(([entry]) => {
    viewWidth = entry.contentRect.width;
    viewHeight = entry.contentRect.height;
    nextPins = 0;
  }).observe(canvas);
  let frames = 0,
    localTips = 0,
    bursts = 0,
    pointer = null,
    dragged = false,
    pointerType = "";
  const crowd = createCrowd(doom, mapPosition);
  const passengers = crowd.passengers;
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
  function showGlass(view, visible) {
    if (!view) return;
    if (visible) view.canvas.hidden = false;
    else hideLayer(view.canvas, view.park);
  }
  function rendererName() {
    if (arena.active() || seated || inMap) gratuity?.hide();
    if (arena.active() || inMap) wardrobe?.hide();
    if (arena.active() || inMap || !deckGlass) river?.hide();
    if (arena.active()) {
      traced.hidden = true;
      if (lanternBase) lanternBase.hidden = true;
      showGlass(deckGlass, false);
      delete canvas.dataset.deckSplats;
      showGlass(lantern, glassKey === canvas.dataset.ringKey);
      document.body.classList.remove("splat-table");
      return;
    }
    const glassView = !!lantern && !inMap && (onLanding || tableGlass);
    const tracedView = !!gpu && !aboardBuild && !inMap && !glassView;
    const deckView = !!deckGlass && !inMap && !seated && (!glassView || deckOverlap);
    traced.hidden = !tracedView;
    if (lanternBase) lanternBase.hidden = !glassView && !(deckView && !tracedView);
    showGlass(deckGlass, deckView);
    if (deckView) canvas.dataset.deckSplats = deckGlass.backend;
    else delete canvas.dataset.deckSplats;
    showGlass(lantern, glassView);
    canvas.dataset.renderer = glassView
      ? "gaussian-splat-" + lantern.backend
      : aboardBuild && !inMap ? "jfbuild-software"
      : tracedView
      ? "webgpu-doom-pathtracer"
      : "doom-software";
    canvas.dataset.level = aboardBuild && !inMap && !glassView ? "HELLBOAT.MAP" : "MAP01";
    document.body.classList.toggle("splat-table", tableGlass && !!tableRoom && glassView);
  }
  let visibleRoom;
  function roomBounds() {
    if (tableRoom) {
      const { x, south, north, width } = tableRoom;
      visibleRoom = [x-width, x+width, south, north];
    } else if (onLanding) {
      // The painted river replaces the view into the rest of MAP01.
      // Keep the landing's occupants, including real guests and coins.
      const north = position.y > 0;
      visibleRoom = [-224, 224, north ? 3168 : -3744, north ? 3744 : -3168];
    } else visibleRoom = null;
    if (visibleRoom) doom._casino_room_bounds(...visibleRoom);
    else doom._casino_room_bounds(0,0,0,0);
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
  let lights;
  if (useGlass && doom._casino_die) installDie(doom)
    .catch(e => console.warn("Using the native tip", e.message));
  if (useGlass && doom._casino_wardrobe) loadWardrobe().then(view => {
    wardrobe = view;
    canvas.before(view.canvas);
  }).catch(e => console.warn("Using the native costumes", e.message));
  if (useGlass && doom._casino_hand) loadGratuity().then(view => {
    gratuity = view;
    canvas.after(view.canvas);
  }).catch(e => console.warn("Using the native glove", e.message));
  if (useGlass) loadLights().then(field => { lights = field; })
    .catch(e => console.warn("Keeping Doom's native sprite colours", e.message));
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
  function prepareRing(ring, engine, drill) {
    loadCast();
    warmLantern(ring.key);
    if (useGlass && !failedGlass.has(ring.key)) warmCast(ring.wide || drill);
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
    deckOverlap = false;
    glassKey = null;
    delete canvas.dataset.landing;
    roomBounds();
    old?.dispose();
  }
  function prepareBase() {
    if (lanternBase) return;
    lanternBase = document.createElement("canvas");
    lanternBase.width = 640;
    lanternBase.height = 400;
    lanternBase.setAttribute("aria-hidden", "true");
    lanternBase.className = "lantern-base";
    lanternSurface = lanternBase.getContext("2d", { alpha: false });
    foreground = new ImageData(640, 400);
    foregroundPixels = new Uint32Array(foreground.data.buffer);
    canvas.before(lanternBase);
  }
  function loseDeck() {
    deckGlass?.dispose();
    deckGlass = null;
    rendererName();
  }
  async function warmDeck() {
    // Door previews can draw an arena while the player is still walking
    // on the deck. Keep their cameras and render targets independent.
    deckRequested = true;
    try {
      const view = await takeDeck(loseDeck);
      if (!view) return;
      deckGlass = view;
      prepareBase();
      lanternBase.after(view.canvas);
      rendererName();
    } catch (e) {
      console.warn("Using the native deck", e.message);
      loseDeck();
    }
  }
  function warmLantern(key = "lantern") {
    if (!useGlass || failedGlass.has(key)) return;
    if (wantedGlass === key) return openingLantern;
    wantedGlass = key;
    if (key === "lantern" || pavilions.get(key)?.vista) river?.approach(key);
    // Serialize selection so a fast turn can supersede queued loads. A single
    // canvas, graphics device and shader pipeline survive every crossing.
    const task = Promise.resolve(openingLantern).then(async () => {
      if (wantedGlass !== key || glassKey === key) return;
      glassKey = null;
      onLanding = tableGlass = deckOverlap = false;
      roomBounds();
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
      prepareBase();
      if (!lantern.canvas.isConnected) canvas.before(lantern.canvas);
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
    import("./doom/trace.js")
      .then((m) =>
        m.openTrace(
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
  let cart, shadows, gleam;
  function sync(detail) {
    if (useGlass && detail.exchange !== floor?.exchange) {
      cart = detail.exchange && carrier(deck, tableRooms, detail.exchange);
      shadows = cart && cartLights(deck, cart);
      gleam = undefined;
    }
    floor = detail;
    if (detail.self && !seated) {
      if (useGlass && !deckRequested) warmDeck();
      const q = mapPosition(detail.project(detail.self, detail.self));
      if (detail.atExchange && cart && cart.room === tableRoom?.key) {
        yaw = Math.atan2(cart.x + (tableRoom?.x || 0) - q.x, cart.y + (tableRoom?.y || 0) - q.y);
        heading();
      }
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
    crowd.sync(detail);
    canvas.dataset.passengers = String(passengers.length);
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
    rendererName();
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
      // A guest on the far side of the painted river or a pavilion wall
      // still exists on the network. Match the actor mask used to draw it.
      if (visibleRoom && (onLanding || tableGlass)) {
        const [west, east, south, north] = visibleRoom;
        if (loc.x < west || loc.x > east || loc.y < south || loc.y > north) return;
      }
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
    for (const actor of passengers) test(actor.id, actor);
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
    const view = canvas.getBoundingClientRect();
    const bottom = document.querySelector(".top-tools").getBoundingClientRect().bottom;
    duet = {
      at: performance.now(),
      peer: e.actor === floor.own ? e.hit : e.actor,
      clearance: 400*(bottom-view.top)/Math.max(1, view.height),
    };
  }
  function drawDuet(now, cast) {
    const t = (now - duet.at) / 1000;
    const dancer = crowd.passenger(duet.peer);
    if (!floor?.self || !dancer || seated || t >= 2.4) {
      duet = null;
      return;
    }
    if (inMap || !deck.nav.visible(position, dancer, false)) return;
    const feet = deck.sectorAt(dancer.x / scale, -dancer.y / scale).floorHeight;
    const p = point(dancer, feet + 77);
    if (!p || p.x < 0 || p.x > 1 || p.y < -.25) return;
    drawSecondLine(cast || surface, wardrobe?.notes, p, t, reducedMotion.matches, duet.clearance);
    return point(dancer, feet + 48);
  }
  document.addEventListener("world:stride", ({ detail }) => {
    vx = detail.x;
    vy = detail.y;
    if (anchor) anchorAt = performance.now();
  });
  const lenses = new Map();
  const projection = portalLayers(rendererName);
  let costumeExit = false;
  function showCast(cast, clip = "") {
    if (canvas.previousElementSibling !== cast.canvas) canvas.before(cast.canvas);
    if (cast.canvas.style.clipPath !== clip) cast.canvas.style.clipPath = clip;
    if (cast.canvas.hidden) cast.canvas.hidden = false;
  }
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
    // Both cameras keep their own render target. Update the return view
    // even while the tile beneath it is still arriving.
    const glass = previewGlass && (returning ? deckGlass : lantern);
    const destination = returning ? deckGlass : glass;
    if (destination) destination.draw(v.x, v.y, v.h, camera.yaw, viewWidth, viewHeight,
      pixelRatio, camera.horizon, returning ? gate.y : ringMouth.y);
    if (now - lens.at >= interval || lens.gate !== gate || previewGlass !== lens.glass) {
      let frame;
      const publicMode = glass ? 6 | 4096 | (wardrobe?.mode ?? 0) : 2;
      if (native === doom) {
        doom._casino_ring(returning ? -1 : 1, camera.horizon);
        doom._casino_pose(x, y, 90 - camera.yaw / toRad);
        const address = doom._casino_frame(returning && glass ? publicMode : 0);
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
      if (returning && frame && (glass || native !== doom)) {
        // Doom clips public passengers and staff against the walls, even
        // when JFBuild draws the architecture behind the splats.
        let actors = frame;
        if (native !== doom) {
          doom._casino_ring(-1, camera.horizon);
          doom._casino_pose(x,y,90 - camera.yaw / toRad);
          const off = doom._casino_frame(publicMode);
          actors = new Uint32Array(doom.HEAPU8.buffer,off,640*400);
        }
        const mask = new Uint8Array(doom.HEAPU8.buffer, doom._casino_sprite_mask(), 640*400);
        lens.publicView ||= viewCanvas().getContext("2d");
        lens.composite ||= new ImageData(640,400);
        const rgba = lens.words ||= new Uint32Array(lens.composite.data.buffer);
        const h = deck.sectorAt(x / scale, -y / scale).floorHeight + v.h;
        const clothes = glass && wardrobe?.prepare(doom);
        lightActors(rgba, actors, mask, 1, glass ? lights : null, "promenade", x, y, h, camera.yaw, clothes);
        lens.cast = glass && wardrobe?.draw(clothes, lights, "promenade",
          null, camera.yaw, viewWidth * pixelRatio,
          { x, y, h, horizon: camera.horizon, fittings: Number(deckGlass?.canvas.dataset.fittings) });
        lens.publicView.putImageData(lens.composite,0,0);
        if (glass) {
          groundActors(lens.cast || lens.publicView, mask, { ...camera, x, y, h, clothes, lights, key: "promenade" }, 1, deck, passengers);
        }
        else lens.ctx.drawImage(lens.publicView.canvas,0,0);
      }
      if (native === doom || returning) {
        doom._casino_ring(returning ? 1 : 0, returning ? camera.horizon : 0);
        doom._casino_pose(returning ? ring.x + camera.x : position.x, returning ? ring.y + camera.y : position.y,
          90 - camera.yaw / toRad);
        lastRingPose.x = undefined;
      }
      if (!frame) return false;
      if (lens.actors) {
        lens.paint({...v, yaw: camera.yaw, horizon: camera.horizon, site: gate.ring,
          layout: ring.wide ? deck.basin : null, flags: 0, mobs: lens.drill.mobs, projectiles: []}, now, previewGlass, reducedMotion.matches,
          null, previewGlass && lights?.get(ring.key), viewWidth * pixelRatio);
        if (!glass) lens.ctx.drawImage(lens.actors, 0, 0);
      }
      Object.assign(lens, {at: now, gate, x, y, yaw: camera.yaw, horizon: camera.horizon, glass: previewGlass});
    }
    let foreground = lens.canvas;
    if (glass) {
      projection.project(lens.canvas, glass.canvas, outline.clip, lens.actors);
      if (returning && lens.cast) {
        costumeExit = true;
        showCast(lens.cast, outline.clip);
      }
      foreground = returning ? lens.publicView.canvas : null;
    }
    paintDoor(ctx, outline, foreground, gate.engine === "build", !!glass);
    return true;
  }
  function paintExit(ctx, p, now) {
    const camera = { x: p.x, y: p.y, h: p.flags & 2 ? 20 : p.flags & 4 ? 49 : eyeHeight, yaw: p.yaw, horizon: p.horizon };
    const outline = doorOutline(camera, ringMouth);
    const clear = p.layout ? wallDepth(p.layout,p.x,p.y,ringMouth.x-p.x,ringMouth.y-p.y)>1 : clearLine(p.x,p.y,ringMouth.x,ringMouth.y);
    const splats = deckGlass?.canvas.dataset.ready === "true";
    if (outline && clear && paintWindow(ctx, p.portal, camera, outline, true, now, splats)) {
      canvas.dataset.portals = "promenade";
      if (splats) canvas.dataset.portalSplats = deckGlass.backend;
      else delete canvas.dataset.portalSplats;
      return ctx.isPointInPath(outline.path, ctx.canvas.width / 2, ctx.canvas.height / 2);
    }
    delete canvas.dataset.portals;
    delete canvas.dataset.portalSplats;
    return false;
  }
  function captureHand(colors, lit) {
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
        handPixels[j] = (lit ? spriteMask[i] >>> 3 === 31 : spriteMask[i] & 4) ? colors[i] : 0;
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
    const glass = !!lantern && glassKey === p.ring.key &&
      (!pavilions.get(p.ring.key)?.vista || river?.approach(p.ring.key));
    const height = floorEye-41+eyeHeight;
    const bg = isBuild && build.draw(x, y, height, p.yaw, p.horizon);
    // The private districts occupy real sectors in MAP01. Both views
    // read the same material IDs, with the ring's shifted horizon.
    const capture = glass && p.ring.wide && river && doom._casino_facets ? 2048 | 4096 : 0;
    if (bg) {
      lastRingPose.x = undefined;
      if (capture) doom._casino_frame(capture);
      if (ringBuildImage?.data.buffer !== bg.buffer)
        ringBuildImage = new ImageData(new Uint8ClampedArray(bg.buffer,bg.byteOffset,bg.byteLength),640,400);
      surface.putImageData(ringBuildImage,0,0);
    } else {
      // Static scenery only changes when the camera moves or an animated flat advances.
      const animation = Math.floor(now / 110);
      if (p.first || lastRingPose.x !== x || lastRingPose.y !== y || lastRingPose.yaw !== p.yaw ||
          lastRingPose.horizon !== p.horizon || lastRingPose.eye !== eyeHeight || lastRingPose.animation !== animation ||
          lastRingPose.capture !== capture || ringImage?.data.buffer !== doom.HEAPU8.buffer) {
        const address = doom._casino_frame(capture), memory = doom.HEAPU8.buffer;
        if (ringImage?.data.buffer !== memory)
          ringImage = new ImageData(new Uint8ClampedArray(memory,address,640*400*4),640,400);
        lastRingPose = {x,y,yaw:p.yaw,horizon:p.horizon,eye:eyeHeight,animation,capture};
      }
      surface.putImageData(ringImage,0,0);
    }
    const name = bg ? "jfbuild-software" : "doom-software";
    if (canvas.dataset.renderer !== name || p.first) {
      canvas.dataset.renderer = name;
      canvas.dataset.level = bg ? "HELLBOAT.MAP" : "MAP01";
    }
    if (glass) {
      lantern.canvas.hidden = false;
      lantern.canvas.style.opacity = "1";
      lantern.draw(p.x,p.y,height,p.yaw,viewWidth,viewHeight,pixelRatio,p.horizon);
    }
    let ringFloor;
    if (glass && river) {
      const sky = capture && doom._casino_sky();
      const planes = capture && doom._casino_floor();
      const mask = sky || planes;
      const memory = doom.HEAPU8.buffer;
      const camera = pavilionCamera(p.ring.key,p.x,p.y,height,p.horizon);
      if (camera) camera.image = standFrame(lantern.canvas,p.ring.key);
      const columns = mask && new Uint8Array(memory,mask,640*400);
      const facets = planes && new Uint8Array(memory,doom._casino_facets(),1024);
      if (facets) ringFloor = { columns, planes:facets };
      river.draw(lantern.canvas,columns,p.yaw,
        viewWidth*pixelRatio, {
          camera, sky: !!sky || !!camera?.hall?.vista, seconds: reducedMotion.matches ? null : now/1000,
          finishes: planes ? doom._casino_finishes() : 0, facets,
        });
    } else river?.hide();
    const backend = glass ? lantern.backend : "classic";
    if (canvas.dataset.ringSplats !== backend) canvas.dataset.ringSplats = backend;
    costumeExit = false;
    drawRing(p,now,glass,reducedMotion.matches,p.portal && p.site!==2 ? paintExit : null,
      glass && lights?.get(p.ring.key), viewWidth * pixelRatio, p.ring.wide ? deck : null, ringFloor);
    projection.finish();
    if (!costumeExit) wardrobe?.hide();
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
    pixelRatio = splatRatio(viewWidth, viewHeight);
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
      const ink = document.getElementById("ringInk");
      if (ink.width > 640) ink.width = ink.height = 1;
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
    if (floor?.self && !inMap && !arena.openingDoor()) {
      const goal = floor.destination;
      const table = goal && nearestTable(goal);
      const gate = floor.guidedPortal && enginePortals.find(g => g.portal === floor.guidedPortal);
      if (room) warmLantern(room.key);
      else if (gate || nearestWindow) warmLantern(rings[(gate || nearestWindow.gate).ring].key);
      else if (table && tableDepth(table, goal) > 0) warmLantern(table.key);
      else if (goal && Math.abs(goal.x) < 224 && Math.abs(goal.y) > 3328) warmLantern();
      else if (passageOpen && !seated && Math.abs(position.x) < 560 && along > 2850) warmLantern();
      else if (vx || vy) {
        // A new passenger can be standing in the aisle within the preload
        // radius. Only fetch the pavilion if the next step brings it closer.
        const nearby = nearestTable(position);
        const depth = tableDepth(nearby, position);
        if (depth > -72 && tableDepth(nearby, {x: position.x + .05*vx, y: position.y + .05*vy}) > depth)
          warmLantern(nearby.key);
      }
    }
    const visibleLanding = !!(lantern && glassKey === "lantern" && passageOpen && !inMap && !seated &&
      along > 3328 && Math.abs(position.x) < 223 && river?.approach());
    const insideGlass = !!(lantern && room && glassKey === room.key && !inMap && river?.approach(room.key));
    const landingName = north ? "gilt-stair" : "moon-deck";
    const seconds = reducedMotion.matches ? null : now/1000;
    // The dedicated models fade in over the detailed deck. Keep its camera
    // moving through the doorway, then suspend it once the new view is opaque.
    const opacity = visibleLanding ? Math.min(1, (along - 3328) / 48, (223 - Math.abs(position.x)) / 12)
      : insideGlass && !seated ? bound(tableDepth(room, position) / 42, 0, 1) : 1;
    // The warm end of the stair is open to the wheelhouse. Its view
    // continues on the same bearing from either side of the stair crest.
    const exit = visibleLanding && opacity === 1 && deckGlass &&
      stairExit(position.x, position.y, eye, yaw);
    const overlap = opacity < 1 || !!exit;
    if (onLanding !== visibleLanding || tableGlass !== insideGlass ||
        deckOverlap !== overlap ||
        (visibleLanding && canvas.dataset.landing !== landingName)) {
      onLanding = visibleLanding;
      tableGlass = insideGlass;
      deckOverlap = overlap;
      roomBounds();
      if (onLanding) canvas.dataset.landing = landingName;
      else delete canvas.dataset.landing;
    }
    if (!tableRoom && !seated && !inMap && now >= nextPins) scenery.refresh(position);
    const withProps = !tableRoom && !seated && !inMap && scenery.hasVisible();
    if (deckGlass && !deckGlass.canvas.hidden) {
      const strength = opacity < 1 ? String(1-opacity) : "1";
      deckGlass.canvas.style.clipPath = exit?.clip || "";
      if (deckGlass.canvas.style.opacity !== strength) deckGlass.canvas.style.opacity = strength;
      try {
        deckGlass.draw(position.x, exit?.y ?? position.y, exit?.eye ?? eye, yaw,
          viewWidth, viewHeight, pixelRatio, 0, exit?.doorY, seconds,
          cart?.room ? undefined : cart, withProps && !exit ? scenery.models() : undefined);
      } catch (error) {
        console.warn("Deck render failed", error.message);
        loseDeck();
      }
    }
    if (onLanding || tableGlass) {
      if (lantern.canvas.style.opacity !== String(opacity)) lantern.canvas.style.opacity = String(opacity);
      try {
        lantern.draw(position.x - (room?.x || 0), position.y - (room?.y || 0),
          tableGlass && seated ? 34 : eye, yaw, viewWidth, viewHeight, pixelRatio,
          0, undefined, seconds, room && cart?.room === room.key && !seated ? cart : undefined);
      } catch (error) {
        console.warn("Lantern Glass render:", error.message);
        failedGlass.add(glassKey);
        loseLantern();
      }
    }
    if (!onLanding && canvas.dataset.landing) delete canvas.dataset.landing;
    const glass = onLanding || tableGlass;
    const masked = !!gpu && !aboardBuild && !inMap && !glass;
    if (masked) gpu.draw(camera());
    const litDeck = deckGlass && !deckGlass.canvas.hidden && deckGlass.canvas.dataset.ready === "true";
    const splitDeck = litDeck && !masked;
    const capture = windows.length || withProps || glass || splitDeck || (aboardBuild && !inMap);
    const pose = (litDeck || glass) && gratuity ? doom._casino_hand() : 0;
    const lightKey = glass ? glassKey : "promenade";
    const east = position.x - (tableGlass ? room.x : 0);
    const northing = position.y - (tableGlass ? room.y : 0);
    gratuity?.draw(pose, lights, lightKey, east, northing, eye, yaw, reducedMotion.matches,
      viewWidth * pixelRatio);
    const outside = river && litDeck && !glass && !inMap;
    const off = doom._casino_frame((masked ? 1 : capture ? 2 : 0) | (outside ? 2048 | 4096 : 0) |
      (litDeck || glass ? 4 : 0) | (pose ? 8 : 0) | (wardrobe && (litDeck || glass) ? wardrobe.mode : 0));
    const memory = doom.HEAPU8.buffer;
    const sky = outside && doom._casino_sky();
    const flats = outside && doom._casino_facets && doom._casino_floor?.();
    const mask = sky || flats;
    const surfaceCamera = onLanding ? stairCamera(position.x,position.y,eye)
      : tableGlass ? pavilionCamera(glassKey,east,northing,seated ? 34 : eye) : deckCamera;
    if (cart && !onLanding && (tableGlass ? cart.room === glassKey && !seated : !cart.room && litDeck)) {
      if (shadows) {
        const step = shadows.next();
        if (step.done) {
          gleam = step.value;
          shadows = null;
        }
      }
      if (gleam && (tableGlass ? lantern : deckGlass).canvas.dataset.cartSplats) surfaceCamera.gleam = gleam;
    }
    const stands = withProps && litDeck && !glass ? Number(deckGlass.canvas.dataset.stands) : 0;
    if (stands & stand.boat) surfaceCamera.crossing = true;
    const instruments = scenery.instruments(stands);
    if (onLanding || tableGlass) surfaceCamera.image = standFrame(lantern.canvas,glassKey);
    else if (litDeck) surfaceCamera.image = deckFrame(deckGlass.canvas,instruments?.[0]?.kind);
    if (surfaceCamera.gleam)
      surfaceCamera.image = withCart((tableGlass ? lantern : deckGlass).canvas,surfaceCamera.image,cart);
    const shore = river?.draw(deckGlass?.canvas ?? lantern?.canvas, mask && new Uint8Array(memory, mask, 640*400),
      yaw, viewWidth * pixelRatio, {
        sky: !!sky || onLanding || tableGlass,
        fade: glass ? opacity : 1,
        camera: surfaceCamera,
        seconds,
        finishes: flats ? doom._casino_finishes() : 0,
        facets: flats && new Uint8Array(memory, doom._casino_facets(), 1024),
      });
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
    const split = splitDeck || (glass && lantern);
    const clothes = (split || (masked && litDeck)) && wardrobe?.prepare(doom);
    if (split) {
      lanternSurface.putImageData(image, 0, 0);
      // Keep wall-clipped passengers, coins and the player's hand above the splats.
      const layer = tableRoom || onLanding ? 4 : 1;
      lightActors(foregroundPixels, pixels, spriteMask, layer, lights,
        lightKey, east, northing, eye, yaw, clothes);
    } else if (masked && litDeck) {
      // Retain the native sky above the tracer until the river has rendered.
      lightActors(pixels, pixels, spriteMask, shore ? 1 : 3, lights, "promenade",
        position.x, position.y, eye, yaw, clothes);
    }
    const cast = wardrobe?.draw(clothes, lights,
      lightKey, tableGlass ? room : null, yaw, viewWidth * pixelRatio,
      tableGlass ? {x:east,y:northing,h:seated ? 34 : eye,fade:opacity} :
        litDeck && { ...deckCamera, instruments,
          fittings: Number(deckGlass.canvas.dataset.fittings) });
    if (cast) showCast(cast);
    const packetVisible =
      withProps &&
      scenery.draw(split ? foregroundPixels : pixels, spriteMask, now, !reducedMotion.matches, stands, deckCamera, clothes);
    surface.putImageData(split ? foreground : image, 0, 0);
    if (split || (masked && litDeck))
      groundActors(cast || surface, spriteMask, { ...deckCamera, clothes, lights, key: lightKey,
        origin: tableGlass ? room : null }, tableRoom || onLanding ? 4 : 1, deck, passengers);
    let previewBackend;
    if (windows.length) {
      const handVisible = !pose && windows.some(({outline: o}) => o.x + o.width > 438 && o.y + o.height > 264);
      if (handVisible) captureHand(split ? foregroundPixels : pixels, litDeck || glass);
      const live = [];
      for (const win of windows) {
        const splats = win === nearestWindow && glassKey === rings[win.gate.ring].key && !!lantern;
        if (paintWindow(surface, win.gate, deckCamera, win.outline, false, now, splats)) {
          if (cast && splats) {
            cast.save();
            cast.globalCompositeOperation = "destination-out";
            cast.fill(win.outline.path);
            cast.restore();
          }
          if (splats) previewBackend = lantern.backend;
          live.push(win.gate.portal);
        }
      }
      if (handVisible) surface.drawImage(handLayer, 438, 264);
      const names = live.join(" ");
      if (canvas.dataset.portals !== names) canvas.dataset.portals = names;
    } else if (canvas.dataset.portals) delete canvas.dataset.portals;
    projection.finish();
    if (previewBackend !== canvas.dataset.portalSplats) {
      if (previewBackend) canvas.dataset.portalSplats = previewBackend;
      else delete canvas.dataset.portalSplats;
    }
    if ((canvas.dataset.ghostPacket === "visible") !== packetVisible)
      canvas.dataset.ghostPacket = packetVisible ? "visible" : "hidden";
    const partner = duet && drawDuet(now, cast);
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
    // Give the returning chip and the guest's face priority over a label
    // behind them for the duration of the duet.
    const occupied = partner ? [partner] : [];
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
