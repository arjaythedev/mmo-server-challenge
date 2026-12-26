// Title screen (spec 5.4, 7.4) and small DOM helpers. Colours and names are the palette of record.
// The title is a pixel TV: canvas art behind real DOM inputs (kept for keyboard and screen reader use) styled to look pixel.
import { ROLE, roleName } from './roles.js';
import { drawText, measure, wrap } from './pixel/font.js';
import { bindPad, drawCabinet, drawController, tvLayout } from './pixel/tv.js';

// palette.js's INK. palette.js and sprites.js read TEAMS as they load, so a static import of either here is a cycle.
const INK = '#12202b';
export const TEAMS = [
  { name: 'Team Candy Cane', color: '#D55E00', blurb: 'Sweet, sharp, striped.' },
  { name: 'The Evergreens', color: '#009E73', blurb: 'Never lose their colour.' },
  { name: 'Team Yellow Snow', color: '#D99A00', blurb: 'You were warned.' },
  { name: 'The Frostbites', color: '#2F5BD3', blurb: 'They bite back.' },
];

const TAG = "No man's land? Snow man's land.", TIP = 'Never eat the yellow snow.';
const STRIP = 'Queen freezes Elf, Elf wraps Yeti, Yeti topples Queen';
const WAYS = [
  ['Four ways to win a round', '#ffd447'],
  ['Snowdown: your Yetis topple enemy Queens 3 times.'],
  ['Stuffed Stocking: carry presents from Santa\'s ring to your Queen.'],
  ['Sleigh Ride: most paint in Santa\'s ring when he lifts off, 3 times in a row.'],
  ['Snow Day: most snow painted when time runs out.'],
  ['Everyone starts as an Elf. A present buys a Yeti suit at the Yeti Pass.', '#a8eaff'],
];
const KEYS = 'WASD or arrows: move. The mouse aims. Click or Space: throw. C: crown. M: sound. 1-4: quick pings to everyone near you.';
const label = (lines) => lines.map(([t]) => t).join(' ');

const HEAD = '#ffd447';
// Paragraphs [text, colour] as wrapped pixel-text lines {text, color, y, head}: 10 px a line and 4 more between
// paragraphs, so a wrapped line never reads as a new item. heads: a paragraph's 'NAME:' lead is its head, drawn in HEAD.
export function blockLines(paras, maxW, heads = false) {
  const out = [];
  let y = 0;
  for (const [t, color = '#ffffff'] of paras) {
    wrap(t.toUpperCase(), maxW).forEach((text, i) => { out.push({ text, color, y, head: (heads && i === 0 && /^[^:.]+:/.exec(text)?.[0]) || null }); y += 10; });
    y += 4;
  }
  return out;
}

// A team card at art resolution: the name beside a swatch, the blurb wrapped under it. CARD_H fits the longest blurb,
// so the four cards line up.
export const CARD_W = 110;
export const cardLines = (t) => [{ text: t.name.toUpperCase(), x: 10, y: 1, color: INK },
  ...wrap(t.blurb.toUpperCase(), CARD_W).map((text, i) => ({ text, x: 0, y: 12 + 9 * i, color: '#46606f' }))];
export const CARD_H = Math.max(...TEAMS.map((t) => cardLines(t).at(-1).y)) + 9;
// A snow globe's cell on the shelf: the globe over its label, wrapped 6 px narrower than the cell, so neighbours' labels
// never read as one ('TOPPLER DELIVERY')
export const GLOBE_W = 54, GLOBE_GAP = 6;
export const globeLines = (label) => wrap(label.toUpperCase(), GLOBE_W - GLOBE_GAP);
// text broken only at its sep separators into lines no wider than maxW px (a part wider than that wraps at its spaces),
// so a count never wraps away from its noun
export function wrapOn(text, maxW, sep = ' · ') {
  const lines = [];
  for (const part of text.split(sep)) {
    const last = lines.length - 1;
    if (last >= 0 && measure(lines[last] + sep + part) <= maxW) lines[last] += sep + part;
    else lines.push(...wrap(part, maxW));
  }
  return lines;
}

// A 13 px globe on a 3 px base, centred on cx: earned is blue glass with snow, not yet earned a dashed grey ring.
function drawGlobe(g, cx, y, got) {
  for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
    const d = Math.hypot(dx, dy), edge = d > 5.5;
    if (d > 6.5 || (!got && !(edge && (dx + dy) & 1))) continue;
    const snow = (dx === -2 && dy === -3) || (dx === 2 && dy === 1) || (dx === -1 && dy === 3);
    g.fillStyle = !got ? '#a8bccb' : edge ? INK : snow ? '#ffffff' : '#2F5BD3';
    g.fillRect(cx + dx, y + 6 + dy, 1, 1);
  }
  if (got) { g.fillStyle = INK; g.fillRect(cx - 5, y + 13, 11, 3); g.fillStyle = '#6b4a00'; g.fillRect(cx - 4, y + 13, 9, 2); }
}

// CSS px per art pixel for the screen's pixel text, so it fills the screen without overflowing it.
const artPx = (sr) => Math.max(1, Math.min(3, Math.floor(Math.min(sr.w / 540, sr.h / 300))));

// The pixel-art pieces of the screen, drawn once at art resolution; CSS scales them up by whole pixels.
const painted = new WeakSet();
function art(cv, w, h, draw) { cv.width = w; cv.height = h; draw(cv.getContext('2d')); painted.add(cv); }
// el's words as pixel art: a canvas for the eye, and the words kept in a visually hidden span for screen readers
function pixelize(el, w, h, draw) {
  const cv = document.createElement('canvas'), sr = document.createElement('span');
  cv.setAttribute('aria-hidden', 'true'); sr.className = 'sr'; sr.textContent = el.textContent;
  el.replaceChildren(cv, sr); art(cv, w, h, draw);
}
async function paintArt(root) {
  art(root.querySelector('.logo'), measure("SNOW MAN'S LAND", 3) + 12, 7 * 3 + 12, (g) =>
    drawText(g, "SNOW MAN'S LAND", 4, 4, { scale: 3, color: '#ffffff', outline: INK, shadow: '#2F5BD3' }));
  const line = (cv, t, color, shadow = null) => art(cv, measure(t) + 1, 8, (g) => drawText(g, t, 0, 0, { color, shadow }));
  line(root.querySelector('.tag'), TAG.toUpperCase(), '#ffffff', INK);
  line(root.querySelector('.tip'), TIP.toUpperCase(), INK);
  art(root.querySelector('.play canvas'), measure('PLAY', 2) + 2, 16, (g) => drawText(g, 'PLAY', 0, 0, { scale: 2, color: '#ffffff', shadow: INK }));
  root.querySelectorAll('.team canvas').forEach((cv, i) => art(cv, CARD_W, CARD_H, (g) => {
    g.fillStyle = INK; g.fillRect(0, 0, 8, 9);
    g.fillStyle = TEAMS[i].color; g.fillRect(1, 1, 6, 7);
    g.fillStyle = 'rgba(255,255,255,0.45)'; g.fillRect(1, 1, 6, 1); // a lit top edge
    for (const { text, x, y, color } of cardLines(TEAMS[i])) drawText(g, text, x, y, { color });
  }));
  for (const li of root.querySelectorAll('.shelf li')) {
    const got = li.classList.contains('got'), lines = globeLines(li.textContent);
    pixelize(li, GLOBE_W, 36, (g) => {
      drawGlobe(g, GLOBE_W >> 1, 0, got);
      lines.forEach((t, i) => drawText(g, t, GLOBE_W >> 1, 18 + 9 * i, { color: got ? INK : '#8a9fae', align: 'center' }));
    });
  }
  const rec = root.querySelector('.shelf .small');
  if (rec) {
    const lines = wrapOn(rec.textContent.toUpperCase(), 5 * GLOBE_W + 8);
    pixelize(rec, 5 * GLOBE_W + 8, 9 * lines.length, (g) =>
      lines.forEach((t, i) => drawText(g, t, (5 * GLOBE_W + 8) >> 1, 9 * i, { color: INK, align: 'center' })));
  }
  paintName(root);
  const { sprite } = await import('./pixel/sprites.js'), mk = () => document.createElement('canvas');
  // Queen, freezes, Elf, wraps, Yeti, topples, Queen: sprites named underneath, verbs over an arrow
  const cells = [ROLE.QUEEN, 'FREEZES', ROLE.ELF, 'WRAPS', ROLE.YETI, 'TOPPLES', ROLE.QUEEN].map((c) => (typeof c === 'string'
    ? { verb: c, w: measure(c) } : { spr: sprite(c, 'idle', 3, 1, mk), name: roleName(c).toUpperCase(), w: Math.max(measure(roleName(c)), 18) }));
  art(root.querySelector('.strip'), cells.reduce((n, c) => n + c.w + 4, 0), 31, (g) => {
    let x = 0;
    for (const c of cells) {
      const mid = x + c.w / 2;
      if (c.spr) {
        g.drawImage(c.spr, Math.round(mid - c.spr.width / 2), 20 - c.spr.height);
        drawText(g, c.name, Math.round(mid), 23, { color: INK, align: 'center' });
      } else {
        drawText(g, c.verb, x, 6, { color: '#2b4a6b' });
        g.fillStyle = INK; g.fillRect(x, 16, c.w - 2, 1); // the arrow
        for (let i = 0; i < 3; i++) g.fillRect(x + c.w - 3 - i, 16 - i, 1, 1 + 2 * i);
      }
      x += c.w + 4;
    }
  });
  const block = (cv, paras, maxW, heads) => {
    const lines = blockLines(paras, maxW, heads), h = lines.length ? lines.at(-1).y + 8 : 1;
    art(cv, maxW + 2, h, (g) => lines.forEach(({ text, color, y, head }) => {
      drawText(g, text, 0, y, { color, shadow: INK });
      if (head) drawText(g, head, 0, y, { color: HEAD, shadow: INK }); // the win's name over its own white glyphs
    }));
  };
  block(root.querySelector('.ways'), WAYS, 250, true);
  block(root.querySelector('.keys'), [[KEYS, '#ffffff']], 250);
}

// The name field in the pixel font: the real input stays on top (caret, selection, typing, screen readers) with its own
// text transparent, and the canvas under it draws the same letters one 6-px monospace cell each, as the input's
// monospace font lays them out at 10 CSS px per art pixel.
export const NAME_MAX = 16;
export const nameArt = (value) => (value ? { text: value.toUpperCase(), color: INK } : { text: 'YOUR NAME', color: '#8a9fae' });
let artScale = 2; // CSS px per art pixel on the title, set by runTv
function paintName(root) {
  const cv = root.querySelector('.nmart'), { text, color } = nameArt(root.querySelector('#nm').value);
  art(cv, NAME_MAX * 6, 7, (g) => [...text].forEach((ch, i) => drawText(g, ch, i * 6 + (ch === ' ' ? 1 : 0), 0, { color })));
  cv.style.width = `${cv.width * artScale}px`;
  root.style.setProperty('--px', artScale);
}
// The title's toast: the HUD's pixel plate (white text on navy, ink edge) under the shorter column, while the title
// shows; null when there is none to paint (tests, or no title).
let titleRoot = null;
function paintToast() {
  const cv = titleRoot?.querySelector('.ttoast');
  if (!cv || titleRoot.hidden) return;
  cv.hidden = !toastMsg;
  if (!toastMsg) return;
  const lines = wrap(toastMsg, 200), w = Math.max(...lines.map((l) => measure(l))) + 8, h = 9 * lines.length + 4;
  art(cv, w, h, (g) => {
    g.fillStyle = INK; g.fillRect(0, 0, w, h); g.fillStyle = '#1d2244'; g.fillRect(1, 1, w - 2, h - 2); g.fillStyle = '#34407a'; g.fillRect(1, 1, w - 2, 1);
    lines.forEach((l, i) => drawText(g, l, w >> 1, 3 + 9 * i, { color: '#ffffff', align: 'center' }));
  });
  cv.style.width = `${w * artScale}px`;
  placeToast(cv);
}
// Where the title's toast goes, w x h CSS px: centred under the shorter column (cols: their rects), 8 px under it, kept
// inside the screen rect scr, on whole device pixels (dpr), so its pixel font is never split across pixels. Returns
// {left, top} from the screen's corner.
export function toastSpot(cols, scr, w, h, dpr = 1) {
  const c = cols.reduce((a, b) => (b.bottom < a.bottom ? b : a)), snap = (x) => Math.round(x * dpr) / dpr;
  const left = snap(Math.max(scr.left, Math.min(scr.right - w, c.left + c.width / 2 - w / 2))), top = snap(Math.max(scr.top, Math.min(scr.bottom - h - 4, c.bottom + 8)));
  return { left: left - scr.left, top: top - scr.top };
}
function placeToast(cv) {
  const scr = titleRoot.querySelector('.screen');
  if (!scr?.getBoundingClientRect) return; // no layout (tests)
  const cols = [...titleRoot.querySelectorAll('.col')];
  const { left, top } = toastSpot(cols.map((c) => c.getBoundingClientRect()), scr.getBoundingClientRect(), cv.width * artScale, cv.height * artScale, globalThis.devicePixelRatio || 1);
  Object.assign(cv.style, { left: `${left}px`, top: `${top}px` });
}
// The title's pixel-art canvases on whole device pixels: each moves by under a device pixel so its left and top edges
// land on one (a half-pixel offset smears the 5x7 font). After any resize or repaint.
export const snapBy = (x, dpr) => Math.round(x * dpr) / dpr - x;
function snapArt(root, dpr) {
  const arts = [...root.querySelectorAll('.screen canvas:not(.ttoast)')].filter((a) => !a.hidden && a.width);
  for (const a of arts) a.style.translate = '';
  for (const a of arts) { const r = a.getBoundingClientRect(); a.style.translate = `${snapBy(r.left, dpr)}px ${snapBy(r.top, dpr)}px`; }
}

// The cabinet, the snow picture and the pad, redrawn every frame until signal aborts; the screen's DOM sits on the
// picture. Only in a browser: tests drive the DOM part alone.
function runTv(root, signal) {
  const cv = root.querySelector('.tv'), g = cv.getContext('2d'), scr = root.querySelector('.screen');
  const want = bindPad(window, signal), at = { ...want };
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  cv.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
  let lay = null, key = '';
  // sized now: the next frame scales them. A failure (say, sprites.js not loading) hides what it left unpainted rather
  // than leaving 300x150 blanks; the CSS then shows a hidden canvas's visually hidden words in its place.
  paintArt(root).catch((e) => {
    console.warn('title art failed', e);
    for (const a of root.querySelectorAll('.screen canvas')) a.hidden ||= !painted.has(a);
  }).then(() => { key = ''; });
  let snapAt = 0; // a frame after a resize or repaint, once the DOM has laid out
  const frame = (now) => {
    if (signal.aborted) return;
    const dpr = devicePixelRatio || 1, w = innerWidth, h = innerHeight;
    if (key !== `${w}x${h}@${dpr}`) { // a resize or a DPR change: new boxes, and the screen's DOM follows the tube
      key = `${w}x${h}@${dpr}`; lay = tvLayout(w, h);
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      const sr = lay.screen, px = artScale = artPx(sr);
      Object.assign(scr.style, { left: `${sr.x}px`, top: `${sr.y}px`, width: `${sr.w}px`, height: `${sr.h}px` });
      for (const a of root.querySelectorAll('.screen canvas')) a.style.width = `${a.width * px}px`;
      root.style.setProperty('--px', px);
      snapAt = 2;
    }
    if (snapAt && !--snapAt) { snapArt(root, dpr); paintToast(); }
    for (const k in want) at[k] += (want[k] - at[k]) * 0.45; // presses have travel
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    drawCabinet(g, lay.cab, lay.screen, still ? 0 : now);
    drawController(g, lay.pad.x, lay.pad.y, lay.pad.k, at, lay.port);
    requestAnimationFrame(frame);
  };
  frame(performance.now());
}

// Resolves with {name, team} (team is null when the player picks nothing: the server assigns one).
// mem: {name, team, shelf} remembered in this browser (stamps.js): the name and team to start from, the shelf's HTML.
export function titleScreen(root, mem = {}) {
  return new Promise((resolve) => {
    let team = mem.team ?? null;
    // words drawn as pixel art: the canvas hidden from screen readers, the words in a sibling .sr span, which the CSS
    // shows in its place if the art fails and the canvas is hidden
    const words = (cls, text) => `<canvas class="${cls}" aria-hidden="true"></canvas><span class="sr">${text}</span>`;
    root.innerHTML = `<canvas class="tv" aria-hidden="true"></canvas><div class="screen"><div class="col">
      <h1>${words('logo', "Snow Man's Land")}</h1>
      ${words('tag', TAG)}
      ${words('strip', STRIP)}
      ${words('ways', label(WAYS))}
      ${words('keys', KEYS)}</div>
      <div class="col"><div class="nm"><canvas class="nmart" aria-hidden="true"></canvas><input id="nm" type="text" maxlength="${NAME_MAX}" placeholder="Your name" autocomplete="off" spellcheck="false" aria-label="Your name"></div>
      <div class="teams"></div>
      <button class="play"><canvas aria-hidden="true"></canvas><span class="sr">Play</span></button>${mem.shelf ?? ''}
      ${words('tip', TIP)}</div><canvas class="ttoast" aria-hidden="true" hidden></canvas></div>`;
    titleRoot = root;
    const grid = root.querySelector('.teams');
    const btns = TEAMS.map((t, i) => {
      const b = document.createElement('button');
      b.className = 'team';
      b.setAttribute('aria-pressed', String(i === team));
      b.style.borderColor = t.color;
      const cv = document.createElement('canvas'), sr = document.createElement('span'); // paintArt draws the card
      cv.setAttribute('aria-hidden', 'true');
      sr.className = 'sr';
      sr.textContent = `${t.name}. ${t.blurb}`;
      b.append(cv, sr);
      b.onclick = () => {
        team = team === i ? null : i; // click again to leave it to the server
        btns.forEach((x, j) => x.setAttribute('aria-pressed', String(j === team)));
      };
      grid.append(b);
      return b;
    });
    // Blur first: a focused input that is hidden keeps the keys in Firefox, and typing() in main.js then drops them all.
    const stop = new AbortController();
    const go = () => { document.activeElement?.blur(); root.hidden = true; stop.abort(); resolve({ name: root.querySelector('#nm').value.trim(), team }); };
    root.querySelector('.play').onclick = go;
    root.querySelector('#nm').onkeydown = (e) => { if (e.key === 'Enter') go(); };
    root.querySelector('#nm').value = mem.name ?? '';
    root.querySelector('#nm').oninput = () => { if (painted.has(root.querySelector('.nmart'))) paintName(root); };
    root.querySelector('#nm').focus();
    if (globalThis.window) runTv(root, stop.signal);
  });
}

// The toast: hud.js draws toastText() in pixel text on a HUD plate, the title its own copy (paintToast); #toast (index.html) is its visually hidden
// aria-live copy for screen readers.
let toastTimer = 0, toastMsg = '';
export const toastText = () => toastMsg;
export function toast(text, ms = 3500) {
  const el = globalThis.document?.getElementById('toast');
  toastMsg = text;
  if (el) el.textContent = text;
  paintToast();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastMsg = ''; if (el) el.textContent = ''; paintToast(); }, ms);
}
