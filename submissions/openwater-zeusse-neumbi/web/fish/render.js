// SVG renderer: turns a species definition into the flat-vector SVG
// string served to the browser (see web/fish.js).

import { along, cr, f1, lp, rng, shade } from './geometry.js';
import { GENERIC, SPECIES as S } from './registry.js';

const SIL = '#1d3a52';
let UID = 0;

// ---------------------------------------------------------------- renderer
function finPath(f) {
  return cr([f.b[0], ...f.e, f.b[1]], false, f.k ?? 0.9) + 'Z';
}

function finRays(f) {
  if (f.tips) return f.tips.map(([a, b]) => `M${f1(a[0])} ${f1(a[1])}L${f1(b[0])} ${f1(b[1])}`).join('');
  const n = f.r ?? 0;
  if (!n || !f.e.length) return '';
  const edge = [f.b[0], ...f.e, f.b[1]];
  let d = '';
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const a = lp(f.b[0], f.b[1], t), b = along(edge, t);
    const e = lp(a, b, 0.93);
    d += `M${f1(a[0])} ${f1(a[1])}L${f1(e[0])} ${f1(e[1])}`;
  }
  return d;
}

export function fishSvg(speciesName, opts = {}) {
  const sp = S[speciesName] || GENERIC;
  const sil = opts.silhouette === true;
  const width = opts.width ?? 260;
  const [vw, vh] = sp.vb;
  const height = Math.round(width * vh / vw * 10) / 10;
  const id = 'fs' + (++UID).toString(36) + Math.floor(Math.random() * 1e6).toString(36);
  const R = rng(speciesName || 'x');
  const ctx = { R, id, vw, vh };
  const bodyD = cr(sp.body, true, 1);
  const back = sp.fins.filter((f) => !f.front);
  const front = sp.fins.filter((f) => f.front);

  const head = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vw} ${vh}" width="${width}" height="${height}" role="img" aria-label="${(speciesName || 'fish').replace(/[<&"]/g, '')}">`;

  if (sil) {
    const all = sp.fins.map((f) => `<path d="${finPath(f)}"/>`).join('');
    const st = (sp.struct || []).map((s) => `<path d="${s.d}" fill="none" stroke="${SIL}" stroke-width="${s.w}" stroke-linecap="round"/>`).join('');
    return `${head}<g fill="${SIL}">${all}<path d="${bodyD}"/></g>${st}</svg>`;
  }

  const stops = sp.gradStops || sp.grad.map((_, i) => i / (sp.grad.length - 1));
  let defs = `<linearGradient id="${id}-g" x1="0" y1="0" x2="0" y2="1">${sp.grad.map((c, i) => `<stop offset="${stops[i]}" stop-color="${c}"/>`).join('')}</linearGradient>`;
  defs += `<clipPath id="${id}-c"><path d="${bodyD}"/></clipPath>`;
  defs += `<linearGradient id="${id}-s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".18"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".12"/></linearGradient>`;

  const finsSvg = (list, tag) => list.map((f, i) => {
    const d = finPath(f);
    const edge = f.edgeC || shade(f.c, -0.3);
    let s = `<path d="${d}" fill="${f.c}" stroke="${edge}" stroke-width="${f.edgeC ? 1.6 : 0.8}" stroke-linejoin="round"/>`;
    const rays = finRays(f);
    if (rays) s += `<path d="${rays}" stroke="${shade(f.c, -0.4)}" stroke-width="${f.tips ? 1.1 : 0.6}" stroke-linecap="round" opacity=".7" fill="none"/>`;
    return s;
  }).join('');

  // fin markings, clipped to the union of fins that asked for them
  let finMarks = '';
  if (sp.finMarks) {
    const marked = sp.fins.filter((f) => f.marks);
    const fr = rng((speciesName || 'x') + ':fins');
    if (marked.length) {
      defs += `<clipPath id="${id}-fc">${marked.map((f) => `<path d="${finPath(f)}"/>`).join('')}</clipPath>`;
      finMarks = `<g clip-path="url(#${id}-fc)">${sp.finMarks({ ...ctx, R: fr })}</g>`;
    } else finMarks = sp.finMarks({ ...ctx, R: fr });
  }

  const struct = (sp.struct || []).map((s) => `<path d="${s.d}" fill="none" stroke="${s.c}" stroke-width="${s.w}" stroke-linecap="round"/>`).join('');

  const bodyStroke = shade(sp.grad[0], -0.35);
  const marks = sp.marks ? sp.marks(ctx) : '';
  let lateral = '';
  if (sp.lateral) {
    const L = Array.isArray(sp.lateral) ? { pts: sp.lateral } : sp.lateral;
    lateral = `<path d="${cr(L.pts, false, L.k ?? 1)}" fill="none" stroke="${L.c || '#000'}" stroke-width="${L.w || 0.9}" opacity="${L.op ?? 0.22}"/>`;
  }
  const gill = sp.gill ? `<path d="${cr(sp.gill, false)}" fill="none" stroke="#000" stroke-opacity=".32" stroke-width="1.5" stroke-linecap="round"/><path d="${cr(sp.gill.map(([x, y]) => [x + 1.6, y]), false)}" fill="none" stroke="#fff" stroke-opacity=".18" stroke-width="1"/>` : '';
  const mouth = sp.mouth ? `<path d="${cr(sp.mouth, false)}" fill="none" stroke="${shade(sp.grad[0], -0.55)}" stroke-width="1.5" stroke-linecap="round"/>` : '';
  const eyes = (sp.eyes || [sp.eye]).filter(Boolean).map((e) =>
    `<circle cx="${e.x}" cy="${e.y}" r="${f1(e.r + 1)}" fill="${shade(sp.grad[1], -0.25)}" opacity=".6"/>` +
    `<circle cx="${e.x}" cy="${e.y}" r="${e.r}" fill="${e.iris}"/>` +
    `<circle cx="${f1(e.x - e.r * 0.08)}" cy="${e.y}" r="${f1(e.r * 0.58)}" fill="#0a0c0e"/>` +
    `<circle cx="${f1(e.x - e.r * 0.35)}" cy="${f1(e.y - e.r * 0.35)}" r="${f1(Math.max(0.8, e.r * 0.24))}" fill="#fff" opacity=".9"/>`).join('');
  const over = sp.over ? sp.over(ctx) : '';

  return `${head}<defs>${defs}</defs>` +
    `<g stroke-linejoin="round">${finsSvg(back)}${finMarks}${struct}` +
    `<path d="${bodyD}" fill="url(#${id}-g)"/>` +
    `<g clip-path="url(#${id}-c)">${marks}<rect x="0" y="0" width="${vw}" height="${vh}" fill="url(#${id}-s)"/>${lateral}</g>` +
    `<path d="${bodyD}" fill="none" stroke="${bodyStroke}" stroke-width="1" opacity=".6"/>` +
    `${gill}${mouth}${over}${finsSvg(front)}${eyes}</g></svg>`;
}
