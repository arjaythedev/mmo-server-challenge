// The visitors on the ground: the porter (at the player's field while the goal line offers him; he takes the crops and walks off towards the
// market) and Queen Anastasia (at the castle, then at the landmark the last work mended). Their state follows the client's own state and
// nothing else; the rules are in visitors.js, the figures in art/visitors.js, the words in texts.js. view.js calls `update` once a frame,
// `collect` with the things to draw, `drawTags` in screen space, and `porterAt` for a click.
import { N } from '../art/ink.js';
import * as art from '../art/visitors.js';
import { porterSpot, porterCrops, porterLeaving, PORTER_LEAVE_S, queenPlace, queenSpot, queenNear, QUEEN_POINT_MS, QUEEN_HOLD_MS } from '../visitors.js';
import { wrap } from './says.js';
import { QUEEN, PORTER } from '../texts.js';
import { tileCenter } from '../farm.js';

const PORTER_SCALE = 0.85, QUEEN_SCALE = 1.12, SLIP_MS = 7000, ENDING_MS = 700, FADE_MS = 500;
export const state = {
  porter: null,        // { x, y, fl, crops, market, alpha, leaving } while he is drawn
  queen: null,         // { key, lm, x, y, fl } once the castle is whole
  queenPointUntil: 0,  // the edge pointer may point to her until then
  slip: null,          // { key, until }: her line over her
  said: new Set(),     // the places whose line was said this session
  soldAt: -1e9, offerEnded: 0, tilesKey: '', tiles: [], total: -1,
};
let spot = null, ending = 0, leave = null, fade = null, lastCrops = [0], lastMarket = null;

// back to nothing drawn (the tests, and a new game)
export function reset() {
  Object.assign(state, { porter: null, queen: null, queenPointUntil: 0, slip: null, soldAt: -1e9, offerSeen: 0, tilesKey: '', tiles: [], total: -1 });
  state.said.clear(); spot = null; ending = 0; leave = null; fade = null; lastMarket = null;
}

export const onSold = (e, now) => { if (e.shop === 3) state.soldAt = now; };

function myTiles(g) {
  const f = g.field();
  const gaps = g.fieldGaps();   // the field's bare tiles count: he stands off them too
  if (state.tilesKey !== f.mine || state.gapsKey !== gaps) { state.tilesKey = f.mine; state.gapsKey = gaps; state.tiles = [...f.mine, ...gaps].map((o) => ({ x: tileCenter(o.tx), y: tileCenter(o.ty) })); }
  return state.tiles;
}

// the porter's state: stands while the offer is on the line; once it ends he has either taken the crops (walks off) or the offer lapsed (fades)
function updatePorter(g, now) {
  const goal = g.goal, me = g.me, offer = !!goal && goal.id === 'sell' && goal.params.porter > 0 && me.welcomed;
  if (offer) {
    ending = 0; leave = null; fade = null;
    const prev = spot, tiles = myTiles(g);
    spot = porterSpot({ x: me.x, y: me.y }, tiles, spot);
    if (spot !== prev) state.since = now;
    lastCrops = porterCrops(g.farm.inv ? [1, 2, 3, 4, 5].map((c) => g.farm.produce(c)) : []);
    lastMarket = goal.target ? { x: goal.target.x, y: goal.target.y } : lastMarket;
    state.porter = { x: spot.x, y: spot.y, fl: spot.fl, crops: lastCrops, alpha: Math.min(1, (now - state.since) / FADE_MS), leaving: false };
    state.offerSeen = now;
    return;
  }
  if (!spot) { state.porter = null; return; }
  if (!leave && !fade) {
    if (!ending) ending = now;
    if (state.soldAt >= state.offerSeen - 1000 && state.soldAt > 0 && now - state.soldAt < 3000) { leave = { t0: now, from: spot }; }
    else if (now - ending > ENDING_MS) fade = { t0: now };
  }
  if (leave) {
    const t = (now - leave.t0) / 1000, w = porterLeaving(leave.from, lastMarket || { x: leave.from.x + 300, y: leave.from.y }, t);
    if (w.done) { spot = null; leave = null; state.porter = null; ending = 0; return; }
    state.porter = { x: w.x, y: w.y, fl: w.fl, crops: lastCrops, alpha: w.alpha, leaving: true, walking: true, t };
  } else if (fade) {
    const a = 1 - (now - fade.t0) / FADE_MS;
    if (a <= 0) { spot = null; fade = null; state.porter = null; ending = 0; return; }
    state.porter = { x: spot.x, y: spot.y, fl: spot.fl, crops: lastCrops, alpha: a, leaving: true };
  }
}

// the queen's state, from the restoration (looked at again only when the offered total changes)
function updateQueen(g, now) {
  const total = g.farm.offeredByAll;
  if (total === state.total) return;
  const first = state.total === -1;
  state.total = total;
  const lm = queenPlace(g.restoration());
  if (lm === null) { state.queen = null; g.queenAt = null; return; }
  const key = lm < 0 ? 'castle' : lm, was = state.queen ? state.queen.key : null;
  const at = queenSpot(lm);
  state.queen = { key, lm, x: at.x, y: at.y, fl: false };
  g.queenAt = { x: at.x, y: at.y, key };   // the map's click snaps to her crown (game.mapMarker)
  // her arrival is the goal line for a while (game.queenInput), and her pointer shows
  if (!first && was !== key) { state.queenPointUntil = now + QUEEN_POINT_MS; g.queenHold = { key, until: now + QUEEN_HOLD_MS }; g.emit('queenCame', { key }); }
}

export function update(g, now) {
  if (!g.me.welcomed) return;
  updatePorter(g, now);
  updateQueen(g, now);
  const q = state.queen;
  if (q) {
    q.fl = g.me.rx < q.x;
    if (!state.slip && !state.said.has(q.key) && queenNear(g.me, q)) { state.said.add(q.key); state.slip = { key: q.key, until: now + SLIP_MS }; }
    if (state.slip && (now > state.slip.until || state.slip.key !== q.key)) state.slip = null;
  } else state.slip = null;
}

// the things to draw this frame, for view.js's y-ordered list: [{ y, v }] (v: the figure)
const PAD = 60;
export function collect(items, x0, y0, x1, y1, kind) {
  const p = state.porter, q = state.queen;
  if (p && p.x > x0 - PAD && p.x < x1 + PAD && p.y > y0 && p.y < y1 + 80) items.push({ kind, y: p.y, v: p });
  if (q && q.x > x0 - PAD && q.x < x1 + PAD && q.y > y0 && q.y < y1 + 80) items.push({ kind, y: q.y, v: q });
}

export function draw(ctx, v, now) {
  if (v === state.queen) {
    const bob = Math.sin(now / 1900) * 0.5 + Math.sin(now / 700 + 1) * 0.15;   // she stands still and breathes
    art.queen(ctx, v.x, v.y + bob, { fl: v.fl, scale: QUEEN_SCALE });
    return;
  }
  const a = v.alpha;
  if (a < 1) ctx.globalAlpha = Math.max(0, a);
  const step = v.walking ? Math.abs(Math.sin(v.t * 3.4)) * 1.1 : 0;   // a walk: a heavy step, up and down
  art.porter(ctx, v.x, v.y - step, { fl: v.fl, scale: PORTER_SCALE, crops: v.crops });
  if (a < 1) ctx.globalAlpha = 1;
}

// A click or a tap on the porter (not while he walks off)
export function porterAt(wx, wy) {
  const p = state.porter;
  if (!p || p.leaving || p.alpha < 0.5) return false;
  return Math.abs(wx - p.x) < 13 && wy > p.y - 38 && wy < p.y + 4;   // his figure and no more: never the tile under or beside him (np29 040-042)
}

// the tags (paper boxes with an ink border, as the crowd's names) and her slip, in screen space
export function drawTags(ctx, g, view) {
  const k = view.ui || 1, px = (view.VW < 600 ? 15 : 14) * k, th = px + 6 * k;
  const tag = (text, sx, sy) => {
    ctx.font = `${px}px "IM Fell English", Georgia, serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    const w = ctx.measureText(text).width + 12 * k, x0 = sx - w / 2, y0 = sy + 5 * k;
    ctx.fillStyle = N.P.paper; ctx.fillRect(x0, y0, w, th); ctx.lineWidth = 1.6 * k; ctx.strokeStyle = N.P.ink; ctx.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, th - 1);
    ctx.fillStyle = N.P.ink; ctx.fillText(text, sx, y0 + th / 2 + k);
  };
  const on = (e) => e.x > -40 && e.x < view.VW + 40 && e.y > -60 && e.y < view.VH + 60;
  const p = state.porter, q = state.queen;
  if (p && p.alpha > 0.5) { const [sx, sy] = view.toScreen(p.x, p.y); if (on({ x: sx, y: sy })) tag(PORTER.tag, sx, sy); }
  if (q) {
    const [sx, sy] = view.toScreen(q.x, q.y);
    if (on({ x: sx, y: sy })) {
      tag(QUEEN.tag, sx, sy);
      if (state.slip) slip(ctx, QUEEN.lines[q.key], sx, sy - 36 * view.scale * QUEEN_SCALE, sy, view);
    }
  }
}

// a slip of paper as the nearby chat's: paper, an ink border, a notched tail, italic, a bar of madder red (hers)
function slip(ctx, text, sx, headY, feetY, view) {
  const k = view.ui || 1, phone = view.VW < 600, px = (phone ? 15 : 14) * k, lh = px + 2 * k, maxW = (phone ? 150 : 190) * k, pad = 6 * k, bar = 4 * k, tail = 7 * k;
  ctx.font = `italic ${px}px "IM Fell English", Georgia, serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'miter';
  const lines = wrap(ctx, text, maxW, 12), w = Math.ceil(Math.max(...lines.map((l) => ctx.measureText(l).width))) + pad * 2 + bar, h = lines.length * lh + pad * 2 - 2 * k;
  let x0 = Math.round(sx - w / 2); x0 = Math.max(4 * k, Math.min(view.VW - w - 4 * k, x0));
  // above her head; when the picture's top edge leaves no room (she stands at its top) below her tag, the tail pointing up
  let y0 = Math.round(headY - tail - h); const below = y0 < 6 * k;
  if (below) y0 = Math.round(feetY + 5 * k + px + 6 * k + tail + 4 * k);
  const P = N.P, tx = Math.max(x0 + 8 * k, Math.min(x0 + w - 8 * k, Math.round(sx)));
  const side = typeof document !== 'undefined' && document.getElementById('side'), sr = side && side.getBoundingClientRect();
  if (sr && sr.width && y0 < sr.bottom && y0 + h > sr.top) x0 = Math.min(view.VW - w - 4 * k, Math.max(x0, Math.round(sr.right) + 4 * k));
  ctx.fillStyle = P.paper; ctx.fillRect(x0, y0, w, h);
  ctx.lineWidth = 2 * k; ctx.strokeStyle = P.ink; ctx.strokeRect(x0 + k, y0 + k, w - 2 * k, h - 2 * k);
  if (below) { ctx.beginPath(); ctx.moveTo(tx - 5 * k, y0 + k); ctx.lineTo(tx + k, y0 - tail); ctx.lineTo(tx + 6 * k, y0 + k); ctx.fillStyle = P.paper; ctx.fill(); ctx.stroke(); ctx.fillStyle = P.paper; ctx.fillRect(tx - 4 * k, y0 - k, 9 * k, 3 * k); }
  else { ctx.beginPath(); ctx.moveTo(tx - 5 * k, y0 + h - k); ctx.lineTo(tx + k, y0 + h + tail); ctx.lineTo(tx + 6 * k, y0 + h - k);
    ctx.fillStyle = P.paper; ctx.fill(); ctx.stroke();
    ctx.fillStyle = P.paper; ctx.fillRect(tx - 4 * k, y0 + h - 2 * k, 9 * k, 3 * k); }
  ctx.fillStyle = P.red; ctx.fillRect(x0 + 3 * k, y0 + 3 * k, bar, h - 6 * k);
  ctx.fillStyle = P.ink;
  lines.forEach((l, i) => ctx.fillText(l, x0 + pad + bar + 2 * k, y0 + pad + lh * i + lh / 2 - k));
}
