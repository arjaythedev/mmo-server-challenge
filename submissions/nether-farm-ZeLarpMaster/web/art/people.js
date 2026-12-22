import { N } from './ink.js';
import * as W from './chars.js';
/* People: gaunt figures (chars.js) with one stencilled patch of pigment each,
   postures, rank on the body, tools in hand and orbiting small things for the uncanny.
   People.draw(ctx, x, y, {id, rank 0..7, tool 'scythe'|'seeds'|'can'|null, walking, swinging, swingT 0..1, face +1/-1, you, name, scale, kind}, t)
   Everything about a person derives from id: archetype (hat, garment), spirit or not, which zone is coloured and in which pigment, posture, height, gait. */
  var P = function () { return N.P; };
  var ARCHS = [3, 3, 3, 1, 1, 8, 8, 0, 2, 5, 9, 7, 3, 8, 1, 0];  // peasant, knight, gravedigger, abbess, merchant, bishop, scholar, bride
  var POSTS = ['stand', 'stoop', 'lean', 'haul', 'look', 'fold', 'stand', 'stoop'];
  var TOOLS0 = ['hoe', 'sickle', null, 'basket', 'shovel', null, 'crook', null, 'book'];
  var BLACK = { 0: 1, 2: 1, 5: 1, 8: 1, 9: 1, 10: 1 }; // archetypes in black robes
  var PAPERHAT = { wimple: 1, mitre: 1, straw: 1, cap: 1, veil: 1 };

  function look(id, rank, you, kindForce) {
    var t = ((id % 96) + 96) % 96, h = function (k) { return N.h(t * 17 + k * 131 + 3); };
    var arch = ARCHS[Math.floor(h(1) * ARCHS.length)], spirit = h(2) < (rank >= 6 ? 0.55 : 0.4), v = Math.floor(h(3) * 6) + (spirit ? 6 : 0);
    if (kindForce === 0) { spirit = true; v = v % 6 + 6; } if (kindForce === 1) { spirit = false; v = 2; } if (kindForce === 2) { arch = 1; spirit = false; v = v % 6; if (v === 2) v = 3; }
    if (you) { arch = 10; v = 0; spirit = false; }
    var a = W.ARCH[arch];
    var L = { id: id, t: t, arch: arch, v: v, spirit: spirit, black: !!BLACK[arch] && !spirit, bare: !spirit && v % 6 === 2 && arch !== 10 && arch !== 7,
      patch: Math.floor(h(4) * 5), pig: Math.floor(h(5) * 3), post: you ? 'stand' : POSTS[Math.floor(h(6) * POSTS.length)], view: h(7) < 0.5 ? 0 : 1,
      height: 0.92 + 0.16 * N.h(id * 7 + 4), gait: 0.8 + 0.4 * N.h(id * 7 + 5), phase: N.h(id * 7 + 6), rank: rank, you: !!you, tool0: TOOLS0[Math.floor(h(8) * TOOLS0.length)] };
    L.hat = a.hat; if (L.patch === 0 && !(PAPERHAT[L.hat] || spirit && PAPERHAT[L.hat])) L.patch = 1 + (L.t % 4);
    if (L.bare && (L.patch === 1 || L.patch === 4)) L.patch = 2;
    L.key = (you ? 'Y' : '') + arch + '_' + v + '_' + L.patch + '_' + L.pig + '_' + L.view + '_' + L.post + '_r' + rank;
    return L;
  }
  function pigOf(L) { var p = P(); return p.crowd[L.pig % p.crowd.length]; }

  /* zones in unit space, front figure, feet at (0,0) */
  function zone(L, which) {
    switch (which) {
      case 0: return [[-5.6, -17.6], [-3, -26.5], [3.4, -26.8], [5.8, -17.4], [0, -16.4]];
      case 1: return [[-4.8, -15.1], [4.8, -15.3], [5.6, -9.6], [3, -6.6], [-2.6, -7.6], [-5.6, -9.2]];
      case 2: return [[-3.3, -10], [3.4, -10], [4.6, -3.4], [-4.8, -3.2]];
      case 3: return [[-6, -5], [6, -5.4], [6.6, -1], [-6.4, -0.6]];
      default: return [[-3.4, -14.8], [-0.8, -15.2], [3.8, -6.8], [1.6, -5.6]];
    }
  }
  function inkMask(sp) {
    if (sp.ink) return sp.ink;
    var w = sp.cv.width, h = sp.cv.height, c = sp.cv.getContext('2d'), d = c.getImageData(0, 0, w, h), o = N.mk(w, h), oc = o.getContext('2d'), od = oc.createImageData(w, h), i;
    for (i = 0; i < d.data.length; i += 4) { var lum = d.data[i] * 0.3 + d.data[i + 1] * 0.59 + d.data[i + 2] * 0.11; if (d.data[i + 3] > 128 && lum < 95) { od.data[i] = 21; od.data[i + 1] = 17; od.data[i + 2] = 13; od.data[i + 3] = 255; } }
    oc.putImageData(od, 0, 0); return sp.ink = o;
  }
  function hatchClip(c, pts, r, gap) {
    var xs = pts.map(function (p) { return p[0]; }), ys = pts.map(function (p) { return p[1]; }), bb = [Math.min.apply(0, xs), Math.min.apply(0, ys), Math.max.apply(0, xs), Math.max.apply(0, ys)];
    c.save(); N.poly(c, pts, r, 0, 0, 1e9); c.clip(); c.fillStyle = P().ink; N.hatch(c, bb, 1.15, gap || 1.3, 0.75, r); c.restore();
  }

  function finish(L, sp, k) {
    var out = N.mk(sp.cv.width, sp.cv.height), c = out.getContext('2d'), p = P(), r = N.rng(L.t * 31 + L.rank * 7 + 5), ax = sp.ax, ay = sp.ay;
    c.setTransform(k, 0, 0, k, ax, ay);
    // long shadow to the lower right, cut black wedges; and the haze of black cut lines for the uncanny
    c.fillStyle = p.ink; N.wedge(c, -1, 0.4, 12, 5.4, 1.8); N.wedge(c, 1, 1.2, 10, 5.8, 1.2); N.wedge(c, 3, 0, 9, 3.4, 0.9);
    if (L.rank >= 6) { var n = L.rank === 7 ? 30 : 16; for (var i = 0; i < n; i++) { var a = i / n * 6.2832 + N.h(L.t * 3 + i) * 0.3, r0 = 8.5 + N.h(L.t * 5 + i) * 3, r1 = r0 + 2.5 + N.h(L.t * 7 + i) * (L.rank === 7 ? 7 : 4); N.wedge(c, Math.cos(a) * r0 * 0.85, -11 + Math.sin(a) * r0 * 1.15, Math.cos(a) * r1 * 0.85, -11 + Math.sin(a) * r1 * 1.15, 0.7 + (Math.cos(a) > 0 ? 0.4 : 0)); } }
    c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(sp.cv, 0, 0); c.setTransform(k, 0, 0, k, ax, ay);
    // the one patch of pigment, off-register and short of its edge
    var which = L.patch, pts = zone(L, which), col = pigOf(L); if (L.you) col = null;
    if (col) {
      if (L.black && which !== 0) { // a coloured cape, stole or band printed over the black cloth, with its own outline and gouges
        var cx = 0, cy = 0; pts.forEach(function (q) { cx += q[0]; cy += q[1]; }); cx /= pts.length; cy /= pts.length;
        var q2 = pts.map(function (q) { return [cx + (q[0] - cx) * 0.9, cy + (q[1] - cy) * 0.88]; });
        N.poly(c, q2, r, 0.12, 0.05); c.fillStyle = p.paper; c.fill(); N.pig(c, q2, col, r, 0.86, 0.5, 0.4); hatchClip(c, q2, r, 1.2);
        c.strokeStyle = p.ink; c.lineWidth = 0.8; N.poly(c, q2, r, 0.1, 0.05); c.stroke();
      } else { // printed under the ink: the existing gouges stay on top
        c.setTransform(1, 0, 0, 1, 0, 0); var t2 = N.mk(out.width, out.height), tc = t2.getContext('2d'); tc.setTransform(k, 0, 0, k, ax, ay);
        N.pig(tc, pts, col, r, 0.8, 0.6, 0.5); tc.setTransform(1, 0, 0, 1, 0, 0); tc.globalCompositeOperation = 'destination-in'; tc.drawImage(sp.cv, 0, 0);
        c.drawImage(t2, 0, 0); c.drawImage(inkMask(sp), 0, 0); c.setTransform(k, 0, 0, k, ax, ay);
      }
    }
    rankOn(c, L, r, sp.pose);
    c.setTransform(1, 0, 0, 1, 0, 0);
    return trim(out, ax, ay, k);
  }
  /* The figure fills about half of its box: the sprite keeps only the rectangle that holds ink, so that a crowd costs half the memory
     and half the pixels to draw. */
  function trim(cv, ax, ay, k) {
    var w = cv.width, h = cv.height, d = cv.getContext('2d').getImageData(0, 0, w, h).data, x0 = w, y0 = h, x1 = -1, y1 = -1, x, y, row;
    for (y = 0; y < h; y++) { row = y * w * 4; for (x = 0; x < w; x++) if (d[row + x * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; } }
    if (x1 < 0 || (x1 - x0 + 1) * (y1 - y0 + 1) > w * h * 0.85) return { cv: cv, ox: ax / k, oy: ay / k, w: w / k, h: h / k, k: k };
    var o = N.mk(x1 - x0 + 1, y1 - y0 + 1); o.getContext('2d').drawImage(cv, -x0, -y0);
    return { cv: o, ox: (ax - x0) / k, oy: (ay - y0) / k, w: o.width / k, h: o.height / k, k: k };
  }

  /* eyes covered by a bone band, drawn in the head's own space (its place, tilt and size in this pose), so that it stays over the eyes whatever
     the posture, the step or the swing: across the face in front, round the skull in profile, and from behind a tied band: a knot and two tails */
  function blindfold(c, pose, side, back, r, p) {
    var h = pose.head, kk = pose.skullK;
    c.save(); c.translate(h[0], h[1]); c.rotate(h[2]); c.scale(kk, kk);
    c.fillStyle = p.paper; c.strokeStyle = p.ink; c.lineWidth = 0.7;
    var x0 = side ? -2.9 : -2.8, x1 = side ? 2.8 : 2.8;
    N.poly(c, [[x0, -1.8], [x1, -2.0], [x1, 0.9], [x0, 1.1]], r, 0.05); c.fill(); c.stroke();
    if (back) {
      c.fillStyle = p.ink; N.poly(c, [[-0.9, -1.2], [0.9, -1.3], [0.8, 0.4], [-0.8, 0.5]], r, 0.04); c.fill();
      N.wedge(c, -0.5, 0.4, -1.8, 3.2, 0.5); N.wedge(c, 0.5, 0.4, 1.6, 3.6, 0.5);
    } else { c.fillStyle = p.ink; N.wedge(c, x0 + 0.5, -0.5, x1 - 0.5, -0.7, 0.5); }
    c.restore();
  }
  function rankOn(c, L, r, pose) {
    var p = P(), rk = L.rank, side = L.view === 1;
    if (rk >= 3 && rk !== 4) { // dressed: a bone collar on the shoulders and a black belt on the hips, which move with the pose
      c.save(); c.translate(pose.lean * 0.6, pose.bob + pose.sd);
      c.fillStyle = p.paper; N.poly(c, [[-2.6, -15], [2.6, -15.2], [1.4, -13.2], [-1.4, -13]], r, 0.05); c.fill(); c.strokeStyle = p.ink; c.lineWidth = 0.6; c.stroke(); c.restore();
      c.save(); c.translate(pose.lean * 0.3, pose.bob);
      c.fillStyle = p.ink; N.poly(c, [[-3.6, -9.6], [3.6, -9.8], [3.6, -8.5], [-3.6, -8.4]], r, 0.05); c.fill(); c.fillStyle = p.paper; c.fillRect(-0.6, -9.5, 1.2, 0.9); c.restore();
    }
    if (rk === 4) { // the castle's livery: a quartered tabard of ink and bone, with a tower
      var t = [[-3.8, -14.6], [3.8, -14.8], [4.2, -4.4], [0, -3.2], [-4.2, -4.6]];
      N.shape(c, t, p.paper, r, 0.9, 0.1); c.save(); N.poly(c, t, r, 0, 0, 1e9); c.clip(); c.fillStyle = p.ink; c.fillRect(-6, -15, 6, 6.6); c.fillRect(0, -8.4, 6, 6); c.restore();
      c.fillStyle = p.paper; c.fillRect(-1.8, -13.4, 1.3, 2.6); c.fillRect(-2, -14, 0.5, 0.7); c.fillRect(-1.1, -14, 0.5, 0.7); c.fillRect(-0.2, -14, 0.5, 0.7); c.fillStyle = p.ink; c.fillRect(1, -7.2, 1.3, 2.4);
      c.strokeStyle = p.ink; c.lineWidth = 0.9; N.poly(c, t, r, 0.05, 0, 1e9); c.stroke();
    }
    if (rk === 5) { // an officer: a sash and a staff of office
      var sash = [[-3.6, -14.6], [-1.2, -15.2], [4, -6.4], [1.8, -4.8]]; N.poly(c, sash, r, 0.1); c.fillStyle = p.paper; c.fill(); N.pig(c, sash, p.ochre, r, 0.9, 0.4, 0.3); hatchClip(c, sash, r, 1.2); c.strokeStyle = p.ink; c.lineWidth = 0.7; N.poly(c, sash, r, 0.08); c.stroke();
      c.fillStyle = p.ink; N.line(c, [[6.6, 0.5], [6.8, -14], [6.6, -25]], 1.4, r, { uni: true, wob: 0.03 }); c.fillStyle = p.paper; N.wedge(c, 6, -2, 6, -22, 0.35);
      N.shape(c, N.ngon(6.6, -27.2, 2.6, 2.6, 6, r, 0.1), p.paper, r, 0.8); c.fillStyle = p.ink; c.fillRect(4.8, -27.5, 3.6, 0.8); c.fillRect(6.2, -29.6, 0.8, 4);
    }
    if (rk >= 6) blindfold(c, pose, side, L.view === 2, r, p);
  }

  export var P_ = { look: look, lookCache: {} };
  function getLook(s) { var k = s.id * 64 + s.rank + (s.you ? 16 : 0) + (s.kind != null ? 32 * (s.kind + 1) : 0), L = P_.lookCache[k]; if (!L) L = P_.lookCache[k] = look(s.id, s.rank | 0, s.you, s.kind); return L; }
  /* The finished sprite of a figure in a pose, from the cache; when it is not there and `build` is false, null (the caller draws a stand-in). */
  function sprite(L, mode, f, tool, k, build) {
    var post = (mode === 'idle' && !L.you) ? L.post : null, tl = tool;
    if (mode === 'idle' && !tool && post) { if (post === 'lean') tl = 'staff'; else if (post === 'haul') tl = 'sack'; }
    if (mode === 'idle' && !tl && !L.you) tl = L.tool0;
    if (mode === 'idle' && post === 'lean' && tool) { tl = tool; }
    if (mode === 'idle' && post === 'fold') tl = null;
    var key = k + '|P' + L.key + '|' + mode + f + '|' + (mode === 'swing' ? 'scythe' : (tl || '')) + '|' + (post || ''), hit = N.cacheGet(key);
    if (hit) { spare[L.arch + '|' + k] = hit; return hit; }
    if (!build) return null;
    var sp = W.sprite(L.arch, L.v, L.view, mode, f, mode === 'swing' ? 6 : (mode === 'walk' ? 4 : 0), { tool: mode === 'swing' ? 'scythe' : tl, post: post, k: k });
    return spare[L.arch + '|' + k] = N.cachePut(key, finish(L, sp, k));
  }
  /* the last sprite seen of each kind of body: what a figure wears for a frame or two while its own is waiting for its turn to be built */
  var spare = {};
  /* sprites built since the last call to newFrame: a frame builds only a few, so that a crowd arriving never stalls it */
  var built = 0, buildMs = 0;
  P_.newFrame = function () { built = 0; buildMs = 0; };
  function mayBuild() { return buildMs < P_.budgetMs; }
  P_.budgetMs = 3;
  /* how a sprite in state s would be posed */
  function pose(s, L, t) {
    var mode = 'idle', f = 0, tool = s.tool || null;
    if (tool === 'seeds') tool = 'sack';
    if (s.swinging) { mode = 'swing'; f = Math.min(5, Math.floor(((s.swingT == null ? (t % 1) : s.swingT) % 1) * 6)); }
    else if (s.walking) { mode = 'walk'; f = Math.floor(((t * L.gait * 1.6 + L.phase) % 1) * 4); }
    return { mode: mode, f: f, tool: tool };
  }
  /* the scale of a figure on the ground */
  function scaleOf(L, s) { return L.height * (s.rank === 7 ? 1.2 : s.rank === 6 ? 1.07 : 1) * (s.scale || 1); }
  /* draws one person; returns false when its sprite is not built yet and nothing was drawn */
  P_.draw = function (ctx, x, y, s, t) {
    var k = N.kSprite(ctx), L = getLook(s), q = pose(s, L, t), sc = scaleOf(L, s);
    var spr = sprite(L, q.mode, q.f, q.tool, k, false);
    if (!spr && mayBuild()) { var t0 = performance.now(); spr = sprite(L, q.mode, q.f, q.tool, k, true); buildMs += performance.now() - t0; }
    if (!spr) { spr = spare[L.arch + '|' + k]; if (!spr) return false; N.blit(ctx, spr, x, y, sc, s.face < 0); return true; }
    if (s.rank >= 6) orbit(ctx, x, y, L, t, sc, 0);
    N.blit(ctx, spr, x, y, sc, s.face < 0);
    if (s.rank >= 6) orbit(ctx, x, y, L, t, sc, 1);
    if (s.name) label(ctx, x, y - 27 * sc, s.name);
    return true;
  };
  /* builds, within the frame's budget, the sprite a figure will be drawn with: called nearest first, so the far ones wait */
  P_.ensure = function (ctx, s, t, lite) {
    if (!mayBuild()) return;
    var k = N.kSprite(ctx), L, q;
    if (lite) { L = getLook({ id: s.id, rank: 0 }); if (sprite(L, 'idle', 0, null, k, false)) return; var t0 = performance.now(); sprite(L, 'idle', 0, null, k, true); buildMs += performance.now() - t0; return; }
    L = getLook(s); q = pose(s, L, t);
    if (sprite(L, q.mode, q.f, q.tool, k, false)) return;
    var t1 = performance.now(); sprite(L, q.mode, q.f, q.tool, k, true); buildMs += performance.now() - t1;
  };
  /* a crowd figure in one cheap pose: the first idle sprite of its look, whatever it does */
  P_.drawLite = function (ctx, x, y, s) {
    var k = N.kSprite(ctx), L = getLook({ id: s.id, rank: 0 }), spr = sprite(L, 'idle', 0, null, k, false);
    if (!spr && mayBuild()) { var t0 = performance.now(); spr = sprite(L, 'idle', 0, null, k, true); buildMs += performance.now() - t0; }
    if (!spr) spr = spare[L.arch + '|' + k];
    if (!spr) return false;
    N.blit(ctx, spr, x, y, L.height, s.face < 0); return true;
  };
  /* a stand-in for a sprite that is not built yet: a black shape with a bone head, a few strokes */
  P_.drawStandIn = function (ctx, x, y, s) {
    var p = P(), h = 22 * scaleOf(getLook(s), s), w = 4.2;
    ctx.fillStyle = p.ink; ctx.beginPath(); ctx.moveTo(x - w, y); ctx.lineTo(x - w * 0.6, y - h * 0.62); ctx.lineTo(x + w * 0.6, y - h * 0.62); ctx.lineTo(x + w, y); ctx.fill();
    ctx.fillStyle = p.paper; ctx.fillRect(x - 2, y - h * 0.62 - 4, 4, 4);
  };
  /* the figure again in a red outline, for when something taller stands in front of it */
  P_.drawOutlined = function (ctx, x, y, s, t, halo) {
    var k = N.kSprite(ctx), L = getLook(s), q = pose(s, L, t), sc = scaleOf(L, s), spr = sprite(L, q.mode, q.f, q.tool, k, true), a;
    if (!spr.red) { spr.red = tint(spr, P().red); }
    var red = { cv: spr.red, ox: spr.ox, oy: spr.oy, k: spr.k };
    // in a packed crowd a bone ring first: red on its own would be lost among the colours of the others
    if (halo) {
      if (!spr.bone) spr.bone = tint(spr, P().paper);
      var bone = { cv: spr.bone, ox: spr.ox, oy: spr.oy, k: spr.k };
      for (a = 0; a < 12; a++) N.blit(ctx, bone, x + Math.cos(a * 0.5236) * 2.3, y + Math.sin(a * 0.5236) * 2.3, sc, s.face < 0);
    }
    for (a = 0; a < 8; a++) N.blit(ctx, red, x + Math.cos(a * 0.785) * 1.1, y + Math.sin(a * 0.785) * 1.1, sc, s.face < 0);
    P_.draw(ctx, x, y, s, t);
  };
  function tint(spr, col) { var o = N.mk(spr.cv.width, spr.cv.height), c = o.getContext('2d'); c.drawImage(spr.cv, 0, 0); c.globalCompositeOperation = 'source-in'; c.fillStyle = col; c.fillRect(0, 0, o.width, o.height); return o; }
  /* small hand-cut things in orbit: an eye, a key, a tooth, a seed */
  function orbit(ctx, x, y, L, t, sc, front) {
    var p = P(), n = L.rank === 7 ? 5 : 3;
    for (var i = 0; i < n; i++) {
      var a = t * (0.6 + i * 0.11) + i * 6.283 / n + L.t, sn = Math.sin(a); if ((sn > 0) !== !!front) continue;
      var ox = x + Math.cos(a) * 11 * sc, oy = y - 17 * sc + Math.sin(a) * 3.6 * sc + Math.sin(t * 1.1 + i) * 1.0, z = 0.9 + 0.2 * sn, kind = (i + L.t) % 4;
      ctx.save(); ctx.translate(ox, oy); ctx.scale(z, z); ctx.lineJoin = 'round'; ctx.strokeStyle = p.ink; ctx.fillStyle = p.paper; ctx.lineWidth = 0.8; ctx.beginPath();
      if (kind === 0) { ctx.moveTo(-2.4, 0); ctx.lineTo(0, -1.7); ctx.lineTo(2.4, 0); ctx.lineTo(0, 1.6); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.fillStyle = p.ink; ctx.beginPath(); ctx.arc(0, 0, 0.8, 0, 6.3); ctx.fill(); }
      else if (kind === 1) { ctx.arc(-1.5, 0, 1.0, 0, 6.3); ctx.moveTo(-0.5, 0); ctx.lineTo(2.6, 0); ctx.moveTo(1.7, 0); ctx.lineTo(1.7, 1.4); ctx.moveTo(2.6, 0); ctx.lineTo(2.6, 1.2); ctx.lineWidth = 1.3; ctx.stroke(); ctx.lineWidth = 0.4; ctx.strokeStyle = p.paper; ctx.stroke(); }
      else if (kind === 2) { ctx.moveTo(-1.4, -1.5); ctx.lineTo(1.4, -1.5); ctx.lineTo(1.2, 0.4); ctx.lineTo(0.6, 2); ctx.lineTo(0, 0.7); ctx.lineTo(-0.6, 2); ctx.lineTo(-1.2, 0.4); ctx.closePath(); ctx.fill(); ctx.stroke(); }
      else { ctx.moveTo(0, -1.8); ctx.lineTo(1.2, 0.2); ctx.lineTo(0, 1.8); ctx.lineTo(-1.2, 0.2); ctx.closePath(); ctx.fillStyle = p.ochre; ctx.fill(); ctx.stroke(); }
      ctx.restore();
    }
  }
  function label(ctx, x, y, name) {
    var p = P(); ctx.save(); ctx.font = 'italic 4.1px "IM Fell English", Georgia, serif'; ctx.textAlign = 'center'; ctx.lineJoin = 'round';
    ctx.lineWidth = 1.6; ctx.strokeStyle = p.ink; ctx.strokeText(name, x, y); ctx.fillStyle = p.paper; ctx.fillText(name, x, y); ctx.restore();
  }
  /* builds the idle sprites of all 96 looks, a few at a time, for the first seconds of a crowd */
  P_.warmLooks = function (k, from, n) { for (var id = from; id < from + n && id < 96; id++) sprite(getLook({ id: id, rank: 0 }), 'idle', 0, null, k, true); };
