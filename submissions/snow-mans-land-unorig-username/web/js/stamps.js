// The snow-globe shelf: stamps and lifetime records kept in this browser only (localStorage), with the name and team
// last picked on the title screen. Client only, 0 wire bytes, fed by what the client already decodes. Storage can be
// missing (node), blocked or full: then nothing is kept, and nothing throws.
import { clock, winBanner, PATHS } from './hud.js';

const KEY = 'sml.shelf';
// [id, label under the globe, how to earn it]
export const STAMPS = [
  ['topple', 'Toppler', 'Topple an enemy Queen'],
  ['deliver', 'Delivery', 'Deliver a present to your Queen'],
  ['suit', 'Yeti Suit', 'Suit up at the Yeti Pass'],
  ['ten', '10 in a Round', 'Deliver 10 presents in one round'],
  ['mvp', 'Round MVP', 'Finish a round ranked 1st'],
  ...PATHS.map((p, i) => [`win${i}`, p, `Win a round by ${p}`]),
];
export const stampName = (id) => STAMPS.find((s) => s[0] === id)[1];

export const fresh = () => ({ got: {}, topples: 0, delivered: 0, wins: 0, mvps: 0, rounds: 0, best: 0, roundKey: null, roundN: 0, endKey: null, name: '', team: null });
export const browserStore = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };
export function load(store) {
  let s;
  try { s = JSON.parse(store?.getItem(KEY) || '{}'); } catch { s = {}; }
  const st = fresh();
  if (!s || typeof s !== 'object') return st;
  for (const k of ['topples', 'delivered', 'wins', 'mvps', 'rounds', 'best', 'roundN']) st[k] = Number.isFinite(s[k]) ? s[k] : 0;
  if (s.got && typeof s.got === 'object') for (const [id] of STAMPS) if (s.got[id]) st.got[id] = 1;
  if (typeof s.name === 'string') st.name = s.name.slice(0, 16);
  if ([0, 1, 2, 3].includes(s.team)) st.team = s.team;
  st.roundKey = s.roundKey ?? null; st.endKey = s.endKey ?? null;
  return st;
}
// Another tab's saves into this one before an update, so the last tab to save keeps both tabs' globes.
// shortcut: counts take the larger side, so two tabs counting at once undercount; fine for a cosmetic shelf.
export function merge(st, disk) {
  for (const id in disk.got) st.got[id] = 1;
  for (const k of ['topples', 'delivered', 'wins', 'mvps', 'rounds', 'best']) st[k] = Math.max(st[k], disk[k]);
  return st;
}
export function save(store, st) { try { store?.setItem(KEY, JSON.stringify(st)); } catch { /* full or blocked: keep nothing */ } }

// One event into the shelf: {kind: 'topple' | 'suit'}, {kind: 'deliver', round} or {kind: 'end', round, rank, points,
// path} (path: your team's win path, or null), round being the round's start tick. Returns the stamps it unlocked.
export function earn(st, ev) {
  const out = [], stamp = (id) => { if (!st.got[id]) { st.got[id] = 1; out.push(id); } };
  if (ev.kind === 'topple') { st.topples++; stamp('topple'); }
  if (ev.kind === 'suit') stamp('suit');
  if (ev.kind === 'deliver') {
    st.delivered++; stamp('deliver');
    st.roundN = st.roundKey === ev.round ? st.roundN + 1 : 1; st.roundKey = ev.round;
    if (st.roundN >= 10) stamp('ten');
  }
  if (ev.kind === 'end' && st.endKey !== ev.round) { // the truce sends its frozen SCORES several times
    st.endKey = ev.round; st.rounds++; st.best = Math.max(st.best, ev.points);
    if (ev.rank === 1 && ev.points > 0) { st.mvps++; stamp('mvp'); }
    if (ev.path !== null) { st.wins++; stamp(`win${ev.path}`); }
  }
  return out;
}
// The round's end from a SCORES m in its truce (scores are frozen there), else null. h: the Hud {start, end, win}.
export function roundEnd(m, h, team) {
  if (m.tick < h.start || !clock(m.tick, h.end).truce) return null;
  if (h.start === 0 || clock(h.joinTick ?? -Infinity, h.end).truce) return null; // the warm-up, or joined in the truce: not a round played
  const w = winBanner(m.win ?? h.win, m);
  return { kind: 'end', round: h.start, rank: m.rank, points: m.points, path: w && w.team === team ? w.path : null };
}

const n = (k, one) => `${k} ${one}${k === 1 ? '' : 's'}`;
export function shelfHtml(st) {
  const have = STAMPS.filter(([id]) => st.got[id]).length;
  const globes = STAMPS.map(([id, label, how]) => `<li class="globe${st.got[id] ? ' got' : ''}" title="${how}"><i></i>${label}</li>`).join('');
  const rec = [`${have}/${STAMPS.length} snow globes`, n(st.topples, 'topple'), n(st.delivered, 'present'), n(st.wins, 'win'), ...(st.best ? [`best round ${st.best} pts`] : [])];
  return `<div class="shelf" aria-label="Your snow globes, kept in this browser"><ul>${globes}</ul><p class="small">${rec.join(' · ')}</p></div>`;
}
