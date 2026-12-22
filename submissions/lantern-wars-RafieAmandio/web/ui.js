// Pixel UI: our own 5 px bitmap font (CC0, see CREDITS.md), 9-slice panels from the kit corner,
// keycaps. Everything draws into the low-res game buffer, so it scales with the world.
const GLYPHS = {
  A: ['.#.', '#.#', '###', '#.#', '#.#'], B: ['##.', '#.#', '##.', '#.#', '##.'], C: ['.##', '#..', '#..', '#..', '.##'],
  D: ['##.', '#.#', '#.#', '#.#', '##.'], E: ['###', '#..', '##.', '#..', '###'], F: ['###', '#..', '##.', '#..', '#..'],
  G: ['.##', '#..', '#.#', '#.#', '.##'], H: ['#.#', '#.#', '###', '#.#', '#.#'], I: ['###', '.#.', '.#.', '.#.', '###'],
  J: ['..#', '..#', '..#', '#.#', '.#.'], K: ['#.#', '#.#', '##.', '#.#', '#.#'], L: ['#..', '#..', '#..', '#..', '###'],
  M: ['#...#', '##.##', '#.#.#', '#...#', '#...#'], N: ['#..#', '##.#', '#.##', '#..#', '#..#'], O: ['.#.', '#.#', '#.#', '#.#', '.#.'],
  P: ['##.', '#.#', '##.', '#..', '#..'], Q: ['.#.', '#.#', '#.#', '##.', '.##'], R: ['##.', '#.#', '##.', '#.#', '#.#'],
  S: ['.##', '#..', '.#.', '..#', '##.'], T: ['###', '.#.', '.#.', '.#.', '.#.'], U: ['#.#', '#.#', '#.#', '#.#', '###'],
  V: ['#.#', '#.#', '#.#', '#.#', '.#.'], W: ['#...#', '#...#', '#.#.#', '##.##', '#...#'], X: ['#.#', '#.#', '.#.', '#.#', '#.#'],
  Y: ['#.#', '#.#', '.#.', '.#.', '.#.'], Z: ['###', '..#', '.#.', '#..', '###'],
  0: ['###', '#.#', '#.#', '#.#', '###'], 1: ['.#.', '##.', '.#.', '.#.', '###'], 2: ['##.', '..#', '.#.', '#..', '###'],
  3: ['##.', '..#', '.#.', '..#', '##.'], 4: ['#.#', '#.#', '###', '..#', '..#'], 5: ['###', '#..', '##.', '..#', '##.'],
  6: ['.##', '#..', '###', '#.#', '###'], 7: ['###', '..#', '.#.', '.#.', '.#.'], 8: ['###', '#.#', '###', '#.#', '###'],
  9: ['###', '#.#', '###', '..#', '##.'],
  '.': ['.', '.', '.', '.', '#'], ',': ['.', '.', '.', '#', '#'], ':': ['.', '#', '.', '#', '.'], '!': ['#', '#', '#', '.', '#'],
  '?': ['##.', '..#', '.#.', '...', '.#.'], '-': ['...', '...', '###', '...', '...'], '+': ['...', '.#.', '###', '.#.', '...'],
  '/': ['..#', '..#', '.#.', '#..', '#..'], "'": ['#', '#', '.', '.', '.'], '(': ['.#', '#.', '#.', '#.', '.#'], ')': ['#.', '.#', '.#', '.#', '#.'],
  '*': ['...', '#.#', '.#.', '#.#', '...'], '%': ['#.#', '..#', '.#.', '#..', '#.#'], '>': ['#..', '.#.', '..#', '.#.', '#..'],
  '<': ['..#', '.#.', '#..', '.#.', '..#'], '=': ['...', '###', '...', '###', '...'], '#': ['#.#', '###', '#.#', '###', '#.#'],
  ' ': ['..', '..', '..', '..', '..'], _: ['...', '...', '...', '...', '###'],
};
const FONT = Object.fromEntries(Object.entries(GLYPHS).map(([c, rows]) => [c, { w: rows[0].length, px: rows.flatMap((r, y) => [...r].map((ch, x) => ch === '#' ? [x, y] : null).filter(Boolean)) }]));
export const INK = '#0d142e', FILL = '#0e173e', HI = '#253868', AMBER = '#f5b83b', TEXT = '#dfe6ff', DIM = '#8e93b3';

// "[J]" in text draws a keycap
const tokens = s => String(s).toUpperCase().split(/(\[[^\]]+\])/).filter(Boolean);
export function textW(s, k = 1) {
  let w = 0;
  for (const t of tokens(s)) {
    if (t[0] === '[' && t.length > 2) { w += capW(t.slice(1, -1)) + 2; continue; }
    for (const ch of t) w += ((FONT[ch] || FONT['?']).w + 1) * k;
  }
  return Math.max(0, w - k);
}
function glyphs(x, s, y, c, k, out) {
  for (const ch of s) {
    const g = FONT[ch] || FONT['?'];
    out.fillStyle = c;
    for (const [gx, gy] of g.px) out.fillRect(x + gx * k, y + gy * k, k, k);
    x += (g.w + 1) * k;
  }
  return x;
}
// text with a 1 px ink shadow; align: 0 left, 0.5 centre, 1 right. Returns the width.
export function text(g, s, x, y, c = TEXT, { align = 0, k = 1, shadow = true } = {}) {
  const w = textW(s, k);
  x = Math.round(x - w * align); y = Math.round(y);
  for (const t of tokens(s)) {
    if (t[0] === '[' && t.length > 2) { x += keycap(g, t.slice(1, -1), x, y - 2) + 2; continue; }
    if (shadow) glyphs(x, t, y + k, INK, k, g);
    x = glyphs(x, t, y, c, k, g);
  }
  return w;
}
// wrap to lines no wider than w
export function wrap(s, w) {
  const out = []; let line = '';
  for (const word of String(s).split(' ')) { const t = line ? line + ' ' + word : word; if (textW(t) > w && line) { out.push(line); line = word; } else line = t; }
  if (line) out.push(line);
  return out;
}
const capW = s => Math.max(7, textW(s) + 4);
export function keycap(g, s, x, y) {
  const w = capW(s);
  g.fillStyle = INK; g.fillRect(x, y, w, 9);
  g.fillStyle = '#3a4f8c'; g.fillRect(x + 1, y, w - 2, 8);
  g.fillStyle = HI; g.fillRect(x + 1, y + 6, w - 2, 2);
  g.fillStyle = '#5a6fae'; g.fillRect(x + 1, y, w - 2, 1);
  glyphs(x + 2, String(s).toUpperCase(), y + 1, '#eef2ff', 1, g);
  return w;
}

// 9-slice panel from the 17 x 16 kit corner (top-left); the other corners are mirrors, edges repeat it
let C = null;
export function initPanel(corner) {
  const cnv = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const mk = (sx, sy) => { const c = cnv(17, 16), x = c.getContext('2d'); x.translate(sx < 0 ? 17 : 0, sy < 0 ? 16 : 0); x.scale(sx, sy); x.drawImage(corner, 0, 0); return c; };
  C = { tl: mk(1, 1), tr: mk(-1, 1), bl: mk(1, -1), br: mk(-1, -1), img: corner };
}
export function panel(g, x, y, w, h) {
  x = Math.round(x); y = Math.round(y); w = Math.max(34, Math.round(w)); h = Math.max(32, Math.round(h));
  g.fillStyle = FILL; g.fillRect(x + 3, y + 3, w - 6, h - 6);
  // edges: the corner's straight runs (top edge = column 15, left edge = row 12), repeated
  for (let i = 17; i < w - 17; i++) { g.drawImage(C.img, 15, 0, 1, 7, x + i, y, 1, 7); g.save(); g.translate(0, y * 2 + h); g.scale(1, -1); g.drawImage(C.img, 15, 0, 1, 7, x + i, y, 1, 7); g.restore(); }
  for (let j = 16; j < h - 16; j++) { g.drawImage(C.img, 0, 12, 7, 1, x, y + j, 7, 1); g.save(); g.translate(x * 2 + w, 0); g.scale(-1, 1); g.drawImage(C.img, 0, 12, 7, 1, x, y + j, 7, 1); g.restore(); }
  g.drawImage(C.tl, x, y); g.drawImage(C.tr, x + w - 17, y); g.drawImage(C.bl, x, y + h - 16); g.drawImage(C.br, x + w - 17, y + h - 16);
}
// a small flat plate for world popups: ink outline, navy fill
export function plate(g, x, y, w, h) { g.fillStyle = INK; g.fillRect(x, y, w, h); g.fillStyle = FILL; g.fillRect(x + 1, y + 1, w - 2, h - 2); g.fillStyle = HI; g.fillRect(x + 1, y + 1, w - 2, 1); }
