// Small, independently lit scenes on the gaming floor. Keep their
// device and disposable meshes separate from the main deck.
import { Scene, SplatMesh } from "./library.js";
import { exposure } from "./exposure.js";
import { ellipses, openBackend } from "./paint.js";
import { checkLighting } from "./spz-archive.js";
export { checkLighting, get, lumpBytes } from "./spz-archive.js";

export async function borrow(original) {
  const copy = new SplatMesh({ splats: original.splats, editable: false, raycastable: false, maxSh: 4 });
  await copy.initialized;
  original.parent.add(copy);
  return copy;
}

export async function miniature(
  backend,
  signal,
  lost,
  { camera, width, height, prepare, first, present, settled },
) {
  const canvas = document.createElement("canvas");
  canvas.className = "pieces";
  const scene = new Scene();
  const owned = new Set();
  function make(fileBytes) {
    const mesh = new SplatMesh({
      fileBytes,
      fileName: "play.spz",
      maxSh: 4,
      editable: false,
      raycastable: false,
    });
    owned.add(mesh);
    return mesh;
  }
  function release(mesh) {
    mesh.removeFromParent();
    if (owned.delete(mesh)) mesh.dispose();
  }
  let device,
    painter,
    closed = false;
  let lens, serial = 0, timer, refresh;
  function interrupt() {
    ++serial;
    clearTimeout(timer);
    cancelAnimationFrame(refresh);
  }
  // A wager, instrument cue or newly streamed portrait invalidates the
  // entire sum. Never let an old subpixel view paint over a new result.
  function refine() {
    if (!lens) return;
    const ticket = serial;
    const ready = lens.warm();
    let samples = 0;
    function pair() {
      if (ticket !== serial) return;
      if (!device.busy()) {
        if (!lens.pair(samples)) return;
        device.submitted();
        samples += 2;
        canvas.dataset.samples = String(samples);
      }
      if (samples < 16) refresh = requestAnimationFrame(pair);
    }
    timer = setTimeout(async () => {
      await ready;
      if (ticket === serial) refresh = requestAnimationFrame(pair);
    }, 250);
  }
  function dispose() {
    if (closed) return;
    closed = true;
    interrupt();
    lens?.drop();
    canvas.remove();
    painter?.dispose();
    // Copies of an instrument share their backing stores.
    for (const mesh of owned) release(mesh);
    scene.clear();
    // Standing up releases this scene's GL context, including on mobile
    // browsers with low limits. Leave the deck and other tables alone.
    device?.dispose();
    device?.renderer.forceContextLoss?.();
  }
  function fail(error) {
    if (closed || signal.aborted) return;
    dispose();
    lost(error);
  }

  async function load(bytes) {
    signal.throwIfAborted();
    const source = bytes.map(make);
    scene.add(...source);
    await Promise.all(source.map((mesh) => mesh.initialized));
    checkLighting(source);
    signal.throwIfAborted();
    return source;
  }
  try {
    signal.throwIfAborted();
    const pose = await prepare({ load, make, release });
    signal.throwIfAborted();
    device = await openBackend(canvas, backend === "webgpu", fail);
    signal.throwIfAborted();
    const { renderer, software } = device;
    // Match the maximum width of the live deck even mid-roll.
    const ratio = document.getElementById("splatSetting")?.checked ? 6.4 : 2 * devicePixelRatio;
    const scale = Math.min(software ? 1.5 : 6.4, ratio);
    renderer.setSize(Math.round(width * scale), Math.round(height * scale), false);
    painter = ellipses(renderer);
    painter.autoUpdate = false;
    scene.add(painter);
    if (!software) {
      // Roulette already frames the wheel off-centre.
      if (!camera.view?.enabled) camera.setViewOffset(width, height, 0, 0, width, height);
      lens = exposure(canvas, renderer, scene, camera, painter, camera.setViewOffset.bind(camera));
    }

    // WebGL sorts asynchronously. Keep just the newest pending pose and
    // always finish the last one, even when the user stops moving.
    async function paint(state) {
      await pose(state);
      if (closed) return;
      await painter.update({ scene, camera });
      if (closed) return;
      renderer.render(scene, camera);
      if (!canvas.dataset.degree) {
        // A lost device may successfully initialize yet submit no pixels.
        // Keep the flat artwork in that case.
        const probe = document.createElement("canvas");
        probe.width = 18;
        probe.height = 8;
        const sample = probe.getContext("2d");
        sample.drawImage(canvas, 0, 0, 18, 8);
        const rgba = sample.getImageData(0, 0, 18, 8).data;
        if (!rgba.some((alpha, i) => i % 4 === 3 && alpha > 155)) throw Error("Empty instrument");
      }
      if (settled || !canvas.dataset.splats) {
        let rows = 0;
        scene.traverse((mesh) => {
          if (mesh instanceof SplatMesh) rows += mesh.numSplats;
        });
        if (+canvas.dataset.splats !== rows) canvas.dataset.splats = String(rows);
      }
      device.submitted();
      if (canvas.dataset.samples !== "1") canvas.dataset.samples = "1";
      present?.(state);
    }
    await paint(first);
    signal.throwIfAborted();
    if (closed) throw Error("Lost the table");
    canvas.dataset.degree = "4";
    refine();
    signal.addEventListener("abort", dispose, { once: true });
    let busy = false,
      pending;
    let current;
    function redraw(test) {
      if (!closed && current && test(current)) draw(current);
    }
    async function draw(next) {
      if (closed) return;
      interrupt();
      current = pending = next;
      if (busy) return;
      busy = true;
      try {
        while (pending && !closed) {
          // Keep only the last pose while the GPU catches up. A final
          // pose must survive even when the animation has ended.
          while (!closed && device.busy()) await new Promise(requestAnimationFrame);
          if (closed) return;
          const state = pending;
          pending = null;
          await paint(state);
          if (!closed && !pending && !software) {
            settled?.(state, redraw);
            if (!pending) refine();
          }
        }
      } catch (error) {
        fail(error);
      } finally {
        busy = false;
      }
    }
    return { canvas, draw };
  } catch (error) {
    dispose();
    throw error;
  }
}
