// Full cylinders, cubes, cards and a single-zero wheel. A wager only supplies
// the stopping positions. No random game state is generated here.
import { WadParser } from "../vendor/wad-parser.js";
import { PerspectiveCamera } from "./library.js";
import { borrow, get, lumpBytes, checkLighting, miniature } from "./miniature.js";

const tau = 2 * Math.PI;
const assets = {
  slots: ["bezel", "reel"],
  roulette: ["wheel", "pearl"],
  dice: ["ivory", "ruby"],
};

// Share the pending request too. A guest can win a card and stand up
// while the first hand is still loading. Only the GPU work belongs to
// that seat. Each SplatMesh gets its own private copy of one lump.
let houseDeck;
function deck() {
  return (houseDeck ??= get("cards.wad")
    .then((bytes) => new WadParser(bytes))
    .catch((error) => {
      houseDeck = undefined;
      throw error;
    }));
}

// The small, self-contained WAD is enough to play a complete hand.
// Only the twelve court faces have a second plate at source resolution.
const plates = new Map();
function isCourt(id) {
  return id >= 0 && id < 52 && id % 13 >= 9 && id % 13 < 12;
}
export async function loadPlate(id, signal) {
  if (!isCourt(id) || plates.has(id)) return;
  const encoded = await get("court/face-" + id + ".spz", signal);
  signal.throwIfAborted();
  plates.set(id, new Uint8Array(encoded));
}

function printing(card, wad, make, release, signal) {
  let printed;
  return async function print(id) {
    const plate = plates.get(id);
    if (printed?.id === id && printed.plate === plate) return;
    let mesh;
    try {
      mesh = make(plate ? plate.slice() : lumpBytes(wad, "FACE" + id));
      await mesh.initialized;
      signal.throwIfAborted();
      checkLighting([mesh]);
      if (plate && mesh.numSplats < 200000) throw Error("Incomplete portrait");
    } catch (error) {
      if (!plate || signal.aborted) throw error;
      if (mesh) release(mesh);
      if (plates.get(id) === plate) plates.delete(id);
      console.warn("Keeping the compact portrait", error.message);
      // An invalid high-resolution plate must not spoil a valid deal.
      return print(id);
    }
    if (printed) release(printed.mesh);
    card.add(mesh);
    printed = { id, mesh, plate };
  };
}

async function highCard(stock, wad, make, release, signal) {
  const house = await borrow(stock);
  const cards = [stock, house];
  const print = cards.map((card) => printing(card, wad, make, release, signal));
  return async ({ values, t }) => {
    if (values) {
      for (let i = 0; i < cards.length; i++) await print[i](values[i]);
    }
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const phase = values ? Math.min(1, Math.max(0, (t - 0.12 * i) / 0.88)) : 0;
      const turn = (1 + Math.cos(Math.PI * phase)) * 0.5;
      const lift = Math.sin(turn * Math.PI);
      cards[i].position.set((side * 15.7) / 64, (-2.02 + 1.81 * lift) / 64, (4 * lift) / 64);
      cards[i].rotation.set(-0.065 * lift, side * turn * Math.PI, side * 0.028, "ZXY");
    }
  };
}

// turntable.py paints 3, 1 and 5 on +X, +Y and map north (-Z).
// Rotate the requested face towards the player, then cant the whole die.
const pitch = [0, tau / 4, 0, 0, 0, 0, -tau / 4];
const yaw = [0, 0, 0, -tau / 4, tau / 4, tau / 2, 0];

async function assemble(game, camera, source, wad, make, release, signal) {
  const [a, b] = source;
  camera.position.z = 96 / 64;
  if (game === "war") return highCard(a, wad, make, release, signal);
  if (game === "album") {
    const print = printing(a, wad, make, release, signal);
    return async ({ id, lean = 0, turn = 0 }) => {
      if (id !== 255) await print(id);
      a.rotation.set(lean, id === 255 ? Math.PI : turn, 0, "XYZ");
    };
  }
  if (game === "roulette") {
    camera.position.set(0, (96 + 38.5) / 64, 0);
    camera.rotation.x = -Math.PI / 2;
    // The result and table rules occupy the right side of the baize.
    camera.setViewOffset(640, 236, 85, 0, 640, 236);
    return ({ turn, ball }) => {
      a.rotation.y = -turn;
      b.visible = ball != null;
      b.rotation.y = -(ball || 0);
    };
  }
  if (game === "slots") {
    const reels = [b];
    // All three axles share one decode and the same local lighting.
    for (let i = 1; i < 3; i++) reels.push(await borrow(b));
    a.position.y = -52 / 64;
    for (let i = 0; i < 3; i++)
      reels[i].position.set(((i - 1) * 16) / 64, 0, (6 - (5 * 15.2) / tau) / 64);
    return ({ reels: values }) => {
      for (let i = 0; i < 3; i++) reels[i].rotation.x = (values[i] * tau) / 5;
    };
  }
  return ({ before, values, t, hop }) => {
    const u = 1 - (1 - t) ** 2;
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1,
        start = before[i],
        end = values[i];
      const x = side * (9.2 + 3.1 * (1 - t) ** 2);
      const y = hop - 0.5 + 0.75 * side;
      const rx = pitch[start] + (pitch[end] - pitch[start] + tau * (2 + i)) * u;
      const ry = yaw[start] + (yaw[end] - yaw[start] + side * tau) * u;
      source[i].rotation.set(rx + 0.21, ry + side * 0.14, -0.16 * side * (1 + Math.sin(t * tau)), "ZXY");
      source[i].position.set(x / 64, y / 64, hop / 64);
    }
  };
}

export async function openPieces(game, backend, signal, lost) {
  // The portrait leaves one sixteenth of the paper height around each
  // edge for rotation. The print sheet crops that margin back to 19 × 27.
  const portrait = game === "album";
  const height = { slots: 35.6, roulette: 64, dice: 26, war: 36, album: (27 * 9) / 8 }[game];
  const aspect = portrait ? 19 / 27 : 640 / 236;
  const camera = new PerspectiveCamera((360 / Math.PI) * Math.atan(height / 192), aspect, 0.02, 8);

  const cards = game === "war" || portrait;
  const requested = new Set();
  // Never wait for a portrait before playing. A late plate may refine
  // the current pose but must never put an old card back on the table.
  function refine(id, redraw) {
    if (!isCourt(id) || requested.has(id) || plates.has(id)) return;
    requested.add(id);
    loadPlate(id, signal)
      .then(() =>
        redraw(
          (current) => current.id === id || current.values?.[0] === id || current.values?.[1] === id,
        ),
      )
      .catch((error) => {
        if (!signal.aborted) console.warn("Keeping the compact portrait", error.message);
      });
  }
  function settled(state, redraw) {
    if (portrait) refine(state.id, redraw);
    else if (state.values) {
      refine(state.values[0], redraw);
      refine(state.values[1], redraw);
    }
  }
  const heightPx = portrait ? 640 : 236;
  return miniature(backend, signal, lost, {
    camera,
    width: heightPx * aspect,
    height: heightPx,
    first: portrait
      ? { id: 255 }
      : game === "war"
        ? { t: 1 }
        : { reels: [0, 1, 2], turn: 0, before: [3, 4], values: [3, 4], t: 1, hop: 0 },
    settled: cards ? settled : null,
    async prepare({ load, make, release }) {
      const wad = cards ? await deck() : null;
      signal.throwIfAborted();
      const bytes = wad
        ? [lumpBytes(wad, "STOCK")]
        : await Promise.all(
            assets[game].map(async (name) => new Uint8Array(await get("play-" + name + ".spz", signal))),
          );

      return assemble(game, camera, await load(bytes), wad, make, release, signal);
    },
  });
}
