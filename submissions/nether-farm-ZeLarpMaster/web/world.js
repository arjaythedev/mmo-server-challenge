// World constants, the places, the optional terrain map and small helpers shared by the game rules and
// the drawing. Nothing here touches the DOM (loadTerrain reads one <meta> tag and fetches a file).

export const WORLD = 10000;
export const SPEED = 100;            // units per second (5 per tick, 20 ticks/s)
export const TICK_MS = 50;
export const AOI = 150;
export const HOTSPOT_PERIOD = 1200;  // ticks between hotspot jumps
export const HOTSPOT_JUMP = 3000;
export const USE_COOLDOWN_MS = 1000;

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const f32 = Math.fround;

// ---------------------------------------------------------------- terrain
// The server may ship a terrain.txt (400 lines of 400 hex digits, 25-unit cells; docs/CORE.md).
// The bridge serves the entry's data/ folder at /data/ and build.sh copies terrain.txt there when the
// entry has one, so we try /data/terrain.txt (the page's <meta name="terrain">) and fall back to the
// open map. Players walk on layer 0; a cell that allows another layer too is a platform (the
// lattice map's hotspot sites), drawn as a lit stone floor, and `terrain.platforms` lists them.
export const CELL = 25;
export const GRID = 400;

export const terrain = { grid: null, blocked: 0, platforms: [] };

export async function loadTerrain() {
  // Only when the page names one (<meta name="terrain" content="/data/terrain.txt">): for the open
  // map there is no request, and no 404 in the console.
  const m = document.querySelector('meta[name="terrain"]');
  const url = m && m.getAttribute('content');
  if (!url) return false;
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) return false;
    const lines = (await res.text()).split(/\r?\n/).filter((l) => /^[0-9a-fA-F]{400}$/.test(l));
    if (lines.length !== GRID) return false;
    const g = new Uint8Array(GRID * GRID);
    let blocked = 0;
    for (let r = 0; r < GRID; r++) {
      for (let c = 0; c < GRID; c++) {
        const m = parseInt(lines[r][c], 16);
        g[r * GRID + c] = m;
        if ((m & 1) === 0) blocked++;
      }
    }
    terrain.grid = g;
    terrain.blocked = blocked;
    terrain.platforms = findPlatforms(g);
    return true;
  } catch (e) {
    return false;
  }
}

// The connected groups of platform cells, as boxes {x0, y0, x1, y1} in world units (4-neighbour flood).
function findPlatforms(g) {
  const seen = new Uint8Array(g.length), out = [];
  for (let i = 0; i < g.length; i++) {
    if (seen[i] || !isPlatformMask(g[i])) continue;
    let c0 = GRID, c1 = 0, r0 = GRID, r1 = 0;
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const j = stack.pop(), c = j % GRID, r = (j / GRID) | 0;
      c0 = Math.min(c0, c); c1 = Math.max(c1, c); r0 = Math.min(r0, r); r1 = Math.max(r1, r);
      for (const k of [c > 0 ? j - 1 : -1, c < GRID - 1 ? j + 1 : -1, r > 0 ? j - GRID : -1, r < GRID - 1 ? j + GRID : -1]) {
        if (k >= 0 && !seen[k] && isPlatformMask(g[k])) { seen[k] = 1; stack.push(k); }
      }
    }
    out.push({ x0: c0 * CELL, y0: r0 * CELL, x1: (c1 + 1) * CELL, y1: (r1 + 1) * CELL });
  }
  return out;
}

// a cell that allows layer 0 and some other layer
const isPlatformMask = (m) => (m & 1) !== 0 && (m & 14) !== 0;

export function platformAt(cx, cy) {
  const g = terrain.grid;
  return !!g && isPlatformMask(g[cy * GRID + cx]);
}

const cellOf = (v) => clamp(Math.floor(f32(v / CELL)), 0, GRID - 1);

export function walkable(x, y) {
  const g = terrain.grid;
  if (!g) return true;
  return (g[cellOf(y) * GRID + cellOf(x)] & 1) !== 0;
}

// The movement rule of docs/CORE.md for `frac` of a tick: step, else slide along x, else along y.
export function stepTerrain(x, y, dx, dy, frac = 1) {
  const l = Math.hypot(dx, dy);
  if (!(l > 1e-6)) return [x, y];
  const ux = f32(dx / l), uy = f32(dy / l);
  const k = 5 * frac;
  const tx = clamp(x + k * ux, 0, WORLD), ty = clamp(y + k * uy, 0, WORLD);
  if (walkable(tx, ty)) return [tx, ty];
  if (ux !== 0 && walkable(tx, y)) return [tx, y];
  if (uy !== 0 && walkable(x, ty)) return [x, ty];
  return [x, y];
}

// ---------------------------------------------------------------- the places
// Fixed places of the world (they are the server's: docs in DESIGN.md). The church stands near the middle;
// the nine altars are a 3 x 3 grid and each has a market just outside the Blessing's radius.
export const CHURCH = { x: 5240, y: 5090 };
export const CASTLE = { x: 5000, y: 4820 };
export const ALTARS = [];
export const MARKETS = [];
for (const ax of [2000, 5000, 8000]) for (const ay of [2000, 5000, 8000]) {
  ALTARS.push({ x: ax, y: ay });
  MARKETS.push({ x: ax - 217, y: ay + 110, altar: ALTARS.length - 1 });
}

export function fmtNum(n) { return Math.round(n).toLocaleString('en-US'); }
export function fmtDist(u) { return u >= 1000 ? (u / 1000).toFixed(1) + 'k' : String(Math.round(u)); }
