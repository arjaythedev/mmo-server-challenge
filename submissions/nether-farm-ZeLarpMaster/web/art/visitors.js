// The two figures that come to the player: the porter (a very tall, stooped bearer with a basket on his back) and Queen Anastasia (madder gown,
// the only crown in the game). Ink polygons through N, stencilled flat pigment, hatching, the bone halo that keeps dark things readable on the
// night ground. Units are world units, feet at (0, 0), facing right (+x). Each is baked once per scale into a sprite and blitted like the people
// (N.blit): no ink is drawn per frame. The porter's produce (client's own ripe crop sprites, half size) is blitted over the sprite.
import { N } from './ink.js';
import { C as Crops } from './crops.js';

const BONE = '#d6c9a6';
const W = 80, H = 80, OX = 40, OY = 66;      // the sprite box in units, anchor (feet) at OX, OY

function bake(key, k, body) {
  k = Math.min(k, N.KMAX);
  return N.sprite(key, k, W, H, OX, OY, (c, kk) => {
    body(c, N.P, N.rng(key.length * 7 + 3));
    c.setTransform(1, 0, 0, 1, 0, 0);
    N.grain(c, c.canvas.width, c.canvas.height, N.speckTile(96, 11, 0.0018));
    N.haloize(c, kk, 0.55);
  });
}
const poly = (c, pts, fill, r, lw, jit) => N.shape(c, pts, fill, r, lw == null ? 0.8 : lw, jit == null ? 0.1 : jit);
const skull = (c, x, y, rx, ry, r, tilt) => {
  const p = N.P;
  poly(c, N.ngon(x, y, rx, ry, 9, r, 0.06, tilt || 0), p.paper, r, 0.8, 0.08);
  c.fillStyle = p.ink; N.wedge(c, x - rx * 0.1, y + ry * 0.9, x + rx * 0.7, y + ry * 1.5, rx * 0.8);       // jaw
};

/* ---- the porter: a very tall, stooped bearer; a wicker basket on his back that rides higher than his head; a T-staff in one long hand.
   The torso, the back and the basket are drawn in a frame leaned forward 30 degrees about the hips; legs, hem, arms and head in the upright one. */
const LEAN = 0.52, HIP = [-1, -19.5];
const rot = (x, y) => [HIP[0] + x * Math.cos(LEAN) - y * Math.sin(LEAN), HIP[1] + x * Math.sin(LEAN) + y * Math.cos(LEAN)];   // leaned frame -> figure frame
export const PORTER_PRODUCE = [[-15, -25.5], [-10.5, -26.5], [-6, -25.8]].map(([x, y]) => rot(x, y));   // where the produce stands in the rim, in the figure frame
export function porterBody(c, p, r) {
  const ink = p.ink, paper = p.paper;
  c.fillStyle = ink; N.wedge(c, -3, 0.5, 17, 3.2, 2.2); N.wedge(c, 2, 1.5, 14, 4.4, 1.3);
  // legs: long bones, the knees bent under the load
  const leg = (pts) => { c.fillStyle = ink; N.line(c, pts, 3.0, r, { uni: true, wob: 0.05, step: 3 }); c.fillStyle = BONE; N.line(c, pts.map(([x, y]) => [x + 0.15, y]), 1.5, r, { uni: true, wob: 0.03, step: 3 }); };
  leg([[-2.5, -14], [-5, -7.5], [-4.6, -0.8]]); leg([[3, -14], [8, -8], [7.8, -0.8]]);
  c.fillStyle = ink; N.wedge(c, -9, 0.3, -3, 0.1, 2.4); N.wedge(c, 5, 0.3, 13, 0.2, 2.6);
  // the T-staff, planted in front: the crutch of a man who has carried too long
  c.fillStyle = ink; N.line(c, [[19, -1], [19.4, -15], [19.2, -26]], 2.3, r, { uni: true, wob: 0.06, step: 3 });
  N.line(c, [[14.5, -26.6], [19.2, -27.4], [23.5, -26]], 2.0, r, { uni: true, wob: 0.08, step: 3 });
  c.fillStyle = BONE; N.line(c, [[19.1, -2], [19.4, -15], [19.2, -25.6]], 0.8, r, { uni: true, wob: 0.03, step: 3 });
  // the hem of the coat, upright, torn into points
  const hem = [[-7.5, -22], [7.5, -22], [7, -12.5], [4.6, -9.5], [2.6, -12], [0, -8.8], [-2.6, -11.5], [-5, -9.2], [-7, -12]];
  poly(c, hem, ink, r, 1.0, 0.16);
  c.save(); N.poly(c, hem, r, 0, 0, 1e9); c.clip(); c.fillStyle = BONE; N.hatch(c, [-10, -23, 10, -8], 1.25, 2.6, 0.55, r, { dir: 1, ragged: 0.45 }); c.restore();
  // ---- the leaned frame: basket, back, shoulders
  c.save(); c.translate(HIP[0], HIP[1]); c.rotate(LEAN);
  const bk = [[-18, -28], [-3, -27], [-4, -5], [-15, -4]];
  poly(c, bk, BONE, r, 1.1, 0.12);
  c.save(); N.poly(c, bk, r, 0, 0, 1e9); c.clip(); c.fillStyle = ink;
  for (let j = 0; j < 8; j++) { const y = -26 + j * 3.1, off = j % 2 ? 2 : 0; for (let i = 0; i < 5; i++) N.wedge(c, -19 + off + i * 4.2, y, -19 + off + i * 4.2 + 2.9, y + 0.15, 0.95); }   // the weave: rows of dashes, each row half a step on
  for (let i = 0; i < 4; i++) N.wedge(c, -16.5 + i * 3.6, -28, -16.5 + i * 3.6 + 0.3, -4, 0.55);   // the staves
  c.restore();
  c.fillStyle = ink; N.line(c, [[-19, -28.4], [-10, -28.8], [-2.6, -27.6]], 2.6, r, { uni: true, wob: 0.06, step: 3 });   // the rim
  N.line(c, [[-15.6, -4.2], [-10, -3.6], [-3.6, -4.8]], 2.0, r, { uni: true, wob: 0.06, step: 3 });
  N.line(c, [[-18.4, -28], [-17, -16], [-15.4, -4]], 1.5, r, { uni: true, wob: 0.05, step: 3 });
  // the back: a black coat over a long spine, shoulder-blade first
  const back = [[-4.5, -4], [-3, -9], [-1.5, -17.5], [1, -19], [5, -17.5], [7, -12], [6, -4], [1, 4], [-4, 4]];
  poly(c, back, ink, r, 1.0, 0.14);
  c.save(); N.poly(c, back, r, 0, 0, 1e9); c.clip(); c.fillStyle = BONE; N.hatch(c, [-5, -19, 7, 4], 1.4, 2.5, 0.55, r, { dir: 1, ragged: 0.5 }); c.restore();
  c.restore();
  // the strap over the shoulder and across the chest
  const s0 = rot(-3, -24), s1 = rot(2, -17.5), s2 = rot(6.5, -8);
  c.fillStyle = ink; N.line(c, [s0, s1, s2], 1.7, r, { uni: true, wob: 0.05, step: 2.6 });
  // arms: long, jointed; the near hand on the staff
  const arm = (pts, w) => { c.fillStyle = ink; N.line(c, pts, w + 1.5, r, { uni: true, wob: 0.04, step: 2.6 }); c.fillStyle = BONE; N.line(c, pts, w, r, { uni: true, wob: 0.03, step: 2.6 }); };
  const sh = rot(2.5, -16);
  arm([sh, [sh[0] + 5, sh[1] + 8], [sh[0] + 9, sh[1] + 13], [18.6, -12]], 1.5);
  poly(c, N.ngon(19.2, -11.3, 1.7, 2.0, 6, r, 0.1), paper, r, 0.6, 0.05);
  // the head: a skull hung forward and low on a long neck, a cowl of the coat behind it
  const hd = [sh[0] + 9.5, sh[1] + 3.6];
  c.fillStyle = ink; N.line(c, [sh, [sh[0] + 5, sh[1] + 1], hd], 3.2, r, { uni: true, wob: 0.05, step: 2.6 });
  c.fillStyle = BONE; N.line(c, [[sh[0] + 0.2, sh[1]], [sh[0] + 5, sh[1] + 0.9], [hd[0] - 1, hd[1] - 0.2]], 1.2, r, { uni: true, wob: 0.03, step: 2.6 });
  poly(c, [[sh[0] - 2.5, sh[1] - 7], [sh[0] + 3.5, sh[1] - 7.5], [sh[0] + 10.5, sh[1] - 4], [sh[0] + 12.2, sh[1] + 1.5], [sh[0] + 6, sh[1] + 1.5], [sh[0] + 1, sh[1] - 0.5], [sh[0] - 3, sh[1] - 3]], ink, r, 0.9, 0.1);
  skull(c, hd[0] + 4.2, hd[1] + 0.4, 4.1, 4.5, r, 0.35);
  c.fillStyle = ink; c.beginPath(); c.ellipse(hd[0] + 3, hd[1] - 0.6, 1.2, 1.55, 0.3, 0, 6.3); c.fill(); c.beginPath(); c.ellipse(hd[0] + 6.6, hd[1] + 0.1, 1.05, 1.35, 0.3, 0, 6.3); c.fill();
  N.wedge(c, hd[0] + 4.8, hd[1] + 2, hd[0] + 5.1, hd[1] + 3.6, 0.9); c.fillStyle = paper; for (let i = 0; i < 3; i++) c.fillRect(hd[0] + 3.6 + i * 1.4, hd[1] + 4.4, 0.6, 1);
}
// o: { scale, fl (mirrored), crops: the produce's crop numbers 0-4, up to three }
export function porter(ctx, x, y, o = {}) {
  const k = N.kSprite(ctx), spr = bake('porter', k, porterBody), sc = o.scale || 0.85, dir = o.fl ? -1 : 1;
  N.blit(ctx, spr, x, y, sc, o.fl);
  const crops = o.crops || [0];
  PORTER_PRODUCE.forEach(([px, py], i) => Crops.drawPlantScaled(ctx, x + dir * px * sc, y + py * sc - 2, { crop: crops[i % crops.length], stage: 3, seed: i }, 0.5 * sc));
}

/* ---- Queen Anastasia: young, dead, a little odd. Madder gown (the one big flat red that is not you), long black hair, a bone crown worn crooked
   with one madder stone (the only crown in the game), the head tilted, one eye socket larger than the other, a folded paper boat in her hand. */
export function queenBody(c, p, r) {
  const ink = p.ink, paper = p.paper, red = p.red;
  c.fillStyle = ink; N.wedge(c, -4, 0.5, 14, 2.8, 2.0); N.wedge(c, 1, 1.5, 11, 3.8, 1.2);
  // the gown: a bell to the ground, torn at the hem; madder printed a little off the line, shade cut in parallel strokes on the far side
  const gown = [[-3.4, -13.5], [3.4, -13.5], [5, -9], [8.2, -1.6], [5.4, -2.6], [3.2, -0.3], [0.8, -2.5], [-1.6, -0.2], [-4, -2.4], [-6.2, -0.3], [-8.3, -1.7], [-5, -9]];
  poly(c, gown, ink, r, 1.0, 0.12);
  N.pig(c, gown, red, r, 0.9, 0.5, 0.3);
  c.save(); N.poly(c, gown, r, 0, 0, 1e9); c.clip(); c.fillStyle = ink; N.hatch(c, [1.5, -14, 9, 0], 1.15, 2.3, 0.7, r, { dir: 1, ragged: 0.45 }); c.restore();
  c.fillStyle = paper; N.wedge(c, -5.6, -3.3, -3.8, -8.4, 0.5); N.wedge(c, -2.6, -7, -2.2, -11.5, 0.45);   // lit folds, upper left
  // the hair, long and black, behind her
  poly(c, [[-5, -30], [2, -31.5], [5.6, -28], [5.2, -19], [3.6, -13], [1.5, -15.5], [-0.4, -12], [-3.2, -16], [-5.6, -20]], ink, r, 0.8, 0.14);
  c.fillStyle = BONE; N.wedge(c, -4, -28, -4.6, -20, 0.45); N.wedge(c, 3.6, -27, 4.1, -19, 0.4);
  // bodice, black, a bone collar; the neck a short bone
  poly(c, [[-3.2, -13.2], [-2.8, -20.5], [2.8, -20.5], [3.4, -13.2]], ink, r, 0.9, 0.08);
  c.fillStyle = paper; N.wedge(c, -2.8, -20.3, 0, -18.2, 0.8); N.wedge(c, 2.8, -20.3, 0, -18.2, 0.8);
  c.fillStyle = ink; N.line(c, [[0.2, -20.5], [0.4, -23.2]], 2.6, r, { uni: true, wob: 0.03, step: 3 }); c.fillStyle = BONE; N.line(c, [[0.2, -20.5], [0.4, -23.2]], 1.2, r, { uni: true, wob: 0.03, step: 3 });
  // arms: thin black sleeves, bone hands; the near one raised to hold the paper boat
  const arm = (pts) => { c.fillStyle = ink; N.line(c, pts, 2.5, r, { uni: true, wob: 0.04, step: 2.6 }); c.fillStyle = BONE; N.line(c, pts.slice(-2), 1.3, r, { uni: true, wob: 0.03, step: 2.6 }); };
  arm([[-2.6, -19.4], [-4.6, -14.5], [-4.4, -10.2]]);
  arm([[2.6, -19.4], [5.4, -15.2], [8.4, -15.8]]);
  poly(c, N.ngon(-4.3, -9.6, 1.2, 1.5, 6, r, 0.12), paper, r, 0.5, 0.05); poly(c, N.ngon(9, -15.9, 1.3, 1.3, 6, r, 0.12), paper, r, 0.5, 0.05);
  // the paper boat in the near hand
  poly(c, [[6.6, -18.2], [12.2, -18.4], [10.8, -15.6], [7.6, -15.4]], paper, r, 0.6, 0.06); poly(c, [[9, -18.3], [9.2, -22.4], [11.4, -18.4]], paper, r, 0.5, 0.05);
  // the head: tilted, the skull rounder and smaller-jawed than the crowd's; one socket larger
  c.save(); c.translate(0.6, -27); c.rotate(0.2);
  poly(c, N.ngon(0, 0, 4.2, 4.5, 9, r, 0.05), paper, r, 0.8, 0.07);
  c.fillStyle = ink; N.wedge(c, -0.5, 3.4, 1.2, 5.6, 2.6);
  N.poly(c, N.ngon(-1.6, -0.5, 1.2, 1.5, 5, r, 0.08, 0.5), r, 0.05, 0, 1e9); c.fill(); N.poly(c, N.ngon(2.1, -0.3, 0.9, 0.95, 5, r, 0.08, 1.2), r, 0.05, 0, 1e9); c.fill();
  N.wedge(c, 0.2, 1.2, 0.5, 2.4, 0.8); c.fillStyle = ink; N.line(c, [[-1.3, 3.5], [0.6, 3.9], [2.2, 3.2]], 0.5, r, { uni: true, wob: 0.03, step: 2 });
  c.fillStyle = paper; for (let i = 0; i < 3; i++) c.fillRect(-0.9 + i * 1.0, 4.1, 0.5, 0.9);
  // the crown, worn crooked: a bone band, five points (one shorter than the rest), one madder stone
  const crown = [[-3.6, -3.2], [-4.2, -7.4], [-2, -5], [-0.2, -8.6], [1.9, -5.2], [4.1, -7.8], [4.4, -3.4]];
  poly(c, crown, paper, r, 0.85, 0.05);
  c.fillStyle = ink; N.line(c, [[-3.6, -3.2], [0.4, -3.6], [4.4, -3.4]], 1.0, r, { uni: true, wob: 0.03, step: 2 });
  N.pig(c, [[-0.8, -4.9], [0.4, -5.9], [1.4, -4.9], [0.3, -3.9]], red, r, 0.9, 0.1, 0.1);
  c.restore();
}
// o: { scale, fl }
export function queen(ctx, x, y, o = {}) {
  const k = N.kSprite(ctx), spr = bake('queen', k, queenBody);
  N.blit(ctx, spr, x, y, o.scale || 1.12, o.fl);
}
