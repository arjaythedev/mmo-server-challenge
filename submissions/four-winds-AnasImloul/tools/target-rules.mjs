// The client's module boundaries beyond feature imports (docs/ARCHITECTURE.md, "Module boundaries"). Each rule returns
// its findings; tools/boundaries.mjs fails on any of them.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

const walk = (d, ext) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p, ext) : ext.test(f) ? [p] : []; });

/** Every relative import of a file, type-only and dynamic ones included, resolved to the source file. */
function importsOf(file, src) {
  const out = [];
  for (const m of src.matchAll(/(?:import|export)\s[^'";]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)|^\s*import\s*['"](\.{1,2}\/[^'"]+)['"]/gm)) {
    const spec = m[1] ?? m[2] ?? m[3], to = resolve(dirname(file), spec);
    out.push({ spec, to: [to.replace(/\.js$/, '.ts'), to].find((p) => existsSync(p)) ?? to });
  }
  return out;
}

const PRESENTATION = /\b(document|window|HTMLElement|HTMLCanvasElement|CanvasRenderingContext2D|requestAnimationFrame|notify\.(toast|banner)|effects\.emit)\b/;

/** Finds cycles in the import graph (Tarjan): every strongly connected group of more than one file, or a file importing itself. */
function cycles(graph) {
  let index = 0;
  const idx = new Map(), low = new Map(), stack = [], on = new Set(), out = [];
  const visit = (v) => {
    idx.set(v, index); low.set(v, index++); stack.push(v); on.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!graph.has(w)) continue;
      if (!idx.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))); } else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) !== idx.get(v)) return;
    const group = [];
    let w;
    do { w = stack.pop(); on.delete(w); group.push(w); } while (w !== v);
    if (group.length > 1 || graph.get(v).has(v)) out.push(group);
  };
  for (const v of graph.keys()) if (!idx.has(v)) visit(v);
  return out;
}

/** The ids and classes written in markup: an .html file, or the template strings of a .ts file. */
function namesIn(text, names) {
  for (const m of text.matchAll(/\sid="([^"]+)"/g)) if (!m[1].includes('${')) names.add(`#${m[1]}`);
  for (const m of text.matchAll(/\sclass="([^"]+)"/g)) for (const c of m[1].split(/\s+/)) { const name = c.split('${')[0]; if (name && !name.includes('}')) names.add(`.${name}`); }
  for (const m of text.matchAll(/\.className\s*=\s*'([^']+)'/g)) for (const c of m[1].split(/\s+/)) if (c) names.add(`.${c}`);
}

/** What markup a feature owns: the ids and classes in its .html files and in the markup its code writes. */
function ownMarkup(dir) {
  const names = new Set();
  for (const f of walk(dir, /\.(html|ts)$/)) namesIn(readFileSync(f, 'utf8'), names);
  return names;
}

/** A selector list split at its top-level commas (not those inside :is(...) and the like). */
const selectors = (list) => {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(') depth++;
    else if (list[i] === ')') depth--;
    else if (list[i] === ',' && !depth) { out.push(list.slice(start, i)); start = i + 1; }
  }
  return [...out, list.slice(start)].map((s) => s.trim()).filter(Boolean);
};

/** Selectors in a stylesheet that don't start (after any body state class) with the feature's own markup. */
function unscoped(css, own) {
  const bad = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@[^{;]+\{/g, '').matchAll(/([^{}]+)\{/g)) {
    for (const sel of selectors(m[1])) {
      if (/^(from|to|\d+%)$/.test(sel)) continue;
      const head = sel.replace(/^body[.:]\S*\s+/, '').replace(/^[a-z]+(?=[.#])/, '').match(/^[#.][\w-]+/)?.[0];
      if (!head || !own.has(head)) bad.push(sel);
    }
  }
  return bad;
}

export function targetRules(SRC, WEB) {
  const files = walk(SRC, /\.(ts|js)$/), area = (f) => relative(SRC, f).split(sep);
  const featureOf = (f) => { const p = area(f); return p[0] === 'features' ? p[1] : null; };
  const rules = [[], [], [], [], [], []], graph = new Map();

  for (const file of files) {
    const src = readFileSync(file, 'utf8'), rel = relative(SRC, file), [top] = area(file), mine = featureOf(file), imports = importsOf(file, src);
    graph.set(file, new Set(imports.map((i) => i.to)));
    if (top !== 'net' && !rel.endsWith('.test.ts')) {
      // The codec's Reader and Writer are reachable only by importing net/codec (net/index.ts doesn't export them).
      const wire = imports.filter((i) => /\/net\/(codec|ids|flags)\.(ts|js)$/.test(i.to)).map((i) => `imports ${i.spec}`);
      for (const m of src.matchAll(/\bnet\.(frame|receive|send|seq|on)\(|\.onReject\(\s*[^'"\s)]/g)) wire.push(m[0].trim());
      if (wire.length) rules[0].push(`${rel}: ${wire.length} (${[...new Set(wire)].slice(0, 6).join(', ')})`);
    }
    for (const i of imports) {
      const theirs = featureOf(i.to);
      if (!theirs || theirs === mine) continue;
      const index = area(i.to).length === 3 && basename(i.to).replace(/\.(ts|js)$/, '') === 'index';
      if (mine && !index) rules[1].push(`${rel}: ${i.spec}`);
      if (!mine && rel !== 'main.ts' && !(top === 'devtools' && index)) rules[5].push(`${rel}: ${i.spec}`);
    }
    const model = mine && /^model(\.ts|$)/.test(area(file)[2] ?? '');
    if (model) {
      const bad = imports.filter((i) => /\/(render|ui|audio)\/|\/core\/dom\.(ts|js)$/.test(i.to)).map((i) => i.spec);
      const named = src.match(PRESENTATION)?.[0];
      if (bad.length || named) rules[2].push(`${rel}: ${[...bad, ...(named ? [named] : [])].join(', ')}`);
    }
  }
  for (const group of cycles(graph)) rules[4].push(group.map((f) => relative(SRC, f)).join(' -> '));

  const featuresDir = join(SRC, 'features'), features = readdirSync(featuresDir).filter((f) => statSync(join(featuresDir, f)).isDirectory());
  for (const f of features) {
    const own = ownMarkup(join(featuresDir, f));
    // The HUD's frame (#vitals, #hotbar, #mapbox...) is still the page shell in web/index.html.
    if (f === 'hud' && existsSync(join(WEB, 'index.html'))) namesIn(readFileSync(join(WEB, 'index.html'), 'utf8'), own);
    for (const css of walk(join(featuresDir, f), /\.css$/)) for (const sel of unscoped(readFileSync(css, 'utf8'), own)) rules[3].push(`${relative(SRC, css)}: ${sel}`);
  }
  const models = features.filter((f) => existsSync(join(featuresDir, f, 'model.ts')) || existsSync(join(featuresDir, f, 'model'))).length;

  const names = [
    'wire format used outside net/ (files)',
    'feature imports past another feature\'s index.ts',
    `model files touching presentation (${models} of ${features.length} features have a model)`,
    'feature stylesheet rules not scoped to the feature',
    'import cycles, type-only imports included',
    'shared code importing a feature',
  ];
  return { names, rules };
}
