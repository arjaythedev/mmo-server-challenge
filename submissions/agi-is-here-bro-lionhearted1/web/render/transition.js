// Minigame transitions: the city freezes, two quick flashes, then a pixel wipe closes over it, the minigame cuts in and
// the wipe opens again, with a synth sting (assets/sfx: trans_pitch, trans_poach, trans_duel). About one second in all.
//   pitch  a spotlight iris closes on the city and opens on the stage
//   poach  slanted stripes slide in from both sides, then slide away
//   duel   two jagged halves slam together and hold as a face-off: your sprite on one half, your rival's on the other,
//          lightning along the seam and in the sky, VS stamped in the middle, then the halves split apart (about 2 s)
//
//   transitionIn(scene, 'pitch' | 'poach' | 'duel')   called from the minigame scene's create(); nothing in game/** changes.
//
// While the wipe closes, every scene except the city is hidden for drawing only (they keep running, so the pitch and duel
// countdowns, and the poach raid, carry on as before); the city the game just paused shows its last frame underneath.
// With Reduce motion on, it's a short plain fade instead. The game's timing isn't touched.
import { sfx } from './sfx.js';
import { lookTexture } from './looks.js';

const DARK = '#262b44', LINE = '#3f2631', GOLD = '#fdbe53', CREAM = '#fbf5e6', PLUM = '#5d275d', CORAL = '#f28462';
const FLASH = 0.24, CUT = 0.62, OPEN = 0.72, END = 1.06;     // seconds
// the duel holds closed for the face-off; the game's countdown runs on underneath, so the halves part on "2" and
// typing still starts when it always did
export const TIMES = { pitch: { CUT, OPEN, END }, poach: { CUT, OPEN, END }, duel: { CUT, OPEN: 1.62, END: 1.96 } };
const CSS = `.tr-cv{position:fixed;inset:0;width:100vw;height:100vh;z-index:9000;pointer-events:none;image-rendering:pixelated}
body.tr-hide .du, body.tr-hide .mg-touch{visibility:hidden}`;
let live = null;

const hash = n => { n = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); n ^= n >>> 13; n = Math.imul(n, 0xc2b2ae35); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
const ease = p => p < 0 ? 0 : p > 1 ? 1 : p * p * (3 - 2 * p);
function reduced() { try { return !!JSON.parse(localStorage.getItem('agiisherebro.settings') || '{}').reduceMotion; } catch { return false; } }

/** Draws one frame of a wipe at time t (seconds) on a canvas of W x H blocks. Pure, so previews can step through it.
 *  vs (duel only, optional): { a, b } racers, each { img, sx, sy, sw, sh, name }: a sprite frame to draw and a name. */
export function drawWipe(ctx, kind, t, W, H, vs = null) {
  const { CUT, OPEN, END } = TIMES[kind] || TIMES.pitch;
  ctx.clearRect(0, 0, W, H);
  if (t < FLASH) {                                                     // two quick flashes over the frozen city
    const f = t % 0.12; if (f < 0.06) { ctx.globalAlpha = 0.6; ctx.fillStyle = CREAM; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
    return;
  }
  const closing = t < OPEN, e = closing ? ease((t - FLASH) / (CUT - FLASH)) : 1 - ease((t - OPEN) / (END - OPEN));
  if (e <= 0) return;
  const cx = W / 2, cy = H / 2;
  if (kind === 'pitch') {                                              // spotlight iris with a gold rim
    const R = Math.hypot(cx, cy) + 2, r = R * (1 - e);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const d = Math.hypot(x + 0.5 - cx, (y + 0.5 - cy) * 1.0);
      if (d > r + 1.5) { ctx.fillStyle = (x + y) % 2 && d < r + 4 ? LINE : DARK; ctx.fillRect(x, y, 1, 1); }
      else if (d > r) { ctx.fillStyle = GOLD; ctx.fillRect(x, y, 1, 1); }
    }
    if (closing && e > 0.15 && e < 0.98) for (let i = 0; i < 4; i++) {   // four sparkles riding the rim
      const a = t * 9 + i * Math.PI / 2, sx = Math.round(cx + Math.cos(a) * (r + 3)), sy = Math.round(cy + Math.sin(a) * (r + 3));
      ctx.fillStyle = CREAM; ctx.fillRect(sx, sy - 1, 1, 3); ctx.fillRect(sx - 1, sy, 3, 1);
    }
  } else if (kind === 'poach') {                                       // slanted stripes from both sides, staggered
    const bands = 9, bh = Math.ceil((H + W * 0.45) / bands);
    for (let k = 0; k < bands + 1; k++) {
      const p = ease(Math.min(1, Math.max(0, e * 1.5 - (closing ? k : bands - k) * 0.5 / bands)));
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (Math.floor((y + x * 0.45) / bh) !== k) continue;
        const edge = k % 2 ? W - x : x, reach = p * W;
        if (edge < reach - 1) { ctx.fillStyle = k % 2 ? DARK : PLUM; ctx.fillRect(x, y, 1, 1); }
        else if (edge < reach) { ctx.fillStyle = GOLD; ctx.fillRect(x, y, 1, 1); }
      }
    }
  } else {                                                             // duel: jagged halves, then the face-off
    const S = Math.max(1, Math.round(H / 90));                          // the duel draws on a finer grid; S keeps its shapes the same size
    const half = (H / 2 + 3 * S) * e, tooth = x => ((Math.abs((Math.floor(x / S) % 8) - 4)) - 2) * S, mid = Math.floor(H / 2);
    const tops = [], bots = [];
    for (let x = 0; x < W; x++) {
      const top = Math.round(half + tooth(x)), bot = Math.round(H - half - tooth(x + 4 * S)); tops.push(top); bots.push(bot);
      ctx.fillStyle = PLUM; ctx.fillRect(x, 0, 1, Math.max(0, top));
      ctx.fillStyle = DARK; ctx.fillRect(x, Math.max(0, bot), 1, H - bot);
    }
    const held = t >= CUT - 0.02, slide = closing ? 0 : (1 - e) * (H / 2 + 4 * S);   // as the halves part, the face-off rides with them
    for (let x = 0; x < W; x++) { ctx.fillStyle = GOLD; ctx.fillRect(x, tops[x], 1, S); ctx.fillRect(x, bots[x] - S, 1, S); }
    if (held) faceOff(ctx, t - CUT, W, H, mid, slide, vs, closing ? 1 : e, S);
    if (held && closing && t < CUT + 0.1) { ctx.fillStyle = CREAM; ctx.globalAlpha = 0.7; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
  }
}

// ---- the duel face-off ----
const STRIKES = [0.04, 0.28, 0.58];                                    // seconds after the slam; the sting's thunder lands on these
function bolt(ctx, x0, y0, x1, y1, seed, col, S = 1) {                        // a jagged bolt from (x0,y0) to (x1,y1), one fork
  const n = Math.max(3, Math.round(Math.hypot(x1 - x0, y1 - y0) / (4 * S))); let px = x0, py = y0, fork = 1 + Math.floor(hash(seed) * (n - 2));
  for (let i = 1; i <= n; i++) {
    const f = i / n, jx = i < n ? Math.round((hash(seed + i * 7) - 0.5) * 6 * S) : 0;
    const qx = Math.round(x0 + (x1 - x0) * f) + jx, qy = Math.round(y0 + (y1 - y0) * f);
    line(ctx, px, py, qx, qy, col, S);
    if (i === fork) line(ctx, qx, qy, qx + Math.round((hash(seed + 3) - 0.5) * 14 * S), qy + Math.round((y1 - y0) / n * 2.5), col, S);
    px = qx; py = qy;
  }
}
function line(ctx, x0, y0, x1, y1, col, S = 1) {                       // an S-block-thick line, no smoothing
  ctx.fillStyle = col; const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= n; i++) ctx.fillRect(Math.round(x0 + (x1 - x0) * i / n), Math.round(y0 + (y1 - y0) * i / n), S, S);
}
const textCache = new Map();
function pixText(str, k, col) {                                        // pixel text at the font's own size, scaled by k, 1-pixel dark outline
  const id = str + '|' + col; let c = textCache.get(id);
  if (!c) {
    const font = '8px KenneyMini, KenneyPixel, monospace', m = document.createElement('canvas').getContext('2d'); m.font = font;
    const w = Math.ceil(m.measureText(str).width) + 4, h = 12;
    const raw = document.createElement('canvas'); raw.width = w; raw.height = h; const r = raw.getContext('2d');
    r.font = font; r.textBaseline = 'top'; r.fillStyle = '#fff'; r.fillText(str, 2, 2);
    const src = r.getImageData(0, 0, w, h).data; c = document.createElement('canvas'); c.width = w; c.height = h; const o = c.getContext('2d');
    const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && src[(y * w + x) * 4 + 3] > 110;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (on(x, y)) { o.fillStyle = col; o.fillRect(x, y, 1, 1); }
      else if (on(x - 1, y) || on(x + 1, y) || on(x, y - 1) || on(x, y + 1)) { o.fillStyle = LINE; o.fillRect(x, y, 1, 1); }
    }
    if (textCache.size > 32) textCache.delete(textCache.keys().next().value);
    textCache.set(id, c);
  }
  return { img: c, w: c.width * k, h: c.height * k };
}
function drawText(ctx, tx, x, y) { ctx.imageSmoothingEnabled = false; ctx.drawImage(tx.img, 0, 0, tx.img.width, tx.img.height, x, y, tx.w, tx.h); }
function faceOff(ctx, u, W, H, mid, slide, vs, show, S = 1) {
  const k = Math.max(1, Math.floor((H * 0.42) / 20)), sw = 16 * k, sh = 20 * k;    // sprites at a whole multiple of a block
  const inA = ease(Math.min(1, u / 0.22)), inB = ease(Math.min(1, (u - 0.08) / 0.22));
  const flash = STRIKES.some(s => u >= s && u < s + 0.05), step = Math.floor(u / 0.07);
  // sky lightning in each half, on the strikes
  STRIKES.forEach((s, i) => {
    if (u < s || u > s + 0.14) return;
    const col = u < s + 0.05 ? CREAM : GOLD, top = i % 2 === 0;
    const x = Math.round(W * (0.2 + 0.6 * hash(i * 31 + 5))), y0 = top ? -slide : mid + slide, y1 = top ? mid - 2 * S - slide : H + slide;
    bolt(ctx, x, top ? y0 : y1, x + Math.round((hash(i * 13) - 0.5) * 20 * S), top ? y1 : y0 + 2, i * 101 + 9, col, S);
  });
  // the racers: you slide in from the left on the top half, your rival from the right on the bottom half
  const racer = (r, frac, left, yTop, nameCol) => {
    if (!r) return;
    const x = left ? Math.round(W * 0.12 - (1 - frac) * (W * 0.5)) : Math.round(W * 0.88 - sw + (1 - frac) * (W * 0.5));
    const bob = (step + (left ? 0 : 1)) % 6 < 3 ? 0 : k;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = LINE; ctx.fillRect(x + 2 * k, yTop + sh - k, sw - 4 * k, k);   // a shadow under their feet
    if (r.img) ctx.drawImage(r.img, r.sx, r.sy, r.sw, r.sh, x, yTop - bob, sw, sh);
    if (r.name) { const tx = pixText(r.name.slice(0, 10).toUpperCase(), S, nameCol);
      drawText(ctx, tx, left ? x + sw + 3 * S : x - tx.w - 3 * S, left ? yTop + 2 * S : yTop + sh - tx.h); }   // names away from the VS
  };
  const a = vs?.a, b = vs?.b;
  racer(a, inA, true, Math.round(mid - 3 * S - sh - slide), GOLD);
  racer(b, inB, false, Math.round(mid + 4 * S + slide), CORAL);
  // the seam crackles: a live bolt along the middle, redrawn every few frames
  if (show >= 1) {
    let py = mid; for (let x = 0; x < W; x += 3 * S) { const qy = mid + Math.round((hash(step * 977 + x) - 0.5) * 4 * S); line(ctx, x, py, x + 3 * S, qy, step % 2 ? GOLD : CREAM, S); py = qy; }
  }
  // VS lands a moment later, big, then settles
  const v = u - 0.18;
  if (v > 0 && show >= 1) {
    const vsTx = pixText('VS', S * (v < 0.06 ? 3 : 2), GOLD);
    drawText(ctx, vsTx, Math.round(W / 2 - vsTx.w / 2), Math.round(mid - vsTx.h / 2));
  }
  if (flash) { ctx.globalAlpha = 0.22; ctx.fillStyle = CREAM; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
}

// the two racers' sprites from the duel scene (its init() has run): standing frames facing each other
function faceOffData(scene) {
  const rs = scene.racers; if (!rs?.length) return null;
  const one = (r, frame) => {
    try { const key = lookTexture(scene, r.p | 0, r.rank | 0), tx = scene.textures.get(key), fr = tx.get(frame);
      return { img: tx.getSourceImage(), sx: fr.cutX, sy: fr.cutY, sw: fr.cutWidth, sh: fr.cutHeight, name: r.name || '' };
    } catch { return { img: null, name: r.name || '' }; }
  };
  return { a: one(rs[0], 'right_0'), b: one(rs[1], 'left_0') };
}

/** Starts the transition into a minigame scene. Safe to call more than once; a new call replaces a running one. */
export function transitionIn(scene, kind) {
  if (typeof document === 'undefined') return;
  live?.stop();
  if (!document.getElementById('tr-css')) { const st = document.createElement('style'); st.id = 'tr-css'; st.textContent = CSS; document.head.appendChild(st); }
  const game = scene.sys.game, city = game.scene.getScene('CityScene');
  const cityWasVisible = city ? city.sys.settings.visible : false;
  const cv = document.createElement('canvas'); cv.className = 'tr-cv'; document.body.appendChild(cv);
  const B0 = Math.max(3, Math.round(Math.min(innerWidth, innerHeight) / 90)), B = kind === 'duel' ? Math.max(2, Math.round(B0 / 2)) : B0, W = Math.ceil(innerWidth / B), H = Math.ceil(innerHeight / B);
  cv.width = W; cv.height = H; const ctx = cv.getContext('2d');
  const soft = reduced(), { CUT, END } = TIMES[kind] || TIMES.pitch, vs = kind === 'duel' ? faceOffData(scene) : null;
  const hidden = new Map();                                            // cameras hidden while the wipe closes
  let cut = false;
  const hide = () => {
    if (cut) return;
    if (city) city.sys.settings.visible = true;                         // the game hid the paused city; show its last frame
    for (const s of game.scene.getScenes(false)) {
      if (s === city || !s.sys.settings.visible) continue;
      for (const c of s.cameras?.cameras || []) if (c.visible) { hidden.set(c, true); c.visible = false; }
    }
  };
  const doCut = () => {
    if (cut) return; cut = true; document.body.classList.remove('tr-hide');
    for (const c of hidden.keys()) if (c.scene) c.visible = true;
    if (city) city.sys.settings.visible = cityWasVisible;
  };
  game.events.on('prerender', hide); document.body.classList.add('tr-hide'); hide();
  sfx.play('trans_' + kind, { gap: 300 });
  const t0 = performance.now();
  let raf = 0;
  const frame = () => {
    const t = window.__transT ?? (performance.now() - t0) / 1000;      // previews can step time by hand
    if (soft) {                                                        // reduce motion: a plain fade through dark
      const a = t < 0.15 ? t / 0.15 : Math.max(0, 1 - (t - 0.15) / 0.2);
      ctx.clearRect(0, 0, W, H); ctx.globalAlpha = a; ctx.fillStyle = DARK; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1;
      if (t >= 0.15) doCut(); if (t >= 0.35) return stop();
    } else {
      drawWipe(ctx, kind, t, W, H, vs);
      const sh = kind === 'duel' && [0, 0.28, 0.58].some(s => t >= CUT + s && t < CUT + s + 0.12), f = Math.floor(t * 60);
      if (sh) cv.style.transform = `translate(${Math.round((hash(f) * 2 - 1) * B)}px, ${Math.round((hash(f + 99) * 2 - 1) * B)}px)`;
      else cv.style.transform = '';
      if (t >= CUT) doCut();
      if (t >= END && window.__transT === undefined) return stop();
    }
    raf = requestAnimationFrame(frame);
  };
  const stop = () => { cancelAnimationFrame(raf); game.events.off('prerender', hide); doCut(); cv.remove(); if (live === me) live = null; };
  const me = { stop }; live = me;
  scene.events.once('shutdown', () => { if (!cut) stop(); });
  frame();
}
