// Checks the client's module boundaries (docs/ARCHITECTURE.md): a feature imports another feature only through its index.ts,
// and the shared layers never import a feature at all (main.ts, which installs them, is the one place that may; the
// developer tools in devtools/ may use a feature's index.ts too). Also flags source files past MAX_LINES, a sign that
// a file holds more than one component, and anything the rules in target-rules.mjs find (wire format outside net/,
// models touching presentation, feature styles reaching outside their markup, import cycles). Exits non-zero on any
// finding, on a stylesheet url() that names no file, and on a module other than main.ts making the settings store or
// the key bindings.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { targetRules } from './target-rules.mjs';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'src'), WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const MAX_LINES = 250;

const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.(ts|js)$/.test(f) ? [p] : []; });
const parts = (file) => relative(SRC, file).split(sep);
/** The feature a file belongs to, or null for the shared layers. */
const featureOf = (file) => { const p = parts(file); return p[0] === 'features' ? p[1] : null; };
/** Whether a file is a feature's public face, features/<name>/index. */
const isIndex = (file) => { const p = parts(file); return p.length === 3 && /^index\.(ts|js)$/.test(p[2]); };

const problems = [];
for (const file of walk(SRC)) {
  const src = readFileSync(file, 'utf8'), rel = relative(SRC, file), mine = featureOf(file);
  for (const m of src.matchAll(/(?:import|export)\s[^'";]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|^\s*import\s*['"](\.{1,2}\/[^'"]+)['"]/gm)) {
    const spec = m[1] ?? m[2], target = resolve(dirname(file), spec), theirs = featureOf(target);
    if (!theirs || theirs === mine || rel === 'main.ts' || ((mine || rel.startsWith(`devtools${sep}`)) && isIndex(target))) continue;
    problems.push(mine ? `${rel}: feature "${mine}" imports feature "${theirs}" from inside it (${spec}); import its index.ts, or use an event or a command` : `${rel}: shared code imports feature "${theirs}" (${spec})`);
  }
  // One settings store and one set of key bindings, made by main.ts and handed out: no module keeps its own.
  if (rel !== 'main.ts' && !rel.endsWith('.test.ts') && /\bnew (PrefStore|Bindings)\(/.test(src)) problems.push(`${rel}: makes its own PrefStore or Bindings; main.ts makes the one of each and hands it out`);
  const lines = src.split('\n').length;
  if (lines > MAX_LINES) problems.push(`${rel}: ${lines} lines (over ${MAX_LINES}); split it by component`);
}

// Every url() in a stylesheet names a file that is there, so a sheet and its art can't move apart unnoticed.
const sheets = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? sheets(p) : f.endsWith('.css') ? [p] : []; });
for (const file of sheets(SRC)) {
  for (const m of readFileSync(file, 'utf8').matchAll(/url\(\s*['"]?([^'")]+)/g)) {
    if (!/^(data:|https?:|#)/.test(m[1]) && !existsSync(resolve(dirname(file), m[1]))) problems.push(`${relative(WEB, file)}: url(${m[1]}) names no file`);
  }
}

const target = targetRules(SRC, WEB);
target.names.forEach((name, i) => { for (const line of target.rules[i]) problems.push(`${name}: ${line}`); });

if (problems.length) {
  console.log(problems.join('\n'));
  console.log(`\n${problems.length} boundary problem(s)`);
  process.exit(1);
}
console.log(`boundaries: every feature stands alone, every file is under ${MAX_LINES} lines, and the ${target.names.length} rules in target-rules.mjs find nothing`);
