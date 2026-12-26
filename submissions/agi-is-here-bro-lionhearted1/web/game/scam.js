// JS port of crates/common/src/scam.rs's pool maths (BigInt, so it matches the server to the unit), for the
// MARKET tab's quotes. The server decides every fill. web/test/scam.mjs checks it against the Rust cases.

export const TOKEN = 1_000_000n, PRICE_SCALE = 1_000_000_000n, BPS = 10_000n;
export const BUY = 0, SELL = 1;
export const TRADE_MSG = { 1: 'One trade a second, please', 2: 'That trade is too small or too big', 3: 'Not enough to cover that', 4: 'The price moved, try again', 5: 'That would move the price too much, trade less', 6: 'That trade did not go through' };

/** What `amountIn` gets (buy: cash in -> token units; sell: token units in -> cash), or 0n if it can't trade. */
export function quote(pool, side, amountIn) {
  const [rin, rout] = side === BUY ? [pool.cash, pool.tokens] : [pool.tokens, pool.cash];
  const withFee = BigInt(amountIn) * (BPS - BigInt(pool.feeBps));
  const out = withFee * rout / (rin * BPS + withFee);
  return out > 0n && out < rout ? out : 0n;
}

/** Smallest cash in (whole $1K units) that buys at least `tokens` units, or 0n if the pool can't sell that many. */
export function cashFor(pool, tokens) {
  tokens = BigInt(tokens);
  if (tokens <= 0n || tokens >= pool.tokens) return 0n;
  const fee = BPS - BigInt(pool.feeBps), need = (tokens * pool.cash * BPS + (pool.tokens - tokens) - 1n) / (pool.tokens - tokens);
  let cash = (need + fee - 1n) / fee;
  while (quote(pool, BUY, cash) < tokens) cash++;
  while (cash > 1n && quote(pool, BUY, cash - 1n) >= tokens) cash--;
  return cash;
}

/** Would this trade move the price by more than maxMoveBps? Same test as the server. */
export function tooBig(pool, side, amountIn, out) {
  amountIn = BigInt(amountIn);
  const [x2, y2] = side === BUY ? [pool.cash + amountIn, pool.tokens - out] : [pool.cash - out, pool.tokens + amountIn];
  const a = x2 * pool.tokens, b = pool.cash * y2, m = BigInt(pool.maxMoveBps);
  return a >= b ? a * BPS > b * (BPS + m) : a * BPS < b * (BPS - (m < BPS ? m : BPS));
}

/** Server price ($1K per token x 1e9) in dollars per token. */
export const dollars = price => Number(price) / 1e6;
export const tokens = units => Number(BigInt(units)) / Number(TOKEN);
export const units = qty => BigInt(Math.round(qty * Number(TOKEN)));
