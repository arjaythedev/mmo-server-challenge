// Compile shaders and sort splats off the socket and input thread when available.
function initialPose(place) {
  const stairs = place === "lantern";
  return [0, stairs ? 3540 : place.endsWith("-ring") ? -82 : -205, stairs ? 65 : 43, 0,
    innerWidth, innerHeight, devicePixelRatio || 1];
}

async function offscreen(canvas, gpu, lost, place) {
  const output = canvas.transferControlToOffscreen();
  const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  let resolveSelection, rejectSelection, busy = false, latest;
  function dispose() {
    worker.terminate();
    canvas.remove();
  }
  function draw(...pose) {
    if (resolveSelection) return;
    if (busy) {
      latest = pose;
      return;
    }
    busy = true;
    worker.postMessage({ pose });
  }
  function select(key, first = false) {
    latest = null;
    return new Promise((resolve, reject) => {
      resolveSelection = resolve;
      rejectSelection = reject;
      const message = { place: key, pose: initialPose(key) };
      if (first) Object.assign(message, { canvas: output, gpu });
      worker.postMessage(message, first ? [output] : []);
    });
  }
  function fatal(error) {
    rejectSelection?.(error);
    lost();
  }
  worker.onerror = (e) => fatal(Error(e.message || "Renderer worker failed"));
  worker.onmessage = ({ data }) => {
    if (data.backend) {
      resolveSelection(data.backend);
      resolveSelection = rejectSelection = null;
    } else if (data.painted) {
      busy = false;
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
  try {
    const backend = await select(place, true);
    return { canvas, backend, draw, select, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

export async function openLantern(lost, place = "lantern") {
  const threaded = !!HTMLCanvasElement.prototype.transferControlToOffscreen && typeof Worker !== "undefined";
  const nativeGPU = !!(navigator.gpu && (await navigator.gpu.requestAdapter().catch(() => null)));
  let failure;
  for (const inWorker of threaded ? [true, false] : [false]) {
    for (const gpu of nativeGPU ? [true, false] : [false]) {
      const canvas = document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      canvas.className = "lantern-glass";
      try {
        if (inWorker) return await offscreen(canvas, gpu, lost, place);
        const { landing } = await import("./paint.js");
        const view = await landing(canvas, gpu, lost);
        const select = (key) => view.select(key, initialPose(key));
        try {
          await select(place);
        } catch (error) {
          view.dispose();
          throw error;
        }
        return {
          canvas, backend: view.backend, draw: view.draw, select,
          dispose() { view.dispose(); canvas.remove(); },
        };
      } catch (error) {
        failure = error;
      }
    }
  }
  throw failure;
}
