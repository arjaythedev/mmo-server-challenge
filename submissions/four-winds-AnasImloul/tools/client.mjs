import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, rmdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'web', 'src'), OUT = join(ROOT, 'web', 'js');

try {
  execFileSync(join(ROOT, 'node_modules', '.bin', 'tsc'), ['-p', join(ROOT, 'web'), ...process.argv.slice(2)], { stdio: 'inherit' });
} catch {
  process.exit(1);
}

const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
let gone = 0;
for (const file of walk(OUT)) {
  const rel = relative(OUT, file), base = rel.replace(/\.js$/, '');
  if (!['.ts', '.js'].some((ext) => existsSync(join(SRC, base + ext)))) { unlinkSync(file); gone++; }
}
const prune = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) prune(p); } if (d !== OUT && !readdirSync(d).length) rmdirSync(d); };
prune(OUT);
if (gone) console.log(`client: removed ${gone} stale file(s) from web/js`);
