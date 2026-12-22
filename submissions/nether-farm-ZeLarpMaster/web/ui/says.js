// The slips of paper over speakers' heads (nearby chat). Paper, an ink border, a notched tail, IM Fell English italic, a bar in the
// speaker's colour (madder red for you). No fade and no alpha: a slip is there, then it is not (chat.js says for how long).
import { N } from '../art/ink.js';

const LINES = 3;

// Break `text` into at most LINES lines no wider than `maxW` pixels in the context's current font; the last ends with an ellipsis when cut.
export function wrap(ctx, text, maxW, maxLines = LINES) {
  const words = text.split(' '), lines = [];
  let cur = '';
  const fit = (s) => ctx.measureText(s).width <= maxW;
  for (let w of words) {
    // a word wider than the line is cut
    while (!fit(w) && w.length > 1) {
      let k = w.length; while (k > 1 && !fit(w.slice(0, k))) k--;
      if (cur) { lines.push(cur); cur = ''; }
      lines.push(w.slice(0, k)); w = w.slice(k);
    }
    if (!cur) cur = w; else if (fit(cur + ' ' + w)) cur += ' ' + w; else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    let last = lines[maxLines - 1];
    while (last.length > 1 && !fit(last + '\u2026')) last = last.slice(0, -1);
    lines[maxLines - 1] = last + '\u2026';
  }
  return lines;
}

// The colour of a speaker's bar: yours is madder red, anyone else's is one of the crowd's quiet pigments, by id.
export const barColour = (id, mine) => (mine ? N.P.red : N.P.crowd[Math.floor(N.h(id) * N.P.crowd.length) % N.P.crowd.length]);

// Draw the slips: `view` = { toScreen, scale, VW, now, ui } (ui: the interface scale; the slips grow with it, and so do their hit boxes). Sets chat.boxes for the taps. Slips never overlap: an older or farther one that
// would is left out (it is still in the margin's log).
export function drawSays(ctx, game, view) {
  const chat = game.chat;
  if (!chat) return;
  chat.boxes.length = 0;
  const list = chat.visible(view.now);
  if (!list.length || !game.me.welcomed) return;
  const k = view.ui || 1, phone = view.VW < 600, px = (phone ? 15 : 14) * k, lh = px + 2 * k, maxW = (phone ? 150 : 190) * k, pad = 6 * k, bar = 4 * k;
  ctx.font = `italic ${px}px "IM Fell English", Georgia, serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'miter';
  // the margin's plate (moon and map) is printed over the picture: a slip goes beside it, never under it
  const side = typeof document !== 'undefined' && document.getElementById('side'), sr = side && side.getBoundingClientRect();
  const placed = [];
  for (const s of list) {
    const e = s.mine ? game.me : game.others.get(s.id);
    if (!e || !Number.isFinite(e.rx) || !Number.isFinite(e.ry)) continue;
    const [sx, sy] = view.toScreen(e.rx, e.ry);
    const lines = wrap(ctx, s.text, maxW), w = Math.ceil(Math.max(...lines.map((l) => ctx.measureText(l).width))) + pad * 2 + bar, h = lines.length * lh + pad * 2 - 2 * k;
    const tail = 7 * k, headY = sy - 31 * view.scale - (s.mine ? 20 * k : 0);   // yours clears the "you" tag
    let x0 = Math.round(sx - w / 2); x0 = Math.max(4 * k, Math.min(view.VW - w - 4 * k, x0));
    const y0 = Math.round(headY - tail - h);
    if (sr && sr.width && y0 < sr.bottom && y0 + h > sr.top) x0 = Math.min(view.VW - w - 4 * k, Math.max(x0, Math.round(sr.right) + 4 * k));
    if (placed.some((b) => x0 < b[2] && x0 + w > b[0] && y0 < b[3] && y0 + h + tail > b[1])) continue;
    placed.push([x0, y0, x0 + w, y0 + h + tail]);
    chat.boxes.push({ id: s.id, x0, y0, x1: x0 + w, y1: y0 + h + tail });
    const P = N.P, tx = Math.max(x0 + 8 * k, Math.min(x0 + w - 8 * k, Math.round(sx)));
    // the slip, then its tail: ink first, then paper over the border where the tail joins
    ctx.fillStyle = P.paper; ctx.fillRect(x0, y0, w, h);
    ctx.lineWidth = 2 * k; ctx.strokeStyle = P.ink; ctx.strokeRect(x0 + k, y0 + k, w - 2 * k, h - 2 * k);
    ctx.beginPath(); ctx.moveTo(tx - 5 * k, y0 + h - k); ctx.lineTo(tx + k, y0 + h + tail); ctx.lineTo(tx + 6 * k, y0 + h - k);
    ctx.fillStyle = P.paper; ctx.fill(); ctx.stroke();
    ctx.fillStyle = P.paper; ctx.fillRect(tx - 4 * k, y0 + h - 2 * k, 9 * k, 3 * k);
    ctx.fillStyle = barColour(s.id, s.mine); ctx.fillRect(x0 + 3 * k, y0 + 3 * k, bar, h - 6 * k);
    ctx.fillStyle = P.ink;
    lines.forEach((l, i) => ctx.fillText(l, x0 + pad + bar + 2 * k, y0 + pad + lh * i + lh / 2 - k));
  }
}
