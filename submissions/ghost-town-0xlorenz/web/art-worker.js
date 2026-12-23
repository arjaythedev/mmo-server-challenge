// Ghost Town art baker (runs in a Web Worker, never on the render loop).
//
// All artwork is drawn by code: there are no image files. Solid props are small signed-distance models
// ray-marched at pixel-art resolution, characters are per-pixel shape functions, and the ground is baked in
// chunks with its lantern light included. Everything snaps to one shared palette.
//
// Units: 1 art unit = 2 art pixels = 4/3 world units, so 1 art pixel = 2/3 world unit.
const K = 2;
const FY = 0.64, FZ = 0.77;            // ground foreshortening / height scale of the 3/4 camera
const AMBIENT = [0.40, 0.56, 0.95];    // moonlight
const MOON = (() => { const v = [-0.5, -0.5, 1], l = Math.hypot(...v); return v.map((a) => a / l); })();

// ------------------------------------------------------------ Maths, noise, colour
const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
const smooth = (a, b, x) => { x = clamp((x - a) / (b - a)); return x * x * (3 - 2 * x); };
const hash = (x, y) => {
  let n = Math.imul((x * 374761393 + y * 668265263) | 0, 1274126177);
  n ^= n >>> 13; n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
};
const noise = (x, y) => {
  const i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j;
  const u = f * f * (3 - 2 * f), v = g * g * (3 - 2 * g);
  return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v;
};
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const bayer = (x, y) => BAYER[(y & 3) * 4 + (x & 3)];
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.substr(i, 2), 16));
const ramp = (...a) => a.map(hex);
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const pick = (r, v) => r[clamp(Math.floor(clamp(v) * (r.length - 1) + 0.5), 0, r.length - 1)];

const PALETTE = (() => {
  const p = ['#0b0a16', '#141228', '#1c1a3a', '#242450', '#2c3468', '#324a80', '#3b659a', '#4c86b4', '#6fb0cc', '#a9d8e2', '#0f2430', '#14343e', '#1a464a', '#1f5a54', '#2a7360', '#3a8f68', '#5aad6c', '#8bcb74', '#c6e68a', '#0c6b52', '#1fb574', '#4dffa4', '#d2ffe2', '#2a1620', '#42202c', '#5f2e34', '#7f4038', '#a3573c', '#c67642', '#e59a4e', '#f7c06a', '#ffe39a', '#fff8dc', '#7a1238', '#b02444', '#e0425a', '#ff7a7a', '#ffc2c0', '#3a1c4a', '#5a2f74', '#8450a4', '#b884d8', '#9a5418', '#e08a2c', '#ffb03a', '#ffcf5a', '#1d6f9a', '#3fb8d8', '#8df0ff', '#e6ffff', '#1f3f9e', '#2f74dc', '#5cabff', '#c6e6ff', '#9296ae', '#c4cadb', '#ffffff', '#ff6a1e', '#d2402a'].map(hex);
  const between = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [10, 11], [11, 12], [12, 13], [13, 14], [14, 15], [15, 16], [16, 17], [17, 18], [23, 24], [24, 25], [25, 26], [26, 27], [27, 28], [28, 29], [29, 30], [30, 31], [19, 20], [20, 21], [21, 22], [46, 47], [47, 48], [50, 51], [51, 52], [52, 53], [54, 55], [42, 43], [43, 44], [33, 34], [34, 35], [35, 36], [17, 30], [38, 39], [39, 40], [40, 41], [24, 38]];
  return p.concat(between.map(([a, b]) => mix(p[a], p[b], 0.5)));
})();
// Nearest palette colour, precomputed on a 32^3 grid
const LUT = (() => {
  const t = new Uint8Array(32768);
  for (let i = 0; i < 32768; i++) {
    const r = (i >> 10) * 8 + 4, g = ((i >> 5) & 31) * 8 + 4, b = (i & 31) * 8 + 4;
    let best = 1e9;
    for (let k = 0; k < PALETTE.length; k++) {
      const c = PALETTE[k], e = (c[0] - r) ** 2 * 0.9 + (c[1] - g) ** 2 * 1.3 + (c[2] - b) ** 2 * 0.8;
      if (e < best) { best = e; t[i] = k; }
    }
  }
  return t;
})();
const c5 = (v) => (v <= 0 ? 0 : v >= 255 ? 31 : v >> 3);
const snap = (r, g, b) => PALETTE[LUT[(c5(r) << 10) | (c5(g) << 5) | c5(b)]];

const GRASS = ramp('#274a42', '#2f5544', '#3b6448', '#46744d', '#558553', '#6b9a58', '#86b066');
const CANYON = ramp('#33282c', '#43322f', '#543f35', '#66503d', '#7a6147', '#8f7552', '#a88e62');
const ASH = ramp('#221b29', '#2e2433', '#3d2d3f', '#4d374b', '#5f4456', '#745564', '#8f6f78');
const DIRT = ramp('#6a4a36', '#83603f', '#9a7048', '#b08555', '#c0966a', '#d6b184');
const COBBLE = ramp('#5a4e56', '#7a6d70', '#958980', '#b3a79c', '#cfc6b6');
const WOOD = ramp('#3a2830', '#54392f', '#6b4a3c', '#8a6048', '#a87a58');
const TRIM = ramp('#5a3828', '#8a5a38', '#b98553', '#d9ad77', '#f0cd98');
const STONE = ramp('#3b4560', '#55617e', '#74829c', '#93a1b6', '#b3c0ce', '#d6e0e8');
const IRON = ramp('#232b48', '#34406a', '#4d5a86', '#7a8ab0', '#a9b8d2');
const EARTH = ramp('#33282e', '#4a3a34', '#6b5040', '#8a6a4c');
const PINE = ramp('#0f2a34', '#17383d', '#1f4a4c', '#285a52', '#38786a', '#549a7c', '#86bc94');
const BARK = ramp('#2a1f38', '#43314a', '#5e4658', '#83666c', '#a88a88');
const CACTUS = ramp('#1c4038', '#285a48', '#3a7a58', '#569a68', '#86c084');
const MESA = ramp('#4a2c30', '#6a4038', '#8c5844', '#ae7452', '#cc9468');
const OBSIDIAN = ramp('#1a1426', '#2a2038', '#3e3050', '#5a4870', '#8674a0');
const CRYPT = ramp('#2a1a44', '#3a2558', '#4c3270', '#62448a', '#8060aa');
const GOLD = ramp('#9a5a1c', '#d9962c', '#ffd25a', '#fff0b0');
const FIRE_GREEN = ramp('#0c6b52', '#1fb574', '#4dffa4', '#a8ffce', '#e8fff2');
const FIRE_ORANGE = ramp('#a82a1c', '#ee4f1e', '#ff8a26', '#ffc04a', '#fff3bd');
const FIRE_RED = ramp('#7a1238', '#c8203c', '#ff4a4a', '#ff9a6a', '#ffe6c0');

// ------------------------------------------------------------ Scene: collects solids, flats, lights and ground shadows
let gx = 0, gy = 0;     // art pixel being shaded
let layers = [], lights = [], shades = [];
const light = (x, y, r, c, i = 1, z = 16) => lights.push({ x, y, r, c, i, z });

// Shape helpers return signed distances for (x, y, z): x right, y towards the viewer, z up
const box = (cx, cy, cz, hx, hy, hz) => (x, y, z) => {
  const a = Math.abs(x - cx) - hx, b = Math.abs(y - cy) - hy, c = Math.abs(z - cz) - hz;
  const A = a > 0 ? a : 0, B = b > 0 ? b : 0, D = c > 0 ? c : 0;
  return Math.sqrt(A * A + B * B + D * D) + Math.min(0, Math.max(a, b, c));
};
const cone = (cx, cy, z0, z1, r0, r1 = r0) => (x, y, z) => {
  const t = clamp((z - z0) / (z1 - z0)), a = Math.hypot(x - cx, y - cy) - (r0 + (r1 - r0) * t);
  const b = Math.abs(z - (z0 + z1) / 2) - (z1 - z0) / 2;
  return Math.min(0, Math.max(a, b)) + Math.hypot(Math.max(a, 0), Math.max(b, 0));
};
const blobby = (cx, cy, cz, a, b, c) => (x, y, z) => {
  const u = (x - cx) / a, v = (y - cy) / b, w = (z - cz) / c;
  return (Math.sqrt(u * u + v * v + w * w) - 1) * Math.min(a, b, c);
};
const limb = (a, b, r, r1 = r) => {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], q = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
  return (x, y, z) => {
    const t = clamp(((x - a[0]) * d[0] + (y - a[1]) * d[1] + (z - a[2]) * d[2]) / q);
    return Math.hypot(x - a[0] - d[0] * t, y - a[1] - d[1] * t, z - a[2] - d[2] * t) - r - (r1 - r) * t;
  };
};
const timber = (r, v = 0.6, axis = 'x') => (x, y, z) => {
  const a = axis === 'x' ? x : axis === 'y' ? y : z, b = axis === 'x' ? y + z : axis === 'y' ? x + z : x + y;
  return [pick(r, v + (noise(a * 0.35 + 3, b * 2.4) - 0.5) * 0.42), 0];
};
const rock = (v = 0.6, r = STONE, moss = 0) => (x, y, z) => {
  if (moss && noise(x * 0.6 + 31, (z + y) * 0.6 + 4) + (3 - z) * 0.05 > 0.8) return [pick(GRASS, 0.6), 0];
  return [pick(r, v + (noise(x * 0.7 + 9, (y + z) * 0.7) - 0.5) * 0.34), 0];
};
const masonry = (r, v, w = 8, h = 4.4) => (u, z) => {
  const row = Math.floor(z / h), o = (row & 1) * w / 2, f = (((u + o) % w) + w) % w, g = ((z % h) + h) % h;
  return pick(r, v + (noise(u * 0.7, z * 0.7) - 0.5) * 0.3 + (hash(Math.floor((u + o) / w), row) - 0.5) * 0.24 - (g < 0.5 || f < 0.5 ? 0.28 : 0));
};

// Ray-march a list of [distance, material] parts into a layer with per-pixel depth, normal and self-shadow
function solid(cx, cY, yaw, radius, height, parts, o = {}) {
  const ca = Math.cos(yaw), sa = Math.sin(yaw), local = (X, Y) => [X * ca - Y * sa, X * sa + Y * ca];
  const half = height / 2, rx = o.rx || radius;
  let hit = 0;
  const dist = (x, y, z) => {
    let m = 1e9;
    for (let i = 0; i < parts.length; i++) { const d = parts[i][0](x, y, z); if (d < m) { m = d; hit = i; } }
    return m;
  };
  const x0 = Math.floor((cx - rx) * K), x1 = Math.ceil((cx + rx) * K);
  const y0 = Math.floor((cY - radius * FY - height * FZ) * K), y1 = Math.ceil((cY + radius * FY + 1) * K);
  const w = x1 - x0, h = y1 - y0, n = w * h;
  const L = { x0, y0, w, h, c: new Float32Array(n * 3), a: new Float32Array(n), e: new Float32Array(n), key: new Float32Array(n), n3: new Float32Array(n * 3), z: new Float32Array(n), amb: new Float32Array(n), ao: new Float32Array(n) };
  const len = Math.hypot(FY, FZ), kY = FZ / len, kZ = FY / len, view = local(0, kY), moon = local(MOON[0], MOON[1]);
  const reach = Math.hypot(radius, half) + 2;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    gx = x0 + i; gy = y0 + j;
    const Y0 = ((gy + 0.5) / K - cY) / FY, p = local((gx + 0.5) / K - cx, Y0), mid = -Y0 * kY + half * kZ;
    let t = mid + reach, found = false;
    const end = Math.max(mid - reach, -0.02 / kZ);
    for (let s = 0; s < 90 && t > end; s++) {
      const d = dist(p[0] + view[0] * t, p[1] + view[1] * t, kZ * t);
      if (d < 0.06) { found = true; break; }
      t -= Math.max(d * 0.9, 0.05);
    }
    if (!found) continue;
    const x = p[0] + view[0] * t, y = p[1] + view[1] * t, z = kZ * t, q = j * w + i, E = 0.12;
    if (z < -0.05) continue;
    dist(x, y, z);
    const [f, material] = parts[hit];
    let nx = f(x + E, y, z) - f(x - E, y, z), ny = f(x, y + E, z) - f(x, y - E, z), nz = f(x, y, z + E) - f(x, y, z - E);
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    const m = material(x, y, z, nx, ny, nz), wx = nx * ca + ny * sa, wy = -nx * sa + ny * ca;
    L.a[q] = 1; L.c.set(m[0], q * 3); L.e[q] = m[1] || 0;
    L.n3[q * 3] = wx; L.n3[q * 3 + 1] = wy; L.n3[q * 3 + 2] = nz;
    L.z[q] = z; L.key[q] = cY + (-x * sa + y * ca) * FY;
    let occ = 0;
    for (const [g, k] of [[1, 0.5], [2.5, 0.32], [5, 0.2]]) occ += clamp((g - dist(x + nx * g, y + ny * g, z + nz * g)) / g) * k;
    L.ao[q] = 1 - occ;
    const facing = wx * MOON[0] + wy * MOON[1] + nz * MOON[2];
    let lit = 1;
    if (facing > 0) for (let u = 0.5, s = 0; s < 26 && u < 46; s++) {
      const d = dist(x + nx * 0.25 + moon[0] * u, y + ny * 0.25 + moon[1] * u, z + nz * 0.25 + MOON[2] * u);
      if (d < 0.08) { lit = 0; break; }
      u += Math.max(d, 0.35);
    }
    L.amb[q] = (0.66 + 0.14 * nz - 0.08 * wx + Math.max(0, facing) * lit) * (0.45 + 0.55 * L.ao[q]);
  }
  // Dark silhouette and step lines, bright convex edges
  const src = L.c.slice(), on = (i, j) => i >= 0 && j >= 0 && i < w && j < h && L.a[j * w + i];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const q = j * w + i;
    if (!L.a[q] || L.e[q] >= 0.6) continue;
    let k = 1;
    if (!on(i - 1, j) || !on(i + 1, j) || !on(i, j - 1) || !on(i, j + 1)) k = o.thin ? 0.72 : 0.42;
    else {
      for (const r of [q - 1, q + 1, q - w, q + w]) if (L.key[r] - L.key[q] > 1.8) k = 0.62;
      if (k === 1) for (const r of [q + 1, q + w]) {
        const dot = L.n3[q * 3] * L.n3[r * 3] + L.n3[q * 3 + 1] * L.n3[r * 3 + 1] + L.n3[q * 3 + 2] * L.n3[r * 3 + 2];
        if (dot < 0.6 && Math.abs(L.key[r] - L.key[q]) < 1.6) k = 1.28;
      }
    }
    if (k !== 1) for (let z = 0; z < 3; z++) L.c[q * 3 + z] = k < 1 ? src[q * 3 + z] * k + [14, 12, 34][z] * (1 - k) : Math.min(255, src[q * 3 + z] * k + 8);
  }
  layers.push(L);
  // Ground shadow + contact darkening
  const strength = o.shadow ?? 0.5;
  shades.push({
    x0: cx - rx - 4, y0: cY - radius * FY - 4, x1: cx + rx + height * 0.5 + 4, y1: cY + radius * FY + height * 0.5 * FY + 4,
    f: (sx, sy) => {
      const p = local(sx - cx, (sy - cY) / FY), d0 = dist(p[0], p[1], 0.1);
      let mn = 1;
      for (let s = 0, u = 0.2; s < 44 && u * MOON[2] < height; s++) {
        const d = dist(p[0] + moon[0] * u, p[1] + moon[1] * u, MOON[2] * u);
        if (d < 0.06) { mn = 0; break; }
        mn = Math.min(mn, d * 9 / (u + 2)); u += Math.max(d * 0.9, 0.25);
      }
      return (1 - strength * (1 - mn)) * (0.6 + 0.4 * smooth(0, 6, d0));
    },
  });
}

// Rasterise fn(x, y) -> [colour, glow, alpha, bulge] into an upright layer standing on `base`
function flat(base, x0f, y0f, x1f, y1f, fn, o = {}) {
  const x0 = Math.floor(x0f * K), y0 = Math.floor(y0f * K), w = Math.ceil(x1f * K) - x0, h = Math.ceil(y1f * K) - y0, n = w * h;
  const L = { x0, y0, w, h, base, c: new Float32Array(n * 3), a: new Float32Array(n), e: new Float32Array(n), nx: new Float32Array(n) };
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    gx = x0 + i; gy = y0 + j;
    const r = fn((gx + 0.5) / K, (gy + 0.5) / K);
    if (!r || (r[2] ?? 1) <= bayer(gx, gy)) continue;
    const q = j * w + i;
    L.a[q] = 1; L.c.set(r[0], q * 3); L.e[q] = Math.max(r[1] || 0, o.lift || 0); L.nx[q] = r[3] || 0;
  }
  if (o.outline !== 0) {
    const on = (i, j) => i >= 0 && j >= 0 && i < w && j < h && L.a[j * w + i];
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const q = j * w + i;
      if (!L.a[q] || (on(i - 1, j) && on(i + 1, j) && on(i, j - 1) && on(i, j + 1))) continue;
      for (let z = 0; z < 3; z++) L.c[q * 3 + z] = L.c[q * 3 + z] * 0.28 + [20, 18, 40][z] * 0.72;
      L.e[q] *= 0.3;
    }
  }
  layers.push(L);
  if (o.cast) {
    const ht = base - y0f;
    shades.push({ x0: x0f, y0: base, x1: x1f + ht * 0.5, y1: base + ht * 0.34, f: (sx, sy) => {
      const z = (sy - base) / 0.34, i = Math.floor((sx - z * 0.5) * K) - x0, j = Math.floor((base - z) * K) - y0;
      return i >= 0 && j >= 0 && i < w && j < h && L.a[j * w + i] ? 1 - 0.42 * (1 - Math.pow(clamp(z / ht), 1.3) * 0.75) : 1;
    } });
  }
}
const blob = (x, y, rx, ry, k = 0.5) => shades.push({ x0: x - rx, y0: y - ry, x1: x + rx, y1: y + ry, f: (sx, sy) => 1 - k * smooth(1, 0.35, ((sx - x) / rx) ** 2 + ((sy - y) / ry) ** 2) });

// Light and flatten the collected scene into RGBA sprites anchored at (0, 0)
function compose() {
  let X0 = 1e9, Y0 = 1e9, X1 = -1e9, Y1 = -1e9;
  for (const L of layers) { X0 = Math.min(X0, L.x0); Y0 = Math.min(Y0, L.y0); X1 = Math.max(X1, L.x0 + L.w); Y1 = Math.max(Y1, L.y0 + L.h); }
  const w = X1 - X0, h = Y1 - Y0, depth = new Float32Array(w * h).fill(-1e9), rgba = new Uint8ClampedArray(w * h * 4);
  for (const L of layers) for (let j = 0; j < L.h; j++) for (let i = 0; i < L.w; i++) {
    const q = j * L.w + i;
    if (!L.a[q]) continue;
    const px = L.x0 + i, py = L.y0 + j, p = (py - Y0) * w + px - X0, key = L.key ? L.key[q] : L.base;
    if (key < depth[p]) continue;
    depth[p] = key;
    const s = L.key ? L.amb[q] : 0.98 - L.nx[q] * 0.2, lr = AMBIENT.map((a) => a * s);
    for (const l of lights) {
      const x = (px + 0.5) / K, y = L.key ? key : ((py + 0.5) / K) * 0.6 + key * 0.4, D = Math.hypot(x - l.x, (y - l.y) * 1.2) / l.r;
      if (D >= 1) continue;
      let v = Math.pow(1 - D, 1.25) * l.i * 1.35;
      if (L.key) {
        const dx = l.x - x, dy = (l.y - key) * 1.5, dz = l.z - L.z[q], d = Math.hypot(dx, dy, dz) + 0.01;
        v *= clamp(((dx * L.n3[q * 3] + dy * L.n3[q * 3 + 1] + dz * L.n3[q * 3 + 2]) / d) * 1.15 + 0.1, 0, 1.2) * (0.45 + 0.55 * L.ao[q]);
      }
      for (let z = 0; z < 3; z++) lr[z] += l.c[z] * v;
    }
    const e = L.e[q], c = snap(L.c[q * 3] * (lr[0] * (1 - e) + e), L.c[q * 3 + 1] * (lr[1] * (1 - e) + e), L.c[q * 3 + 2] * (lr[2] * (1 - e) + e));
    rgba[p * 4] = c[0]; rgba[p * 4 + 1] = c[1]; rgba[p * 4 + 2] = c[2]; rgba[p * 4 + 3] = 255;
  }
  const out = [trim({ x: X0, y: Y0, w, h, rgba })];
  if (shades.length) {
    X0 = Y0 = 1e9; X1 = Y1 = -1e9;
    for (const s of shades) { X0 = Math.min(X0, Math.floor(s.x0 * K)); Y0 = Math.min(Y0, Math.floor(s.y0 * K)); X1 = Math.max(X1, Math.ceil(s.x1 * K)); Y1 = Math.max(Y1, Math.ceil(s.y1 * K)); }
    const sw = X1 - X0, sh = Y1 - Y0, dark = new Uint8ClampedArray(sw * sh * 4);
    for (let j = 0; j < sh; j++) for (let i = 0; i < sw; i++) {
      const x = (X0 + i + 0.5) / K, y = (Y0 + j + 0.5) / K;
      let v = 1;
      for (const s of shades) if (x >= s.x0 && x < s.x1 && y >= s.y0 && y < s.y1) v = Math.min(v, s.f(x, y));
      const q = (j * sw + i) * 4;
      dark[q] = 7; dark[q + 1] = 9; dark[q + 2] = 26; dark[q + 3] = Math.floor((1 - v) * 1.25 * 6 + bayer(X0 + i, Y0 + j)) / 6 * 255;
    }
    out.push(trim({ x: X0, y: Y0, w: sw, h: sh, rgba: dark }));
  }
  layers = []; lights = []; shades = [];
  return out;
}
function trim(s) {
  let a = s.w, b = s.h, c = -1, d = -1;
  for (let j = 0; j < s.h; j++) for (let i = 0; i < s.w; i++) if (s.rgba[(j * s.w + i) * 4 + 3]) { if (i < a) a = i; if (i > c) c = i; if (j < b) b = j; if (j > d) d = j; }
  if (c < 0) return { x: 0, y: 0, w: 1, h: 1, rgba: new Uint8ClampedArray(4) };
  const w = c - a + 1, h = d - b + 1, rgba = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) rgba.set(s.rgba.subarray(((j + b) * s.w + a) * 4, ((j + b) * s.w + a + w) * 4), j * w * 4);
  return { x: s.x + a, y: s.y + b, w, h, rgba };
}

// ------------------------------------------------------------ Scenery
function pine(s, seed) {
  blob(1, 0.5, 13 * s, 4 * s, 0.55);
  flat(0, -19 * s, -52 * s - 2, 19 * s, 1, (px, py) => {
    const i = px / s, q = py / s;
    for (let t = 5; t >= 0; t--) {                       // six drooping tiers, top one in front
      const j = q + 7 + (t + 1) * 6.7 + 6.2, h = 14.6 - t * 0.5, w = 15.2 - t * 2.15;
      if (j < 0 || j > h + 2) continue;
      const u = Math.abs(i), e = w * Math.pow(clamp(j / h), 0.92);
      const jag = (noise(i * 1.15 + seed, t * 7.7) - 0.5) * 3.4 + (noise(i * 2.6 + seed, t * 3) - 0.5) * 1.6;
      const hem = h - 3.4 + jag + 3.4 * Math.sqrt(Math.max(0, 1 - (u / w) ** 2));
      if (u >= e + (noise(j * 1.1 + t * 9, i > 0 ? 3 + seed : 8 + seed) - 0.5) * 2 || j >= hem) continue;
      const needles = noise(i * 1.5 - (i / w) * j * 0.35 + t * 31 + seed, j * 0.42 + t * 5);
      const open = t < 5 ? smooth(8.4, 12.2, j + (noise(i * 1.2 + seed, (t + 1) * 7.7) - 0.5) * 2) : 1;
      let v = 0.5 - (i / w) * 0.3 + (needles - 0.5) * 0.5 - (1 - open) * 0.22 + t * 0.035 + smooth(hem - 3, hem - 0.6, j) * 0.17 * (i < w * 0.35);
      if (j > hem - 0.7) v -= 0.3;
      return [pick(PINE, v), 0, 1, (i / w) * 0.9];
    }
    if (Math.abs(i) < 1.7 + smooth(-3, 0, q) * 0.9 && q > -9) return [pick(WOOD, 0.55 - i * 0.24), 0, 1, i / 2];
  }, { cast: 1 });
}
function deadTree(seed, bark = BARK) {
  let n = seed; const rnd = () => hash(n++, seed);
  const seg = [];
  const branch = (x, y, a, l, w) => {
    if (l < 3) return;
    const b = a + (rnd() - 0.5) * 0.3, mx = x + Math.cos(a) * l * 0.5, my = y + Math.sin(a) * l * 0.5, qx = mx + Math.cos(b) * l * 0.5, qy = my + Math.sin(b) * l * 0.5;
    seg.push([x, y, mx, my, w, w * 0.82], [mx, my, qx, qy, w * 0.82, w * 0.6]);
    branch(qx, qy, a - 0.35 - rnd() * 0.4, l * 0.7, w * 0.6); branch(qx, qy, a + 0.35 + rnd() * 0.45, l * 0.64, w * 0.56);
  };
  branch(0, 0, -1.6, 15, 2.3); blob(0, 0, 8, 2.6);
  flat(0, -32, -46, 32, 1, (x, y) => {
    for (const [a, b, c, d, w, w2] of seg) {
      const t = clamp(((x - a) * (c - a) + (y - b) * (d - b)) / ((c - a) ** 2 + (d - b) ** 2)), ex = x - a - (c - a) * t, ey = y - b - (d - b) * t, r = Math.max(0.42, w + (w2 - w) * t);
      if (ex * ex + ey * ey < r * r) return [pick(bark, 0.55 - ((ex * 0.8 + ey * 0.4) / r) * 0.4 + (noise(x * 2, y * 0.6) - 0.5) * 0.3), 0, 1, ex / r];
    }
  }, { outline: 0, cast: 1 });
}
function cactus(v) {
  const skin = (cx) => (x, y, z) => [pick(CACTUS, 0.6 - (Math.abs(((Math.atan2(y, x - cx) + 9) % 0.7) - 0.35) < 0.1 ? 0.28 : 0) + (noise(x * 2, z * 2) - 0.5) * 0.2), 0];
  const p = [[limb([0, 0, 0], [0, 0, 24], 3.1, 2.7), skin(0)], [limb([0, 0, 9], [-7, 0, 10], 1.9), skin(-7)], [limb([-7, 0, 10], [-7.4, 0, 18], 1.9, 1.7), skin(-7)]];
  if (v) p.push([limb([0, 0, 12], [6.6, 0, 13.5], 1.8), skin(7)], [limb([6.6, 0, 13.5], [7, 0, 22], 1.8, 1.5), skin(7)]);
  solid(0, 0, v ? 0.35 : -0.5, 11, 28, p);
}
function boulder(seed, r, moss, k = 1) {
  const p = [];
  for (let i = 0; i < 4; i++) {
    const a = hash(seed, i) * 6.28, d = i ? 4.5 * k : 0, s = (i ? 0.62 : 1) * k, w = 7.4 * s, h = (8.5 + hash(seed, i + 9) * 3.5) * s;
    const X = Math.cos(a) * d, Y = Math.sin(a) * d, f = blobby(X, Y, h * 0.32, w, w * 0.9, h);
    p.push([(x, y, z) => Math.max(f(x, y, z), (x - X) * 0.6 + (z - h) * 0.8, -(x - X) * 0.75 + (z - h * 0.9) * 0.66) * 0.85 + (noise(x * 0.9 + seed, (y + z) * 0.9) - 0.5) * 0.5, rock(0.56, r, moss)]);
  }
  solid(0, 0, 0.4, 13 * k, 13 * k, p);
}
function bones() {
  const bone = () => [[222, 212, 192], 0], p = [[limb([-9, 0, 0.6], [9, 1, 0.8], 0.9), bone]];
  for (let i = -2; i <= 2; i++) for (const s of [-1, 1]) {
    p.push([limb([i * 3.4, 0, 1], [i * 3.4, s * 4.4, 6.5 - Math.abs(i)], 0.65), bone], [limb([i * 3.4, s * 4.4, 6.5 - Math.abs(i)], [i * 3.4, s * 1.8, 9.4 - Math.abs(i)], 0.6, 0.35), bone]);
  }
  p.push([blobby(12.5, 1, 2.6, 3.4, 2.8, 2.6), (x, y, z) => [y > 1.6 && Math.hypot(x - 12.6, z - 3) < 1 ? [38, 26, 40] : [226, 216, 196], 0]]);
  solid(0, 0, 0.35, 17, 11, p);
}
function crystal(c, glow) {
  const p = [];
  for (const [x, y, h, lx, ly] of [[0, 0, 19, 0.12, 0], [-5, 1.5, 12, -0.3, 0.1], [4.6, 2, 10, 0.34, 0.1], [1.5, 4.6, 7, 0.1, 0.3]]) p.push([(X, Y, Z) => {
    const u = X - x - Z * lx, v = Y - y - Z * ly, r = Math.max(Math.abs(u), Math.abs(u) * 0.5 + Math.abs(v) * 0.87);
    return Math.max(r - 2.5, r * 0.85 + (Z - h) * 0.5, -Z) * 0.8;
  }, (X, Y, Z, nx) => [pick(c, 0.36 + Z / 30 - nx * 0.22), 0.62]]);
  solid(0, 0, 0.3, 12, 20, p, { shadow: 0.3 }); light(0, 4, 26, glow, 0.6, 6);
}
function fence(vertical, len) {
  const hl = len / 2, at = vertical ? (x, y) => [y, x] : (x, y) => [x, y];
  const bars = (x, y, z) => {
    const [u, v] = at(x, y), gap = len / Math.round(len / 4.4), b = ((u + hl + gap * 100) % gap) - gap / 2;
    const bar = Math.max(Math.hypot(b, v) - 0.52, z - 11), tip = (Math.abs(b) + Math.abs(v) + Math.abs(z - 12) * 0.6 - 1.25) * 0.6, rail = Math.min(Math.hypot(v, z - 9), Math.hypot(v, z - 2.5)) - 0.5;
    return Math.max(Math.min(bar, tip, rail), Math.abs(u) - hl) * 0.9;
  };
  const post = (x, y, z) => { const [u, v] = at(x, y), b = Math.abs(u) - hl; return Math.min(Math.max(Math.abs(b) - 1.25, Math.abs(v) - 1.25, z - 14.5), Math.hypot(b, v, z - 15.8) - 1.5) * 0.9; };
  solid(0, 0, 0, vertical ? hl + 3 : 4, 18, [[bars, (x, y, z) => [pick(IRON, z > 11 ? 0.95 : 0.62), 0]], [post, () => [pick(IRON, 0.82), 0]]], { rx: vertical ? 4 : hl + 3, thin: 1 });
}
function gatePost() {
  const blocks = masonry(STONE, 0.66);
  solid(0, 0, 0, 7, 31, [[box(0, 0, 11, 3.3, 3.3, 11), (x, y, z) => [blocks(x + y, z), 0]], [box(0, 0, 23, 4.3, 4.3, 1), rock(0.85)], [box(0, 0, 1, 4.2, 4.2, 1), rock(0.7)], [blobby(0, 0, 26.6, 2.7, 2.7, 2.7), rock(0.8)]]);
}
function lantern() {
  solid(0, 0, 0.5, 10, 27, [
    [box(0, 0, 12, 0.95, 0.95, 12), timber(TRIM, 0.45, 'z')], [box(3.2, 0, 23, 4.6, 0.7, 0.7), timber(TRIM, 0.5)], [limb([0.5, 0, 18], [4, 0, 22.5], 0.5), timber(TRIM, 0.35)],
    [box(6.4, 0, 17.2, 2.1, 2.1, 2.7), (x, y, z, nx) => { const u = Math.abs(nx) > 0.7 ? y : x - 6.4; return [Math.abs(u) < 0.9 && z < 18.3 && z > 15.4 ? [255, 251, 224] : [255, 206, 112], 1]; }],
    [cone(6.4, 0, 19.9, 22.3, 3, 0.5), timber(WOOD, 0.3)], [box(6.4, 0, 14.2, 2.4, 2.4, 0.45), timber(WOOD, 0.3)], [box(0, 0, 0.8, 1.9, 1.9, 0.8), rock(0.5)],
  ], { rx: 11 });
  light(5.6, -1, 54, [1, 0.62, 0.25], 0.85, 17);
}
function grave(kind, seed) {
  const tilt = (hash(seed, 3) - 0.5) * 0.14, stone = rock(0.68, STONE, 1);
  const m = (x, y, z, nx, ny) => {
    const u = x - z * tilt;
    if (ny > 0.7 && ((kind === 0 && [[8.6, 2.4], [6.4, 2], [4.4, 2.4]].some(([h, w]) => Math.abs(z - h) < 0.4 && Math.abs(u) < w)) || (kind === 2 && (Math.abs(z - 7) < 0.4 || Math.abs(z - 5) < 0.4) && Math.abs(u) < 1.3))) return [STONE[1], 0];
    return stone(x + seed * 5, y, z);
  };
  const p = kind === 0 ? [[(x, y, z) => { const u = x - z * tilt; return Math.max(Math.min(Math.max(Math.abs(u) - 4.3, z - 8.5, -z), Math.hypot(u, z - 8.5) - 4.3), Math.abs(y) - 1.5) * 0.95; }, m], [box(0, 0, 0.8, 5.3, 2.5, 0.9), m]]
    : kind === 1 ? [[(x, y, z) => { const u = x - z * tilt; return Math.max(Math.min(Math.max(Math.abs(u) - 1.25, z - 15), Math.max(Math.abs(u) - 4.3, Math.abs(z - 10) - 1.3)), Math.abs(y) - 1.25) * 0.95; }, m], [box(0, 0, 1, 3.3, 2.5, 1.1), m]]
      : [[(x, y, z) => { const a = Math.max(Math.abs(x), Math.abs(y)); return Math.max((a - 2.9 + z * 0.1) * 0.97, (a + (z - 15.5) * 0.75) * 0.75); }, m], [box(0, 0, 1.3, 4, 4, 1.4), m]];
  p.push([blobby(0, 7.5, -0.6, 4.6, 6.5, 2.1), (x, y) => [pick(EARTH, 0.75 + (noise(x * 1.2, y * 1.2) - 0.5) * 0.6), 0]]);
  solid(0, -1, 0.42 + (hash(seed, 7) - 0.5) * 0.35, 14, 17, p, { rx: 12 });
}
// Catacomb crypt with a glowing purple door
function crypt() {
  const hw = 20, hd = 15, h = 25, slope = 0.52, c1 = Math.sqrt(1 + slope * slope);
  const door = ramp('#2c1450', '#5a2f94', '#9a50e0', '#cf8aff', '#f3dcff');
  const wall = masonry(OBSIDIAN, 0.6), S = ramp('#3a2e54', '#54446f', '#73608f', '#947fae', '#b7a3cb', '#dccbe8');
  const p = [
    [box(0, 2.5, 1, hw + 4, hd + 7.5, 1), rock(0.72, S)], [box(0, 2, 2.6, hw + 2.5, hd + 5.5, 0.8), rock(0.8, S)],
    [box(0, -1, h / 2 + 2, hw, hd - 1, h / 2), (x, y, z, nx, ny) => {
      if (ny <= 0.7) return [wall(y, z), 0];
      const a = Math.abs(x), t = z - 3, arch = (m) => a < m && t < 11 + Math.sqrt(Math.max(0, m * m - x * x));
      if (!arch(7.2)) return [wall(x, z), 0];
      if (!arch(5.9)) return [pick(S, 0.92), 0];
      if (a < 0.4) return [door[0], 0.5];
      const bar = a > 1 && a < 5.2 && Math.abs(((a - 1) % 1.4) - 0.7) < 0.24;
      return [pick(door, bar ? 0.25 : 0.62 + (6 - Math.abs(t - 7)) * 0.03), bar ? 0.6 : 1];
    }],
    [box(0, 1.5, h + 2.9, hw + 2.5, hd + 4, 1.3), rock(0.85, S)],
    [(x, y, z) => Math.max((z - h - 4 - (hw + 3.2 - Math.abs(x)) * slope) / c1, Math.abs(y - 1.5) - hd - 4.5, h + 4 - z), (x, y, z, nx, ny) => {
      if (ny > 0.7) {
        if (h + 4 + (hw + 3.2 - Math.abs(x)) * slope - z < 1.7) return [pick(S, 0.95), 0];
        const r = Math.hypot(x, z - h - 8.2);
        return r < 1.6 ? [door[3], 1] : r < 2.5 ? [door[1], 0.4] : [pick(S, 0.45), 0];
      }
      const row = Math.floor(Math.abs(x) / 3.2), f = (y + row * 2.5 + 60) % 5;
      return [pick(CRYPT, 0.66 + (hash(row, Math.floor((y + row * 2.5 + 60) / 5)) - 0.5) * 0.2 - (Math.abs(x) % 3.2 < 0.5 || f < 0.5 ? 0.24 : 0)), 0];
    }],
  ];
  for (const q of [-17, -9.5, 9.5, 17]) p.push([cone(q, hd + 3.3, 3.4, h + 1.6, 2.05, 1.8), (x, y) => [pick(S, 0.82 - (Math.abs(((Math.atan2(y - hd - 3.3, x - q) + 9) % 0.7) - 0.35) < 0.1 ? 0.16 : 0)), 0]], [box(q, hd + 3.3, h + 0.9, 2.7, 2.7, 0.8), rock(0.9, S)], [box(q, hd + 3.3, 4, 2.6, 2.6, 0.7), rock(0.85, S)]);
  solid(0, 0, 0.46, hw + hd * 0.6 + 8, h + 17, p);
  light(Math.sin(0.46) * (hd + 8), Math.cos(0.46) * FY * (hd + 8), 52, [0.66, 0.35, 1], 1, 12);
}
function chest(open) {
  const wood = ramp('#4a2822', '#74412c', '#a5653a', '#c98448', '#e4aa68'), hw = 9, hd = 5.6, h = 6.4, gold = (v) => () => [pick(GOLD, v), 0.5];
  const planks = (x, y, z, nx, ny, nz) => [pick(wood, 0.6 + (noise((Math.abs(nx) > 0.7 ? y : x) * 0.35, (z + y) * 1.7) - 0.5) * 0.4 - (Math.abs((z + (nz > 0.3 ? y : 0) + 20) % 2.3) < 0.4 ? 0.28 : 0)), 0];
  const p = [];
  if (open) {
    const dark = () => [[40, 24, 30], 0];
    p.push([box(0, 0, h / 2, hw, hd, h / 2), (x, y, z, nx, ny, nz) => (nz > 0.7 && Math.abs(x) < hw - 1 && Math.abs(y) < hd - 1 ? dark() : planks(x, y, z, nx, ny, nz))], [box(0, -hd - 0.8, h + 4, hw, 0.9, 4.6), (x, y, z, nx, ny, nz) => (ny > 0.7 && Math.abs(x) < hw - 1 ? dark() : planks(x, y, z, nx, ny, nz))]);
    for (const q of [-3.6, 3.6]) p.push([box(q, 0.2, h / 2, 0.85, hd + 0.35, h / 2 - 0.2), gold(0.3)]);
  } else {
    const lid = (r, w, cx = 0) => (x, y, z) => Math.max(Math.hypot(y, (z - h) * 1.12) - r, h - z, Math.abs(x - cx) - w) * 0.88;
    p.push([box(0, 0, h / 2, hw, hd, h / 2), planks], [lid(hd + 0.1, hw), planks], [box(0, 0, h, hw + 0.35, hd + 0.4, 0.65), gold(0.62)], [box(0, 0, 0.6, hw + 0.3, hd + 0.35, 0.7), gold(0.4)]);
    for (const q of [-hw + 0.7, -3.6, 3.6, hw - 0.7]) p.push([box(q, 0, h / 2, 0.85, hd + 0.35, h / 2), gold(0.6)], [lid(hd + 0.55, 0.85, q), gold(0.7)]);
    p.push([box(0, hd + 0.5, h - 0.2, 1.7, 0.7, 2), (x, y, z) => (Math.hypot(x, z - h + 0.2) < 0.85 ? [[77, 255, 164], 1] : [pick(GOLD, 0.95), 0.3])]);
    light(6, 7, 30, [1, 0.8, 0.35], 0.7, 9);
  }
  solid(0, 0, 0.55, 15, 15, p);
}
// Several tongues around a round base, so a flame has a front and a back
const TONGUES = [[-3.2, -3.5, 15, 3, 1, 0.26], [3.2, -3.3, 16.5, 3, 4, 0.24], [0, -2.2, 24, 4.2, 2.2, 0.12], [-4.7, 0.6, 12.5, 2.9, 0.4, 0.08], [4.7, 0.8, 13.5, 2.9, 3.5, 0.1], [-1.9, 2.6, 17, 3.5, 5, 0], [2.4, 3.2, 12, 3, 1.3, 0]];
function flames(z0, s, colours, frame) {
  const ph = frame / 6 * Math.PI * 2;
  for (const [ox, oy, h0, w0, p0, dim] of TONGUES) {
    const ht = h0 * s * (1 + 0.13 * Math.sin(ph + p0 * 2)), wd = w0 * s, bx = ox * s, by = oy * s * FY, foot = by - z0 * FZ;
    flat(by, bx - wd * 1.7, foot - ht - 2, bx + wd * 1.7, foot + 3, (x, y) => {
      const t = (foot - y) / ht, T = Math.max(0, t);
      if (t < -0.12 || t > 1) return;
      const w = wd * (t < 0 ? Math.sqrt(Math.max(0, 1 - (t / 0.12) ** 2)) * 0.74 : (0.74 + Math.sin(Math.min(1, T * 2.1) * 1.57) * 0.26) * Math.pow(1 - T, 0.72) * (1 + 0.12 * Math.sin(T * 9 + p0 - ph)));
      const a = Math.abs(x - bx - Math.sin(T * 3.6 + p0 - ph) * wd * 0.36 * T) / (w || 0.01);
      if (a > 1) return;
      return [pick(colours, clamp((1 - Math.hypot(a * 0.95, Math.max(0, t - 0.16) * 1.25)) * 1.15 + 0.08 - dim)), 1];
    }, { outline: 0 });
  }
}
function brazier(frame) {
  const bowl = blobby(0, 0, 17.5, 10.5, 10.5, 8), hollow = blobby(0, 0, 18.3, 9, 9, 6.6);
  solid(0, 0, 0.4, 15, 21, [
    [cone(0, 0, 0, 2, 8.5, 8), rock(0.7)], [cone(0, 0, 2, 3.6, 6.2, 5.6), rock(0.8)], [cone(0, 0, 3.6, 10, 3.6, 3), rock(0.66)], [cone(0, 0, 9.2, 10.6, 4.6), rock(0.85)],
    [(x, y, z) => Math.max(bowl(x, y, z), -hollow(x, y, z), z - 17.5) * 0.8, (x, y, z, nx, ny) => {
      if (Math.hypot(x, y) < 8.9 && z < 17.3 && x * nx + y * ny < 0) return [pick(FIRE_GREEN, 0.25 + (noise(x * 1.2, y * 1.2) - 0.3) * 0.7), 0.85];
      return [pick(STONE, (z > 16.8 ? 0.95 : 0.62) - (Math.abs(z - 14) < 0.45 ? 0.2 : 0) + (noise(x, y + z) - 0.5) * 0.25), 0];
    }],
    [cone(0, 0, 12, 14.6, 7.5, 8), (x, y) => [pick(FIRE_GREEN, 0.3 + (noise(x * 1.3, y * 1.3) - 0.4) * 0.9), 0.95]],
  ], { shadow: 0.12 });
  flames(14.5, 1, FIRE_GREEN, frame); light(0, 1, 92, [0.25, 1, 0.6], 1, 24);
}
function campfire(frame) {
  const p = [];
  for (let i = 0; i < 10; i++) { const a = i / 10 * 6.283 + 0.2, q = 1 + (hash(i, 7) - 0.5) * 0.4; p.push([blobby(Math.cos(a) * 8.4, Math.sin(a) * 8.4, 1, 2.4 * q, 2.3 * q, 2 * q), rock(0.6 + (hash(i, 2) - 0.5) * 0.3)]); }
  for (let i = 0; i < 5; i++) { const a = i / 5 * 6.283 + 0.5; p.push([limb([Math.cos(a) * 6.6, Math.sin(a) * 6.6, 0.9], [-Math.cos(a) * 0.8, -Math.sin(a) * 0.8, 8], 1.15), (x, y, z) => (z > 4.5 ? [[255, 150, 60], 0.75] : [pick(WOOD, 0.7 + (noise(x * 2, z) - 0.5) * 0.4), 0.1])]); }
  p.push([cone(0, 0, 0, 0.6, 7), (x, y) => [pick(FIRE_ORANGE, 0.12 + (noise(x * 1.1, y * 1.1) - 0.35) * 0.8), 0.9]]);
  solid(0, 0, 0, 12, 11, p, { shadow: 0.15 });
  flames(2, 0.82, FIRE_ORANGE, frame); light(0, 2, 62, [1, 0.45, 0.12], 1.15, 12);
}
// ---- Frontier clutter
const barrel = (X, Y, s) => [(x, y, z) => { const t = (z - 4.5 * s) / (4.5 * s); return Math.max(Math.hypot(x - X, y - Y) - (3.3 - 0.8 * t * t) * s, Math.abs(z - 4.5 * s) - 4.5 * s) * 0.85; },
  (x, y, z, nx, ny, nz) => (nz > 0.7 ? [pick(WOOD, 0.45 + (noise(x, y * 0.3) - 0.5) * 0.3), 0] : [Math.abs(Math.abs(z / s - 4.5) - 2.6) < 0.45 ? pick(IRON, 0.55) : pick(WOOD, 0.78 - ((Math.atan2(y - Y, x - X) + 9) % 0.62 < 0.1 ? 0.35 : 0)), 0])];
const crate = (X, Y, Z, r) => [box(X, Y, Z + r, r, r, r), (x, y, z, nx, ny, nz) => {
  const a = Math.abs(nx) > 0.6 ? y - Y : x - X, b = nz > 0.6 ? y - Y : z - Z - r;
  return [pick(WOOD, Math.max(Math.abs(a), Math.abs(b)) > r * 0.76 ? 0.95 : Math.abs(a - b) < 0.7 ? 0.85 : 0.55), 0];
}];
const supplies = () => { solid(0, 0, 0.45, 15, 14, [crate(-4, -2, 0, 4.2), crate(-4.4, -2.2, 8.4, 2.8), barrel(4.6, -2.4, 1), barrel(7.4, 4, 0.85), barrel(0.6, 5, 0.85)]); light(6, 13, 50, [1, 0.62, 0.28], 1.25, 18); };
function wagon() {
  const wheel = (X, Y, r) => [(x, y, z) => {
    const d = Math.hypot(x - X, z - r), a = ((Math.atan2(z - r, x - X) + 9.42) % 0.785) - 0.39;
    return Math.max(Math.min(Math.abs(d - r + 0.7) - 0.7, d - 1.3, Math.max(Math.abs(a * d) - 0.38, d - r + 0.5)), Math.abs(y - Y) - 0.6) * 0.8;
  }, timber(WOOD, 0.62)];
  const hoop = (r) => (x, y, z) => Math.max(Math.hypot(y * 1.02, (z - 12.5) * 0.92) - r, 12 - z, Math.abs(x) - 14.5);
  const cloth = ramp('#7a6a62', '#a89482', '#cdb99c', '#e8d8b8', '#fff2d4'), shell = hoop(8.4), inner = hoop(7.7);
  solid(0, 0, 0.42, 23, 25, [
    [box(0, 0, 8.6, 15, 6.6, 2.6), (x, y, z) => [pick(TRIM, 0.42 + (noise(x * 0.4, z * 2.2) - 0.5) * 0.4 - (Math.abs(z - 8.6) < 0.3 ? 0.25 : 0)), 0]],
    [(x, y, z) => Math.max(shell(x, y, z), -Math.max(inner(x, y, z), -14 - x)) * 0.85, (x, y, z) => [pick(cloth, 0.66 + (noise(x * 0.5, y + z) - 0.5) * 0.24 - (Math.abs(((x + 29) % 7.2) - 3.6) < 0.45 ? 0.24 : 0)), 0]],
    wheel(-9.5, 7.8, 5.6), wheel(9.5, 7.8, 5), wheel(-9.5, -7.8, 5.6), wheel(9.5, -7.8, 5), [limb([15, 0, 5], [22, 1, 1.2], 0.8), timber(WOOD, 0.6)],
  ]);
  light(8, 20, 60, [1, 0.62, 0.28], 0.95, 20);
}
const signpost = () => solid(0, 0, 0.12, 24, 28, [
  [box(-17, 0, 12, 1.2, 1.2, 12), timber(TRIM, 0.45, 'z')], [box(17, 0, 12, 1.2, 1.2, 12), timber(TRIM, 0.45, 'z')], [box(0, 0, 24, 19.5, 1.5, 0.9), timber(TRIM, 0.7)],
  [box(0, 0.6, 17.2, 15.6, 0.8, 4.4), (x, y, z) => (Math.abs(x) > 14.7 || Math.abs(z - 17.2) > 3.6 ? [pick(TRIM, 0.72), 0.2] : [pick(WOOD, 0.12 + (noise(x * 0.3, z * 2) - 0.5) * 0.3), 0.2])],
  [box(-10, 0, 22.6, 0.3, 0.3, 1.2), timber(IRON, 0.4)], [box(10, 0, 22.6, 0.3, 0.3, 1.2), timber(IRON, 0.4)],
]);
function mineEntrance() {
  const mound = blobby(0, -9, -2, 31, 21, 28), mouth = (x, y, z) => Math.max(Math.abs(x) - 7.2, z - 15, -y - 8);
  solid(0, 0, 0.2, 36, 32, [
    [(x, y, z) => Math.max(mound(x, y, z) + (noise(x * 0.22 + 5, (y + z) * 0.22) - 0.5) * 6 + (noise(x * 0.8, (y + z) * 0.8) - 0.5) * 1.1, -mouth(x, y, z)) * 0.6, (x, y, z) => (Math.abs(x) < 7.3 && z < 15.1 ? [[14, 10, 24], 0] : rock(0.5, ramp('#3a3444', '#4e4654', '#665c66', '#83767a', '#a39490'), 1)(x, y, z))],
    [box(-8.4, 11.2, 8.4, 1.5, 1.5, 8.4), timber(TRIM, 0.5, 'z')], [box(8.4, 11.2, 8.4, 1.5, 1.5, 8.4), timber(TRIM, 0.5, 'z')], [box(0, 11.2, 18, 11.8, 1.9, 1.5), timber(TRIM, 0.7)],
    [box(8.4, 13.8, 12.4, 1.2, 1.2, 1.7), () => [[255, 224, 140], 1]],
  ]);
  light(10, 14, 48, [1, 0.62, 0.25], 0.9, 13);
}
const mineCart = () => {
  const ore = ramp('#1d5a9a', '#2f8fdc', '#6fd0ff', '#d2f6ff');
  solid(0, 0, 0.35, 14, 14, [
    [(x, y, z) => Math.max(Math.abs(x) - 7 - (z - 6) * 0.22, Math.abs(y) - 4.6 - (z - 6) * 0.16, Math.abs(z - 6.6) - 4) * 0.9, (x, y, z) => [pick(IRON, 0.45 + (noise(x, z) - 0.5) * 0.3 + (z > 9.6 ? 0.3 : 0) - (Math.abs(Math.abs(x) - 5) < 0.4 ? 0.2 : 0)), 0]],
    ...[[-4, 0], [0.5, -1], [4.4, 0.6], [-1.4, 2]].map(([x, y], i) => [blobby(x, y, 11, 2.7, 2.4, 2.1), () => [pick(ore, 0.4 + i * 0.16), 0.75]]),
    ...[[-4.4, 4.8], [4.4, 4.8]].map(([X, Y]) => [(x, y, z) => Math.max(Math.hypot(x - X, z - 2.2) - 2.2, Math.abs(y - Y) - 0.6), () => [pick(IRON, 0.25), 0]]),
  ]);
  light(0, 6, 24, [0.4, 0.75, 1], 0.6, 12);
};
function ruinWall(w, h, seed) {
  const wall = masonry(ramp('#4a4258', '#62586e', '#7d7286', '#9b909e', '#bcb1b8'), 0.55), top = (x) => h * (0.55 + 0.6 * noise(x * 0.16 + seed, seed)) - Math.floor(noise(x * 0.5, seed) * 3) * 1.4;
  solid(0, 0, 0.3 + (seed % 3) * 0.12, w / 2 + 6, h + 6, [
    [(x, y, z) => Math.max(Math.abs(x) - w / 2, Math.abs(y) - 2.2, z - top(x)) * 0.6, (x, y, z, nx, ny, nz) => [nz > 0.6 ? pick(STONE, 0.6) : wall(x + y, z), 0]],
    [box(w * 0.2, 6, 1.4, 2.4, 1.8, 1.4), rock(0.5, STONE, 1)], [box(-w * 0.3, 5, 1, 1.7, 1.6, 1), rock(0.45, STONE, 1)],
  ]);
}
const pillar = (h, broken) => solid(0, 0, 0.3, 9, h + 6, [
  [box(0, 0, 1.4, 5.2, 5.2, 1.4), rock(0.6)], [cone(0, 0, 2.8, 4.4, 4.6, 4), rock(0.75)],
  [(x, y, z) => Math.max(Math.hypot(x, y) - 3.4 + z * 0.012, z - h - (broken ? (noise(x * 0.5 + 3, y * 0.5) - 0.5) * 7 : 0)) * (broken ? 0.65 : 1), (x, y, z) => [pick(STONE, 0.66 - (Math.abs(((Math.atan2(y, x) + 9) % 0.6) - 0.3) < 0.09 ? 0.2 : 0) + (noise(x, z * 0.5) - 0.5) * 0.2), 0]],
  ...(broken ? [] : [[box(0, 0, h + 1, 5, 5, 1.2), rock(0.85)]]),
]);
function citadelPillar(frame) {
  solid(0, 0, 0.5, 9, 36, [
    [box(0, 0, 2, 6, 6, 2), rock(0.45, OBSIDIAN)],
    [(x, y, z) => Math.max(Math.abs(x) - 4 + z * 0.05, Math.abs(y) - 4 + z * 0.05, z - 28) * 0.95, (x, y, z, nx, ny) => { const u = Math.abs(nx) > 0.6 ? y : x, r = Math.abs(u) < 0.5 || Math.abs(Math.abs(u) + Math.abs(z - 16) * 0.5 - 2) < 0.4; return z > 8 && z < 24 && r ? [[255, 74, 98], 0.95] : [pick(OBSIDIAN, 0.5 + (noise(u, z * 0.6) - 0.5) * 0.4), 0]; }],
    [cone(0, 0, 28, 31, 3.4, 5.6), (x, y, z, nx, ny, nz) => (nz > 0.7 ? [pick(FIRE_RED, 0.5), 1] : [pick(GOLD, 0.35), 0.2])],
  ], { rx: 10 });
  flames(30, 0.6, FIRE_RED, frame); light(0, 5, 60, [1, 0.25, 0.25], 0.9, 24);
}
const trapDevice = () => {
  solid(0, 0, 0.4, 9, 7, [[cone(0, 0, 0, 1.8, 7, 6.4), rock(0.5, IRON)], [cone(0, 0, 1.8, 3.4, 3.6, 3), () => [[255, 212, 90], 1]], ...[0, 1, 2, 3].map((i) => { const a = i * 1.57 + 0.6; return [limb([Math.cos(a) * 6, Math.sin(a) * 6, 1.5], [Math.cos(a) * 4.6, Math.sin(a) * 4.6, 6], 0.7, 0.4), rock(0.85, IRON)]; })]);
  light(0, 3, 26, [1, 0.85, 0.35], 0.9, 6);
};

// ------------------------------------------------------------ Ghosts
const GHOSTS = [
  { r: 7, face: 0, c: ramp('#1d6f9a', '#3fb8d8', '#8df0ff', '#e6ffff') },
  { r: 10, face: 1, c: ramp('#1f3f9e', '#2f74dc', '#5cabff', '#c6e6ff') },
  { r: 14, face: 2, c: ramp('#0c6b52', '#1fb574', '#4dffa4', '#d2ffe2') },
  { r: 17, face: 3, c: ramp('#9a5418', '#e09a2c', '#ffcf5a', '#fff3bd') },
  { r: 22, face: 4, c: ramp('#7a1238', '#cf2a4a', '#ff5a6a', '#ffc2c0') },
  { r: 30, face: 5, c: ramp('#7a1238', '#cf2a4a', '#ff5a6a', '#ffc2c0') },
];
function ghost({ r, face, c }, frame) {
  const ph = frame / 4 * Math.PI * 2, boss = face === 5, ht = r * (boss ? 1.45 : 1.5), M = Math.ceil(r * (boss ? 2 : 1.85)), ink = [16, 16, 31], px1 = 1 / K, freq = face >= 3 ? 8.5 : 7;
  const body = (i, j) => {
    if (j < 0) return (i / r) ** 2 + (j / (r * 1.05)) ** 2 < 1;
    return Math.abs(i) < r * (1 + 0.16 * j / ht) + Math.sin(j / r * 3 - ph) * r * 0.02 && j < ht - r * 0.24 + Math.sin(i / r * freq + 0.6 + ph) * r * 0.17 + Math.sin(i * 1.9 + r) * r * 0.03;
  };
  const arm = (i, j) => {
    for (const s of [-1, 1]) {
      const ax = s * r, ay = r * 0.35, bx = s * r * 1.42, by = (face === 2 ? -r * 0.35 : r * 0.75) + Math.sin(ph + s) * r * 0.06;
      const t = clamp(((i - ax) * (bx - ax) + (j - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2));
      if (Math.hypot(i - ax - (bx - ax) * t, j - ay - (by - ay) * t) < r * (0.28 - 0.1 * t)) return true;
    }
    return false;
  };
  const hair = (i, j) => { if (face !== 2) return false; const a = Math.atan2(j, i), d = Math.hypot(i, j) / r; return j < r * 0.1 && d > 0.5 && d < 1.1 + 0.17 * Math.sqrt(Math.abs(Math.sin(a * 6))); };
  const cape = (i, j) => boss && j > -r * 0.55 && j < ht * 1.12 + Math.abs(((i + 400 + ph * 2) % 14) - 7) * 0.8 - 4 && Math.abs(i) < r * (1.05 + 0.5 * Math.min(1, (j + r * 0.55) / (r * 1.1)));
  const all = (i, j) => body(i, j) || arm(i, j) || hair(i, j);
  const round = (u, v, w, h, q) => Math.max(Math.abs(u) - w / 2 + q, 0) ** 2 + Math.max(Math.abs(v) - h / 2 + q, 0) ** 2 < q * q;
  flat(r, -M - 2, -M - 6, M + 2, M + 2, (i, j) => {
    const ex = r * 0.36, ey = -r * 0.18;
    if (boss) {                                            // the Emperor's crown
      const cw = r * 0.62, q = j + r * 1.02, pt = Math.abs((((i + cw) / (cw / 2)) % 1) - 0.5) * 2;
      if (Math.abs(i) < cw && q < 4 && q > -3 - pt * r * 0.3) {
        for (const g of [-0.6, 0, 0.6]) if (Math.hypot(i - g * cw, q - 0.6) < 1.7) return [Math.hypot(i - g * cw + 0.5, q) < 0.6 ? [255, 208, 214] : [255, 59, 92], 1];
        return [q > 3.4 || q < -2.2 - pt * r * 0.3 ? [107, 52, 16] : i < -cw * 0.3 ? [255, 233, 160] : i < cw * 0.4 ? [255, 207, 90] : [217, 138, 42], 1];
      }
    }
    if (face >= 3 && !body(i, j)) for (const s of [-1, 1]) for (let t = 0; t < 1; t += 0.03) {
      const X = s * (r * 0.5 + Math.sin(t * 2.1) * r * 0.62), Y = -r * 0.72 - t * r * (face === 3 ? 0.75 : 1), q = Math.max(0.5, r * 0.125 * (1 - t));
      if (Math.hypot(i - X, j - Y) < q) return [face === 3 ? (t > 0.7 ? [226, 192, 138] : (i - X) * s < 0 ? [138, 90, 48] : [104, 64, 38]) : t > 0.75 ? [255, 176, 160] : (i - X) * s < 0 ? [96, 32, 50] : [62, 20, 36], 1];
    }
    if (!all(i, j)) {
      if (!cape(i, j)) return;
      if (!cape(i - px1, j) || !cape(i + px1, j) || !cape(i, j + px1) || !cape(i, j - px1)) return [[232, 168, 60], 1];
      return [Math.sin(i * 0.55) > 0.3 ? [74, 16, 48] : [51, 9, 42], 1];
    }
    if (face < 2) {
      const w = Math.max(2, r * 0.27), h = Math.max(3.2, r * 0.43), m = Math.max(2, r * 0.2);
      for (const s of [-1, 1]) { const u = i - s * ex, v = j - ey - h * 0.32; if (round(u, v, w, h, w * 0.42)) return [u < -w * 0.02 && u > -w * 0.4 && v < -h * 0.14 && v > -h * 0.42 ? [255, 255, 255] : ink, 1]; }
      if (round(i, j - (ey + h + m * 0.75), m, face ? m * 0.6 : m, m * 0.3)) return [ink, 1];
    } else if (face === 2) {
      const w = r * 0.42;
      for (const s of [-1, 1]) { const q = i * s - ex + w / 2, top = ey - q * 0.45 + 1; if (q > 0 && q < w && j > top && j < top + r * 0.25) return [ink, 1]; }
      if (round(i, j - (ey + r * 0.76), r * 0.36, r * 0.66, r * 0.13)) return [ink, 1];
    } else {
      const w = r * 0.46, t = i / (r * 0.54);
      for (const s of [-1, 1]) { const q = i * s - ex + w / 2, top = ey - q * 0.4 + 1; if (q > 0 && q < w && j > top && j < top + 1 + r * 0.19 * Math.sin(q / w * 3.14)) return [[255, 251, 224], 1]; }
      if (Math.abs(t) < 1) {
        const top = ey + r * 0.42 + (1 - t * t) * r * 0.1, bot = ey + r * 0.42 + (1 - t * t) * r * 0.5, tooth = r * 0.2, p = ((i + 20 * tooth) % tooth) / tooth;
        if (j > top && j < bot) return [Math.abs(t) < 0.92 && j < top + (1 - Math.abs(p * 2 - 1)) * r * 0.21 ? [255, 247, 218] : ink, 1];
      }
    }
    if (!all(i - px1, j) || !all(i + px1, j) || !all(i, j - px1) || !all(i, j + px1)) return [c[0], 1];
    let v = 0.62 - (i / r) * 0.2 - (j / r) * 0.33 + (bayer(gx, gy) - 0.5) * 0.13;
    if (j > r * 0.3 && body(i, j)) v += Math.sin(i / r * freq + 0.6 + ph) * 0.16;
    if (!body(i, j)) v += 0.12;
    return [v > 0.86 ? c[3] : v > 0.5 ? c[2] : c[1], 1, !boss && j > ht * 0.62 ? 1 - (j - ht * 0.62) / (ht * 0.55) : 1];
  }, { outline: 0 });
}

// ------------------------------------------------------------ Ghost hunters
const HAT = ramp('#4a2c22', '#6e4530', '#8f6040', '#b8834f', '#d8a868'), SKIN = ramp('#8a4f3c', '#c98a64', '#efb98a', '#ffd6a8');
const PACK = ramp('#2c3454', '#465074', '#66739c', '#93a1c4', '#c4d0e4'), BOOT = ramp('#2a1a1e', '#472c28', '#6a4434', '#8e6248');
const tint = (c) => ({ coat: [scale(mix(c, [30, 30, 90], 0.35), 0.4), scale(mix(c, [30, 30, 90], 0.3), 0.56), scale(mix(c, [40, 40, 90], 0.18), 0.76), mix(c, [40, 40, 80], 0.08), mix(c, [255, 255, 255], 0.35)], trim: [scale(c, 0.62), scale(c, 0.86), mix(c, [255, 255, 255], 0.25), mix(c, [255, 255, 255], 0.75)] });
const ellipse = (x, y, a, b, rx, ry) => ((x - a) / rx) ** 2 + ((y - b) / ry) ** 2;
const capsule = (x, y, a, b, c, d, r) => { const t = clamp(((x - a) * (c - a) + (y - b) * (d - b)) / ((c - a) ** 2 + (d - b) ** 2)); return Math.hypot(x - a - (c - a) * t, y - b - (d - b) * t) < r; };
// frame 0 stands still, 1..4 are the walk cycle. The proton thrower is a separate sprite so it can aim freely.
function hunter({ coat, trim: ac }, right, frame) {
  const walk = frame ? (frame - 1) / 4 * Math.PI * 2 : 0, step = frame ? Math.sin(walk) : 0, bob = frame ? Math.abs(Math.cos(walk)) * 0.6 : 0;
  flat(0, -13, -26, 13, 1.6, (x, y) => {
    const u = right ? -x : x, tl = 0.8 - y, t = tl - bob, brim = 17.1 + 0.026 * u * u;
    if (Math.abs(u) < 7.4 && Math.abs(t - brim) < 0.95 * (1 - Math.pow(Math.abs(u) / 7.6, 4))) return [pick(HAT, t > brim ? 0.82 - x * 0.04 : 0.3), 0];
    if (t > 17 && t < 23 && Math.abs(u) < 3.5 - (t - 17) * 0.1 && t < 22.4 - 0.055 * u * u - 0.9 * Math.exp(-((u + 0.2) ** 2) * 1.3)) return t < 18.9 ? [[40, 24, 34], 0] : [pick(HAT, 0.62 - x * 0.13 + (t - 19) * 0.03), 0];
    if (t > 11.9 && t < 14.4 && Math.abs(u + 0.2) < 3.7 - Math.abs(t - 13) * 0.35) return [pick(ac, 0.62 - x * 0.09 - (Math.abs((t + u * 0.4) % 1.3) < 0.35 ? 0.24 : 0)), 0.15];
    if (u > 2.6 && u < 8.2 && Math.abs(t - (13 - (u - 2.6) * 0.16 + Math.sin(u * 1.1 + walk) * 0.6)) < 0.95 + (u - 2.6) * 0.08) return [pick(ac, 0.42 - Math.sin(u * 1.6 + walk) * 0.16), 0.1];
    if (t < 17.4 && ellipse(u, t, -0.4, 15, 3.15, 3) < 1) { for (const e of [-2.1, 0.5]) if (Math.abs(u - e) < 0.42 && t > 14.6 && t < 15.9) return [[26, 18, 34], 0]; return [pick(SKIN, 0.72 - (t - 14.4) * 0.2 - x * 0.07), 0]; }
    if (Math.abs(u) < 3.2 + Math.max(0, 11.8 - t) * 0.17 && t <= 12.4 && t > 2.6 + 0.5 * Math.sin(u * 2.1 + walk)) {
      if (t > 6.5 && t < 7.8) return Math.abs(u + 0.9) < 0.85 ? [[255, 214, 100], 0.15] : [[58, 34, 36], 0];
      let v = 0.56 - x * 0.1;
      if (Math.abs(u + 0.9) < 0.32) v -= 0.4;
      if (t < 6.5) v += Math.sin(u * 2.1 + walk) * 0.17 - (6.5 - t) * 0.025;
      return [pick(coat, v), 0];
    }
    if (u > 2.4 && u < 7.4 && t > 6 && t < 14.2) {
      if (u > 4.1 && u < 6.4 && ((t > 7.4 && t < 9.2) || (t > 10 && t < 11.8))) return [t % 2.6 > 1 ? ac[3] : ac[1], 1];
      return [pick(PACK, 0.62 - (u - 4.8) * 0.12 + (t > 13.4 ? 0.25 : 0) - (Math.abs(t - 9.6) < 0.25 ? 0.3 : 0)), 0];
    }
    if (u > 4 && u < 5.6 && t >= 14 && t < 15.6) return [pick(PACK, 0.75), 0];
    for (const [c, s] of [[-2, 1], [1.9, -1]]) {
      const o = c + step * s * 1.9, lift = frame ? Math.max(0, Math.cos(walk) * s) * 1.3 : 0, b = tl - lift;
      if (b < 4 && b > 1.8 && Math.abs(u - (c + o) / 2) < 1.35) return [pick(BOOT, 0.3), 0];
      if (b <= 1.8 && b >= 0 && u > o - 2.3 && u < o + 1.4) return [pick(BOOT, b > 1.1 ? 0.75 : 0.42), 0];
    }
  }, { lift: 0.62 });
}
function thrower({ coat, trim: ac }, dir) {
  const a = dir / 16 * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a), up = ca < 0 ? -1 : 1;
  flat(20, -14, -14, 14, 14, (x, y) => {
    const u = x * ca + y * sa, v = (-x * sa + y * ca) * up;
    if (u > 9.6 && u < 11 && Math.abs(v) < 1.3) return [ac[3], 1];
    if (u > 3.2 && u <= 9.6 && Math.abs(v) < (u > 8.2 ? 1.4 : 1.1)) return Math.abs(((u + 20) % 1.6) - 0.8) < 0.35 && u > 5.4 && u < 8.2 ? [ac[1], 0.8] : [pick(PACK, 0.6 - v * 0.24), 0];
    if (u > 5 && u < 7.2 && v < -1 && v > -2.1) return [pick(PACK, 0.9), 0];
    if (ellipse(u, v, 3.7, 0.5, 1.35, 1.35) < 1) return [pick(BOOT, 0.75), 0];
    if (capsule(u, v, -1.4, 0.2, 3.2, 0.5, 1.35)) return [pick(coat, 0.74 - y * 0.09 - x * 0.03), 0];
  }, { lift: 0.62 });
}

// ------------------------------------------------------------ Effects
function riftPortal(frame) {
  const c = ramp('#160a2c', '#2e1458', '#5a2f94', '#9450d8', '#cf8aff', '#f7e6ff'), rx = 46, ry = 33;
  flat(0, -rx - 6, -ry - 6, rx + 6, ry + 6, (x, y) => {
    const a = Math.atan2(y / ry, x / rx), d = Math.hypot(x / rx, y / ry), edge = 1 + (noise(Math.cos(a) * 4 + 9, Math.sin(a) * 4 + 9) - 0.5) * 0.26;
    if (d > edge) return d < edge + 0.05 ? [[24, 12, 38], 0.4] : undefined;
    if (d > edge - 0.055) return [pick(c, 0.95), 1];
    const swirl = Math.sin(a * 3 + Math.log(d + 0.06) * 5.5 + frame / 8 * Math.PI * 2);
    return [pick(c, d < 0.2 ? 0 : clamp(0.1 + d * 0.42 + swirl * 0.26 * d + (bayer(gx, gy) - 0.5) * 0.12)), 1];
  }, { outline: 0 });
}
const glow = (c) => flat(0, -32, -32, 32, 32, (x, y) => { const d = Math.hypot(x, y) / 32; return d < 1 ? [c, 1, 1] : undefined; }, { outline: 0 });
// Glows keep a soft dithered falloff in the alpha channel and are drawn additively
function glowSprite(c) {
  glow(c); compose();
  const n = 64 * K, rgba = new Uint8ClampedArray(n * n * 4);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const d = Math.hypot(i + 0.5 - n / 2, j + 0.5 - n / 2) / (n / 2), q = (j * n + i) * 4;
    rgba[q] = c[0]; rgba[q + 1] = c[1]; rgba[q + 2] = c[2];
    rgba[q + 3] = d >= 1 ? 0 : Math.floor(Math.pow(1 - d, 1.7) * 9 + bayer(i, j)) / 9 * 150;
  }
  return [{ x: -n / 2, y: -n / 2, w: n, h: n, rgba }];
}

// ------------------------------------------------------------ Sprite catalogue
function catalogue(group, colours) {
  const out = [], add = (name, fn) => out.push([name, () => fn() || compose()]);
  if (group === 'props') {
    [[0.85, 3], [1, 17], [1.1, 41], [1.25, 77]].forEach(([s, n], i) => add(`pine${i}`, () => pine(s, n)));
    for (let i = 0; i < 2; i++) { add(`dead${i}`, () => deadTree(5 + i * 8)); add(`cactus${i}`, () => cactus(i)); add(`rock${i}`, () => boulder(3 + i, STONE, 1)); add(`mesa${i}`, () => boulder(7 + i, MESA, 0)); add(`slag${i}`, () => boulder(12 + i, OBSIDIAN, 0));
      add(`rock${i + 2}`, () => boulder(23 + i * 6, STONE, 1, 1.75)); add(`mesa${i + 2}`, () => boulder(31 + i * 6, MESA, 0, 1.75)); add(`slag${i + 2}`, () => boulder(43 + i * 6, OBSIDIAN, 0, 1.75)); }
    for (let k = 0; k < 3; k++) for (let i = 0; i < 2; i++) add(`grave${k}${i}`, () => grave(k, k * 7 + i * 3 + 1));
    for (let i = 0; i < 6; i++) { add(`brazier${i}`, () => brazier(i)); add(`campfire${i}`, () => campfire(i)); add(`citadel${i}`, () => citadelPillar(i)); }
    add('lantern', lantern); add('bones', bones); add('crystal', () => crystal(ramp('#5a1030', '#a81e40', '#ff4a62', '#ff9a90', '#ffe0d0'), [1, 0.3, 0.35])); add('amethyst', () => crystal(ramp('#34145c', '#6a34ac', '#a860f0', '#d8a4ff', '#f7e6ff'), [0.65, 0.35, 1]));
    add('fenceH', () => fence(0, 37.5)); add('fenceV', () => fence(1, 18.75 / FY)); add('gatePost', gatePost); add('crypt', crypt);
    add('chest', () => chest(false)); add('chestOpen', () => chest(true)); add('supplies', supplies); add('wagon', wagon); add('signpost', signpost); add('mine', mineEntrance); add('cart', mineCart);
    add('wall0', () => ruinWall(34, 17, 2)); add('wall1', () => ruinWall(24, 13, 7)); add('pillar', () => pillar(24, 0)); add('stump', () => pillar(11, 1)); add('trap', trapDevice);
  } else {
    GHOSTS.forEach((g, i) => { for (let f = 0; f < 4; f++) add(`ghost${i}${f}`, () => ghost(g, f)); });
    colours.forEach((c, i) => {
      const t = tint(hex(c));
      for (let f = 0; f < 5; f++) { add(`hunter${i}L${f}`, () => hunter(t, false, f)); add(`hunter${i}R${f}`, () => hunter(t, true, f)); }
      for (let d = 0; d < 16; d++) add(`thrower${i}_${d}`, () => thrower(t, d));
    });
    for (let f = 0; f < 8; f++) add(`rift${f}`, () => riftPortal(f));
    Object.entries({ cyan: '#7ef0ff', blue: '#5c9cff', green: '#4dffa4', gold: '#ffc85a', red: '#ff4a62', warm: '#ff9a40', purple: '#a860ff' }).forEach(([n, c]) => add(`glow_${n}`, () => glowSprite(hex(c))));
  }
  return out;
}
async function bakeSprites(group, colours) {
  const list = [];
  for (const [name, fn] of catalogue(group, colours)) { const [body, shadow] = fn(); list.push([name, body]); if (shadow) list.push([`${name}~`, shadow]); }
  // Shelf-pack into one atlas, tallest first
  const W = 2048, order = list.slice().sort((a, b) => b[1].h - a[1].h), map = {};
  let x = 1, y = 1, row = 0;
  for (const [name, s] of order) { if (x + s.w + 1 > W) { x = 1; y += row + 1; row = 0; } map[name] = [x, y, s.w, s.h, s.x, s.y]; x += s.w + 1; row = Math.max(row, s.h); }
  const H = y + row + 1, img = new ImageData(W, H), px = new Uint32Array(img.data.buffer);
  for (const [name, s] of list) { const [ax, ay] = map[name], src = new Uint32Array(s.rgba.buffer); for (let j = 0; j < s.h; j++) px.set(src.subarray(j * s.w, (j + 1) * s.w), (ay + j) * W + ax); }
  return { map, bitmap: await createImageBitmap(img) };
}

// ------------------------------------------------------------ Ground chunks (world data arrives once via 'world')
let world = null;
const CHUNK = 288;                                       // art pixels per side = 192 world units
const A = 0.75;                                          // world units -> art units
function setWorld(w) {
  const line = (pts) => { const s = []; let along = 0; for (let i = 1; i < pts.length; i++) { const [a, b] = pts[i - 1], [c, d] = pts[i], l = Math.hypot(c - a, d - b); s.push([a, b, c, d, l, along]); along += l; } return s; };
  const roads = w.roads.flatMap(([a, b, c]) => line(Array.from({ length: 33 }, (_, i) => { const t = i / 32, u = 1 - t; return [(u * u * a[0] + 2 * u * t * b[0] + t * t * c[0]) * A, (u * u * a[1] + 2 * u * t * b[1] + t * t * c[1]) * A]; })));
  const torches = [];
  const add = (x, y, r, c, i, z) => torches.push({ x: x * A, y: y * A, r, c, i, z });
  for (const z of w.zones) { add(z.x, z.y, 120, [0.25, 1, 0.6], 0.9); add(z.x, z.y, 175, [1, 0.62, 0.28], 0.42); }
  for (const l of w.lanterns) add(l.x + 7, l.y - 1, 58, [1, 0.62, 0.25], 0.85);
  for (const f of w.fires) add(f.x, f.y + 2, 66, [1, 0.45, 0.12], 1.1);
  for (const l of w.landmarks) add(l.x + 6, l.y + 8, 30, [1, 0.8, 0.35], 0.6);
  for (const g of w.glows) add(g.x, g.y, g.r, g.c, g.i);
  world = { ...w, roads, rail: line(w.rail.map(([x, y]) => [x * A, y * A])), torches };
}
const nearest = (segs, x, y) => {
  let best = 1e9, off = 0, along = 0;
  for (const [a, b, c, d, l, s] of segs) {
    const ux = (c - a) / l, uy = (d - b) / l, t = clamp((x - a) * ux + (y - b) * uy, 0, l), ex = x - a - ux * t, ey = y - b - uy * t, q = Math.hypot(ex, ey);
    if (q < best) { best = q; off = ex * -uy + ey * ux; along = s + t; }
  }
  return [best, off, along];
};
const cellAt = (x, y) => { const c = Math.floor(x / 25), r = Math.floor(y / 25); return c < 0 || r < 0 || c > 399 || r > 399 || !world.cells ? 1 : world.cells[r * 400 + c]; };
async function bakeChunk(cx, cy) {
  const n = CHUNK * CHUNK, C = new Float32Array(n * 3), G = new Float32Array(n), X0 = cx * CHUNK, Y0 = cy * CHUNK, S = CHUNK / K, ox = X0 / K, oy = Y0 / K;
  const near = (segs, pad) => segs.filter(([a, b, c, d]) => Math.max(a, c) > ox - pad && Math.min(a, c) < ox + S + pad && Math.max(b, d) > oy - pad && Math.min(b, d) < oy + S + pad);
  const roads = near(world.roads, 34), rail = near(world.rail, 20), within = (o, r) => o.x * A > ox - r && o.x * A < ox + S + r && o.y * A > oy - r && o.y * A < oy + S + r;
  const zones = world.zones.filter((z) => within(z, 150)), marks = world.landmarks.filter((l) => within(l, l.r)), boss = within(world.boss, world.boss.r) ? world.boss : null;
  const busy = new Uint8Array(n);                        // 1 where grass tufts should not grow
  for (let j = 0; j < CHUNK; j++) for (let i = 0; i < CHUNK; i++) {
    gx = X0 + i; gy = Y0 + j;
    const p = j * CHUNK + i, x = (gx + 0.5) / K, y = (gy + 0.5) / K, wx = x / A, wy = y / A;
    if (wx < 0 || wy < 0 || wx > 10000 || wy > 10000) { C.set([12, 10, 24], p * 3); busy[p] = 1; continue; }
    const m = noise(x / 6 + 50, y / 5), f = noise(x * 1.3, y * 0.9), r = hash(gx, gy), broad = noise(x / 24, y / 19) * 0.6 + noise(x / 9 + 40, y / 7) * 0.4;
    // Biomes: southern grass, central red canyon, northern ash, with ragged borders
    const drift = wy + (noise(x / 90, y / 90) - 0.5) * 900 + (m - 0.5) * 260 + (r - 0.5) * 120, land = drift < 3400 ? ASH : drift < 6500 ? CANYON : GRASS;
    let v = 0.36 + (broad - 0.5) * 0.62 + (f - 0.5) * 0.3 + (m - 0.5) * 0.16 + (r > 0.985 ? 0.3 : r < 0.02 ? -0.25 : 0);
    if (land !== GRASS) { const crack = Math.abs(noise(x / 11 + 7, y / 9) - 0.5); if (crack < 0.018) v -= 0.3; else if (crack < 0.034) v += 0.1; }
    let c = pick(land, v), keep = land === CANYON ? 0.3 : land === ASH ? 0.2 : 0;
    const earth = 0.5 + (noise(x / 18 + 9, y / 8) - 0.5) * 0.5 + (m - 0.5) * 0.3 + (f - 0.5) * 0.22 + (r > 0.985 ? 0.35 : r < 0.03 ? -0.3 : 0), rag = (m - 0.5) * 9 + (f - 0.5) * 3;
    let k = -99, rut = 0;
    if (roads.length) { const [d, o] = nearest(roads, x, y); k = 15 - d - rag; if (k > 2) { const t = Math.abs(Math.abs(o) - 5.5 + (noise(y / 7 + x / 7, o > 0 ? 6 : 1) - 0.5) * 2); rut = t < 1.3 ? -0.24 : t < 2.1 ? 0.14 : 0; } }
    for (const z of zones) { const d = Math.hypot(x - z.x * A, (y - z.y * A) * 1.08); k = Math.max(k, (124 - d - (m - 0.5) * 20 - (noise(x / 22, y / 20) - 0.5) * 62) * 0.8); }
    for (const l of marks) if (l.kind !== 'graveyard') { const d = Math.hypot(x - l.x * A, y - l.y * A); k = Math.max(k, (l.r * 0.34 - d - (m - 0.5) * 26) * 0.7); }
    if (k > 1.6) { c = pick(DIRT, earth + rut - (k < 4 ? 0.22 : 0) - (land === GRASS ? 0 : land === ASH ? 0.34 : 0.16)); keep = 0.34; busy[p] = 1; } else if (k > -2.5) c = pick(land, 0.12 + (f - 0.5) * 0.2);
    // Railroad
    if (rail.length) {
      const [d, o, along] = nearest(rail, x, y), a = Math.abs(o);
      if (d < 9) {
        busy[p] = 1; keep = 0; const q = along % 6, tie = Math.floor(along / 6);
        if (a < 7.4 - hash(tie, 3) * 1.2 && q < 3.2) c = pick(WOOD, 0.62 - q * 0.14 + (noise(along * 0.8, o * 3) - 0.5) * 0.5); else if (a < 7 && q < 4.2) c = scale(c, 0.62); else if (r > 0.45) c = mix(c, pick(COBBLE, 0.3 + (r - 0.5) * 0.6), 0.55);
        const t = a - 4; if (t > -0.75 && t < 0.75) c = t < -0.25 ? [222, 230, 242] : t < 0.25 ? [150, 162, 188] : [74, 84, 112]; else if (t >= 0.75 && t < 1.5) c = scale(c, 0.55);
      }
    }
    for (const l of marks) if (l.kind === 'ruin') {       // broken flagstones
      const u = (x - l.x * A) * 0.94 + (y - l.y * A) * 0.34, w = (y - l.y * A) * 0.94 - (x - l.x * A) * 0.34, a = Math.floor(u / 9), b = Math.floor(w / 7);
      if (Math.hypot(u, w) < l.r * 0.42 && hash(a, b) > 0.42) { const e = Math.min(((u % 9) + 9) % 9, ((w % 7) + 7) % 7); c = pick(COBBLE, e < 0.7 ? 0.05 : 0.34 + hash(a + 5, b) * 0.3 + (f - 0.5) * 0.3 + (e < 1.3 ? 0.18 : 0)); keep = 0.12; busy[p] = 1; }
    }
    for (const z of zones) {                              // cobbled plaza round the brazier, dashed safe-zone line
      const X = x - z.x * A, Y = y - z.y * A, d = Math.hypot(X / 35, Y / 27), D = Math.hypot(X, Y), rim = world.zoneR * A;
      if (d < 1) {
        const ring = Math.floor(d * 6), sg = (Math.atan2(Y / 27, X / 35) / 6.2832 + 0.5) * [1, 8, 13, 19, 25, 31][ring] + ring * 0.5, fr = d * 6 - ring, fs = sg % 1;
        c = fr < 0.13 || (ring && fs < 0.055 + 0.05 * (ring < 3)) ? COBBLE[0] : pick(COBBLE, 0.38 + hash(Math.floor(sg) + ring * 40, ring) * 0.34 + (fr > 0.82 ? 0.22 : 0) - (fr < 0.24 ? 0.16 : 0) + (f - 0.5) * 0.26); keep = 0; busy[p] = 1;
      } else if (d < 1.05) c = scale(c, 0.62);
      if (Math.abs(D - rim) < 0.75 && ((Math.atan2(Y, X) / 6.2832 + 1) * 44) % 1 < 0.55) { c = [255, 224, 160]; G[p] = 0.75; }
    }
    if (boss) {                                           // Crown Citadel: obsidian floor with a gold rim and crimson sigil
      const X = x - boss.x * A, Y = y - boss.y * A, D = Math.hypot(X, Y), rim = boss.r * A;
      if (D < rim + rag * 0.4) {
        const ring = Math.floor(D / 13), sg = (Math.atan2(Y, X) / 6.2832 + 0.5) * (6 + ring * 6) + ring * 0.37, fr = (D / 13) % 1, fs = sg % 1;
        c = pick(OBSIDIAN, fr < 0.07 || fs * D * 6.28 / (6 + ring * 6) < 0.9 ? 0 : 0.34 + hash(Math.floor(sg), ring) * 0.22 + (f - 0.5) * 0.2); keep = 0; busy[p] = 1;
        const a = Math.atan2(Y, X), star = Math.cos(Math.PI / 8) / Math.cos(((a + Math.PI * 4) % (Math.PI / 4)) - Math.PI / 8) * rim * 0.74;
        if (Math.abs(D - rim + 5) < 1.4) { c = [255, 207, 90]; G[p] = 0.5; } else if (Math.abs(D - star) < 0.9 || Math.abs(D - rim * 0.4) < 0.9) { c = [224, 52, 82]; G[p] = 0.7; }
      }
    }
    // Terrain layers, with softened edges so the 25-unit grid does not show
    const wob = 9, mask = cellAt(wx + (noise(x / 5, y / 5) - 0.5) * wob * 2, wy + (noise(x / 5 + 60, y / 5) - 0.5) * wob * 2), exact = cellAt(wx, wy);
    if (exact === 3) {
      const u = ((wx % 25) + 25) % 25, w = ((wy % 25) + 25) % 25, e = Math.min(u, w, 25 - u, 25 - w), g = Math.abs(Math.hypot(u - 12.5, w - 12.5) - 6);
      c = pick(CRYPT, e < 1.2 ? 0 : 0.62 + (f - 0.5) * 0.3); busy[p] = 1; if (g < 0.8) { c = [207, 138, 255]; G[p] = 0.85; }
    } else if (mask === 2) {
      const a = Math.floor(x / 12), b = Math.floor((y + (a & 1) * 5) / 10), e = Math.min(((x % 12) + 12) % 12, (((y + (a & 1) * 5) % 10) + 10) % 10), vein = Math.abs(noise(x / 16 + 3, y / 14) - 0.5);
      c = pick(CRYPT, e < 0.6 ? 0 : 0.36 + hash(a, b) * 0.3 + (f - 0.5) * 0.3); G[p] = 0.14; busy[p] = 1; if (vein < 0.007 && noise(x / 40 + 80, y / 40) > 0.62) { c = [200, 74, 150]; G[p] = 0.7; }
    } else if (mask === 0) { keep = 0; c = pick(land === GRASS ? STONE : land === CANYON ? MESA : OBSIDIAN, 0.2 + (f - 0.5) * 0.3); busy[p] = 1; } else if ((exact & 4) && r > 0.994) { c = [140, 240, 224]; G[p] = 0.8; }
    if (keep && !G[p] && mask !== 2 && exact !== 3) { G[p] = keep; c = [c[0], c[1] * 0.92, c[2] * 0.82]; }
    C[p * 3] = c[0]; C[p * 3 + 1] = c[1]; C[p * 3 + 2] = c[2];
  }
  // Grass tufts, wildflowers and pebbles, placed on a hashed grid so neighbours agree across chunk borders
  const put = (x, y, c, e) => { const i = Math.floor(x * K) - X0, j = Math.floor(y * K) - Y0; if (i < 0 || j < 0 || i >= CHUNK || j >= CHUNK) return; const p = j * CHUNK + i; if (busy[p]) return; C[p * 3] = c[0]; C[p * 3 + 1] = c[1]; C[p * 3 + 2] = c[2]; if (e) G[p] = e; };
  for (let b = Math.floor(oy / 11) - 1; b <= (oy + S) / 11 + 1; b++) for (let a = Math.floor(ox / 11) - 1; a <= (ox + S) / 11 + 1; a++) {
    const h = hash(a, b), x = (a + hash(a + 9, b)) * 11, y = (b + hash(a, b + 9)) * 11, wy = y / A, land = wy < 3400 ? ASH : wy < 6500 ? CANYON : GRASS;
    if (h < (land === GRASS ? 0.55 : 0.2)) {
      const blades = 3 + Math.floor(hash(a + 3, b) * 4);
      for (let q = 0; q < blades; q++) { const l = 1.6 + hash(a * 7 + q, b) * 2.8, lean = (q - blades / 2) * 0.32 + (hash(a, b * 7 + q) - 0.5) * 0.5, c = land[4 + Math.floor(hash(a + q, b + 4) * 3)]; for (let t = 0; t < l; t += 0.5 / K) put(x + (q - blades / 2) * 1.05 + lean * (t / l) ** 2, y - t, t > l * 0.65 ? c : t < l * 0.2 ? land[0] : land[3]); }
    } else if (h < 0.6 && land === GRASS) { const c = [[214, 196, 120], [196, 140, 190], [180, 208, 226]][Math.floor(hash(a, b + 2) * 3)]; put(x, y, c); put(x + 0.5, y, c); put(x, y - 0.5, c); } else if (h > 0.95) {
      const r = 1 + hash(a, b + 5) * 1.6;
      for (let u = -r; u <= r; u += 0.5) for (let v = -r * 0.65; v <= r * 0.65 + 0.6; v += 0.5) { if ((u / r) ** 2 + (v / r / 0.65) ** 2 < 1) put(x + u, y + v, v + u * 0.5 < -r * 0.25 ? [190, 200, 214] : v > r * 0.25 ? [84, 92, 116] : [138, 147, 168]); }
    }
  }
  const torches = world.torches.filter((l) => l.x > ox - l.r && l.x < ox + S + l.r && l.y > oy - l.r && l.y < oy + S + l.r), img = new ImageData(CHUNK, CHUNK), out = img.data;
  for (let j = 0; j < CHUNK; j++) for (let i = 0; i < CHUNK; i++) {
    const p = j * CHUNK + i, x = (X0 + i + 0.5) / K, y = (Y0 + j + 0.5) / K, e = G[p]; let r = AMBIENT[0], g = AMBIENT[1], b = AMBIENT[2];
    for (const l of torches) { const D = Math.hypot(x - l.x, (y - l.y) * 1.2) / l.r; if (D < 1) { const v = Math.floor(Math.pow(1 - D, 1.25) * l.i * 1.35 * 14 + 0.5 + (((X0 + i + Y0 + j) & 1) - 0.5) * 0.5) / 14; r += l.c[0] * v; g += l.c[1] * v; b += l.c[2] * v; } }
    const c = snap(C[p * 3] * (r * (1 - e) + e), C[p * 3 + 1] * (g * (1 - e) + e), C[p * 3 + 2] * (b * (1 - e) + e));
    out[p * 4] = c[0]; out[p * 4 + 1] = c[1]; out[p * 4 + 2] = c[2]; out[p * 4 + 3] = 255;
  }
  return createImageBitmap(img);
}

self.onmessage = async ({ data: m }) => {
  if (m.type === 'sprites') { const t0 = performance.now(), { map, bitmap } = await bakeSprites(m.group, m.colours); self.postMessage({ type: 'sprites', group: m.group, map, bitmap, ms: performance.now() - t0 }, [bitmap]); }
  else if (m.type === 'world') setWorld(m.world);
  else if (m.type === 'chunk') { const t0 = performance.now(), bitmap = await bakeChunk(m.cx, m.cy); self.postMessage({ type: 'chunk', cx: m.cx, cy: m.cy, bitmap, ms: performance.now() - t0 }, [bitmap]); }
};
