import { GRID } from '../../world/grid.js';
import type { Point } from '../../content/data.js';
import { painterOf, type Painter } from '../../render/painter.js';

const U = 25, SEA = '#2a6fb0', SIDE = 2500;
const PAL = { o: '#1b1418', y: '#ffd95e', b: '#cfe3ff' };

export interface MarkerJson {
  cell: number;
  headings: number;
  turning: Record<string, number>;
  still: Record<string, [col: number, row: number]>;
  glyphs: Record<string, [x: number, y: number, w: number, h: number]>;
}

export interface Markers extends MarkerJson { img: CanvasImageSource }

/** A marker from markers.png (the turning ones at the nearest of 16 headings), drawn centred on p in q-sized pixels. */
export function blitMarker(m: Markers, g: Painter, shape: string, angle: number, [cx, cy]: Point, q: number): void {
  const n = m.cell, at: [number, number] = m.still[shape] ?? [Math.round((angle / (Math.PI * 2)) * m.headings) & (m.headings - 1), m.turning[shape]!];
  g.drawImage(m.img, at[0] * n, at[1] * n, n, n, Math.round(cx - (n * q) / 2), Math.round(cy - (n * q) / 2), n * q, n * q);
}

/** A name on the full map, in game units, in a colour (a clan's) or cream. */
export interface MapLabel { name: string; x: number; y: number; colour?: string }

export interface MapSpot { x: number; y: number }

/**
 * Something another feature marks on the maps (map.mark), in game units: a dot (`dot`, the default), a ring of
 * `radius` units (`ring`), or a marker from markers.png by name (`star`, `next`, a glyph). A label shows on the full map.
 */
export interface MapMark { x: number; y: number; kind?: string; colour?: string; label?: string; radius?: number }

export interface DrawOptions {
  cells?: number;
  box: number;
  me?: MapSpot & { angle: number };
  center?: MapSpot;
  /** The Moon Shrine and its ring, pulsing; pointed at from the corner map's edge when it is off it. */
  shrine?: (MapSpot & { radius: number }) | null;
  /** The clan colour flying over each of the 16 regions ('' none), washed over the full map. */
  banners?: readonly string[] | null;
  marks?: readonly MapMark[];
  goal?: readonly [number, number];
  now: number;
}

/**
 * The island as tools/ninja/build.mjs charts it (chart.png, two pixels a cell, the clans' lands tinted), drawn at a
 * whole number of screen pixels a cell where it can be. The markers are markers.png (see markers.json).
 */
export class Maps {
  constructor(readonly image: CanvasImageSource, readonly markers: Markers, readonly labels: readonly MapLabel[]) {}

  /**
   * cells: about how many cells across to show around you, or the whole island when left out. box: the CSS px to use.
   * The whole island scales to box; a closer view fills box exactly, rounding its scale up so cells stay whole pixels.
   */
  draw(c: HTMLCanvasElement, { cells = GRID, box, me, center = me, shrine, banners, marks = [], goal, now }: DrawOptions): void {
    const dpr = devicePixelRatio || 1, big = cells === GRID, fit = (box * dpr) / cells;
    const n = big ? fit : Math.max(1, Math.ceil(fit)), D = big ? Math.round(n * cells) : Math.round(box * dpr);
    if (!big) cells = D / n;
    if (c.width !== D) {
      c.width = c.height = D;
      c.style.width = c.style.height = `${D / dpr}px`;
    }
    const g = painterOf(c);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.imageSmoothingEnabled = false;
    const clamp = (v: number) => Math.min(GRID - cells, Math.max(0, v));
    const x0 = big || !center ? 0 : Math.round(clamp(center.x / U - cells / 2) * n) / n, y0 = big || !center ? 0 : Math.round(clamp(center.y / U - cells / 2) * n) / n;
    g.fillStyle = SEA;
    g.fillRect(0, 0, D, D);
    g.drawImage(this.image, -x0 * n, -y0 * n, GRID * n, GRID * n);
    const q = Math.max(2, Math.round(n * (big ? 1.4 : 1)));
    const at = (x: number, y: number): Point => [(x / U - x0) * n, (y / U - y0) * n], inside = ([x, y]: Point, m = 0) => x >= -m && y >= -m && x <= D + m && y <= D + m;

    if (big && banners) {
      g.globalAlpha = 0.16;
      banners.forEach((colour, r) => {
        if (!colour) return;
        const [x, y] = at((r % 4) * SIDE, Math.floor(r / 4) * SIDE), s = (SIDE / U) * n;
        g.fillStyle = colour;
        g.fillRect(Math.round(x), Math.round(y), Math.round(s), Math.round(s));
      });
      g.globalAlpha = 1;
    }
    if (big && goal && me) {
      const [x, y] = at(me.x, me.y), [tx, ty] = at(goal[0], goal[1]);
      const steps = Math.ceil(Math.hypot(tx - x, ty - y) / (9 * dpr));
      for (let i = 1; i < steps; i++) {
        const a = Math.round(x + (tx - x) * i / steps), b = Math.round(y + (ty - y) * i / steps);
        g.fillStyle = '#132431';
        g.fillRect(a - 3 * dpr, b - 3 * dpr, 6 * dpr, 6 * dpr);
        g.fillStyle = '#78ffe0';
        g.fillRect(a - 2 * dpr, b - 2 * dpr, 4 * dpr, 4 * dpr);
      }
      ring(g, [tx, ty], 18 * dpr, dpr, PAL.o, 5);
      ring(g, [tx, ty], 17 * dpr, dpr, '#78ffe0', 3);
    }
    if (big) for (const l of this.labels) label(g, l.name, at(l.x, l.y), Math.max(12 * dpr, D / 36), l.colour);

    for (const m of marks) {
      const p = at(m.x, m.y), kind = m.kind ?? 'dot', colour = m.colour ?? PAL.b;
      if (kind === 'ring') {
        const r = Math.max(((m.radius ?? 100) / U) * n, 3 * q);
        if (!inside(p, r)) continue;
        ring(g, p, r, q, PAL.o, 3);
        ring(g, p, r, q, colour);
      } else if (kind === 'dot') {
        const s = 2 * q;
        if (!inside(p, s)) continue;
        g.fillStyle = PAL.o;
        g.fillRect(Math.round(p[0] - s / 2) - q, Math.round(p[1] - s / 2) - q, s + 2 * q, s + 2 * q);
        g.fillStyle = colour;
        g.fillRect(Math.round(p[0] - s / 2), Math.round(p[1] - s / 2), s, s);
      } else if (inside(p, 8 * q)) {
        if (this.markers.glyphs[kind]) this.glyph(g, kind, p, q);
        else this.blit(g, kind, 0, p, q);
      }
      if (big && m.label && inside(p)) label(g, m.label, [p[0], p[1] - 6 * q], Math.max(10 * dpr, D / 48), m.colour);
    }

    if (shrine) {
      const p = at(shrine.x, shrine.y), r = Math.max((shrine.radius / U) * n, 8 * q), t = (now % 1400) / 1400;
      if (inside(p, r)) {
        ring(g, p, r + t * r * 0.8, q, `rgb(255 217 94 / ${0.9 * (1 - t)})`);
        ring(g, p, r, q, PAL.o, 3);
        ring(g, p, r, q, PAL.y);
        this.blit(g, 'star', 0, p, q);
      }
      if (!inside(p)) this.pointTo(g, p, D, q, 'pointer');
    }

    if (me) {
      const p = at(me.x, me.y), t = (now % 1600) / 1600;
      ring(g, p, (4 + t * 7) * q, q, `rgb(255 255 255 / ${0.6 * (1 - t)})`);
      this.blit(g, 'you', me.angle, p, q);
    }
  }

  /** An arrow at the edge of the map, pointing at p off it. */
  pointTo(g: Painter, p: Point, D: number, q: number, shape: string): void {
    const a = Math.atan2(p[1] - D / 2, p[0] - D / 2), m = 6 * q;
    const d = Math.min((D / 2 - m) / Math.abs(Math.cos(a) || 1e-6), (D / 2 - m) / Math.abs(Math.sin(a) || 1e-6));
    this.blit(g, shape, a, [D / 2 + Math.cos(a) * d, D / 2 + Math.sin(a) * d], q);
  }

  blit(g: Painter, shape: string, angle: number, at: Point, q: number): void { blitMarker(this.markers, g, shape, angle, at, q); }

  /** A map glyph from markers.png at its own size, centred on p, each of its pixels q square. */
  glyph(g: Painter, name: string, [cx, cy]: Point, q: number): void {
    const [x, y, w, h] = this.markers.glyphs[name]!;
    g.drawImage(this.markers.img, x, y, w, h, Math.round(cx - (w * q) / 2), Math.round(cy - (h * q) / 2), w * q, h * q);
  }
}

/** A name across the full map in the HUD's display face, cream (or a clan's colour) ringed in ink, on whole pixels. */
function label(g: Painter, text: string, [x, y]: Point, size: number, colour = '#f6e3b0'): void {
  const k = Math.max(1, Math.round(size / 12));
  g.save();
  g.font = `${16 * k}px m5x7`;
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  const left = Math.round(x - g.measureText(text).width / 2), base = Math.round(y) + 4 * k;
  g.fillStyle = 'rgb(28 18 14 / 0.9)';
  for (const [dx, dy] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) g.fillText(text, left + dx! * k, base + dy! * k);
  g.fillStyle = colour;
  g.fillText(text, left, base);
  g.restore();
}

/** A circle of square pixels, w pixels thick. */
function ring(g: Painter, [cx, cy]: Point, r: number, q: number, colour: string, w = 1): void {
  g.fillStyle = colour;
  const steps = Math.max(24, Math.ceil((Math.PI * 2 * r) / q)), seen = new Set<number>();
  for (let k = 0; k < w; k++) {
    const rr = r + (k - (w - 1) / 2) * q;
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2, x = Math.round((cx + Math.cos(a) * rr) / q), y = Math.round((cy + Math.sin(a) * rr) / q), key = x * 65536 + y;
      if (seen.has(key)) continue;
      seen.add(key);
      g.fillRect(x * q, y * q, q, q);
    }
  }
}
