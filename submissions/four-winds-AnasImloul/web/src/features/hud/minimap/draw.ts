// The minimap's marks, in art pixels on its canvas: a dot, a ring, a crescent for the shrine, an arrow pinned to the
// edge for something off the map, and you.

export type G = CanvasRenderingContext2D;

const INK = '#141b1b';

/** A square dot `r` art pixels across with an ink edge, at whole pixels. */
export function dot(g: G, x: number, y: number, r: number, colour: string, p: number): void {
  const s = Math.round(r) * p, x0 = Math.round(x - s / 2), y0 = Math.round(y - s / 2);
  g.fillStyle = INK;
  g.fillRect(x0 - p, y0 - p, s + 2 * p, s + 2 * p);
  g.fillStyle = colour;
  g.fillRect(x0, y0, s, s);
}

export function ring(g: G, x: number, y: number, r: number, colour: string, p: number, alpha = 1): void {
  g.globalAlpha = alpha;
  g.lineWidth = p;
  g.strokeStyle = colour;
  g.beginPath();
  g.arc(x, y, Math.max(p, r), 0, Math.PI * 2);
  g.stroke();
  g.globalAlpha = 1;
}

/** The Moon Shrine: a gold crescent, `r` art pixels. */
export function moon(g: G, x: number, y: number, r: number, p: number, glow: number): void {
  const R = r * p;
  g.fillStyle = `rgba(255, 225, 141, ${0.25 * glow})`;
  g.beginPath();
  g.arc(x, y, R * 1.9, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = INK;
  g.beginPath();
  g.arc(x, y, R + p, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#ffd95e';
  g.beginPath();
  g.arc(x, y, R, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = INK;
  g.beginPath();
  g.arc(x + R * 0.45, y - R * 0.35, R * 0.75, 0, Math.PI * 2);
  g.fill();
}

/** An arrow at the map's edge (a circle of radius `rim` round the centre) pointing at something off it. */
export function edgeArrow(g: G, cx: number, cy: number, rim: number, angle: number, colour: string, p: number, size = 4): void {
  const x = cx + Math.cos(angle) * rim, y = cy + Math.sin(angle) * rim, s = size * p;
  g.save();
  g.translate(Math.round(x), Math.round(y));
  g.rotate(angle);
  g.fillStyle = INK;
  g.beginPath();
  g.moveTo(s + p * 1.5, 0);
  g.lineTo(-s - p, -s - p * 1.5);
  g.lineTo(-s - p, s + p * 1.5);
  g.closePath();
  g.fill();
  g.fillStyle = colour;
  g.beginPath();
  g.moveTo(s, 0);
  g.lineTo(-s, -s);
  g.lineTo(-s, s);
  g.closePath();
  g.fill();
  g.restore();
}

/** You: an arrow the way you face (0 down, 1 left, 2 right, 3 up), in your clan's colour. */
export function you(g: G, x: number, y: number, facing: number, colour: string, p: number): void {
  const a = [Math.PI / 2, Math.PI, 0, -Math.PI / 2][facing & 3]!;
  g.save();
  g.translate(Math.round(x), Math.round(y));
  g.rotate(a);
  const tri = (s: number, fill: string) => { g.fillStyle = fill; g.beginPath(); g.moveTo(s * 1.4, 0); g.lineTo(-s, -s); g.lineTo(-s * 0.4, 0); g.lineTo(-s, s); g.closePath(); g.fill(); };
  tri(4.5 * p, INK);
  tri(3 * p, colour);
  g.restore();
  g.fillStyle = '#ffffff';
  g.fillRect(Math.round(x - p / 2), Math.round(y - p / 2), p, p);
}

/** The island's picture, one pixel a cell, from the terrain's own minimap or, failing that, its layer bits. */
export function islandPicture(t: { mask?: Uint8Array; minimap?: (g: CanvasRenderingContext2D) => ImageData }, grid: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = grid;
  const g = c.getContext('2d')!;
  if (typeof t.minimap === 'function') { g.putImageData(t.minimap(g), 0, 0); return c; }
  const img = g.createImageData(grid, grid), m = t.mask;
  for (let i = 0; i < grid * grid; i++) {
    const v = m?.[i] ?? 1, c3 = v & 1 ? (v & 2 ? [150, 90, 60] : [116, 163, 52]) : v & 4 ? [84, 135, 137] : v & 8 ? [240, 103, 51] : [43, 54, 49];
    img.data.set([c3[0]!, c3[1]!, c3[2]!, 255], i * 4);
  }
  g.putImageData(img, 0, 0);
  return c;
}
