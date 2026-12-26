// LP at stake in a duel, the same integer maths as the server's duel_lp: the winner gains
// base + (loser LP - winner LP) / lp_per_point (truncated), clamped to min..max and capped so the
// loser never loses more LP than they have; the loser loses loss_pct of it.
export function duelLp(mine, opp, d) {
  const gain = (w, l) => {
    const g = Math.min(d.max, Math.max(d.min, d.base + Math.trunc((l - w) / d.lp_per_point)));
    return d.loss_pct > 0 ? Math.min(g, Math.trunc((100 * (l + 1) - 1) / d.loss_pct)) : g;
  };
  return { win: gain(mine, opp), lose: Math.trunc(gain(opp, mine) * d.loss_pct / 100) };
}

/** One line for the screens: "WIN +25 LP / LOSE -25 LP" (empty when duels pay no LP). */
export const lpText = ({ win, lose }) => (win || lose ? `WIN +${win} LP / LOSE -${lose} LP` : '');
