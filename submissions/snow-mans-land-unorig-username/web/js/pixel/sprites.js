// Player sprites: each role and pose painted into a small grid of palette slots, outlined, then drawn into its own canvas
// once per (role, pose, team, facing) and cached, so a crowd is only blits. Art faces right; facing -1 mirrors it.
import { ROLE } from '../roles.js';
import { INK, teamRamp } from './palette.js';

export const POSES = ['idle', 'walk0', 'walk1', 'walk2', 'walk3', 'throw0', 'throw1', 'throw2', 'out', 'carry'];

// D, B, L are the team's dark, base and light; K is the outline (also eyes and mouths)
const FIXED = { K: INK, S: '#f5c9a4', W: '#ffffff', G: '#ffd447', O: '#3d2a24', I: '#a8eaff', H: '#eafcff', N: '#efe2bf', R: '#d7303f' };
const SIZES = { [ROLE.ELF]: { w: 12, h: 16 }, [ROLE.QUEEN]: { w: 14, h: 20 }, [ROLE.YETI]: { w: 18, h: 20 } };
export const spriteSize = (role) => SIZES[role] ?? SIZES[ROLE.ELF];

// feet on the bottom art row above the outline: walk1 lifts the back foot, walk3 the front, walk0 strides, walk2 gathers
function feet(p, pose, y, back, front, slot = 'O') {
  if (pose === 'walk0') { p(slot, back - 1, y, 2); p(slot, front + 1, y, 2); return; }
  p(slot, back, y - (pose === 'walk1' ? 1 : 0), 2);
  p(slot, front, y - (pose === 'walk3' ? 1 : 0), 2);
}

function elf(p, pose) {
  if (pose === 'out') { // frozen in an ice block, face and coat showing through
    p('I', 2, 3, 8, 12); p('H', 3, 4, 1, 9); p('H', 4, 4, 2);
    p('W', 4, 5, 4); p('S', 4, 6, 4, 3); p('K', 5, 7); p('K', 7, 7); p('B', 4, 10, 4, 3); p('L', 3, 9, 6);
    return;
  }
  p('G', 9, 1); p('B', 7, 2, 2); p('B', 5, 3, 4); p('D', 8, 3); p('B', 4, 4, 4); p('L', 5, 4); p('W', 3, 5, 6); // hat, bell, brim
  p('S', 4, 6, 4, 3); p('S', 3, 7); p('S', 2, 6); p('S', 8, 7); p('S', 9, 6); p('K', 5, 7); p('K', 7, 7); // head, ears, eyes
  p('B', 4, 10, 4, 3); p('D', 4, 12, 4); p('G', 6, 12); p('L', 3, 9, 6); p('L', 3, 10); // coat, belt, scarf
  p('B', 3, 11); p('S', 3, 12); // back arm
  if (pose === 'throw0') { p('B', 8, 8, 1, 2); p('S', 8, 7); p('W', 9, 5, 2, 2); }
  else if (pose === 'throw1') { p('B', 8, 10, 2); p('S', 10, 10); }
  else if (pose === 'throw2') { p('B', 8, 11, 2); p('S', 10, 12); }
  else if (pose === 'carry') { p('R', 7, 9, 4, 3); p('G', 8, 9, 1, 3); p('G', 7, 10, 4); }
  else { p('B', 8, 10, 1, 2); p('S', 8, 12); }
  p('D', 4, 13); p('D', 7, 13);
  feet(p, pose, 14, 3, 7);
}

function queen(p, pose) {
  if (pose === 'out') { // toppled flat, crown knocked off and dizzy stars over her
    p('D', 4, 12, 9, 6); p('B', 5, 13, 7, 4); p('L', 5, 13, 7); p('W', 12, 12, 1, 6); p('K', 12, 14);
    p('W', 1, 13, 1, 4); p('S', 2, 13, 3, 4); p('K', 3, 14); p('K', 3, 16);
    p('G', 5, 8, 3, 2); p('G', 5, 7); p('G', 7, 7); p('R', 6, 9); p('W', 10, 9); p('W', 2, 10);
    return;
  }
  p('G', 5, 1); p('G', 7, 1); p('G', 9, 1); p('G', 5, 2, 5, 2); p('R', 7, 3); // crown
  p('W', 5, 4, 5); p('W', 5, 5, 1, 4); p('S', 6, 5, 4, 3); p('K', 7, 6); p('K', 9, 6); // hair, face
  p('D', 3, 9, 2, 8); p('D', 2, 12, 1, 5); // cape
  for (let y = 9; y < 17; y++) { const x = y < 12 ? 5 : y < 15 ? 4 : 3, w = 15 - 2 * x; p('B', x, y, w); p('L', x, y); p('D', x + w - 1, y); }
  p('W', 4, 8, 7); p('W', 2, 17, 11); p('K', 4, 17); p('K', 7, 17); p('K', 10, 17); // ermine collar and hem
  p('I', 2, 4, 3, 2); p('H', 3, 4); p('G', 3, 6, 1, 10); p('S', 4, 10); // sceptre in the back hand
  if (pose === 'throw0') { p('L', 10, 6, 1, 3); p('S', 10, 5); p('I', 11, 3, 2, 2); }
  else if (pose === 'throw1') { p('L', 10, 9, 2); p('S', 12, 9); }
  else if (pose === 'throw2') { p('L', 10, 10, 2); p('S', 12, 11); }
  else { p('L', 10, 9, 1, 3); p('S', 10, 12); }
  feet(p, pose, 18, 5, 8);
}

function yeti(p, pose) {
  if (pose === 'out') { // wrapped: a box in his colour, horns and eyes peeking over the ribbon
    p('N', 4, 3); p('N', 4, 4, 2); p('N', 13, 3); p('N', 12, 4, 2);
    p('B', 3, 7, 12, 11); p('L', 3, 7, 12); p('D', 13, 8, 1, 10); p('G', 8, 7, 2, 11); p('G', 3, 11, 12, 2);
    p('G', 6, 5, 2, 2); p('G', 10, 5, 2, 2); p('W', 5, 8, 2); p('K', 6, 8); p('W', 11, 8, 2); p('K', 12, 8);
    return;
  }
  p('N', 3, 1, 1, 2); p('N', 4, 3, 2); p('N', 14, 1, 1, 2); p('N', 12, 3, 2); // horns
  [6, 8, 10, 12, 12, 12, 12, 12, 12, 12, 10, 10, 8].forEach((w, i) => p('B', 9 - w / 2, 3 + i, w));
  for (const [x, y] of [[4, 6], [13, 7], [5, 11], [12, 12], [7, 14], [10, 4], [3, 9], [14, 10]]) p('L', x, y); // shaggy tufts
  p('W', 6, 5, 6, 4); p('K', 8, 6); p('K', 11, 6); p('K', 7, 8, 5); p('W', 8, 8); p('W', 10, 8); // face, fangs
  p('B', 1, 8, 2, 5); p('D', 1, 13, 2); // back arm
  if (pose === 'throw0') { p('B', 15, 3, 2, 5); p('W', 15, 1, 2, 2); }
  else if (pose === 'throw1') { p('B', 15, 7, 2, 3); p('D', 15, 10, 2); }
  else if (pose === 'throw2') { p('B', 15, 10, 2, 4); p('D', 15, 14, 2); }
  else { p('B', 15, 8, 2, 5); p('D', 15, 13, 2); }
  p('B', 5, 16, 3, 2); p('B', 10, 16, 3, 2);
  feet(p, pose, 18, 5, 11, 'D');
}

const PAINT = { [ROLE.ELF]: elf, [ROLE.QUEEN]: queen, [ROLE.YETI]: yeti };

// the slot grid for a role and pose, outlined: every empty cell touching a painted one becomes K
function grid(role, pose) {
  const { w, h } = spriteSize(role), g = Array.from({ length: h }, () => Array(w).fill(''));
  (PAINT[role] ?? elf)((slot, x, y, pw = 1, ph = 1) => {
    for (let j = y; j < y + ph; j++) for (let i = x; i < x + pw; i++) g[j][i] = slot;
  }, pose);
  const lit = (x, y) => g[y]?.[x] && g[y][x] !== '*';
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    if (!g[y][x] && (lit(x - 1, y) || lit(x + 1, y) || lit(x, y - 1) || lit(x, y + 1))) g[y][x] = '*';
  for (const row of g) for (let x = 0; x < w; x++) if (row[x] === '*') row[x] = 'K';
  return g;
}

const cache = new Map();
// The sprite canvas for a role, pose, team and facing (1 right, -1 left). makeCanvas: () => a fresh canvas.
export function sprite(role, pose, team, facing, makeCanvas) {
  const key = `${role}|${pose}|${team}|${facing}`;
  let c = cache.get(key);
  if (c) return c;
  const { w, h } = spriteSize(role), { dark, base, light } = teamRamp(team), pal = { ...FIXED, D: dark, B: base, L: light };
  c = makeCanvas(); c.width = w; c.height = h;
  const g = c.getContext('2d');
  grid(role, pose).forEach((row, y) => {
    if (facing < 0) row.reverse();
    for (let x = 0; x < w;) { // one fillRect per run of a slot
      const s = row[x];
      let e = x + 1;
      while (e < w && row[e] === s) e++;
      if (s) { g.fillStyle = pal[s]; g.fillRect(x, y, e - x, 1); }
      x = e;
    }
  });
  cache.set(key, c);
  return c;
}
