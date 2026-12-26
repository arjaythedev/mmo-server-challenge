/* The ground: the tone block, worn patches, paths, ponds, grass and stones, from world position and seed, in 96-unit chunks drawn once per scale.
   setWorld({seed, paths: [{pts: [[x, y], ...], w}], ponds: [{x, y, rx, ry}], hamlets: [{x, y, pal}]}); draw(ctx, x0, y0, x1, y1): the world rectangle seen.
   The tone changes slowly from hamlet to hamlet (the palettes a, b, c blend by distance), so that no border shows. The Blessing's paper is not here: it moves. */
import { N } from './ink.js';
export const G = {}; var SZ = 96, W = { seed: 1, paths: [], ponds: [], hamlets: [] };
  function P() { return N.P; }
  G.setWorld = function (w) {
    W = { seed: w.seed || 1, paths: w.paths || [], ponds: w.ponds || [], hamlets: w.hamlets || [] };
    W.paths.forEach(function (p) { var xs = p.pts.map(function (q) { return q[0]; }), ys = p.pts.map(function (q) { return q[1]; }), m = p.w + 30; p.bb = [Math.min.apply(0, xs) - m, Math.min.apply(0, ys) - m, Math.max.apply(0, xs) + m, Math.max.apply(0, ys) + m]; });
  };
  /* the palette at a point: the hamlets' tones blended by inverse distance */
  function palAt(x, y) {
    var base = N.PALS.a, hs = W.hamlets; if (!hs.length) return base;
    var tw = 0, acc = { tone: [0, 0, 0], toneD: [0, 0, 0], toneL: [0, 0, 0], worn: [0, 0, 0] }, i, f, c;
    for (i = 0; i < hs.length; i++) { var d = Math.hypot(x - hs[i].x, y - hs[i].y) + 380, w = 1 / (d * d * d); tw += w; f = N.PALS[hs[i].pal]; for (var key in acc) { c = parseInt(N.mix(f[key] || N.mix(f.tone, f.toneL, 0.55), base[key] || N.mix(base.tone, base.toneL, 0.55), 0.62).slice(1), 16); acc[key][0] += w * (c >> 16); acc[key][1] += w * ((c >> 8) & 255); acc[key][2] += w * (c & 255); } }
    var out = Object.create(base); for (var k2 in acc) out[k2] = '#' + ('000000' + ((Math.round(acc[k2][0] / tw) << 16 | Math.round(acc[k2][1] / tw) << 8 | Math.round(acc[k2][2] / tw)).toString(16))).slice(-6);
    return out;
  }
  function pathDist(x, y) {
    var best = 1e9;
    W.paths.forEach(function (p) { if (x < p.bb[0] || x > p.bb[2] || y < p.bb[1] || y > p.bb[3]) return; for (var i = 0; i < p.pts.length - 1; i++) { var a = p.pts[i], b = p.pts[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L2)); var d = Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t) - p.w / 2; if (d < best) best = d; } });
    return best;
  }
  G.pathDist = pathDist;
  function inPond(x, y, pad) { for (var i = 0; i < W.ponds.length; i++) { var q = W.ponds[i]; if (Math.pow((x - q.x) / (q.rx + pad), 2) + Math.pow((y - q.y) / (q.ry + pad), 2) < 1) return true; } return false; }
  G.inPond = inPond;

  function tuft(c, x, y, r, big) {
    var p = P(), n = 3 + Math.floor(r() * 3), i;
    for (i = 0; i < n; i++) { var a = -Math.PI / 2 + (i - (n - 1) / 2) * 0.42 + (r() - 0.5) * 0.3, l = (big ? 4.6 : 3) + r() * 2.4; c.fillStyle = p.ink; N.wedge(c, x + (i - n / 2) * 0.6, y, x + (i - n / 2) * 0.6 + Math.cos(a) * l, y + Math.sin(a) * l, 0.8); }
    c.fillStyle = p.ink; N.wedge(c, x, y + 0.4, x + (big ? 7 : 4.5), y + (big ? 3 : 2), 0.9);
    c.fillStyle = p.toneL; var a2 = -Math.PI / 2 - 0.4; N.wedge(c, x - 0.8, y - 0.3, x - 0.8 + Math.cos(a2) * 3.4, y + Math.sin(a2) * 3.4, 0.45);
  }
  function stone(c, x, y, r) {
    var p = P(), s = 1.6 + r() * 2.8, pts = N.ngon(x, y, s * 1.25, s * 0.8, 6 + Math.floor(r() * 2), r, 0.18);
    c.fillStyle = p.ink; N.wedge(c, x - s, y + s * 0.8, x + s * 6, y + s * 3.2, 1.6); N.wedge(c, x, y + s * 1.2, x + s * 4, y + s * 2.8, 1.1);
    N.shape(c, pts, p.toneL, r, 0.65, 0.1); c.fillStyle = p.paper; N.wedge(c, x - s * 0.8, y - s * 0.3, x - s * 0.1, y - s * 0.7, 0.55); c.fillStyle = p.ink; N.wedge(c, x + s * 0.1, y + s * 0.5, x + s * 1.0, y + s * 0.1, 0.5);
  }
  function vn(x, y, s) { var xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); var a = N.h2(xi, yi, s), b = N.h2(xi + 1, yi, s), cc = N.h2(xi, yi + 1, s), d = N.h2(xi + 1, yi + 1, s); return a + (b - a) * fx + (cc - a) * fy + (a - b - cc + d) * fx * fy; }
  function jagCircle(b, r, jit) { var pts = [], n = Math.max(24, Math.round(Math.PI * 2 * b.r / 2.4)); for (var i = 0; i < n; i++) { var a = i / n * Math.PI * 2, k = 1 + (r() - 0.5) * jit / b.r; pts.push([b.x + Math.cos(a) * b.r * k, b.y + Math.sin(a) * b.r * k]); } return pts; }

  function drawChunk(c, cx, cy, k) {
    var p = P(), x0 = cx * SZ, y0 = cy * SZ, x1 = x0 + SZ, y1 = y0 + SZ, r = N.rng(W.seed * 99991 + cx * 7919 + cy * 104729), i, j;
    c.fillStyle = p.tone; c.fillRect(x0 - 1, y0 - 1, SZ + 2, SZ + 2);
    var M = 24, worn = p.worn || N.mix(p.tone, p.toneL, 0.55);
    // sweeps of gouges in a lighter tone, all the same way, in some places and not others; the rest is quiet
    var lighter = p.worn || N.mix(p.tone, p.toneL, 0.55);
    function field(x, y) { return 0.42 + 0.5 * vn(x / 90, y / 90, 3); }
    for (var gy = Math.floor((y0 - M) / 20); gy <= Math.floor((y1 + M) / 20); gy++) for (var gx = Math.floor((x0 - M) / 20); gx <= Math.floor((x1 + M) / 20); gx++) {
      var px = (gx + N.h2(gx, gy, 41)) * 20, py = (gy + N.h2(gx, gy, 42)) * 20, dn = vn(px / 55, py / 55, 9);
      if (dn < 0.5 || inPond(px, py, 3)) continue;
      var sr = N.rng(gx * 131 + gy * 17 + W.seed), an = field(px, py), nS = 3 + Math.floor((dn - 0.5) * 20);
      for (j = 0; j < nS; j++) { var sx = px + (sr() - 0.5) * 18, sy = py + (sr() - 0.5) * 14, L = 8 + sr() * 16 * dn, a2 = an + (sr() - 0.5) * 0.18;
        c.fillStyle = sr() < 0.78 ? lighter : p.toneD; N.line(c, [[sx, sy], [sx + Math.cos(a2) * L * 0.5, sy + Math.sin(a2) * L * 0.5 + 0.4], [sx + Math.cos(a2) * L, sy + Math.sin(a2) * L]], 1.0 + sr() * 1.6, sr, { s0: 0.15, wob: 0.06, step: 3 }); }
    }
    // paths
    W.paths.forEach(function (pa, pi) {
      if (pa.bb[2] < x0 || pa.bb[0] > x1 || pa.bb[3] < y0 || pa.bb[1] > y1) return;
      var pr = N.rng(pi * 55 + W.seed); c.save(); c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = worn; c.lineWidth = pa.w;
      c.beginPath(); pa.pts.forEach(function (q, i2) { if (i2) c.lineTo(q[0], q[1]); else c.moveTo(q[0], q[1]); }); c.stroke(); c.restore();
      for (var s = 0; s < pa.pts.length - 1; s++) { var a = pa.pts[s], b = pa.pts[s + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]), nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
        for (var d = 0; d < L; d += 2.2) { var u = d / L, ex = a[0] + (b[0] - a[0]) * u, ey = a[1] + (b[1] - a[1]) * u; if (ex < x0 - 8 || ex > x1 + 8 || ey < y0 - 8 || ey > y1 + 8) continue;
          var side = pr() < 0.5 ? -1 : 1, off = pa.w / 2 * (0.85 + pr() * 0.3); c.fillStyle = p.ink;
          if (pr() < 0.55) N.wedge(c, ex + nx * off * side, ey + ny * off * side, ex + nx * (off + 2 + pr() * 2.5) * side + (b[0] - a[0]) / L * 1.5, ey + ny * (off + 2 + pr() * 2.5) * side + (b[1] - a[1]) / L * 1.5, 0.7);
          if (pr() < 0.3) { var cc = (pr() - 0.5) * pa.w * 0.7; c.fillStyle = pr() < 0.3 ? p.paper : p.ink; c.fillRect(ex + nx * cc, ey + ny * cc, 0.7, 0.55); } } }
    });
    // ponds
    W.ponds.forEach(function (q, qi) {
      var pr = N.rng(qi * 71 + W.seed), water = N.mix(p.toneD, p.ink, 0.62);
      N.fill(c, N.ngon(q.x, q.y, q.rx + 2.5, q.ry + 2, 22, pr, 0.07), p.ink, pr, 0.5, 0.1);
      N.fill(c, N.ngon(q.x, q.y, q.rx, q.ry, 22, pr, 0.06), water, pr, 0.4, 0.1);
      c.fillStyle = p.woad; for (j = 0; j < 26; j++) { var a = pr() * 6.28, rr = Math.sqrt(pr()), wx = q.x + Math.cos(a) * q.rx * 0.85 * rr, wy = q.y + Math.sin(a) * q.ry * 0.85 * rr; N.wedge(c, wx - 2, wy, wx + 2 + pr() * 3, wy, 0.5); }
      c.fillStyle = p.paper; for (j = 0; j < 6; j++) { var a3 = pr() * 6.28, r3 = Math.sqrt(pr()); c.fillRect(q.x + Math.cos(a3) * q.rx * 0.8 * r3, q.y + Math.sin(a3) * q.ry * 0.8 * r3, 1.6, 0.5); }
      for (j = 0; j < 22; j++) { var a4 = j / 22 * 6.28 + pr() * 0.2; tuft(c, q.x + Math.cos(a4) * (q.rx + 3), q.y + Math.sin(a4) * (q.ry + 2.5), pr, false); }
    });
    // tufts only where the ground is rough; stones with their long shadow
    for (gy = Math.floor((y0 - M) / 12); gy <= Math.floor((y1 + M) / 12); gy++) for (gx = Math.floor((x0 - M) / 12); gx <= Math.floor((x1 + M) / 12); gx++) {
      var pr2 = N.rng(gx * 7 + gy * 131 + W.seed * 3), tx = (gx + pr2()) * 12, ty = (gy + pr2()) * 12, kind = pr2(), rough = vn(tx / 40, ty / 40, 17);
      if (inPond(tx, ty, 6) || pathDist(tx, ty) < 3) continue;
      if (rough > 0.56 && kind < 0.7) { tuft(c, tx, ty, pr2, pr2() < 0.45); if (pr2() < 0.6) tuft(c, tx + 2.5, ty + 1.2, pr2, true); }
      else if (kind > 0.93) stone(c, tx, ty, pr2);
      else if (kind > 0.86 && rough < 0.45) { c.fillStyle = p.ink; for (j = 0; j < 3; j++) c.fillRect(tx + pr2() * 6, ty + pr2() * 6, 0.8, 0.6); }
    }
  }
  /* The ground kept clear round a building (nothing is planted there): trodden earth a shade nearer the paper than the worn patches,
     with a broken edge of nicks and small stones, cut as the paths are. One sprite per radius, drawn with a blit. */
  G.clearing = function (ctx, x, y, rad) {
    var k = N.kOf(ctx), pad = 14;
    var spr = N.sprite('clearing' + rad, k, rad * 2 + pad * 2, rad * 2 + pad * 2, rad + pad, rad + pad, function (c) {
      var p = P(), r = N.rng(rad * 31 + 7), i, trodden = N.mix(p.worn || N.mix(p.tone, p.toneL, 0.55), p.paper, 0.16);
      N.fill(c, N.ngon(0, 0, rad, rad, Math.max(36, Math.round(rad / 2.6)), r, 0.02), trodden, r, 0.8, 0.1);
      // trodden: short flat gouges and flecks, thicker towards the middle where the feet go
      var n = Math.round(rad * rad / 170);
      for (i = 0; i < n; i++) {
        var a = r() * 6.2832, d = rad * Math.sqrt(r()) * 0.96, px = Math.cos(a) * d, py = Math.sin(a) * d, u = r();
        if (u < 0.55) { c.fillStyle = p.toneD; N.wedge(c, px, py, px + 2 + r() * 4, py + 0.3, 0.5 + r() * 0.5); }
        else if (u < 0.85) { c.fillStyle = p.ink; c.fillRect(px, py, 0.8, 0.6); }
        else { c.fillStyle = p.paper; c.fillRect(px, py, 0.9, 0.6); }
      }
      // the edge: ink nicks leaning outwards and now and then a stone, where the earth stops being trodden
      for (var d2 = 0; d2 < 6.2832 * rad; d2 += 2.6 + r() * 2.4) {
        var an = d2 / rad, ex = Math.cos(an) * rad, ey = Math.sin(an) * rad, side = r() < 0.5 ? -1 : 1, off = 2 + r() * 2.5;
        c.fillStyle = p.ink;
        if (r() < 0.6) N.wedge(c, ex, ey, ex + Math.cos(an) * off * side, ey + Math.sin(an) * off * side + 0.8, 0.8);
        if (r() < 0.07) { var sz = 1.4 + r() * 1.6; N.shape(c, N.ngon(ex + Math.cos(an) * 3, ey + Math.sin(an) * 3, sz * 1.2, sz * 0.8, 6, r, 0.15), p.toneL, r, 0.6, 0.1); }
      }
    });
    N.blit(ctx, spr, x, y);
  };
  G.draw = function (ctx, x0, y0, x1, y1) {
    var k = N.kOf(ctx), m = N.fm || ctx.getTransform(), cx0 = Math.floor(x0 / SZ), cx1 = Math.floor(x1 / SZ), cy0 = Math.floor(y0 / SZ), cy1 = Math.floor(y1 / SZ);
    for (var cy = cy0; cy <= cy1; cy++) for (var cx = cx0; cx <= cx1; cx++) {
      var key = k + '|ground' + cx + ',' + cy, ch = N.cacheGet(key);
      if (!ch) {
        var cv = N.mk(SZ * k, SZ * k), c = cv.getContext('2d'), keep = N.P;
        c.setTransform(k, 0, 0, k, -cx * SZ * k, -cy * SZ * k);
        N.P = palAt((cx + 0.5) * SZ, (cy + 0.5) * SZ); drawChunk(c, cx, cy, k); N.P = keep;
        ch = N.cachePut(key, { cv: cv, ox: 0, oy: 0 });
      }
      var l = Math.round(m.e + cx * SZ * m.a), t = Math.round(m.f + cy * SZ * m.d), rr = Math.round(m.e + (cx + 1) * SZ * m.a), bb = Math.round(m.f + (cy + 1) * SZ * m.d);
      ctx.drawImage(ch.cv, (l - m.e) / m.a, (t - m.f) / m.d, (rr - l) / m.a, (bb - t) / m.d);
    }
  };
