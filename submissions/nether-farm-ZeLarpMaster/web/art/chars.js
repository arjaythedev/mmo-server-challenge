import { N } from './ink.js';
/* The dead: skeletons, and spirits in shrouds, drawn procedurally. `sprite` returns one pose of one figure on a canvas; people.js dresses and caches it. */
  var W = N, INK = N.P.ink, PAPER = N.P.paper, RED = N.P.red, RO = [0.55, 0.42];
  var BW = 44, BH = 46, OX = 22, OY = 37; // sprite box in units, anchor (feet) at OX,OY

  /* archetype: garment mode, hem height above ground, hem half-width, hat, tools */
  var ARCH = [
    { n: 'abbess',     g: 'black', hem: 1.0, hw: 4.6, hat: 'wimple',  tools: ['candle', 'scythe', 'none', 'hoe', 'sickle', 'candle'] },
    { n: 'knight',     g: 'white', hem: 4.6, hw: 4.2, hat: 'helm',    tools: ['sword', 'scythe', 'none', 'sword', 'sickle', 'scythe'] },
    { n: 'merchant',   g: 'black', hem: 3.2, hw: 4.4, hat: 'flathat', tools: ['sack', 'hoe', 'none', 'sack', 'sickle', 'scythe'] },
    { n: 'peasant',    g: 'white', hem: 7.6, hw: 3.7, hat: 'straw',   tools: ['hoe', 'scythe', 'none', 'can', 'sickle', 'basket'] },
    { n: 'fool',       g: 'half',  hem: 5.2, hw: 4.2, hat: 'fool',    tools: ['rattle', 'scythe', 'none', 'rattle', 'sickle', 'hoe'] },
    { n: 'bishop',     g: 'black', hem: 1.4, hw: 4.8, hat: 'mitre',   tools: ['crook', 'scythe', 'none', 'crook', 'hoe', 'sickle'] },
    { n: 'child',      g: 'white', hem: 3.0, hw: 3.4, hat: 'cap',     tools: ['hoop', 'sickle', 'none', 'hoop', 'basket', 'can'], k: 0.74 },
    { n: 'bride',      g: 'white', hem: 0.6, hw: 4.9, hat: 'veil',    tools: ['bouquet', 'none', 'can', 'bouquet', 'sickle', 'bouquet'] },
    { n: 'gravedigger',g: 'black', hem: 6.0, hw: 4.0, hat: 'slouch',  tools: ['shovel', 'scythe', 'none', 'hoe', 'shovel', 'sickle'] },
    { n: 'scholar',    g: 'black', hem: 2.0, hw: 4.2, hat: 'biretta', tools: ['book', 'scythe', 'none', 'book', 'sickle', 'hoe'] },
    { n: 'you',        g: 'black', hem: 2.2, hw: 4.5, hat: 'hood',    tools: ['scythe', 'scythe', 'scythe', 'scythe', 'scythe', 'scythe'], k: 1.0 },
  ];
  

  function ik(a, b, l1, l2, sg) {
    var dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 0.01, dd = Math.min(d, l1 + l2 - 0.02);
    dd = Math.max(dd, 0.6);
    var ang = Math.atan2(dy, dx);
    var cosA = (l1 * l1 + dd * dd - l2 * l2) / (2 * l1 * dd);
    var A = Math.acos(Math.max(-1, Math.min(1, cosA))) * sg;
    var j = [a[0] + Math.cos(ang + A) * l1, a[1] + Math.sin(ang + A) * l1];
    var end = [a[0] + dx / d * dd, a[1] + dy / d * dd];
    return { j: j, end: end };
  }

  /* ----- pose: joints for a view (0 front, 1 side facing +x, 2 back) ----- */
  function rig(view, mode, ph, P) {
    var tau = Math.PI * 2, s = Math.sin(ph * tau), c = Math.cos(ph * tau), J = {};
    var bob = 0, side = view === 1, tilt = P.tilt, hx = 0, lean = 0;
    var fo = [[-1.9, 0], [1.9, 0]], ha = null, hipx = [-1.5, 1.5];
    var shx = [-2.8, 2.8];
    if (side) { fo = [[0, 0], [0, 0]]; hipx = [-0.2, 0.2]; shx = [0.1, 0.5]; }
    var arm = null;
    if (mode === 'walk') {
      bob = -Math.abs(s) * 0.7; tilt += s * 0.03;
      if (!side) {
        fo = [[-1.9, -Math.max(0, s) * 2.4], [1.9, -Math.max(0, -s) * 2.4]];
        ha = [[-3.9, -8.2 + s * 1.7], [3.9, -8.2 - s * 1.7]];
      } else {
        fo = [[3.9 * s, -2.6 * Math.max(0, c)], [-3.9 * s, -2.6 * Math.max(0, -c)]];
        ha = [[-3.6 * s + 0.8, -9 - Math.abs(s) * 0.8], [3.6 * s + 0.8, -9 - Math.abs(s) * 0.8]];
        lean = 0.5;
      }
    } else if (mode === 'idle') {
      bob = s * 0.18;
      ha = side ? [[0.6, -8.4], [1.2, -8.3]] : [[-3.9, -8.0], [3.9, -8.0]];
      var po = P.post;
      if (po === 'stoop') { lean = 1.6; P.sd = 1.5; P.hy = 1.2; tilt += 0.32; ha = side ? [[2.6, -6.0], [3.4, -5.6]] : [[-3.6, -5.8], [3.8, -5.8]]; fo = side ? [[-1.2, 0], [2.4, 0]] : [[-1.6, 0], [2.4, 0]]; }
      else if (po === 'look') { tilt -= 0.42; P.hy = -0.4; ha = side ? [[0.6, -8.4], [4.4, -17.4]] : [[-3.9, -8.0], [4.8, -17.6]]; }
      else if (po === 'fold') { ha = side ? [[2.4, -11.4], [3.2, -11.6]] : [[1.8, -11.8], [-1.6, -11.2]]; tilt += 0.06; }
      else if (po === 'lean') { lean = 0.7; tilt += 0.1; fo = side ? [[-0.6, 0], [2.6, 0]] : [[-0.8, 0], [3.2, 0]]; ha = side ? [[2.0, -9.4], [3.4, -10.4]] : [[-3.9, -8.4], [5.2, -10.4]]; }
      else if (po === 'haul') { lean = 1.1; P.sd = 0.8; tilt += 0.1; ha = side ? [[0.8, -8.0], [-0.2, -16.2]] : [[-3.6, -8.2], [3.6, -16.0]]; fo = side ? [[-1.0, 0], [2.0, 0]] : [[-1.7, 0], [2.0, 0]]; }
    } else if (mode === 'water') {
      bob = 0;
      ha = side ? [[3.2, -11.5], [4.8, -11.3]] : [[-3.9, -8.6], [4.6, -11.5]];
    } else if (mode === 'wave') {
      ha = side ? [[0.6, -8.4], [5, -19.5 + s * 1.8]] : [[-3.9, -8.0], [5.2, -19.8 + s * 1.8]];
    }
    var hip = -8.4 + bob, sho = -14.7 + bob + (P.sd || 0);
    J.bob = bob; J.s = s; J.dph = ph; J.view = view; J.mode = mode; J.lean = lean;
    J.hp = [[hipx[0], hip], [hipx[1], hip]];
    J.sh = [[shx[0] + lean * 0.6, sho], [shx[1] + lean * 0.6, sho]];
    J.head = [(side ? 0.9 : 0) + lean * 0.9 + P.hx, -19.6 + bob + (P.sd || 0) * 0.9 + (P.hy || 0), tilt];
    J.ft = fo;
    // tool grip (overrides hands)
    J.tool = null;
    if (mode === 'swing' || (P.tool === 'scythe' && P.hold)) {
      // ph 0..1: raise behind, sweep, recover
      var t = ph, a, px = side ? 3.0 : 3.8, py = -11.0;
      if (t < 0.3) a = -2.55 - 0.15 * (t / 0.3) + (0 - 0) ; else if (t < 0.55) { var u = (t - 0.3) / 0.25; a = -2.7 + u * 3.9; } else { var u2 = (t - 0.55) / 0.45; a = 1.2 - u2 * 3.75; }
      var dir = [Math.cos(a), Math.sin(a)];
      J.tool = { kind: 'scythe', px: px, py: py, dir: dir, grip2: 3.4 };
      ha = [[px + dir[0] * 3.6, py + dir[1] * 3.6], [px, py]];
      J.swing = true;
    }
    if (mode === 'water') J.tool = { kind: 'can', px: ha[1][0], py: ha[1][1], pour: 1 };
    var arms = [], legs = [], i;
    for (i = 0; i < 2; i++) {
      var sg = side ? 1 : (i === 0 ? -1 : 1);
      var A = ik(J.sh[i], ha[i], 4.4, 4.5, side ? -1 * (ha[i][0] < J.sh[i][0] + 3 ? 1 : 1) * -1 : sg * -1 * 1);
      if (side) A = ik(J.sh[i], ha[i], 4.4, 4.5, -1);
      arms.push({ el: A.j, ha: A.end });
      var lg = ik(J.hp[i], fo[i], 4.4, 4.5, side ? 1 : (i === 0 ? 1 : -1));
      if (side) lg = ik(J.hp[i], fo[i], 4.4, 4.5, -1);
      legs.push({ kn: lg.j, ft: lg.end });
    }
    J.arms = arms; J.legs = legs;
    return J;
  }

  /* ----- bones ----- */
  function bone(ctx, a, b, w, r, outline) {
    if (outline) { ctx.fillStyle = PAPER; W.line(ctx, [a, b], w + 1.5, r, { uni: true, wob: 0 }); }
    ctx.fillStyle = INK;
    W.line(ctx, [a, [(a[0] + b[0]) / 2 + (r() - 0.5) * 0.2, (a[1] + b[1]) / 2 + (r() - 0.5) * 0.2], b], w, r, { s0: 0.72, wob: 0.05, pw: 0.4 });
    ctx.fillStyle = INK;
    W.poly(ctx, W.ngon(a[0], a[1], w * 0.62, w * 0.62, 6, r, 0.15), r, 0.05); ctx.fill();
    W.poly(ctx, W.ngon(b[0], b[1], w * 0.62, w * 0.62, 6, r, 0.15), r, 0.05); ctx.fill();
  }
  function hand(ctx, p, dirx, diry, r, big) {
    // splayed fingers
    var k = big || 1, ang = Math.atan2(diry, dirx);
    ctx.fillStyle = PAPER; W.poly(ctx, W.ngon(p[0] + dirx * 0.8, p[1] + diry * 0.8, 1.6 * k, 1.6 * k, 7, r, 0.1), r, 0.05); ctx.fill();
    ctx.fillStyle = INK;
    for (var i = -1; i <= 1; i++) {
      var a = ang + i * 0.55, l = (1.8 + (i === 0 ? 0.4 : 0)) * k;
      W.line(ctx, [[p[0], p[1]], [p[0] + Math.cos(a) * l, p[1] + Math.sin(a) * l]], 0.62, r, { s0: 0.3, wob: 0.02, step: 3 });
    }
    W.poly(ctx, W.ngon(p[0], p[1], 0.8, 0.8, 5, r, 0.1), r, 0.03); ctx.fill();
  }
  function foot(ctx, p, view, r, flip) {
    ctx.fillStyle = INK;
    if (view === 1) W.fill(ctx, [[p[0] - 0.9, p[1] - 0.6], [p[0] + 0.8, p[1] - 0.7], [p[0] + 3.0, p[1] + 0.1], [p[0] + 3.0, p[1] + 0.5], [p[0] - 0.9, p[1] + 0.5]], INK, r, 0.1);
    else W.fill(ctx, [[p[0] - 1.1, p[1] - 0.5], [p[0] + 1.1, p[1] - 0.5], [p[0] + 1.3 + (flip || 0) * 0.4, p[1] + 0.7], [p[0] - 1.3 + (flip || 0) * 0.4, p[1] + 0.7]], INK, r, 0.1);
  }

  function ribcage(ctx, J, r, x0, w, view) {
    var sh = J.sh[0][1] + 0.4, hp = J.hp[0][1] - 1.0;
    var cx = (J.sh[0][0] + J.sh[1][0]) / 2 + x0 * 0;
    var hw = view === 1 ? 2.1 : 2.6;
    var pts = [[cx - hw, sh], [cx + hw, sh], [cx + hw + 0.4, sh + 2.4], [cx + hw - 0.2, sh + 4.6], [cx + 1.2, hp + 0.6], [cx - 1.2, hp + 0.6], [cx - hw + 0.2, sh + 4.6], [cx - hw - 0.4, sh + 2.4]];
    ctx.fillStyle = INK; W.poly(ctx, pts, r, 0.12); ctx.fill();
    ctx.fillStyle = PAPER;
    for (var i = 0; i < 4; i++) {
      var y = sh + 1.1 + i * 1.15, ww = hw * (1 - i * 0.08);
      if (view === 1) { W.line(ctx, [[cx - ww * 0.8, y + 0.6], [cx, y - 0.1], [cx + ww * 0.9, y + 0.5]], 0.5, r, { s0: 0.3, wob: 0.03 }); }
      else { W.line(ctx, [[cx - ww * 0.9, y + 0.3], [cx - 0.3, y - 0.2]], 0.5, r, { s0: 0.3 }); W.line(ctx, [[cx + ww * 0.9, y + 0.3], [cx + 0.3, y - 0.2]], 0.5, r, { s0: 0.3 }); }
    }
    if (view === 0) { ctx.fillStyle = PAPER; W.line(ctx, [[cx, sh + 0.6], [cx, hp - 0.4]], 0.45, r, { s0: 0.5 }); }
    if (view === 2) { ctx.fillStyle = PAPER; for (var k = 0; k < 5; k++) ctx.fillRect(cx - 0.25, sh + 0.8 + k * 1.1, 0.5, 0.5); }
    // pelvis
    ctx.fillStyle = INK;
    var py = J.hp[0][1];
    W.fill(ctx, [[cx - 2.4, py - 1.3], [cx + 2.4, py - 1.3], [cx + 2.0, py + 0.9], [cx + 0.5, py + 1.5], [cx - 0.5, py + 1.5], [cx - 2.0, py + 0.9]], INK, r, 0.1);
    ctx.fillStyle = PAPER; ctx.fillRect(cx - 0.3, py - 0.3, 0.6, 0.9);
  }

  /* ----- skull ----- */
  function skull(ctx, h, view, r, P) {
    ctx.save(); ctx.translate(h[0], h[1]); ctx.rotate(h[2]);
    var big = P.skullK || 1; ctx.scale(big, big);
    ctx.lineJoin = 'miter'; ctx.lineWidth = 0.8; ctx.strokeStyle = INK;
    if (view === 0) {
      var sp = [[-2.4, -1.8], [-1.5, -3.0], [0, -3.4], [1.5, -3.0], [2.4, -1.8], [2.4, 0.5], [1.6, 1.2], [1.5, 2.8], [0, 3.1], [-1.5, 2.8], [-1.6, 1.2], [-2.4, 0.5]];
      W.poly(ctx, sp, r, 0.1, 0.1); ctx.fillStyle = PAPER; ctx.fill(); ctx.stroke();
      ctx.fillStyle = INK;
      W.poly(ctx, [[-2.0, -1.4], [-0.4, -1.3], [-0.5, 0.4], [-1.4, 0.7], [-2.1, -0.3]], r, 0.05); ctx.fill();
      W.poly(ctx, [[2.0, -1.4], [0.4, -1.3], [0.5, 0.4], [1.4, 0.7], [2.1, -0.3]], r, 0.05); ctx.fill();
      W.fill(ctx, [[0, 0.5], [0.7, 1.7], [-0.7, 1.7]], INK, r, 0.03);
      // teeth
      ctx.fillRect(-1.3, 2.05, 2.6, 0.5); ctx.fillStyle = PAPER; for (var i = -1; i <= 1; i++) ctx.fillRect(i * 0.62 - 0.12, 2.0, 0.24, 0.65);
      ctx.fillStyle = INK; W.wedge(ctx, 2.0, 0.8, 1.8, 2.5, 0.35); W.wedge(ctx, -2.0, 0.8, -1.8, 2.5, 0.35);
    } else if (view === 1) {
      var sp2 = [[-2.7, -1.5], [-1.7, -3.1], [0.2, -3.5], [1.9, -2.8], [2.6, -1.2], [2.6, 0.7], [3.4, 1.4], [2.5, 1.7], [2.5, 2.8], [0.8, 3.0], [-0.4, 2.2], [-1.4, 0.9], [-2.7, 0.6]];
      W.poly(ctx, sp2, r, 0.1, 0.1); ctx.fillStyle = PAPER; ctx.fill(); ctx.stroke();
      ctx.fillStyle = INK;
      W.poly(ctx, [[0.5, -1.4], [2.3, -1.2], [2.0, 0.5], [0.9, 0.7]], r, 0.05); ctx.fill();
      W.fill(ctx, [[-0.9, -0.2], [-0.2, -0.2], [-0.4, 0.7], [-0.9, 0.6]], INK, r, 0.02);
      ctx.fillRect(0.3, 2.0, 2.2, 0.5); ctx.fillStyle = PAPER; ctx.fillRect(0.9, 1.95, 0.22, 0.6); ctx.fillRect(1.7, 1.95, 0.22, 0.6);
      ctx.fillStyle = INK; W.wedge(ctx, -1.8, -1.0, -1.0, 1.4, 0.4);
    } else {
      var sp3 = [[-2.5, -1.8], [-1.6, -3.1], [0, -3.5], [1.6, -3.1], [2.5, -1.8], [2.5, 0.8], [1.6, 2.2], [0, 2.7], [-1.6, 2.2], [-2.5, 0.8]];
      W.poly(ctx, sp3, r, 0.1, 0.1); ctx.fillStyle = PAPER; ctx.fill(); ctx.stroke();
      ctx.fillStyle = INK; W.line(ctx, [[0, -3.2], [0.6, -2.0], [-0.4, -0.8], [0.4, 0.2]], 0.5, r, { s0: 0.5 });
      for (var j = 0; j < 4; j++) W.wedge(ctx, -2.3, 0.2 + j * 0.55, -0.9 + j * 0.2, 0.9 + j * 0.5, 0.35);
    }
    ctx.restore();
  }

  /* ----- headgear. before = behind skull, after = in front. Drawn in head-local space. ----- */
  function hatBefore(ctx, hat, view, r, P) {
    ctx.save(); ctx.translate(P.hxw[0], P.hxw[1]); ctx.rotate(P.hxw[2]); ctx.scale(P.skullK, P.skullK);
    if (hat === 'wimple' || hat === 'veil' || hat === 'hood') {
      var back = hat === 'veil' ? [[-3.2, -3.4], [3.2, -3.4], [4.6, 5.5], [3.0, 9.0], [-3.0, 9.0], [-4.6, 5.5]] : (hat === 'hood' ? [[-4.6, -3.8], [0, -5.9], [4.6, -3.8], [5.6, 3], [4.2, 7.2], [-4.2, 7.2], [-5.6, 3]] : [[-3.5, -3.6], [3.5, -3.6], [4.0, 4.5], [3.6, 8.0], [-3.6, 8.0], [-4.0, 4.5]]);
      if (hat === 'hood') { ctx.fillStyle = RED; ctx.save(); ctx.translate(RO[0], RO[1]); W.poly(ctx, back, r, 0.12, 0.1); ctx.fill(); ctx.restore(); ctx.fillStyle = INK; ctx.lineWidth = 0.9; ctx.strokeStyle = INK; W.poly(ctx, back, r, 0.12, 0.1); ctx.stroke(); }
      else {
        ctx.fillStyle = hat === 'veil' ? PAPER : INK; W.poly(ctx, back, r, 0.12, 0.08); ctx.fill();
        if (hat === 'veil') { ctx.lineWidth = 0.7; ctx.strokeStyle = INK; ctx.stroke(); ctx.fillStyle = INK; for (var i = 0; i < 5; i++) W.wedge(ctx, 3.8 - i * 0.5, 2 + i * 1.3, 2.4 - i * 0.3, 2 + i * 1.3 + 2.5, 0.4); }
        else { ctx.fillStyle = PAPER; W.wedge(ctx, 3.4, 0, 3.0, 7.5, 0.5); W.wedge(ctx, -3.0, 0, -2.8, 7.0, 0.4); }
      }
    }
    if (hat === 'mitre') {
      ctx.fillStyle = PAPER; ctx.strokeStyle = INK; ctx.lineWidth = 0.8;
      W.poly(ctx, [[-2.8, -3.2], [-2.2, -9.5], [0, -7.2], [2.2, -9.5], [2.8, -3.2]], r, 0.1); ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  }
  function hatAfter(ctx, hat, view, r, P) {
    ctx.save(); ctx.translate(P.hxw[0], P.hxw[1]); ctx.rotate(P.hxw[2]); ctx.scale(P.skullK, P.skullK);
    ctx.lineJoin = 'miter'; ctx.lineWidth = 0.85; ctx.strokeStyle = INK;
    var front = view !== 2;
    if (hat === 'wimple') {
      ctx.fillStyle = PAPER; W.poly(ctx, [[-3.0, -2.4], [-2.4, -3.8], [2.4, -3.8], [3.0, -2.4], [3.1, 2.5], [2.4, 4.4], [-2.4, 4.4], [-3.1, 2.5]], r, 0.1);
      // face window: only band at forehead and cheeks drawn; skull stays visible
      ctx.beginPath(); ctx.moveTo(-3.1, -2.6); ctx.lineTo(-2.4, -3.8); ctx.lineTo(2.4, -3.8); ctx.lineTo(3.1, -2.6); ctx.lineTo(2.4, -2.1); ctx.lineTo(-2.4, -2.1); ctx.closePath(); ctx.fillStyle = PAPER; ctx.fill(); ctx.stroke();
      ctx.fillStyle = INK; ctx.beginPath(); ctx.moveTo(-3.2, -2.1); ctx.lineTo(-2.5, -2.1); ctx.lineTo(-2.6, 3.8); ctx.lineTo(-3.4, 4.6); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(3.2, -2.1); ctx.lineTo(2.5, -2.1); ctx.lineTo(2.6, 3.8); ctx.lineTo(3.4, 4.6); ctx.closePath(); ctx.fill();
      ctx.fillStyle = INK; ctx.fillRect(-2.4, -3.4, 4.8, 0.5);
    } else if (hat === 'helm') {
      ctx.fillStyle = INK; ctx.beginPath(); ctx.moveTo(-3.1, 1.2); ctx.lineTo(-3.0, -2.4); ctx.lineTo(-1.8, -4.2); ctx.lineTo(1.8, -4.2); ctx.lineTo(3.0, -2.4); ctx.lineTo(3.1, 1.2); ctx.lineTo(3.1, 3.4); ctx.lineTo(2.1, 3.4);
      if (front) { ctx.lineTo(2.0, 0.4); ctx.lineTo(0.8, 0.6); ctx.lineTo(0.8, -1.8); ctx.lineTo(-0.8, -1.8); ctx.lineTo(-0.8, 0.6); ctx.lineTo(-2.0, 0.4); ctx.lineTo(-2.1, 3.4); }
      else ctx.lineTo(-2.1, 3.4);
      ctx.lineTo(-3.1, 3.4); ctx.closePath(); ctx.fill();
      ctx.fillStyle = PAPER; W.wedge(ctx, 0.2, -3.8, 0.2, -2.6, 0.4); W.wedge(ctx, 2.3, -2.6, 2.3, 0.0, 0.35);
      ctx.fillStyle = INK; // plume stub
      W.line(ctx, [[0, -4.2], [-0.4, -6.0], [-1.8, -7.0]], 1.2, r, { s0: 0.4 });
    } else if (hat === 'flathat') {
      ctx.fillStyle = INK; W.poly(ctx, [[-5.0, -2.6], [-2.0, -3.2], [2.0, -3.2], [5.0, -2.6], [4.2, -2.0], [-4.2, -2.0]], r, 0.1); ctx.fill();
      W.poly(ctx, [[-2.5, -3.0], [-2.1, -5.2], [2.1, -5.2], [2.5, -3.0]], r, 0.1); ctx.fill();
      ctx.fillStyle = PAPER; ctx.fillRect(-2.3, -3.6, 4.6, 0.55);
      ctx.fillStyle = INK; W.line(ctx, [[2.0, -4.0], [4.3, -6.3], [5.8, -5.4]], 0.8, r, { s0: 0.3 });
    } else if (hat === 'straw') {
      ctx.fillStyle = PAPER; W.poly(ctx, [[-5.2, -2.0], [-2.2, -3.5], [-1.2, -6.2], [1.2, -6.2], [2.2, -3.5], [5.2, -2.0], [2.5, -1.7], [-2.5, -1.7]], r, 0.15, 0.1); ctx.fill(); ctx.stroke();
      ctx.fillStyle = INK; for (var i = 0; i < 5; i++) W.wedge(ctx, -1.8 + i * 0.9, -5.6, -2.8 + i * 1.3, -2.2, 0.28);
      W.wedge(ctx, -5.0, -2.0, -3.0, -1.8, 0.5);
    } else if (hat === 'fool') {
      // two-pointed hood, parti-coloured, with bells
      ctx.fillStyle = INK; W.poly(ctx, [[-3.0, -2.2], [-2.0, -4.0], [0, -3.2], [0, -2.2]], r, 0.1); ctx.fill();
      W.poly(ctx, [[-2.6, -3.4], [-5.2, -7.0], [-6.6, -4.4], [-3.0, -2.2]], r, 0.1); ctx.fill();
      ctx.fillStyle = PAPER; W.poly(ctx, [[0, -3.2], [2.0, -4.0], [3.0, -2.2], [0, -2.2]], r, 0.1); ctx.fill(); ctx.stroke();
      W.poly(ctx, [[2.6, -3.4], [5.8, -7.4], [6.8, -4.0], [3.0, -2.2]], r, 0.1); ctx.fill(); ctx.stroke();
      ctx.fillStyle = INK; W.poly(ctx, W.ngon(5.9, -7.6, 1.0, 1.0, 6, r, 0.1), r, 0.03); ctx.fill();
      W.poly(ctx, W.ngon(-5.3, -7.2, 1.0, 1.0, 6, r, 0.1), r, 0.03); ctx.fill();
      ctx.fillStyle = PAPER; ctx.fillRect(5.6, -7.6, 0.6, 0.35); ctx.fillRect(-5.6, -7.2, 0.6, 0.35);
    } else if (hat === 'mitre') {
      ctx.fillStyle = PAPER; W.poly(ctx, [[-2.6, -3.0], [-2.3, -4.2], [-1.0, -10.0], [0, -8.4], [1.0, -10.0], [2.3, -4.2], [2.6, -3.0]], r, 0.1, 0.1); ctx.fill(); ctx.stroke();
      ctx.fillStyle = INK; ctx.fillRect(-2.5, -4.6, 5.0, 0.8);
      ctx.fillRect(-0.3, -9.0, 0.6, 3.5); ctx.fillRect(-1.3, -7.7, 2.6, 0.6);
      W.line(ctx, [[-2.5, -4.0], [-3.2, 0.5], [-3.6, 3.5]], 0.8, r, { s0: 0.4 }); W.line(ctx, [[2.5, -4.0], [3.2, 0.5], [3.6, 3.5]], 0.8, r, { s0: 0.4 });
    } else if (hat === 'cap') {
      ctx.fillStyle = PAPER; W.poly(ctx, [[-2.6, -2.6], [-1.6, -4.3], [1.6, -4.3], [2.6, -2.6], [4.0, -1.4], [2.4, -1.8], [-2.4, -1.8]], r, 0.1); ctx.fill(); ctx.stroke();
      ctx.fillStyle = INK; W.wedge(ctx, -1.4, -3.9, 1.6, -2.4, 0.4);
    } else if (hat === 'veil') {
      ctx.fillStyle = PAPER; ctx.beginPath(); ctx.moveTo(-3.0, -2.4); ctx.lineTo(-1.8, -4.0); ctx.lineTo(1.8, -4.0); ctx.lineTo(3.0, -2.4); ctx.lineTo(2.4, -1.5); ctx.lineTo(-2.4, -1.5); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = INK; for (var k = 0; k < 6; k++) { W.poly(ctx, W.ngon(-2.5 + k * 1.0, -2.2 - Math.abs(k - 2.5) * -0.1, 0.5, 0.5, 5, r, 0.2), r, 0.05); ctx.fill(); }
    } else if (hat === 'slouch') {
      ctx.fillStyle = INK; W.poly(ctx, [[-4.8, -1.8], [-2.8, -3.4], [-2.0, -5.4], [2.2, -5.8], [3.0, -3.3], [5.2, -1.6], [2.8, -2.4], [-2.8, -2.4]], r, 0.15, 0.1); ctx.fill();
      ctx.fillStyle = PAPER; ctx.fillRect(-2.5, -3.5, 5.3, 0.45);
    } else if (hat === 'biretta') {
      ctx.fillStyle = INK; W.poly(ctx, [[-2.8, -2.6], [-2.2, -4.2], [3.0, -4.6], [3.4, -3.0], [2.5, -2.4]], r, 0.1); ctx.fill();
      W.poly(ctx, [[-3.4, -3.3], [-0.6, -5.0], [3.8, -4.4], [3.0, -3.6], [-2.8, -3.6]], r, 0.1); ctx.fill();
      ctx.fillStyle = PAPER; W.wedge(ctx, 0, -4.4, 1.6, -4.3, 0.3);
      ctx.fillStyle = INK; W.line(ctx, [[3.4, -4.3], [4.4, -2.2], [4.2, -0.2]], 0.55, r, { s0: 0.4 });
    } else if (hat === 'redcap') {
      ctx.fillStyle = RED; ctx.save(); ctx.translate(RO[0], RO[1]); W.poly(ctx, [[-3.0, -2.3], [-2.2, -4.6], [0.5, -5.0], [3.0, -3.0], [6.0, -3.6], [3.4, -2.0]], r, 0.15); ctx.fill(); ctx.restore();
      ctx.fillStyle = INK; ctx.lineWidth = 0.8; W.poly(ctx, [[-3.0, -2.3], [-2.2, -4.6], [0.5, -5.0], [3.0, -3.0], [6.0, -3.6], [3.4, -2.0]], r, 0.15); ctx.stroke();
    } else if (hat === 'hood') {
      var sc = 1;
      ctx.fillStyle = RED; ctx.save(); ctx.translate(RO[0], RO[1]);
      ctx.beginPath(); ctx.moveTo(-4.6, 4.8); ctx.lineTo(-5.0, -2.2); ctx.lineTo(-3.4, -5.0); ctx.lineTo(-0.5, -6.4); ctx.lineTo(3.0, -5.2); ctx.lineTo(5.0, -2.4); ctx.lineTo(4.6, 4.8); ctx.lineTo(3.0, 4.0); ctx.lineTo(2.9, -1.0); ctx.lineTo(2.0, -2.9); ctx.lineTo(-2.2, -2.9); ctx.lineTo(-2.9, -1.0); ctx.lineTo(-3.0, 4.0); ctx.closePath(); ctx.fill(); ctx.restore();
      ctx.beginPath(); ctx.moveTo(-4.6, 4.8); ctx.lineTo(-5.0, -2.2); ctx.lineTo(-3.4, -5.0); ctx.lineTo(-0.5, -6.4); ctx.lineTo(3.0, -5.2); ctx.lineTo(5.0, -2.4); ctx.lineTo(4.6, 4.8); ctx.lineTo(3.0, 4.0); ctx.lineTo(2.9, -1.0); ctx.lineTo(2.0, -2.9); ctx.lineTo(-2.2, -2.9); ctx.lineTo(-2.9, -1.0); ctx.lineTo(-3.0, 4.0); ctx.closePath();
      ctx.lineWidth = 0.9; ctx.stroke();
      ctx.fillStyle = INK; for (var q = 0; q < 4; q++) W.wedge(ctx, 4.8 - q * 0.4, -3 + q * 1.8, 3.6, -1 + q * 1.8 + 1, 0.4);
      W.wedge(ctx, -0.5, -6.2, -0.2, -3.2, 0.5);
    }
    ctx.restore();
  }

  /* ----- garment ----- */
  function garment(ctx, J, A, P, view, r, bare) {
    var side = view === 1, cx0 = (J.sh[0][0] + J.sh[1][0]) / 2, hipY = J.hp[0][1];
    var hemY = -A.hem - (J.bob < 0 ? 0 : 0), hw = A.hw, sway = (side ? J.s * 0.0 : J.s * 0.45) + (J.mode === 'walk' && side ? 0 : 0);
    var topY = J.sh[0][1] - 0.2, shw = side ? 2.2 : 3.2;
    var wy = hipY - 0.8;
    if (bare) {
      // loincloth + sash only
      ctx.fillStyle = A.g === 'white' ? PAPER : INK;
      var cl = [[cx0 - 2.6, hipY - 1.6], [cx0 + 2.6, hipY - 1.6], [cx0 + 3.0, hipY + 3.0], [cx0 + 0.5, hipY + 4.4], [cx0 - 2.8, hipY + 3.0]];
      ctx.strokeStyle = INK; ctx.lineWidth = 0.8; W.poly(ctx, cl, r, 0.15, 0.1); ctx.fill(); ctx.stroke();
      return;
    }
    var swayF = side ? 0.6 * Math.sin(J.s * 1.0) : 0; // side view: hem trails
    var trail = side ? (J.mode === 'walk' ? -1.0 : 0) : 0;
    var hemx = [-hw + sway + trail, hw + sway + trail * 0.2];
    var pts = [[cx0 - shw, topY + 0.6], [cx0 - shw * 0.5, topY], [cx0 + shw * 0.5, topY], [cx0 + shw, topY + 0.6],
      [cx0 + shw - 0.3, topY + 3.5], [cx0 + 2.4 + (hw - 3.8) * 0.2, wy], [hemx[1] * (side ? 0.75 : 1) + cx0, hemY]];
    // ragged hem
    var nh = 5, i;
    for (i = 1; i < nh; i++) {
      var t = i / nh, x = hemx[1] * (side ? 0.75 : 1) * (1 - t) + hemx[0] * (side ? 0.8 : 1) * t + cx0;
      var rag = A.g === 'white' && (A.n === 'peasant' || A.n === 'child') ? (i % 2 ? 1.1 : -0.3) : (r() - 0.5) * 0.5;
      pts.push([x, hemY - rag * 0.9 + (i % 2 ? 0.5 : 0)]);
    }
    pts.push([hemx[0] * (side ? 0.8 : 1) + cx0, hemY]);
    pts.push([cx0 - 2.4 - (hw - 3.8) * 0.2, wy]);
    pts.push([cx0 - shw + 0.3, topY + 3.5]);
    var col = A.g === 'black' ? INK : PAPER;
    ctx.save();
    ctx.lineJoin = 'miter'; ctx.strokeStyle = INK; ctx.lineWidth = 0.9;
    W.poly(ctx, pts, r, 0.2, 0.12, 2.2);
    if (A.g === 'half') {
      ctx.fillStyle = PAPER; ctx.fill();
      ctx.save(); ctx.clip();
      ctx.fillStyle = INK; ctx.fillRect(cx0 - 12, topY - 2, 12 + (side ? 0.3 : 0), 40);
      // checks on the pale half
      ctx.fillStyle = INK; for (var cy = 0; cy < 4; cy++) for (var cx = 0; cx < 2; cx++) if ((cx + cy) % 2 === 0) ctx.fillRect(cx0 + 0.6 + cx * 2.0, topY + 2.8 + cy * 2.4, 2.0, 2.4);
      ctx.restore();
    } else { ctx.fillStyle = col; ctx.fill(); }
    if (A.g !== 'black') { W.poly(ctx, pts, r, 0.0, 0); ctx.stroke(); }
    // folds
    ctx.save(); W.poly(ctx, pts, r, 0, 0); ctx.clip();
    var rr = W.rng(P.seed * 7 + 3);
    if (A.g === 'black') {
      ctx.fillStyle = PAPER;
      var nf = A.hem < 3 ? 4 : 3;
      for (i = 0; i < nf; i++) { var fx = cx0 + (-hw * 0.7 + i * hw * 1.4 / (nf - 1)) * 0.95 + sway; W.wedge(ctx, fx + 0.2, hemY + 0.6, fx * 0.7 + cx0 * 0.3, hemY - 5.5 - rr() * 3, 0.55); }
      ctx.fillStyle = PAPER; W.wedge(ctx, cx0 - 2.5, topY + 1.4, cx0 + 2.5, topY + 1.4, 0.4);
    } else if (A.g === 'white') {
      ctx.fillStyle = INK;
      for (i = 0; i < 4; i++) { var fx2 = cx0 + (-hw * 0.5 + i * hw * 0.7) + sway; W.wedge(ctx, fx2, hemY + 0.4, fx2 - 0.4 + sway * 0.2, hemY - 3.5 - rr() * 4, 0.5); }
      // shading on right side
      ctx.save(); ctx.beginPath(); ctx.rect(cx0 + (side ? 0.4 : 1.2), topY, 10, 30); ctx.clip();
      W.hatch(ctx, [cx0 - 6, topY, cx0 + 6, hemY + 1], -1.25, 1.05, 0.35, rr, { dir: 1, ragged: 0.15 });
      ctx.restore();
    } else {
      ctx.fillStyle = PAPER; W.wedge(ctx, cx0 - 2, hemY + 0.6, cx0 - 2.8, hemY - 5, 0.45);
    }
    ctx.restore();
    ctx.restore();
    // archetype ornaments
    var an = A.n;
    if (an === 'knight') { ctx.fillStyle = INK; ctx.fillRect(cx0 - 0.5, topY + 1.2, 1.0, 7.6); ctx.fillRect(cx0 - 2.1, topY + 3.0, 4.2, 1.0); }
    if (an === 'merchant') { ctx.fillStyle = PAPER; ctx.fillRect(cx0 - 2.6, wy - 0.5, 5.2, 0.9); if (view === 0) { ctx.fillStyle = INK; W.fill(ctx, [[cx0 + 1.0, wy + 0.4], [cx0 + 3.0, wy + 0.4], [cx0 + 3.2, wy + 3.0], [cx0 + 0.9, wy + 3.0]], INK, r, 0.1); ctx.fillStyle = PAPER; ctx.fillRect(cx0 + 1.2, wy + 0.9, 1.6, 0.4); } }
    if (an === 'bishop') { ctx.fillStyle = PAPER; ctx.fillRect(cx0 - 0.9, topY + 0.5, 1.8, 11); ctx.fillStyle = INK; ctx.fillRect(cx0 - 0.15, topY + 2.0, 0.3, 9); for (i = 0; i < 4; i++) ctx.fillRect(cx0 - 0.9, topY + 2.2 + i * 2.4, 1.8, 0.3); ctx.fillStyle = PAPER; W.line(ctx, [[cx0 - 3.4, topY + 1.0], [cx0, topY + 4.2], [cx0 + 3.4, topY + 1.0]], 1.1, r, { uni: true, wob: 0 }); }
    if (an === 'abbess') { ctx.fillStyle = PAPER; ctx.fillRect(cx0 - 0.9, topY + 0.2, 1.8, 11.5); ctx.fillStyle = INK; ctx.fillRect(cx0 - 0.9, wy - 0.2, 1.8, 0.35); }
    if (an === 'scholar') { ctx.fillStyle = PAPER; W.line(ctx, [[cx0 - 2.9, topY + 0.9], [cx0, topY + 3.2], [cx0 + 2.9, topY + 0.9]], 1.0, r, { uni: true, wob: 0 }); ctx.fillStyle = INK; W.wedge(ctx, cx0, topY + 3.0, cx0, topY + 9.0, 0.4); }
    if (an === 'gravedigger' && view === 0) { ctx.fillStyle = PAPER; W.fill(ctx, [[cx0 - 1.3, topY + 0.4], [cx0 + 1.3, topY + 0.4], [cx0 + 0.5, wy + 1.4], [cx0 - 0.5, wy + 1.4]], PAPER, r, 0.1); ctx.fillStyle = INK; for (i = 0; i < 3; i++) ctx.fillRect(cx0 - 1.0 + i * 0.1, topY + 1.2 + i * 1.7, 2 - i * 0.5, 0.35); }
    if (an === 'bride') { ctx.fillStyle = INK; for (i = 0; i < 6; i++) { var bx = cx0 - 3 + (i * 1.3) + (i % 2) * 0.4, by = hemY - 1 - (i % 3) * 2.2; ctx.fillRect(bx, by, 0.5, 0.5); } ctx.fillStyle = PAPER; ctx.strokeStyle = INK; ctx.lineWidth = 0.8; ctx.fillStyle = INK; ctx.fillRect(cx0 - 2.5, wy - 0.6, 5, 0.65); }
    if (an === 'you') {
      // red mantle over the shoulders
      ctx.save(); ctx.translate(RO[0], RO[1]); ctx.fillStyle = RED;
      W.poly(ctx, [[cx0 - 4.4, topY + 0.2], [cx0 + 4.4, topY + 0.2], [cx0 + 5.3, topY + 5.2], [cx0 + 4.4, topY + 8.0], [cx0 + 1.5, topY + 6.4], [cx0 - 1.5, topY + 7.2], [cx0 - 4.6, topY + 8.0], [cx0 - 5.3, topY + 5.2]], r, 0.15, 0.1); ctx.fill(); ctx.restore();
      ctx.strokeStyle = INK; ctx.lineWidth = 0.9; W.poly(ctx, [[cx0 - 4.4, topY + 0.2], [cx0 + 4.4, topY + 0.2], [cx0 + 5.3, topY + 5.2], [cx0 + 4.4, topY + 8.0], [cx0 + 1.5, topY + 6.4], [cx0 - 1.5, topY + 7.2], [cx0 - 4.6, topY + 8.0], [cx0 - 5.3, topY + 5.2]], r, 0.15, 0.1); ctx.stroke();
      ctx.fillStyle = INK; for (i = 0; i < 4; i++) W.wedge(ctx, cx0 + 4.6 - i * 0.5, topY + 2 + i * 1.6, cx0 + 2.6, topY + 2.7 + i * 1.6, 0.4);
    }
  }

  /* ----- tools ----- */
  function tool(ctx, kind, p, ang, view, r, J) {
    // p = hand position, ang = rotation (0 = tool points up)
    ctx.save(); ctx.translate(p[0], p[1]); ctx.rotate(ang);
    ctx.fillStyle = INK; ctx.strokeStyle = INK; ctx.lineWidth = 0.7;
    var u = function (a, b, w) { W.line(ctx, [a, b], w, r, { s0: 0.8, wob: 0.03, step: 4 }); };
    switch (kind) {
      case 'scythe':
        u([0, 5], [0, -21], 0.8);
        ctx.fillStyle = PAPER; ctx.beginPath(); ctx.moveTo(0, -21); ctx.quadraticCurveTo(-9, -24.5, -11, -17); ctx.lineTo(-9.4, -17.6); ctx.quadraticCurveTo(-7.5, -21.6, 0, -19.6); ctx.closePath(); ctx.fill(); ctx.lineWidth = 0.8; ctx.stroke();
        ctx.fillStyle = INK; u([-0.3, -9], [-2.2, -9.3], 0.7);
        break;
      case 'staff':
        u([0, 10.6], [0, -14], 1.1); ctx.fillStyle = PAPER; ctx.fillRect(-0.6, -2, 0.4, 9); ctx.fillStyle = INK; W.fill(ctx, [[-1.6, -14], [1.6, -14.6], [1.2, -16.8], [-1.2, -16.4]], INK, r, 0.1);
        break;
      case 'hoe':
        u([0, 4], [0, -15], 0.8);
        ctx.fillStyle = INK; W.fill(ctx, [[-0.4, -15], [-5.4, -15.6], [-5.8, -13.2], [-0.4, -13.7]], INK, r, 0.1);
        break;
      case 'sickle':
        ctx.fillStyle = INK; u([0, 1.8], [0, -1.8], 1.1);
        ctx.fillStyle = PAPER; ctx.beginPath(); ctx.moveTo(0, -1.6); ctx.quadraticCurveTo(-5.6, -3, -4.6, -8.2); ctx.lineTo(-3.8, -7.6); ctx.quadraticCurveTo(-3.8, -4, 0, -2.8); ctx.closePath(); ctx.fill(); ctx.stroke();
        break;
      case 'can':
        ctx.fillStyle = INK; W.fill(ctx, [[-2.8, -1.0], [2.0, -1.0], [2.3, 3.6], [-3.0, 3.6]], INK, r, 0.1);
        ctx.fillStyle = INK; u([-2.4, 0], [-6.0, -3.6], 0.9); W.fill(ctx, [[-6.5, -4.4], [-4.8, -3.4], [-5.4, -2.6]], INK, r, 0.05);
        ctx.fillStyle = PAPER; W.wedge(ctx, 1.2, 0.2, 1.2, 3, 0.4); ctx.fillStyle = INK; ctx.lineWidth = 0.7; ctx.beginPath(); ctx.arc(0, -2.3, 2, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
        break;
      case 'sack':
        ctx.fillStyle = INK; W.fill(ctx, [[-2.4, 0.5], [2.4, 0.5], [3.4, 4.6], [0.8, 6.2], [-2.8, 5.4], [-3.6, 3.4]], INK, r, 0.12);
        ctx.fillStyle = PAPER; ctx.fillRect(-1.2, 0.4, 2.4, 0.5); ctx.fillStyle = PAPER; W.wedge(ctx, 1.0, 2.0, 0.6, 4.6, 0.4);
        break;
      case 'crook':
        u([0, 5], [0, -20], 0.9);
        ctx.lineWidth = 0.9; ctx.beginPath(); ctx.moveTo(0, -20); ctx.bezierCurveTo(0, -24, 4.4, -24, 4.4, -20.4); ctx.bezierCurveTo(4.4, -18.8, 2.8, -18.6, 2.6, -19.8); ctx.stroke();
        break;
      case 'sword':
        ctx.fillStyle = PAPER; W.poly(ctx, [[-0.7, 0], [0.7, 0], [0.6, -14], [0, -15.4], [-0.6, -14]], r, 0.05); ctx.fill(); ctx.stroke();
        ctx.fillStyle = INK; ctx.fillRect(-2.2, -0.2, 4.4, 0.8); ctx.fillRect(-0.4, 0.6, 0.8, 2.6); W.poly(ctx, W.ngon(0, 3.6, 0.8, 0.8, 5, r, 0.1), r, 0.03); ctx.fill();
        break;
      case 'shovel':
        u([0, 4], [0, -13], 0.8); ctx.fillStyle = INK; ctx.fillRect(-1.0, -13.8, 2.0, 0.8);
        ctx.fillStyle = PAPER; W.poly(ctx, [[-2.0, 4.6], [2.0, 4.6], [2.4, 9.2], [0, 11], [-2.4, 9.2]], r, 0.1); ctx.fill(); ctx.stroke(); ctx.fillStyle = INK; W.wedge(ctx, 1.2, 5.2, 1.0, 9.4, 0.5);
        break;
      case 'book':
        ctx.fillStyle = PAPER; W.poly(ctx, [[-2.8, -3.0], [2.8, -3.0], [2.8, 2.2], [-2.8, 2.2]], r, 0.08); ctx.fill(); ctx.stroke();
        ctx.fillStyle = INK; ctx.fillRect(-2.9, -3.1, 1.0, 5.4); for (var i = 0; i < 4; i++) ctx.fillRect(-1.2, -2.0 + i * 1.0, 3.2 - (i % 2) * 0.8, 0.35);
        break;
      case 'rattle':
        u([0, 3], [0, -9], 0.7); ctx.fillStyle = PAPER; W.poly(ctx, W.ngon(0, -10.4, 1.7, 1.9, 7, r, 0.1), r, 0.05); ctx.fill(); ctx.stroke(); ctx.fillStyle = INK; ctx.fillRect(-1.0, -10.9, 0.7, 0.7); ctx.fillRect(0.4, -10.9, 0.7, 0.7); W.fill(ctx, [[-1.6, -12], [0, -14.2], [1.6, -12]], INK, r, 0.05);
        break;
      case 'hoop':
        ctx.lineWidth = 0.7; ctx.beginPath(); ctx.ellipse(0, -2, 4.2, 4.6, 0, 0, 7); ctx.stroke(); u([0, 2], [0, 6], 0.6);
        break;
      case 'bouquet':
        ctx.fillStyle = INK; u([0, 2], [0, 7], 0.7);
        for (var b = 0; b < 5; b++) { W.poly(ctx, W.ngon(-1.6 + b * 0.9, -1.5 - (b % 2) * 1.0, 1.0, 1.0, 6, r, 0.2), r, 0.05); ctx.fill(); }
        ctx.fillStyle = PAPER; for (b = 0; b < 3; b++) ctx.fillRect(-1.2 + b * 1.3, -2 - (b % 2), 0.45, 0.45);
        break;
      case 'candle':
        ctx.fillStyle = PAPER; W.poly(ctx, [[-0.9, 2], [0.9, 2], [0.8, -4.2], [-0.8, -4.2]], r, 0.05); ctx.fill(); ctx.stroke();
        ctx.fillStyle = INK; W.fill(ctx, [[-0.8, -4.5], [0.8, -4.5], [0, -7.2]], INK, r, 0.05);
        break;
      case 'basket':
        ctx.fillStyle = INK; W.fill(ctx, [[-3.2, 0], [3.2, 0], [2.4, 4], [-2.4, 4]], INK, r, 0.1); ctx.fillStyle = PAPER; for (var q = 0; q < 3; q++) ctx.fillRect(-2 + q * 1.5, 0.6, 0.35, 3); ctx.strokeStyle = INK; ctx.lineWidth = 0.7; ctx.beginPath(); ctx.arc(0, 0, 3.0, Math.PI, 0); ctx.stroke();
        break;
    }
    ctx.restore();
  }

  /* ----- build a sprite ----- */
  function spirit(ctx, A, view, mode, ph, P, J, r) {
    var side = view === 1, cx0 = J.head[0] * 0.5, hemY = -1.2, k, tr = side ? -1 : 0;
    var wv = Math.sin(ph * 6.283) * 0.8;
    ctx.lineJoin = 'miter'; ctx.strokeStyle = INK; ctx.lineWidth = 1.05;
    var body = [[cx0 - 3.2, -15], [cx0 + 3.2, -15], [cx0 + 4.4, -8], [cx0 + 5.4 + wv, hemY - 2]];
    for (k = 0; k < 6; k++) body.push([cx0 + 5.6 - k * 2.2 + tr * k * 0.9, hemY + (k % 2 ? 2.4 : -0.6) + (k === 5 ? 0 : 0) - Math.sin(ph * 6.283 + k) * 0.7]);
    body.push([cx0 - 5.4 + wv + tr * 3, hemY - 2], [cx0 - 4.4, -8]);
    // wisp tail
    body.splice(4, 0, [cx0 + 6.6 + tr * 5, hemY + 3]);
    ctx.fillStyle = PAPER; W.poly(ctx, body, r, 0.2, 0.1, 2.2); ctx.fill(); ctx.stroke();
    ctx.save(); W.poly(ctx, body, r, 0, 0); ctx.clip(); ctx.fillStyle = INK;
    for (k = 0; k < 5; k++) W.wedge(ctx, cx0 - 3 + k * 1.7, hemY - 1, cx0 - 3.4 + k * 1.5, -8 - (k % 2) * 3, 0.45);
    W.hatch(ctx, [cx0 - 1, -15, cx0 + 7, 0], -1.2, 1.1, 0.75, r, { dir: 1, ragged: 0.15 }); ctx.fillRect(cx0 - 5.6, hemY - 2.6, 11, 1.1);
    ctx.restore();
    // sleeves: outline only, hands hanging or raised
    for (k = 0; k < 2; k++) {
      var a = J.arms[k], sh = J.sh[k];
      ctx.fillStyle = PAPER; ctx.lineWidth = 0.9;
      var dx = a.ha[0] - sh[0], dy = a.ha[1] - sh[1], l = Math.hypot(dx, dy) || 1, nx = -dy / l * 1.5, ny = dx / l * 1.5;
      W.poly(ctx, [[sh[0] + nx, sh[1] + ny], [a.ha[0] + nx * 1.5, a.ha[1] + ny * 1.5 + 1], [a.ha[0] - nx * 1.5, a.ha[1] - ny * 1.5 + 1], [sh[0] - nx, sh[1] - ny]], r, 0.15); ctx.fill(); ctx.stroke();
      ctx.fillStyle = INK; W.poly(ctx, W.ngon(a.ha[0], a.ha[1] + 1.2, 0.9, 1.3, 5, r, 0.1), r, 0.02); ctx.fill();
    }
    // head: hollow white face, black eyes and mouth
    var h = J.head; ctx.save(); ctx.translate(h[0], h[1]); ctx.rotate(h[2]); ctx.scale(P.skullK, P.skullK);
    ctx.fillStyle = PAPER; W.poly(ctx, [[-2.4, -1.8], [-1.4, -3.2], [1.4, -3.2], [2.4, -1.8], [2.3, 1.4], [1.2, 3.0], [-1.2, 3.0], [-2.3, 1.4]], r, 0.1); ctx.fill(); ctx.stroke();
    if (view !== 2) { ctx.fillStyle = INK; var ex = side ? 0.9 : 0; W.fill(ctx, [[ex - 2.2 + (side ? 1.2 : 0), -1.4], [ex - 0.4, -1.5], [ex - 0.6, 1.4], [ex - 1.8 + (side ? 1.2 : 0), 1.1]], INK, r, 0.04); if (!side) W.fill(ctx, [[2.2, -1.4], [0.4, -1.5], [0.6, 1.4], [1.8, 1.1]], INK, r, 0.04); W.fill(ctx, [[ex - 0.9, 1.9], [ex + 0.9, 1.9], [ex + 0.7, 3.4], [ex - 0.7, 3.4]], INK, r, 0.03); }
    ctx.restore();
    P.hxw = J.head; hatAfter(ctx, A.hat, view, r, P);
  }
  function drawFigure(ctx, A, V, view, mode, ph, P) {
    var r = W.rng(P.seed * 13 + 1);
    var J = rig(view, mode, ph, P);
    P.rig = J;
    if (P.spirit) { P.hxw = J.head; ctx.fillStyle = INK; W.wedge(ctx, -4, 0.8, 5, 1.0, 0.5); spirit(ctx, A, view, mode, ph, P, J, r); return; }
    var bare = V === 2 && A.n !== 'child' && A.n !== 'you' && A.n !== 'bride';
    P.hxw = J.head;
    ctx.lineJoin = 'miter';
    var side = view === 1;
    // shadow cuts under the feet
    ctx.fillStyle = INK;
    W.wedge(ctx, -5, 0.6, 5.5, 1.0, 0.7); W.wedge(ctx, -3, 1.8, 6.5, 1.9, 0.5); W.wedge(ctx, 0.5, 2.8, 5, 2.9, 0.4);
    // legs
    var order = side ? [0, 1] : [0, 1];
    for (var li = 0; li < 2; li++) {
      var lg = J.legs[order[li]], hp = J.hp[order[li]];
      bone(ctx, hp, lg.kn, 1.15, r, !bare && false);
      bone(ctx, lg.kn, lg.ft, 1.0, r, false);
      foot(ctx, lg.ft, view, r, order[li] ? 1 : -1);
    }
    // far arm (side view) before garment
    var far = side ? 0 : -1;
    if (side) { var a0 = J.arms[0]; bone(ctx, J.sh[0], a0.el, 1.0, r, true); bone(ctx, a0.el, a0.ha, 0.9, r, true); hand(ctx, a0.ha, 0.6, 0.8, r); }
    // back-held tool (back view tools behind)
    var T = P.tool, toolDraw = null;
    if (J.tool) toolDraw = J.tool;
    // back hair/veil
    hatBefore(ctx, A.hat, view, r, P);
    // torso
    if (bare) ribcage(ctx, J, r, 0, 0, view);
    garment(ctx, J, A, P, view, r, bare);
    if (bare && A.g) { /* sash colour accent: none */ }
    // neck
    ctx.fillStyle = INK; var nk = J.head;
    W.line(ctx, [[nk[0] * 0.6, J.sh[0][1] - 0.5], [nk[0], nk[1] + 2.4]], 1.2, r, { uni: true, wob: 0 });
    // tools behind body when idle in back view
    var tl = J.tool;
    var held = (T && T !== 'none');
    var rightHand = J.arms[1].ha;
    if (J.tool && J.tool.kind === 'scythe') {
      var tdir = J.tool.dir, ang0 = Math.atan2(tdir[1], tdir[0]) + Math.PI / 2;
      // snath runs from the lower grip outwards; draw tool at grip1 with angle so +y(axis) = dir
      tool(ctx, 'scythe', [J.tool.px, J.tool.py], ang0 + Math.PI, view, r, J);
    } else if (J.tool && J.tool.kind === 'can') {
      ctx.save(); ctx.translate(J.tool.px + 0.3, J.tool.py); ctx.scale(-1, 1); tool(ctx, 'can', [0, 0], 0.6, view, r, J); ctx.restore();
    } else if (held) {
      var carryAng = 0, hp2 = rightHand;
      if (T === 'scythe') carryAng = side ? 0.28 : 0.14;
      else if (T === 'hoe' || T === 'shovel') carryAng = side ? 0.5 : 0.22;
      else if (T === 'sword') carryAng = side ? 0.0 : Math.PI + 0.3;
      else if (T === 'crook') carryAng = 0.0;
      else if (T === 'sickle') carryAng = 0.2;
      if (T === 'sword') { carryAng = -0.6; }
      if (T === 'book') { hp2 = [rightHand[0] + (side ? 0.5 : 1.8), rightHand[1] - 0.5]; carryAng = 0.0; }
      if (T === 'can') carryAng = 0;
      tool(ctx, T, hp2, carryAng, view, r, J);
    }
    // near arm (and far arm in front/back)
    var i0 = side ? 1 : 0;
    for (var ai = i0; ai < 2; ai++) {
      var ar = J.arms[ai];
      bone(ctx, J.sh[ai], ar.el, 1.05, r, true); bone(ctx, ar.el, ar.ha, 0.95, r, true);
      var dd = [ar.ha[0] - ar.el[0], ar.ha[1] - ar.el[1]], dl = Math.hypot(dd[0], dd[1]) || 1;
      hand(ctx, ar.ha, dd[0] / dl, dd[1] / dl, r);
    }
    // head
    skull(ctx, J.head, view, r, P);
    hatAfter(ctx, A.hat, view, r, P);
  }

  var tileA = N.speckTile(128, 5, 0.0026);
  /* spec: {arch, v}; returns {cv, ax, ay}  (ax, ay = anchor in canvas pixels) */
  export function sprite(arch, v, view, mode, frame, nframes, opts) {
    opts = opts || {};
    var key = opts.k + ':' + arch + ':' + v + ':' + view + ':' + mode + ':' + frame + ':' + (opts.tool || '') + ':' + (opts.post || '');
    var A = ARCH[arch], k = opts.k * (A.res || 1);
    var cv = W.mk(BW * k, BH * k), ctx = cv.getContext('2d');
    var seed = arch * 100 + v * 7 + 11;
    var tools = A.tools; var sp = v >= 6; v = v % 6;
    var P = { seed: seed, tilt: ((W.h(seed) - 0.5) * 0.22) + (v === 4 ? 0.12 : 0) - (v === 5 ? 0.1 : 0), hx: 0, spirit: sp, tool: tools[v], fl: (v & 1) === 1, skullK: arch === 6 ? 1.1 : (arch === 10 ? 0.95 : 0.88) };
    if (arch === 10) { P.tool = 'scythe'; }
    if (opts.tool !== undefined) P.tool = opts.tool; if (opts.post) P.post = opts.post; P.skullK = opts.skull || P.skullK;
    ctx.setTransform(k, 0, 0, k, OX * k, OY * k);
    var ph = nframes ? frame / nframes : 0;
    var md = mode;
    var rigMode = (mode === 'carry') ? 'walk' : mode;
    drawFigure(ctx, A, v, view, rigMode, ph, P);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    W.grain(ctx, cv.width, cv.height, tileA);
    var out = W.halo(cv, Math.max(1, 0.5 * k));
    // where the head and the body ended up in this pose, for what is drawn on the finished figure (people.js: the rank's band, collar and belt)
    var c = { cv: out, ax: OX * k, ay: OY * k, k: A.res ? 1 : (A.k || 1), pose: { head: P.hxw, skullK: P.skullK, bob: P.rig.bob, lean: P.rig.lean, sd: P.sd || 0 } };
    return c;
  };
export { ARCH };
