// Ley Wars ground art: a seeded, endless-looking landscape for each plane,
// generated on the client from world coordinates (every player sees the same
// world) and cached as 200-unit chunks. It's only paint: the core terrain map
// is open, so nothing here blocks anyone.

const CHUNK = 200;
const MAX_CACHE = 80;

// integer hash -> [0, 1)
function hash(x, y, s) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(s | 0, 0x9e3779b9);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
// smooth value noise
function vnoise(x, y, s) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi, s), b = hash(xi + 1, yi, s), c = hash(xi, yi + 1, s), d = hash(xi + 1, yi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, s) { return vnoise(x, y, s) * 0.55 + vnoise(x * 2.1, y * 2.1, s + 1) * 0.3 + vnoise(x * 4.3, y * 4.3, s + 2) * 0.15; }
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

// per plane: ground colors (low, high), patch color, and what grows there
const LOOK = [
  { lo: [26, 52, 33], hi: [52, 92, 50], patch: [86, 70, 44], patchAt: 0.66, deco: mortalDeco },  // Mortal: meadow + dirt
  { lo: [18, 22, 70], hi: [36, 50, 122], patch: [88, 48, 140], patchAt: 0.62, deco: astralDeco },  // Astral: starfield + nebula
  { lo: [14, 11, 22], hi: [36, 28, 48], patch: [58, 54, 62], patchAt: 0.64, deco: shadowDeco },    // Shadow: ash + dead wood
  { lo: [18, 4, 10], hi: [46, 10, 20], patch: [8, 4, 6], patchAt: 0.6, deco: voidDeco },          // Void: obsidian + rifts
];

const cache = new Map();
let cacheScale = 0;

/** Draw the ground under a world-space transform. `pxPerUnit` is the device-pixel scale. */
export function drawGround(ctx, cx, cy, halfW, halfH, pxPerUnit, plane) {
  const res = Math.min(2, Math.max(0.5, Math.round(pxPerUnit * 4) / 4));
  if (res !== cacheScale) { cache.clear(); cacheScale = res; }
  const x0 = Math.floor((cx - halfW) / CHUNK), x1 = Math.floor((cx + halfW) / CHUNK);
  const y0 = Math.floor((cy - halfH) / CHUNK), y1 = Math.floor((cy + halfH) / CHUNK);
  for (let j = y0; j <= y1; j++) {
    for (let i = x0; i <= x1; i++) {
      if (i < 0 || j < 0 || i >= 50 || j >= 50) continue;
      const key = `${plane}:${i}:${j}`;
      let c = cache.get(key);
      if (c) { cache.delete(key); cache.set(key, c); } // most recently used last
      else {
        c = buildChunk(i, j, plane, res);
        cache.set(key, c);
        if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
      }
      ctx.drawImage(c, i * CHUNK, j * CHUNK, CHUNK, CHUNK);
    }
  }
}

function buildChunk(i, j, plane, res) {
  const L = LOOK[plane];
  const px = Math.ceil(CHUNK * res);
  const cv = document.createElement('canvas');
  cv.width = cv.height = px;
  const g = cv.getContext('2d');
  // 1. ground color from noise, one sample per 5 units, smoothed up
  const N = CHUNK / 5;
  const small = document.createElement('canvas');
  small.width = small.height = N + 2;
  const sg = small.getContext('2d');
  const img = sg.createImageData(N + 2, N + 2);
  for (let y = 0; y < N + 2; y++) {
    for (let x = 0; x < N + 2; x++) {
      const wx = i * CHUNK + (x - 0.5) * 5, wy = j * CHUNK + (y - 0.5) * 5;
      const n = fbm(wx / 260, wy / 260, plane * 7 + 1);
      let col = mix(L.lo, L.hi, Math.min(1, Math.max(0, (n - 0.25) * 1.8)));
      const p = fbm(wx / 140 + 50, wy / 140, plane * 7 + 4);
      if (p > L.patchAt) col = mix(col, L.patch, Math.min(1, (p - L.patchAt) * 9));
      const o = (y * (N + 2) + x) * 4;
      img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = 255;
    }
  }
  sg.putImageData(img, 0, 0);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  const k = px / N; // device px per sample
  g.drawImage(small, -k, -k, (N + 2) * k, (N + 2) * k);
  // 2. decorations, in world units; includes the 1-cell margin so pieces cross chunk edges cleanly
  g.save();
  g.scale(res, res);
  g.translate(-i * CHUNK, -j * CHUNK);
  const cell = 25;
  for (let cyy = j * 8 - 1; cyy <= j * 8 + 8; cyy++) {
    for (let cxx = i * 8 - 1; cxx <= i * 8 + 8; cxx++) {
      L.deco(g, cxx, cyy, cell, plane);
    }
  }
  g.restore();
  return cv;
}

// ------------------------------------------------------------ decorations
// Each gets one 25-unit cell and decides from hashes what (if anything) sits there.

function mortalDeco(g, cx, cy, cell) {
  const r = hash(cx, cy, 11), x = (cx + hash(cx, cy, 12)) * cell, y = (cy + hash(cx, cy, 13)) * cell;
  if (r < 0.022) { // tree: shadow, canopy, highlight
    const s = 9 + hash(cx, cy, 14) * 6;
    g.fillStyle = 'rgba(0,0,0,.28)'; g.beginPath(); g.ellipse(x + 3, y + 4, s, s * 0.7, 0, 0, 7); g.fill();
    g.fillStyle = '#1E4A24'; g.beginPath(); g.arc(x, y, s, 0, 7); g.fill();
    g.fillStyle = '#2B6630'; g.beginPath(); g.arc(x - s * 0.25, y - s * 0.25, s * 0.65, 0, 7); g.fill();
    g.fillStyle = 'rgba(160,220,120,.18)'; g.beginPath(); g.arc(x - s * 0.4, y - s * 0.4, s * 0.3, 0, 7); g.fill();
  } else if (r < 0.06) { // boulder
    const s = 3 + hash(cx, cy, 15) * 4;
    g.fillStyle = 'rgba(0,0,0,.25)'; g.beginPath(); g.ellipse(x + 1.5, y + 1.5, s, s * 0.75, 0, 0, 7); g.fill();
    g.fillStyle = '#6B7068'; g.beginPath(); g.ellipse(x, y, s, s * 0.75, 0.3, 0, 7); g.fill();
    g.fillStyle = '#8A8F86'; g.beginPath(); g.ellipse(x - s * 0.3, y - s * 0.25, s * 0.45, s * 0.3, 0.3, 0, 7); g.fill();
  } else if (r < 0.2) { // flowers
    const c = ['#F2E27A', '#E9A6E8', '#FFFFFF', '#9FD3FF'][Math.floor(hash(cx, cy, 16) * 4)];
    g.fillStyle = c;
    for (let k = 0; k < 4; k++) { g.beginPath(); g.arc(x + (hash(cx, cy, 20 + k) - 0.5) * 14, y + (hash(cx, cy, 30 + k) - 0.5) * 14, 0.9, 0, 7); g.fill(); }
  } else if (r < 0.45) { // grass tufts
    g.strokeStyle = 'rgba(120,180,90,.45)'; g.lineWidth = 0.7; g.beginPath();
    for (let k = -1; k <= 1; k++) { g.moveTo(x + k * 1.5, y); g.lineTo(x + k * 2.5, y - 3.5); }
    g.stroke();
  } else if (r > 0.9985) { // fairy ring of mushrooms
    g.fillStyle = '#E8D8C0';
    for (let k = 0; k < 9; k++) { const a = (k / 9) * Math.PI * 2; g.beginPath(); g.arc(x + Math.cos(a) * 9, y + Math.sin(a) * 9, 1.3, 0, 7); g.fill(); }
  } else if (r > 0.9965) { // standing ley stone
    g.fillStyle = 'rgba(0,0,0,.3)'; g.fillRect(x - 2, y + 2, 7, 3);
    g.fillStyle = '#5E6470'; g.fillRect(x - 3, y - 9, 6, 12);
    g.fillStyle = 'rgba(124,224,163,.8)'; g.fillRect(x - 1, y - 7, 2, 2); g.fillRect(x - 1, y - 3, 2, 2);
  }
}

function astralDeco(g, cx, cy, cell) {
  const r = hash(cx, cy, 41), x = (cx + hash(cx, cy, 42)) * cell, y = (cy + hash(cx, cy, 43)) * cell;
  if (r < 0.5) { // stars
    const b = hash(cx, cy, 44);
    g.fillStyle = `rgba(230,240,255,${0.35 + b * 0.6})`;
    g.beginPath(); g.arc(x, y, 0.4 + b * 0.9, 0, 7); g.fill();
    if (b > 0.93) { g.strokeStyle = 'rgba(230,240,255,.5)'; g.lineWidth = 0.4; g.beginPath(); g.moveTo(x - 3, y); g.lineTo(x + 3, y); g.moveTo(x, y - 3); g.lineTo(x, y + 3); g.stroke(); }
  } else if (r < 0.53) { // floating crystal
    const s = 3 + hash(cx, cy, 45) * 4;
    g.fillStyle = 'rgba(143,211,255,.25)'; g.beginPath(); g.arc(x, y, s * 1.8, 0, 7); g.fill();
    g.fillStyle = '#A8E0FF'; g.beginPath(); g.moveTo(x, y - s * 1.5); g.lineTo(x + s * 0.7, y); g.lineTo(x, y + s * 1.5); g.lineTo(x - s * 0.7, y); g.closePath(); g.fill();
    g.fillStyle = 'rgba(255,255,255,.6)'; g.beginPath(); g.moveTo(x, y - s * 1.5); g.lineTo(x + s * 0.7, y); g.lineTo(x, y); g.closePath(); g.fill();
  } else if (r > 0.995) { // constellation lines
    g.strokeStyle = 'rgba(180,200,255,.35)'; g.lineWidth = 0.5; g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 4; k++) g.lineTo(x + (hash(cx, cy, 50 + k) - 0.5) * 50, y + (hash(cx, cy, 60 + k) - 0.5) * 50);
    g.stroke();
  }
}

function shadowDeco(g, cx, cy, cell) {
  const r = hash(cx, cy, 71), x = (cx + hash(cx, cy, 72)) * cell, y = (cy + hash(cx, cy, 73)) * cell;
  if (r < 0.025) { // dead tree
    g.strokeStyle = '#2A2233'; g.lineWidth = 2; g.lineCap = 'round';
    g.beginPath(); g.moveTo(x, y + 6); g.lineTo(x, y - 6);
    for (let k = 0; k < 4; k++) { const a = -Math.PI / 2 + (hash(cx, cy, 80 + k) - 0.5) * 2.4; g.moveTo(x, y - 2 - k * 1.5); g.lineTo(x + Math.cos(a) * 9, y - 2 - k * 1.5 + Math.sin(a) * 9); }
    g.stroke();
  } else if (r < 0.08) { // ash pile
    g.fillStyle = 'rgba(90,84,100,.5)'; g.beginPath(); g.ellipse(x, y, 5 + hash(cx, cy, 74) * 5, 3, 0, 0, 7); g.fill();
  } else if (r < 0.14) { // faint violet wisp
    g.fillStyle = 'rgba(180,155,255,.12)'; g.beginPath(); g.arc(x, y, 6, 0, 7); g.fill();
    g.fillStyle = 'rgba(200,180,255,.5)'; g.beginPath(); g.arc(x, y, 1, 0, 7); g.fill();
  } else if (r > 0.997) { // bones
    g.strokeStyle = 'rgba(210,200,190,.5)'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(x - 5, y - 2); g.lineTo(x + 5, y + 2); g.moveTo(x - 4, y + 3); g.lineTo(x + 4, y - 3); g.stroke();
  }
}

function voidDeco(g, cx, cy, cell) {
  const r = hash(cx, cy, 91), x = (cx + hash(cx, cy, 92)) * cell, y = (cy + hash(cx, cy, 93)) * cell;
  if (r < 0.06) { // glowing rift crack
    g.strokeStyle = 'rgba(255,90,120,.55)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, y);
    let px = x, py = y;
    for (let k = 0; k < 5; k++) { px += (hash(cx, cy, 100 + k) - 0.5) * 14; py += (hash(cx, cy, 110 + k) - 0.5) * 14; g.lineTo(px, py); }
    g.stroke();
    g.strokeStyle = 'rgba(255,90,120,.15)'; g.lineWidth = 4; g.stroke();
  } else if (r < 0.1) { // obsidian shard
    const s = 3 + hash(cx, cy, 94) * 5;
    g.fillStyle = '#060204'; g.beginPath(); g.moveTo(x, y - s); g.lineTo(x + s * 0.6, y + s * 0.5); g.lineTo(x - s * 0.6, y + s * 0.5); g.closePath(); g.fill();
    g.strokeStyle = 'rgba(255,107,139,.4)'; g.lineWidth = 0.5; g.stroke();
  } else if (r < 0.25) { // embers
    g.fillStyle = `rgba(255,${80 + Math.floor(hash(cx, cy, 95) * 80)},90,.5)`; g.beginPath(); g.arc(x, y, 0.7, 0, 7); g.fill();
  }
}
