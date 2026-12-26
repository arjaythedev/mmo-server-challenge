// Checks web/game/rules.js against the cases the Rust tests use.  Run: node web/test/rules.mjs
import { readFileSync } from 'node:fs';
import { Rules } from '../game/rules.js';

const cfg = JSON.parse(readFileSync(new URL('../../data/ceo.json', import.meta.url)));
const cases = JSON.parse(readFileSync(new URL('./filter_cases.json', import.meta.url)));
const r = new Rules(cfg);
let bad = 0;
const check = (ok, what) => { if (!ok) { bad++; console.error('FAIL', what); } };
for (const t of cases.blocked) check(!r.isClean(t), `blocked: ${t}`);
for (const t of cases.clean) check(r.isClean(t), `clean: ${t}`);
for (const [t, want] of cases.masked) check(r.mask(t) === want, `mask: ${t} -> ${r.mask(t)}`);
for (const [t] of cases.names_ok) check(r.nameProblem(t) === '', `name ok: ${t} (${r.nameProblem(t)})`);
for (const t of cases.names_bad) check(r.nameProblem(t) !== '', `name bad: ${t}`);
console.log(bad ? `${bad} failures` : 'rules.js: all filter and name cases pass');
process.exit(bad ? 1 : 0);
