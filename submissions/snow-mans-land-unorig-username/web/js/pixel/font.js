// A 5x7 bitmap font drawn with fillRect at buffer resolution, so text is as chunky as the art around it.
// Lowercase draws as caps. An unknown character draws as a narrow blank: names are server-sanitised to A-Z, 0-9,
// space, _ - . and every string in web/js is scanned for glyphs (font.test.mjs), so a player never needs a missing-glyph box.

export const GLYPH_H = 7;

const ROWS = {
  A: '.###. #...# #...# ##### #...# #...# #...#', B: '####. #...# #...# ####. #...# #...# ####.',
  C: '.###. #...# #.... #.... #.... #...# .###.', D: '####. #...# #...# #...# #...# #...# ####.',
  E: '##### #.... #.... ####. #.... #.... #####', F: '##### #.... #.... ####. #.... #.... #....',
  G: '.###. #...# #.... #.### #...# #...# .####', H: '#...# #...# #...# ##### #...# #...# #...#',
  I: '.###. ..#.. ..#.. ..#.. ..#.. ..#.. .###.', J: '..### ...#. ...#. ...#. ...#. #..#. .##..',
  K: '#...# #..#. #.#.. ##... #.#.. #..#. #...#', L: '#.... #.... #.... #.... #.... #.... #####',
  M: '#...# ##.## #.#.# #.#.# #...# #...# #...#', N: '#...# #...# ##..# #.#.# #..## #...# #...#',
  O: '.###. #...# #...# #...# #...# #...# .###.', P: '####. #...# #...# ####. #.... #.... #....',
  Q: '.###. #...# #...# #...# #.#.# #..#. .##.#', R: '####. #...# #...# ####. #.#.. #..#. #...#',
  S: '.#### #.... #.... .###. ....# ....# ####.', T: '##### ..#.. ..#.. ..#.. ..#.. ..#.. ..#..',
  U: '#...# #...# #...# #...# #...# #...# .###.', V: '#...# #...# #...# #...# #...# .#.#. ..#..',
  W: '#...# #...# #...# #.#.# #.#.# #.#.# .#.#.', X: '#...# #...# .#.#. ..#.. .#.#. #...# #...#',
  Y: '#...# #...# .#.#. ..#.. ..#.. ..#.. ..#..', Z: '##### ....# ...#. ..#.. .#... #.... #####',
  0: '.###. #...# #..## #.#.# ##..# #...# .###.', 1: '..#.. .##.. ..#.. ..#.. ..#.. ..#.. .###.',
  2: '.###. #...# ....# ...#. ..#.. .#... #####', 3: '##### ...#. ..#.. ...#. ....# #...# .###.',
  4: '...#. ..##. .#.#. #..#. ##### ...#. ...#.', 5: '##### #.... ####. ....# ....# #...# .###.',
  6: '..##. .#... #.... ####. #...# #...# .###.', 7: '##### ....# ...#. ..#.. .#... .#... .#...',
  8: '.###. #...# #...# .###. #...# #...# .###.', 9: '.###. #...# #...# .#### ....# ...#. .##..',
  '.': '..... ..... ..... ..... ..... .##.. .##..', ',': '..... ..... ..... ..... .##.. ..#.. .#...',
  '!': '..#.. ..#.. ..#.. ..#.. ..#.. ..... ..#..', '?': '.###. #...# ....# ...#. ..#.. ..... ..#..',
  ':': '..... .##.. .##.. ..... .##.. .##.. .....', "'": '..#.. ..#.. .#... ..... ..... ..... .....',
  '-': '..... ..... ..... ##### ..... ..... .....', '+': '..... ..#.. ..#.. ##### ..#.. ..#.. .....',
  '/': '....# ....# ...#. ..#.. .#... #.... #....', '%': '##..# ##..# ...#. ..#.. .#... #..## #..##',
  '(': '...#. ..#.. .#... .#... .#... ..#.. ...#.', ')': '.#... ..#.. ...#. ...#. ...#. ..#.. .#...',
  '#': '.#.#. .#.#. ##### .#.#. ##### .#.#. .#.#.', '·': '..... ..... ..... .##.. .##.. ..... .....',
  '_': '..... ..... ..... ..... ..... ..... #####', ';': '..... .##.. .##.. ..... .##.. ..#.. .#...',
  ' ': '... ... ... ... ... ... ...', // a narrow blank
};

// each glyph as { w, runs: [[x, y, len]] }, one run per horizontal stretch of lit pixels, so a row is one fillRect
const compile = (rows) => {
  const lines = rows.split(' '), runs = [];
  lines.forEach((r, y) => { for (const m of r.matchAll(/#+/g)) runs.push([m.index, y, m[0].length]); });
  return { w: lines[0].length, runs };
};
const GLYPHS = Object.fromEntries(Object.entries(ROWS).map(([ch, rows]) => [ch, compile(rows)]));
const glyph = (ch) => GLYPHS[ch] ?? GLYPHS[ch.toUpperCase()] ?? GLYPHS[' '];

// width in px: glyph widths plus a 1 px gap between glyphs, times scale
export function measure(text, scale = 1) {
  let w = 0, n = 0;
  for (const ch of text) { w += glyph(ch).w; n++; }
  return n ? (w + n - 1) * scale : 0;
}

// text broken at spaces into lines no wider than maxW px at scale 1 (a single word wider than that stays whole). A ' · '
// separator is a break of its own: a line that breaks there drops it, so no line starts or ends with a lone dot.
export function wrap(text, maxW) {
  const lines = [];
  text.split(' · ').forEach((part, i) => part.split(' ').forEach((word, j) => {
    const last = lines.length - 1, join = i && !j ? ' · ' : ' ';
    if (last >= 0 && measure(`${lines[last]}${join}${word}`) <= maxW) lines[last] += `${join}${word}`;
    else lines.push(word);
  }));
  return lines;
}

// text in at most n lines of balanced width: wrap() at the narrowest width (binary searched, at scale 1) that still gives
// n lines or fewer, so a 2-line text never wraps to 3 with one word left over
export function wrapTo(text, n) {
  let lo = Math.max(...text.split(' ').map((w) => measure(w))), hi = measure(text);
  while (lo < hi) { const mid = (lo + hi) >> 1; if (wrap(text, mid).length <= n) hi = mid; else lo = mid + 1; }
  return wrap(text, lo);
}

function pass(g, text, x, y, s, color) {
  g.fillStyle = color;
  for (const ch of text) {
    const gl = glyph(ch);
    for (const [rx, ry, len] of gl.runs) g.fillRect(x + rx * s, y + ry * s, len * s, s);
    x += (gl.w + 1) * s;
  }
}

const RING = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

// (x, y) is the top of the text; align moves x to its left, centre or right edge. Returns the fill's width
// (outline and shadow overhang it by one scaled pixel). The shadow drops one pixel further when there is an outline.
export function drawText(g, text, x, y, { scale = 1, color = '#fff', outline = null, shadow = null, align = 'left' } = {}) {
  const w = measure(text, scale);
  if (align === 'center') x -= Math.floor(w / 2);
  else if (align === 'right') x -= w;
  g.textHook?.(text, x, y, scale, color, outline); // tests record pixel text here; a real context has none
  if (shadow) { const d = (outline ? 2 : 1) * scale; pass(g, text, x + d, y + d, scale, shadow); }
  if (outline) for (const [dx, dy] of RING) pass(g, text, x + dx * scale, y + dy * scale, scale, outline);
  pass(g, text, x, y, scale, color);
  return w;
}
