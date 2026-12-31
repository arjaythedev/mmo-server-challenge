import { WadParser } from "../vendor/wad-parser.js";
import { checkLighting, get, lumpBytes } from "./spz-archive.js";
import { floatHull, tide } from "./mooring.js";

// One device owns these models, alongside the promenade tiles. Set
// the bit only when an instrument has joined a submitted frame.
export const stand = { music: 1, lights: 2, engine: 4, river: 8, boat: 16 };

// The Belle is viewed broadside, looking east from the Moonlight rail.
// Her keel reaches the real HCWATER level (-96). Pass the abeam position
// to both the observer's reflection and the SPZ so they drift together.
export const crossing = { x: 5504, y: 3104 };
export const drift = (seconds) => 409 * Math.sin(seconds / 12.6);

export function packetAt(mesh, seconds) {
  floatHull(mesh, seconds);
  const p = mesh.position,
    q = mesh.quaternion,
    k = Math.SQRT1_2;
  // Premultiply the floating pose by a quarter turn about the up axis.
  q.set(k * (q.x - q.z), k * (q.y - q.w), k * (q.z + q.x), k * (q.w + q.y));
  p.set(
    (crossing.x - 1816) / 64 - p.z,
    40 / 64 + p.y,
    p.x + (drift(seconds) - crossing.y - 55) / 64,
  );
}

// Each little WAD has a fixed piece and one or two sorts of fittings.
// Several moving parts can be made from the same few hundred bytes.
const fittings = {
  music: ["NOTE", "NOTE"],
  lights: ["FLY", "FLY", "FLY"],
  engine: ["NEEDLE", "PLUME", "PLUME", "PLUME"],
  river: ["LUSTRE"],
};

const tau = 2 * Math.PI;
function choreography({ kind, x, y, h, face }, [body, ...moving]) {
  if (kind === "boat") return (seconds) => packetAt(body, seconds);
  const s = Math.round(Math.sin((face * Math.PI) / 180)),
    c = Math.round(Math.cos((face * Math.PI) / 180));
  body.position.set(x / 64, h / 64, -y / 64);
  // The SPZ already faces its WAD stop. Rotate about the local rear
  // axis in world coordinates. A music note rises above its own pipe
  // even when the player is walking around the back of the organ.
  function place(mesh, u, v, d, scale = 1, angle = 0) {
    mesh.position.set((x + u * c + d * s) / 64, (h + v) / 64, (-y - d * c + u * s) / 64);
    mesh.scale.setScalar(scale);
    const sin = Math.sin(angle / 2);
    mesh.quaternion.set(-s * sin, 0, c * sin, Math.cos(angle / 2));
  }

  if (kind === "music")
    return (t) => {
      for (let i = 0; i < 2; i++) {
        const phase = (0.35 * t + 0.26 + 0.5 * i) % 1;
        const scale = 0.08 + 0.94 * Math.sin(Math.PI * phase);
        const x = (i ? 13 : -13) + 3.6 * Math.sin(tau * phase);
        place(
          moving[i],
          x,
          44.6 + 24 * phase,
          2 - 5 * phase,
          scale,
          0.35 * Math.cos(tau * phase),
        );
      }
    };
  if (kind === "lights")
    return (t) => {
      for (let i = 0; i < 3; i++) {
        const a = t * (0.91 + 0.073 * i) + (i * tau) / 3;
        place(
          moving[i],
          [-15, 17, 11][i] + 4.6 * Math.sin(a),
          [44, 26, 58][i] + 3.5 * Math.cos(1.89 * a),
          -9 + 2.1 * Math.sin(0.81 * a),
          0.76 + 0.24 * Math.cos(3 * a),
          0.27 * Math.sin(1.52 * a),
        );
      }
    };
  if (kind === "engine")
    return (t) => {
      place(
        moving[0],
        0,
        44,
        0,
        1,
        0.31 + 0.87 * Math.sin(t * 1.79) + 0.034 * Math.sin(t * 17),
      );
      for (let i = 1; i < 4; i++) {
        const f = (t * 0.54 + i / 3) % 1;
        const size = 0.13 + 2.2 * Math.sin(Math.PI * f) ** 0.8;
        place(
          moving[i],
          16 + 1.81 * Math.sin(f * tau) + f * 3,
          58 + f * 13,
          3 + f,
          size,
          0.33 * Math.sin(f * tau),
        );
      }
    };
  return (t) => {
    const a = t * 0.72 + 1.03;
    place(
      moving[0],
      20 * Math.sin(a),
      37 + 20 * Math.cos(a),
      -5.4,
      0.67 + 0.33 * Math.cos(4 * a),
      a * 0.4,
    );
  };
}

export function bandstand(scene, create, invalidate, capture, software, reflect) {
  const live = new Map();
  let mask = 0,
    count = 0;
  function release(entry) {
    entry.controller.abort();
    for (const mesh of entry.parts) {
      if (mesh.parent) scene.remove(mesh);
      mesh.dispose();
    }
    entry.parts.length = 0;
  }
  function remove(kind, entry) {
    live.delete(kind);
    release(entry);
    if (entry.frame) reflect({ kind });
    invalidate();
  }
  async function load(part, entry) {
    const { kind } = part,
      { controller, parts } = entry;
    const { signal } = controller;
    let wad;
    try {
      if (kind === "boat") parts.push(create("belle"));
      else {
        const data = await get("revue/" + kind + "-stand.wad", signal);
        if (signal.aborted) return;
        wad = new WadParser(data);
        for (const key of ["BODY", ...fittings[kind]])
          parts.push(create(key, lumpBytes(wad, key)));
      }
      await Promise.all(parts.map((mesh) => mesh.initialized));
      if (signal.aborted) return;
      checkLighting(parts);
      entry.pose = choreography(part, parts);
      invalidate();
      if (wad && reflect && typeof DecompressionStream === "function") {
        // Finish the main model first. Keep a missing reflection local
        // to this visit, just like a missing lamp or fabric on the deck.
        try {
          entry.pose(0);
          const heights = parts.map(p => 64*(p.position.y-parts[0].position.y));
          const { mirrorCloud, transforms } = await import("./mirror-cloud.js");
          if (signal.aborted) return;
          const vertices = await mirrorCloud(wad, fittings[kind], heights);
          if (signal.aborted) return;
          entry.frame = transforms;
          entry.vertices = vertices;
          invalidate();
        } catch (e) {
          if (!signal.aborted) console.warn("Keeping a matte stand", e.message);
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      release(entry);
      // Remember a failure only until the player leaves. The animated
      // painting and controls remain usable on this visit.
      console.warn("Keeping the painted " + kind, error.message);
    }
  }
  function arrange(nearby, seconds, yaw) {
    let moved = false;
    if (!nearby && !live.size) return;
    for (const [kind, entry] of live) {
      if (!nearby?.some((p) => p.kind === kind)) remove(kind, entry);
    }
    if (!nearby) return;
    for (const part of nearby) {
      const { kind } = part;
      let entry = live.get(kind);
      if (!entry) {
        entry = { parts: [], controller: new AbortController() };
        live.set(kind, entry);
        load(part, entry);
      }
      if (!entry.pose) continue;
      const beat = tide(seconds, kind === "boat" ? yaw - Math.PI / 2 : 0, capture, software);
      if (beat !== entry.at) {
        entry.at = beat;
        entry.pose(beat);
        moved = true;
      }
      if (!entry.parts[0].parent) scene.add(...entry.parts);
    }
    return moved;
  }
  function presented() {
    mask = count = 0;
    for (const [kind, entry] of live) {
      const { parts } = entry;
      if (!parts[0]?.parent) continue;
      mask |= stand[kind];
      for (const mesh of parts) count += mesh.numSplats;
      if (entry.frame && entry.at !== entry.shown) {
        // Reflect the pose the player sees, even if the worker missed
        // a beat. Transfer the cloud only on the first such frame.
        reflect({ kind, pose: entry.frame(parts), vertices: entry.vertices });
        entry.shown = entry.at;
        entry.vertices = null;
      }
    }
  }
  return {
    arrange,
    presented,
    movingArea(area, camera) {
      for (const [kind, {parts}] of live) {
        if (!parts[0]?.parent) continue;
        // The first piece of an instrument is bolted to the deck.
        for (let i = kind === "boat" ? 0 : 1; i < parts.length; ++i)
          area.include(parts[i], camera);
      }
    },
    get mask() {
      return mask;
    },
    get count() {
      return count;
    },
    dispose() {
      for (const [kind, entry] of live) remove(kind, entry);
      presented();
    },
  };
}
