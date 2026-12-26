import { landing } from "./paint.js";

let view;
self.onmessage = async ({ data }) => {
  try {
    if (data.canvas) view = await landing(data.canvas, data.gpu, () =>
      self.postMessage({ lost: true }));
    if (data.place) {
      await view.select(data.place, data.pose);
      self.postMessage({ backend: view.backend });
    } else {
      view.draw(...data.pose);
      self.postMessage({ painted: true });
    }
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
