/* Small woodcuts for the margins. Every function draws into a 2D context at (x, y) = the centre, s = scale (the picture is
 about 40 units wide at s = 1). Ink first, then flat pigments printed a little off the line, paper highlights cut last.
 Colour only means something: madder = mine, ochre = ripe / coin, verdigris = the church, woad = shade and water. */
import * as W from './ink.js';
const { INK, PAPER, RED: MAD, OCHRE: OCH, VERD: VER, WOAD: WOA } = W;
export var P = {};
var DIM = '#8a8168';   // paper gone grey: the town on the map, so that the Blessing is the one bright thing

function R(seed) { return W.rng(seed); }
function fp(c, pts, col, seed, jit) { W.poly(c, pts, R(seed), jit == null ? 0.25 : jit, 0.05); c.fillStyle = col; c.fill(); }
function op(c, pts, w, seed, jit) { W.poly(c, pts, R(seed), jit == null ? 0.25 : jit, 0.05); c.lineWidth = w; c.strokeStyle = INK; c.lineJoin = 'miter'; c.stroke(); }
/* a coloured shape with its flat plate offset by (dx, dy) and the black line on top */
function pig(c, pts, col, seed, w, off) {
  off = off == null ? 0.8 : off;
  c.save(); c.translate(off, off * 0.8); fp(c, pts, col, seed, 0.2); c.restore();
  op(c, pts, w || 1.3, seed, 0.2);
}
function ink(c, pts, seed, jit) { fp(c, pts, INK, seed, jit); }
function ln(c, pts, w, seed, col) { c.fillStyle = col || INK; W.line(c, pts, w, R(seed), { s0: 0.4, wob: 0.05, step: 2.5 }); }
function ell(cx, cy, rx, ry, n, seed, jit) { return W.ngon(cx, cy, rx, ry, n, R(seed), jit == null ? 0.06 : jit); }
function at(c, x, y, s, fn) { c.save(); c.translate(x, y); c.scale(s, s); fn(); c.restore(); }

/* ---------------------------------------------------------------- the pointing hand */
P.hand = function (c, x, y, s, dir, mode, angle) {
  // cuff on the left, finger to the right; mode 'paper' = paper hand with ink line (for dark grounds), 'ink' = black hand
  at(c, x, y, s, function () {
    if (angle) c.rotate(angle);
    c.scale(dir || 1, 1);
    var r = R(5);
    var body = [[-6, -2.5], [-1.2, -3.0], [0.2, -2.0], [7.6, -0.9], [8.4, -0.1], [7.6, 0.6], [0.8, 0.9], [0.9, 2.2], [-0.4, 3.4], [-1.6, 4.0], [-6, 3.1]];
    var cuff = [[-9.5, -3], [-6.2, -3.3], [-6.2, 3.4], [-9.5, 3]];
    if (mode === 'paper') {
      c.fillStyle = PAPER; W.poly(c, body, r, 0.1); c.fill(); W.poly(c, cuff, r, 0.1); c.fill();
      c.strokeStyle = INK; c.lineWidth = 0.9; W.poly(c, body, R(6), 0.1); c.stroke(); W.poly(c, cuff, R(7), 0.1); c.stroke();
      c.fillStyle = INK; W.wedge(c, 0.4, 0.5, 6.8, -0.1, 0.5); W.wedge(c, -2.8, -1.6, -0.4, -1.4, 0.45); W.wedge(c, -3, 0.9, 0.2, 1.8, 0.4); W.wedge(c, -3.2, 2.6, -0.6, 3.1, 0.4);
    } else {
      c.fillStyle = INK; W.poly(c, body, r, 0.1); c.fill(); W.poly(c, cuff, r, 0.1); c.fill();
      c.fillStyle = PAPER; c.fillRect(-8.4, -2.7, 0.5, 5.4); c.fillRect(-7.4, -2.7, 0.5, 5.4);
      W.wedge(c, 0.4, 0.5, 6.8, -0.1, 0.45); W.wedge(c, -2.8, -1.6, -0.4, -1.4, 0.45); W.wedge(c, -3, 0.9, 0.2, 1.8, 0.4); W.wedge(c, -3.2, 2.6, -0.6, 3.1, 0.4);
    }
  });
};

/* ---------------------------------------------------------------- tools (ink on a paper block) */
P.scythe = function (c, x, y, s) {
  at(c, x, y, s, function () {
    c.fillStyle = INK; W.line(c, [[-13, 19], [-4, 4], [9, -15]], 3.4, R(1), { uni: true, wob: 0.1, step: 3 });
    ink(c, [[9, -16], [-1, -23], [-13, -21], [-20, -12], [-9, -15], [2, -9], [11, -12]], 2, 0.3);
    c.fillStyle = PAPER; W.wedge(c, 8, -15.5, -10, -18, 1.0); W.wedge(c, -4, -17, -13, -15, 0.8);
    ink(c, [[-5, 3], [-2, 1], [-1, 5], [-5, 6]], 3, 0.1);
  });
};
P.seedsack = function (c, x, y, s, col) {
  at(c, x, y, s, function () {
    ink(c, [[-9, -8], [-3, -11], [3, -11], [9, -8], [14, 6], [10, 16], [0, 18], [-10, 16], [-14, 6]], 4, 0.35);
    c.fillStyle = PAPER; W.wedge(c, -9, -4, -10, 12, 1.2); W.wedge(c, -5, 0, -6, 13, 1.0); W.wedge(c, 3, 2, 5, 14, 0.9);
    ink(c, [[-4, -12], [4, -12], [6, -17], [-6, -17]], 5, 0.2);
    c.strokeStyle = PAPER; c.lineWidth = 1.1; c.beginPath(); c.moveTo(-5, -10.5); c.lineTo(5, -10.5); c.stroke();
    c.fillStyle = col || INK; for (var i = 0; i < 4; i++) { c.fillRect(-16 + i * 1.5, 18 + (i % 2) * 1.5, 1.6, 1.6); }
  });
};
P.can = function (c, x, y, s) {
  at(c, x, y, s, function () {
    ink(c, [[-10, -6], [8, -6], [9, 15], [-11, 15]], 6, 0.3);
    c.fillStyle = PAPER; W.wedge(c, -7, -3, -8, 11, 1.1); W.wedge(c, -3, -3, -4, 12, 0.9);
    ink(c, [[-4, -9], [4, -9], [4, -6], [-4, -6]], 7, 0.1);
    c.fillStyle = INK; W.line(c, [[9, 8], [16, 1], [21, -9]], 3.4, R(8), { uni: true, wob: 0.08, step: 3 });
    ink(c, [[18, -13], [26, -13], [24, -6], [19, -6]], 9, 0.2);
    c.fillStyle = PAPER; c.fillRect(20, -10, 1.2, 1.6); c.fillRect(23, -10, 1.2, 1.6);
    c.strokeStyle = INK; c.lineWidth = 3; c.beginPath(); c.moveTo(-10, -2); c.quadraticCurveTo(-21, -2, -19, 9); c.quadraticCurveTo(-18, 13, -11, 12); c.stroke();
    c.fillStyle = WOA; for (var i = 0; i < 3; i++) { c.fillRect(24 + i * 1.8, -3 + i * 3.4, 1.6, 2.4); }
  });
};
/* a stack of coins (ochre disc, ink stamp) */
P.coin = function (c, x, y, s) {
  at(c, x, y, s, function () {
    var back = ell(5, -5, 11, 11, 12, 33, 0.04), front = ell(-3, 4, 12.5, 12.5, 12, 31, 0.04);
    pig(c, back, OCH, 33, 1.8, 1.2); c.save(); c.fillStyle = INK; W.wedge(c, 3, -13, 12, -3, 2.4); c.restore();
    pig(c, front, OCH, 31, 2, 1.2);
    c.strokeStyle = INK; c.lineWidth = 1.1; W.poly(c, ell(-3, 4, 8.4, 8.4, 9, 32, 0.05), R(34), 0.15, 0); c.stroke();
    c.fillStyle = INK; W.wedge(c, -3, -1.5, -3, 9.5, 2.6); W.wedge(c, -8, 3, 2, 3, 2.2);
    c.fillStyle = PAPER; W.wedge(c, -9, -4, -5, -8, 1.3);
  });
};

/* ---------------------------------------------------------------- the five crops, ripe (colour) or not (ink) */
P.crop = function (c, x, y, s, k, ripe) {
  at(c, x, y, s, function () {
    var col = function (pig) { return ripe ? pig : null; };
    var leaf = function (pts, pc, sd) { if (ripe) pig(c, pts, pc, sd, 1.2, 0.7); else { ink(c, pts, sd, 0.2); } };
    var hi = function (a, b, d, e) { c.fillStyle = ripe ? PAPER : PAPER; W.wedge(c, a, b, d, e, 0.9); };
    if (k === 1) { // Dead-nettle
      ln(c, [[0, 18], [0, -16]], 2.8, 11);
      [[8, 3], [-7, -1], [6, -9], [-5, 12]].forEach(function (p, i) { leaf(i % 2 ? [[0, p[1] + 1], [p[0] * 1.9, p[1] - 4], [p[0] * 1.2, p[1] + 4]] : [[0, p[1] + 1], [p[0] * 1.9, p[1] - 4], [p[0] * 1.2, p[1] + 4]], VER, 12 + i); });
      [[-3, 1], [4, -7], [-3, -13]].forEach(function (p, i) { fp(c, [[p[0] - 3, p[1] + 2], [p[0], p[1] - 3], [p[0] + 3.5, p[1] + 2]], ripe ? PAPER : INK, 20 + i, 0.2); if (ripe) { c.strokeStyle = INK; c.lineWidth = 0.9; W.poly(c, [[p[0] - 3, p[1] + 2], [p[0], p[1] - 3], [p[0] + 3.5, p[1] + 2]], R(20 + i), 0.2, 0); c.stroke(); } });
      c.fillStyle = ripe ? INK : INK; for (var i = 0; i < 5; i++) W.wedge(c, -9 + i * 4, -17 - (i % 2) * 2, -9 + i * 4 + 1, -21 - (i % 2) * 3, 1.3);
    } else if (k === 2) { // Mandrake
      var root = [[-8, -3], [-3, -9], [4, -9], [9, -3], [8, 7], [4, 13], [5, 20], [1, 14], [-2, 20], [-4, 12], [-8, 8]];
      if (ripe) pig(c, root, OCH, 31, 1.5, 1); else ink(c, root, 31, 0.3);
      c.fillStyle = ripe ? INK : PAPER;
      c.fillRect(-5, -4, 3, 3); c.fillRect(2, -4, 3, 3);
      fp(c, [[-3.5, 2], [3.5, 2], [2.5, 8], [-2.5, 8]], ripe ? INK : PAPER, 32, 0.2);
      [[-3, -10, -9, -20], [0, -10, 0, -22], [3, -10, 9, -19]].forEach(function (l, i) { leaf([[l[0], l[1]], [l[2] - 3, l[3] + 4], [l[2], l[3]], [l[2] + 3, l[3] + 4]], VER, 33 + i); });
    } else if (k === 3) { // Love-lies-bleeding
      ln(c, [[-1, 20], [0, 6], [-8, -8]], 2.6, 41);
      [[-9, -8, -12, 14], [-3, -8, -4, 19], [4, -6, 5, 17]].forEach(function (t, i) {
        var pts = [[t[0] - 3, t[1]], [t[0] + 3, t[1] - 1], [t[2] + 2, t[3]], [t[2] - 1, t[3] + 3], [t[2] - 3, t[3]]];
        if (ripe) pig(c, pts, MAD, 42 + i, 1.3, 0.8); else ink(c, pts, 42 + i, 0.2);
        c.fillStyle = PAPER; W.wedge(c, t[0] - 0.5, t[1] + 3, t[2] + 0.5, t[3] - 3, 0.8); W.wedge(c, t[0] + 1.5, t[1] + 4, t[2] + 1.5, t[3] - 5, 0.7);
      });
      leaf([[0, -8], [10, -16], [8, -6]], VER, 45);
    } else if (k === 4) { // Crystal Lotus
      var pet = [[[-16, 4], [-12, -7], [-6, 6]], [[-8, 6], [-2, -14], [5, 6]], [[4, 6], [11, -8], [16, 4]], [[-5, 8], [-3, -2], [6, 8]]];
      pet.forEach(function (p, i) { if (ripe) pig(c, p, i === 3 ? PAPER : WOA, 51 + i, 1.4, 0.8); else ink(c, p, 51 + i, 0.2); });
      c.fillStyle = PAPER; W.wedge(c, -3, -9, -2, 1, 1.4); W.wedge(c, 10, -3, 11, 3, 1.2);
      ink(c, [[-17, 9], [-4, 7], [17, 8], [14, 13], [-14, 13]], 55, 0.25);
      if (ripe) { c.fillStyle = PAPER; W.wedge(c, -7, 10.5, 4, 10.3, 1); }
    } else { // Holy Punica
      ln(c, [[0, 19], [1, 4], [-1, -6]], 3.4, 61);
      ln(c, [[1, 4], [10, -4]], 2.2, 62); ln(c, [[-1, 0], [-10, -6]], 2.2, 63);
      [[-11, -9, 9, 64], [3, -10, 9, 65], [11, -1, 8, 66]].forEach(function (f) {
        var pts = ell(f[0], f[1], f[2], f[2], 10, f[3], 0.05);
        if (ripe) { pig(c, pts, PAPER, f[3], 1.4, 0.5); } else { ink(c, pts, f[3], 0.12); }
        fp(c, [[f[0] - 3, f[1] - f[2] - 1], [f[0], f[1] - f[2] + 2], [f[0] + 3, f[1] - f[2] - 1]], INK, f[3] + 9, 0.1);
      });
      if (ripe) { fp(c, [[-14, -10], [-8, -7], [-9, -4], [-14, -5]], MAD, 70, 0.1); c.fillStyle = INK; c.fillRect(-13, -9, 1.4, 1.4); c.fillRect(-10.5, -7, 1.4, 1.4); }
      [[-14, 6, 7], [14, 9, 7]].forEach(function (l, i) { leaf([[l[0] * 0.2, l[1] + 4], [l[0], l[1] - 4], [l[0] * 0.5, l[1] + 7]], VER, 71 + i); });
    }
  });
};
/* crop colour, for a row or a bar */
P.cropColor = ['', VER, OCH, MAD, WOA, PAPER];

/* ---------------------------------------------------------------- the eight rank seals */
P.seal = function (c, x, y, s, rank) {
  at(c, x, y, s, function () {
    var back = rank >= 6 ? INK : PAPER, line = rank >= 6 ? PAPER : INK;
    c.save(); c.translate(1.1, 1); fp(c, ell(0, 0, 21, 21, 14, 80 + rank, 0.04), rank >= 4 ? (rank >= 6 ? WOA : VER) : OCH, 80 + rank, 0.3); c.restore();
    fp(c, ell(0, 0, 20.5, 20.5, 14, 80 + rank, 0.04), back, 80 + rank, 0.4);
    c.strokeStyle = INK; c.lineWidth = 2.6; W.poly(c, ell(0, 0, 20.5, 20.5, 14, 80 + rank, 0.04), R(80 + rank), 0.4, 0.05); c.stroke();
    c.save(); W.poly(c, ell(0, 0, 18.5, 18.5, 14, 90, 0.02), R(90), 0.2, 0); c.clip();
    var F = function (pts, col, sd) { fp(c, pts, col, 100 + sd, 0.15); };
    if (rank === 0) { // a ragged corpse in a shroud
      F([[-6, 16], [-7, -2], [-4, -10], [4, -10], [7, -2], [8, 16], [4, 13], [1, 17], [-2, 13]], INK, 1);
      F(ell(0, -10, 5.5, 6, 8, 102, 0.05), PAPER, 2); c.strokeStyle = INK; c.lineWidth = 1.2; W.poly(c, ell(0, -10, 5.5, 6, 8, 102, 0.05), R(3), 0.1, 0); c.stroke();
      c.fillStyle = INK; c.fillRect(-3, -11, 2, 2.4); c.fillRect(1.2, -11, 2, 2.4); c.fillStyle = PAPER; W.wedge(c, -4, 0, 2, 12, 1.1); W.wedge(c, 3, 2, 5, 12, 0.9);
    } else if (rank === 1) { // a hand coming up out of the ground
      c.fillStyle = INK;
      [[-6.5, 7, -8.5, -11], [-2.2, 6, -3, -16], [2.2, 6, 2.6, -15], [6.4, 7, 8.4, -9]].forEach(function (f, i) { W.line(c, [[f[0], f[1]], [f[2], f[3]]], 3.6, R(105 + i), { s0: 0.5, wob: 0.04, step: 2 }); });
      W.line(c, [[-8, 9], [-15, 1], [-14.5, -5]], 3.4, R(109), { s0: 0.6, wob: 0.04, step: 2 });
      F([[-9, 12], [-8.5, 4], [9, 4], [9.5, 12]], INK, 5);
      F([[-17, 20], [-12, 13], [-3, 15], [2, 12], [10, 15], [18, 20]], INK, 4);
      c.fillStyle = PAPER; W.wedge(c, 1, 5, 1, 12, 1.2); W.wedge(c, -4, 6, -4, 11, 1);
    } else if (rank === 2) { // a skull
      F(ell(0, -2, 12, 12, 10, 106, 0.06), INK, 6); F([[-6, 8], [6, 8], [5, 16], [-5, 16]], INK, 7);
      c.fillStyle = PAPER; c.fillRect(-4.5, 9, 1.6, 6); c.fillRect(-0.8, 9, 1.6, 6); c.fillRect(2.8, 9, 1.6, 6);
      F(ell(-5, -3, 3.6, 4.2, 6, 107, 0.1), PAPER, 8); F(ell(5, -3, 3.6, 4.2, 6, 108, 0.1), PAPER, 9);
      c.fillStyle = INK; c.fillRect(-5.6, -3, 2.4, 2.4); c.fillRect(3.8, -3, 2.4, 2.4); F([[0, 2], [-2, 6], [2, 6]], PAPER, 10);
      c.fillStyle = PAPER; W.wedge(c, -9, -10, -3, -12, 1.5);
    } else if (rank === 3) { // a tidy skeleton: skull, hat, collar
      F(ell(0, -1, 9.5, 10, 10, 110, 0.06), INK, 11); F([[-6, 6], [6, 6], [4, 12], [-4, 12]], INK, 12);
      c.fillStyle = PAPER; c.fillRect(-3.2, 7.5, 1.4, 3.8); c.fillRect(0, 7.5, 1.4, 3.8); c.fillRect(2.6, 7.5, 1.4, 3.8);
      F(ell(-4, -1, 3, 3.4, 6, 111, 0.1), PAPER, 13); F(ell(4, -1, 3, 3.4, 6, 112, 0.1), PAPER, 14);
      F([[-14, -8], [14, -8], [11, -12], [-11, -12]], OCH, 15); F([[-8, -12], [-7, -19], [7, -19], [8, -12]], OCH, 16);
      c.strokeStyle = INK; c.lineWidth = 1.5; W.poly(c, [[-14, -8], [14, -8], [11, -12], [-11, -12]], R(117), 0.1, 0); c.stroke(); W.poly(c, [[-8, -12], [-7, -19], [7, -19], [8, -12]], R(118), 0.1, 0); c.stroke();
      F([[-12, 14], [-6, 12], [0, 17], [6, 12], [12, 14], [12, 20], [-12, 20]], INK, 17);
    } else if (rank === 4) { // garden shears
      F([[0, 3], [-12, -17], [-7, -18], [3, -3]], INK, 18); F([[0, 3], [12, -17], [7, -18], [-3, -3]], INK, 19);
      c.fillStyle = PAPER; W.wedge(c, -10, -15, -3, -4, 0.9); W.wedge(c, 10, -15, 3, -4, 0.9);
      c.strokeStyle = INK; c.lineWidth = 2.6;
      c.beginPath(); c.moveTo(0, 3); c.lineTo(8, 13); c.moveTo(0, 3); c.lineTo(-8, 13); c.stroke();
      W.poly(c, ell(10, 16, 4.6, 4.6, 8, 122, 0.05), R(122), 0.1, 0); c.stroke(); W.poly(c, ell(-10, 16, 4.6, 4.6, 8, 123, 0.05), R(123), 0.1, 0); c.stroke();
      F(ell(0, 1, 2.6, 2.6, 6, 124, 0.1), VER, 22); F([[11, -9], [18, -12], [16, -4]], VER, 23);
    } else if (rank === 5) { // the key to the queen's garden, with an ivy leaf
      F(ell(-5, -8, 8, 8, 9, 125, 0.05), INK, 23); F(ell(-5, -8, 3.4, 3.4, 7, 126, 0.1), PAPER, 24);
      c.fillStyle = INK; W.line(c, [[-2, -3], [8, 13]], 4, R(127), { uni: true, wob: 0.05, step: 3 });
      F([[5, 8], [12, 6], [13, 9], [8, 11]], INK, 25); F([[8, 12], [14, 10], [15, 13], [10, 15]], INK, 26);
      F([[8, -12], [16, -10], [14, -2], [10, -4]], VER, 27); c.fillStyle = INK; W.wedge(c, 9, -11, 13, -4, 0.8);
    } else if (rank === 6) { // a hedge that has eyes
      F([[-16, 17], [-17, 2], [-11, -9], [-4, -14], [4, -14], [11, -9], [17, 2], [16, 17]], INK, 28);
      c.fillStyle = PAPER; for (var q = 0; q < 14; q++) { var hh = R(130 + q); W.wedge(c, -14 + hh() * 28, -9 + hh() * 24, -14 + hh() * 28, -7 + hh() * 24, 1.0); }
      F(ell(-6, -1, 4.2, 3.2, 8, 131, 0.05), PAPER, 29); F(ell(6, -1, 4.2, 3.2, 8, 132, 0.05), PAPER, 30);
      c.fillStyle = OCH; c.fillRect(-7, -2.5, 3.2, 3.2); c.fillRect(5, -2.5, 3.2, 3.2); c.fillStyle = INK; c.fillRect(-6, -2, 1.2, 2.2); c.fillRect(6, -2, 1.2, 2.2);
    } else { // a keyhole with one eye in it
      F([[-13, 17], [-10, -3], [-7, -12], [0, -15], [7, -12], [10, -3], [13, 17]], PAPER, 31);
      c.strokeStyle = PAPER; c.lineWidth = 1.2; c.beginPath(); c.moveTo(-17, 17); c.lineTo(17, 17); c.stroke();
      F(ell(0, -4, 8, 6, 10, 133, 0.05), INK, 32); c.save(); W.poly(c, ell(0, -4, 8, 6, 10, 133, 0.05), R(134), 0.1, 0); c.clip();
      F(ell(0, -4, 4, 4, 8, 135, 0.05), OCH, 33); c.fillStyle = INK; c.fillRect(-1.2, -6, 2.4, 4); c.restore();
      F([[-2.6, 3], [2.6, 3], [4, 16], [-4, 16]], INK, 34);
    }
    c.restore();
  });
};

/* ---------------------------------------------------------------- the crown: Queen Anastasia's, the only one (the map's mark and her edge pointer) */
P.crown = function (c, x, y, s, madder) {
  at(c, x, y, s, function () {
    if (madder) {   // the pointer's: a madder crown in an ink rim, on the disc's top edge
      c.fillStyle = INK; c.beginPath(); c.moveTo(-5.4, 1.2); c.lineTo(-5.8, -6.6); c.lineTo(-2.4, -3); c.lineTo(0, -7.8); c.lineTo(2.4, -3); c.lineTo(5.8, -6.6); c.lineTo(5.4, 1.2); c.closePath(); c.fill();
      c.fillStyle = MAD; c.beginPath(); c.moveTo(-4, 0); c.lineTo(-4.3, -4.6); c.lineTo(-1.9, -2); c.lineTo(0, -6); c.lineTo(1.9, -2); c.lineTo(4.3, -4.6); c.lineTo(4, 0); c.closePath(); c.fill();
      c.fillStyle = PAPER; c.fillRect(-0.8, -2.2, 1.6, 1.6);
      return;
    }
    c.fillStyle = INK; c.beginPath(); c.moveTo(-4, 0); c.lineTo(-4.4, -5.4); c.lineTo(-1.8, -2.4); c.lineTo(0, -6.4); c.lineTo(1.8, -2.4); c.lineTo(4.4, -5.4); c.lineTo(4, 0); c.closePath(); c.fill();
    c.fillStyle = PAPER; c.beginPath(); c.moveTo(-3, -0.8); c.lineTo(-3.3, -4.2); c.lineTo(-1.4, -2); c.lineTo(0, -5); c.lineTo(1.4, -2); c.lineTo(3.3, -4.2); c.lineTo(3, -0.8); c.closePath(); c.fill();
    c.fillStyle = MAD; c.fillRect(-0.9, -2.6, 1.8, 1.8);
  });
};

/* ---------------------------------------------------------------- the small map: the whole world, nine hamlets, the castle */
P.map = function (c, x, y, w, h, m) {
  // m = { me:[0..1,0..1], bless:[..]|null, blessIn, hamlets:[[u,v] x 9], castle:[u,v], plants:[[u,v]], ground:'#4a5a4c' }
  var r = R(200);
  c.save(); c.translate(x, y);
  c.fillStyle = INK; W.poly(c, [[0, 0], [w, 0], [w, h], [0, h]], r, 0.5, 0.12); c.fill();
  var ix = 4, iy = 4, iw = w - 8, ih = h - 8;
  c.fillStyle = m.ground || '#4a5a4c'; c.fillRect(ix, iy, iw, ih);
  c.save(); c.beginPath(); c.rect(ix, iy, iw, ih); c.clip();
  c.fillStyle = INK; W.hatch(c, [ix, iy, ix + iw, iy + ih], -0.55, 5, 0.9, R(201), { dir: 1, ragged: 0.4 });
  var X = function (u) { return ix + u * iw; }, Y = function (v) { return iy + v * ih; };
  // the paths: each hamlet to its neighbours along the rows and the columns of the 3 x 3
  var hl = m.hamlets || [], rows = hl.slice().sort(function (p, q) { return p[1] - q[1]; });
  var grid = [rows.slice(0, 3), rows.slice(3, 6), rows.slice(6, 9)].map(function (row) { return row.sort(function (p, q) { return p[0] - q[0]; }); });
  c.strokeStyle = DIM; c.lineWidth = 0.9; c.setLineDash([2.5, 2.5]); c.beginPath();
  grid.forEach(function (row, j) { row.forEach(function (p, i) {
    if (row[i + 1]) { c.moveTo(X(p[0]), Y(p[1])); c.lineTo(X(row[i + 1][0]), Y(row[i + 1][1])); }
    if (grid[j + 1] && grid[j + 1][i]) { c.moveTo(X(p[0]), Y(p[1])); c.lineTo(X(grid[j + 1][i][0]), Y(grid[j + 1][i][1])); }
  }); });
  c.stroke(); c.setLineDash([]);
  hl.forEach(function (p, k) {
    var hx = X(p[0]), hy = Y(p[1]), roof = [[hx - 3.2, hy + 2.6], [hx - 3.2, hy - 0.8], [hx, hy - 3.8], [hx + 3.2, hy - 0.8], [hx + 3.2, hy + 2.6]];
    fp(c, roof, DIM, 210 + k, 0.15);
    c.strokeStyle = INK; c.lineWidth = 1; W.poly(c, roof, R(220 + k), 0.1, 0); c.stroke();
  });
  // the castle: bigger, with two towers, one broken
  var cx = X(m.castle ? m.castle[0] : 0.5), cy = Y(m.castle ? m.castle[1] : 0.48);
  var cs = [[cx - 8, cy + 4], [cx - 8, cy - 4], [cx - 6, cy - 9], [cx - 4, cy - 4], [cx - 2, cy - 4], [cx, cy - 11], [cx + 2, cy - 4], [cx + 4, cy - 4], [cx + 6, cy - 7], [cx + 8, cy - 4], [cx + 8, cy + 4]];
  fp(c, cs, DIM, 230, 0.12);
  c.strokeStyle = INK; c.lineWidth = 1.3; W.poly(c, cs, R(231), 0.1, 0); c.stroke();
  c.fillStyle = INK; c.fillRect(cx - 1, cy, 2, 4);
  // my plants: a madder mark in an ink frame
  (m.plants || []).forEach(function (p) {
    var px = X(p[0]), py = Y(p[1]);
    c.fillStyle = DIM; c.fillRect(px - 2.6, py - 2.6, 5.2, 5.2); c.fillStyle = INK; c.fillRect(px - 2, py - 2, 4, 4); c.fillStyle = MAD; c.fillRect(px - 1.2, py - 1.2, 2.4, 2.4);
  });
  // my field, when I know where it is: a larger madder square in a bone frame, ploughed in rows, so that a small map still says where home is
  if (m.field) {
    var fx = X(m.field[0]), fy = Y(m.field[1]);
    c.fillStyle = PAPER; c.fillRect(fx - 6, fy - 6, 12, 12);
    c.fillStyle = INK; c.fillRect(fx - 5, fy - 5, 10, 10);
    c.fillStyle = MAD; c.fillRect(fx - 4, fy - 4, 8, 8);
    c.fillStyle = INK; c.fillRect(fx - 4, fy - 2, 8, 1); c.fillRect(fx - 4, fy + 1, 8, 1);
  }
  // the markets: an awning of their own, drawn over the Blessing's ring because each stands within a few pixels of an altar
  (m.markets || []).forEach(function (p) {
    var sx = X(p[0]), sy = Y(p[1]);
    c.fillStyle = INK; c.fillRect(sx - 6, sy - 4.5, 12, 9);
    c.fillStyle = OCH; c.fillRect(sx - 5, sy - 3.5, 10, 3.5);
    c.fillStyle = DIM; c.fillRect(sx - 3, sy - 3.5, 2, 3.5); c.fillRect(sx + 1, sy - 3.5, 2, 3.5);
    c.fillStyle = DIM; c.fillRect(sx - 4.5, sy + 0.5, 9, 3);
  });
  // the markets that want a crop in the bag: a coin over the awning (ink rim, ochre face), the only gold on the map
  (m.wanting || []).forEach(function (k) {
    var p = (m.markets || [])[k];
    if (!p) return;
    var sx = X(p[0]), sy = Y(p[1]) - 9.5;
    c.fillStyle = INK; c.beginPath(); c.arc(sx, sy, 4.6, 0, 7); c.fill();
    c.fillStyle = OCH; c.beginPath(); c.arc(sx, sy, 3.2, 0, 7); c.fill();
    c.fillStyle = INK; c.fillRect(sx - 0.6, sy - 1.8, 1.2, 3.6);
  });
  // the church: a verdigris square with a cross
  if (m.church) {
    var kx = X(m.church[0]), ky = Y(m.church[1]);
    c.fillStyle = INK; c.fillRect(kx - 5.5, ky - 5.5, 11, 11);
    c.fillStyle = VER; c.fillRect(kx - 4.5, ky - 4.5, 9, 9);
    c.fillStyle = INK; c.fillRect(kx - 0.8, ky - 3.5, 1.6, 7); c.fillRect(kx - 3, ky - 1.5, 6, 1.6);
  }
  // the Blessing: the only paper-white thing on the map (the town is dimmed paper), drawn last but for me so that no market hides it;
  // a bone line from me to it when it can be reached before it moves, a dim dashed one when it cannot
  if (m.bless) {
    var bx = X(m.bless[0]), by = Y(m.bless[1]);
    if (m.me && !m.blessIn) {
      c.beginPath(); c.moveTo(X(m.me[0]), Y(m.me[1])); c.lineTo(bx, by);
      if (m.reach) { c.lineCap = 'round'; c.strokeStyle = INK; c.lineWidth = 4; c.stroke(); c.strokeStyle = PAPER; c.lineWidth = 2; c.stroke(); }
      else { c.strokeStyle = DIM; c.lineWidth = 0.9; c.setLineDash([2, 3]); c.stroke(); c.setLineDash([]); }
    }
    var ring = ell(bx, by, 9.4, 9.4, 12, 242, 0.05);
    fp(c, ring, INK, 242, 0.2);
    var disc = ell(bx, by, 7.4, 7.4, 12, 240, 0.05);
    fp(c, disc, PAPER, 240, 0.2);
    c.fillStyle = INK; c.fillRect(bx - 1, by - 1, 2, 2);
  }
  // Queen Anastasia, when she stands somewhere: a madder disc in an ink rim with the crown over it
  if (m.queen) {
    var qx = X(m.queen[0]), qy = Y(m.queen[1]);
    c.fillStyle = PAPER; c.beginPath(); c.arc(qx, qy, 10, 0, 7); c.fill();
    c.fillStyle = INK; c.beginPath(); c.arc(qx, qy, 8.6, 0, 7); c.fill();
    c.fillStyle = MAD; c.beginPath(); c.arc(qx, qy, 7.2, 0, 7); c.fill();
    P.crown(c, qx, qy + 4.6, 1.5);   // the paper crown on the madder disc, in a paper ring: big enough to read at once

  }
  // me, in madder
  if (m.me) {
    var mx = X(m.me[0]), my = Y(m.me[1]);
    c.fillStyle = DIM; c.beginPath(); c.arc(mx, my, 5, 0, 7); c.fill();
    c.fillStyle = INK; c.beginPath(); c.arc(mx, my, 3.6, 0, 7); c.fill();
    c.fillStyle = MAD; c.beginPath(); c.arc(mx + 0.4, my + 0.3, 2.7, 0, 7); c.fill();
  }
  c.restore();
  c.strokeStyle = PAPER; c.lineWidth = 0.9; c.strokeRect(ix + 2.5, iy + 2.5, iw - 5, ih - 5);
  c.restore();
  function ground(mm) { return mm.ground || '#4a5a4c'; }
};

/* ---------------------------------------------------------------- notices with a woodcut of their own */
P.epic = function (c, x, y, s) { // a cracked seed pod with a bright core
  at(c, x, y, s, function () {
    pig(c, [[-14, 2], [-9, -12], [0, -17], [10, -11], [15, 3], [8, 14], [-2, 17], [-10, 12]], OCH, 300, 2, 1.4);
    c.fillStyle = INK; W.wedge(c, -1, -17, 3, 15, 2.6); W.wedge(c, 3, 0, 14, -6, 1.8);
    c.fillStyle = PAPER; W.wedge(c, -9, -10, -11, 2, 1.6); W.wedge(c, -5, -12, -8, 8, 1.2); fp(c, [[-2.5, -4], [0, -9], [2.5, -4], [0, 2]], PAPER, 301, 0.1);
    c.fillStyle = INK; for (var i = 0; i < 6; i++) W.wedge(c, 14 + i * 1.4, -12 + i * 5, 19 + i * 1.5, -11 + i * 5, 1.1);
  });
};
P.relic = function (c, x, y, s) { // Royal Flesh: a joint on a salver, under a small crown
  at(c, x, y, s, function () {
    pig(c, [[-15, 7], [-12, -4], [-3, -9], [8, -8], [15, 0], [13, 8], [0, 10]], MAD, 310, 2, 1.4);
    c.fillStyle = PAPER; W.wedge(c, -9, 3, 4, -3, 1.4); W.wedge(c, -6, 6, 8, 1, 1.0); fp(c, ell(9, -2, 2.8, 2.8, 7, 311, 0.1), PAPER, 311, 0.1);
    ink(c, [[-19, 11], [19, 11], [14, 16], [-14, 16]], 312, 0.3); c.fillStyle = PAPER; W.wedge(c, -13, 13.5, 10, 13.3, 1);
    ink(c, [[-8, -12], [-7, -19], [-3, -15], [0, -21], [3, -15], [7, -19], [8, -12]], 313, 0.2);
    fp(c, [[-6, -12], [-5.5, -15], [-2, -12]], OCH, 314, 0.1);
  });
};
P.key = function (c, x, y, s) { // The Silver Key
  at(c, x, y, s, function () {
    c.fillStyle = INK; W.line(c, [[-14, 12], [8, -10]], 5, R(320), { uni: true, wob: 0.05, step: 3 });
    var bow = ell(11, -13, 8.5, 8.5, 10, 321, 0.05);
    pig(c, bow, PAPER, 321, 2, 1.2); c.save(); W.poly(c, ell(11, -13, 3.2, 3.2, 8, 322, 0.1), R(322), 0.1, 0); c.fillStyle = INK; c.fill(); c.restore();
    c.fillStyle = WOA; W.wedge(c, 16, -17, 17, -9, 2.2);
    ink(c, [[-14, 12], [-9, 7], [-7, 12], [-3, 8], [-1, 12], [-6, 17], [-12, 17]], 323, 0.15);
    c.fillStyle = PAPER; W.wedge(c, -4, -2, 5, -10, 0.9);
  });
};
/* the wax of the three senders: the church (verdigris, a cross), the witch (woad, a crescent and a dot), the adventurers (ochre, crossed blades) */
P.sender = function (c, x, y, s, who) {
  at(c, x, y, s, function () {
    var col = [VER, WOA, OCH][who], pts = ell(0, 0, 17, 16, 11, 340 + who, 0.12);
    c.save(); c.translate(1.4, 1.2); fp(c, pts, col, 340 + who, 0.5); c.restore();
    c.strokeStyle = INK; c.lineWidth = 2.2; W.poly(c, pts, R(340 + who), 0.5, 0.05); c.stroke();
    if (who === 0) { fp(c, [[-2.5, -11], [2.5, -11], [2.5, -3], [10, -3], [10, 2], [2.5, 2], [2.5, 11], [-2.5, 11], [-2.5, 2], [-10, 2], [-10, -3], [-2.5, -3]], INK, 350, 0.2); }
    else if (who === 1) { fp(c, ell(-1, 0, 9, 9, 10, 351, 0.05), INK, 351, 0.2); fp(c, ell(3.5, -1.5, 7.5, 7.5, 10, 352, 0.05), col, 352, 0.2); fp(c, ell(7, 6, 2, 2, 6, 353, 0.1), INK, 353, 0.1); }
    else { c.fillStyle = INK; W.line(c, [[-10, -10], [10, 10]], 3.6, R(354), { uni: true, wob: 0.05, step: 3 }); W.line(c, [[10, -10], [-10, 10]], 3.6, R(355), { uni: true, wob: 0.05, step: 3 }); fp(c, [[-11, -12], [-6, -9], [-9, -6]], INK, 356, 0.1); fp(c, [[11, -12], [6, -9], [9, -6]], INK, 357, 0.1); }
  });
};

P.plot = function (c, x, y, s) { // a plot tile: a bare square cut in four
  at(c, x, y, s, function () {
    c.fillStyle = INK; c.fillRect(-12, -10, 24, 20);
    c.fillStyle = PAPER; c.fillRect(-9, -7, 8, 6); c.fillRect(1, -7, 8, 6); c.fillRect(-9, 1, 8, 6); c.fillRect(1, 1, 8, 6);
  });
};

/* ---------------------------------------------------------------- the speaker and the question mark */
P.sound = function (c, x, y, s, on) {
  at(c, x, y, s, function () {
    fp(c, [[-12, -4], [-6, -4], [3, -12], [3, 12], [-6, 4], [-12, 4]], PAPER, 330, 0.2);
    c.strokeStyle = INK; c.lineWidth = 1.2; W.poly(c, [[-12, -4], [-6, -4], [3, -12], [3, 12], [-6, 4], [-12, 4]], R(331), 0.2, 0); c.stroke();
    if (on) { c.fillStyle = PAPER; [[8, 5], [13, 9]].forEach(function (q, i) { W.line(c, [[q[0], -q[0] * 0.75], [q[0] + 2, 0], [q[0], q[0] * 0.75]], 2, R(332 + i), { uni: true, wob: 0.05, step: 2 }); }); }
    else { c.fillStyle = MAD; W.line(c, [[7, -9], [17, 9]], 3, R(334), { uni: true, wob: 0.05, step: 2 }); W.line(c, [[17, -9], [7, 9]], 3, R(335), { uni: true, wob: 0.05, step: 2 }); }
  });
};

/* ---------------------------------------------------------------- Evernight Castle, broken spires (also the church's "how far it is rebuilt") */
P.castle = function (c, x, y, w, h, o) {
  // x,y = bottom-left, w,h box. o = { col: ink colour, lit: window colour, seed, whole: 0..1 (how much stands) }
  o = o || {}; var col = o.col || INK, lit = o.lit || OCH, r = R(o.seed || 400), whole = o.whole == null ? 1 : o.whole;
  var X = function (u) { return x + u * w; }, Y = function (v) { return y - v * h; };
  c.save();
  c.fillStyle = col;
  var P1 = function (pts, sd) { W.poly(c, pts.map(function (p) { return [X(p[0]), Y(p[1])]; }), R(sd), 0.6, 0.1); c.fill(); };
  // curtain wall
  P1([[0, 0], [0, 0.34], [0.03, 0.36], [0.03, 0.4], [0.07, 0.4], [0.07, 0.36], [0.11, 0.36], [0.11, 0.4], [0.15, 0.4], [0.15, 0.36], [0.85, 0.36], [0.85, 0.4], [0.89, 0.4], [0.89, 0.36], [0.93, 0.36], [0.93, 0.4], [0.97, 0.4], [0.97, 0.36], [1, 0.34], [1, 0]], 401);
  // keep, broken at the top
  P1([[0.34, 0.3], [0.34, 0.62], [0.37, 0.64], [0.39, 0.6], [0.43, 0.66], [0.47, 0.6], [0.52, 0.63], [0.57, 0.58], [0.6, 0.64], [0.66, 0.6], [0.66, 0.3]], 402);
  // left tower: tall spire, snapped
  P1([[0.1, 0.3], [0.1, 0.74], [0.07, 0.78], [0.135, 1.0], [0.17, 0.84], [0.2, 0.8], [0.19, 0.74], [0.19, 0.3]], 403);
  // right tower: spire gone, ragged top
  P1([[0.78, 0.3], [0.78, 0.7], [0.8, 0.74], [0.83, 0.68], [0.86, 0.78], [0.9, 0.72], [0.9, 0.3]], 404);
  // central spire
  P1([[0.44, 0.6], [0.5, 0.97], [0.56, 0.6]], 405);
  // little far spire
  P1([[0.26, 0.34], [0.26, 0.6], [0.29, 0.72], [0.32, 0.6], [0.32, 0.34]], 406);
  P1([[0.67, 0.34], [0.67, 0.56], [0.7, 0.64], [0.73, 0.56], [0.73, 0.34]], 407);
  // lit windows (flat ochre, a bit off) and the gate
  c.fillStyle = lit;
  [[0.135, 0.56], [0.135, 0.44], [0.5, 0.5], [0.4, 0.44], [0.6, 0.44], [0.84, 0.52], [0.29, 0.46], [0.7, 0.46]].forEach(function (p, i) {
    if (r() < 0.12 + (1 - whole) * 0.3) return;
    var ww = w * 0.018, hh = h * 0.055; c.fillRect(X(p[0]) - ww / 2 + 0.8, Y(p[1]) + 0.6, ww, hh);
  });
  // the gate: an arch, lit from inside, with a portcullis
  var gx = X(0.5), gw = w * 0.034, gb = Y(0), gt = Y(0.17);
  W.poly(c, [[gx - gw, gb], [gx - gw, gt + gw * 1.2], [gx - gw * 0.5, gt + gw * 0.2], [gx, gt], [gx + gw * 0.5, gt + gw * 0.2], [gx + gw, gt + gw * 1.2], [gx + gw, gb]], R(408), 0.3, 0); c.fillStyle = lit; c.fill();
  c.fillStyle = col; for (var gi = -1; gi <= 1; gi++) c.fillRect(gx + gi * gw * 0.5 - 0.7, gt + gw * 0.3, 1.4, gb - gt);
  for (var gj = 1; gj < 4; gj++) c.fillRect(gx - gw, gt + gw * 0.9 + gj * (gb - gt) * 0.22, gw * 2, 1.2);
  // courses of stone: short paper cuts along the wall
  if (o.courses !== false) {
    c.fillStyle = PAPER;
    for (var cr = 0; cr < 5; cr++) for (var ci = 0; ci < 14; ci++) {
      var sx = X(0.02 + ci * 0.07 + (cr % 2) * 0.035 + r() * 0.015), sy = Y(0.03 + cr * 0.055); if (Math.abs(sx - gx) < gw * 1.4) continue;
      W.wedge(c, sx, sy, sx + w * (0.014 + r() * 0.014), sy + 0.4, 1.1);
    }
  }
  c.restore();
};
