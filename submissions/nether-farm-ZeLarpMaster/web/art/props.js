import { N } from './ink.js';
import { C as Crops } from './crops.js';
/* Props: things that stand on the ground, sorted by y with the people. Each is a cached sprite from a seed; anchor = where it meets the ground.
   Props.stall(ctx,x,y,{seed},t)  Props.wall(ctx,x,y,{seed,len})  Props.fence(ctx,x0,y0,x1,y1,{owner:'you'|'other'})  Props.stake(ctx,x,y,{owner})
   Props.tree(ctx,x,y,{seed})  Props.grave(ctx,x,y,{seed})  Props.sign(ctx,x,y,{text}) */
  export const Pr = {};
  function P() { return N.P; }
  function sp(ctx, key, bw, bh, ox, oy, fn) { return N.sprite(key, N.kOf(ctx), bw, bh, ox, oy, fn); }

  /* a block of stone: ink outline, tone fill, a paper edge on the lit upper-left side, gouges on the lower-right */
  export function block(c, x, y, w, h, r, col) {
    var p = P(), pts = [[x, y], [x + w, y + (r() - 0.5) * 0.6], [x + w + (r() - 0.5) * 0.5, y + h], [x + (r() - 0.5) * 0.5, y + h + (r() - 0.5) * 0.4]];
    N.shape(c, pts, col, r, 0.6, 0.07);
    c.fillStyle = p.paper; N.wedge(c, x + 0.4, y + h - 0.6, x + 0.4, y + 0.5, 0.45); N.wedge(c, x + 0.5, y + 0.45, x + w * 0.7, y + 0.4, 0.4);
    c.fillStyle = p.ink; N.wedge(c, x + w - 0.5, y + 0.8, x + w - 0.6, y + h - 0.3, 0.5); if (r() < 0.5) N.wedge(c, x + 1, y + h - 0.5, x + w - 0.8, y + h - 0.4, 0.45);
  }
  export function stoneCol(r) { var p = P(), k = r(); return k < 0.5 ? p.toneL : (k < 0.8 ? N.mix(p.toneL, p.paper, 0.18) : N.mix(p.toneL, p.tone, 0.5)); }

  Pr.wall = function (ctx, x, y, s, t) {
    var len = s.len || 150, spr = sp(ctx, 'wall' + (s.seed || 0) + '_' + len, len + 90, 100, 35, 70, function (c) {
      var p = P(), r = N.rng((s.seed || 0) * 41 + 7), i, j;
      // ground shadow of the wall: ink gouges along the foot
      c.fillStyle = p.ink; for (i = 0; i < len / 3; i++) N.wedge(c, -4 + i * 3.1, 0.6 + r() * 1.5, 14 + i * 3.1 + r() * 8, 11 + r() * 8, 1.6 + r());
      for (i = 0; i < 12; i++) N.wedge(c, -12 + i * 2.6, 0.4, 22 + i * 2.6, 22 + r() * 4, 2.4);
      // the wall: 5 courses; its top is broken, so the courses stop at a ragged height
      var rows = 5, bh = 5.2, top = [];
      for (i = 0; i <= len / 8; i++) top.push(rows - (N.h2(i, 3, s.seed || 1) < 0.28 ? 1 + Math.floor(N.h2(i, 4, 9) * 2) : 0));
      N.fill(c, [[0, -1], [len, -1], [len, 0.4], [0, 0.4]], p.ink, r, 0.2);
      for (j = 0; j < rows; j++) { var off = (j % 2) * 4, y0 = -(j + 1) * bh;
        for (var bx = -off; bx < len; bx += 8) { var ci = Math.max(0, Math.floor(bx / 8)); if (top[ci] <= j) continue; var xx = Math.max(0, bx), ww = Math.min(len, bx + 8) - xx - 0.4; if (ww < 1.5) continue; block(c, xx, y0, ww, bh - 0.4, r, stoneCol(r)); } }
      // the top face: a pale edge where the wall is still whole
      for (i = 0; i < top.length - 1; i++) if (top[i] === rows) { var tx = i * 8; N.fill(c, [[tx, -rows * bh - 0.2], [tx + 8, -rows * bh - 0.2], [tx + 8, -rows * bh - 3.2], [tx + 1, -rows * bh - 3.2]], N.mix(p.toneL, p.paper, 0.45), r, 0.15); c.fillStyle = p.ink; N.wedge(c, tx, -rows * bh - 3.2, tx + 8, -rows * bh - 3.2, 0.6); c.fillStyle = p.paper; N.wedge(c, tx + 1.4, -rows * bh - 2.6, tx + 6, -rows * bh - 2.7, 0.5); }
      // rubble at the foot, dead weeds in the cracks
      for (i = 0; i < 9; i++) { var rx = 6 + r() * (len - 12), ry = 1.2 + r() * 3.6; N.shape(c, N.ngon(rx, ry, 1.5 + r() * 2, 1 + r(), 6, r, 0.2), stoneCol(r), r, 0.6, 0.1); c.fillStyle = p.paper; c.fillRect(rx - 1, ry - 0.8, 0.9, 0.5); }
      c.fillStyle = p.ink; for (i = 0; i < 12; i++) { var wx = 3 + r() * (len - 6), wy = -r() * rows * bh; N.line(c, [[wx, wy], [wx + (r() - 0.5) * 3, wy - 3 - r() * 3]], 0.6, r, { s0: 0.4 }); }
      // the tower stump at the left end, taller and squarer
      var tw = 30, th = 46;
      N.fill(c, [[-12, -1], [tw - 12, -1], [tw - 12, 0.5], [-12, 0.5]], p.ink, r, 0.2);
      for (j = 0; j < 9; j++) { var offs = (j % 2) * 5; for (var tx2 = -12 - offs; tx2 < tw - 12; tx2 += 10) { var top2 = j >= 7 ? N.h2(Math.floor(tx2 / 10), j, 4) < 0.5 : j >= 8; if (top2) continue; var x2 = Math.max(-12, tx2), w2 = Math.min(tw - 12, tx2 + 10) - x2 - 0.4; if (w2 < 1.5) continue; block(c, x2, -(j + 1) * 5.2, w2, 4.8, r, stoneCol(r)); } }
      N.poly(c, [[-5, -31], [-1.5, -31], [-1.5, -23], [-5, -23]], r, 0.1); c.fillStyle = p.ink; c.fill(); c.fillStyle = p.toneD; c.fillRect(-4.4, -29.8, 0.8, 5);
      // crenellations that remain
      [[-11, 9, 4], [4, 10, 4]].forEach(function (cr, q) { if (q === 0) { block(c, -12, -49.4, 8, 4.8, r, stoneCol(r)); block(c, 2.4, -49.4, 8, 4.8, r, stoneCol(r)); } });
    });
    N.blit(ctx, spr, x, y);
  };

  Pr.stall = function (ctx, x, y, s, t) {
    var spr = sp(ctx, 'stall' + (s.seed || 0), 90, 66, 31, 46, function (c) {
      var p = P(), r = N.rng((s.seed || 0) * 13 + 3), i;
      c.fillStyle = p.ink; for (i = 0; i < 12; i++) N.wedge(c, -26 + i * 4.6, 0.6, -8 + i * 4.6 + 16, 14 + (i % 3), 1.8); N.wedge(c, 26, -6, 44, 8, 3);
      // back posts
      [[-24, -34, -23.6, 0], [24, -34, 23.6, 0]].forEach(function (q) { c.fillStyle = p.ink; N.line(c, [[q[0], q[1]], [q[2], q[3]]], 2.2, r, { uni: true, wob: 0.1 }); c.fillStyle = p.toneL; N.line(c, [[q[0] - 0.4, q[1] + 2], [q[2] - 0.4, q[3] - 1]], 0.55, r, { uni: true, wob: 0 }); });
      // the table: front board, top
      var top = [[-26, -12], [26, -12], [24, -6], [-24, -6]], front = [[-25, -6], [25, -6], [25, 0], [-25, 0]];
      N.shape(c, front, N.mix(p.toneL, p.tone, 0.4), r, 0.8); c.fillStyle = p.ink; for (i = 0; i < 8; i++) N.wedge(c, -22 + i * 6.4, -5.2, -22.3 + i * 6.4, -0.6, 0.5); N.wedge(c, -24, -1, 23, -0.8, 0.6);
      N.shape(c, top, N.mix(p.toneL, p.paper, 0.35), r, 0.8); c.fillStyle = p.paper; N.wedge(c, -22, -11, 8, -11.2, 0.5);
      // goods: ripe crops standing in a row, a crate and a sack
      Crops.plant(c, -16, -9, 0, 3, 1); Crops.plant(c, -5, -9, 2, 3, 0); Crops.plant(c, 6, -9, 1, 3, 1); Crops.plant(c, 17, -9, 3, 3, 0);
      // awning: stripes of ochre and bone, a scalloped hem, hand-stencilled so the colour sits off the line
      var aw = [[-30, -34], [30, -34], [33, -24], [-33, -24]];
      N.shape(c, aw, p.paper, r, 0.9); c.save(); N.poly(c, aw, r, 0.1); c.clip(); c.fillStyle = p.ochre;
      for (i = 0; i < 6; i++) { var sx = -29 + i * 10.4; N.poly(c, [[sx + 0.5, -33.4], [sx + 5.4, -33.4], [sx + 6.2, -23.4], [sx + 1.2, -23.4]], r, 0.15); c.fill(); }
      c.fillStyle = p.ink; for (i = 0; i < 12; i++) c.fillRect(-28 + i * 5, -31, 0.6, 7); c.restore();
      for (i = 0; i < 7; i++) { var hx = -33 + i * 9.5, hp = [[hx, -24], [hx + 9.5, -24], [hx + 4.75, -20.4]]; N.shape(c, hp, i % 2 ? p.paper : p.ochre, r, 0.7); }
      c.fillStyle = p.ink; N.wedge(c, -33, -34, 33, -34, 1.4);
      // the sign: a hanging board with a painted scale
      N.line(c, [[-14, -20], [-14, -17]], 0.5, r, { uni: true }); N.line(c, [[-4, -20], [-4, -17]], 0.5, r, { uni: true });
      var sg = [[-17, -17], [-1, -17], [-1, -11.5], [-17, -11.5]]; N.shape(c, sg, p.paper, r, 0.7); c.fillStyle = p.ink; c.font = '5px "Pirata One", serif'; c.textAlign = 'center'; c.fillText('Seeds & Roots', -9, -13.2);
    });
    N.blit(ctx, spr, x, y);
  };

  Pr.stake = function (ctx, x, y, s, t) {
    var you = s.owner === 'you', spr = sp(ctx, 'stake' + (you ? 'y' : 'o'), 22, 30, 8, 26, function (c) {
      var p = P(), r = N.rng(you ? 5 : 9);
      c.fillStyle = p.ink; N.wedge(c, 0, 0.4, 9, 4.6, 1.3); N.wedge(c, 0.5, 0.2, 6, 2.6, 0.8);
      if (you) { // a short peg, its head dipped in red
        c.fillStyle = p.ink; N.line(c, [[0, 0.5], [0.1, -5.5], [0, -9.5]], 2.4, r, { s0: 0.7, wob: 0.05 });
        var hd = [[-1.8, -9.4], [1.9, -9.6], [1.7, -5.6], [-1.6, -5.4]]; N.shape(c, hd, p.paper, r, 0.7, 0.08); N.pig(c, hd, p.red, r, 0.82, 0.3, 0.3); c.fillStyle = p.ink; N.wedge(c, -1, -8.6, 0.4, -5.8, 0.5); N.wedge(c, 0, -9, 1.4, -6, 0.5);
      } else {
        c.fillStyle = p.ink; N.line(c, [[0, 0.5], [0.2, -10], [0, -17]], 2.1, r, { s0: 0.7, wob: 0.05 }); c.fillStyle = p.paper; N.line(c, [[-0.5, -1], [-0.4, -15]], 0.4, r, { uni: true, wob: 0 });
      }
    });
    N.blit(ctx, spr, x, y);
  };
  /* a low fence of leaning posts and two rails, round a rectangle */
  Pr.fence = function (ctx, x0, y0, x1, y1, s) {
    var p = P(), you = s.owner === 'you', i;
    function seg(ax, ay, bx, by, seed) {
      var L = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.round(L / 12)), r = N.rng(seed);
      if (you) { var m = Math.max(1, Math.round(L / 25)); ctx.lineCap = 'round';
        for (var q2 = 1; q2 < m; q2++) { var u2 = q2 / m, qx = ax + (bx - ax) * u2, qy = ay + (by - ay) * u2; Pr.stake(ctx, qx, qy, { owner: 'you' }); }
        ctx.beginPath(); ctx.moveTo(ax, ay - 7); ctx.quadraticCurveTo((ax + bx) / 2, (ay + by) / 2 - 5.6, bx, by - 7); ctx.lineWidth = 1.6; ctx.strokeStyle = p.ink; ctx.stroke(); ctx.lineWidth = 0.8; ctx.strokeStyle = p.red; ctx.stroke(); return; }
      ctx.lineCap = 'butt';
      [[3.2, 1.1], [6.6, 0.9]].forEach(function (rl) { ctx.beginPath(); ctx.moveTo(ax, ay - rl[0] + (r() - 0.5) * 0.4); ctx.lineTo(bx, by - rl[0] + (r() - 0.5) * 0.4); ctx.lineWidth = rl[1] + 0.8; ctx.strokeStyle = p.ink; ctx.stroke(); ctx.lineWidth = 0.35; ctx.strokeStyle = p.toneL; ctx.stroke(); });
      for (var q = 0; q <= n; q++) { var u = q / n, px = ax + (bx - ax) * u, py = by * u + ay * (1 - u), h = 8.5 + r() * 2, lean = (r() - 0.5) * 1.4;
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + lean, py - h); ctx.lineWidth = 2.2; ctx.strokeStyle = p.ink; ctx.stroke(); ctx.beginPath(); ctx.moveTo(px - 0.45, py - 0.5); ctx.lineTo(px - 0.45 + lean, py - h + 0.8); ctx.lineWidth = 0.5; ctx.strokeStyle = you ? p.paper : p.toneL; ctx.stroke(); }
    }
    var sd = s.sides || 'tlrb';
    if (sd.indexOf('t') >= 0) seg(x0, y0, x1, y0, 5); if (sd.indexOf('l') >= 0) seg(x0, y0, x0, y1, 6); if (sd.indexOf('r') >= 0) seg(x1, y0, x1, y1, 7); if (sd.indexOf('b') >= 0) seg(x0, y1, x1, y1, 8);
  };
  /* a yew: a large black mass with the moon cut into its upper left */
  Pr.yew = function (ctx, x, y, s) {
    var sc = s.scale || 1, spr = sp(ctx, 'yew' + ((s.seed || 0) % 3) + '_' + sc, 90 * sc, 80 * sc, 34 * sc, 66 * sc, function (c) {
      var p = P(), r = N.rng((s.seed || 0) * 29 + 4), i; c.scale(sc, sc);
      c.fillStyle = p.ink; for (i = 0; i < 14; i++) N.wedge(c, -14 + i * 3, 0.8, 8 + i * 3 + 18, 6 + (i % 4) * 4, 2.6); N.wedge(c, 10, -6, 40, 18, 5);
      var pts = [], n = 22; for (i = 0; i < n; i++) { var a = i / n * 6.2832, rr = (i % 2 ? 15 : 19) * (0.85 + r() * 0.3); pts.push([Math.cos(a) * rr * 1.15, -30 + Math.sin(a) * rr * 0.95]); }
      N.fill(c, pts, p.ink, r, 0.5, 0.2);
      N.fill(c, [[-3, 0], [-2, -14], [3, -14], [4, 0]], p.ink, r, 0.3);
      c.fillStyle = p.toneD; for (i = 0; i < 16; i++) { var gx = -14 + r() * 24, gy = -40 + r() * 20; N.wedge(c, gx, gy, gx + 7 + r() * 8, gy + 3 + r() * 5, 0.9); }
      c.fillStyle = p.paper; for (i = 0; i < 7; i++) { var hx = -16 + r() * 8 + i * 0.6, hy = -38 + r() * 10 + i * 1.6; N.wedge(c, hx, hy, hx + 5 + r() * 6, hy - 2 - r() * 3, 0.55); }
      c.fillStyle = p.toneL; N.wedge(c, -3, 0, -4, -13, 0.8);
    });
    N.blit(ctx, spr, x, y);
  };
  Pr.tree = function (ctx, x, y, s) {
    var spr = sp(ctx, 'tree' + ((s.seed || 0) % 5), 60, 64, 22, 58, function (c) {
      var p = P(), r = N.rng((s.seed || 0) % 5 * 17 + 3), i; c.fillStyle = p.ink; N.wedge(c, 0, 0.4, 22, 11, 2.4); N.wedge(c, 2, 0.8, 16, 8.6, 1.6); N.wedge(c, 6, 0.3, 30, 9, 1.1);
      function br(x0, y0, a, l, w, d) { var x1 = x0 + Math.cos(a) * l, y1 = y0 + Math.sin(a) * l; c.fillStyle = p.ink; N.line(c, [[x0, y0], [(x0 + x1) / 2 + (r() - 0.5) * 2, (y0 + y1) / 2], [x1, y1]], w, r, { s0: 0.3, wob: 0.05, tipEnd: true }); if (d > 0) { br(x1, y1, a - 0.5 - r() * 0.4, l * 0.7, w * 0.65, d - 1); br(x1, y1, a + 0.4 + r() * 0.5, l * 0.66, w * 0.6, d - 1); } if (d === 1 && w > 0.5) { c.fillStyle = p.toneL; N.wedge(c, x0 - 0.3, y0, x1 - 0.3, y1, 0.3); } }
      br(0, 0, -Math.PI / 2 + (r() - 0.5) * 0.2, 22, 4.2, 3);
      c.fillStyle = p.paper; N.wedge(c, -1.2, -1, -1.0, -16, 0.5);
    });
    N.blit(ctx, spr, x, y);
  };
  /* s.lean: tipped over, as the graves are until the land is scraped clean; s.moss: verdigris on the stone */
  Pr.grave = function (ctx, x, y, s) {
    var spr = sp(ctx, 'grave' + ((s.seed || 0) % 3) + (s.lean ? 'L' + ((s.seed || 0) % 2) : '') + (s.moss ? 'm' : ''), 26, 24, 8, 16, function (c) {
      if (s.lean) c.rotate(((s.seed || 0) % 2 ? 1 : -1) * (0.26 + ((s.seed || 0) % 3) * 0.05));
      var p = P(), r = N.rng((s.seed || 0) % 3 * 5 + 1), v = (s.seed || 0) % 3; c.fillStyle = p.ink; N.wedge(c, 0, 0.4, 10, 5, 1.8); N.wedge(c, 1, 0.8, 7, 3.4, 1.0);
      var pts = v === 0 ? [[-3, 0], [-3, -8], [-1.5, -10.5], [1.5, -10.5], [3, -8], [3, 0]] : (v === 1 ? [[-2.4, 0], [-2.4, -9], [2.6, -9.2], [2.6, 0]] : [[-1, 0], [-1, -4], [-3.4, -4], [-3.4, -6.4], [-1, -6.4], [-1, -11], [1.2, -11], [1.2, -6.4], [3.4, -6.4], [3.4, -4], [1.2, -4], [1.2, 0]]);
      N.shape(c, pts, N.mix(p.toneL, p.paper, 0.3), r, 0.7); c.fillStyle = p.paper; N.wedge(c, -2.4, -0.8, -2.4, -7, 0.5); c.fillStyle = p.ink; N.wedge(c, 2.2, -1, 2.2, -8, 0.5);
      if (v < 2) { c.fillRect(-1.4, -7, 2.8, 0.5); c.fillRect(-0.9, -5.4, 1.8, 0.5); }
      if (s.moss) { c.save(); c.globalCompositeOperation = 'source-atop'; c.fillStyle = p.verd; for (var i = 0; i < 9; i++) { var my = -1 - r() * r() * 11; N.wedge(c, -3 + r() * 5, my, -1 + r() * 4.5, my - 1.2 - r() * 1.8, 1 + r() * 0.8); } c.restore(); }
    });
    N.blit(ctx, spr, x, y);
  };
