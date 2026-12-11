import createDoom from "./doom/engine.js";
import { resources, coinSound } from "./doom/resources.js";
import { deck, mapBytes } from "./map.js";
import { revueScenery } from "./revue-world.js";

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

export async function createWorld(canvas, interact, revue) {
  const [doom, iwad] = await Promise.all([createDoom(), resources(mapBytes)]);
  const report = coinSound();
  doom.FS.writeFile("/doom2.wad", new Uint8Array(iwad));
  doom._casino_boot();
  if (!doom._casino_tick()) throw Error("Doom did not enter MAP01");
  canvas.width = 640;
  canvas.height = 400;
  const surface = canvas.getContext("2d");
  let image, pixels, spriteMask;
  const voyageView = document.getElementById("voyage"),
    supperView = document.getElementById("widowTable");
  const traced = document.getElementById("traced");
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
    dragged = false;
  const slots = new Map(),
    free = [];
  let duet = null;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const pins = marks
    .map(([id, tag, h]) => ({
      el: document.getElementById(id),
      where: mapPosition(deck.anchors.get(tag)),
      table: tag >= 101 && tag <= 103,
      h,
    }))
    .concat(revue.pins);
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
    const tracedView = !!gpu && !inMap;
    traced.hidden = !tracedView;
    canvas.dataset.renderer = tracedView
      ? "webgpu-doom-pathtracer"
      : "doom-software";
    canvas.dataset.level = "MAP01";
  }
  function classic() {
    const old = gpu;
    gpu = null;
    rendererName();
    old?.close();
  }
  // The CPU renderer is immediately playable while WebGPU compiles and submits a real first frame.
  const quality = new URL(location.href).searchParams.get("renderer") || "auto";
  if (navigator.gpu && quality !== "classic") {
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
      const desk = mapPosition(deck.anchors.get(101 + next));
      position = { x: desk.x, y: desk.y - 145 };
      yaw = 0;
      heading();
      if (inMap) toggleMap();
    }
    table = t;
    chair = preview;
    doom._casino_table(seated ? 1 : 0);
  }
  function toggleMap() {
    if (seated && !inMap) return;
    inMap = !inMap;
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
  canvas.addEventListener("pointerdown", (e) => {
    pointer = { x: e.clientX, id: e.pointerId };
    dragged = false;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (pointer?.id !== e.pointerId) return;
    const delta = e.clientX - pointer.x;
    if (Math.abs(delta) > 1) {
      dragged = true;
      look(delta * 0.008);
      pointer.x = e.clientX;
    }
  });
  canvas.addEventListener("lostpointercapture", () => {
    pointer = null;
  });
  canvas.addEventListener("click", (e) => {
    if (dragged || inMap) return;
    const b = canvas.getBoundingClientRect(),
      fx = (e.clientX - b.left) / b.width;
    if (table) {
      interact("lane", bound(Math.floor(fx * 3), 0, 2));
      return;
    }
    if (seated) return;
    if (scenery.use(fx * 640, ((e.clientY - b.top) * 400) / b.height)) return;
    interact("tip", aim(fx) ?? 0);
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
  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden || voyageView.hidden || supperView.open) {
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
    const masked = !!gpu && !inMap;
    if (masked) gpu.draw(camera());
    if (!seated && !inMap && now >= nextPins) scenery.refresh(position);
    const withProps = !seated && !inMap && scenery.hasVisible();
    const off = doom._casino_frame(masked ? 1 : withProps ? 2 : 0);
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
    const packetVisible =
      withProps &&
      scenery.draw(pixels, spriteMask, now, !reducedMotion.matches);
    surface.putImageData(image, 0, 0);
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
    const occupied = [];
    for (const pin of pins) {
      const p = point(pin.where, pin.h);
      const visible =
        !seated &&
        !inMap &&
        p &&
        p.depth < 980 &&
        deck.nav.visible(
          position,
          { x: pin.where.x, y: pin.where.y - (pin.table ? 132 : 0) },
          false,
        ) &&
        p.x > 0.09 &&
        p.x < 0.9 &&
        p.y > 0.12 &&
        p.y < 0.75 &&
        !occupied.some(
          (q) =>
            Math.abs(p.x - q.x) * viewWidth < 103 &&
            Math.abs(p.y - q.y) * viewHeight < 27,
        );
      pin.el.style.visibility = visible ? "visible" : "hidden";
      if (visible) {
        occupied.push(p);
        pin.el.style.left = p.x * 100 + "%";
        pin.el.style.top = p.y * 100 + "%";
      }
    }
  }
  rendererName();
  heading();
  requestAnimationFrame(frame);
  return {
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
