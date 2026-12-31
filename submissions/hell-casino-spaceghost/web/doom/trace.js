// Keep CPU scene construction, shader compilation and readback off the
// thread that handles input. Retain the direct path for older browsers.
export async function openTrace(canvas, wad, pose, lost, lights, forced) {
  const width = (canvas.clientWidth || document.documentElement.clientWidth || 960) *
    Math.min(devicePixelRatio, 1.5);

  async function direct() {
    const { traceDeck } = await import("./pathtracer.js");
    const tracer = await traceDeck(canvas, wad, pose, lost, lights, forced, width);
    if (tracer) canvas.dataset.thread = "main";
    return tracer;
  }

  if (!canvas.transferControlToOffscreen || !globalThis.Worker) return direct();
  let worker;
  try {
    worker = new Worker(new URL("./trace-worker.js", import.meta.url), { type: "module" });
  } catch {
    return direct();
  }

  return new Promise((resolve, reject) => {
    let transferred = false, running = false, closed = false, busy = false, latest;
    function close() {
      closed = true;
      worker.terminate();
    }
    function fail(error) {
      if (closed) return;
      close();
      if (running) lost();
      else if (!transferred) resolve(direct());
      else reject(error);
    }
    // Coalesce camera changes until the previous GPU submission has
    // actually presented. A turn can supersede any older queued pose.
    function draw(view) {
      if (closed) return;
      if (busy) {
        latest = view;
        return;
      }
      busy = true;
      worker.postMessage({ pose: view });
    }
    worker.onerror = event => fail(Error(event.message || "Path tracer worker failed"));
    worker.onmessage = ({ data }) => {
      if (closed) return;
      if (data.supported) {
        try {
          const surface = canvas.transferControlToOffscreen();
          transferred = true;
          // Doom has already copied this buffer into its own filesystem.
          worker.postMessage({ canvas: surface, wad, pose, lights, forced, width }, [surface, wad]);
        } catch (error) {
          fail(error);
        }
      } else if (data.ready) {
        running = true;
        canvas.dataset.thread = "worker";
        resolve({ draw, close });
      } else if (data.painted) {
        busy = false;
        if (latest) {
          const next = latest;
          latest = null;
          draw(next);
        }
      } else if (data.ready === false) {
        close();
        resolve(null);
      } else {
        fail(Error(data.error || "Path tracing device unavailable"));
      }
    };
  });
}
