import { webgpu } from "./integrate.js";
import { webgl } from "./integrate-gl.js";

// Opposite subpixel positions keep the centroid fixed at every update.
// The first four are a rotated grid. All eight pairs cover the 4×4 grid.
const strata = [1, 14, 7, 8, 4, 11, 2, 13, 0, 15, 6, 9, 3, 12, 5, 10];

// One running sum per view. The owner decides when its scene is still
// and always starts over at sample zero after a change.
export function exposure(canvas, renderer, scene, camera, painter, offset) {
  let allocate, surface, warming;
  // WebGPU configures its canvas only on the first render. Start both
  // pipelines then. A live frame never waits for either compiler.
  function warm() {
    if (!renderer.backend?.isWebGPUBackend) {
      allocate ??= () => webgl(canvas, renderer);
    } else {
      warming ??= webgpu(canvas, renderer.backend.device).then(
        make => { allocate = make; },
        error => console.warn("Keeping the standard splat filter", error.message),
      );
    }
    return warming;
  }
  function openSurface() {
    if (allocate && surface === undefined) {
      try {
        surface = allocate() ?? null;
      } catch (error) {
        console.warn("Keeping the standard splat filter", error.message);
        surface = null;
      }
    }
    return surface;
  }

  // A grid of off-axis projections covers the same sample centres as
  // one much larger render. Keep the actual target within the GPU limit.
  function project(grid, first, end, order, collect, show = true) {
    if (!collect && !openSurface()) return false;
    const { width: priorWidth, height: priorHeight } = canvas;
    const { fullWidth, fullHeight, offsetX, offsetY, width, height } = camera.view;
    const variance = painter.blurAmount;
    try {
      // Blur is a variance in pixel units. One subpixel spans 1/grid.
      painter.blurAmount = variance / (grid * grid);
      for (let k = first; k < end; ++k) {
        const index = order ? order[k] : k;
        const x = offsetX + ((index % grid + .5) / grid - .5) * width / priorWidth;
        const y = offsetY + ((Math.floor(index / grid) + .5) / grid - .5) * height / priorHeight;
        offset(fullWidth, fullHeight, x, y, width, height);
        renderer.render(scene, camera);
        if (collect) collect();
        else surface.take(k + 1, show && k + 1 === end);
      }
    } finally {
      offset(fullWidth, fullHeight, offsetX, offsetY, width, height);
      painter.blurAmount = variance;
    }
    return true;
  }

  return {
    warm,
    pair(first, show = true) {
      return project(4, first, first + 2, strata, null, show);
    },
    outside(count, moving) {
      surface.outside(count, moving);
    },
    record(grid, collect) {
      return project(grid, 0, grid * grid, null, collect);
    },
    drop() {
      surface?.dispose();
      surface = undefined;
    },
  };
}
