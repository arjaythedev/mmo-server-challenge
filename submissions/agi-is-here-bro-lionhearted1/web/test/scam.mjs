// Checks web/game/scam.js against the cases crates/common/src/scam.rs also tests.
import { readFileSync } from 'node:fs';
import { quote, cashFor, tooBig, BUY } from '../game/scam.js';

const raw = readFileSync(new URL('./scam_cases.json', import.meta.url), 'utf8');
// Numbers past 2^53 lose digits in JSON.parse, so read every long number as a string.
const big = JSON.parse(raw.replace(/(?<![\w."])(\d{16,})/g, '"$1"'));
let fails = 0, n = 0;
const ok = (cond, msg) => { n++; if (!cond) { fails++; console.log('FAIL', msg); } };

for (const c of big.quotes) {
  const [cash, tokens, feeBps, maxMoveBps] = c.pool;
  const pool = { cash: BigInt(cash), tokens: BigInt(tokens), feeBps: Number(feeBps), maxMoveBps: Number(maxMoveBps) };
  const out = quote(pool, c.side, BigInt(c.in));
  ok(out === BigInt(c.out), `quote ${JSON.stringify(c)} got ${out}`);
  if (c.moveOk !== undefined) ok(tooBig(pool, c.side, BigInt(c.in), out) === !c.moveOk, `move ${JSON.stringify(c)}`);
  if (c.side === BUY && out > 0n) {
    const need = cashFor(pool, out);
    ok(need > 0n && need <= BigInt(c.in) && quote(pool, BUY, need) >= out && (need === 1n || quote(pool, BUY, need - 1n) < out), `cashFor ${JSON.stringify(c)} got ${need}`);
  }
}
console.log(fails ? `${fails}/${n} FAILED` : `scam: ${n} checks passed`);
process.exit(fails ? 1 : 0);
