import { N } from './ink.js';
/* The five crops, five stages. Growing plants are ink and tone only; ripe ones wear their pigment; rotting ones are brown-black and fallen.
   Crops.draw(ctx, x, y, {crop 0..4, stage 0..4, watered, blessed, seed}, t) draws the planted tile (25 units, centred on x,y) and the plant. */
  export const C = {};
  C.STAGES = ['sprout', 'half-grown', 'nearly grown', 'ripe', 'rotting'];
  function P() { return N.P; }
  var mix = N.mix;

  /* a leaf: ink outline, tone fill, a paper sliver on the lit (upper-left) edge */
  function leaf(c, st, x, y, ang, len, wid, r, serr) {
    var p = P(), ca = Math.cos(ang), sa = Math.sin(ang), n = serr ? 8 : 5, pts = [], i, t, w;
    function Q(u, v) { return [x + ca * u - sa * v, y + sa * u + ca * v]; }
    for (i = 0; i <= n; i++) { t = i / n; w = wid * Math.sin(Math.PI * Math.pow(t, 0.75)) * 0.5 + (serr && i % 2 ? serr : 0); pts.push(Q(len * t, -w)); }
    for (i = n - 1; i >= 1; i--) { t = i / n; w = wid * Math.sin(Math.PI * Math.pow(t, 0.75)) * 0.5 + (serr && i % 2 ? serr : 0); pts.push(Q(len * t, w)); }
    N.shape(c, pts, st.leaf, r, 0.55, 0.06);
    if (st.vein) { c.fillStyle = st.vein; var a = Q(len * 0.15, 0), b = Q(len * 0.8, 0); N.wedge(c, a[0], a[1], b[0], b[1], 0.45); }
    if (st.hi) { c.fillStyle = p.paper; var a2 = Q(len * 0.25, -wid * 0.28), b2 = Q(len * 0.6, -wid * 0.3); N.wedge(c, a2[0], a2[1], b2[0], b2[1], 0.4); }
  }
  function stem(c, st, pts, w, r) { c.fillStyle = P().ink; N.line(c, pts, w + 0.9, r, { uni: true, wob: 0.03 }); c.fillStyle = st.stem; N.line(c, pts, w, r, { uni: true, wob: 0.02 }); }
  function berry(c, x, y, rad, col, r, hi) { var pts = N.ngon(x, y, rad, rad, 7, r, 0.1); N.shape(c, pts, P().paper, r, 0.6, 0.05); N.pig(c, pts, col, r, 0.86, 0.25, 0.2); if (hi !== false) { c.fillStyle = P().paper; c.fillRect(x - rad * 0.55, y - rad * 0.55, 0.55, 0.55); } }

  /* g: growth 0.28, 0.55, 0.8, 1; mode: 'grow' | 'ripe' | 'rot' */
  var draw = {
    0: function (c, g, mode, st, r) { // Dead-nettle: square stem, serrated pairs, rings of hooded flowers
      var p = P(), h = 4 + 16 * g, nodes = g < 0.4 ? 1 : (g < 0.7 ? 2 : 3), i;
      for (i = 0; i < nodes; i++) {
        var y = -2 - i * (h / (nodes + 0.5)), ln = 8.2 - i * 1.5, a = 0.5 + i * 0.12;
        leaf(c, st, 0, y, -Math.PI + a, ln * (0.6 + 0.4 * Math.min(1, g * 1.4)), ln * 0.7, r, 1.1); leaf(c, st, 0, y, -a, ln * (0.6 + 0.4 * Math.min(1, g * 1.4)), ln * 0.7, r, 1.1);
      }
      c.fillStyle = p.ink; c.fillRect(-0.9, -h - 0.3, 1.8, h + 0.6); c.fillStyle = st.stem; c.fillRect(-0.45, -h, 0.9, h);
      c.fillStyle = p.ink; for (i = 0; i < nodes; i++) c.fillRect(-1.2, -2 - i * (h / (nodes + 0.5)) - 0.4, 2.4, 0.8);
      leaf(c, st, 0, -h, -Math.PI / 2, 4.6 * (0.5 + g * 0.5), 3, r, 0.7);
      if (mode === 'ripe') for (i = 0; i < 3; i++) { // rings of hooded flowers
        var ry = -4 - i * (h / 3.6), k = 3 + (i === 0 ? 1 : 0); for (var j = 0; j < k; j++) { var fx = -5 + j * (10 / (k - 1)), fy = ry - 1 + (j % 2) * 0.8; var hood = [[fx - 1.7, fy + 1.3], [fx - 1.6, fy - 0.8], [fx + 0.2, fy - 2.0], [fx + 1.8, fy - 0.2], [fx + 1.4, fy + 1.3], [fx, fy + 0.5]]; N.shape(c, hood, p.paper, r, 0.55, 0.04); N.pig(c, hood, p.ochre, r, 0.86, 0.3, 0.2); c.fillStyle = p.paper; c.fillRect(fx - 1.0, fy - 1.2, 0.7, 0.5); }
      }
    },
    1: function (c, g, mode, st, r) { // Mandrake: a tuft of broad leaves; the root's face shows only when it can be pulled, and it is ugly
      var p = P(), n = g < 0.4 ? 3 : (g < 0.7 ? 5 : 7), i;
      for (i = 0; i < n; i++) { var a = -Math.PI * (0.08 + 0.84 * i / (n - 1 || 1)); leaf(c, st, 0, -1.2, a, (5 + 5 * g) * (0.85 + 0.15 * Math.sin(i * 2.3)), 4.2 + 2 * g, r, 0.5); }
      c.fillStyle = p.ink; N.poly(c, N.ngon(0, -1.2, 1.2 + g, 0.8 + g * 0.5, 6, r, 0.2), r, 0.05); c.fill(); // the crown of the root
      if (mode === 'ripe') {
        var hd = [[-3.8, -4.6], [-2.2, -7.2], [1, -7.6], [3.6, -5.6], [4, -2.6], [1.8, -0.2], [-2.6, -0.4], [-4.2, -2.4]];
        N.shape(c, hd, p.paper, r, 0.9, 0.12); hatchOn(c, hd, r);
        c.fillStyle = p.ink; N.poly(c, [[-3, -5.4], [-0.8, -5.9], [-0.9, -4.2], [-2.8, -3.9]], r, 0.05); c.fill(); N.poly(c, [[1.2, -6], [3.2, -5.2], [3, -3.6], [1.2, -4.2]], r, 0.05); c.fill();
        N.poly(c, [[-2, -2.9], [2.2, -3.1], [2.6, -0.9], [0.4, 0.2], [-1.6, -0.6]], r, 0.06); c.fill(); c.fillStyle = p.paper; c.fillRect(-1.2, -2.7, 0.7, 0.8); c.fillRect(0.1, -2.8, 0.7, 0.8); c.fillRect(1.2, -2.7, 0.6, 0.7);
        N.wedge(c, 0.4, -4.4, 0.9, -3.2, 0.6); N.wedge(c, -3.6, -6.2, -1.6, -6.8, 0.6); N.wedge(c, 2, -6.9, 3.8, -5.9, 0.6);
        for (i = 0; i < 3; i++) { var bx = [-8, 7.5, 0.5][i], by = [-10, -11, -14.5][i]; c.fillStyle = p.ink; N.line(c, [[bx * 0.3, -3], [bx * 0.8, by + 5], [bx, by + 1]], 0.7, r, { s0: 0.5 }); berry(c, bx, by, 2.5, p.verd, r); }
      }
    },
    2: function (c, g, mode, st, r) { // Love-lies-bleeding: stalk, broad leaves, long hanging tassels
      var p = P(), h = 4 + 14 * g, i;
      leaf(c, st, 0, -1, -Math.PI + 0.45, 4 + 5 * g, 4.2, r, 0); leaf(c, st, 0, -1, -0.45, 4 + 5 * g, 4.2, r, 0);
      if (g > 0.6) { leaf(c, st, 0.3, -h * 0.5, -Math.PI + 0.7, 6, 3.6, r, 0); leaf(c, st, 0.3, -h * 0.55, -0.7, 6, 3.6, r, 0); }
      stem(c, st, [[0, 0], [0.8, -h * 0.5], [-0.3, -h]], 1.6, r);
      var ropes = g < 0.4 ? [[-1, 3]] : (g < 0.7 ? [[-2, 4], [1.6, 5]] : [[-4.4, 8], [-1.4, 12], [2, 10], [4.8, 7]]);
      ropes.forEach(function (rp, k) {
        var x0 = rp[0] * 0.25, y0 = -h + 0.6, len = rp[1] + (mode === 'ripe' ? 6 : 0);
        for (var j = 0; j < len; j++) { var t = j / len, bx = x0 + rp[0] * t + Math.sin(t * 3 + k) * 0.7, by = y0 + j * 1.05, rad = 1.35 - t * 0.35;
          if (mode === 'ripe') berry(c, bx, by, rad + 0.1, p.crimson, r, j % 3 === 0);
          else { var bp = N.ngon(bx, by, rad * 0.9, rad * 0.9, 6, r, 0.1); N.shape(c, bp, st.leaf, r, 0.5, 0.04); } }
      });
    },
    3: function (c, g, mode, st, r) { // Crystal Lotus: a low open flower of broad faceted petals, a bud when small
      var p = P(), i, ripe = mode === 'ripe', open = g < 0.4 ? 0.35 : (g < 0.7 ? 0.7 : 1);
      for (i = 0; i < 4; i++) { var sg = i % 2 ? 1 : -1; leaf(c, st, sg * 2, -0.3, sg < 0 ? -Math.PI + 0.2 + i * 0.1 : -0.2 - i * 0.1, 7 + 5 * g, 3.2, r, 0); }
      var ring = [[-1, 0.5], [0.5, 0.5], [-1, 0.5]]; // two rows of petals fanned from the heart: back row tall, front row broad and low
      var rows = [{ n: 5, len: 4 + 6 * g, w: 3.2, y: -2.2, spread: 1.05 }, { n: 4, len: 3 + 4 * g, w: 3.8, y: -0.6, spread: 0.95 }];
      rows.forEach(function (rw, ri) {
        for (i = 0; i < rw.n; i++) {
          var u = (i - (rw.n - 1) / 2) / ((rw.n - 1) / 2), a = -Math.PI / 2 + u * rw.spread * open, L = rw.len * (1 - Math.abs(u) * 0.2), W = rw.w;
          var ca = Math.cos(a), sa = Math.sin(a), nx = -sa, ny = ca, bx = u * 1.8 * open, by = rw.y;
          var pet = [[bx - nx * W * 0.5, by - ny * W * 0.5], [bx + ca * L * 0.55 - nx * W * 0.62, by + sa * L * 0.55 - ny * W * 0.62], [bx + ca * L, by + sa * L], [bx + ca * L * 0.55 + nx * W * 0.62, by + sa * L * 0.55 + ny * W * 0.62], [bx + nx * W * 0.5, by + ny * W * 0.5]];
          N.shape(c, pet, ripe ? p.paper : st.leaf, r, 0.7, 0.05);
          if (ripe) N.pig(c, pet, p.woad, r, 0.76, 0.4, 0.3);
          c.fillStyle = p.ink; N.wedge(c, bx + ca * L * 0.15, by + sa * L * 0.15, bx + ca * L * 0.92, by + sa * L * 0.92, 0.45); N.wedge(c, bx + nx * W * 0.3 + ca * L * 0.2, by + ny * W * 0.3 + sa * L * 0.2, bx + ca * L * 0.55, by + sa * L * 0.55, 0.35);
          c.fillStyle = p.paper; N.wedge(c, bx - nx * W * 0.3 + ca * L * 0.2, by - ny * W * 0.3 + sa * L * 0.2, bx - nx * W * 0.2 + ca * L * 0.7, by - ny * W * 0.2 + sa * L * 0.7, 0.45);
        }
      });
      if (ripe) { c.fillStyle = p.ochre; N.poly(c, N.ngon(0, -1.6, 1.3, 0.9, 6, r, 0.1), r, 0.03); c.fill(); }
    },
    4: function (c, g, mode, st, r) { // Holy Punica: a small gnarled tree, a twisted trunk, a dense crown, fruit you want
      var p = P(), h = 5 + 10 * g, i, tw = 0.9 + g * 0.7;
      // the trunk: thick, leaning, forked, with knots
      var tr = [[-tw * 1.5, 0.6], [-tw * 0.9, -h * 0.35], [-tw * 1.3 - 0.6, -h * 0.55], [-tw * 0.5 - 1, -h * 0.78], [tw * 0.3 - 0.4, -h * 0.74], [tw + 0.2, -h * 0.5], [tw * 1.1 + 0.8, -h * 0.28], [tw * 1.6, 0.6]];
      N.shape(c, tr, st.stem, r, 0.8, 0.1); hatchOn(c, tr, r); c.fillStyle = P().paper; N.wedge(c, -tw * 1.1, 0, -tw * 0.8, -h * 0.45, 0.4);
      c.fillStyle = p.ink; N.line(c, [[-tw * 0.8 - 0.5, -h * 0.6], [-3.6 * g - 2, -h * 0.9]], 1.3, r, { s0: 0.4 }); N.line(c, [[tw * 0.4, -h * 0.55], [3.6 * g + 2.4, -h * 0.9]], 1.2, r, { s0: 0.4 });
      N.poly(c, N.ngon(-tw * 0.6, -h * 0.3, 0.9, 0.7, 6, r, 0.2), r, 0.03); c.fill();
      var nl = Math.round(8 + 14 * g);
      for (i = 0; i < nl; i++) { var a = N.h2(i, 3, 5) * Math.PI * 2, rad = (2 + 6 * g) * (0.3 + 0.7 * N.h2(i, 7, 5)); leaf(c, st, Math.cos(a) * rad * 1.15, -h * 0.84 + Math.sin(a) * rad * 0.7, a, 3.4 + g * 2.4, 2.2, r, 0); }
      if (mode === 'ripe') [[-5.4, -h * 0.66], [5.4, -h * 0.74], [-0.5, -h * 0.58], [3, -h * 0.98]].forEach(function (f, k) {
        var x = f[0], y = f[1], rr = 3.3; N.shape(c, N.ngon(x, y, rr, rr * 0.95, 8, r, 0.05), p.paper, r, 0.8, 0.05); N.shape(c, [[x - 1, y - rr * 0.9], [x, y - rr * 1.5], [x + 1, y - rr * 0.9]], p.paper, r, 0.6, 0.05);
        if (k === 0 || k === 3) { N.poly(c, [[x - 2, y - 0.6], [x + 0.2, y - 2.2], [x + 2.2, y - 0.2], [x + 0.8, y + 2]], r, 0.06); c.fillStyle = p.ink; c.fill(); c.fillStyle = p.crimson; for (var q = 0; q < 6; q++) c.fillRect(x - 1.6 + q * 0.62, y - 0.9 + (q % 2) * 1.2, 0.7, 0.7); }
        else { c.fillStyle = p.ink; N.wedge(c, x + 0.6, y - 2.4, x + 1.8, y + 1.8, 0.7); N.wedge(c, x + 1.4, y - 2, x + 2.4, y + 0.8, 0.5); }
        c.fillStyle = p.paper; N.wedge(c, x - rr * 0.7, y - rr * 0.6, x - rr * 0.3, y - rr * 0.8, 0.5);
      });
    }
  };
  function hatchOn(c, pts, r) { var xs = pts.map(function (q) { return q[0]; }), ys = pts.map(function (q) { return q[1]; }); c.save(); N.poly(c, pts, r, 0, 0, 1e9); c.clip(); var bb = [Math.min.apply(0, xs), Math.min.apply(0, ys), Math.max.apply(0, xs), Math.max.apply(0, ys)], cx = (bb[0] + bb[2]) / 2; c.beginPath(); c.rect(cx - (bb[2] - bb[0]) * 0.05, bb[1], bb[2], bb[3]); c.clip(); c.fillStyle = P().ink; N.hatch(c, bb, 1.2, 1.0, 0.55, r); c.restore(); }

  function plantSprite(crop, stage, k, v) {
    return N.sprite('crop' + crop + '_' + stage + '_' + v, k, 30, 38, 15, 30, function (c, k) {
      var p = P(), r = N.rng(crop * 131 + stage * 17 + v * 5 + 9), mode = stage === 3 ? 'ripe' : (stage === 4 ? 'rot' : 'grow');
      var st = { leaf: p.toneL, stem: p.toneL, vein: p.tone, hi: true };
      if (mode === 'rot') { st = { leaf: N.mix(p.rot, p.toneL, 0.35), stem: p.rot, vein: null, hi: false }; }
      var g = [0.28, 0.55, 0.8, 1, 0.8][stage];
      if (v) { c.scale(-1, 1); }
      c.fillStyle = p.ink; N.wedge(c, -4, 0.3, 4, 0.5, 0.9); N.wedge(c, -2.5, 1.2, 2.8, 1.4, 0.6);
      if (mode === 'rot') {
        c.save(); c.rotate(0.3 + v * 0.1); c.translate(1.5, 0.6); c.scale(1, 0.74); draw[crop](c, 0.85, 'rot', st, r); c.restore();
        c.fillStyle = p.paper; for (var i = 0; i < 14; i++) c.fillRect((r() - 0.35) * 13 - 3, -9 + r() * 9, 0.6 + r() * 0.5, 0.6);
        c.fillStyle = p.ink; for (i = 0; i < 4; i++) N.wedge(c, -3 + i * 2.6, -9 - i * 0.5, -3.3 + i * 2.9, -2.4, 0.5);
        c.fillStyle = p.paper; c.fillRect(-4, -1.6, 0.9, 0.9); c.fillRect(3, -0.6, 0.9, 0.9);
      } else draw[crop](c, g, mode, st, r);
      if (stage >= 3) N.haloize(c, k, stage === 3 ? 0.5 : 0.35);   // only what can be picked, and what is rotting, wears the paper outline
    });
  }

  function drop(c, x, y, r) { N.shape(c, [[x, y - 4.6], [x + 2.9, y + 0.4], [x + 2.3, y + 3.2], [x, y + 4.3], [x - 2.3, y + 3.2], [x - 2.9, y + 0.4]], P().paper, r, 1.0, 0.05); }
  /* wet: 0 dry, 1 watered once, 2 watered twice (a stage takes no more). The three read apart at a glance: cracked and pale, dark with one
     paper drop, bluer-black with two drops and a bank of paper dashes round the plot. */
  function tile(k, wet, blessed, v) {
    return N.sprite('tile' + (wet | 0) + (blessed ? 'b' : '') + v, k, 30, 30, 15, 15, function (c) {
      var p = P(), r = N.rng(v * 17 + 3), i;
      var dry = N.mix(N.mix(p.tone, p.toneL, 0.45), p.ochre, 0.1), wetc = wet === 2 ? N.mix(N.mix(p.toneD, p.woad, 0.75), p.ink, 0.25) : N.mix(N.mix(p.toneD, p.woad, 0.6), p.ink, 0.3);   // water is blue, never the black of a dead tile
      var pts = [[-12.5, -12.2], [12.4, -12.6], [12.8, 12.3], [-12.7, 12.6]];
      // a long shadow of the earth bank to the lower right: cut black wedges
      c.fillStyle = p.ink; N.wedge(c, -10, 13, 14, 14.6, 1.6); N.wedge(c, 13.4, -10, 15, 11, 1.8);
      N.fill(c, pts, blessed ? p.paper : (wet ? wetc : dry), r, 0.35, 0.1);
      c.fillStyle = p.ink; N.line(c, [[-13, -12.6], [0, -12.9], [13, -12.5]], 1.2, r, { uni: true, wob: 0.15, step: 4 }); N.line(c, [[-13, 12.8], [0, 13.2], [13, 12.7]], 1.8, r, { uni: true, wob: 0.15, step: 4 });
      N.line(c, [[-12.9, -12.5], [-13, 0], [-12.8, 12.6]], 1.0, r, { uni: true, wob: 0.15, step: 4 }); N.line(c, [[13, -12.6], [12.9, 0], [13, 12.7]], 1.8, r, { uni: true, wob: 0.15, step: 4 });
      if (blessed) { // the ground turned to bare paper, as if the Blessing had left a piece here: faint furrows, a hard cut edge
        c.fillStyle = p.ink; for (i = 0; i < 4; i++) { var yb = -8 + i * 5.6; N.wedge(c, -10 + r() * 2, yb, 9 - r() * 3, yb + 0.3, 0.4); }
        for (i = 0; i < 10; i++) { var ex = -12 + i * 2.6; N.wedge(c, ex, 12.6, ex + 1.6, 15.5 + r() * 1.5, 0.9); }
        for (i = 0; i < 8; i++) { var ey = -11 + i * 3; N.wedge(c, 12.8, ey, 15.6 + r() * 1.5, ey + 1.6, 0.9); }
        return;
      }
      if (wet) { // ink furrows with paper glints of water
        // ripples: rows of paper waves across the plot, which no dry tile has
        c.fillStyle = p.paper; for (i = 0; i < 4; i++) { var y = -8 + i * 5.4; N.line(c, [[-10.5, y], [-7, y - 1.5], [-3.5, y], [0, y - 1.5], [3.5, y], [7, y - 1.5], [10.5, y]], 0.8, r, { uni: true, wob: 0.03 }); }
        // one drop for one watering, two for two: in the clear bottom corners, in front of the plant
        drop(c, -8, 6.5, r); if (wet === 2) drop(c, 8, 6.5, r);   // a drop for each watering
        if (wet === 2) { c.fillStyle = p.paper; for (i = 0; i < 6; i++) { N.wedge(c, -10 + i * 3.6, -10.4, -8.4 + i * 3.6, -10.4, 0.5); N.wedge(c, -10 + i * 3.6, 10.4, -8.4 + i * 3.6, 10.4, 0.5); N.wedge(c, -10.4, -9 + i * 3.6, -10.4, -7.4 + i * 3.6, 0.5); N.wedge(c, 10.4, -9 + i * 3.6, 10.4, -7.4 + i * 3.6, 0.5); } }
      } else { // dry: a step from the ground, furrows and cracks
        for (i = 0; i < 4; i++) { var y2 = -8.5 + i * 5.6 + (r() - 0.5); c.fillStyle = p.ink; N.wedge(c, -10 + r() * 2, y2, 10 - r() * 3, y2 + 0.4, 1.1); c.fillStyle = p.toneL; N.wedge(c, -9, y2 - 1.2, 4 + r() * 5, y2 - 1.1, 0.7); }
        c.fillStyle = p.ink; for (i = 0; i < 6; i++) { var cx = -10 + r() * 20, cy = -10 + r() * 18; N.line(c, [[cx, cy], [cx + 1.5, cy + 1.8], [cx + 0.5, cy + 3.4], [cx + 1.8, cy + 5]], 0.5, r, { uni: true, wob: 0.05 }); }
      }
    });
  }
  /* bare ground that was my field (round 17): furrows only, drawn straight on the ground: no fill, no bank, no green, so that it never reads as a
     seedling, which has the tile's colour and a sprout */
  function bare(k, v) {
    return N.sprite('bare' + v, k, 30, 30, 15, 15, function (c) {
      var p = P(), r = N.rng(v * 29 + 5), i;
      for (i = 0; i < 4; i++) {
        var y = -9 + i * 5.8 + (r() - 0.5);
        c.fillStyle = p.ink; N.wedge(c, -10 + r() * 2.5, y, 10 - r() * 3, y + 0.4, 1.2);
        c.fillStyle = p.paper; N.wedge(c, -9, y - 1.3, 3 + r() * 6, y - 1.2, 0.55);
      }
    });
  }
  C.drawBare = function (ctx, x, y, s) { N.blit(ctx, bare(N.kOf(ctx), (s.seed || 0) & 3), x, y); };
  C.drawTile = function (ctx, x, y, s) { var v = (s.seed || 0) & 3; N.blit(ctx, tile(N.kOf(ctx), s.watered, s.blessed, v), x, y); };
  /* a plant at a smaller size (what a porter carries): the same sprite, scaled by sc */
  C.drawPlantScaled = function (ctx, x, y, s, sc) { var v = (s.seed || 0) & 3; N.blit(ctx, plantSprite(s.crop, s.stage, N.kOf(ctx), (v >> 1) & 1), x, y + 5 * sc, sc); };
  C.drawPlant = function (ctx, x, y, s) { var v = (s.seed || 0) & 3; if (s.stage != null && s.stage >= 0) N.blit(ctx, plantSprite(s.crop, s.stage, N.kOf(ctx), (v >> 1) & 1), x + (v - 1.5) * 0.3, y + 5); };
  C.draw = function (ctx, x, y, s, t) {
    var k = N.kOf(ctx), v = (s.seed || 0) & 3, ts = tile(k, s.watered, s.blessed, v);
    N.blit(ctx, ts, x, y);
    if (s.stage != null && s.stage >= 0) N.blit(ctx, plantSprite(s.crop, s.stage, k, (v >> 1) & 1), x + (v - 1.5) * 0.3, y + 5);
  };
  C.plant = function (ctx, x, y, crop, stage, v) { N.blit(ctx, plantSprite(crop, stage, N.kOf(ctx), v || 0), x, y); };

