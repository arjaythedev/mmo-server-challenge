import { WadParser } from "../vendor/wad-parser.js";
import { firefly, laneX, leverPosition, sweetSpot, riverGate } from "../revue-art.js";
import { PerspectiveCamera } from "./library.js";
import { borrow, get, lumpBytes, miniature } from "./miniature.js";
import { floatHull } from "./mooring.js";

const acts = {
  music: ["STAGE", "IVORY", "PRESSED", "CHIME"],
  lights: ["STAGE", "BEETLE", "WING", "GLOW"],
  engine: ["STAGE", "BAND", "LEVER", "SIGNAL"],
  river: ["STAGE", "GATE", "SHOAL", "BOW", "GLINTS"],
  finale: ["STAGE", "WAKE", "WASH"],
};

// A front-facing miniature stage, in the original 320 × 108 control
// space. Compensate for perspective at the pivot of each moving part.
// Relief above and below the pivot still has real parallax and depth.
const distance = 768;
function place(mesh, x, y, d, angle = 0, w = 1, h = w) {
  const k = (distance - d) / distance;
  mesh.position.set(((x - 160) * k) / 64, ((54 - y) * k) / 64, d / 64);
  mesh.rotation.z = -angle;
  mesh.scale.set(k * w, k * h, 1);
}

async function rows(original, count = 3) {
  return [original, ...(await Promise.all(Array.from({ length: count - 1 }, () => borrow(original))))];
}

async function music([, blank, pressed, chime]) {
  const keys = await rows(blank);
  keys.forEach((key, i) => place(key, 69 + i * 91, 89, 7));
  return ({ light }) => {
    for (let i = 0; i < keys.length; i++) keys[i].visible = i !== light;
    pressed.visible = chime.visible = light >= 0;
    if (light >= 0) {
      const x = 69 + light * 91;
      place(pressed, x, 91, 6);
      place(chime, x, 62, 10);
    }
  };
}

async function lights([, bug, wing, glow]) {
  const beetles = await rows(bug),
    wings = await rows(wing, 6),
    lamps = await rows(glow);
  return ({ caught, time, still }) => {
    for (let i = 0; i < 3; i++) {
      const visible = !(caught & (1 << i));
      const { x, y } = firefly(i, time);
      const left = wings[2 * i],
        right = wings[2 * i + 1];
      left.visible = right.visible = beetles[i].visible = visible;
      lamps[i].visible = visible && y < 63;
      if (!visible) continue;
      place(beetles[i], x, y, 10);
      const t = still ? 0 : time / 53 + i;
      const width = 0.77 + 0.23 * Math.cos(t);
      place(right, x, y - 1, 9, 0.28 * Math.sin(t), width, 1);
      place(left, x, y - 1, 9, Math.PI + 0.71 - 0.28 * Math.sin(t), width, 1);
      place(lamps[i], x, y + 2, 16);
    }
  };
}

async function engine([, band, needle, signal]) {
  const lamps = await rows(signal, 2);
  const angle = (v) => Math.PI * 0.64 * (v - 0.5);
  return ({ time, progress }) => {
    place(band, 160, 142, 3, angle(sweetSpot(progress)));
    place(needle, 160, 142, 8, angle(leverPosition(time)));
    lamps.forEach((lamp, i) => {
      lamp.visible = i < progress;
      place(lamp, 43 + 234 * i, 52, 16);
    });
  };
}

async function river([, gate, shoal, bow, glints]) {
  const sand = await rows(shoal, 2);
  return (s) => {
    const { good, y } = riverGate(s);
    let index = 0;
    for (let i = 0; i < 3; i++) {
      place(i === good ? gate : sand[index++], laneX(i), y, 6);
    }
    place(bow, laneX(s.lane), 93, 14, s.still ? 0 : 0.026 * Math.sin(s.time / 230));
    place(
      glints,
      160 + (s.still ? 0 : 5 * Math.sin(s.time / 1460)),
      24 + (s.still ? 0 : 2 * Math.cos(s.time / 447)),
      -16,
    );
  };
}

function finale([, wake, wash, hull]) {
  return ({ afloat, time, still }) => {
    hull.visible = wash.visible = afloat;
    const t = still ? 1.8 : time / 1000;
    const x = 145 + 23 * Math.sin(t / 9);
    place(wake, x, 83 + Math.sin(t / 0.72), 34);
    if (!afloat) return;
    // The same packet and swell as the moon deck. Its waterline is at
    // (55, -136, -1816) in the renderer's map coordinates.
    const scale = 0.096;
    floatHull(hull, t);
    hull.scale.setScalar(scale);
    const p = hull.position.multiplyScalar(scale);
    place(
      wash,
      x + p.x * 64 + 0.35 * Math.sin(t * 3.7),
      84 - p.y * 64 - Math.sin(t / 0.72),
      13,
      -0.002 * Math.sin(t * 0.93),
      1,
      1 + 0.038 * Math.sin(t * 2.55),
    );
    p.x += (x - 160 - 55 * scale) / 64;
    p.y += (54 - 85 + 136 * scale + Math.sin(t / 0.72)) / 64;
    p.z += (11 + 1816 * scale) / 64;
  };
}

const pose = { music, lights, engine, river, finale };

export function openInstrument(backend, signal, lost, first, present) {
  const { kind } = first;
  const camera = new PerspectiveCamera((360 / Math.PI) * Math.atan(54 / distance), 320 / 108, 0.02, 18);
  camera.position.z = distance / 64;
  return miniature(backend, signal, lost, {
    camera,
    width: 640,
    height: 216,
    first,
    present,
    async prepare({ load }) {
      const [bytes, ship] = await Promise.all([
        get("revue/" + kind + ".wad", signal),
        kind === "finale" ? get("belle.spz", signal) : null,
      ]);
      const wad = new WadParser(bytes);
      const parts = acts[kind].map((name) => lumpBytes(wad, name));
      if (ship) parts.push(new Uint8Array(ship));
      return pose[kind](await load(parts));
    },
  });
}
