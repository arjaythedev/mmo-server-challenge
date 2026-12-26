// The two visitors the client draws from its own state, with nothing from the server: the porter, who comes to the player's field when
// the goal line offers him, and Queen Anastasia, who comes to see what the castle's works mended. Plain functions with no drawing, tested
// in dev/web-test/visitors.test.js; view.js draws them, hud.js says them, texts.js has their words.
import { ALTARS, CASTLE } from './world.js';

export const TILE = 25;
export const PORTER_FIELD_NEAR = 260;      // my crops within this of the player: he stands at their edge
export const PORTER_KEEP = 320;            // a porter placed this near the player stays where he is
export const PORTER_VIEW = 120;            // and he stands within this of the player, so that he is in the picture (a phone sees about 130 units each way)
export const QUEEN_NEAR = 150;             // within this of her, a slip over her carries her line
export const QUEEN_HOLD_MS = 20000;        // how long her arrival holds the goal line (game.queenInput), and a walk to her goes on past it
export const QUEEN_POINT_MS = 25000;       // how long after she arrives somewhere the edge pointer may point to her
export const WALK_HINT_SECS = 10;          // a goal walk with this many seconds left carries the road's hint

// ---------------------------------------------------------------- the porter
// Where he stands: at the edge of my field on the side the player is on the other side of from (the player on the west of the field,
// the porter on its east), at the player's height; beside the player when no crops of mine are near. `tiles` are my tiles' centres.
// `prev` (the place he already has) is kept while it is still near the player.
export function porterSpot(me, tiles, prev) {
  if (prev && Math.hypot(prev.x - me.x, prev.y - me.y) < PORTER_KEEP) return prev;
  const near = tiles.filter((t) => Math.hypot(t.x - me.x, t.y - me.y) <= PORTER_FIELD_NEAR);
  if (!near.length) return { x: me.x + 46, y: me.y + 6, fl: true, field: false };
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const t of near) { x0 = Math.min(x0, t.x); x1 = Math.max(x1, t.x); y0 = Math.min(y0, t.y); y1 = Math.max(y1, t.y); }
  const east = me.x < (x0 + x1) / 2, y = Math.max(y0, Math.min(y1, me.y)) + 12;
  // two tiles out, a free tile between him and the crops: a tap on the next tile to plant is not a tap on him (np29 040-042)
  const at = { x: east ? x1 + TILE * 2.2 : x0 - TILE * 2.2, y, fl: !east, field: true };   // he faces the field: the sprite looks right, so mirrored on the west
  // a field's far edge out of the picture (a big field, a phone): he stands on the player's side of it, within view
  if (Math.hypot(at.x - me.x, at.y - me.y) > PORTER_VIEW) {
    // on the player's side of the field, in view, and not on a tile of it: the nearest of these offsets that no crop is under (np29 040-042)
    const onTile = (x, y) => tiles.some((t) => Math.abs(t.x - x) < TILE * 0.9 && Math.abs(t.y - y) < TILE * 0.9);
    for (const sgn of [east ? 1 : -1, east ? -1 : 1]) for (const [d, dy] of [[46, 6], [46, 31], [46, -19], [71, 6], [71, 31], [71, -19]]) { if (!onTile(me.x + sgn * d, me.y + dy)) return { x: me.x + sgn * d, y: me.y + dy, fl: sgn < 0, field: true }; }
    return { x: me.x + (east ? 1 : -1) * 46, y: me.y + 6, fl: !east, field: true };
  }
  return at;
}

// The crops he carries, as the crop numbers 0 to 4 (the bag's produce, the most plentiful first), for the sprite's three places.
export function porterCrops(produce) {
  const have = produce.map((n, i) => [n, i]).filter(([n]) => n > 0).sort((a, b) => b[0] - a[0]).map(([, i]) => i);
  return have.length ? have.slice(0, 3) : [0];
}

// He walks off towards the nearest market once he has taken the crops: `t` seconds since, the whole walk lasting PORTER_LEAVE_S.
export const PORTER_LEAVE_S = 3.2;
export function porterLeaving(from, market, t) {
  const k = Math.max(0, Math.min(1, t / PORTER_LEAVE_S)), d = Math.hypot(market.x - from.x, market.y - from.y) || 1, pace = 30 * t;   // a slow walk, 30 paces a second
  return { x: from.x + ((market.x - from.x) / d) * pace, y: from.y + ((market.y - from.y) / d) * pace, fl: market.x < from.x, alpha: 1 - Math.max(0, (k - 0.35) / 0.65), done: k >= 1 };
}

// ---------------------------------------------------------------- the queen
// Where she is, from the restoration (game.restoration()): null before the castle is whole; at the castle until the first work is done; then at the
// landmark the last work mended (by the hamlet's index 0 to 8; the nine come round again).
export function queenPlace(r) {
  if (!r || r.stage < r.max) return null;
  return r.works <= 0 ? -1 : (r.works - 1) % 9;
}

// Where she stands: beside the castle's door, or a few paces from the landmark on the near bank (the landmarks stand at fixed offsets from their altar).
const BESIDE = [[120, 118], [-84, -40], [-76, -44], [78, 70], [-80, 103], [-76, -48], [-78, -44], [-76, -44], [-82, -42]];   // per landmark: from its altar
export function queenSpot(lm) {
  if (lm < 0) return { x: CASTLE.x + 62, y: CASTLE.y + 44 };
  const a = ALTARS[lm], b = BESIDE[lm];
  return { x: a.x + b[0], y: a.y + b[1] };
}

// What the queen's mention reads as and which line she says are texts.js's (QUEEN); here, only whether the player is near enough, and whether the line was said.
export const queenNear = (me, spot) => Math.hypot(spot.x - me.x, spot.y - me.y) <= QUEEN_NEAR;

// ---------------------------------------------------------------- the road's hint on a long goal walk
// The goal line says the road has seeds while the scythe is held: once per walk, and never again after the player has swung on a walk once.
// `walk`: the goal walk's record ({ id, hint }), `left`: seconds of walking left, `swungOnWalk`: the player has swung on a goal walk this session.
export function walkHintDue({ walking, left, held, swungOnWalk, hinted }) {
  return !!walking && left >= WALK_HINT_SECS && !swungOnWalk && !hinted && !held;
}
