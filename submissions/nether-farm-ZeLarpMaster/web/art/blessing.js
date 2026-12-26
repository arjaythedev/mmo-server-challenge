/* The Blessing: a disc of bare paper with a hand-cut edge, and Stellura's hand at its centre. The disc grows in the first seconds of its
   minute and shrinks in the last three; the hand rises from a torn crack, folds one finger every twelve seconds, then closes into a fist
   and is dragged under. Both read the clock of the game (secs since it landed, secs left), so every player sees the same hand.
   `begin(ctx, b, t, left)` draws the paper, the crack and the rim; `centre(ctx, b, t, left)` draws the hand and `radius(t, left)` is the
   light's radius as a part of b.r; `sortY` is where, behind the hand, the people stand. */
import { N } from './ink.js';
import { hand } from './hand.js';

const SC = 2.667;                       // pixels per unit of the baked paper
let paper = null, rim = null, bakedR = 0;

const edgePts = (rad) => {
  const pts = [];
  for (let i = 0; i < 96; i++) { const a = i / 96 * Math.PI * 2, k = 1 + (N.h(i * 7 + 3) - 0.5) * 0.02 + (i % 5 === 0 ? -0.012 : 0); pts.push([Math.cos(a) * rad * k, Math.sin(a) * rad * k]); }
  return pts;
};
const edgePath = (c, rad) => N.poly(c, edgePts(rad), N.rng(77), 0.5, 0.1, 4);

/* the paper's grain: fibres, specks and the odd gravestone of the hand's own graveyard */
function paperTile() {
  const c = N.mk(256, 256), x = c.getContext('2d'), r = N.rng(3);
  x.fillStyle = N.P.paper; x.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 256 * 256 / 260; i++) {
    x.fillStyle = r() < 0.6 ? 'rgba(120,92,48,0.10)' : 'rgba(255,248,224,0.22)';
    x.save(); x.translate(r() * 256, r() * 256); x.rotate(r() * Math.PI); x.fillRect(0, 0, 1 + r() * 4, 1); x.restore();
  }
  for (let i = 0; i < 256 * 256 / 1500; i++) { x.fillStyle = 'rgba(70,48,24,0.16)'; x.fillRect(r() * 256, r() * 256, 1, 1); }
  return c;
}

function bake(R) {
  const n = Math.ceil((R + 12) * 2 * SC);
  paper = N.mk(n, n); rim = N.mk(n, n); bakedR = R;
  let x = paper.getContext('2d');
  x.setTransform(SC, 0, 0, SC, n / 2, n / 2);
  x.save(); edgePath(x, R); x.clip(); x.setTransform(1, 0, 0, 1, 0, 0);
  x.fillStyle = x.createPattern(paperTile(), 'repeat'); x.fillRect(0, 0, n, n);
  x.setTransform(SC, 0, 0, SC, n / 2, n / 2);
  const r = N.rng(11); x.fillStyle = '#d9cca8';
  for (let i = 0; i < 900; i++) { const a = r() * 6.283, d = Math.sqrt(r()) * R; x.fillRect(Math.cos(a) * d, Math.sin(a) * d, 2 + r() * 6, 0.35); }
  hand.ground(x, N.rng(11));
  x.restore();
  // the rim: a black cut line, with gouges thrown out into the night
  x = rim.getContext('2d'); x.setTransform(SC, 0, 0, SC, n / 2, n / 2);
  const ring = edgePts(R), er = N.rng(17); N.poly(x, ring, er, 0.5, 0.1, 4); x.lineWidth = 2.1; x.strokeStyle = N.P.ink; x.stroke(); x.fillStyle = N.P.ink;
  for (const q of ring) {
    if (er() > 0.8) continue;
    const a = Math.atan2(q[1], q[0]), l = 2 + er() * 5;
    N.wedge(x, q[0] + Math.cos(a), q[1] + Math.sin(a), q[0] + Math.cos(a + 0.5) * (1 + l), q[1] + Math.sin(a + 0.5) * (1 + l), 0.9);
  }
  hand.init();
}

export const sortY = hand.sortY;
/* The light's size as a part of the full radius, from the clock. */
export function radius(t, left) {
  const arrive = Math.max(0.14, N.ease((t - 0.8) / 1.1)), leave = left < 2.1 ? N.ease((2.1 - left) / 2.1) : 0;
  return Math.max(0.0001, arrive * (1 - leave));
}
/* The moment inside a minute where a point at distance d from the centre is lit, for the growth that comes up with the light. */
export function growth(d, t, left, R) {
  const up = N.ease((t - (0.8 + 1.1 * d / R + 0.15)) / 0.9), leave = left < 3 ? N.ease((3 - left) / 3) : 0;
  return up * (1 - leave);
}
export function begin(ctx, b, t, left) {
  if (!paper || bakedR !== b.r) bake(b.r);
  const s = radius(t, left), pw = paper.width / SC;
  ctx.save(); ctx.translate(b.x, b.y);
  ctx.save(); edgePath(ctx, b.r * s); ctx.clip();
  ctx.drawImage(paper, -pw / 2, -pw / 2, pw, pw);
  hand.under(ctx, t, left);
  ctx.restore();
  ctx.save(); ctx.scale(s, s); ctx.drawImage(rim, -pw / 2, -pw / 2, pw, pw); ctx.restore();
  ctx.restore();
}
export function centre(ctx, b, t, left, crowdX) {
  hand.setCrowd(crowdX || 0);
  ctx.save(); ctx.translate(b.x, b.y); hand.over(ctx, t, left); ctx.restore();
}
