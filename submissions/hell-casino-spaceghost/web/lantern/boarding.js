// Start the deck and the native engines together on New Game. Keep
// graphics off the title screen's download path, and never make movement
// or a successful connection depend on an optional renderer.
export const quality = new URL(location.href).searchParams.get("renderer") || "auto";
export const useGlass = ["auto", "splat", "webgpu", "build"].includes(quality);

// The two engines, doorways and foreground layers share a 16:10 frame.
// Sample the option on each new frame so it can change during a visit.
export function splatRatio(width, height) {
  return useGlass && document.getElementById("splatSetting")?.checked
    ? 4096 / Math.max(1, width, 1.6 * height)
    : devicePixelRatio || 1;
}

let opening;
export function startDeck() {
  if (!useGlass || opening) return;
  const slot = opening = { controller: new AbortController() };
  const { signal } = slot.controller;
  slot.ready = import("./view.js")
    .then(({ openLantern }) => openLantern(() => slot.lost?.(), "promenade", signal))
    .then(view => {
      // A device can disappear between the first draw and the first
      // server update. A failed adapter during selection can still retry.
      slot.lost = () => { slot.failed = true; };
      return view;
    })
    .catch(error => {
      if (!signal.aborted) console.warn("Using the native deck", error.message);
    });
}

export async function takeDeck(lost) {
  const slot = opening;
  opening = null;
  if (!slot) return null;
  const view = await slot.ready;
  if (slot.failed) {
    view?.dispose();
    return null;
  }
  slot.lost = lost;
  return view;
}

export async function cancelDeck() {
  // A failed map load must release the worker even if its first tile stalls.
  opening?.controller.abort();
  (await takeDeck(null))?.dispose();
}
