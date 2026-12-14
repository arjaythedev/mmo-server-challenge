// The two ends of MAP01 are 7,488 units apart. Place both in the same stairwell
// coordinate system so the other landing is visible through the arch before crossing.
import {
  GaussianSplatRenderer,
  SplatMesh,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
  WebGPURenderer,
} from "./renderer.js";

async function openBackend(canvas, gpu, lost) {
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
    canvas.addEventListener("webglcontextlost", lost, { once: true });
    return renderer;
  } catch (error) {
    renderer?.dispose();
    throw error;
  }
}

export async function landing(canvas, gpu, lost) {
  let software = false;
  if (gpu) {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw Error("No WebGPU adapter");
    software = adapter.info?.isFallbackAdapter;
  }
  const renderer = await openBackend(canvas, gpu, lost);
  if (renderer.isWebGLRenderer) {
    const gl = renderer.getContext();
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    if (info)
      software = /swiftshader|llvmpipe|software/i.test(
        gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
      );
  }
  const scene = new Scene();
  // Doom uses a 90-degree horizontal FOV on its 640 by 400 logical frame.
  const camera = new PerspectiveCamera(
    (2 * Math.atan(400 / 640) * 180) / Math.PI,
    1.6,
    0.03,
    60,
  );
  const sets = new Map();
  let active, stairs;
  let painter;
  function dispose() {
    for (const clouds of sets.values()) for (const cloud of clouds) cloud.dispose();
    sets.clear();
    painter?.dispose();
    renderer.dispose();
  }
  try {
    let dirty = true;
    painter = new GaussianSplatRenderer({
      renderer,
      minPixelRadius: 0.45,
      onDirty: () => {
        dirty = true;
      },
    });
    scene.add(painter);
    let priorWidth = 0,
      priorHeight = 0;
    let oldX, oldY, oldEye, oldYaw, oldHorizon;
    function draw(x, y, eye, yaw, width, height, pixelRatio, horizon = 0) {
      const limit = software ? 640 : 1152;
      const ratio = Math.min(pixelRatio, limit / width, limit / 1.6 / height);
      const w = Math.max(1, Math.round(width * ratio)),
        h = Math.max(1, Math.round(height * ratio));
      if (w !== priorWidth || h !== priorHeight) {
        renderer.setSize(w, h, false);
        priorWidth = w;
        priorHeight = h;
        dirty = true;
      }
      if (
        !dirty &&
        Math.abs(x - oldX) < 0.1 &&
        Math.abs(y - oldY) < 0.1 &&
        eye === oldEye &&
        yaw === oldYaw && horizon === oldHorizon
      )
        return;
      oldX = x;
      oldY = y;
      oldEye = eye;
      oldYaw = yaw;
      if (horizon !== oldHorizon) {
        camera.setViewOffset(640, 400, 0, -horizon, 640, 400);
        oldHorizon = horizon;
      }
      dirty = false;
      const north = y > 0;
      camera.position.set(
        x / 64,
        (eye - (stairs && north ? 40 : 0)) / 64,
        -(y - (stairs ? (north ? 3744 : -3744) : 0)) / 64,
      );
      camera.rotation.set(0, -yaw, 0);
      renderer.render(scene, camera);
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
    async function select(place, pose) {
      if (place === active) return;
      let clouds = sets.get(place);
      if (!clouds) {
        const files = place === "lantern" ? ["gilt-stair", "moon-deck"] : [place];
        clouds = files.map((name) => new SplatMesh({
          url: new URL(name + ".spz", import.meta.url).href,
          editable: false, raycastable: false, maxSh: 0,
        }));
        try {
          await Promise.all(clouds.map((mesh) => mesh.initialized));
        } catch (error) {
          for (const mesh of clouds) mesh.dispose();
          throw error;
        }
      }
      sets.delete(place);
      sets.set(place, clouds);
      if (active) scene.remove(...sets.get(active));
      painter.clearSplats();
      scene.add(...clouds);
      active = place;
      stairs = place === "lantern";
      dirty = true;
      try {
        await prime(pose);
      } catch (error) {
        scene.remove(...clouds);
        for (const mesh of clouds) mesh.dispose();
        sets.delete(place);
        active = null;
        throw error;
      }
      // Keep the three most recently visited places. Only the current set is drawn.
      if (sets.size > 3) {
        const oldest = sets.keys().next().value;
        for (const mesh of sets.get(oldest)) mesh.dispose();
        sets.delete(oldest);
      }
    }
    return {
      draw,
      select,
      dispose,
      backend: renderer.backend?.isWebGPUBackend ? "webgpu" : "webgl2",
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
