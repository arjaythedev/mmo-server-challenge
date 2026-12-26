// The CRT pass over the finished frame, and the thin TV edge drawn round the window in play. Lifted from the
// style-pixel-crt mockup. It works at 3 px per art pixel (one px per phosphor column), not at full Retina size,
// so its cost stays bounded, then scales the result back up to the window.
import { screenPath } from './tv.js';

// picture settings, in menu order; null is no pass at all
export const PRESETS = {
  Punchy: { filter: 'brightness(1.12) contrast(1.45) saturate(1.45)', tint: 195, line: 120, bloom: 0.32, vig: 185, fringe: 0.08, band: 0.05, curve: 0.06 },
  'Arcade glow': { filter: 'brightness(1.05) contrast(1.3) saturate(1.6)', tint: 165, line: 85, bloom: 0.62, vig: 165, fringe: 0.1, band: 0.06, curve: 0.06 },
  'Clean and crisp': { filter: 'brightness(1.0) contrast(1.25) saturate(1.25)', tint: 220, line: 170, bloom: 0.15, vig: 205, fringe: 0.04, band: 0, curve: 0.045 },
  'Warm vintage': { filter: 'brightness(1.08) contrast(1.35) saturate(1.2) sepia(0.18)', tint: 185, line: 110, bloom: 0.4, vig: 150, fringe: 0.08, band: 0.05, curve: 0.06 },
  'CRT off': null,
};

const F = 3, DARK = '#05060a';

export class Crt {
  // makeCanvas: () => a canvas (document.createElement('canvas') in the browser, a stand-in in tests)
  constructor(makeCanvas) {
    this.mk = makeCanvas;
    this.key = '';
  }

  #ctx(w, h) { const c = this.mk(); c.width = w; c.height = h; return c.getContext('2d'); }

  // the work canvases for a w x h window at S device px per art pixel; the mask holds the grille, scanlines and vignette
  #build(w, h, S, p) {
    const cw = Math.ceil((w * F) / S), ch = Math.ceil((h * F) / S);
    this.cw = cw; this.ch = ch;
    this.flat = this.#ctx(cw, ch); this.rows = this.#ctx(cw, ch);
    this.half = this.#ctx(Math.ceil(cw / 2), Math.ceil(ch / 2));
    const m = (this.mask = this.#ctx(cw, ch)), t = p.tint;
    ['255,t,t', 't,255,t', 't,t,255'].forEach((c, i) => {
      m.fillStyle = `rgb(${c.replaceAll('t', t)})`;
      for (let x = i; x < cw; x += F) m.fillRect(x, 0, 1, ch);
    });
    m.fillStyle = `rgb(${p.line},${p.line},${p.line})`;
    for (let y = F - 1; y < ch; y += F) m.fillRect(0, y, cw, 1); // the dark bottom row of each art pixel
    const rg = m.createRadialGradient(cw / 2, ch / 2, Math.min(cw, ch) * 0.35, cw / 2, ch / 2, Math.hypot(cw, ch) / 2);
    rg.addColorStop(0, '#fff'); rg.addColorStop(1, `rgb(${p.vig},${p.vig},${p.vig})`);
    m.globalCompositeOperation = 'multiply'; m.fillStyle = rg; m.fillRect(0, 0, cw, ch);
  }

  // g: the window's context, already holding the frame (w x h device px, art pixels S px from the corner). p: a PRESETS
  // value (curve or bloom zeroed when degraded), or null for none. now (ms) rolls the bright band.
  apply(g, w, h, S, p, now) {
    if (!p) return;
    const key = `${w},${h},${S},${p.tint},${p.line},${p.vig}`;
    if (key !== this.key) { this.key = key; this.#build(w, h, S, p); }
    const { cw, ch } = this, f = this.flat, src = g.canvas, sw = (cw * S) / F, sh = (ch * S) / F;
    f.globalCompositeOperation = 'source-over'; f.globalAlpha = 1;
    f.fillStyle = DARK; f.fillRect(0, 0, cw, ch);
    f.filter = p.filter; f.drawImage(src, 0, 0, sw, sh, 0, 0, cw, ch); f.filter = 'none';
    if (p.fringe) { // colour fringing: faint copies a third of an art pixel to each side
      f.globalCompositeOperation = 'screen'; f.globalAlpha = p.fringe;
      f.drawImage(src, 0, 0, sw, sh, 1, 0, cw, ch); f.drawImage(src, 0, 0, sw, sh, -1, 0, cw, ch); f.globalAlpha = 1;
    }
    f.globalCompositeOperation = 'multiply'; f.drawImage(this.mask.canvas, 0, 0);
    if (p.bloom) { // glow: a blurred half-size copy screened back over
      const b = this.half, bw = b.canvas.width, bh = b.canvas.height;
      b.clearRect(0, 0, bw, bh); b.filter = 'blur(2px)'; b.drawImage(src, 0, 0, sw, sh, 0, 0, bw, bh); b.filter = 'none';
      f.globalCompositeOperation = 'screen'; f.globalAlpha = p.bloom; f.drawImage(b.canvas, 0, 0, cw, ch); f.globalAlpha = 1;
    }
    if (p.band) { // a slow bright band rolling down the screen, 20 art pixels a second
      const y = ((now / 1000) * 60) % (ch + 200) - 100, bg = f.createLinearGradient(0, y - 60, 0, y + 60);
      bg.addColorStop(0, 'rgba(255,255,255,0)'); bg.addColorStop(0.5, `rgba(255,255,255,${p.band})`); bg.addColorStop(1, 'rgba(255,255,255,0)');
      f.globalCompositeOperation = 'screen'; f.fillStyle = bg; f.fillRect(0, y - 60, cw, 120);
    }
    f.globalCompositeOperation = 'source-over';
    if (p.curve) { // barrel: squeeze each art-pixel row by its distance from the middle, then each column the same way
      const r = this.rows;
      r.clearRect(0, 0, cw, ch);
      for (let y = 0; y < ch; y += F) { const k = ((y + F / 2) / ch - 0.5) * 2, rw = cw * (1 - p.curve * k * k); r.drawImage(f.canvas, 0, y, cw, F, (cw - rw) / 2, y, rw, F); }
      f.fillStyle = DARK; f.fillRect(0, 0, cw, ch);
      for (let x = 0; x < cw; x += F) { const k = ((x + F / 2) / cw - 0.5) * 2, rh = ch * (1 - p.curve * k * k); f.drawImage(r.canvas, x, 0, F, ch, x, (ch - rh) / 2, F, rh); }
    }
    g.save();
    g.imageSmoothingEnabled = true; g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; g.filter = 'none';
    g.drawImage(f.canvas, 0, 0, cw, ch, 0, 0, sw, sh);
    g.restore();
  }
}

// degrade: {level, slowMs} after a frame of dtMs at fps. Under 50 fps for 3000 ms unbroken drops a level: 1 loses the
// curvature, 2 the glow too. Never recovers within a session. One gap over 250 ms (a hidden tab coming back) is ignored.
export function degrade(state, fps, dtMs) {
  if (dtMs > 250 || state.level >= 2) return state;
  if (fps >= 50) return state.slowMs ? { level: state.level, slowMs: 0 } : state;
  const slowMs = state.slowMs + dtMs;
  return slowMs >= 3000 ? { level: state.level + 1, slowMs: 0 } : { level: state.level, slowMs };
}

// the ?perf=1 probe: fps over a window of frame times (ms), plus the median and 99th percentile (nearest rank)
export function frameStats(ms) {
  if (!ms.length) return { fps: 0, p50: 0, p99: 0 };
  const s = [...ms].sort((a, b) => a - b), at = (q) => s[Math.ceil(q * s.length) - 1];
  return { fps: Math.round(1000 * s.length / s.reduce((a, b) => a + b, 0)), p50: at(0.5), p99: at(0.99) };
}

const bezelWidth = (h) => Math.max(4, Math.round(h * 0.025));
// how far the HUD keeps in from the window edge with the frame on: the bezel plus 3% for its black gap, the tube's
// rounded corners and the barrel bend (which squeezes the corners up to 3% of the window)
export const frameInset = (h) => bezelWidth(h) + Math.round(h * 0.03);

// the thin TV edge in play: frosty plastic round a w x h window (about 2.5% of its height), its opening shaped to the tube
export function drawBezel(g, w, h) {
  const b = bezelWidth(h), sr = { x: b, y: b, w: w - 2 * b, h: h - 2 * b };
  g.save();
  g.fillStyle = '#0c1016'; screenPath(g, sr, -b * 0.3); g.rect(0, 0, w, h); g.fill('evenodd'); // the black gap round the glass
  const body = g.createLinearGradient(0, 0, 0, h);
  body.addColorStop(0, '#f4f7fa'); body.addColorStop(0.75, '#d6dee6'); body.addColorStop(1, '#b8c4cf');
  g.fillStyle = body; screenPath(g, sr); g.rect(0, 0, w, h); g.fill('evenodd');
  g.strokeStyle = '#7d8c9b'; g.lineWidth = Math.max(1, b * 0.08); screenPath(g, sr); g.stroke();
  g.restore();
}
