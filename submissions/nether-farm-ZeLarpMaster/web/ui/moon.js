/* The moon: a carved face that watches the Blessing.
 moon.draw(ctx, cx, cy, size, st)   size = diameter of the disc in CSS px (the canvas wants 1.18 x size for the rays)
 st = { gx, gy,        where it looks (unit vector, 0 = at you; the length is the strength, 0..1)
        lid,           0 wide open .. 1 as low as it goes (the 4 positions are 0, .28, .52, .76)
        mode,          'watch' | 'you' | 'landed' | 'attn'
        tilt }         a few degrees of head, optional
 Everything is ink on paper with two flat pigments: ochre (the lids, the cheeks) and woad (the shade). */
import * as W from './ink.js';
const { INK, PAPER, OCHRE, WOAD } = W;
export var M = {};
M.LIDS = [0, 0.28, 0.52, 0.76];
M.PAD = 1.24;

function poly(c, pts, seed, jit, nicks) { W.poly(c, pts, W.rng(seed), jit == null ? 0.3 : jit, nicks || 0); }
function fill(c, pts, col, seed, jit, nicks) { poly(c, pts, seed, jit, nicks); c.fillStyle = col; c.fill(); }
function ln(c, pts, w, seed, o) { c.fillStyle = INK; W.line(c, pts, w, W.rng(seed), o || { s0: 0.45, wob: 0.06, step: 3 }); }

// an eye as three curves in the eye's own frame: top lid line, lid edge (moves with the lid), bottom line
function eye(sx, L, tilt) {
  var top = [], edge = [], bot = [], N = 14, i;
  for (i = 0; i <= N; i++) {
    var u = i / N, x = sx * (u - 0.5) * 52;
    var p = Math.pow(u, 0.82);
    var t = -16.5 * Math.pow(Math.sin(Math.PI * p), 0.78) + 1.5 * u;
    var b = 11.5 * Math.pow(Math.sin(Math.PI * u), 0.9) - 1.2 * (1 - u);
    var e = t + L * (b - t) + (L > 0.02 ? tilt * (u - 0.5) * 13 * Math.min(1, L * 2.4) : 0);
    if (e > b - 1.5) e = b - 1.5;
    top.push([x, t]); bot.push([x, b]); edge.push([x, e]);
  }
  return { top: top, edge: edge, bot: bot };
}

function brow(sx, raise, tilt, thick) {
  var A = [[sx * 70, -31 - raise * 0.5 + tilt], [sx * 56, -42 - raise * 0.9 + tilt * 0.6], [sx * 40, -48 - raise], [sx * 24, -47 - raise * 0.9], [sx * 11, -42 - raise * 0.6 - tilt]];
  var out = A.slice(), i;
  for (i = A.length - 1; i >= 0; i--) out.push([A[i][0] - sx * 0.8, A[i][1] + thick * (0.55 + 0.45 * Math.sin(Math.PI * (i + 0.7) / (A.length + 0.4)))]);
  return out;
}

M.draw = function (c, cx, cy, size, st) {
  st = st || {};
  var S = size / 196, mode = st.mode || 'watch', L = Math.max(0, Math.min(0.8, st.lid || 0));
  var small = S < 0.5, bw = S < 0.45 ? 1.75 : S < 0.7 ? 1.25 : 1;
  var gx = st.gx || 0, gy = st.gy || 0, gl = Math.hypot(gx, gy);
  if (gl > 1) { gx /= gl; gy /= gl; }
  if (mode === 'you' || mode === 'attn') { gx = 0; gy = 0; }
  if (mode === 'landed') L = 0;
  if (mode === 'attn') L = Math.min(L, 0.12);
  c.save();
  c.translate(cx, cy); c.scale(S, S);
  if (st.tilt || mode === 'attn') c.rotate(((st.tilt || 0) + (mode === 'attn' ? -4 : 0)) * Math.PI / 180);
  var r = W.rng(11);

  // the night round it: a few paper gouges, never a glow
  if (!small) {
    c.fillStyle = PAPER;
    var arcs = [[104, 200, 262, 1.6], [111, 20, 74, 1.3], [118, 118, 176, 1.1], [106, 300, 352, 1.3]];
    arcs.forEach(function (a, k) {
      var pts = []; for (var q = 0; q <= 10; q++) { var an = (a[1] + (a[2] - a[1]) * q / 10) * Math.PI / 180; pts.push([Math.cos(an) * a[0], Math.sin(an) * a[0]]); }
      W.line(c, pts, a[3] * 1.4, W.rng(40 + k), { s0: 0.2, wob: 0.1, step: 4 });
    });
  }
  // attention: ticks round the rim
  if (mode === 'attn' || mode === 'landed') {
    c.fillStyle = INK;
    for (var k = 0; k < 7; k++) {
      var an = (-165 + k * 25 + (k % 2) * 4) * Math.PI / 180, l0 = 99, l1 = 99 + 12 + (k % 3) * 5;
      c.fillStyle = PAPER; W.wedge(c, Math.cos(an) * l0, Math.sin(an) * l0, Math.cos(an) * l1, Math.sin(an) * l1, 4.5 * bw);
    }
  }
  // the rim and the paper face
  fill(c, W.ngon(0, 0, 97, 97, 46, W.rng(3), 0.025), INK, 1, 0.5, 0.12);
  var facePts = W.ngon(0, 0, 90, 90, 46, W.rng(4), 0.02);
  fill(c, facePts, PAPER, 2, 0.45, 0.1);
  // the shade: woad on the lower right, cut with gouges
  c.save();
  poly(c, facePts, 2, 0.45, 0.1); c.clip();
  var inner = W.ngon(-14, -12, 84, 84, 46, W.rng(5), 0.02);
  c.beginPath();
  facePts.forEach(function (p, i) { i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]); }); c.closePath();
  inner.forEach(function (p, i) { i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]); }); c.closePath();
  c.save(); c.translate(1.6, 1.2); c.fillStyle = WOAD; c.fill('evenodd'); c.restore();
  c.clip('evenodd');
  c.fillStyle = INK;
  W.hatch(c, [-95, -95, 95, 95], 0.62, small ? 9 : 5.2, small ? 2.6 : 1.7, W.rng(6), { dir: 1, ragged: 0.15 });
  c.restore();

  // craters, few and off to the side
  if (!small) {
    [[-62, -66, 8, 1], [66, -58, 6, 2], [-78, 34, 6, 3], [72, 30, 7, 4], [40, 72, 8, 5], [-34, 76, 5, 6]].forEach(function (cr) {
      var rr = W.rng(70 + cr[3]);
      c.strokeStyle = INK; c.lineWidth = 2.2; W.poly(c, W.ngon(cr[0], cr[1], cr[2], cr[2] * 0.8, 7, rr, 0.12), rr, 0.5, 0); c.stroke();
      c.fillStyle = INK; W.wedge(c, cr[0] + cr[2] * 0.7, cr[1] - cr[2] * 0.2, cr[0] + cr[2] * 0.7, cr[1] + cr[2] * 0.7, 3);
    });
  }

  // sunken cheeks: short gouges under the bones, heavier on the dark side
  c.fillStyle = INK;
  if (!small) for (var g = 0; g < 6; g++) {
    W.wedge(c, -62 + g * 2.2, 22 + g * 5, -46 + g * 1.2, 30 + g * 5.5, 1.5 + g * 0.1);
    W.wedge(c, 64 - g * 2.2, 20 + g * 5, 50 - g * 1.2, 29 + g * 5.5, 1.9 + g * 0.1);
  }

  // the eyes
  var lids = (L > 0.02);
  [-1, 1].forEach(function (sx, i) {
    var ex = sx * 38, ey = -11;
    var tilt = (i === 0 ? 0.9 : 0.55) * (mode === 'you' ? 0.7 : 1);
    var Li = L * (i === 0 ? 1 : (mode === 'watch' ? 0.82 : 1));
    var E = eye(sx, Li, tilt);
    c.save(); c.translate(ex, ey); c.scale(1.15, 1.15);
    var outline = E.top.concat(E.bot.slice().reverse());
    // the skin above the eye, then the white
    var skin = []; E.top.forEach(function (p, k) { skin.push([p[0], p[1] - 4.5 * Math.sin(Math.PI * k / 14) - 1]); });
    fill(c, skin.concat(E.top.slice().reverse()), OCHRE, 90 + i, 0.2, 0);
    fill(c, outline, PAPER, 92 + i, 0.2, 0);
    c.save(); poly(c, outline, 92 + i, 0.2, 0); c.clip();
    // the iris
    var ir = mode === 'landed' ? 9 : 12.2;
    var ix = gx * (mode === 'landed' ? 0 : 15), iy = gy * 8 + (mode === 'landed' ? 0 : 1);
    if (sx * gx < 0 && gl > 0.3) ix *= 0.92;
    fill(c, W.ngon(ix, iy, ir, ir, 11, W.rng(95 + i), 0.05), INK, 95 + i, 0.15, 0);
    c.fillStyle = PAPER; c.fillRect(ix - ir * 0.5, iy - ir * 0.55, ir * 0.36, ir * 0.36);
    // the lid, in ochre, over it
    if (lids) {
      var lidPts = E.top.map(function (p) { return [p[0], p[1] - 6]; }).concat(E.edge.slice().reverse());
      fill(c, lidPts, OCHRE, 97 + i, 0.15, 0);
      c.fillStyle = INK;
      if (!small) for (var q = 0; q < 4; q++) { var u = 0.2 + q * 0.2, pe = E.edge[Math.round(u * 14)]; W.wedge(c, pe[0], pe[1] - 1, pe[0], pe[1] - 1 - L * 11, 1.2); }
    }
    c.restore();
    // the heavy lines
    ln(c, E.top.map(function (p) { return [p[0], p[1] - 0.5]; }), 5.4 * bw, 100 + i, { s0: 0.55, wob: 0.05, step: 3 });
    if (lids) ln(c, E.edge, 4.6 * bw, 104 + i, { s0: 0.7, wob: 0.05, step: 3 });
    ln(c, E.bot, 3.2 * bw, 108 + i, { s0: 0.4, wob: 0.05, step: 3 });
    // the bag under the eye
    if (!small) ln(c, [[sx * -17, 18], [sx * -4, 21], [sx * 11, 19], [sx * 22, 14]], 2.2, 112 + i, { s0: 0.2, wob: 0.05, step: 3 });
    c.restore();
  });

  // brows
  var raiseL = 0, raiseR = 7, tiltL = 3, tiltR = -1;
  if (mode === 'you') { raiseL = -2; raiseR = 9; }
  if (mode === 'landed') { raiseL = 14; raiseR = 14; tiltL = -3; tiltR = -3; }
  if (mode === 'attn') { raiseL = 11; raiseR = 1; tiltL = -2; tiltR = 4; }
  raiseL -= L * 7; raiseR -= L * 5;
  fill(c, brow(-1, raiseL, tiltL, 11 * bw), INK, 120, 0.4, 0.1);
  fill(c, brow(1, raiseR, tiltR, 10 * bw), INK, 121, 0.4, 0.1);
  if (!small) {
    c.fillStyle = PAPER;
    for (var h = 0; h < 5; h++) {
      W.wedge(c, -60 + h * 9, -35 - raiseL * 0.8 - 2 - h * 0.6, -50 + h * 9, -41 - raiseL * 0.9 - h, 1.1);
      W.wedge(c, 60 - h * 9, -36 - raiseR * 0.8 - 2 - h * 0.6, 50 - h * 9, -43 - raiseR * 0.9 - h, 1.1);
    }
  }

  // carved on, not drawn on: furrows over the brows, a crack down the left cheek
  if (!small) {
    c.fillStyle = INK;
    W.wedge(c, -30, -62, 4, -64, 1.8); W.wedge(c, -22, -70, 22, -72, 1.4); W.wedge(c, 10, -60, 44, -60, 1.6);
    ln(c, [[-86, -6], [-70, 6], [-62, 20], [-52, 27], [-49, 38]], 2.0, 150, { s0: 0.2, wob: 0.15, step: 3 });
    ln(c, [[-62, 20], [-72, 26]], 1.4, 151, { s0: 0.3, wob: 0.05, step: 2 }); ln(c, [[-52, 27], [-58, 36]], 1.2, 152, { s0: 0.3, wob: 0.05, step: 2 });
  }
  // the nose
  c.fillStyle = INK;
  W.line(c, [[3, -8], [2, 8], [-3, 22]], 6 * bw, W.rng(130), { s0: 0.5, wob: 0.06, step: 3 });
  fill(c, [[-15, 30], [-7, 24], [7, 25], [15, 31], [8, 37], [-7, 37]], INK, 131, 0.3, 0.1);
  c.fillStyle = PAPER; W.wedge(c, -9, 30, -3, 29, 1.4); W.wedge(c, 6, 30, 11, 31, 1.4);
  if (!small) { c.fillStyle = INK; for (var n = 0; n < 4; n++) W.wedge(c, 7 + n * 0.6, -2 + n * 6, 12 + n * 0.8, 0 + n * 6.4, 1.3); }

  // the mouth
  if (mode === 'landed') {
    ln(c, [[-30, 55], [-8, 57], [16, 55], [31, 52]], 5.4 * bw, 141, { s0: 0.4, wob: 0.06, step: 3 });
    fill(c, [[-9, 58], [9, 58], [7, 64], [-6, 64]], INK, 140, 0.3, 0.1);
  } else if (mode === 'attn') {
    ln(c, [[-34, 50], [-10, 56], [18, 56], [36, 51]], 5.4 * bw, 141, { s0: 0.4, wob: 0.06, step: 3 });
    ln(c, [[-34, 50], [-38, 56]], 3.6 * bw, 142, { s0: 0.6, wob: 0.04, step: 2 });
    fill(c, [[14, 58], [22, 58], [20, 66]], PAPER, 143, 0.1, 0); c.strokeStyle = INK; c.lineWidth = 1.5; c.stroke();
  } else {
    var smirk = mode === 'you' ? 8 : 3.5;
    ln(c, [[-33, 57], [-8, 56], [18, 53], [35, 50]], 5.2 * bw, 141, { s0: 0.4, wob: 0.06, step: 3 });
    ln(c, [[35, 50], [41, 50 - smirk]], 3.8 * bw, 142, { s0: 0.7, wob: 0.04, step: 2 });
    if (!small) { ln(c, [[46, 38], [49, 50]], 2.2, 144, { s0: 0.3, wob: 0.04, step: 2 }); ln(c, [[-44, 42], [-46, 52]], 2, 145, { s0: 0.3, wob: 0.04, step: 2 }); }
  }
  if (!small) { c.fillStyle = INK; for (var m = 0; m < 5; m++) W.wedge(c, -14 + m * 7, 63 + (m % 2) * 2, -6 + m * 7, 64 + (m % 2) * 2, 1.4); }
  c.restore();
};

/* Where the eyes go, from a bearing (radians, 0 = right, y down) and how far the Blessing is. */
M.gaze = function (angle) { return { gx: Math.cos(angle), gy: Math.sin(angle) }; };
/* The lid for the seconds left (60 down to 0): wide for the first 45, then it sinks to the 4th position. */
M.lidFor = function (secs) { return secs >= 45 ? 0 : Math.min(0.76, (45 - Math.max(0, secs)) / 45 * 0.76); };
