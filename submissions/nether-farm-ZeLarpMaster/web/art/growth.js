import { N } from './ink.js';
/* Wild growth: tall weeds, thistles, dry stalks, ferns. Ink and tone only, never pigment. Scythes cut it; the cut shows as stubble and fallen stalks.
   draw(ctx, x, y, {seed, height 0..1 (standing height now), cut 0..1 (how cut: >0.4 shows stubble and fallen stalks), blessed})
   chunk(cx, cy, allowed) lists the clumps of one 96-unit chunk; flyingStalks draws the stalks of the cuts in the air (age 0..0.9 s). */
  export const G = {};
  var CELL = 8;
  function P() { return N.P; }
  function vnoise(x, y, s) { var xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    var a = N.h2(xi, yi, s), b = N.h2(xi + 1, yi, s), c = N.h2(xi, yi + 1, s), d = N.h2(xi + 1, yi + 1, s); return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy; }
  /* patches, not an even spread: two octaves of noise, thresholded. Inside the Blessing the growth is lower and thinner,
     with bare paper between clumps, so the people come first. */
  function density(x, y, blessed) {
    var n = vnoise(x / 46, y / 46, 11) * 0.65 + vnoise(x / 17, y / 17, 12) * 0.35;
    return blessed ? Math.min(0.55, (n - 0.5) * 1.5) : Math.min(1, (n - 0.63) * 3.0);
  }
  /* The clumps of one 96-unit chunk, kept: where they are does not change, only whether they stand, are cut, or are hidden by the Blessing's rules.
     `allowed(x, y)` says whether anything may grow there (not on paths, ponds, plots, around stalls). */
  var CHUNK = 96, chunks = new Map();
  G.chunk = function (cx, cy, allowed) {
    var key = cx * 100003 + cy, hit = chunks.get(key); if (hit) return hit;
    var out = [], c0x = cx * CHUNK / CELL, c0y = cy * CHUNK / CELL, n = CHUNK / CELL;
    for (var iy = 0; iy < n; iy++) for (var ix = 0; ix < n; ix++) {
      var gx = c0x + ix, gy = c0y + iy, x = (gx + N.h2(gx, gy, 21)) * CELL, y = (gy + N.h2(gx, gy, 22)) * CELL;
      var d0 = density(x, y, false), d1 = density(x, y, true), rnd = N.h2(gx, gy, 23);
      if (rnd > Math.max(d0 + 0.15, d1) || !allowed(x, y)) continue;
      out.push({ x: x, y: y, cell: gx * 65536 + gy, seed: Math.floor(N.h2(gx, gy, 24) * 4096), d0: d0, d1: d1, rnd: rnd, h: N.h2(gx, gy, 25) });
    }
    if (chunks.size > 400) chunks.delete(chunks.keys().next().value);
    chunks.set(key, out); return out;
  };
  G.forget = function () { chunks.clear(); };

  function stalkSprite(k, v, lvl, fallen, blessed) {
    return N.sprite('gr' + v + lvl + (fallen ? 'f' : '') + (blessed ? 'b' : ''), k, 22, 22, 11, 17, function (c) {
      var p = P(), r = N.rng(v * 977 + lvl * 13 + 5), ink = p.ink, bone = '#d6c9a6', body = blessed ? '#e2d6b4' : p.toneL, hi = blessed ? p.paper : p.toneL, i;
      var H = [2, 6, 9.5, 13.5][lvl] * (blessed ? 0.78 : 1), n = lvl === 0 ? 7 : (blessed ? 5 : 8 + (v % 3));
      function blade(x0, y0, x1, y1, w) {
        c.fillStyle = ink; N.line(c, [[x0, y0], [(x0 + x1) / 2 + (r() - 0.5) * 0.8, (y0 + y1) / 2], [x1, y1]], w + (blessed ? 0.55 : 0.1), r, { s0: 0.35, wob: 0.03, step: 2.5, tipEnd: true });
        if (blessed || r() < 0.45) { c.fillStyle = body; N.line(c, [[x0 + 0.1, y0 - 0.3], [x1, y1 + 0.3]], Math.max(0.4, w * (blessed ? 0.85 : 0.5)), r, { s0: 0.3, wob: 0.02, step: 2.5, tipEnd: true }); }
      }
      if (fallen) { // stalks that were cut and lie on the ground, pale ends towards the light
        for (i = 0; i < 10; i++) { var fx = -9 + r() * 18, fy = -4 + r() * 8, a = (r() - 0.5) * 1.1, l = 4 + r() * 5;
          c.fillStyle = ink; N.line(c, [[fx, fy], [fx + Math.cos(a) * l, fy + Math.sin(a) * l * 0.5]], 0.9, r, { uni: true, wob: 0.02, step: 4 });
          c.fillStyle = bone; N.line(c, [[fx - 0.2, fy - 0.2], [fx + Math.cos(a) * l * 0.9, fy + Math.sin(a) * l * 0.45 - 0.2]], 0.65, r, { uni: true, wob: 0, step: 4 }); }
      }
      if (lvl === 0) { // stubble: short ink ticks in rows
        c.fillStyle = fallen ? N.mix(p.toneL, bone, 0.55) : ink; for (i = 0; i < n; i++) { var sx = -7 + r() * 14, sy = -2.5 + r() * 5; N.wedge(c, sx, sy, sx + (r() - 0.5) * 0.9, sy - 1.2 - r() * 1.4, fallen ? 0.9 : 0.7); }
        return;
      }
      // stalks from back to front
      var rows = []; for (i = 0; i < n; i++) rows.push({ x: -6.5 + r() * 13, y: -2.5 + r() * 5, t: (v + i) % 5, hh: H * (0.65 + r() * 0.5), lean: (r() - 0.5) * 3 });
      rows.sort(function (a, b) { return a.y - b.y; });
      rows.forEach(function (s) {
        var x0 = s.x, y0 = s.y, x1 = x0 + s.lean, y1 = y0 - s.hh;
        if (s.t === 3) { // fern: arching fronds
          for (var j = -1; j <= 1; j += 2) { var e = [x0 + j * s.hh * 0.55, y0 - s.hh * 0.55]; blade(x0, y0, e[0], e[1], 1.1); for (var q = 1; q < 4; q++) { var u = q / 4, mx = x0 + (e[0] - x0) * u, my = y0 + (e[1] - y0) * u; c.fillStyle = ink; N.wedge(c, mx, my, mx + j * 0.4, my - 2.2, 0.7); } }
          blade(x0, y0, x1, y1 + 2, 1.0); return;
        }
        blade(x0, y0, x1, y1, s.t === 2 ? 0.8 : 1.1);
        if (s.t === 0 && lvl > 1) { // tall weed: leaf pairs
          for (var q2 = 1; q2 < 3; q2++) { var ly = y0 - s.hh * q2 / 3; c.fillStyle = ink; N.wedge(c, x0 + s.lean * q2 / 3, ly, x0 + s.lean * q2 / 3 - 3, ly - 1.8, 1.2); N.wedge(c, x0 + s.lean * q2 / 3, ly - 0.4, x0 + s.lean * q2 / 3 + 3, ly - 2.1, 1.2); }
        } else if (s.t === 1 && lvl > 1) { // thistle: spiny head
          var hp = N.ngon(x1, y1 - 0.6, 1.7, 1.5, 7, r, 0.15); N.shape(c, hp, blessed ? bone : ink, r, 0.5, 0.05);
          c.fillStyle = ink; for (var sp = 0; sp < 6; sp++) { var sa = -Math.PI * (sp + 0.5) / 6 - 0.0; N.wedge(c, x1 + Math.cos(sa) * 1.4, y1 - 0.6 + Math.sin(sa) * 1.2, x1 + Math.cos(sa) * 3.2, y1 - 0.6 + Math.sin(sa) * 2.9, 0.5); }
          if (!blessed) { c.fillStyle = p.toneL; c.fillRect(x1 - 0.9, y1 - 1.4, 0.7, 0.6); }
        } else if (s.t === 2 && lvl > 1) { // dry stalk: a nodding ear
          c.fillStyle = ink; N.line(c, [[x1, y1], [x1 + 0.8, y1 - 1.2], [x1 + 1.6, y1 - 3.8]], 0.9, r, { s0: 0.5 }); for (var e2 = 0; e2 < 4; e2++) N.wedge(c, x1 + 0.9 + e2 * 0.15, y1 - 1.2 - e2 * 0.7, x1 + 2.4, y1 - 1.8 - e2 * 0.8, 0.6);
        } else if (lvl > 0) { c.fillStyle = ink; N.wedge(c, x1, y1, x1 + 0.5, y1 - 2.4, 0.9); }
      });
      if (!blessed) { c.fillStyle = hi; for (i = 0; i < 3; i++) { var hx = -5 + r() * 10; c.fillRect(hx, -H * 0.35 - r() * H * 0.4, 0.45, 1.3); } }
    });
  }
  G.draw = function (ctx, x, y, s, t) {
    var k = N.kOf(ctx), cut = s.cut || 0, hgt = s.height == null ? 1 : s.height, lvl = hgt < 0.12 || cut > 0.85 ? 0 : (hgt < 0.4 ? 1 : (hgt < 0.7 ? 2 : 3));
    N.blit(ctx, stalkSprite(k, (s.seed || 0) % 6, lvl, cut > 0.4, !!s.blessed), x, y);
  };
  /* The stalks of cuts in the air (each one lives 0.9 s, then it lies in the stubble). One path per colour, so that a crowd of
     scythes is a handful of strokes and not thousands. cuts: [{x, y, face, t0 (ms), seed, blessed}] */
  G.flyingStalks = function (ctx, cuts, nowMs) {
    var p = N.P, ink = new Path2D(), lit = new Path2D(), pale = new Path2D();
    for (var j = 0; j < cuts.length; j++) {
      var c = cuts[j], u = (nowMs - c.t0) / 900; if (u < 0 || u > 1) continue;
      var r = N.rng(c.seed * 7 + 1), tt = u * 0.9, tgt = c.blessed ? pale : lit;
      for (var i = 0; i < 7; i++) {
        var vx = (0.5 + r()) * 10 * c.face * (r() < 0.2 ? -0.5 : 1), vy = -(7 + r() * 9), rot = (r() - 0.5) * 9, l = 2.4 + r() * 2.2;
        var px = c.x + vx * tt, py = c.y - 3 + vy * tt + 22 * tt * tt, a = rot * tt + r() * 3, dx = Math.cos(a) * l / 2, dy = Math.sin(a) * l / 2;
        ink.moveTo(px - dx, py - dy); ink.lineTo(px + dx, py + dy); tgt.moveTo(px - dx, py - dy); tgt.lineTo(px + dx, py + dy);
      }
    }
    ctx.lineWidth = 0.95; ctx.strokeStyle = p.ink; ctx.stroke(ink);
    ctx.lineWidth = 0.35; ctx.strokeStyle = p.toneL; ctx.stroke(lit); ctx.strokeStyle = '#d6c9a6'; ctx.stroke(pale);
  };
