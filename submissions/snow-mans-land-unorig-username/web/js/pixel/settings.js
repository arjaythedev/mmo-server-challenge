// Picture settings: which CRT preset and whether the TV edge shows, kept in localStorage, and the pixel menu that picks
// them (Esc or P in play). Missing, blocked or junk storage gives the default.
import { PRESETS } from './crt.js';
import { drawText, measure, GLYPH_H } from './font.js';

const KEY = 'sml-picture', NAMES = Object.keys(PRESETS);
const fresh = () => ({ preset: 'Punchy', frame: true });

export function loadSettings(store) {
  const s = fresh();
  let o;
  try { o = JSON.parse(store?.getItem(KEY) || '{}'); } catch { return s; }
  if (!o || typeof o !== 'object') return s;
  if (NAMES.includes(o.preset)) s.preset = o.preset;
  if (typeof o.frame === 'boolean') s.frame = o.frame;
  return s;
}

export function saveSettings(store, s) {
  try { store?.setItem(KEY, JSON.stringify({ preset: s.preset, frame: s.frame })); } catch { /* blocked storage: the pick lasts this session */ }
}

// the menu's rows: the five presets, then the frame toggle
export const menuRows = (s) => [...NAMES, `TV frame: ${s.frame ? 'on' : 'off'}`];

// the settings after picking row i
export const pickRow = (s, i) => (i < NAMES.length ? { ...s, preset: NAMES[i] } : { ...s, frame: !s.frame });

const NAVY = '#1d2244', NAVY_HI = '#34407a', INK = '#12202b', DIM = '#9fb3d9', GOLD = '#ffd447';

// the menu centred on a w x h window at q device px per pixel; sel is the highlighted row, level the CRT's degrade
// level. Returns each row's box in device px, for mouse picks.
export function drawMenu(g, w, h, q, s, sel, level) {
  const rows = menuRows(s), note = ['', 'Lowered for speed: no curve', 'Lowered for speed: no curve, no glow'][level];
  const lines = ['PICTURE', ...rows, note, 'Arrows + Enter or click. Esc closes'];
  const rh = (GLYPH_H + 5) * q, pw = Math.max(...lines.map((t) => measure(t, q))) + 18 * q, ph = (lines.length + 1) * rh;
  const x = Math.round((w - pw) / 2), y = Math.round((h - ph) / 2);
  const R = (col, a, b, c, d) => { g.fillStyle = col; g.fillRect(a, b, c, d); };
  R(INK, x, y, pw, ph); R(NAVY, x + q, y + q, pw - 2 * q, ph - 2 * q); R(NAVY_HI, x + q, y + q, pw - 2 * q, q);
  drawText(g, 'PICTURE', x + pw / 2, y + rh / 2, { scale: q, color: GOLD, align: 'center' });
  const boxes = rows.map((t, i) => {
    const by = y + (i + 1.5) * rh, box = { x: x + 3 * q, y: by - 2 * q, w: pw - 6 * q, h: rh };
    if (i === sel) R(NAVY_HI, box.x, box.y, box.w, box.h);
    const on = i < NAMES.length && t === s.preset;
    if (on) R(GOLD, x + 6 * q, by + 3 * q, 3 * q, 3 * q); // the font has no '>': a gold pip marks the live preset
    drawText(g, t, x + 12 * q, by + q, { scale: q, color: on ? GOLD : '#fff' });
    return box;
  });
  if (note) drawText(g, note, x + 6 * q, y + (rows.length + 1.5) * rh + q, { scale: q, color: GOLD });
  drawText(g, lines.at(-1), x + 6 * q, y + (rows.length + 2.5) * rh + q, { scale: q, color: DIM });
  return boxes;
}
