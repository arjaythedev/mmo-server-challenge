// The pack's display font (ui/ninja/font/font24x30.png, CC0): an 8 x 10 pixel font drawn three times over, printable
// ASCII from the space, 15 glyphs a row. Titles are drawn with it onto a canvas, outlined in ink, on whole pixels.

import { relativeTo } from '../core/assets.js';

const SHEET = relativeTo(import.meta.url).url('ninja/font/font24x30.png');
const COLS = 15, CW = 8, CH = 10, ART = 3, GAP = 1, SPACE = 4;

interface Glyph { x: number; y: number; l: number; w: number }

let glyphs: Map<number, Glyph> | null = null, mask: HTMLCanvasElement | null = null;

const img = new Image();
img.onload = () => {
  const c = document.createElement('canvas');
  c.width = img.width / ART;
  c.height = img.height / ART;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingEnabled = false;
  g.drawImage(img, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height).data, map = new Map<number, Glyph>();
  for (let i = 0; i < 95; i++) {
    const x = (i % COLS) * CW, y = Math.floor(i / COLS) * CH;
    let l = CW, r = -1;
    for (let yy = 0; yy < CH; yy++) for (let xx = 0; xx < CW; xx++) if (d[((y + yy) * c.width + x + xx) * 4 + 3]! > 0) { l = Math.min(l, xx); r = Math.max(r, xx); }
    map.set(32 + i, r < 0 ? { x, y, l: 0, w: SPACE } : { x, y, l, w: r - l + 1 });
  }
  glyphs = map;
  mask = c;
};
img.src = SHEET;

/** Whether the font has loaded. */
export const pixelFontReady = (): boolean => glyphs !== null;

/**
 * `text` in the display font on a canvas, `k` device pixels a font pixel, filled with `colour` and outlined in ink.
 * Null until the font has loaded, or for text it can't write.
 */
export function pixelText(text: string, colour: string, k: number, ink = '#141b1b'): HTMLCanvasElement | null {
  if (!glyphs || !mask) return null;
  const list = [...text].map((ch) => glyphs!.get(ch.charCodeAt(0)) ?? glyphs!.get(63)!);
  const w = list.reduce((a, g) => a + g.w + GAP, 0) - GAP + 2, h = CH + 3;
  if (w <= 2) return null;
  const shape = document.createElement('canvas');
  shape.width = w;
  shape.height = h;
  const s = shape.getContext('2d')!;
  let x = 1;
  for (const g of list) { s.drawImage(mask, g.x + g.l, g.y, g.w, CH, x, 1, g.w, CH); x += g.w + GAP; }
  const tint = (c: string) => {
    const t = document.createElement('canvas');
    t.width = w;
    t.height = h;
    const tg = t.getContext('2d')!;
    tg.drawImage(shape, 0, 0);
    tg.globalCompositeOperation = 'source-in';
    tg.fillStyle = c;
    tg.fillRect(0, 0, w, h);
    return t;
  };
  const edge = tint(ink), face = tint(colour), out = document.createElement('canvas');
  out.width = w * k;
  out.height = h * k;
  const o = out.getContext('2d')!;
  o.imageSmoothingEnabled = false;
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1], [0, 2], [1, 2], [-1, 2]] as const) o.drawImage(edge, dx * k, dy * k, w * k, h * k);
  o.drawImage(face, 0, 0, w * k, h * k);
  const dpr = devicePixelRatio || 1;
  out.style.width = `${(w * k) / dpr}px`;
  out.style.height = `${(h * k) / dpr}px`;
  return out;
}
