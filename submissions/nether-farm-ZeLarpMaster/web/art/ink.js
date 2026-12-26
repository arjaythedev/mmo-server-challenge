/* The primitives of the print: palettes, seeded noise, the knife-cut shapes, and the sprite cache. Units are world units (a farm tile is 25). */
export const N = {};
(function () {

  var PALS = {
    a: { name: 'verdigris night', ink: '#15110d', paper: '#eadfc2', tone: '#35493a', toneD: '#23302a', toneL: '#4d6453', worn: '#425a47',
      red: '#b3281b', crimson: '#8c1f17', ochre: '#b98427', woad: '#3f6377', verd: '#4a7a62', rot: '#2a2119',
      crowd: ['#3f6377', '#b98427', '#3f6377', '#b98427', '#4a7a62'], dark: '#15110d' },
    b: { name: 'ember night', ink: '#15110d', paper: '#eadfc2', tone: '#5a4330', toneD: '#3b2b1e', toneL: '#7b5d42',
      red: '#b3281b', crimson: '#8f2118', ochre: '#b98427', woad: '#3f6377', verd: '#4a7a62', rot: '#2a2119',
      crowd: ['#3f6377', '#b98427', '#4a7a62', '#b98427', '#3f6377'], dark: '#15110d' },
    c: { name: 'ash-umber night', ink: '#15110d', paper: '#eadfc2', tone: '#4b3b2e', toneD: '#32271d', toneL: '#6f7b5a', worn: '#65513c',
      red: '#b3281b', crimson: '#8c2017', ochre: '#b98427', woad: '#3f6377', verd: '#4a7a62', rot: '#2a2119',
      crowd: ['#3f6377', '#b98427', '#4a7a62', '#b98427', '#3f6377'], dark: '#15110d' }
  };
  PALS.d = { name: 'river grey', ink: '#15110d', paper: '#eadfc2', tone: '#2f4a4a', toneD: '#1f3031', toneL: '#476765', worn: '#3b5856',
      red: '#b3281b', crimson: '#8c1f17', ochre: '#b98427', woad: '#3f6377', verd: '#4a7a62', rot: '#2a2119',
      crowd: ['#3f6377', '#b98427', '#4a7a62', '#b98427', '#3f6377'], dark: '#15110d' };
  PALS.e = { name: 'dust', ink: '#15110d', paper: '#eadfc2', tone: '#625c3c', toneD: '#403b27', toneL: '#85804f', worn: '#726b46',
      red: '#b3281b', crimson: '#8c1f17', ochre: '#b98427', woad: '#3f6377', verd: '#4a7a62', rot: '#2a2119',
      crowd: ['#3f6377', '#b98427', '#4a7a62', '#b98427', '#3f6377'], dark: '#15110d' };
  N.PALS = PALS;
  N.P = PALS.a;

  N.rng = function (seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0; var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  N.h = function (n) {
    n = n | 0; n = (n ^ 61) ^ (n >>> 16); n = (n + (n << 3)) | 0; n = n ^ (n >>> 4);
    n = Math.imul(n, 0x27d4eb2d); n = n ^ (n >>> 15); return (n >>> 0) / 4294967296;
  };
  N.h2 = function (a, b, s) { return N.h(Math.imul(a | 0, 73856093) ^ Math.imul(b | 0, 19349663) ^ Math.imul(s | 0, 83492791)); };
  N.mk = function (w, h) { var c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h)); return c; };

  /* jittered angular polygon path */
  N.poly = function (ctx, pts, r, jit, nicks, step) {
    step = step || 2.4; jit = jit == null ? 0.2 : jit; ctx.beginPath();
    var n = pts.length, first = true;
    for (var i = 0; i < n; i++) {
      var a = pts[i], b = pts[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
      var segs = Math.max(1, Math.round(L / step)), nx = -dy / L, ny = dx / L;
      for (var s = 0; s < segs; s++) {
        var t = s / segs, o = (r() - 0.5) * 2 * jit * (s === 0 ? 0.4 : 1);
        var x = a[0] + dx * t + nx * o, y = a[1] + dy * t + ny * o;
        if (first) { ctx.moveTo(x, y); first = false; } else ctx.lineTo(x, y);
        if (nicks && s > 0 && r() < nicks) { var m = t + 0.5 / segs, o2 = (0.5 + r() * 0.5) * (r() < 0.5 ? 1 : -1) * jit * 2; ctx.lineTo(a[0] + dx * m + nx * o2, a[1] + dy * m + ny * o2); }
      }
    }
    ctx.closePath();
  };
  N.fill = function (ctx, pts, col, r, jit, nicks) { N.poly(ctx, pts, r, jit, nicks); ctx.fillStyle = col; ctx.fill(); };
  /* ink-outlined flat shape */
  N.shape = function (ctx, pts, col, r, lw, jit) {
    N.poly(ctx, pts, r, jit == null ? 0.12 : jit, 0.05); if (col) { ctx.fillStyle = col; ctx.fill(); }
    ctx.lineWidth = lw == null ? 0.8 : lw; ctx.strokeStyle = N.P.ink; ctx.lineJoin = 'round'; ctx.stroke();
  };
  /* hand-stencilled pigment: shrunk toward the centre and shifted off the line, so paper shows on the lit side */
  N.pig = function (ctx, pts, col, r, shrink, ox, oy) {
    var cx = 0, cy = 0, i; for (i = 0; i < pts.length; i++) { cx += pts[i][0]; cy += pts[i][1]; } cx /= pts.length; cy /= pts.length;
    shrink = shrink == null ? 0.84 : shrink; ox = ox == null ? 0.45 : ox; oy = oy == null ? 0.35 : oy;
    var q = pts.map(function (p) { return [cx + (p[0] - cx) * shrink + ox, cy + (p[1] - cy) * shrink + oy]; });
    N.poly(ctx, q, r, 0.1, 0.04); ctx.fillStyle = col; ctx.fill();
  };
  N.ngon = function (cx, cy, rx, ry, n, r, jit, rot) {
    var p = [], i; rot = rot || 0;
    for (i = 0; i < n; i++) { var a = rot + i / n * Math.PI * 2, k = 1 + (r() - 0.5) * 2 * (jit || 0.08); p.push([cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k]); }
    return p;
  };
  /* tapered, swelling stroke (a knife line) */
  N.line = function (ctx, pts, w, r, o) {
    o = o || {}; var s0 = o.s0 == null ? 0.22 : o.s0, wob = o.wob == null ? 0.1 : o.wob, pw = o.pw == null ? 0.65 : o.pw, P = [], i;
    for (i = 0; i < pts.length - 1; i++) { var a = pts[i], b = pts[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]), m = Math.max(1, Math.ceil(L / (o.step || 1.8))); for (var k = 0; k < m; k++) P.push([a[0] + (b[0] - a[0]) * k / m, a[1] + (b[1] - a[1]) * k / m]); }
    P.push(pts[pts.length - 1]); var n = P.length; if (n < 2) return;
    var Lf = [], Rt = [];
    for (i = 0; i < n; i++) {
      var p0 = P[Math.max(0, i - 1)], p1 = P[Math.min(n - 1, i + 1)], dx = p1[0] - p0[0], dy = p1[1] - p0[1], l = Math.hypot(dx, dy) || 1, nx = -dy / l, ny = dx / l, t = i / (n - 1);
      var prof = o.uni ? 1 : (s0 + (1 - s0) * Math.pow(Math.sin(Math.PI * t), pw));
      if (o.tipEnd) prof = s0 + (1 - s0) * Math.pow(1 - t, 0.8); if (o.tipStart) prof = s0 + (1 - s0) * Math.pow(t, 0.8);
      var hw = w * prof * 0.5, wo = (r() - 0.5) * wob * 2;
      Lf.push([P[i][0] + nx * (hw + wo), P[i][1] + ny * (hw + wo)]); Rt.push([P[i][0] - nx * (hw - wo), P[i][1] - ny * (hw - wo)]);
    }
    ctx.beginPath(); ctx.moveTo(Lf[0][0], Lf[0][1]); for (i = 1; i < n; i++) ctx.lineTo(Lf[i][0], Lf[i][1]); for (i = n - 1; i >= 0; i--) ctx.lineTo(Rt[i][0], Rt[i][1]); ctx.closePath(); ctx.fill();
  };
  N.wedge = function (ctx, x0, y0, x1, y1, w) {
    var dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy) || 1, nx = -dy / l * w / 2, ny = dx / l * w / 2;
    ctx.beginPath(); ctx.moveTo(x0 + nx, y0 + ny); ctx.lineTo(x1, y1); ctx.lineTo(x0 - nx, y0 - ny); ctx.closePath(); ctx.fill();
  };
  /* parallel gouges over a box */
  N.hatch = function (ctx, bb, ang, gap, w, r, o) {
    o = o || {}; var rag = o.ragged == null ? 0.5 : o.ragged;
    var cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2, R = Math.hypot(bb[2] - bb[0], bb[3] - bb[1]) / 2 + 1, ca = Math.cos(ang), sa = Math.sin(ang), nx = -sa, ny = ca;
    for (var d = -R; d < R; d += gap * (0.75 + r() * 0.5)) {
      var a0 = -R + r() * R * rag, a1 = R - r() * R * rag; if (a1 - a0 < 1) continue;
      var px = cx + nx * d, py = cy + ny * d, ww = w * (0.7 + r() * 0.6);
      if (o.dir > 0) N.wedge(ctx, px + ca * a0, py + sa * a0, px + ca * a1, py + sa * a1, ww);
      else if (o.dir < 0) N.wedge(ctx, px + ca * a1, py + sa * a1, px + ca * a0, py + sa * a0, ww);
      else N.line(ctx, [[px + ca * a0, py + sa * a0], [px + ca * a1, py + sa * a1]], ww, r, { s0: 0.15, wob: 0.05, step: 3 });
    }
  };

  /* ---- sprite cache: offscreen canvases keyed by name and device pixels per unit, least recently used first out ---- */
  var cache = new Map(), cacheBytes = 0, BUDGET = 56 * 1048576;
  N.cacheGet = function (key) { var hit = cache.get(key); if (hit) { cache.delete(key); cache.set(key, hit); } return hit; };
  N.cachePut = function (key, entry) {
    cache.set(key, entry); cacheBytes += entry.cv.width * entry.cv.height * 4;
    for (var [k, e] of cache) {
      if (cacheBytes <= BUDGET || cache.size < 2) break;
      cache.delete(k); cacheBytes -= e.cv.width * e.cv.height * 4;
    }
    return entry;
  };
  N.cacheStats = function () { return { n: cache.size, mb: cacheBytes / 1048576 }; };
  /* The frame's transform, read once: a frame draws thousands of sprites and asking the context each time is slow. Between
     beginFrame and endFrame the caller keeps the base transform whenever it blits. */
  N.fm = null;
  N.beginFrame = function (ctx) { var m = ctx.getTransform(); N.fm = { a: m.a, d: m.d, e: m.e, f: m.f, k: Math.round(Math.hypot(m.a, m.b) * 100) / 100 }; };
  N.endFrame = function () { N.fm = null; };
  N.kOf = function (ctx) { if (N.fm) return N.fm.k; var m = ctx.getTransform(); return Math.round(Math.hypot(m.a, m.b) * 100) / 100; };
  /* sprites are drawn at most at this many pixels per unit: a high-density screen scales them up a little instead of holding four times the pixels */
  N.KMAX = 3.2;
  N.kSprite = function (ctx) { return Math.min(N.kOf(ctx), N.KMAX); };
  N.sprite = function (key, k, bw, bh, ox, oy, fn) {
    k = Math.min(k, N.KMAX);
    var kk = k + '|' + key, hit = N.cacheGet(kk); if (hit) return hit;
    var cv = N.mk(bw * k, bh * k), c = cv.getContext('2d'); c.setTransform(k, 0, 0, k, ox * k, oy * k);
    fn(c, k); return N.cachePut(kk, { cv: cv, ox: ox, oy: oy, w: cv.width / k, h: cv.height / k, k: k });
  };
  /* draw a sprite with its anchor at (x, y) world; snapped to device pixels; sc scales it, fl mirrors it */
  N.blit = function (ctx, s, x, y, sc, fl) {
    var m = N.fm || ctx.getTransform(), k = N.fm ? m.k : N.kOf(ctx); sc = sc || 1;
    var px = Math.round((x * m.a + m.e)), py = Math.round((y * m.d + m.f));
    x = (px - m.e) / m.a; y = (py - m.f) / m.d;
    var ks = s.k || k, w = s.cv.width / ks, h = s.cv.height / ks;
    if (fl) ctx.drawImage(s.cv, x + (w - s.ox) * sc, y - s.oy * sc, -w * sc, h * sc);   // a negative width mirrors, with no save and restore
    else ctx.drawImage(s.cv, x - s.ox * sc, y - s.oy * sc, w * sc, h * sc);
  };
  /* a thin paper outline round everything already on this sprite keeps dark things readable on the night ground */
  N.haloize = function (c, k, rad) {
    var cv = c.canvas, o = N.mk(cv.width, cv.height), oc = o.getContext('2d'), sil = N.mk(cv.width, cv.height), sc = sil.getContext('2d'), px = rad * k;
    sc.drawImage(cv, 0, 0); sc.globalCompositeOperation = 'source-in'; sc.fillStyle = N.P.paper; sc.fillRect(0, 0, cv.width, cv.height);
    for (var i = 0; i < 12; i++) { var a = i / 12 * 6.2832; oc.drawImage(sil, Math.cos(a) * px, Math.sin(a) * px); }
    oc.drawImage(cv, 0, 0); c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, cv.width, cv.height); c.drawImage(o, 0, 0); c.restore();
  };
  /* cut shadow under feet: a few dark strokes, never a blob */
  N.footShadow = function (c, r, w) {
    c.fillStyle = N.P.ink;
    N.wedge(c, -w, 0.2, w * 0.9, 0.4, 0.9); N.wedge(c, -w * 0.6, 1.2, w * 0.4, 1.3, 0.6); if (r() < 0.6) N.wedge(c, w * 0.2, 2.1, w * 1.1, 1.9, 0.5);
  };

  /* paper specks and wood-grain scratches, painted over a sprite (source-atop keeps them on the print only) */
  N.speckTile = function (size, seed, density) {
    var c = N.mk(size, size), x = c.getContext('2d'), r = N.rng(seed);
    x.fillStyle = N.P.paper;
    var n = Math.round(size * size * (density || 0.0022));
    for (var i = 0; i < n; i++) {
      var px = r() * size, py = r() * size, k = r();
      if (k < 0.55) x.fillRect(px, py, 1, 1);
      else if (k < 0.85) x.fillRect(px, py, 2 + r() * 5, 1);
      else { x.fillRect(px, py, 1, 1 + r() * 2.5); x.fillRect(px + 1, py + 1, 2, 1); }
    }
    return c;
  };
  N.grain = function (ctx, w, h, tile) {
    ctx.save(); ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = ctx.createPattern(tile, 'repeat'); ctx.fillRect(0, 0, w, h); ctx.restore();
  };
  /* a paper outline round a canvas's silhouette, returned as a new canvas */
  N.halo = function (cv, rad) {
    var out = N.mk(cv.width, cv.height), o = out.getContext('2d'), sil = N.mk(cv.width, cv.height), s = sil.getContext('2d');
    s.drawImage(cv, 0, 0); s.globalCompositeOperation = 'source-in'; s.fillStyle = N.P.paper; s.fillRect(0, 0, cv.width, cv.height);
    for (var i = 0; i < 12; i++) { var a = i / 12 * Math.PI * 2; o.drawImage(sil, Math.cos(a) * rad, Math.sin(a) * rad); }
    o.drawImage(sil, 0, 0); o.drawImage(cv, 0, 0);
    return out;
  };
  N.ease = function (x) { x = Math.max(0, Math.min(1, x)); return 1 - Math.pow(1 - x, 3); };
  N.mix = function (a, b, t) { var A = parseInt(a.slice(1), 16), B = parseInt(b.slice(1), 16), o = 0; for (var s = 16; s >= 0; s -= 8) { var x = (A >> s) & 255, y = (B >> s) & 255; o |= Math.round(x + (y - x) * t) << s; } return '#' + ('000000' + o.toString(16)).slice(-6); };
})();
