/* The places: Evernight Castle (rebuilt in nine steps) and the living church, the nine altars with what each hamlet has of its own,
   and the paths between them. Everything is a cached sprite standing on the ground and sorted by y with the people; nothing has a
   collision, so what stands in the way of the eye stays low or stands to the side of where people gather.
   castle(ctx, x, y, stage 0..8), church(ctx, x, y), altar(ctx, x, y), feature(ctx, kind, x, y); hamletOf(i) lists a hamlet's props. */
import { N } from './ink.js';
import { block, stoneCol } from './props.js';
import { HAMLET_NAMES, UI } from '../texts.js';
const SIGN = UI.signpost;
import { buildLand } from './land.js';

const sp = (ctx, key, bw, bh, ox, oy, fn) => N.sprite(key, N.kOf(ctx), bw, bh, ox, oy, fn);
const P = () => N.P;
const wall = () => N.mix(N.P.ink, N.P.toneD, 0.14);       // masonry that is nearly black

/* A mass of masonry: a near-black body, an ink outline, a paper sliver on the lit left edge and gouges on the right. */
function mass(c, pts, r, hatch) {
  const p = P();
  N.shape(c, pts, wall(), r, 0.9, 0.2);
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const q of pts) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
  c.save(); N.poly(c, pts, r, 0, 0, 1e9); c.clip();
  c.fillStyle = p.toneD; N.hatch(c, [x0 + (x1 - x0) * 0.45, y0, x1, y1], 1.2, hatch || 2.4, 0.8, r, { dir: 1 });
  // courses of stone: short broken joints, so that the mass is built and not poured
  c.fillStyle = p.toneL;
  for (let yy = y0 + 5; yy < y1 - 1; yy += 5.5) for (let xx = x0 + 1; xx < x1 - 2; xx += 9 + r() * 6) { if (r() < 0.25) continue; N.wedge(c, xx, yy, xx + 6 + r() * 6, yy + 0.2, 0.5); N.wedge(c, xx + 3, yy, xx + 3.2, yy + 5, 0.4); }
  c.fillStyle = p.paper; N.wedge(c, x0 + 0.9, y1 - 1, x0 + 1.1, y0 + 3, 0.7); N.wedge(c, x0 + 1.5, y0 + 1, x0 + 1.5 + (x1 - x0) * 0.4, y0 + 0.8, 0.6);
  c.restore();
}
/* A pointed roof or spire from its base line to an apex. */
function spire(c, cx, base, half, apex, r, broken) {
  const top = broken ? apex + (base - apex) * 0.45 : apex, w = broken ? half * 0.45 : 0.6;
  const pts = [[cx - half, base], [cx - w, top], [cx + w, top - (broken ? -2.5 : 0)], [cx + half, base]];
  mass(c, pts, r, 2);
  if (broken) { N.poly(c, [[cx - w - 2, top + 10], [cx - 1, top + 2], [cx + w + 2, top + 12], [cx, top + 22]], r, 0.2); c.fillStyle = P().tone; c.fill(); c.fillStyle = P().ink; for (let i = 0; i < 3; i++) N.wedge(c, cx - w + i * w, top, cx - w + i * w + 1.2, top - 3 - i * 1.5, 1); }
}
/* A window: a dark hole, or when lit a paper pane with ochre inside. */
function window_(c, x, y, w, h, r, lit) {
  const p = P(), pts = [[x - w / 2, y + h], [x - w / 2, y + h * 0.3], [x, y], [x + w / 2, y + h * 0.3], [x + w / 2, y + h]];
  if (lit) { N.shape(c, pts, p.paper, r, 0.5, 0.05); N.pig(c, pts, p.ochre, r, 0.8, 0.3, 0.3); c.fillStyle = p.ink; c.fillRect(x - 0.3, y + 1, 0.6, h - 1); }
  else { N.poly(c, pts, r, 0.05); c.fillStyle = p.ink; c.fill(); }
}
function footShadow(c, x0, x1, r) {
  c.fillStyle = P().ink;
  for (let x = x0; x < x1; x += 3.2) N.wedge(c, x, 0.6, x + 10 + r() * 8, 7 + r() * 6, 1.8 + r());
}


/* Stage 0, the ruin: nothing is a clean box. Walls end in torn teeth, the right tower has fallen into the breach, the keep keeps one splintered
   needle that is what you see from the fields, and the stones lie where they fell. */
function ruinMasses(c, r) {
  const p = P();
  mass(c, [[-104, 0], [-104, -33], [-96, -29], [-88, -37], [-76, -31], [-62, -36], [-50, -30], [-40, -34], [-36, -34], [-34, 0]], r, 3);
  mass(c, [[34, 0], [34, -34], [40, -28], [52, -33], [58, -22], [64, -12], [62, 0]], r, 3);                       // the wall stops short of the breach
  mass(c, [[60, 0], [64, -9], [72, -14], [80, -8], [90, -4], [92, 0]], r, 4);                                  // the heap in the breach
  mass(c, [[-34, -34], [-34, -108], [-31, -126], [-27, -110], [-22, -122], [-15, -102], [-8, -109], [0, -94], [8, -102], [14, -86], [22, -91], [28, -78], [34, -82], [34, -34]], r, 2.6);
  mass(c, [[-33, -104], [-29, -146], [-27, -172], [-23, -146], [-17, -108]], r, 2);                           // the needle
  mass(c, [[-124, 0], [-124, -72], [-118, -84], [-113, -76], [-107, -92], [-102, -78], [-97, -83], [-92, -68], [-92, 0]], r, 2.4);
  mass(c, [[92, -2], [92, -46], [99, -40], [103, -54], [110, -38], [118, -27], [124, -16], [124, 0]], r, 2.4);    // the right tower, half fallen
  c.fillStyle = p.ink;
  for (const [x0, y0, x1, y1] of [[-120, -66, -112, -40], [-28, -98, -22, -64], [-10, -90, -4, -50], [24, -80, 30, -48], [-70, -33, -66, -8]]) N.wedge(c, x0, y0, x1, y1, 0.9);   // cracks
  for (let i = 0; i < 26; i++) { const bx = -118 + r() * 244, by = -1 - r() * 5; if (bx > -14 && bx < 14) continue; block(c, bx, by - 3, 3 + r() * 5, 2.5 + r() * 3, r, stoneCol(r)); }
  c.fillStyle = p.ink; N.line(c, [[-30, -126], [-40, -138], [-38, -150]], 1.3, r, { uni: true, wob: 0.04 }); N.line(c, [[-38, -140], [-47, -142]], 0.9, r, { uni: true, wob: 0.04 });   // a dead sapling in the keep's crown
}

/* ---------------------------------------------------------------- the castle */
export function castle(ctx, x, y, stage) {
  const spr = sp(ctx, 'castle' + stage, 300, 200, 150, 170, (c) => {
    const p = P(), r = N.rng(3), s = stage;
    footShadow(c, -110, 120, r);
    const ruin = s === 0;
    if (ruin) ruinMasses(c, r);
    else {
    // the curtain wall with the gate; crenellations are broken until the land has mended
    mass(c, [[-104, 0], [-104, -34], [104, -34], [104, 0]], r, 3);
    for (let i = -13; i < 13; i++) { const gap = s < 4 && N.h2(i, 2, 5) < 0.4; if (!gap) mass(c, [[i * 8 - 3, -34], [i * 8 - 3, -39], [i * 8 + 2.2, -39], [i * 8 + 2.2, -34]], r, 5); }
    // the keep, behind
    mass(c, [[-34, -34], [-34, -112], [-6, -112], [-6, -118], [6, -118], [6, -112], [34, -112], [34, -34]], r, 2.6);
    if (s < 4) for (let i = 0; i < 4; i++) { N.poly(c, [[-34 + i * 9, -112], [-30 + i * 9, -122], [-24 + i * 9, -112]], r, 0.1); c.fillStyle = p.tone; c.fill(); }
    // the side towers, taller than the wall
    mass(c, [[-124, 0], [-124, -74], [-92, -74], [-92, 0]], r, 2.4);
    mass(c, [[92, 0], [92, -64], [124, -64], [124, 0]], r, 2.4);
    }
    // while the land is rebuilt, scaffolding of poles and planks climbs the part being worked on
    if (s >= 1 && s <= 7) {
      c.fillStyle = p.ink; const top = s < 3 ? -150 : -100, sx = s % 2 ? -42 : 42;
      for (const dx of [0, 12]) N.line(c, [[sx + dx, 0], [sx + dx + 0.5, top]], 1.6, r, { uni: true, wob: 0.03 });
      for (let y = -12; y > top; y -= 16) { N.line(c, [[sx - 4, y], [sx + 16, y - 2]], 1.4, r, { uni: true, wob: 0.03 }); N.line(c, [[sx, y], [sx + 12, y - 16]], 0.9, r, { uni: true, wob: 0.03 }); }
    }
    // spires: broken stumps at first; the first two steps raise them, the third gives roofs to the towers
    const left = s >= 1, right = s >= 2;
    if (!ruin) { spire(c, -20, -112, 14, -190, r, !left); spire(c, 20, -112, 14, -178, r, !right); }
    if (s >= 3) { spire(c, -108, -74, 22, -128, r, false); spire(c, 108, -64, 22, -112, r, false); }
    else if (!ruin) { c.fillStyle = p.ink; for (let i = 0; i < 6; i++) { N.wedge(c, -124 + i * 6.4, -74, -122 + i * 6.4, -80 - (i % 2) * 3, 1.8); N.wedge(c, 92 + i * 6.4, -64, 94 + i * 6.4, -70 - (i % 3) * 2, 1.8); } }
    if (s >= 4) { spire(c, 0, -118, 28, -150, r, false); }
    // windows: dark holes, lit from step five
    [[-108, -58], [-108, -38], [108, -50], [-20, -90], [20, -90], [0, -70], [-20, -60], [20, -60]].forEach((w, i) => window_(c, w[0], w[1], 5, 11, r, i < s - 1));
    // the gate; from step six a portcullis and two braziers
    mass(c, [[-14, 0], [-14, -22], [-8, -30], [8, -30], [14, -22], [14, 0]], r, 9);
    c.fillStyle = p.ink; c.fillRect(-11, -26, 22, 26);
    if (s >= 4) { const g = [[-9, -1], [-9, -21], [0, -27], [9, -21], [9, -1]]; N.poly(c, g, r, 0.1); c.fillStyle = p.ochre; c.fill(); c.fillStyle = p.ink; c.fillRect(-0.5, -26, 1, 26); }
    for (let i = -2; i <= 2; i++) { const vx = i * 6; N.shape(c, [[vx - 2.6, -28 + Math.abs(i) * 2.6], [vx + 2.6, -28 + Math.abs(i) * 2.6], [vx + 2.2, -24 + Math.abs(i) * 2.2], [vx - 2.2, -24 + Math.abs(i) * 2.2]], p.paper, r, 0.5, 0.05); }
    c.fillStyle = p.paper; for (let i = 0; i < 3; i++) N.wedge(c, -14 + i * 2, 0.5 - i * 0.8, 14 - i * 2, 0.5 - i * 0.8, 0.8);
    if (s >= 6) {
      c.fillStyle = p.toneL; for (let i = -9; i <= 9; i += 4.5) c.fillRect(i - 0.4, -27, 0.8, 18);
      for (let j = 0; j < 3; j++) c.fillRect(-10, -25 + j * 6, 20, 0.7);
      for (const bx of [-22, 22]) { c.fillStyle = p.ink; N.line(c, [[bx, 0], [bx, -9]], 2, r, { uni: true, wob: 0.03 }); const f = [[bx - 3, -9], [bx - 1, -16], [bx + 0.5, -13], [bx + 2, -17], [bx + 3, -9]]; N.shape(c, f, p.paper, r, 0.6, 0.05); N.pig(c, f, p.ochre, r, 0.85, 0.2, 0.2); }
    }
    // the land's greens come back at the foot: ivy in verdigris, then ochre and bone flowers
    if (s >= 7) {
      for (let i = 0; i < 26; i++) { const fx = -100 + r() * 200, fy = -1 - r() * 5; c.fillStyle = p.verd; N.wedge(c, fx, fy, fx + (r() - 0.5) * 3, fy - 5 - r() * 7, 1.1); }
      for (let i = 0; i < 22; i++) { const fx = -104 + r() * 208, fy = -2 - r() * 9; N.shape(c, N.ngon(fx, fy, 1.5, 1.5, 5, r, 0.2), i % 3 ? p.paper : p.ochre, r, 0.5, 0.05); }
    }
    // the pennant: the queen's madder, on the high spire of the last step
    if (s >= 8) {
      c.fillStyle = p.ink; N.line(c, [[-20, -190], [-20, -204]], 1.2, r, { uni: true, wob: 0.02 });
      const f = [[-20, -204], [-4, -200], [-9, -196], [-4, -192], [-20, -194]]; N.shape(c, f, p.red, r, 0.7, 0.1); c.fillStyle = p.paper; N.wedge(c, -19, -203, -8, -200, 0.5);
    }
  });
  N.blit(ctx, spr, x, y);
}

/* ---------------------------------------------------------------- the living church: smaller, with one broken tower, always the same */
export function church(ctx, x, y, moss) {
  const spr = sp(ctx, 'church' + (moss ? 'm' : ''), 130, 120, 60, 100, (c) => {
    const p = P(), r = N.rng(8);
    footShadow(c, -40, 54, r);
    mass(c, [[-44, 0], [-44, -34], [-26, -34], [-26, -48], [0, -60], [26, -48], [26, -34], [44, -34], [44, 0]], r, 2.4);   // nave and stepped gable
    mass(c, [[26, 0], [26, -70], [48, -70], [48, 0]], r, 2.4);                                                              // tower
    spire(c, 37, -70, 13, -112, r, true);
    window_(c, -28, -26, 5, 14, r, false); window_(c, -8, -26, 5, 14, r, false); window_(c, 10, -26, 5, 14, r, false); window_(c, 37, -52, 5, 11, r, false);
    const rose = N.ngon(0, -43, 5.5, 5.5, 9, r, 0.06); N.shape(c, rose, p.ink, r, 0.7, 0.05);
    c.fillStyle = p.paper; for (let i = 0; i < 5; i++) { const a = i * 1.257; N.wedge(c, 0, -43, Math.cos(a) * 4.6, -43 + Math.sin(a) * 4.6, 0.7); }
    mass(c, [[-7, 0], [-7, -14], [-3, -19], [3, -19], [7, -14], [7, 0]], r, 9);                                             // the door
    c.fillStyle = p.ink; c.fillRect(-5.5, -14, 11, 14);
    if (moss) mossOver(c, -46, -112, 50, -2, 44);
  });
  N.blit(ctx, spr, x, y);
}

/* ---------------------------------------------------------------- the altar: three steps, a slab and a small flame */
export function altar(ctx, x, y) {
  const spr = sp(ctx, 'altar', 90, 60, 45, 40, (c) => {
    const p = P(), r = N.rng(21);
    footShadow(c, -24, 30, r);
    [[24, 7], [18, 11], [12, 15]].forEach((s, i) => { const pts = N.ngon(0, -i * 3.2, s[0], s[0] * 0.42, 10, r, 0.04); N.shape(c, pts, stoneCol(r), r, 0.8, 0.12); });
    block(c, -7, -26, 14, 11, r, N.mix(p.toneL, p.paper, 0.22));
    const f = [[-3, -26], [-1.5, -33], [0, -30], [1.6, -35], [3, -26]]; N.shape(c, f, p.paper, r, 0.6, 0.05); N.pig(c, f, p.ochre, r, 0.85, 0.2, 0.2);
  });
  N.blit(ctx, spr, x, y);
}

/* ---------------------------------------------------------------- what each hamlet has of its own */
const FEATURES = {
  tower(c, r, t, o) {                 // a watch tower with an outside stair; its belfry is empty until the bell is back
    const p = P();
    mass(c, [[-14, 0], [-12, -90], [12, -90], [14, 0]], r, 2.4);
    for (let i = 0; i < 5; i++) N.wedge(c, -12 + i * 6, -90, -11 + i * 6, -96 - (i % 2) * 3, 2);
    c.fillStyle = p.ink; N.line(c, [[-8, -92], [-8, -112]], 1.8, r, { uni: true, wob: 0.03 }); N.line(c, [[8, -92], [8, -112]], 1.8, r, { uni: true, wob: 0.03 }); N.line(c, [[-11, -112], [11, -112]], 1.8, r, { uni: true, wob: 0.03 });
    if (o.worn) { N.line(c, [[0, -112], [1, -100]], 0.9, r, { uni: true, wob: 0.03 }); N.wedge(c, 1, -100, 3, -96, 1.2); N.wedge(c, 5, -112, 12, -104, 1.2); }   // a rope that ends in nothing, a beam hanging by one end
    else { N.line(c, [[0, -112], [0, -106]], 0.9, r, { uni: true, wob: 0.02 }); const bell = [[-2, -106], [2, -106], [5.4, -95], [-5.4, -95]]; N.shape(c, bell, p.paper, r, 0.8, 0.05); N.pig(c, bell, p.ochre, r, 0.85, 0.3, 0.3); c.fillStyle = p.ink; N.wedge(c, -5.4, -95, 5.4, -95, 1.2); c.fillRect(-0.6, -95, 1.2, 3); }
    window_(c, 0, -70, 4, 10, r, false); window_(c, 0, -42, 4, 10, r, false);
    c.fillStyle = P().toneL; for (let i = 0; i < 9; i++) block(c, 14 + i * 2.5, -4 - i * 8, 6, 3.2, r, stoneCol(r));
  },
  gate(c, r, t, o) {                  // a gate on a bare hill: a rise of lighter earth, two posts and a lintel, its doors broken until mended
    const p = P();
    N.shape(c, N.ngon(0, -2, 52, 12, 14, r, 0.06), N.mix(p.tone, p.toneL, 0.7), r, 0.9, 0.15);
    c.fillStyle = p.ink; for (let i = 0; i < 10; i++) N.wedge(c, -40 + i * 8, -2 + r() * 4, -36 + i * 8, 6 + r() * 4, 1.6);
    mass(c, [[-20, -5], [-20, -62], [-11, -62], [-11, -5]], r, 3); mass(c, [[11, -5], [11, -62], [20, -62], [20, -5]], r, 3);
    mass(c, [[-26, -62], [-26, -72], [26, -70], [26, -62]], r, 4);
    const leaf = (x0, x1, y1) => { const pts = [[x0, -5], [x0, -60], [x1, -60 + y1], [x1, -5 + y1]]; N.shape(c, pts, N.mix(p.toneL, p.ink, 0.5), r, 0.9, 0.08); c.fillStyle = p.ink; for (let i = 1; i < 4; i++) c.fillRect(x0, -5 - i * 13.5, x1 - x0, 0.9); c.fillStyle = p.paper; N.wedge(c, x0 + 0.8, -8, x0 + 0.8, -57, 0.5); };
    if (o.worn) {   // one leaf hangs from its top hinge, the other lies in pieces
      N.shape(c, [[-11, -58], [-3, -52], [-1, -14], [-11, -22]], N.mix(p.toneL, p.ink, 0.5), r, 0.9, 0.08); c.fillStyle = p.ink; N.wedge(c, -11, -40, -2, -36, 0.9);
      for (let i = 0; i < 4; i++) block(c, 2 + i * 4.5, -3 - (i % 2) * 2, 12, 3, r, N.mix(p.toneL, p.ink, 0.5));
    } else {        // both leaves hung and shut, ochre studs on the planks
      leaf(-11, -0.4, 0); leaf(0.4, 11, 0);
      c.fillStyle = p.ochre; for (let i = 0; i < 3; i++) for (const x of [-9, -2, 2, 9]) c.fillRect(x - 0.6, -14 - i * 14, 1.2, 1.2);
    }
  },
  windmill(c, r, t, o) {              // a mill: a stone body and four arms; without its sail they are bare and one is snapped
    const p = P();
    mass(c, [[-16, 0], [-10, -62], [10, -62], [16, 0]], r, 2.4);
    spire(c, 0, -62, 14, -80, r, false);
    c.fillStyle = p.ink; N.line(c, [[0, -64], [-34, -88]], 2.2, r, { uni: true, wob: 0.05 }); N.line(c, [[0, -64], [28, -92]], 2.2, r, { uni: true, wob: 0.05 });
    N.line(c, [[0, -64], [o.worn ? 14 : 30, o.worn ? -52 : -40]], 2.2, r, { uni: true, wob: 0.05 }); N.line(c, [[0, -64], [-12, -48]], 2.2, r, { uni: true, wob: 0.05 });
    if (!o.worn) for (const [x1, y1, x2, y2] of [[-30, -85, -14, -75], [22, -89, 8, -78], [27, -43, 14, -52], [-10, -50, -2, -57]]) {   // cloth stretched on a lattice
      const sail = [[x1, y1], [x2, y2], [x2 + (x2 > x1 ? 2 : -2), y2 + 6], [x1 + (x2 > x1 ? 2 : -2), y1 + 7]]; N.shape(c, sail, p.paper, r, 0.7, 0.05); c.fillStyle = p.ink; N.line(c, [[(x1 + x2) / 2, (y1 + y2) / 2 + 1], [(x1 + x2) / 2 + 2, (y1 + y2) / 2 + 7]], 0.6, r, { uni: true, wob: 0.02 });
    }
    else N.wedge(c, 14, -52, 22, -44, 1.6);
    window_(c, 0, -34, 4, 9, r, false);
  },
  stones(c, r, t, o) {                // a ring of standing stones: three have fallen until it is mended
    for (let i = 0; i < 7; i++) {
      const a = i / 7 * 6.283, x = Math.cos(a) * 30, y = Math.sin(a) * 11 - 12, h = 22 + N.h(i * 3) * 14;
      if (o.worn && (i === 5 || i === 1 || i === 3)) { mass(c, [[x - 12, y], [x - 12, y - 6], [x + 6, y - 8], [x + 8, y - 1]], r, 3); continue; }
      mass(c, [[x - 4, y], [x - 5, y - h * 0.7], [x - 1, y - h], [x + 4, y - h * 0.8], [x + 5, y]], r, 3);
    }
  },
  well(c, r, t, o) {                  // a well with a crossbeam and a rope that ends in nothing until its bucket is back
    const p = P(); N.shape(c, N.ngon(0, -8, 13, 6, 10, r, 0.05), stoneCol(r), r, 0.8, 0.1); N.shape(c, N.ngon(0, -12, 9.5, 3.8, 10, r, 0.05), p.ink, r, 0.5, 0.05);
    block(c, -12, -16, 24, 8, r, stoneCol(r));
    c.fillStyle = p.ink; N.line(c, [[-11, -14], [-11, -46]], 2.4, r, { uni: true, wob: 0.04 }); N.line(c, [[11, -14], [11, -46]], 2.4, r, { uni: true, wob: 0.04 }); N.line(c, [[-14, -46], [14, -46]], 2.4, r, { uni: true, wob: 0.04 });
    N.line(c, [[0, -46], [0.8, o.worn ? -26 : -24]], 0.8, r, { uni: true, wob: 0.03 });
    if (!o.worn) { const b = [[-3.6, -24], [4.8, -24.4], [4, -17], [-2.8, -16.6]]; N.shape(c, b, N.mix(p.toneL, p.ink, 0.4), r, 0.8, 0.06); c.fillStyle = p.ink; c.fillRect(-3.4, -21.6, 8, 0.9); c.fillStyle = p.paper; N.wedge(c, -3, -23.4, 4, -23.6, 0.4); }
  },
  statue(c, r, t, o) {                // the queen's statue on its plinth: headless until mended, the head lying at its foot, a pale face looking up at the moon
    const p = P(), face = N.mix(p.toneL, p.paper, 0.4);
    c.fillStyle = p.ink; for (let i = 0; i < 8; i++) N.wedge(c, -24 + i * 6, 0.4, -12 + i * 6, 10 + (i % 3) * 2, 2);
    mass(c, [[-20, 0], [-20, -13], [20, -13], [20, 0]], r, 3);                                                         // the plinth
    mass(c, [[-12, -13], [-9, -46], [-5, -58], [5, -58], [9, -46], [12, -13]], r, 2.6);                                 // the robe
    c.fillStyle = p.toneL; N.wedge(c, -3, -56, -4, -16, 0.6); N.wedge(c, 4, -54, 6, -18, 0.5);
    const head = (cx, cy, k, lying) => {
      N.shape(c, N.ngon(cx, cy - 8.5 * k, 7.6 * k, 9 * k, 14, r, 0.04), face, r, 0.9, 0.05);
      N.shape(c, [[cx - 3 * k, cy + 0.5], [cx - 3.5 * k, cy - 3 * k], [cx + 3.5 * k, cy - 3 * k], [cx + 3 * k, cy + 0.5]], face, r, 0.8, 0.05);
      for (let i = 0; i < 5; i++) { const x = cx - 8 * k + i * 4 * k; N.shape(c, [[x, cy - 15 * k - (i % 2)], [x + 1.6 * k, cy - 21 * k - (i % 2) * 3 * k], [x + 4 * k, cy - 15 * k]], face, r, 0.8, 0.1); }   // the crown
      c.fillStyle = p.ink; N.poly(c, [[cx - 6 * k, cy - 9 * k], [cx - 3.5 * k, cy - 10.5 * k], [cx - 1 * k, cy - 9 * k], [cx - 3.5 * k, cy - 7 * k]], r, 0.05); c.fill(); N.poly(c, [[cx + 1.5 * k, cy - 9 * k], [cx + 4 * k, cy - 10.5 * k], [cx + 6.5 * k, cy - 9 * k], [cx + 4 * k, cy - 7 * k]], r, 0.05); c.fill();
      N.wedge(c, cx, cy - 6 * k, cx + 0.4, cy - 2 * k, 0.9 * k); c.fillStyle = p.paper; N.wedge(c, cx - 8 * k, cy - 2 * k, cx - 8.4 * k, cy - 12 * k, 0.6 * k);
    };
    if (o.worn) {
      c.fillStyle = p.ink; N.poly(c, [[-6, -58], [-2, -61], [1, -57], [5, -60], [6, -57]], r, 0.1); c.fill();            // the neck, snapped
      N.shape(c, [[-38, -1], [-39, -7], [-33, -12], [-24, -12], [-19, -6], [-21, 1]], face, r, 0.9, 0.12);                  // the head, on its back at the foot
      c.fillStyle = p.ink; N.poly(c, [[-35, -8], [-32, -9.5], [-29, -8], [-32, -6]], r, 0.05); c.fill(); N.poly(c, [[-27, -8], [-24, -9.5], [-22, -8], [-24, -6]], r, 0.05); c.fill();
      c.fillStyle = p.verd; for (let i = 0; i < 6; i++) N.wedge(c, 22 + r() * 6, -1 - r() * 4, 24 + r() * 14, -4 - r() * 10, 0.8);
    } else {
      head(0, -57, 1, false);
    }
  },
  lamp(c, r, t, o) {                  // a lantern post along the road: its one flame is the only warm point for a hundred paces (dark until the land is nearly mended)
    const p = P();
    c.fillStyle = p.ink; N.line(c, [[0, 0], [0.4, -40]], 2.4, r, { uni: true, wob: 0.03 }); N.line(c, [[0.4, -40], [7, -44], [8, -40]], 1.4, r, { uni: true, wob: 0.03 });
    N.wedge(c, -4, 0.4, 4, 0.4, 2.6);
    const box = [[4, -40], [12, -40], [11, -31], [5, -31]];
    if (o.lit) { N.shape(c, box, p.paper, r, 0.8, 0.05); N.pig(c, box, p.ochre, r, 0.85, 0.2, 0.2); }
    else N.shape(c, box, N.mix(p.toneD, p.ink, 0.6), r, 0.8, 0.05);
    c.fillStyle = p.ink; N.wedge(c, 3, -40.5, 13, -40.5, 1.8); N.wedge(c, 8, -29, 8.4, -31, 0.8);
  },
  cart(c, r) {                        // a handcart left tipped on its shafts, empty
    const p = P();
    c.fillStyle = p.ink; N.line(c, [[-22, -9], [-34, 2]], 1.8, r, { uni: true, wob: 0.04 }); N.line(c, [[-18, -4], [-31, 3]], 1.8, r, { uni: true, wob: 0.04 });
    N.shape(c, [[-22, -20], [10, -17], [12, -6], [-20, -4]], N.mix(p.toneL, p.ink, 0.45), r, 0.9, 0.1);
    c.fillStyle = p.paper; N.wedge(c, -21, -19.5, 9, -16.6, 0.7); c.fillStyle = p.ink; for (let i = 0; i < 4; i++) N.wedge(c, -14 + i * 7, -17, -14 + i * 7, -5, 0.9);
    N.shape(c, N.ngon(2, -7, 8.5, 8.5, 12, r, 0.04), p.ink, r, 0.6, 0.05); N.shape(c, N.ngon(2, -7, 6.4, 6.4, 12, r, 0.04), p.toneL, r, 0.6, 0.05);
    c.fillStyle = p.ink; for (let i = 0; i < 4; i++) { const a = i * 0.785; N.line(c, [[2 - Math.cos(a) * 6.4, -7 - Math.sin(a) * 6.4], [2 + Math.cos(a) * 6.4, -7 + Math.sin(a) * 6.4]], 0.9, r, { uni: true, wob: 0.02 }); }
  },
  bench(c, r) {                       // a bench with a skeleton asleep on it, hat over its face
    const p = P();
    c.fillStyle = p.ink; for (const x of [-18, 16]) N.line(c, [[x, 0], [x, -9]], 2.2, r, { uni: true, wob: 0.03 }); N.wedge(c, -22, 0.4, 20, 0.5, 1.8);
    N.shape(c, [[-22, -9], [22, -10], [22, -6], [-22, -5]], N.mix(p.toneL, p.ink, 0.35), r, 0.9, 0.1); c.fillStyle = p.paper; N.wedge(c, -21, -9.3, 21, -10, 0.6);
    // the sleeper: ribs and a long thigh bone under a coat, a skull tipped back
    N.shape(c, [[-14, -10], [-14, -17], [8, -17], [14, -11], [14, -10]], p.woad, r, 0.8, 0.1);
    c.fillStyle = p.paper; for (let i = 0; i < 4; i++) N.wedge(c, -9 + i * 3.6, -16, -8 + i * 3.6, -11.5, 0.8);
    N.line(c, [[14, -11], [24, -12], [25, -7]], 1.6, r, { uni: true, wob: 0.03 }); N.shape(c, N.ngon(-18, -15, 4.2, 4, 8, r, 0.08), p.paper, r, 0.8, 0.1);
    N.shape(c, [[-24, -16], [-12, -19], [-11, -17], [-24, -14]], p.ink, r, 0.7, 0.05); N.shape(c, [[-21, -19], [-16, -22.5], [-13, -18.5]], p.ink, r, 0.7, 0.05);
    N.wedge(c, -22, -9, -22.2, 0, 1.2);
  },
  sign(c, r, text) {                  // a signpost with the next hamlet's name
    const p = P(), w = Math.max(24, (text || '').length * 3.4 + 10);
    c.fillStyle = p.ink; N.line(c, [[0, 0], [0.3, -34]], 2.6, r, { uni: true, wob: 0.03 }); N.wedge(c, -4, 0.4, 5, 0.4, 2.4);
    N.shape(c, [[-3, -33], [w, -34], [w + 5, -28.5], [w, -23], [-3, -23.5]], p.paper, r, 0.9, 0.08);
    c.fillStyle = p.ink; c.font = '7px "Pirata One", serif'; c.textAlign = 'left'; c.fillText(text || '', 1, -26);
    N.shape(c, [[-8, -20], [-2, -21], [-2, -14], [-8, -15]], N.mix(p.toneL, p.ink, 0.3), r, 0.8, 0.05);
  },
  hole(c, r, t, o) {                  // a hole with a shovel stuck beside it: nobody is in it, nobody is nearby (filled in and the shovel stood up once the land is scraped clean)
    const p = P();
    if (o.filled) {
      N.shape(c, N.ngon(0, -3, 12, 4.6, 12, r, 0.08), N.mix(p.toneL, p.tone, 0.45), r, 0.7, 0.1); c.fillStyle = p.ink; for (let i = 0; i < 5; i++) N.wedge(c, -8 + i * 4, -1, -7 + i * 4, 2.4, 0.8);
      c.fillStyle = p.paper; N.wedge(c, -9, -5.4, 6, -5.8, 0.5);
      c.fillStyle = p.ink; N.line(c, [[14, 1], [14.2, -28]], 1.8, r, { uni: true, wob: 0.02 }); N.line(c, [[10.8, -28], [17.4, -28.4]], 1.6, r, { uni: true, wob: 0.02 });
      N.shape(c, [[11, 2.5], [17, 2.5], [16.4, -5], [11.6, -5]], N.mix(p.toneL, p.paper, 0.4), r, 0.8, 0.05);
      return;
    }
    N.shape(c, N.ngon(0, -4, 13, 5.5, 12, r, 0.07), p.ink, r, 0.7, 0.1); c.fillStyle = p.toneD; N.wedge(c, -9, -6.5, 8, -6.2, 1.3);
    N.shape(c, [[10, -2], [22, -3], [26, 1], [14, 2]], p.toneL, r, 0.8, 0.12); c.fillStyle = p.ink; for (let i = 0; i < 4; i++) N.wedge(c, 12 + i * 3.4, 1, 14 + i * 3.4, 3.4, 0.9);
    c.fillStyle = p.ink; N.line(c, [[-17, 2], [-17.6, -26]], 1.8, r, { uni: true, wob: 0.03 }); N.line(c, [[-20.5, -26], [-14, -26.5]], 1.6, r, { uni: true, wob: 0.03 });
    N.shape(c, [[-20, 3.5], [-14, 3.5], [-15, -5], [-19, -5]], N.mix(p.toneL, p.paper, 0.4), r, 0.8, 0.05);
  },
  dummies(c, r, t, o) {               // a training ground: straw dummies on posts (knocked down until they are replaced) and a rack of long handles
    const p = P();
    for (let i = 0; i < 3; i++) {
      const x = -34 + i * 34;
      c.save(); if (o.worn) { c.translate(x, -2); c.rotate([1.45, -1.3, 1.2][i]); c.translate(-x, 2); }
      c.fillStyle = p.ink; N.line(c, [[x, 0], [x, -30]], 2.6, r, { uni: true, wob: 0.04 }); N.line(c, [[x - 9, -22], [x + 9, -22]], 2, r, { uni: true, wob: 0.04 });
      N.shape(c, N.ngon(x, -33, 4.4, 4.8, 8, r, 0.12), N.mix(p.toneL, p.ochre, 0.3), r, 0.8, 0.1);
      N.shape(c, [[x - 5, -22], [x + 5, -22], [x + 4, -12], [x - 4, -12]], N.mix(p.toneL, p.ochre, 0.3), r, 0.8, 0.1);
      c.fillStyle = p.ink; N.wedge(c, x, 0.4, x + 12, 6, 1.6);
      c.restore();
    }
    c.fillStyle = p.ink; N.line(c, [[44, 0], [44, -18]], 2, r, { uni: true, wob: 0.04 }); N.line(c, [[60, 0], [60, -18]], 2, r, { uni: true, wob: 0.04 });
    for (let i = 0; i < 4; i++) N.line(c, [[42, -4 - i * 3.5], [62, -6 - i * 3.5]], 1.2, r, { uni: true, wob: 0.03 });
  },
  boat(c, r, t, o) {                  // a flat boat pulled up at the bank, one oar; before it is back, a mooring post, a rope in the mud and the oar
    const p = P();
    if (o.worn) {
      c.fillStyle = p.ink; N.line(c, [[0, 0], [0.3, -16]], 3, r, { uni: true, wob: 0.03 }); N.wedge(c, -5, 0.5, 7, 0.6, 2.6); c.fillStyle = p.paper; N.wedge(c, -0.6, -15, 0.6, -15.4, 0.8);
      c.fillStyle = p.ink; N.line(c, [[0.3, -13], [8, -8], [18, -3], [30, 0]], 0.9, r, { uni: true, wob: 0.06 });
      N.line(c, [[-26, -3], [-8, 3]], 1.4, r, { uni: true, wob: 0.03 }); N.wedge(c, -34, -5, -26, -3, 3);
      for (let i = 0; i < 3; i++) block(c, 12 + i * 7, -2 + (i % 2), 6, 2.6, r, stoneCol(r));
      return;
    }
    N.shape(c, [[-22, -7], [20, -9], [28, -13], [18, 0], [-18, 1]], N.mix(p.toneL, p.ink, 0.45), r, 0.9, 0.15);
    c.fillStyle = p.ink; for (let i = 0; i < 5; i++) N.wedge(c, -16 + i * 8, -6, -16 + i * 8, 0, 0.9);
    c.fillStyle = p.paper; N.wedge(c, -20, -6.4, 16, -8.2, 0.7);
    N.line(c, [[-6, -8], [14, -30]], 1.4, r, { uni: true, wob: 0.03 }); N.wedge(c, 14, -30, 18, -35, 3);
  },
  bridge(c, r) {                      // a plank crossing: grey planks and two rails
    const p = P();
    for (let i = 0; i < 9; i++) block(c, -30 + i * 7, -3 - (i % 2) * 0.4, 6.4, 8, r, stoneCol(r));
    c.fillStyle = p.ink; N.line(c, [[-32, -12], [32, -12]], 1.6, r, { uni: true, wob: 0.05 }); for (const x of [-32, -10, 12, 32]) N.line(c, [[x, 4], [x, -12]], 1.8, r, { uni: true, wob: 0.03 });
  },
  lotus(c, r, t, o) {                 // a crystal lotus on the water: faceted petals, woad and bone; dry, a cracked patch and bent stalks
    const p = P();
    if (o.worn) {
      N.shape(c, N.ngon(0, -2, 13, 5, 9, r, 0.12), N.mix(p.toneL, p.tone, 0.5), r, 0.8, 0.1); c.fillStyle = p.ink;
      for (let i = 0; i < 5; i++) { const x = -9 + i * 4.6; N.line(c, [[x, -1], [x + (r() - 0.5) * 5, -7 - r() * 4], [x + 3 + r() * 4, -9 - r() * 3]], 0.9, r, { uni: true, wob: 0.04 }); }
      N.wedge(c, -9, -2, 0, 1, 0.5); N.wedge(c, 0, 1, 6, -3, 0.5); N.wedge(c, 1, 1, 3, 3.6, 0.4);
      return;
    }
    for (let i = 0; i < 7; i++) {
      const a = -1.2 + i * 0.4, l = 9 + (i % 3) * 3, pts = [[0, 0], [Math.cos(a - 0.22) * l * 0.6, Math.sin(a - 0.22) * l * 0.6 - 4], [Math.cos(a) * l, Math.sin(a) * l - 5], [Math.cos(a + 0.22) * l * 0.6, Math.sin(a + 0.22) * l * 0.6 - 4]];
      N.shape(c, pts, p.paper, r, 0.7, 0.05); N.pig(c, pts, p.woad, r, 0.8, 0.3, 0.2);
    }
    c.fillStyle = p.ink; N.wedge(c, -9, 1, 11, 1.4, 1);
  },
};
const ROADSIDE = { lamp: 1, cart: 1, bench: 1, sign: 1, hole: 1 };      // small things by the road, drawn at their own size
/* A landmark or roadside thing in the state the land is in: `o` = { worn, moss, lit, filled }. No `o` is the landmark mended, as a notice draws it. */
export function feature(ctx, kind, x, y, text, flip, o) {
  o = o || {};
  const key = 'feat_' + kind + (text || '') + (o.worn ? 'w' : '') + (o.moss ? 'm' : '') + (o.lit ? 'l' : '') + (o.filled ? 'f' : '');
  const spr = sp(ctx, key, 160, 150, 80, 120, (c) => {
    const r = N.rng(kind.length * 31 + kind.charCodeAt(0)); if (kind !== 'sign') footShadow(c, -22, 28, r);
    FEATURES[kind](c, r, text, o);
    if (o.moss) mossOver(c, -40, -100, 40, -3, 40);
  });
  N.blit(ctx, spr, x, y, ROADSIDE[kind] ? 1 : kind === 'boat' || kind === 'bridge' || kind === 'lotus' ? 1.15 : 1.3, flip && kind !== 'sign');
}
/* Moss: verdigris patches that land only on what is already drawn on the sprite (source-atop), more of them low down. */
export function mossOver(c, x0, y0, x1, y1, n) {
  const p = P(), r = N.rng(77 + n);
  c.save(); c.globalCompositeOperation = 'source-atop';
  for (let i = 0; i < n; i++) {
    const u = r(), x = x0 + r() * (x1 - x0), y = y1 - (u * u * u) * (y1 - y0), rad = 0.7 + r() * 1.3;
    N.fill(c, N.ngon(x, y, rad * 1.4, rad, 6, r, 0.3), p.verd, r, 0.3, 0);
    if (r() < 0.4) { c.fillStyle = p.ink; N.wedge(c, x - rad, y + rad * 0.6, x + rad * 1.2, y + rad * 0.9, 0.35); }
  }
  c.restore();
}

/* ---------------------------------------------------------------- the layout */
/* What the signposts call the hamlets, in the order of the altars. */
const OWN = ['boat', 'tower', 'gate', 'lotus', 'dummies', 'windmill', 'stones', 'well', 'statue'];   // by hamlet, in the order of the altars

/* Everything fixed that stands on the ground: [{ kind, x, y, ... }], from the places the game knows. */
export function build(altars, markets, castle_, church_) {
  const list = [], ponds = [], paths = [], hamlets = [];
  const wob = (a, b, seed) => {                 // a path from a to b with a hand's drift
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(2, Math.round(L / 220)), nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L, pts = [];
    for (let i = 0; i <= n; i++) { const u = i / n, d = i === 0 || i === n ? 0 : (N.h2(seed, i, 7) - 0.5) * 26; pts.push([a[0] + (b[0] - a[0]) * u + nx * d, a[1] + (b[1] - a[1]) * u + ny * d]); }
    return { pts, w: 9 };
  };
  altars.forEach((a, i) => {
    hamlets.push({ x: a.x, y: a.y, pal: 'daedcbabc'[i] });   // each hamlet its own softly different tone of the night
    list.push({ kind: 'altar', x: a.x, y: a.y });
    list.push({ kind: 'stall', x: markets[i].x, y: markets[i].y, seed: i });
    list.push({ kind: 'yew', x: a.x + 118 + N.h(i) * 30, y: a.y - 90, seed: i, scale: 1.2 + N.h(i + 9) * 0.5 });
    for (let g = 0; g < 6; g++) { const an = N.h2(i, g, 3) * 6.283, d = 70 + N.h2(i, g, 4) * 90; list.push({ kind: 'grave', x: a.x + Math.cos(an) * d * 1.3, y: a.y + Math.sin(an) * d * 0.9, seed: g + i }); }
    const own = OWN[i], fx = a.x - 110, fy = a.y + (i === 4 ? 85 : -72);
    if (own === 'boat') { ponds.push({ x: a.x, y: a.y + 92, rx: 190, ry: 15 }); list.push({ kind: 'boat', x: a.x + 62, y: a.y + 86, lm: i }, { kind: 'bridge', x: a.x - 70, y: a.y + 98 }); }
    else if (own === 'lotus') { ponds.push({ x: a.x + 150, y: a.y + 40, rx: 46, ry: 17 }, { x: a.x + 100, y: a.y + 105, rx: 36, ry: 14 }); for (let l = 0; l < 6; l++) list.push({ kind: 'lotus', x: a.x + 120 + (l % 3) * 28 + (l > 2 ? -34 : 0), y: a.y + 45 + (l > 2 ? 62 : 0) + (l % 2) * 5, lm: i }); }
    else list.push({ kind: own, x: fx, y: fy, lm: i });
  });
  // roads along the rows and the columns of altars
  for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) {
    paths.push(wob([altars[r * 3 + c].x, altars[r * 3 + c].y], [altars[r * 3 + c + 1].x, altars[r * 3 + c + 1].y], r * 5 + c));
    paths.push(wob([altars[c * 3 + r].x, altars[c * 3 + r].y], [altars[(c + 1) * 3 + r].x, altars[(c + 1) * 3 + r].y], 40 + r * 5 + c));
  }
  // by the roads: a small odd thing every 400 to 560 units (a walk of four to six seconds), on a side chosen by the position, and a sign near each end
  const roadside = (pts, from, to) => {
    const kinds = ['lamp', 'cart', 'bench', 'hole', 'lamp', 'bench', 'cart', 'hole'];
    let run = 0, next = 330, n = 0, total = 0; for (let k = 1; k < pts.length; k++) total += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1], b = pts[k], L = Math.hypot(b[0] - a[0], b[1] - a[1]), nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
      while (next < run + L) {
        const u = (next - run) / L, side = N.h2(Math.round(a[0] + u * (b[0] - a[0])), Math.round(a[1] + u * (b[1] - a[1])), 17) < 0.5 ? -1 : 1, off = side * (16 + N.h2(n, k, 3) * 8);
        const px = a[0] + (b[0] - a[0]) * u + nx * off, py = a[1] + (b[1] - a[1]) * u + ny * off, flip = side < 0;
        if (next < 340 || next > total - 340) list.push({ kind: 'sign', x: px, y: py, text: SIGN(HAMLET_NAMES[next < 340 ? to : from]) });
        else list.push({ kind: kinds[(n * 3 + from + to) % kinds.length], x: px, y: py, flip });
        n++; next += 400 + N.h2(n, from + to, 5) * 160;
        if (next > total - 340 && next < total - 330) next = total - 330;
      }
      run += L;
    }
  };
  for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) {
    const k = (r * 2 + c) * 2; roadside(paths[k].pts, r * 3 + c, r * 3 + c + 1); roadside(paths[k + 1].pts, c * 3 + r, (c + 1) * 3 + r);
  }
  altars.forEach((a, i) => paths.push({ pts: [[a.x, a.y], [markets[i].x, markets[i].y]], w: 5 }));
  paths.push({ pts: [[5000, 5000], [castle_.x, castle_.y + 6]], w: 7 }, { pts: [[5000, 5000], [church_.x, church_.y + 4]], w: 7 });
  list.push({ kind: 'castle', x: castle_.x, y: castle_.y }, { kind: 'church', x: church_.x, y: church_.y });
  return { list, ponds, paths, hamlets, land: buildLand(altars, markets, paths.slice(0, 12)) };
}
