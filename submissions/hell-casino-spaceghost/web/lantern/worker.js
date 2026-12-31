// Start the boarding tile before the renderer loads. Its failure belongs
// to that tile, so keep the device usable for the rest of the deck.
async function download(name) {
  try {
    const response = await fetch(new URL(name + ".spz", import.meta.url));
    if (!response.ok) throw Object.assign(Error("Tile returned " + response.status), { status: response.status });
    return { name, bytes: new Uint8Array(await response.arrayBuffer()) };
  } catch (error) {
    // Report failure to the regular per-tile recovery path exactly once.
    return { name, error };
  }
}

let view, deck, count, ready, cartSplats, fittings, stands, output;
function present(message) {
  if (output && (message.rendered || message.parked || (message.backend && message.stats.ready))) {
    const image = output.transferToImageBitmap();
    self.postMessage({ ...message, image, wide: view.wide }, [image]);
  } else self.postMessage(message);
}
self.onmessage = async ({ data }) => {
  try {
    if (data.park) {
      if (view.park() && output) present({ parked: true });
      return;
    }
    let first;
    if (data.canvas) {
      // The promenade opens at (0, -165) in the central deck tile.
      if (data.place === "promenade") first = download("deck/0_0");
      // The module map shares these downloads with paint.js. Other rooms
      // need neither the promenade sector map nor its walls.
      const [{ landing }] = await Promise.all([
        import("./paint.js"), import("./library.js"),
        ...(first ? [import("./stream.js"), import("./bulkheads.js")] : []),
      ]);
      if (data.stabilize) output = data.canvas;
      view = await landing(data.canvas, data.gpu, () => self.postMessage({ lost: true }), {
        wideTurns: !!output,
        reflect: frame => self.postMessage({ frame }, frame.vertices ? [frame.vertices.buffer] : []),
      });
    }
    if (data.place) {
      await view.select(data.place, data.pose, await first);
      deck = data.place === "promenade";
      const stats = view.stats();
      count = stats.splats;
      ready = stats.ready;
      cartSplats = stats.cartSplats;
      fittings = stats.fittings;
      stands = stats.stands;
      present({ backend: view.backend, stats });
    } else {
      const rendered = view.draw(...data.pose);
      const stats = (deck || view.cartSplats !== cartSplats) && view.stats();
      const changed = stats && (stats.splats !== count || stats.ready !== ready ||
        stats.cartSplats !== cartSplats || stats.fittings !== fittings || stats.stands !== stands);
      present({ rendered, stats: changed ? stats : null });
      if (changed) {
        count = stats.splats;
        ready = stats.ready;
        cartSplats = stats.cartSplats;
        fittings = stats.fittings;
        stands = stats.stands;
      }
    }
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
