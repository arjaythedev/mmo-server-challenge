// Geometry, fin builders and marking helpers shared by every species.

// ---------------------------------------------------------------- geometry
export const f1 = (n) => Math.round(n * 10) / 10;
export const lerp = (a, b, t) => a + (b - a) * t;
export const lp = (p, q, t) => [lerp(p[0], q[0], t), lerp(p[1], q[1], t)];

// Catmull-Rom spline through points -> cubic bezier path data.
// k = 0 gives straight segments, k = 1 a standard smooth curve.
export function cr(pts, closed, k = 1) {
  const n = pts.length;
  const at = (i) => closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))];
  let d = `M${f1(pts[0][0])} ${f1(pts[0][1])}`;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    if (k === 0) { d += `L${f1(p2[0])} ${f1(p2[1])}`; continue; }
    const c1 = [p1[0] + (p2[0] - p0[0]) * k / 6, p1[1] + (p2[1] - p0[1]) * k / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) * k / 6, p2[1] - (p3[1] - p1[1]) * k / 6];
    d += `C${f1(c1[0])} ${f1(c1[1])} ${f1(c2[0])} ${f1(c2[1])} ${f1(p2[0])} ${f1(p2[1])}`;
  }
  return closed ? d + 'Z' : d;
}

// Point at fraction t of a polyline's length.
export function along(pts, t) {
  const L = [0];
  for (let i = 1; i < pts.length; i++) L.push(L[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const want = L[L.length - 1] * t;
  for (let i = 1; i < pts.length; i++) {
    if (L[i] >= want) {
      const s = (want - L[i - 1]) / ((L[i] - L[i - 1]) || 1);
      return lp(pts[i - 1], pts[i], s);
    }
  }
  return pts[pts.length - 1];
}

export function rng(seedStr) {
  let s = 0;
  for (const ch of seedStr) s = (s * 31 + ch.charCodeAt(0)) | 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shade(hex, amt) { // amt < 0 darker, > 0 lighter
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) =>
    Math.round(amt < 0 ? c * (1 + amt) : c + (255 - c) * amt));
  return '#' + ch.map((c) => c.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------- fin builders
// Soft fin: polygon b0 -> edge... -> b1, with `r` rays fanning base -> edge.
export const fin = (b0, b1, edge, c, o = {}) => ({ b: [b0, b1], e: edge, c, r: 8, k: 0.9, ...o });

// Spiny fin: n spines raked toward the tail, with notched membranes.
// h0/h1 = spine height at front/back; dir -1 = up (dorsal), +1 = down (anal).
export function spiny(b0, b1, h0, h1, n, c, o = {}) {
  const dir = o.dir ?? -1, notch = o.notch ?? 0.55, rake = o.rake ?? 0.3;
  const edge = [], tips = [];
  for (let i = 0; i < n; i++) {
    const tt = (i + 0.3) / n, nt = (i + 0.95) / n;
    const h = lerp(h0, h1, tt), hn = lerp(h0, h1, nt) * notch;
    const bt = lp(b0, b1, tt), bn = lp(b0, b1, nt);
    const tip = [bt[0] + h * rake, bt[1] + dir * h];
    edge.push(tip); tips.push([bt, tip]);
    if (i < n - 1) edge.push([bn[0] + hn * rake * 0.5, bn[1] + dir * hn]);
  }
  return { b: [b0, b1], e: edge, c, k: 0.25, tips, ...o };
}

// Row of small triangular finlets between x0..x1, base at y0..y1.
export function finlets(x0, x1, y0, y1, n, size, c, dir = -1) {
  const out = [];
  const w = (x1 - x0) / n;
  for (let i = 0; i < n; i++) {
    const x = x0 + i * w, y = lerp(y0, y1, i / n), s = size * (1 - i * 0.04);
    out.push({ b: [[x, y], [x + w * 0.9, y + (y1 - y0) / n]], e: [[x + w * 1.05, y + dir * s]], c, k: 0, r: 0, edgeC: shade(c, -0.35) });
  }
  return out;
}

// ---------------------------------------------------------------- marking helpers
export const bar = (x, w, slant, c, op, vh) =>
  `<path d="M${f1(x)} -5L${f1(x + w)} -5L${f1(x + w + slant)} ${vh + 5}L${f1(x + slant)} ${vh + 5}Z" fill="${c}" opacity="${op}"/>`;
export const dot = (x, y, r, c, op = 1) => `<circle cx="${f1(x)}" cy="${f1(y)}" r="${f1(r)}" fill="${c}" opacity="${op}"/>`;
export const line = (pts, c, w, op = 1, k = 1) =>
  `<path d="${cr(pts, false, k)}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" opacity="${op}"/>`;
