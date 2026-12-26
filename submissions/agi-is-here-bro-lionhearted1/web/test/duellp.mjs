// The LP at stake shown before and during a duel must equal what the server's end_duel pays:
//   gain = (base + (loser_rp - winner_rp) / lp_per_point).clamp(min, max)   (i32 maths, / truncates toward zero)
//   gain = min(gain, (100 * (loser_rp + 1) - 1) / loss_pct) when loss_pct > 0   (the loser can't lose more than they have)
//   loss = gain * loss_pct / 100
// Run: node web/test/duellp.mjs --check
import { readFileSync } from 'node:fs';
import { duelLp } from '../game/duellp.js';

const i32div = (a, b) => (a / b) | 0;   // Rust's i32 division
const endDuel = (wrp, lrp, d) => {
  let gain = Math.min(d.max, Math.max(d.min, d.base + i32div(lrp - wrp, d.lp_per_point)));
  if (d.loss_pct > 0) gain = Math.min(gain, Math.floor((100 * (lrp + 1) - 1) / d.loss_pct));
  const loss = Math.floor(gain * d.loss_pct / 100);
  if (loss > lrp) throw new Error(`loser would go below 0: ${lrp} - ${loss}`);
  return [gain, -loss];
};
const cfg = JSON.parse(readFileSync(new URL('../../data/ceo.json', import.meta.url))).rewards.duel;
const configs = [cfg, { ...cfg, base: 20, min: 5, max: 40, lp_per_point: 50, loss_pct: 60 }, { ...cfg, base: 0, min: 0, max: 0 }, ...[0, 50, 100].map(loss_pct => ({ ...cfg, loss_pct }))];
const pairs = [[0, 0], [0, 100], [100, 0], [450, 4500], [4500, 450], [1234, 1299], [1299, 1234], [0, 99999], [99999, 0], [57, 3], [900, 0], [900, 1], [900, 5], [900, 9], [0, 1], [0, 5], [0, 9], [4294967295, 0]];
let n = 0, bad = 0;
for (const d of configs) for (const [me, opp] of pairs) {
  const got = duelLp(me, opp, d), [win] = endDuel(me, opp, d), [, lose] = endDuel(opp, me, d);
  n++; if (got.win !== win || -got.lose !== lose) { bad++; console.log('MISMATCH', { me, opp, d: [d.base, d.min, d.max, d.lp_per_point, d.loss_pct], got, server: { win, lose } }); }
}
console.log(bad ? `duel LP: ${bad} of ${n} differ` : `duel LP: ${n} cases match end_duel`);
process.exit(bad ? 1 : 0);
