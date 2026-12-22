/* The land answers the castle: what each hamlet and road shows at each stage, drawn from the stage alone (landplan.js says what each stage keeps).
   buildLand(altars, markets, roads) lists the things that stand on the land: rubble (until the land is scraped clean), green sprigs, clipped hedges
   along the paths and by each market, rose bushes, and the flowers round each altar. draw(ctx, thing, stage) paints one of them, as a cached sprite.
   Land holds the state view.js asks (`look`) and the ring that spreads from the player when a stage or a work rises. */
import { N } from './ink.js';
import { block, stoneCol } from './props.js';
import { look, sameState, ringRadius, RING_MS, RING_SQUASH } from '../landplan.js';

const sp = (ctx, key, bw, bh, ox, oy, fn) => N.sprite(key, N.kOf(ctx), bw, bh, ox, oy, fn);
const P = () => N.P;
const hedgeCol = () => N.mix(N.P.ink, N.P.verd, 0.22);

// ---------------------------------------------------------------- where things stand
const at = (pts, d) => {                         // the point at arc length d along a polyline, and the unit tangent there
  let run = 0;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1], b = pts[k], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d <= run + L || k === pts.length - 1) { const u = Math.min(1, Math.max(0, (d - run) / L)); return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, (b[0] - a[0]) / L, (b[1] - a[1]) / L]; }
    run += L;
  }
  return [pts[0][0], pts[0][1], 1, 0];
};
const lengthOf = (pts) => { let t = 0; for (let k = 1; k < pts.length; k++) t += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]); return t; };

export function buildLand(altars, markets, roads) {
  const out = [];
  const add = (kind, x, y, seed, min, max) => out.push(max === undefined ? { kind, x, y, seed, min } : { kind, x, y, seed, min, max });
  altars.forEach((a, i) => {
    const m = markets[i];
    // hedges flank the way from the altar to its market (both sides) and the first stretch of every road that leaves the hamlet
    const hedgeAlong = (pts, d0, d1) => {
      for (let d = d0, n = 0; d <= d1; d += 12, n++) {
        const [x, y, tx, ty] = at(pts, d);
        for (const side of [-1, 1]) {
          add('hedge', x - ty * side * 12, y + tx * side * 12, n * 2 + (side > 0 ? 1 : 0) + i, 5);
          if (n % 3 === (side > 0 ? 0 : 1)) add('flower', x - ty * side * 24, y + tx * side * 24, n + i, 8);   // clumps along the way, outside the hedge
        }
      }
    };
    hedgeAlong([[a.x, a.y], [m.x, m.y]], 58, lengthOf([[a.x, a.y], [m.x, m.y]]) - 50);
    for (const road of roads) {
      const first = road.pts[0], last = road.pts[road.pts.length - 1];
      if (first[0] === a.x && first[1] === a.y) hedgeAlong(road.pts, 64, 170);
      else if (last[0] === a.x && last[1] === a.y) hedgeAlong(road.pts.slice().reverse(), 64, 170);
    }
    for (const dx of [-46, 46]) for (const dy of [-6, 9]) add('hedge', m.x + dx, m.y + dy, i + dx, 5);            // a short hedge on each side of the stall
    // sprigs in the ground of the hamlet and its market; rubble there until the land is scraped clean
    for (let g = 0; g < 16; g++) { const an = N.h2(i, g, 31) * 6.283, d = 34 + N.h2(i, g, 32) * 135; add('sprig', a.x + Math.cos(an) * d * 1.25, a.y + Math.sin(an) * d * 0.8, g, 3); }
    for (let g = 0; g < 8; g++) { const an = N.h2(i, g, 33) * 6.283, d = 30 + N.h2(i, g, 34) * 70; add('sprig', m.x + Math.cos(an) * d * 1.2, m.y + Math.sin(an) * d * 0.8, g + 20, 3); }
    for (let g = 0; g < 8; g++) { const an = N.h2(i, g, 35) * 6.283, d = 85 + N.h2(i, g, 36) * 130; add('rubble', a.x + Math.cos(an) * d * 1.3, a.y + Math.sin(an) * d * 0.85, g, 0, 0); }
    for (let g = 0; g < 4; g++) { const an = N.h2(i, g, 37) * 6.283, d = 40 + N.h2(i, g, 38) * 60; add('rubble', m.x + Math.cos(an) * d * 1.2, m.y + Math.sin(an) * d * 0.8, g + 9, 0, 0); }
    // roses: bushes by the altar and the stall (the hedges wear theirs from the same stage)
    for (let g = 0; g < 4; g++) { const an = 0.7 + g * 1.57; add('bush', a.x + Math.cos(an) * 74, a.y + Math.sin(an) * 44, g + i, 6); }
    add('bush', m.x - 36, m.y - 16, i, 6); add('bush', m.x + 38, m.y - 14, i + 1, 6);
    // flowers round the altar: the last step
    for (let g = 0; g < 12; g++) { const an = g / 12 * 6.283 + 0.2; add('flower', a.x + Math.cos(an) * (46 + (g % 2) * 12), a.y + 8 + Math.sin(an) * (20 + (g % 2) * 6), g + i, 8); }
  });
  return out;
}

// ---------------------------------------------------------------- the sprites
function bloom(c, x, y, rad, r, col) {            // one small pale rosette: a ring of paper petals, never drawn in a pair
  N.shape(c, N.ngon(x, y, rad, rad * 0.85, 7, r, 0.3), col, r, 0.5, 0.05);
}
/* One continuous clipped mass: a flat top with a paper sliver on its lit left, ink along the foot and parallel cuts on the shaded side. No outline at the ends,
   so neighbouring pieces run together into one hedge; the roses (stage 6) are a few rosettes on the top edge, irregularly spaced. */
function hedgeBody(c, r, roses, w, h, v) {
  const p = P();
  c.fillStyle = p.ink; for (let i = 0; i < 3; i++) N.wedge(c, -w + i * 7, 0.6, -w + i * 7 + 9, 3.6 + (i % 2) * 1.6, 1.2);   // its shadow
  c.fillStyle = hedgeCol(); c.fillRect(-w - 1, -h, 2 * w + 2, h + 0.4);
  c.fillStyle = p.ink; c.fillRect(-w - 1, -0.4, 2 * w + 2, 1.1); c.fillRect(-w - 1, -h - 0.5, 2 * w + 2, 0.9);                 // the foot and the clipped top
  c.fillStyle = p.verd; c.fillRect(-w - 1, -h + 0.9, 2 * w + 2, 1.3);                                                            // a flat strip of pigment, off the line
  c.fillStyle = p.paper; N.wedge(c, -w - 1, -h - 0.4, w + 1, -h - 0.7, 0.45);                                                    // lit upper left
  c.fillStyle = p.ink; for (let i = 0; i < 5; i++) { const x = -w + 1 + i * (2 * w) / 5; N.wedge(c, x + 1.5, -h + 2.6, x - 0.5, -0.8, 0.45); }   // parallel cuts, shaded side
  if (roses && v % 3 === 0) bloom(c, -w + 3 + r() * (2 * w - 6), -h - 0.2, 1.7, r, p.paper);
}
const SPRITES = {
  hedge(c, r, o) { hedgeBody(c, r, o.roses, 7.5, 5.5, o.seed); },
  bush(c, r, o) {                                 // a rose bush: a low round mass in bloom
    const p = P(), pts = N.ngon(0, -5, 7.5, 5, 11, r, 0.12);
    c.fillStyle = p.ink; for (let i = 0; i < 4; i++) N.wedge(c, -8 + i * 5, 0.5, -3 + i * 5 + 8, 4 + (i % 2) * 2, 1.3);
    N.shape(c, pts, hedgeCol(), r, 0.8, 0.1); N.pig(c, pts, p.verd, r, 0.55, 0.4, 0.3);
    for (const bx of [-5, -0.5, 4]) bloom(c, bx + (r() - 0.5) * 2, -7 - r() * 3.5, 1.7, r, p.paper);
  },
  sprig(c, r) {                                   // a few leaves with a little green pigment, set slightly off their ink
    const p = P();
    for (let i = 0; i < 3; i++) {
      const dx = (i - 1) * 2.4, h = 5 + r() * 3.5, lean = (r() - 0.5) * 3;
      c.fillStyle = p.ink; N.wedge(c, dx, 0.2, dx + lean, -h, 1.5);
      c.fillStyle = p.verd; N.wedge(c, dx + 0.7, 0, dx + lean + 0.9, -h + 0.5, 1.1);
    }
    c.fillStyle = p.ink; N.wedge(c, -3, 0.6, 4, 1.4, 0.9);
  },
  rubble(c, r) {                                  // a heap of broken stone
    for (let i = 0; i < 5; i++) block(c, -8 + i * 3.4 + (r() - 0.5) * 3, -2 - (i % 3) * 2.4 - r(), 4 + r() * 5, 2.6 + r() * 3, r, stoneCol(r));
    c.fillStyle = P().ink; N.wedge(c, -9, 1, 9, 4.5, 1.4);
  },
  flower(c, r, o) {                               // a clump of three flowers, heads about a crop's size: paper petals round an ochre heart
    const p = P();
    [[-7, 9], [0, 13], [7, 10]].forEach(([dx, h], i) => {
      c.fillStyle = p.ink; N.wedge(c, dx - 0.5, 0.4, dx + 0.5, -h + 3, 1.3); c.fillStyle = p.verd; N.wedge(c, dx - 0.3, 0.2, dx + 0.3, -h + 3, 0.8);
      for (let k = 0; k < 5; k++) { const a = k * 1.2566 + i, px = dx + Math.cos(a) * 3.1, py = -h + Math.sin(a) * 2.8; N.shape(c, N.ngon(px, py, 2.4, 2.2, 6, r, 0.2), p.paper, r, 0.5, 0.05); }
      N.shape(c, N.ngon(dx, -h, 2, 1.9, 6, r, 0.15), p.ochre, r, 0.5, 0.05);
    });
    c.fillStyle = p.verd; N.wedge(c, -9, 0.4, -4, -3, 0.8); N.wedge(c, 4, 0.4, 10, -3.4, 0.8);
  },
};
const SIZE = { hedge: [30, 24, 15, 19], bush: [30, 28, 15, 21], sprig: [16, 16, 8, 12], rubble: [30, 20, 15, 14], flower: [30, 28, 15, 24] };
/* One thing of the land, at `stage` (the roses on a hedge come with stage 6). */
export function draw(ctx, t, stage) {
  const roses = t.kind === 'hedge' && stage >= 6, v = t.kind === 'flower' || t.kind === 'sprig' || t.kind === 'rubble' ? t.seed % 4 : t.seed % 6;
  const [bw, bh, ox, oy] = SIZE[t.kind];
  const spr = sp(ctx, `land_${t.kind}${v}${roses ? 'r' : ''}`, bw, bh, ox, oy, (c) => SPRITES[t.kind](c, N.rng(t.kind.length * 97 + v * 13 + 5), { roses, seed: v }));
  N.blit(ctx, spr, t.x, t.y);
}

// ---------------------------------------------------------------- the state, and the ring
let cur = { stage: 0, works: 0 }, wave = null;
export const Land = {
  get wave() { return wave; },
  /* every frame: `r` = game.restoration(). With no ring running the settled state is just what the total says (a join, or a total that arrives late). */
  sync(r, now) {
    if (wave && now - wave.t0 >= RING_MS) { cur = wave.to; wave = null; }
    if (!wave && (cur.stage !== r.stage || cur.works !== r.works)) cur = { stage: r.stage, works: r.works };
  },
  /* a step or a work rose: the new state spreads from (x, y) and out to `reach` over RING_MS */
  begin(r, x, y, reach, now) {
    const to = { stage: r.stage, works: r.works }, from = wave ? wave.to : cur;
    if (sameState(from, to)) return;
    wave = { x, y, t0: now, reach, from, to };
  },
  look: (x, y, now) => look(cur, wave, x, y, now),
  /* the ring itself, on the ground under everything that stands: a broken line, ink under paper */
  ring(ctx, now) {
    if (!wave || now - wave.t0 >= RING_MS) return;
    const R = ringRadius(now - wave.t0, wave.reach), p = N.P;
    ctx.save(); ctx.beginPath(); ctx.ellipse(wave.x, wave.y, R, R * RING_SQUASH, 0, 0, 6.2832);
    ctx.setLineDash([11, 7]); ctx.lineCap = 'butt';
    ctx.lineWidth = 3.6; ctx.strokeStyle = p.ink; ctx.stroke();
    ctx.lineWidth = 1.6; ctx.strokeStyle = p.paper; ctx.stroke();
    ctx.restore();
  },
};
