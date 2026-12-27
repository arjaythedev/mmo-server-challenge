// Words drawn in the world (names, numbers, the arrow to the Alpha, speech) in the HUD's pixel font, m5x7, ringed in
// the HUD's ink. Every font pixel is a whole number of screen pixels and every label lands on a whole screen pixel, so
// the letters stay sharp. Each label is drawn once into a small canvas and kept, so a frame only copies it.

import { relativeTo } from '../core/assets.js';
import type { Painter } from './painter.js';

const FONT = 'm5x7', TOP = 9, BOTTOM = 2, LINE = 9, INK = '#2c1c19', PAPER = '#f3e6c8', BUBBLE_W = 120, KEEP = 300;
export interface MarkGlyph { x: number; w: number }
export interface MarksMeta { _comment?: string; image: string; height: number; glyphs: Partial<Record<string, MarkGlyph>> }
interface Marks extends MarksMeta { img: HTMLImageElement; split: RegExp }
interface Kept { c: HTMLCanvasElement; w: number; h: number; base?: number; tip?: number }
type Run = { mark: MarkGlyph; w: number; s?: undefined } | { s: string; w: number; mark?: undefined };

const RING = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

const kept = new Map<string, Kept>(), measure = document.createElement('canvas').getContext('2d')!;
let ready = false, asked = false, marks: Marks | null = null;
let text: TextSize = { basePx: () => 1, larger: () => false };

/** The size words follow, handed over by main.ts: the HUD's text pixel in CSS px before Larger text, and whether that is on. */
export interface TextSize { basePx(): number; larger(): boolean }

export function useTextSize(size: TextSize): void { text = size; }

const own = relativeTo(import.meta.url);

/** The marks the font lacks (marks.png beside this module, laid out in marks.json), as assets for main.ts to load. */
export const marksArt = { marks: own.json<MarksMeta>('marks.json'), markSheet: own.png('marks.png') };

/** The marks the font lacks, loaded; words wait for them like for the font. */
export function useMarks(img: HTMLImageElement, meta: MarksMeta): void {
  const chars = Object.keys(meta.glyphs).map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  marks = { img, ...meta, split: new RegExp(`(${chars})`) };
  kept.clear();
}

/** One font pixel in CSS px for text in the world: whole screen pixels, about three quarters of the HUD's, one more with Larger text. */
export const labelPx = (dpr: number): number => Math.max(1, Math.floor(text.basePx() * dpr * 0.75) + (text.larger() ? 1 : 0)) / dpr;

const snap = (v: number, dpr: number): number => Math.round(v * dpr) / dpr;

function fontReady(): boolean {
  if (!marks) return false;
  if (ready || document.fonts.check(`16px ${FONT}`)) return (ready = true);
  if (!asked) { asked = true; document.fonts.load(`16px ${FONT}`).finally(() => { ready = true; }); }
  return false;
}

function keep(key: string, make: () => Kept): Kept | null {
  let s = kept.get(key);
  if (s) { kept.delete(key); kept.set(key, s); return s; }
  if (!fontReady()) return null;
  s = make();
  kept.set(key, s);
  if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  return s;
}

function canvas(w: number, h: number, d: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w * d;
  c.height = h * d;
  return c;
}

/** The text cut into runs of the font's letters and the marks drawn here, each with its width in font pixels. */
function runs(text: string): Run[] {
  measure.font = `16px ${FONT}`;
  return text.split(marks!.split).filter(Boolean).map((s): Run => (marks!.glyphs[s] ? { mark: marks!.glyphs[s], w: marks!.glyphs[s].w } : { s, w: Math.round(measure.measureText(s).width) }));
}

/** Text in a colour, ringed in ink, centred on x with its baseline on y; scale makes each font pixel bigger. */
export function label(g: Painter, text: string, x: number, y: number, colour: string, scale = 1): void {
  const dpr = g.getTransform().a, d = Math.round(labelPx(dpr) * scale * dpr);
  const s = keep(`${d}|${dpr}|${colour}|${text}`, () => {
    const list = runs(text), w = list.reduce((a, r) => a + r.w, 0) - (list.at(-1)?.s ? 1 : 0), h = TOP + BOTTOM + 2;
    const fill = canvas(w + 2, h, d), fg = fill.getContext('2d')!;
    fg.fillStyle = colour;
    fg.font = `${16 * d}px ${FONT}`;
    let at = 1;
    const placed: [MarkGlyph, number][] = [];
    for (const r of list) {
      if (r.s) fg.fillText(r.s, at * d, (1 + TOP) * d);
      else placed.push([r.mark!, at]);
      at += r.w;
    }
    if (placed.length) fg.drawImage(tinted(placed, w + 2, h, d, colour), 0, 0);
    const ink = canvas(w + 2, h, d), ig = ink.getContext('2d')!;
    ig.drawImage(fill, 0, 0);
    ig.globalCompositeOperation = 'source-in';
    ig.fillStyle = INK;
    ig.fillRect(0, 0, ink.width, ink.height);
    const out = canvas(w + 2, h, d), og = out.getContext('2d')!;
    for (const [dx, dy] of RING) og.drawImage(ink, dx * d, dy * d);
    og.drawImage(fill, 0, 0);
    return { c: out, w: out.width / dpr, h: out.height / dpr, base: ((1 + TOP) * d) / dpr };
  });
  if (!s) return;
  g.imageSmoothingEnabled = false;
  g.drawImage(s.c, snap(x - s.w / 2, dpr), snap(y - s.base!, dpr), s.w, s.h);
}

/** The marks at their places in the text, in its colour, on a canvas the size of the label. */
function tinted(placed: [MarkGlyph, number][], w: number, h: number, d: number, colour: string): HTMLCanvasElement {
  const c = canvas(w, h, d), g = c.getContext('2d')!, mh = marks!.height;
  g.imageSmoothingEnabled = false;
  for (const [m, at] of placed) g.drawImage(marks!.img, m.x, 0, m.w, mh, at * d, (1 + TOP - mh) * d, m.w * d, mh * d);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = colour;
  g.fillRect(0, 0, c.width, c.height);
  return c;
}

/** The words in lines of at most max font pixels, and at most `most` lines, the last cut short with dots. */
function wrap(text: string, max: number, most: number): string[] {
  const wide = (s: string): number => measure.measureText(s).width - 1, lines = [''];
  for (const word of text.split(/\s+/)) {
    const next = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (wide(next) <= max || !lines.at(-1)) lines[lines.length - 1] = next;
    else if (lines.length < most) lines.push(word);
    else { lines[lines.length - 1] += '...'; break; }
  }
  return lines.map((l) => { while (wide(l) > max && l.length > 4) l = `${l.slice(0, -4)}...`; return l; });
}

/** A speech bubble with its tail's tip at (x, y): paper in an ink rim, the words in up to three lines. */
export function bubble(g: Painter, text: string, x: number, y: number): void {
  const dpr = g.getTransform().a, d = Math.round(labelPx(dpr) * dpr);
  const s = keep(`b|${d}|${dpr}|${text}`, () => {
    measure.font = `16px ${FONT}`;
    const lines = wrap(text, BUBBLE_W, 3), widths = lines.map((l) => Math.round(measure.measureText(l).width) - 1);
    const W = Math.max(...widths) + 8, H = LINE * lines.length + 4, m = Math.floor(W / 2);
    const c = canvas(W, H + 2, d), cg = c.getContext('2d')!;
    const dot = (colour: string, i: number, j: number, w = 1, h = 1): void => { cg.fillStyle = colour; cg.fillRect(i * d, j * d, w * d, h * d); };
    dot(PAPER, 1, 1, W - 2, H - 2);
    dot(INK, 1, 0, W - 2); dot(INK, 1, H - 1, W - 2); dot(INK, 0, 1, 1, H - 2); dot(INK, W - 1, 1, 1, H - 2);
    dot(PAPER, m - 1, H - 1, 3); dot(PAPER, m, H);
    dot(INK, m - 1, H); dot(INK, m + 1, H); dot(INK, m, H + 1);
    cg.fillStyle = INK;
    cg.font = `${16 * d}px ${FONT}`;
    lines.forEach((l, i) => cg.fillText(l, Math.floor((W - widths[i]) / 2) * d, (2 + 7 + i * LINE) * d));
    return { c, w: c.width / dpr, h: c.height / dpr, tip: ((m + 0.5) * d) / dpr };
  });
  if (!s) return;
  g.imageSmoothingEnabled = false;
  g.drawImage(s.c, snap(x - s.tip!, dpr), snap(y - s.h, dpr), s.w, s.h);
}
