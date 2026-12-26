// Ranks as Clash-of-Clans-style leagues: each rank has a crest (shown over players' heads) and is split into stars
// (shown on profiles and your own HUD). Everything comes from rank points (RP), so stars and ranks drop when RP drops.
// Configurable: pass your own list (e.g. from the game config) to rankInfo(); more stars at higher ranks keeps early
// promotions quick (GAME_SPEC pacing: rank 1 in ~2 minutes). Only the rank (crest) travels in the flags byte.
export const DEFAULT_RANKS = [
  { title: 'Garage Prompt Bro', min_rp: 0, stars: 3 },
  { title: 'Seed-Stage Hustler', min_rp: 100, stars: 3 },
  { title: 'Buzzword Rizzler', min_rp: 600, stars: 4 },
  { title: 'Unicorn Glazer', min_rp: 2500, stars: 4 },
  { title: 'AGI Overlord', min_rp: 8000, stars: 5, star_rp: 4000 },   // top rank: one more star every star_rp
];
/** What rank points are called in the HUD, cards and leaderboard (the game calls them LARP points). */
export const POINTS = { label: 'LP' };
export const CREST_COLOR = ['#8b9bb4', '#eaa56c', '#c0cbdc', '#fdbe53', '#ff706d'];

/** Where rp sits: rank, stars earned in that rank (0..stars), progress to the next star, and the next milestones. */
export function rankInfo(rp, ranks = DEFAULT_RANKS) {
  rp = Math.max(0, rp | 0);
  let r = 0; for (let i = 0; i < ranks.length; i++) if (rp >= ranks[i].min_rp) r = i;
  const cur = ranks[r], next = ranks[r + 1], stars = cur.stars || 3;
  const span = next ? (next.min_rp - cur.min_rp) / stars : (cur.star_rp || 4000);
  const into = rp - cur.min_rp, earned = Math.min(stars, Math.floor(into / span));
  const nextStarRp = earned >= stars ? (next ? next.min_rp : null) : cur.min_rp + (earned + 1) * span;
  return { rank: r, title: cur.title, stars, earned, next: next || null,
    starPct: earned >= stars ? 100 : Math.round((into - earned * span) / span * 100),
    nextStarRp: nextStarRp == null ? null : Math.ceil(nextStarRp), toNextStar: nextStarRp == null ? 0 : Math.ceil(nextStarRp - rp),
    toNextRank: next ? next.min_rp - rp : 0 };
}
