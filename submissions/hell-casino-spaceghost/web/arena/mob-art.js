// A player can supply the original monsters from their own game data for this tab.
// Decode only the twelve front-facing frames in each family. Nothing leaves the browser.
const doomNames = [
  "TROOA1",
  "TROOC1",
  "TROOE1",
  "TROOH1",
  "SARGA1",
  "SARGC1",
  "SARGE1",
  "SARGH1",
  "HEADA1",
  "HEADB1",
  "HEADC1",
  "HEADE1",
];
// Front views from the LIZTROOP, PIGCOP and OCTABRAIN actor sequences in DUKE3D.GRP.
const dukeTiles = [1680, 1685, 1715, 1730, 2000, 2005, 2030, 2055, 1820, 1825, 1840, 1850];
const names = new TextDecoder("ascii");
function requireData(ok) {
  if (!ok) throw new Error("This file does not contain the required monster art.");
}
function view(b) {
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}
function word(b) {
  return names.decode(b).replace(/\0.*$/s, "").toUpperCase();
}
function surface(w, h) {
  requireData(w > 0 && h > 0 && w <= 512 && h <= 512);
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  return el;
}
function drawPixels(w, h, pixels, palette) {
  const canvas = surface(w, h),
    ctx = canvas.getContext("2d"),
    image = ctx.createImageData(w, h);
  for (let i = 0; i < pixels.length; i++) {
    const col = pixels[i];
    if (col < 0) continue;
    const pos = 4 * i;
    image.data[pos] = palette[col * 3];
    image.data[pos + 1] = palette[col * 3 + 1];
    image.data[pos + 2] = palette[col * 3 + 2];
    image.data[pos + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}
function dimensions(w, h) {
  requireData(w > 0 && h > 0 && w <= 512 && h <= 512);
}
function doomFrames(b) {
  const v = view(b),
    n = v.getUint32(4, true),
    dir = v.getUint32(8, true),
    lumps = new Map();
  requireData(n <= 65536 && dir + 16 * n <= b.length);
  const wanted = new Set(["PLAYPAL", ...doomNames]);
  for (let i = 0; i < n; i++) {
    const off = dir + 16 * i,
      name = word(b.subarray(off + 8, off + 16));
    if (!wanted.has(name)) continue;
    const at = v.getUint32(off, true),
      size = v.getUint32(off + 4, true);
    requireData(at + size <= b.length);
    lumps.set(name, b.subarray(at, at + size));
  }
  const palette = lumps.get("PLAYPAL");
  requireData(palette?.length >= 768);
  return doomNames.map((name) => {
    const patch = lumps.get(name);
    if (!patch) return null;
    requireData(patch.length >= 8);
    const d = view(patch),
      w = d.getUint16(0, true),
      h = d.getUint16(2, true);
    dimensions(w, h);
    requireData(8 + 4 * w <= patch.length);
    const pixels = new Int16Array(w * h).fill(-1);
    for (let x = 0; x < w; x++) {
      let at = d.getUint32(8 + 4 * x, true),
        last = -1;
      for (let posts = 0; ; posts++) {
        requireData(at < patch.length && posts <= h + 1);
        let top = patch[at];
        if (top === 255) break;
        requireData(at + 4 <= patch.length);
        const len = patch[at + 1];
        if (top <= last) top += last;
        requireData(at + 4 + len <= patch.length && top + len <= h);
        for (let y = 0; y < len; y++) pixels[(top + y) * w + x] = patch[at + 3 + y];
        at += len + 4;
        last = top;
      }
    }
    return drawPixels(w, h, pixels, palette);
  });
}
function dukeFrames(b) {
  const v = view(b),
    n = v.getUint32(12, true);
  let start = 16 + n * 16;
  requireData(n <= 65536 && start <= b.length);
  let palette;
  const art = [];
  for (let i = 0; i < n; i++) {
    const a = 16 + i * 16,
      name = word(b.subarray(a, a + 12)),
      size = v.getUint32(a + 12, true);
    requireData(start + size <= b.length);
    if (name === "PALETTE.DAT" && size >= 768)
      palette = b.slice(start, start + 768).map((c) => Math.min(255, c * 4));
    if (/^TILES\d{3}\.ART$/.test(name)) art.push(b.subarray(start, start + size));
    start += size;
  }
  requireData(palette);
  const wanted = new Set(dukeTiles),
    result = new Map();
  for (const chunk of art) {
    requireData(chunk.length >= 16);
    const d = view(chunk);
    const lo = d.getUint32(8, true),
      hi = d.getUint32(12, true);
    if (!dukeTiles.some((t) => t >= lo && t <= hi)) continue;
    const count = hi - lo + 1;
    let at = 16 + 8 * count;
    requireData(d.getUint32(0, true) === 1 && hi >= lo && count <= 65536 && at <= chunk.length);
    for (let i = 0; i < count; i++) {
      const w = d.getUint16(16 + i * 2, true),
        h = d.getUint16(16 + (count + i) * 2, true);
      requireData(at + w * h <= chunk.length);
      if (wanted.has(lo + i)) {
        if (!w || !h) {
          at += w * h;
          continue;
        }
        dimensions(w, h);
        const pix = new Int16Array(w * h);
        for (let x = 0; x < w; x++)
          for (let y = 0; y < h; y++) {
            const col = chunk[at + x * h + y];
            pix[y * w + x] = col === 255 ? -1 : col;
          }
        result.set(lo + i, drawPixels(w, h, pix, palette));
      }
      at += w * h;
    }
  }
  return dukeTiles.map((t) => result.get(t));
}
export async function readMobArt(file) {
  requireData(file.size >= 16 && file.size <= 96 * 1024 * 1024);
  const b = new Uint8Array(await file.arrayBuffer());
  const duke = word(b.subarray(0, 12)) === "KENSILVERMAN";
  requireData(duke || ["IWAD", "PWAD"].includes(word(b.subarray(0, 4))));
  const frames = duke ? dukeFrames(b) : doomFrames(b);
  const cell = 160,
    sheet = document.createElement("canvas");
  sheet.width = 4 * cell;
  sheet.height = 3 * cell;
  const ctx = sheet.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  const rows = [];
  for (let row = 0; row < 3; row++) {
    const four = frames.slice(row * 4, row * 4 + 4);
    rows.push(four.every(Boolean));
    if (!rows[row]) continue;
    const scale = (cell - 6) / Math.max(...four.map((f) => Math.max(f.width, f.height)));
    four.forEach((f, i) => {
      const w = Math.round(f.width * scale),
        h = Math.round(f.height * scale);
      ctx.drawImage(f, i * cell + (cell - w) / 2, (row + 1) * cell - h, w, h);
    });
  }
  requireData(rows.some(Boolean));
  return { family: duke ? 1 : 0, sheet, rows };
}
