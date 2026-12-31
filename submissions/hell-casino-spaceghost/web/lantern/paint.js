// The two ends of MAP01 are 7,488 units apart. Place both in the same stairwell
// coordinate system so the other landing is visible through the arch before crossing.
import {
  GaussianSplatRenderer,
  SplatMesh,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
  WebGPURenderer,
} from "./library.js";
import { spanX, spanY } from "./heading.js";
import { pavilions } from "./pavilions.js";
import { tide, floatHull, modelBoat, modelScale } from "./mooring.js";
import { bandstand } from "./bandstand.js";
import { receiveStand } from "./stand-frame.js";
import { get } from "./spz-archive.js";
import { clipDoor } from "./clip.js";
import { exposure } from "./exposure.js";
import { movingArea } from "./movement.js";

// The deck and all four parlor games share the same renderer settings.
// Both live views can receive new poses faster than the device displays
// them. Let each caller decide whether to drop or defer a busy frame.
export async function openBackend(canvas, gpu, lost) {
  let software = false;
  if (gpu) {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw Error("No WebGPU adapter");
    software = adapter.info?.isFallbackAdapter;
  }
  const options = { canvas, alpha: true, antialias: false };
  let renderer;
  try {
    if (gpu) {
      renderer = new WebGPURenderer(options);
      await renderer.init();
      renderer.onDeviceLost = lost;
    } else {
      renderer = new WebGLRenderer(options);
    }
    renderer.setClearColor(0, 0);
    const gl = renderer.isWebGLRenderer ? renderer.getContext() : null;
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    if (info) software = /swiftshader|llvmpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
    canvas.addEventListener("webglcontextlost", lost, { once: true });
    const fences = [];
    const queue = renderer.backend?.isWebGPUBackend && renderer.backend.device.queue;
    let pending = 0;
    function settled() { --pending; }
    function busy() {
      // WebGL has no work-done promise. Poll only the oldest fence.
      if (fences.length >= 2) {
        if (gl.clientWaitSync(fences[0], 0, 0) === gl.TIMEOUT_EXPIRED) return true;
        gl.deleteSync(fences.shift());
      }
      return pending >= 2;
    }
    function submitted() {
      if (queue) {
        ++pending;
        queue.onSubmittedWorkDone().then(settled, settled);
      } else if (gl) {
        const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (fence) fences.push(fence);
        gl.flush();
      }
    }
    function dispose() {
      canvas.removeEventListener("webglcontextlost", lost);
      for (const fence of fences) gl.deleteSync(fence);
      fences.length = 0;
      renderer.dispose();
    }
    const maxSize = gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : renderer.backend.device.limits.maxTextureDimension2D;
    return { renderer, software, maxSize, busy, submitted, dispose };
  } catch (error) {
    renderer?.dispose();
    throw error;
  }
}

export function ellipses(renderer, onDirty) {
  return new GaussianSplatRenderer({
    renderer,
    // Keep every ellipse that can affect the eight-bit canvas. Extend
    // opaque Gaussians to the half-step of the alpha channel. Fainter
    // sources stop sooner at the same threshold in both backends.
    minPixelRadius: 0,
    minAlpha: 0.5 / 255,
    maxStdDev: Math.sqrt(2 * Math.log(510)),
    clipXY: 1.6,
    fastSort: false,
    preBlurAmount: 0,
    blurAmount: 0.3,
    onDirty,
  });
}

export async function landing(canvas, gpu, lost, {
  wideTurns = false,
  capture = false, signal, reflect = frame => receiveStand(canvas,frame),
} = {}) {
  const device = await openBackend(canvas, gpu, lost);
  const { renderer, software } = device;
  const scene = new Scene();
  // Doom uses a 90-degree horizontal FOV on its 640 by 400 logical frame.
  const camera = new PerspectiveCamera(
    (2 * Math.atan(400 / 640) * 180) / Math.PI,
    1.6,
    0.03,
    144, // Include the full length of the promenade in either direction.
  );
  const sets = new Map();
  // A room keeps its compressed SPZ with the cached mesh. Only the
  // active room has a decoded reflection, owned by the display thread.
  const sources = new WeakMap();
  let reflecting;
  function leaveRoom() {
    if (reflecting) reflect({kind:reflecting.key});
    reflecting = null;
  }
  async function roomLight(hall, bytes) {
    const ticket = reflecting = { key:hall.key };
    try {
      const { hallCloud, stairCloud } = await import("./mirror-cloud.js");
      if (reflecting !== ticket) return;
      const vertices = hall.id === -1 ? await stairCloud(...bytes) : await hallCloud(bytes[0]);
      if (reflecting !== ticket) return;
      const pose = new Float32Array([0,0,0,1,0,0,0,1]);
      reflect({ kind:hall.key, room:hall.id, vertices, pose });
    } catch (e) {
      // The high resolution coat can fail independently of the room.
      if (reflecting === ticket) console.warn("Keeping a matte pavilion",e.message);
    }
  }
  let active, stairs, table, deck, releaseWalls, revue;
  let painter, lens;
  let collected = 0, stableAfter = 0;
  // The table model and the full-size ship share the same GPU buffers.
  // Only a single scene is active. Retain the ship until its last use.
  let cartRequest, carriageLight;
  let packet, belle, cart, cartReady = false, cartFailed = false;
  function release(clouds) {
    for (const mesh of clouds) {
      if (mesh === packet) {
        if ([...sets.values()].some(group => group.includes(mesh))) continue;
        packet = null;
      }
      mesh.dispose();
    }
  }
  function dropSurface() {
    lens?.drop();
    collected = 0;
  }
  function dispose() {
    dropSurface();
    leaveRoom();
    releaseWalls?.();
    deck?.dispose();
    revue?.dispose();
    cartRequest?.abort();
    if (carriageLight) reflect({carrier:true,clear:true});
    carriageLight = null;
    cart?.dispose();
    cart = belle = null;
    for (const mesh of new Set([...sets.values()].flat())) mesh.dispose();
    sets.clear();
    painter?.dispose();
    device.dispose();
  }
  try {
    let dirty = true, sorted = false, moving, idleAt;
    painter = ellipses(renderer, () => { sorted = true; });
    scene.add(painter);
    lens = exposure(canvas, renderer, scene, camera, painter, offset);
    let wide = false, wideUntil = 0;
    let priorWidth = 0,
      priorHeight = 0;
    let lastTide, oldX, oldY, oldEye, oldYaw, oldHorizon, oldDoor, refineAfter = 0;
    // The cart moves once per minute. Keep one copy on this device
    // across visits, and never delay a floor or a room on its download.
    async function orderCart() {
      const request = cartRequest = new AbortController();
      const {signal} = request;
      try {
        const bytes = !software && typeof DecompressionStream === "function"
          ? await get("chip-cart.spz",signal) : null;
        if (signal.aborted) return;
        cart = makeMesh("chip-cart",bytes ? new Uint8Array(bytes.slice(0)) : undefined);
        await cart.initialized;
        if (signal.aborted) return;
        if (!cart.numSplats || cart.splats.getNumSh() !== 4)
          throw Error("Incomplete chip cart");
        cartReady = true;
        if (bytes) {
          try {
            const {hallCloud,transforms} = await import("./mirror-cloud.js");
            if (signal.aborted) return;
            const vertices = await hallCloud(bytes);
            if (signal.aborted) return;
            carriageLight = {vertices,transforms};
            dirty = true;
          } catch (e) {
            if (!signal.aborted) console.warn("Keeping the cart lamps alone",e.message);
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        cart?.dispose();
        cart = null;
        cartFailed = true;
        console.warn("Using the register without the chip cart",error.message);
      } finally {
        if (cartRequest===request) cartRequest = null;
      }
    }
    function carriage(stop) {
      if (!stop) cartFailed = false;
      if (stop && !cart && !cartRequest && !cartFailed) orderCart();
      if (!cartReady) return;
      if (!stop) {
        if (cart.parent) {
          scene.remove(cart);
          dirty = true;
        }
        return;
      }
      const p = cart.position;
      if (cart.parent && p.x === stop.x/64 && p.y === stop.h/64 && p.z === -stop.y/64 &&
          cart.rotation.y === stop.yaw) return;
      p.set(stop.x/64, stop.h/64, -stop.y/64);
      cart.rotation.y = stop.yaw;
      if (!cart.parent) scene.add(cart);
      dirty = true;
    }
    function presentCart(stop) {
      const light = carriageLight;
      if (!light) return;
      if (!stop || !cart.parent) {
        if (light.shown) reflect({carrier:true});
        light.shown = null;
        return;
      }
      const {x,y,h,yaw} = stop;
      const old = light.shown;
      if (old && old.x===x && old.y===y && old.h===h && old.yaw===yaw && old.kind===active) return;
      light.shown = {x,y,h,yaw,kind:active};
      reflect({carrier:true,stop:light.shown,pose:light.transforms([cart]),vertices:light.vertices});
      light.vertices = null;
    }
    let fittings = 0;
    function draw(x, y, eye, yaw, width, height, pixelRatio, horizon = 0, doorY, seconds, stop, instruments) {
      if (deck || table) carriage(stop);
      deck?.update(x, y, yaw);
      if (deck && !deck.ready()) return;
      let animated = revue?.arrange(instruments, seconds, yaw);
      const still = Math.abs(x - oldX) < 0.1 && Math.abs(y - oldY) < 0.1 &&
        eye === oldEye && yaw === oldYaw && horizon === oldHorizon && doorY === oldDoor;
      // Give hairlines and distant metalwork a denser grid when the
      // camera rests. Double the physical grid once per stance, including
      // on high-DPI screens. Capture and software use their own budgets.
      const now = performance.now();
      if (!still) refineAfter = now + 350;
      const extent = Math.max(width, 1.6 * height);
      const refine = !capture && !software && now >= refineAfter;
      const target = refine ? 2 * pixelRatio : pixelRatio;
      const ratio = Math.min(target, (software ? 960 : 4096) / extent);
      const standing = wideTurns && deck && !software && !capture && !horizon &&
        doorY === undefined && x === oldX && y === oldY && eye === oldEye;
      if (!standing) wideUntil = 0;
      else if (yaw !== oldYaw) wideUntil = now + 180;
      const wasWide = wide;
      wide = now < wideUntil && Math.max(width*spanX, height*spanY)*ratio <= device.maxSize;
      const w = Math.max(1, Math.round(width * ratio * (wide ? spanX : 1))),
        h = Math.max(1, Math.round(height * ratio * (wide ? spanY : 1)));
      if (w !== priorWidth || h !== priorHeight || wide !== wasWide) {
        dropSurface();
        renderer.setSize(w, h, false);
        // Small WebGL targets benefit from a slightly wider footprint.
        // Fade to the full-resolution filter as the display grows.
        if (!capture && !renderer.backend?.isWebGPUBackend) {
          const high = Math.min(1, Math.max(0, (w - 2048) / 2048));
          painter.blurAmount = (1 - high) / 3 + high * .3;
        }
        priorWidth = w;
        priorHeight = h;
        dirty = true;
      }
      // Let the viewer hold still for supersampling while the hull moves.
      if (stairs || table) {
        const beat = tide(seconds, table ? yaw+Math.PI : yaw, capture, software);
        if (beat !== lastTide) {
          if (table) modelBoat(sets.get(active)[1], beat);
          else floatHull(sets.get(active)[2], beat);
          lastTide = beat;
          animated = true;
        }
      }
      // A recording reads back each pose immediately. Once the browser
      // presents the previous frame, that swap texture can be empty.
      const hold = !capture && !software && !dirty && still &&
        x === oldX && y === oldY && doorY === undefined;
      if (hold && animated) {
        // Nothing in the surroundings has changed. Track the union of
        // all moving footprints, including where each model used to be.
        if (!moving) {
          collected = 0;
          moving = movingArea(w, h);
        }
        idleAt = now + 500;
      }
      if (moving && (!hold || now > idleAt)) {
        moving = undefined;
        dirty = true;
      }
      if (moving) {
        if (refine && now >= stableAfter && collected < 16 && lens.pair(collected, false)) {
          collected += 2;
        } else if (!animated && !sorted) return;
      } else if (!capture && still && !dirty && !sorted && !animated) {
        // A fully static scene can use every sample, even over the hull.
        if (refine && now >= stableAfter && collected < 16 && lens.pair(collected)) {
          collected += 2;
          return true;
        }
        return;
      } else {
        collected = 0;
        stableAfter = now + 200;
      }
      oldX = x;
      oldY = y;
      oldEye = eye;
      oldYaw = yaw;
      if (wide !== wasWide || horizon !== oldHorizon || doorY !== oldDoor || doorY !== undefined) {
        camera.coordinateSystem = renderer.coordinateSystem;
        oldHorizon = horizon;
        oldDoor = doorY;
        if (wide) offset(640, 400, 320*(1-spanX), 200*(1-spanY), 640*spanX, 400*spanY);
        else offset(640, 400, 0, -horizon, 640, 400);
      }
      dirty = sorted = false;
      const north = y > 0;
      camera.position.set(
        x / 64,
        (eye - (stairs ? 40 : 0)) / 64,
        -(y - (stairs ? (north ? 3744 : -3744) : 0)) / 64,
      );
      camera.rotation.set(0, -yaw, 0);
      renderer.render(scene, camera);
      if (moving && collected) {
        if (stairs || table) moving.include(sets.get(active)[table ? 1 : 2], camera);
        revue?.movingArea(moving, camera);
        lens.outside(collected, moving);
      }
      if (!software || capture) lens.warm();
      // Report only models submitted with this frame. A transfer may
      // finish while the device is still busy with the previous view.
      fittings = deck ? deck.fittings() : 0;
      presentCart(stop);
      deck?.presented();
      revue?.presented();
      return true;
    }
    // OffscreenCanvas can accept many camera changes before the GPU
    // finishes one. Keep at most two scene draws in flight. Every live
    // frame supplies the newest pose, so an omitted turn needs no retry.
    // Selection probes and the frame-by-frame recorder must never skip.
    function present(...pose) {
      if (!capture && device.busy()) return false;
      if (!draw(...pose)) return false;
      if (!capture) device.submitted();
      return true;
    }
    function offset(fullWidth, fullHeight, x, y, width, height) {
      camera.setViewOffset(fullWidth, fullHeight, x, y, width, height);
      if (oldDoor !== undefined && Math.abs(oldDoor - oldY) > camera.near * 64) {
        clipDoor(camera.projectionMatrix.elements, (oldDoor - oldY) / 64, oldYaw, camera.far,
          renderer.backend?.isWebGPUBackend);
        camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      }
    }

    function samples(grid, collect) {
      if (!camera.view?.enabled || oldDoor !== undefined || !priorWidth ||
          !Number.isInteger(grid) || grid < 2 || grid > 4)
        throw Error("Capture needs an unclipped view and a 2 to 4 sample grid");
      if (!lens.record(grid, collect)) return false;
      dirty = true;
      return true;
    }
    function park() {
      if (capture) return;
      dropSurface();
      if (priorWidth <= 640) return;
      // setSize alone resizes only the swap chain on WebGPU. A render
      // also resizes the linear-light target. Keep the last camera as
      // a preview until the first full-size frame on the return trip.
      priorWidth = 640;
      priorHeight = 400;
      renderer.setSize(priorWidth, priorHeight, false);
      renderer.render(scene, camera);
      device.submitted();
      dirty = true;
      return true;
    }
    async function prime(pose) {
      // Read back one small, known view before covering the Doom frame. An adapter
      // can initialize successfully and still fail the compute shaders or sorting.
      const probe =
        typeof OffscreenCanvas === "function"
          ? new OffscreenCanvas(8, 6)
          : document.createElement("canvas");
      probe.width = 8;
      probe.height = 6;
      const context = probe.getContext("2d", { willReadFrequently: true });
      draw(...pose);
      await painter.update({ scene, camera });
      if (capture) await lens.warm();
      for (let attempt = 0; attempt < 12; attempt++) {
        renderer.render(scene, camera);
        context.clearRect(0, 0, 8, 6);
        context.drawImage(canvas, 0, 0, 8, 6);
        const data = context.getImageData(0, 0, 8, 6).data;
        let low = 765,
          high = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 150) continue;
          const sum = data[i] + data[i + 1] + data[i + 2];
          low = Math.min(low, sum);
          high = Math.max(high, sum);
        }
        if (high - low > 50) return;
        await new Promise((done) => setTimeout(done, 35));
      }
      throw Error("The landing renderer produced an empty frame");
    }
    function makeMesh(name, fileBytes) {
      return new SplatMesh({
        ...(fileBytes ? { fileBytes, fileName: name + ".spz" }
                      : { url: new URL(name + ".spz", import.meta.url).href }),
        editable: false, raycastable: false, maxSh: 4,
      });
    }
    async function select(place, pose, first) {
      if (place === active) return;
      if (cart?.parent) scene.remove(cart);
      if (deck) {
        releaseWalls();
        releaseWalls = null;
        revue.dispose();
        revue = null;
        deck.dispose();
        deck = null;
        active = null;
      }
      if (place === "promenade") {
        leaveRoom();
        const [{ promenade }, { partition }] = await Promise.all([
          import("./stream.js"), import("./bulkheads.js"),
        ]);
        if (active) scene.remove(...sets.get(active));
        painter.clearSplats();
        stairs = table = false;
        active = place;
        releaseWalls?.();
        releaseWalls = partition(scene);
        // Consume this request once, even on failure. A later visit
        // must be able to request the tile again.
        revue = bandstand(scene, makeMesh, () => { dirty = true; }, capture, software, reflect);
        const light = !software && typeof DecompressionStream === "function"
          ? (await import("./deck-reflections.js")).deckReflections(first,reflect) : null;
        if (light) first = null;
        deck = promenade(scene, (name, bytes) => {
          const initial = first;
          first = null;
          if (name !== initial?.name) return makeMesh(name,bytes);
          if (initial.error) throw initial.error;
          return makeMesh(name,initial.bytes);
        }, () => { dirty = true; }, software, light, capture);
        await deck.prime(pose[0], pose[1], signal);
        // Missing scenery affects just this tile. The next occupied tile
        // can initialize on the same device without a page reload.
        if (deck.ready()) await prime(pose);
        return;
      }
      const hall = pavilions.get(place);
      const model = hall?.id <= 3;
      let clouds = sets.get(place);
      if (!clouds) {
        const files = place === "lantern" ? ["gilt-stair", "moon-deck", "belle"] :
          model ? [place, "belle"] : [place];
        // Decode from a copy because SplatMesh can transfer its input.
        // Keep the Belle's small compressed archive across room evictions,
        // releasing the decoded ship with the last room that uses it.
        const source = await Promise.all(files.map(name => {
          if (name === "belle") return belle ?? get("belle.spz",signal);
          return !software && (hall || place === "lantern") ? get(name + ".spz",signal) : null;
        }));
        clouds = files.map((name,i) => {
          if (name === "belle" && packet) return packet;
          const bytes = source[i];
          const mesh = makeMesh(name, bytes ? new Uint8Array(bytes.slice(0)) : undefined);
          if (name === "belle") packet = mesh;
          return mesh;
        });
        try {
          await Promise.all(clouds.map((mesh) => mesh.initialized));
          if (clouds.some(mesh => !mesh.numSplats || mesh.splats.getNumSh() !== 4))
            throw Error("Incomplete lighting for " + place);
          if (files.at(-1) === "belle") belle = source.pop();
          if (source[0]) sources.set(clouds[0],source);
        } catch (error) {
          release(clouds);
          throw error;
        }
      }
      sets.delete(place);
      sets.set(place, clouds);
      const geometry = place === "lantern" || hall ? await import("./bulkheads.js") : null;
      const district = hall?.wide && (await import("./quays.js")).quays[place];
      if (active) scene.remove(...sets.get(active));
      releaseWalls?.();
      releaseWalls = district ? geometry.partition(scene,district)
        : hall ? geometry.pavilionPlanes(scene, hall) : geometry?.treads(scene);
      painter.clearSplats();
      if (packet) packet.scale.setScalar(model ? modelScale : 1);
      scene.add(...clouds);
      active = place;
      table = model;
      stairs = place === "lantern";
      lastTide = undefined;
      dirty = true;
      try {
        await prime(pose);
      } catch (error) {
        scene.remove(...clouds);
        sets.delete(place);
        release(clouds);
        releaseWalls?.();
        releaseWalls = null;
        active = null;
        throw error;
      }
      leaveRoom();
      const bytes = sources.get(clouds[0]);
      if (bytes) {
        const ready = roomLight(hall ?? {key:place,id:-1}, bytes);
        if (capture) await ready;
      }
      // Keep the three most recently visited places. Only the current set is drawn.
      if (sets.size > 3) {
        const oldest = sets.keys().next().value;
        const stale = sets.get(oldest);
        sets.delete(oldest);
        release(stale);
      }
    }
    const cartSize = () => cart?.parent ? cart.numSplats : 0;
    return {
      get cartSplats() { return cartSize(); },
      get wide() { return wide; },
      draw: present,
      samples: capture ? samples : undefined,
      select,
      park,
      stats() {
        const clouds = deck ? deck.meshes() : sets.get(active);
        const cartSplats = cartSize();
        return {
          cartSplats,
          samples: collected || 1,
          fittings,
          stands: revue?.mask ?? 0,
          ready: deck ? deck.ready() : true,
          complete: deck ? deck.complete() : true,
          splats: clouds.reduce((n, m) => n + m.numSplats, cartSplats + (revue?.count ?? 0)),
          degree: clouds.length ? Math.min(...clouds.map(m => m.splats.getNumSh())) : 0,
        };
      },
      dispose,
      backend: renderer.backend?.isWebGPUBackend ? "webgpu" : "webgl2",
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
