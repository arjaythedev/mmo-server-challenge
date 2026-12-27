// The five villages, laid out round fourwinds.json's places: each clan village's square with its torii (the shrine an
// oni marches on), the shop, the elder's house and the dojo with their doors on their spots, terraces of houses,
// banners and flags in the clan's colour; the Hidden Village's
// dojo, duel yard, shop and tea house; Tide's harbour; and a landmark at every oni lair.

import { reserved } from './shrines.mjs';
import { KINDS, footOf } from './sprites.mjs';
import { G, L, R, disc, h } from './model.mjs';
import { PATH } from './island.mjs';

const STYLE = [
  { houses: ['sand_house', 'dome_house', 'house_round', 'sand_house2', 'dome_house'], flag: 'flag_red', banner: 'banner_red', clutter: ['pot', 'sack', 'barrel', 'stall_red', 'stall_yellow'], statue: 'statue_monk' },
  { houses: ['house_wood', 'hut_straw', 'house_brown', 'hut_orange', 'house_wood'], flag: 'flag_blue', banner: 'banner_grey', clutter: ['barrel', 'crate', 'basket', 'laundry'], statue: 'statue_frog' },
  { houses: ['house_orange2', 'house_small', 'hut_moss', 'house_wood', 'house_orange'], flag: 'flag_green', banner: 'banner_green', clutter: ['crate', 'basket', 'cart', 'hay', 'scarecrow'], statue: 'statue_orb' },
  { houses: ['igloo', 'igloo2', 'igloo3', 'igloo', 'house_brown'], flag: 'flag_yellow', banner: 'banner_yellow', clutter: ['crate', 'barrel', 'logs', 'sack'], statue: 'statue_ninja' },
];
const HIDDEN = { houses: ['house_orange', 'house_orange2', 'house_sand', 'house_small', 'house_brown'], flag: 'flag_white', banner: 'banner_purple', clutter: ['crate', 'barrel', 'pot', 'cart2', 'signboard'], statue: 'buddha' };

const cellOf = ([x, y]) => [Math.floor(x / 25), Math.floor(y / 25)];

/** Places a prop with its foot at the bottom middle of cells [cx, cx + fw) x row cy, if those cells are free. */
export function prop(w, name, cx, cy, { force = false, px = 0, py = 0 } = {}) {
  const f = footOf(name), x0 = cx - Math.floor((f.w - 1) / 2);
  if (!force) for (let y = cy - f.h + 1; y <= cy; y++) for (let x = x0; x < x0 + f.w; x++) if (!w.in(x, y) || w.taken[w.i(x, y)] || w.clear[w.i(x, y)] || !w.isLand(x, y) || w.road[w.i(x, y)] || w.roof[w.i(x, y)]) return false;
  for (let y = cy - f.h + 1; y <= cy; y++) for (let x = x0; x < x0 + f.w; x++) if (w.in(x, y)) w.taken[w.i(x, y)] = 1;
  w.props.push({ k: name, x: x0 * 16 + (f.w * 16) / 2 + px, y: (cy + 1) * 16 + py });
  return true;
}

/** A building with its visual top-left at (left, top) in cells; its bottom `depth` rows are its footprint. */
export function building(w, name, left, top, { force = false } = {}) {
  const [, , , bw, bh, o] = KINDS[name], depth = o.building.depth, fy = top + bh - depth;
  for (let y = top; y < top + bh; y++) for (let x = left; x < left + bw; x++) {
    if (!w.in(x, y)) return false;
    const i = w.i(x, y), foot = y >= fy;
    if (foot && reserved(x, y)) {
      if (force) throw new Error(`${name} overlaps a shrine route at ${x},${y}`);
      return false;
    }
    if (w.roof[i] || (foot && (!w.isLand(x, y) || w.taken[i] || w.road[i] && !force)) || (!force && foot && w.clear[i])) return false;
    if (foot) for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) if (w.isWater(x + dx, y + dy) || (w.in(x + dx, y + dy) && w.lava[w.i(x + dx, y + dy)])) return false;
  }
  const id = w.buildings.length + 1;
  for (let y = fy; y < top + bh; y++) for (let x = left; x < left + bw; x++) { w.roof[w.i(x, y)] = id; w.taken[w.i(x, y)] = 1; }
  for (let x = left; x < left + bw; x++) w.clear[w.i(x, top + bh)] = 1;
  w.buildings.push({ name, x: left, y: top, w: bw, h: bh, depth, base: (top + bh) * 16 });
  w.props.push({ k: name, x: left * 16 + (bw * 16) / 2, y: (top + bh) * 16 });
  return true;
}

/** A row of buildings side by side from `left`, bottoms on row `bottom`, until `right`; roofs meet, so one run. */
function terrace(w, kinds, left, right, bottom, seed) {
  let x = left, n = 0;
  while (x < right) {
    const name = kinds[Math.floor(h(x, bottom, seed + n++) * kinds.length)], [, , , bw, bh] = KINDS[name];
    if (x + bw - 1 > right) break;
    if (building(w, name, x, bottom - bh + 1)) x += bw; else x += 1;
  }
}

/** Paves a plaza: cells within an ellipse, the region's path ground, kept clear of props. */
function plaza(w, cx, cy, rx, ry) {
  for (let y = Math.floor(cy - ry); y <= cy + ry; y++) for (let x = Math.floor(cx - rx); x <= cx + rx; x++) {
    if (!w.in(x, y) || ((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 > 1 || !w.isLand(x, y)) continue;
    const i = w.i(x, y);
    w.land[i] = PATH[w.region[i]] ?? L.DIRT;
    w.road[i] = 1;
    w.clear[i] = 1;
  }
}

/** Keeps a disc clear of props. */
const keep = (w, [x, y], r) => { for (const [cx, cy] of disc(x + 0.5, y + 0.5, r)) w.clear[w.i(cx, cy)] = 1; };

function clanVillage(w, v, k) {
  const s = STYLE[k], [cx, cy] = cellOf(v.centre), shop = cellOf(v.shop), elder = cellOf(v.elder), dojo = cellOf(v.dojo);
  plaza(w, cx + 0.5, cy + 1, 11, 6);
  building(w, 'shop', shop[0] - 1, shop[1] - 3, { force: true });
  building(w, 'elder', elder[0] - 1, elder[1] - 3, { force: true });
  building(w, 'dojo', dojo[0] - 2, dojo[1] - 5, { force: true });
  for (const p of [shop, elder, dojo]) keep(w, p, 2);
  prop(w, 'torii', cx, cy, { force: true });
  prop(w, s.statue, cx - 4, cy, { force: true });
  prop(w, s.statue, cx + 5, cy, { force: true });
  for (const [dx, dy] of [[-10, 3], [10, 3], [-10, -2], [11, -2]]) prop(w, s.flag, cx + dx, cy + dy, { force: true });
  for (const dx of [-3, 2]) prop(w, s.banner, dojo[0] + dx, dojo[1] - 1, { force: true });
  for (const dx of [-3, 3]) prop(w, s.banner, cx + dx, cy - 3, { force: true });
  keep(w, [cx, cy], 3);
  // Terraces round the square, and a ring of smaller ones further out.
  const slots = [[-24, -13, -2], [13, 24, -2], [-22, -10, 14], [10, 22, 14], [-22, -11, -10], [11, 22, -10], [-8, 8, -12], [-30, -24, 6], [24, 30, 6]];
  slots.forEach(([a, b, y], n) => terrace(w, s.houses, cx + a, cx + b, cy + y, 80 + n * 7 + k));
  clutter(w, s.clutter, cx, cy, 26, 90 + k);
}

function hiddenVillage(w, p) {
  const [cx, cy] = cellOf(p.centre), dojo = cellOf(p.dojo), yard = cellOf(p.duel_yard), shop = cellOf(p.shop), tea = cellOf(p.teahouse);
  plaza(w, cx + 0.5, cy + 0.5, 12, 7);
  plaza(w, yard[0] + 0.5, yard[1] + 0.5, 7, 5);
  building(w, 'pagoda', yard[0] - 2, yard[1] - 12, { force: true });
  building(w, 'shop', shop[0] - 1, shop[1] - 3, { force: true });
  building(w, 'teahouse', tea[0] - 1, tea[1] - 3, { force: true });
  for (const q of [dojo, shop, tea, yard]) keep(w, q, 2);
  prop(w, 'torii', cx, cy + 1, { force: true });
  prop(w, 'buddha', cx, cy - 4, { force: true });
  for (const [dx, dy] of [[-6, 6], [6, 6], [-7, -3], [7, -3]]) prop(w, 'flag_white', yard[0] + dx, yard[1] + dy - 2, { force: true });
  for (const dx of [-3, 3]) prop(w, 'banner_purple', dojo[0] + dx, dojo[1], { force: true });
  for (const dx of [-4, 4]) prop(w, 'statue_small', cx + dx, cy + 1, { force: true });
  keep(w, [cx, cy], 3);
  const slots = [[-26, -14, -3], [14, 26, -3], [-26, -14, 11], [14, 26, 11], [-10, 10, 15], [-24, -12, -13], [12, 24, -13], [-12, -6, -8], [6, 12, -8]];
  slots.forEach(([a, b, y], n) => terrace(w, HIDDEN.houses, cx + a, cx + b, cy + y, 60 + n * 5));
  clutter(w, HIDDEN.clutter, cx, cy, 28, 70);
}

/** Small things by the houses: barrels, crates, carts, stalls. */
function clutter(w, kinds, cx, cy, r, seed) {
  for (const b of w.buildings) {
    if (Math.abs(b.x - cx) > r || Math.abs(b.y - cy) > r) continue;
    for (let n = 0; n < 2; n++) {
      const x = b.x + Math.floor(h(b.x, n, seed) * (b.w + 2)) - 1, y = b.y + b.h + (h(b.y, n, seed + 1) < 0.5 ? 0 : 1);
      if (h(b.x, b.y + n, seed + 2) < 0.7) prop(w, kinds[Math.floor(h(x, y, seed + 3) * kinds.length)], x, y);
    }
  }
}

/** Tide's harbour: two piers from the shore nearest the village into its bay, with boats moored beside them. */
function harbour(w, v) {
  const [vx, vy] = cellOf(v.centre), [bx, by] = [26, 232], steps = Math.ceil(Math.hypot(bx - vx, by - vy));
  let x = vx, y = vy;
  for (let s = 0; s <= steps; s++) {
    const nx = Math.round(vx + ((bx - vx) * s) / steps), ny = Math.round(vy + ((by - vy) * s) / steps);
    if (w.water[w.i(nx, ny)]) break;
    [x, y] = [nx, ny];
  }
  const [ax, ay] = Math.abs(bx - x) > Math.abs(by - y) ? [Math.sign(bx - x), 0] : [0, Math.sign(by - y)], [px, py] = [Math.abs(ay), Math.abs(ax)];
  for (const off of [-4, 3]) {
    let sx = x + px * off, sy = y + py * off;
    for (let s = 0; s < 12 && w.in(sx + ax, sy + ay) && !w.water[w.i(sx + ax, sy + ay)]; s++) { sx += ax; sy += ay; }
    for (let s = 0; s < 12 && w.in(sx, sy) && w.water[w.i(sx, sy)]; s++) { sx -= ax; sy -= ay; }
    let n = 0;
    for (let k = 1; k <= 9; k++) for (const o of [0, 1]) {
      const cx = sx + ax * k + px * o, cy = sy + ay * k + py * o;
      if (w.in(cx, cy) && w.water[w.i(cx, cy)]) { w.deck[w.i(cx, cy)] = 1; w.road[w.i(cx, cy)] = 1; n++; }
    }
    if (n < 10) continue;
    const side = off < 0 ? -1 : 2;
    w.props.push({ k: 'boat', x: (sx + ax * 6 + px * side * 2) * 16 + 8, y: (sy + ay * 6 + py * side * 2) * 16 + 24 });
  }
}

/** Each oni lair: an arch, cleared ground and its clan's dread round it. */
function lairs(w) {
  const dread = [['spire', 'spire2', 'skull', 'bone', 'spire_big'], ['rock_blue_big', 'skull', 'bone', 'stump'], ['bamboo', 'bamboo_short', 'skull', 'grove_dead'], ['rock_snow_big', 'skull', 'pine_snow', 'snow_rocks']];
  w.villages.forEach((v, k) => {
    const [x, y] = cellOf(v.lair);
    keep(w, [x, y], 4);
    w.clear[w.i(x, y)] = 0; w.clear[w.i(x - 1, y)] = 0; w.clear[w.i(x + 1, y)] = 0;
    prop(w, 'arch', x, y - 2, { force: true });
    for (let n = 0; n < 14; n++) {
      const a = h(n, k, 5) * Math.PI * 2, d = 5 + h(n, k, 6) * 4, list = dread[k];
      prop(w, list[n % list.length], Math.round(x + Math.cos(a) * d), Math.round(y + Math.sin(a) * d));
    }
  });
}

export function villages(w) {
  harbour(w, w.villages[1]);
  hiddenVillage(w, w.fw.places.hidden);
  w.villages.forEach((v, k) => clanVillage(w, v, k));
  lairs(w);
  return w;
}

export { G, R };
