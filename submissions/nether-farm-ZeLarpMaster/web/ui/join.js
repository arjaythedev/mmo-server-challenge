// The two full-screen pictures of the interface: the poster of the join screen (a moon over Evernight Castle, ringed by gouges in
// the sky) and the ink that covers the picture when the connection is lost.
import { INK, PAPER, OCHRE, VERD, rng, poly, line, wedge, hatch, grain, speckTile } from './ink.js';
import { M } from './moon.js';
import { P } from './prints.js';
import { fit } from './paper.js';
import { uiScale } from './scale.js';

const SKY = '#1e2924';
const speck = speckTile(128, 5, 0.0026);

export function drawJoin(cv, form, phone) {
  const w = form.offsetWidth, h = form.offsetHeight;
  if (!w || !h) return;
  const c = fit(cv, w, h), r = rng(77);
  c.save();
  poly(c, [[-40, -40], [w, -40], [w, h + 40], [-40, h + 40]], r, 2.2, 0.25, 9); c.clip();
  c.fillStyle = SKY; c.fillRect(0, 0, w, h);
  const msz = phone ? 220 : Math.min(262, w * 0.5), mcx = phone ? w * 0.64 : w * 0.7, mcy = h * (phone ? 0.31 : 0.37);
  // the sky: paper gouges in rings round the moon, never a glow
  c.fillStyle = PAPER;
  for (let ring = 0; ring < 20; ring++) {
    const rad = msz * 0.66 + ring * (phone ? 13 : 15) + 6, segs = 2 + (ring % 3);
    for (let sg = 0; sg < segs; sg++) {
      const a0 = r() * 6.28, len = 0.25 + r() * 0.9 - ring * 0.012;
      if (len < 0.12) continue;
      const pts = [];
      for (let q = 0; q <= 12; q++) { const an = a0 + (len * q) / 12; pts.push([mcx + Math.cos(an) * rad, mcy + Math.sin(an) * rad]); }
      line(c, pts, Math.max(0.7, 2.6 - ring * 0.11), r, { s0: 0.15, wob: 0.1, step: 5 });
    }
  }
  M.draw(c, mcx, mcy, msz, { gx: -0.5, gy: 0.85, lid: 0.34, tilt: 4 });
  // the castle, low in front of it, a few windows lit, a patch of verdigris on a roof
  const base = h * (phone ? 0.66 : 0.75), ch = Math.min(300, h * 0.42);
  P.castle(c, -10, base, w + 20, ch, { col: INK, lit: OCHRE, seed: 450 });
  c.fillStyle = VERD; poly(c, [[w * 0.14, base - ch * 0.9], [w * 0.16, base - ch * 0.8], [w * 0.115, base - ch * 0.79]], r, 0.4, 0); c.fill();
  c.fillStyle = INK; c.fillRect(-10, base - 2, w + 20, h - base + 4);
  c.fillStyle = PAPER;
  for (let st = 0; st < 46; st++) { const x = r() * w, y = base + 8 + (st % 4) * 7; wedge(c, x, y, x + 8 + r() * 24, y + 0.5, 1.3); }
  grain(c, w, h, speck);
  c.restore();
  c.strokeStyle = PAPER; c.lineWidth = 1.2; c.setLineDash([60, 6, 30, 5]);
  poly(c, [[12, 12], [w - 12, 12], [w - 12, h - 12], [12, h - 12]], r, 0.5, 0, 9); c.stroke(); c.setLineDash([]);
}

export function drawGone(cv) {
  const u = uiScale(), w = Math.ceil(innerWidth / u), h = Math.ceil(innerHeight / u), c = fit(cv, w, h);   // the page is grown by the scale: its units are smaller
  c.fillStyle = INK;
  hatch(c, [0, 0, w, h], -0.7, 7, 3.2, rng(5), { dir: 1, ragged: 0.1 });
}
