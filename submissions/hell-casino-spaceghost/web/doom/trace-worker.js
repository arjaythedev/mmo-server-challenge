// Trace the same WAD that Doom opened. The browser presents directly
// from this surface, including the staged output on older adapters.
import { traceDeck } from "./pathtracer.js";

let renderer;
self.onmessage = async ({ data }) => {
  try {
    if (data.canvas) {
      const { canvas, wad, pose, lights, forced, width } = data;
      renderer = await traceDeck(canvas, wad, pose,
        () => self.postMessage({ lost: true }), lights, forced, width);
      self.postMessage({ ready: !!renderer });
    } else {
      await renderer.draw(data.pose);
      self.postMessage({ painted: true });
    }
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};

// Check for WebGPU here before the page relinquishes its canvas.
self.postMessage({ supported: !!navigator.gpu });
