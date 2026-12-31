import { receiveStand } from "./stand-frame.js";
import { heading } from "./heading.js";

// Compile shaders and sort splats off the socket and input thread when available.
function initialPose(place) {
  const stairs = place === "lantern";
  const deck = place === "promenade";
  // This off-screen probe tests sorting and transparency at the native
  // aspect ratio. The live camera supplies the actual output size.
  return [0, deck ? -165 : stairs ? 3540 : place.endsWith("-ring") ? -82 : -205,
    deck ? 41 : stairs ? 65 : 43, 0,
    640, 400, 1];
}

function stats(canvas, { splats, degree, cartSplats, fittings, stands }) {
  if (stands) {
    if (canvas.dataset.stands !== String(stands)) canvas.dataset.stands = String(stands);
  } else if (canvas.dataset.stands) delete canvas.dataset.stands;
  if (fittings) {
    if (canvas.dataset.fittings !== String(fittings)) canvas.dataset.fittings = String(fittings);
  } else if (canvas.dataset.fittings) delete canvas.dataset.fittings;
  if (cartSplats) {
    if (canvas.dataset.cartSplats !== String(cartSplats)) canvas.dataset.cartSplats = String(cartSplats);
  } else if (canvas.dataset.cartSplats) delete canvas.dataset.cartSplats;
  if (canvas.dataset.splats !== String(splats)) canvas.dataset.splats = String(splats);
  if (canvas.dataset.degree !== String(degree)) canvas.dataset.degree = String(degree);
}

// A ready tile can belong to the previous room while the renderer is
// busy. Track actual draws separately from worker replies. Give a fast
// turn two ticks to settle before exposing the native view behind it.
function display(canvas, place) {
  const deck = place === "promenade";
  let wanted, shown, ready, behind, visible, wide;
  function update() {
    let current = ready;
    if (deck && wanted && shown &&
        (Math.abs(wanted[0] - shown[0]) > 320 || Math.abs(wanted[1] - shown[1]) > 320 ||
         Math.cos(wanted[3] - shown[3]) < .5)) {
      const now = performance.now();
      behind ??= now;
      if (now - behind >= 100) current = false;
    } else behind = undefined;
    if (wide && shown && wanted) {
      const fixed = shown[0] === wanted[0] && shown[1] === wanted[1] &&
        shown[2] === wanted[2] && wanted[8] === undefined && !wanted[7];
      const m = heading(wanted[4], shown[3], fixed ? wanted[3] : shown[3]);
      canvas.style.transform = "matrix3d(" + m + ")";
    }
    if (visible !== current) {
      visible = current;
      canvas.dataset.ready = String(current);
    }
  }
  return {
    request(pose) {
      if (!deck) return;
      wanted = pose;
      update();
    },
    receive(state, rendered, margin) {
      if (rendered) {
        if (wide && !margin) canvas.style.transform = "";
        wide = margin;
      }
      if (state) {
        stats(canvas, state);
        ready = state.ready;
      }
      if (rendered) shown = rendered;
      update();
    },
  };
}

async function offscreen(canvas, gpu, lost, place, signal) {
  // Deliver image and pose together. Independently presenting an
  // OffscreenCanvas lets the pose get ahead of the actual pixels.
  const screenImage = place === "promenade" && typeof OffscreenCanvas !== "undefined" &&
    OffscreenCanvas.prototype.transferToImageBitmap && typeof ImageBitmapRenderingContext !== "undefined" && canvas.getContext("bitmaprenderer");
  const output = screenImage ? new OffscreenCanvas(640, 400) : canvas.transferControlToOffscreen();
  const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  const screen = display(canvas, place);
  let resolveSelection, rejectSelection, pendingPose, latest, initial;
  function dispose() {
    worker.terminate();
    if (screenImage) screenImage.transferFromImageBitmap(null);
    canvas.remove();
  }
  function draw(...pose) {
    if (resolveSelection) return;
    screen.request(pose);
    if (pendingPose) {
      latest = pose;
      return;
    }
    pendingPose = pose;
    worker.postMessage({ pose });
  }
  function select(key, first = false) {
    latest = null;
    return new Promise((resolve, reject) => {
      resolveSelection = resolve;
      rejectSelection = reject;
      initial = initialPose(key);
      const message = { place: key, pose: initial };
      if (first) Object.assign(message, { canvas: output, gpu, stabilize: !!screenImage });
      worker.postMessage(message, first ? [output] : []);
    });
  }
  function fatal(error) {
    rejectSelection?.(error);
    lost();
  }
  worker.onerror = (e) => fatal(Error(e.message || "Renderer worker failed"));
  worker.onmessage = ({ data }) => {
    if (data.image) {
      if (canvas.width !== data.image.width) canvas.width = data.image.width;
      if (canvas.height !== data.image.height) canvas.height = data.image.height;
      screenImage.transferFromImageBitmap(data.image);
      if (data.parked) return;
    }
    if (data.frame) receiveStand(canvas, data.frame);
    else if (data.backend) {
      screen.receive(data.stats, initial, data.wide);
      resolveSelection(data.backend);
      resolveSelection = rejectSelection = null;
    } else if ("rendered" in data) {
      if (data.stats || data.rendered) screen.receive(data.stats, data.rendered && pendingPose, data.wide);
      pendingPose = null;
      if (latest && !resolveSelection) {
        const pose = latest;
        latest = null;
        draw(...pose);
      }
    } else if (data.error && rejectSelection) {
      rejectSelection(Error(data.error));
      resolveSelection = rejectSelection = null;
    } else fatal(Error(data.error || "Graphics context lost"));
  };
  const abort = () => rejectSelection?.(signal.reason);
  signal?.addEventListener("abort", abort);
  try {
    const backend = await select(place, true);
    function park() {
      latest = null;
      if (!resolveSelection) worker.postMessage({ park:true });
    }
    return { canvas, backend, draw, select, dispose, park };
  } catch (error) {
    dispose();
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

export async function openLantern(lost, place = "lantern", signal) {
  signal?.throwIfAborted();
  const threaded = !!HTMLCanvasElement.prototype.transferControlToOffscreen && typeof Worker !== "undefined";
  const nativeGPU = !!(navigator.gpu && (await navigator.gpu.requestAdapter().catch(() => null)));
  let failure;
  for (const inWorker of threaded ? [true, false] : [false]) {
    for (const gpu of nativeGPU ? [true, false] : [false]) {
      signal?.throwIfAborted();
      const canvas = document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      canvas.className = place === "promenade" ? "deck-glass" : "lantern-glass";
      try {
        if (inWorker) return await offscreen(canvas, gpu, lost, place, signal);
        const { landing } = await import("./paint.js");
        signal?.throwIfAborted();
        const view = await landing(canvas, gpu, lost, { signal });
        const screen = display(canvas, place);
        async function select(key) {
          const pose = initialPose(key);
          await view.select(key, pose);
          screen.receive(view.stats(), pose);
        }
        try {
          signal?.throwIfAborted();
          await select(place);
          signal?.throwIfAborted();
        } catch (error) {
          view.dispose();
          throw error;
        }
        return {
          canvas, backend: view.backend, select,
          park() {
            try { view.park(); } catch { lost(); }
          },
          draw(...pose) {
            screen.request(pose);
            const rendered = view.draw(...pose);
            if (place === "promenade" || view.cartSplats !== Number(canvas.dataset.cartSplats || 0))
              screen.receive(view.stats(), rendered && pose);
          },
          dispose() { view.dispose(); canvas.remove(); },
        };
      } catch (error) {
        failure = error;
      }
    }
  }
  throw failure;
}
