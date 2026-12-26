// Ghost Town scene renderer: streams ground chunks and sprites from art-worker.js, places scenery,
// sorts everything by depth and draws it at pixel-art resolution before one crisp upscale to the screen.
// Purely visual: nothing here affects movement, haunts, chests or the server protocol.
const PX = 1.5;                      // art pixels per world unit
const CHUNK = 288;                   // art pixels per ground chunk side (must match art-worker.js)
const CHUNK_LIMIT = 120;             // cached chunks (~330 KB each)
const BUCKET = 400;                  // world units per scenery bucket
// How far each tall prop reaches (half width, height in world units), used to fade it when it hides someone
const COVER = { pine0: [20, 60], pine1: [22, 68], pine2: [24, 74], pine3: [27, 84], signpost: [27, 34], brazier: [14, 42], crypt: [42, 78], mine: [44, 50], wagon: [28, 34], wall0: [26, 28], wall1: [20, 24], citadel: [10, 44] };
const FRAMES = { brazier: 6, campfire: 6, citadel: 6 };

const hash = (x, y) => {
  let n = Math.imul((x * 374761393 + y * 668265263) | 0, 1274126177);
  n ^= n >>> 13; n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
};
const noise = (x, y) => {
  const i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j, u = f * f * (3 - 2 * f), v = g * g * (3 - 2 * g);
  return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v;
};

// ------------------------------------------------------------ Scenery layout
function buildProps(w) {
  const buckets = new Map(), glows = [];
  const add = (name, x, y, o = {}) => {
    const key = Math.floor(y / BUCKET) * 64 + Math.floor(x / BUCKET), p = { name, x, y, seed: hash(Math.round(x), Math.round(y)), fade: 1, ...o };
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(p);
  };
  const glow = (x, y, r, c, i) => glows.push({ x, y, r, c, i });
  const WARM = [1, 0.6, 0.25], PURPLE = [0.95, 0.42, 0.8], RED = [1, 0.25, 0.25];
  const mask = (x, y) => (w.cells ? w.cells[Math.floor(y / 25) * 400 + Math.floor(x / 25)] : 1);

  const roads = w.roads.map(([a, k, c]) => Array.from({ length: 25 }, (_, i) => { const t = i / 24, u = 1 - t; return [u * u * a[0] + 2 * u * t * k[0] + t * t * c[0], u * u * a[1] + 2 * u * t * k[1] + t * t * c[1]]; }));
  const segments = []; const lines = (pts, pad) => { for (let i = 1; i < pts.length; i++) segments.push([...pts[i - 1], ...pts[i], pad]); };
  roads.forEach((r) => lines(r, 36)); lines(w.rail, 26);
  const onPath = (x, y) => segments.some(([a, c, d, e, pad]) => {
    if (x < Math.min(a, d) - pad || x > Math.max(a, d) + pad || y < Math.min(c, e) - pad || y > Math.max(c, e) + pad) return false;
    const ux = d - a, uy = e - c, t = Math.max(0, Math.min(1, ((x - a) * ux + (y - c) * uy) / (ux * ux + uy * uy)));
    return Math.hypot(x - a - ux * t, y - c - uy * t) < pad;
  });

  w.zones.forEach((z, i) => {
    add('brazier', z.x, z.y, { light: 'glow_green', size: 1.7, lift: 20 });
    add('signpost', z.x, z.y - 98, { sign: z.name });
    // Park the wagon and supplies in the emptiest spots around the plaza
    const taken = [...w.lanterns, ...w.fires, { x: z.x, y: z.y - 98 }, { x: z.x, y: z.y - 60 }].filter((o) => Math.hypot(o.x - z.x, o.y - z.y) < 170);
    const park = (name, r, dx, dy, size) => {
      let best = null, room = -1;
      for (let k = 0; k < 40; k++) {
        const a = (k + hash(i, 3)) / 40 * Math.PI * 2, x = z.x + Math.cos(a) * r, y = z.y + Math.sin(a) * r, d = Math.min(...taken.map((o) => Math.hypot(o.x - x, (o.y - y) * 1.3))) - (onPath(x, y) ? 40 : 0);
        if (d > room) { room = d; best = { x, y }; }
      }
      add(name, best.x, best.y); taken.push(best); glow(best.x + dx, best.y + dy, size, WARM, 0.55);
    };
    park('wagon', 112, 12, 28, 58); park('supplies', 104, 8, 16, 46);
  });
  for (const l of w.lanterns) add('lantern', l.x, l.y);
  for (const f of w.fires) add('campfire', f.x, f.y, { light: 'glow_warm', size: 1.2, lift: 10 });

  for (const l of w.landmarks) {
    add('chest', l.x, l.y, { chest: l });
    const near = (name, dx, dy, o) => add(name, l.x + dx, l.y + dy, o);
    if (l.kind === 'graveyard') {
      // Fence pieces sit on the blocked terrain cells: 200 x 200 between centre lines, gate in the south side
      const fx = l.fence.x - l.x, fy = l.fence.y - l.y, inside = (name, dx, dy) => near(name, fx + dx, fy + dy);
      for (const x of [-75, -25, 25, 75]) { inside('fenceH', x, -100); if (Math.abs(x) > 50) inside('fenceH', x, 100); }
      for (let y = -87.5; y < 100; y += 25) { inside('fenceV', -100, y); inside('fenceV', 100, y); }
      inside('gatePost', -50, 101); inside('gatePost', 50, 101);
      let n = Math.round(l.x);
      for (const [gx, gy] of [[-80, -66], [-54, -68], [-28, -64], [-78, -34], [-52, -30], [-26, -34], [0, -68], [24, -66], [52, -68], [78, -64], [30, -32], [58, -34], [80, -30], [-80, 14], [-54, 12], [54, 8], [80, 10], [-78, 44], [-52, 46], [-28, 42], [32, 42], [56, 42], [80, 44], [-78, 74], [80, 76]]) {
        const s = hash(n++, 5);
        if (s > 0.1) inside(`grave${Math.floor(s * 9) % 3}${Math.floor(s * 97) % 2}`, gx + s * 6 - 3, gy + hash(n, 9) * 6 - 3);
      }
      for (const [n, x, y] of [['dead0', 134, 60], ['dead1', -136, -40]]) if (!onPath(l.fence.x + x, l.fence.y + y)) inside(n, x, y);
    } else if (l.kind === 'mine') {
      near('mine', 0, -46); glow(l.x + 14, l.y - 26, 48, WARM, 0.8);
      near('cart', 48, 16); near('cart', -64, -8); near('supplies', -52, 40); near('lantern', 74, -22); near('lantern', -86, 44);
      glow(l.x + 81, l.y - 23, 58, WARM, 0.8); glow(l.x - 79, l.y + 43, 58, WARM, 0.8);
      const r = l.y > 6500 ? 'rock' : 'mesa';
      near(`${r}0`, 58, -48); near(`${r}1`, -62, -46); near(`${r}0`, 88, 40);
    } else if (l.kind === 'ruin') {
      near('wall0', -48, -42); near('wall1', 38, -52); near('wall1', -76, 26); near('wall0', 58, 44);
      near('pillar', -18, -62); near('pillar', 78, -18); near('stump', -44, 52); near('stump', 14, 62); near('pillar', -92, -14);
      near('campfire', 34, -8, { light: 'glow_warm', size: 1, lift: 10 }); glow(l.x + 34, l.y - 6, 60, [1, 0.45, 0.12], 0.9);
      near(l.y < 3400 ? 'crystal' : 'rock1', 92, 22);
    } else if (l.kind === 'catacomb') {
      near('crypt', 0, -62); glow(l.x + 10, l.y - 26, 62, PURPLE, 0.9);
      for (const [x, y] of [[-88, -52], [88, -52], [-104, 34], [104, 34], [-52, 86], [52, 86]]) near('pillar', x, y);
      for (const [x, y] of [[-62, 8], [66, 4]]) { near('amethyst', x, y); glow(l.x + x, l.y + y, 40, PURPLE, 0.6); }
    }
  }
  const b = w.boss;
  for (let i = 0; i < 8; i++) { const a = (i + 0.5) / 8 * Math.PI * 2, x = b.x + Math.cos(a) * b.r * 0.92, y = b.y + Math.sin(a) * b.r * 0.92; add('citadel', x, y, { light: 'glow_red', size: 1.2, lift: 26 }); glow(x, y + 4, 70, RED, 0.75); }

  // Boulders sit exactly on the blocked terrain cells
  const used = new Set();
  if (w.cells) for (let r = 0; r < 400; r++) for (let c = 0; c < 400; c++) {
    const m = w.cells[r * 400 + c], x = c * 25 + 12.5, y = r * 25 + 12.5, h = hash(c, r);
    if (m === 0) {
      const kind = y < 3400 ? 'slag' : y < 6500 ? 'mesa' : 'rock', solid = (a, b) => w.cells[(r + b) * 400 + c + a] === 0 && !used.has((r + b) * 400 + c + a);
      if (used.has(r * 400 + c)) continue;
      if (h > 0.25 && solid(1, 0) && solid(0, 1) && solid(1, 1)) {        // one crag covers a 2x2 block
        for (const q of [0, 1, 400, 401]) used.add(r * 400 + c + q);
        add(`${kind}${h > 0.62 ? 3 : 2}`, x + 12.5 + (h - 0.6) * 8, y + 22);
      } else add(`${kind}${h > 0.5 ? 1 : 0}`, x + h * 10 - 5, y + 4 + hash(r, c) * 7);
    }
    else if (m === 5 && c % 4 === 2 && r % 4 === 2) { add('amethyst', x, y); glow(x, y, 46, [0.3, 0.9, 0.85], 0.5); }
  }

  // Wild scenery: pines in the south, cactus canyon in the middle, ash and bones in the north
  const clear = [...w.zones.map((z) => [z.x, z.y, w.zoneR + 26]), ...w.landmarks.map((l) => [l.x, l.y, l.kind === 'graveyard' ? 150 : 124]), ...w.landmarks.filter((l) => l.fence).map((l) => [l.x, l.y + 160, 95]), ...w.clearings, [b.x, b.y, b.r + 30]];
  for (let gy = 0; gy < 114; gy++) for (let gx = 0; gx < 114; gx++) {
    const h = hash(gx + 700, gy), x = (gx + 0.12 + hash(gx, gy + 300) * 0.76) * 88, y = (gy + 0.12 + hash(gx + 300, gy) * 0.76) * 88;
    if (x > 9985 || y > 9985 || x < 15 || y < 15) continue;
    const m = mask(x, y), k = hash(gx, gy + 900), pickName = (list) => list[Math.floor(k * list.length)];
    if (m === 2 || m === 3) {
      if (m === 2 && h < 0.3 && !clear.some(([a, c, r]) => Math.hypot(x - a, y - c) < r)) { const n = pickName(['grave00', 'grave10', 'grave21', 'stump', 'pillar', 'amethyst', 'dead0', 'bones']); add(n, x, y); if (n === 'amethyst') glow(x, y, 40, PURPLE, 0.6); }
      continue;
    }
    if (m !== 1) continue;
    const forest = noise(x / 620, y / 620) * 0.7 + noise(x / 240 + 30, y / 240) * 0.3, edge = y + (k - 0.5) * 700, density = edge < 6500 ? 0.12 + forest * 0.3 : 0.1 + Math.max(0, forest - 0.2) * 1.55;
    if (h > density || onPath(x, y) || clear.some(([a, c, r]) => Math.hypot(x - a, y - c) < r)) continue;
    if (edge >= 6500) { const n = k < 0.9 ? `pine${Math.floor(k * 40) % 4}` : pickName(['rock0', 'rock1', 'dead0']); add(n, x, y); }
    else if (edge >= 3400) add(pickName(['cactus0', 'cactus1', 'cactus0', 'mesa0', 'mesa1', 'dead1', 'bones']), x, y);
    else { const n = pickName(['dead0', 'dead1', 'slag0', 'slag1', 'bones', 'crystal', 'dead0']); add(n, x, y); if (n === 'crystal') glow(x, y, 38, RED, 0.5); }
  }
  return { buckets, glows };
}

// ------------------------------------------------------------ Renderer
export function createScene(colours) {
  const canvas = document.createElement('canvas'), g = canvas.getContext('2d', { alpha: false });
  const up = document.createElement('canvas'), ug = up.getContext('2d', { alpha: false });
  const atlas = {}, chunks = new Map(), pending = new Set(), workers = [];
  let sheets = 0, buckets = null, world = null, queue = [], camX = 0, camY = 0, W = 0, H = 0, zoom = 1, time = 0, frame = 0, biome = '#14343e';
  const stats = { chunkMs: 0, chunks: 0, spriteMs: 0, drawn: 0 };

  const receive = (slot) => ({ data: m }) => {
    if (m.type === 'sprites') {
      for (const [name, r] of Object.entries(m.map)) atlas[name] = { img: m.bitmap, r };
      sheets++; stats.spriteMs = Math.max(stats.spriteMs, m.ms);
    } else if (m.type === 'chunk') {
      const key = m.cy * 64 + m.cx;
      slot.busy--; pending.delete(key); chunks.set(key, { img: m.bitmap, used: frame }); stats.chunks++; stats.chunkMs += m.ms;
      if (chunks.size > CHUNK_LIMIT) { let old = null, at = Infinity; for (const [k, c] of chunks) if (c.used < at) { at = c.used; old = k; } chunks.get(old).img.close(); chunks.delete(old); }
    }
  };
  for (const group of ['props', 'actors']) {
    const slot = { w: new Worker('./art-worker.js?v=5'), busy: 0 };
    slot.w.onmessage = receive(slot); slot.w.onerror = (e) => console.error('art worker:', e.message, e.lineno);
    slot.w.postMessage({ type: 'sprites', group, colours }); workers.push(slot);
  }

  const X = (x) => Math.round(x * PX) - camX, Y = (y) => Math.round(y * PX) - camY;
  const blit = (name, x, y, alpha = 1, s = 1) => {
    const a = atlas[name];
    if (!a) return;
    const [ax, ay, w, h, ox, oy] = a.r, dx = X(x) + Math.round(ox * s), dy = Y(y) + Math.round(oy * s);
    if (dx > W || dy > H || dx + w * s < 0 || dy + h * s < 0) return;
    g.globalAlpha = alpha; g.drawImage(a.img, ax, ay, w, h, dx, dy, Math.round(w * s), Math.round(h * s)); stats.drawn++;
  };

  // Ask the least busy worker for the closest missing ground chunks
  function streamGround() {
    const x0 = Math.floor(camX / CHUNK), x1 = Math.floor((camX + W) / CHUNK), y0 = Math.floor(camY / CHUNK), y1 = Math.floor((camY + H) / CHUNK), want = [];
    const mx = (camX + W / 2) / CHUNK - 0.5, my = (camY + H / 2) / CHUNK - 0.5;
    for (let cy = y0 - 1; cy <= y1 + 1; cy++) for (let cx = x0 - 1; cx <= x1 + 1; cx++) {
      if (cx < 0 || cy < 0 || cx > 52 || cy > 52) continue;
      const key = cy * 64 + cx, c = chunks.get(key);
      if (c) { c.used = frame; if (cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1) g.drawImage(c.img, cx * CHUNK - camX, cy * CHUNK - camY); } else if (!pending.has(key)) want.push([Math.hypot(cx - mx, (cy - my) * 1.3), cx, cy, key]);
    }
    if (!want.length || !world) return;
    want.sort((a, b) => a[0] - b[0]);
    for (const [, cx, cy, key] of want) {
      const slot = workers[0].busy <= workers[1].busy ? workers[0] : workers[1];
      if (slot.busy >= 2) break;
      slot.busy++; pending.add(key); slot.w.postMessage({ type: 'chunk', cx, cy });
    }
  }

  const scene = {
    stats,
    get ready() { return sheets === 2; },
    get groundReady() { return !!world && pending.size === 0 && chunks.size > 0; },
    setWorld(w) {
      const built = buildProps(w);
      buckets = built.buckets; world = w;
      const plain = { zones: w.zones, zoneR: w.zoneR, landmarks: w.landmarks.map(({ x, y, r, kind }) => ({ x, y, r, kind })), lanterns: w.lanterns, fires: w.fires, roads: w.roads, rail: w.rail, boss: w.boss, cells: w.cells, glows: built.glows };
      for (const s of workers) s.w.postMessage({ type: 'world', world: plain });
    },
    resize(cssW, cssH, dpr, z) {
      zoom = z; W = Math.ceil(cssW / z * PX) + 4; H = Math.ceil(cssH / z * PX) + 4;
      canvas.width = W; canvas.height = H;
      const s = Math.max(1, Math.ceil(z * dpr / PX - 0.01)); up.width = W * s; up.height = H * s;
    },
    // Start a frame centred on a world position; returns the pixel-snapped camera centre
    begin(cx, cy, t) {
      time = t; frame++; queue = []; stats.drawn = 0;
      camX = Math.round(cx * PX) - (W >> 1); camY = Math.round(cy * PX) - (H >> 1);
      biome = cy < 3400 ? '#2a1c30' : cy < 6500 ? '#34242c' : '#14343e';
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.imageSmoothingEnabled = false;
      g.fillStyle = biome; g.fillRect(0, 0, W, H);
      streamGround();
      return { x: (camX + (W >> 1)) / PX, y: (camY + (H >> 1)) / PX };
    },
    // Queue scenery around the camera; `hidden` lists who must stay visible, the player first, and
    // scenery standing in one of the `holes` (rift portals) sinks away
    scenery(hidden, holes, chestOpen, chestDim) {
      if (!buckets) return;
      const x0 = camX / PX - 70, x1 = (camX + W) / PX + 70, y0 = camY / PX - 40, y1 = (camY + H) / PX + 110;
      for (let by = Math.floor(y0 / BUCKET); by <= y1 / BUCKET; by++) for (let bx = Math.floor(x0 / BUCKET); bx <= x1 / BUCKET; bx++) {
        for (const p of buckets.get(by * 64 + bx) || []) {
          if (p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) continue;
          let name = p.name, alpha = 1;
          const c = COVER[name];
          const sunk = holes.some((o) => Math.hypot(p.x - o.x, (p.y - o.y) * 1.35) < 80);
          if (c || sunk || p.fade < 0.99) {
            let goal = sunk ? 0 : 1;
            if (c) for (let i = 0; i < hidden.length; i++) { const f = hidden[i], dy = p.y - f.y; if (dy > 1 && dy < c[1] && Math.abs(p.x - f.x) < c[0]) goal = Math.min(goal, i ? 0.6 : 0.35); }
            p.fade += (goal - p.fade) * 0.12; alpha = p.fade;
          }
          if (p.chest) { if (chestOpen(p.chest)) name = 'chestOpen'; if (chestDim(p.chest)) alpha = 0.4; }
          const n = FRAMES[name];
          blit(n ? `${name}0~` : `${name}~`, p.x, p.y, alpha);
          queue.push({ y: p.y, name: n ? name + (Math.floor(time * 10 + p.seed * n) % n) : name, x: p.x, at: p.y, alpha, p });
        }
      }
    },
    shadow(x, y, rx, k = 0.45) { g.globalAlpha = k; g.fillStyle = '#07091a'; g.beginPath(); g.ellipse(X(x), Y(y), rx * PX, rx * PX * 0.36, 0, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1; },
    // Queue a sprite: `depth` decides what it stands in front of
    sprite(name, x, y, depth = y, alpha = 1) { queue.push({ y: depth, name, x, at: y, alpha }); },
    ground(name, x, y, alpha = 1, s = 1) { blit(name, x, y, alpha, s); g.globalAlpha = 1; },
    glow(colour, x, y, s = 1, alpha = 1) { g.globalCompositeOperation = 'lighter'; g.imageSmoothingEnabled = true; blit(`glow_${colour}`, x, y, alpha, s); g.imageSmoothingEnabled = false; g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; },
    ring(x, y, r, colour, alpha = 1, width = 1.5, dash = null, turn = 0) { g.save(); g.globalAlpha = alpha; g.strokeStyle = colour; g.lineWidth = width; if (dash) { g.setLineDash(dash); g.lineDashOffset = turn; } g.beginPath(); g.arc(X(x), Y(y), r * PX, 0, Math.PI * 2); g.stroke(); g.restore(); },
    area(x, y, r, colour, alpha) { g.globalAlpha = alpha; g.fillStyle = colour; g.beginPath(); g.arc(X(x), Y(y), r * PX, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1; },
    line(x0, y0, x1, y1, colour, width = 2, dash = null) { g.save(); g.strokeStyle = colour; g.lineWidth = width; if (dash) g.setLineDash(dash); g.beginPath(); g.moveTo(X(x0), Y(y0)); g.lineTo(X(x1), Y(y1)); g.stroke(); g.restore(); },
    // Hard-edged pixel disc for bolts, orbs and particles
    disc(x, y, r, colour, alpha = 1) {
      const cx = X(x), cy = Y(y), R = r * PX; if (cx < -30 || cy < -30 || cx > W + 30 || cy > H + 30) return;
      g.globalAlpha = alpha; g.fillStyle = colour;
      if (R < 1) g.fillRect(cx, cy, 1, 1); else for (let j = Math.ceil(-R); j <= R; j++) { const w = Math.round(Math.sqrt(R * R - j * j)); g.fillRect(cx - w, cy + j, w * 2 + 1, 1); }
      g.globalAlpha = 1;
    },
    // Jagged proton stream drawn on the pixel grid: a white core wrapped in coloured arcs
    beam(x0, y0, x1, y1, colour, full) {
      const ax = X(x0), ay = Y(y0), dx = X(x1) - ax, dy = Y(y1) - ay, len = Math.hypot(dx, dy); if (len < 3) return;
      const nx = -dy / len, ny = dx / len, step = Math.floor(time * 30);
      const strand = (seed, amp, widths) => {
        const n = Math.max(2, Math.round(len / 9));
        g.beginPath(); g.moveTo(ax, ay);
        for (let i = 1; i <= n; i++) { const o = i === n ? 0 : (hash(i, seed + step) - 0.5) * 2 * amp; g.lineTo(Math.round(ax + dx * i / n + nx * o), Math.round(ay + dy * i / n + ny * o)); }
        for (const [w, col, alpha] of widths) { g.lineWidth = w; g.strokeStyle = col; g.globalAlpha = alpha; g.stroke(); }
      };
      if (full) { strand(11, 8, [[1, colour, 0.75]]); strand(47, 6, [[1, colour, 0.9]]); }
      strand(3 + (x0 & 31), 2.6, [[full ? 5 : 3.5, colour, 0.55], [full ? 2.4 : 1.6, '#f4ffff', 1]]);
      g.globalAlpha = 1;
      if (full) for (let i = 0; i < 9; i++) { const a = i * 0.698 + step, r = 3 + hash(i, step) * 8; g.fillStyle = i & 1 ? colour : '#ffffff'; for (let q = 2; q < r; q++) g.fillRect(Math.round(ax + dx + Math.cos(a) * q), Math.round(ay + dy + Math.sin(a) * q), 1, 1); }
    },
    // Draw everything queued, back to front, then the firelight
    flush() {
      queue.sort((a, b) => a.y - b.y);
      for (const q of queue) blit(q.name, q.x, q.at, q.alpha);
      for (const { p } of queue) if (p && p.light) scene.glow(p.light.slice(5), p.x, p.y - p.lift, p.size * (0.94 + 0.06 * Math.sin(time * 9 + p.seed * 40)), 0.5 + 0.1 * Math.sin(time * 13 + p.seed * 90));
      g.globalAlpha = 1;
      return queue;
    },
    present(ctx, cssW, cssH) {
      const s = zoom / PX, w = W * s, h = H * s;
      ug.imageSmoothingEnabled = false; ug.drawImage(canvas, 0, 0, up.width, up.height);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(up, cssW / 2 - (W >> 1) * s, cssH / 2 - (H >> 1) * s, w, h);
    },
  };
  return scene;
}
