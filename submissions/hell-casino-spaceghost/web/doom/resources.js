import { soundEnabled } from "../saloon-sound.js";
// Compose one vanilla IWAD in memory. Both renderers consume this same directory.
function entries(buffer) {
  const d = new DataView(buffer),
    bytes = new Uint8Array(buffer),
    list = [];
  const names = new TextDecoder("ascii");
  for (
    let i = 0, off = d.getInt32(8, true);
    i < d.getInt32(4, true);
    i++, off += 16
  ) {
    const name = names
      .decode(bytes.subarray(off + 8, off + 16))
      .replace(/\0.*$/, "");
    list.push({
      name,
      offset: d.getInt32(off, true),
      size: d.getInt32(off + 4, true),
    });
  }
  return list;
}
async function baseWad() {
  const r = await fetch(new URL("freedoom-base.gz", import.meta.url));
  if (!r.ok) throw Error("The Freedoom resources could not be loaded.");
  return new Response(
    r.body.pipeThrough(new DecompressionStream("gzip")),
  ).arrayBuffer();
}

// Start the base archive and WASM while the ship's WAD is still in flight.
// The recording tools can also supply an already decoded overlay.
export function loadDoom() {
  const engine = import("./engine.js").then(({ default: createDoom }) => createDoom());
  const overlay = import("../map.js").then(m => m.mapBytes);
  return Promise.all([engine, resources(overlay)]);
}

export async function resources(overlay) {
  const [base, map] = await Promise.all([baseWad(), overlay]);
  const pw = entries(map),
    replacements = new Map(pw.map((l) => [l.name, l]));
  const old = entries(base),
    extraFlats = [],
    extraSprites = [],
    appended = [];
  let namespace = "";
  for (const lump of pw) {
    lump.offset += base.byteLength;
    if (["F_START", "P_START", "S_START"].includes(lump.name)) {
      namespace = lump.name;
      continue;
    }
    if (["F_END", "P_END", "S_END"].includes(lump.name)) {
      namespace = "";
      continue;
    }
    if (namespace === "F_START") extraFlats.push(lump);
    else if (namespace === "S_START") extraSprites.push(lump);
    else if (!old.some((l) => l.name === lump.name)) appended.push(lump);
  }
  const unique = new Set(old.map((l) => l.name)),
    combined = [];
  for (const lump of old) {
    if (lump.name === "F_END")
      combined.push(...extraFlats.filter((l) => !unique.has(l.name)));
    if (lump.name === "S_END")
      combined.push(...extraSprites.filter((l) => !unique.has(l.name)));
    combined.push(
      /^[FSP]_(START|END)$/.test(lump.name)
        ? lump
        : replacements.get(lump.name) || lump,
    );
  }
  combined.push(...appended);
  const pos = base.byteLength + map.byteLength;
  const out = new Uint8Array(pos + 16 * combined.length),
    dir = new DataView(out.buffer);
  out.set(new Uint8Array(base));
  out.set(new Uint8Array(map), base.byteLength);
  dir.setInt32(4, combined.length, true);
  dir.setInt32(8, pos, true);
  const encoder = new TextEncoder();
  combined.forEach((l, i) => {
    const k = pos + 16 * i;
    dir.setInt32(k, l.offset, true);
    dir.setInt32(k + 4, l.size, true);
    out.set(encoder.encode(l.name), k + 8);
  });
  return out.buffer;
}

// Two short inharmonic partials give the brass coin a clink without a separate sound download.
export function coinSound() {
  let ctx;
  return (volume) => {
    if (
      !soundEnabled() ||
      !window.AudioContext ||
      !navigator.userActivation?.hasBeenActive
    )
      return;
    ctx ||= new AudioContext();
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    for (const [pitch, amount] of [
      [1478, 1],
      [2237, 0.45],
      [3380, 0.18],
    ]) {
      const osc = ctx.createOscillator(),
        g = ctx.createGain(),
        t = ctx.currentTime + 0.12;
      osc.frequency.value = pitch;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(volume * amount, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.25);
    }
  };
}
