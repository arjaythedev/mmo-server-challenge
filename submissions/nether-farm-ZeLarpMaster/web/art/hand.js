import { N as Ink } from './ink.js';
/* Idea 2, third round: Stellura's hand as one solid black silhouette, cut with a few paper wedges, out of a torn crack in the ground. */
  var W = Ink, INK = Ink.P.ink, PAPER = Ink.P.paper;
  var BASE = 14, H = 140, K = 2.667;
  // four fingers (index .. pinky), thumb last. b: knuckle point, a: lean, bend: curl-in per phalanx, L: length of the three bones, w: width at the base
  var F = [
    { b: [-16, -54], a: -0.38, bend: 0.12, L: 62, w: 8.8 },
    { b: [-5, -59], a: -0.10, bend: 0.05, L: 74, w: 9.0 },
    { b: [6.5, -57], a: 0.15, bend: -0.06, L: 67, w: 8.6, ring: true },
    { b: [17, -51], a: 0.44, bend: -0.14, L: 50, w: 7.4 },
    { b: [-21, -29], a: -0.95, bend: 0.16, L: 42, w: 10 }
  ];
  var ORDER = [4, 3, 2, 1, 0], crowdX = 0;
  function ease(x) { return Ink.ease(x); }
  function foldOf(i, left) {
        var s = 54 - ORDER.indexOf(i) * 12, u = s - left;
    if (u < 0) return 0;
    if (u < 0.35) return 0.1 * Math.sin(Math.PI * u / 0.35);
    return ease((u - 0.35) / 0.5);
  }
  function clenchOf(left) { return left < 5.15 ? ease((5.15 - left) / 0.5) : 0; }

  function chain(f, curl, idx) {
    var seg = idx === 4 ? [0.55, 0.45] : [0.43, 0.31, 0.26], cum = [1.35, 2.3, 2.9], x = f.b[0], y = f.b[1], pts = [[x, y]], ang = f.a;
    for (var j = 0; j < seg.length; j++) {
      ang += f.bend * (j ? 1 : 0.4) * (1 - curl * 0.5);
      var l = f.L * seg[j] * Math.cos(curl * cum[j]); x += Math.sin(ang) * l; y -= Math.cos(ang) * l; pts.push([x, y]);
    }
    if (idx === 4 && curl > 0) {
      var tg = [[f.b[0], f.b[1]], [-10, -40], [-2, -45]];
      pts = pts.map(function (p, i) { return [p[0] + (tg[i][0] - p[0]) * Math.min(1, curl), p[1] + (tg[i][1] - p[1]) * Math.min(1, curl)]; });
    }
    return pts;
  }
  function G(x, c, s) { return Math.exp(-Math.pow((x - c) / s, 2)); }
  /* a tapering limb with swollen joints, a pointed nail at the tip; returns the two sides and the polygon */
  function limb(pts, w0, idx, fold) {
    var P = [], T = [], n = pts.length - 1, i, k, m = 6, tot = 0, nj = [];
    for (i = 0; i < n; i++) for (k = 0; k < m; k++) { P.push([pts[i][0] + (pts[i + 1][0] - pts[i][0]) * k / m, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * k / m]); T.push((i + k / m) / n); }
    P.push(pts[n]); T.push(1);
    var Ls = [], Rs = [], N = P.length;
    for (i = 0; i < N; i++) {
      var p0 = P[Math.max(0, i - 1)], p1 = P[Math.min(N - 1, i + 1)], dx = p1[0] - p0[0], dy = p1[1] - p0[1], l = Math.hypot(dx, dy) || 1, nx = -dy / l, ny = dx / l, t = T[i];
      var sw = 1 + 0.15 * G(t, idx === 4 ? 0.55 : 0.43, 0.07) + (idx === 4 ? 0 : 0.12 * G(t, 0.74, 0.07));
      var tp = t > 0.86 ? 1 - Math.pow((t - 0.86) / 0.14, 1.3) * 0.82 : 1;
      var hw = w0 * (1 - 0.5 * t) * sw * tp * (1 + fold * 0.18) / 2 + (W.h(i * 5 + idx) - 0.5) * 0.35;
      Ls.push([P[i][0] + nx * hw, P[i][1] + ny * hw]); Rs.push([P[i][0] - nx * hw, P[i][1] - ny * hw]);
    }
    var tip = P[N - 1], pl = P[N - 4], ux = tip[0] - pl[0], uy = tip[1] - pl[1], ul = Math.hypot(ux, uy) || 1, nl = 6.5 * (1 - fold * 0.7);
    var pt = [tip[0] + ux / ul * nl + (idx === 4 ? 0 : -(ux / ul) * 0 + 0.8 * Math.sign(-uy ? 0 : 0)), tip[1] + uy / ul * nl];
    return { L: Ls, R: Rs, poly: Ls.concat([pt]).concat(Rs.slice().reverse()), tip: tip, pt: pt, P: P };
  }
  function spline(pts, sub) {
    var out = [], n = pts.length;
    for (var i = 0; i < n; i++) {
      var p0 = pts[(i + n - 1) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
      for (var s = 0; s < sub; s++) { var t = s / sub, t2 = t * t, t3 = t2 * t;
        out.push([0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
                  0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)]); }
    }
    return out;
  }
  var PALM = spline([[-12, 2], [-11.5, -14], [-16, -24], [-24, -31], [-24, -42], [-20, -51], [-15, -56], [-5, -61], [6, -59], [16, -53], [20, -44], [18, -32], [15, -19], [12.5, -8], [12, 2]].slice(0, 14), 5);

  function shapes(t, left, tight) {
    var out = [PALM], limbs = [], i;
    for (i = 0; i < 5; i++) {
      var f = foldOf(i, left), tap = 0;
      if (f < 0.01 && i === 0 && left > 6) { var ph = t % 4.7; if (ph < 0.45) tap = 0.16 * Math.sin(Math.PI * ph / 0.45); }
      if (f < 0.01 && i === 2 && left > 8) { var ph3 = (t + 2.1) % 7.3; if (ph3 < 0.5) tap = 0.1 * Math.sin(Math.PI * ph3 / 0.5); }
      var base = (i === 4 ? 0.18 : 0.26), curl = Math.min(1.05, base + f * (1 - base) + tap + tight * 0.08);
      var lb = limb(chain(F[i], curl, i), F[i].w, i, Math.max(0, (curl - 0.7) / 0.35)); lb.f = f; lb.curl = curl; limbs.push(lb); out.push(lb.poly);
      // a knuckle bump stays when the finger folds away
      out.push(circle(F[i].b[0], F[i].b[1] + 1.2 - (i === 4 ? 3 : 0), F[i].w * 0.58));
    }
    for (i = 0; i < 3; i++) { // webbing
      var A = limbs[i], B = limbs[i + 1], mid = [(A.L[3][0] + B.R[3][0]) / 2, (A.L[3][1] + B.R[3][1]) / 2 + 2];
      out.push([A.L[0], A.L[3], mid, B.R[3], B.R[0], [B.R[0][0], B.R[0][1] + 8], [A.L[0][0], A.L[0][1] + 8]]);
    }
    return { polys: out, limbs: limbs };
  }
  function circle(x, y, r) { var p = []; for (var i = 0; i < 12; i++) { var a = i / 12 * 6.2832; p.push([x + Math.cos(a) * r, y + Math.sin(a) * r * 0.95]); } return p; }
  function pth(c, p) { c.beginPath(); c.moveTo(p[0][0], p[0][1]); for (var i = 1; i < p.length; i++) c.lineTo(p[i][0], p[i][1]); c.closePath(); }

  function drawHand(c, t, left, tight) {
    var S = shapes(t, left, tight), i, j;
    // 1.5 units of paper round the whole silhouette, then the black
    c.lineJoin = 'round'; c.strokeStyle = PAPER; c.fillStyle = PAPER; c.lineWidth = 3.2;
    S.polys.forEach(function (p) { pth(c, p); c.stroke(); c.fill(); });
    c.fillStyle = INK; S.polys.forEach(function (p) { pth(c, p); c.fill(); });
    c.fillStyle = PAPER;
    // the cuts: a long one down the lit (left) side of every standing finger, broken at the joints
    for (i = 0; i < 5; i++) {
      var lb = S.limbs[i]; if (lb.f > 0.55) continue;
      var P = lb.P, N = P.length, segs = i === 4 ? [[0.08, 0.5], [0.56, 0.84]] : [[0.07, 0.38], [0.46, 0.68], [0.76, 0.9]];
      segs.forEach(function (sg, k) {
        var a = Math.floor(sg[0] * (N - 1)), b = Math.floor(sg[1] * (N - 1)), ofs = F[i].w * 0.2 * (1 - sg[0] * 0.5);
        var nx = -1, f0 = lb.L[a], r0 = lb.R[a], f1 = lb.L[b], r1 = lb.R[b];
        // the lit side is the left edge: the one with the smaller x
        var e0 = f0[0] < r0[0] ? f0 : r0, c0 = P[a], e1 = f1[0] < r1[0] ? f1 : r1, c1 = P[b];
        var x0 = c0[0] + (e0[0] - c0[0]) * 0.55, y0 = c0[1] + (e0[1] - c0[1]) * 0.55, x1 = c1[0] + (e1[0] - c1[0]) * 0.5, y1 = c1[1] + (e1[1] - c1[1]) * 0.5;
        W.wedge(c, x0, y0, x1, y1, 2.3 * (1 - sg[0] * 0.35) * (1 - lb.f));
      });
      // two small crescents on the knuckle
      var kb = F[i].b; c.strokeStyle = PAPER; c.lineWidth = 0.9; c.beginPath(); c.arc(kb[0] + 0.3, kb[1] + 6, F[i].w * 0.42, Math.PI * 1.1, Math.PI * 1.9); c.stroke();
      c.beginPath(); c.arc(kb[0] + 0.3, kb[1] + 9.5, F[i].w * 0.32, Math.PI * 1.15, Math.PI * 1.85); c.stroke();
    }
    // tendons fanning over the back of the hand, and a few on the wrist
    [[-16, -50, -9, -4], [-5, -54, -3, -2], [6, -53, 3, -3], [16, -48, 9, -5]].forEach(function (d, k) { W.wedge(c, d[0], d[1], d[2], d[3] - 10, 1.2); });
    W.wedge(c, -7, -16, -5, 2, 1.1); W.wedge(c, 3, -18, 1, 2, 1.0); W.wedge(c, 8, -14, 9, 0, 0.9);
    // the folded fingers leave a cut between knuckles (the fist)
    for (i = 0; i < 4; i++) { var fd = S.limbs[i].f; if (fd > 0.6) { var kb2 = F[i].b; W.wedge(c, kb2[0] + 1, kb2[1] + 5, kb2[0] + 2.5 + i * 0.5, kb2[1] + 21, 1.8 * fd); } }
    // one ochre ring, on the ring finger
    var rf = S.limbs[2];
    if (rf.f < 0.5) { var pa = rf.P[7], pb = rf.P[8], dd = [pb[0] - pa[0], pb[1] - pa[1]], dl = Math.hypot(dd[0], dd[1]) || 1, nx2 = -dd[1] / dl, ny2 = dd[0] / dl, hh = F[2].w * 0.5;
      c.fillStyle = Ink.P.ochre; pth(c, [[pa[0] + nx2 * hh, pa[1] + ny2 * hh], [pb[0] + nx2 * hh, pb[1] + ny2 * hh], [pb[0] - nx2 * hh, pb[1] - ny2 * hh], [pa[0] - nx2 * hh, pa[1] - ny2 * hh]]); c.fill(); }
  }

  var front, clods = [];
  function bakeCrater() {
    var c = W.mk(60 * K, 30 * K), x = c.getContext('2d'), r = W.rng(1212); x.setTransform(K, 0, 0, K, 30 * K, 10 * K);
    for (var i = 0; i < 7; i++) {
      var p = [-15 + i * 5 + (r() - 0.5) * 2, 2 + r() * 4, 2.2 + r() * 2.2];
      x.fillStyle = Ink.P.tone; W.poly(x, W.ngon(p[0], p[1], p[2], p[2] * 0.7, 7, r, 0.15), r, 0.2); x.fill(); x.strokeStyle = INK; x.lineWidth = 1.1; x.stroke();
      x.fillStyle = INK; W.wedge(x, p[0] + p[2] * 0.2, p[1] + p[2] * 0.2, p[0] + p[2] * 0.8, p[1] + p[2] * 0.1, 0.9);
    }
    front = c;
    for (i = 0; i < 8; i++) clods.push({ vx: (r() - 0.5) * 34, vy: 38 + r() * 34, sz: 2 + r() * 2.4, p: i });
  }
  function drawClod(c, x, y, sz, p) {
    var rr = W.rng(p * 5 + 3); c.fillStyle = Ink.P.tone; W.poly(c, W.ngon(x, y, sz, sz * 0.8, 7, rr, 0.15), rr, 0.2); c.fill(); c.strokeStyle = INK; c.lineWidth = 1.1; c.stroke();
  }
  function riseOf(t, left) {
    var r = t < 0.5 ? 0.06 * ease(t / 0.5) : 0.06 + 0.94 * ease((t - 0.6) / 1.1);
    if (t < 0.6 && t >= 0.5) r = 0.06;
    return r * (1 - ease((3.2 - left) / 1.6));
  }
  function crackLine(c, a, len, seed, w) {
    var pts = [], x = Math.cos(a) * 12, y = BASE + Math.sin(a) * 4.5, k;
    for (k = 0; k < 6; k++) { pts.push([x, y]); var aa = a + (W.h(seed * 9 + k) - 0.5) * 0.9; x += Math.cos(aa) * len / 6; y += Math.sin(aa) * len / 6 * 0.55; }
    W.line(c, pts, w, W.rng(seed), { s0: 0.12, tipEnd: true, wob: 0.06, step: 4 });
  }
  function ground(c, r) {
    c.fillStyle = INK;
    [[-62, BASE + 6, -0.3], [58, BASE + 26, 0.45]].forEach(function (g) {
      c.save(); c.translate(g[0], g[1]); c.rotate(g[2]);
      var sl = [[-8, 7], [-8, -7], [-4, -12], [4, -12], [8, -7], [8, 7]];
      c.fillStyle = Ink.P.tone; W.poly(c, sl, r, 0.3, 0.1, 3); c.fill(); c.strokeStyle = INK; c.lineWidth = 1.6; c.stroke();
      c.fillStyle = PAPER; c.fillRect(-0.9, -8, 1.8, 10); c.fillRect(-3.5, -5, 7, 1.8); c.restore();
    });
  }
  function bulge(c, t) {
    if (t > 0.95) return; var e = ease(t / 0.5), g = 1 - ease((t - 0.5) / 0.4); if (g <= 0.01) return;
    c.save(); c.translate(0, BASE + 2); c.scale(g, g);
    var r = W.rng(41), dome = []; for (var i = 0; i <= 12; i++) { var an = Math.PI + i / 12 * Math.PI; dome.push([Math.cos(an) * 17 * e, Math.sin(an) * 10 * e]); }
    dome.push([17 * e, 2]); dome.push([-17 * e, 2]);
    c.fillStyle = Ink.P.tone; W.poly(c, dome, r, 0.5, 0.2, 3); c.fill(); c.strokeStyle = INK; c.lineWidth = 2; c.stroke(); c.restore();
  }
  function under(c, t, left) {
    bulge(c, t);
    var o = ease((t - 0.5) / 0.45), sink = ease((3.2 - left) / 1.6), crk = ease((5.1 - left) / 1.5);
    if (o <= 0.01) return;
    c.fillStyle = INK;
    // the torn black cracks running out from the wrist; they widen when the fist clenches and again as the hand goes under
    var ang = [0.2, 1.1, 2.0, 2.9, 3.7, 4.6, 5.5, 0.7, 3.3, 5.0];
    for (var i = 0; i < ang.length; i++) crackLine(c, ang[i], (16 + (i % 3) * 9 + 30 * crk + 16 * sink) * o, i + 3, 3.0 + 2.2 * crk + sink);
    c.save(); c.translate(0, BASE + 1); c.scale(o * (1 + 0.3 * sink), o * (1 + 0.3 * sink));
    W.poly(c, [[-15, 0], [-8, -3], [0, -4], [9, -3], [16, 0], [9, 4], [0, 5.5], [-8, 4]], W.rng(5), 0.4, 0.1, 3); c.fill(); c.restore();
  }
  function over(c, t, left) {
    if (!front) bakeCrater();
    var rise = riseOf(t, left), o = ease((t - 0.5) / 0.45), clench = clenchOf(left);
    var breath = 1 + 0.01 * Math.sin(t * 1.3), ang = Math.max(-0.045, Math.min(0.045, crowdX / 160)) + 0.012 * Math.sin(t * 0.37);
    var shake = (left < 5.15 && left > 4.4) ? Math.sin(left * 90) * 0.7 * (1 - (5.15 - left) / 0.75) : 0;
    c.save();
    c.beginPath(); c.rect(-140, -260, 280, 260 + BASE + 1); c.clip();
    c.translate(shake, BASE + (1 - rise) * H); c.rotate(ang); c.scale(breath, breath);
    drawHand(c, t, left, clench);
    c.restore();
    if (o > 0.01) { c.save(); c.translate(0, BASE + 1); c.scale(o, o); c.drawImage(front, -30, -10, 60, 30); c.restore(); }
    var u = t - 0.7;
    if (u > 0 && u < 1.2) for (var i = 0; i < clods.length; i++) { var cl = clods[i], x = cl.vx * u, y = BASE - cl.vy * u + 55 * u * u; if (y < BASE + 4) drawClod(c, x, y, cl.sz, cl.p); }
    for (i = 0; i < 8; i++) { var d = (3.1 - i * 0.13) - left; if (d > 0 && d < 1.3) { var cx = (W.h(i + 3) - 0.5) * 30, cy0 = BASE - 70 + W.h(i + 9) * 16, y2 = cy0 + 70 * d * d; if (y2 < BASE + 1) drawClod(c, cx, y2, 2.2 + W.h(i) * 2.2, i + 20); } }
  }
  function far(c, t, left) {
    var r = riseOf(t, left); c.save(); c.fillStyle = INK;
    c.beginPath(); c.rect(-70, -220, 140, 220 + BASE); c.clip(); c.translate(0, BASE + (1 - r) * H);
    var S = shapes(t, left, 0); S.polys.forEach(function (p) { pth(c, p); c.fill(); }); c.restore();
  }
  export const hand = { clear: function (x, y) { return x * x / (16 * 16) + (y - BASE) * (y - BASE) / (9 * 9) < 1; }, init: function () { bakeCrater(); }, ground: ground, under: under, over: over, far: far, sortY: BASE + 6, youOverlay: true, arrive: { start: 0.8, dur: 1.1, min: 0.14 }, leaveDelay: 0.9, setCrowd: function (x) { crowdX = x; } };
