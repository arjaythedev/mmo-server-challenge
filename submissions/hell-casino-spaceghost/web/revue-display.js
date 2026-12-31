import { drawInstrument, lettering } from "./revue-art.js";

// Keep the original controls live throughout a cold load. The last
// complete 3D pose and its directions are presented in the same frame.
export function instrument(canvas) {
  const deck = document.getElementById("scene");
  let session, view, latest, backend;
  function paper(size) {
    if (canvas.width === 320 * size) return;
    canvas.width = 320 * size;
    canvas.height = 108 * size;
  }
  function close() {
    session?.abort();
    session = view = latest = null;
    paper(1);
  }
  function draw(state, still) {
    latest = { ...state, still };
    if (view) return view.draw(latest);
    else drawInstrument(canvas, latest, still);
  }
  async function start(state, still) {
    close();
    draw(state, still);
    backend = deck?.dataset.deckSplats;
    if (!backend) return;
    session = new AbortController();
    const { signal } = session;
    function lost(error) {
      if (signal.aborted) return;
      const last = latest;
      close();
      draw(last, last.still);
      console.warn("Using flat revue art", error.message);
    }
    function present(frame) {
      if (!view || signal.aborted) return;
      if (!view.canvas.isConnected) {
        view.canvas.className = "instrument";
        view.canvas.setAttribute("aria-hidden", "true");
        canvas.before(view.canvas);
        paper(4);
      }
      lettering(canvas, frame);
    }
    try {
      const { openInstrument } = await import("./lantern/instruments.js");
      if (signal.aborted) return;
      const stage = await openInstrument(backend, signal, lost, latest, present);
      if (signal.aborted) return;
      view = stage;
      await view.draw(latest);
    } catch (error) {
      lost(error);
    }
  }
  if (deck)
    new MutationObserver(() => {
      if (latest && backend !== deck.dataset.deckSplats) start(latest, latest.still);
    }).observe(deck, { attributes: true, attributeFilter: ["data-deck-splats"] });
  return { start, draw, close };
}
