// How the interface's panels open and close, as plain functions with no DOM, so that the rules can be tested: the help page, the
// market's slip and the phone's seed list. hud.js and input.js call them and do the drawing.

// Keys that still work while the help page is open: it closes with Escape, H or ?, and the sound can still be switched.
export const helpKeyPasses = (key) => ['escape', 'h', '?', 'm'].includes(String(key).toLowerCase());

// How far a key scrolls the help page, in pixels (`page`: the page's visible height), or null for a key that does not scroll it.
// Infinity goes to the end, -Infinity to the top.
export function helpScrollBy(key, page) {
  switch (key) {
    case 'ArrowDown': return 48;
    case 'ArrowUp': return -48;
    case 'PageDown': case ' ': return Math.round(page * 0.85);
    case 'PageUp': return -Math.round(page * 0.85);
    case 'End': return Infinity;
    case 'Home': return -Infinity;
    default: return null;
  }
}

// Where the wheel goes: the market's slip when one is open and has more below (a slip scrolls, whatever the pointer is over), else the map's zoom.
export const wheelGoesTo = ({ slipOpen, scrollable }) => (slipOpen && scrollable ? 'slip' : 'zoom');

// A tap on a tool box. The tool is always taken (never put away by a second tap). On a phone the seeds' box opens the list of kinds
// and every other box closes it; on a desktop a second press of the seeds takes the next kind, as the hint on the box says.
// Returns { seedOpen, cycle }.
export function toolTap({ tool, held, SEEDS, phone }) {
  if (tool !== SEEDS) return { seedOpen: false, cycle: false };
  return { seedOpen: phone, cycle: !phone && held === tool };
}

// Is the seed list on show? On a desktop it follows the seeds in hand. On a phone it is a thing the player opened.
export function seedListShown({ tool, SEEDS, phone, seedOpen }) {
  return tool === SEEDS && (!phone || seedOpen);
}
// A phone's list is still open after a frame? It goes with any other tool and with any walk (the stick, a walk to a place).
export const seedOpenKept = ({ seedOpen, tool, SEEDS, walking }) => seedOpen && tool === SEEDS && !walking;

// Should the market's slip be on show? `sellable` is the game's answer for the place; `closed` the player closed it and has not left;
// `walking` the player is on the move: a phone's slip hides the stick, so it waits for the player to stop. `holding`: an action or a
// swing is held (a phone's slip never takes the button from under a finger). `asked`: on a phone the slip opens only when the player
// walked to the place for it or tapped the place, never because the way led past a stall or a field was tended beside it (np19 019 to 062:
// the slip covered a quarter of the screen); on a desktop B or a click on the stall asks as well, and the tab offers it meanwhile.
export function slipShown({ sellable, closed, walking, phone, holding = false, asked = true }) {
  if (!sellable || closed || !asked) return false;
  if (phone && (walking || holding)) return false;
  return true;
}

// Has the player asked a phone's slip to open? Yes when an automatic walk is bound for the very place they now stand at (`dest`, `here`:
// the game's place names), and once asked it stays asked until they leave the place.
export const slipAsked = ({ asked, dest, here }) => !!asked || (!!here && !!dest && dest === here);

// The phone's first screen shows one instruction (the goal line) and lets the rest appear when it first matters: the coins and the rank
// with the first harvest, the Blessing's words when it is near (or the first harvest), the castle with the first sale or an offering to make.
// A veteran or a desktop sees everything. Each is true when that part is to be shown.
export function firstScreen({ phone, veteran, harvests, sales, blessingNear, offering }) {
  if (!phone || veteran) return { top: true, castle: true, blessing: true };
  const started = harvests > 0 || sales > 0;
  return { top: started, castle: sales > 0 || !!offering, blessing: started || !!blessingNear };
}

// A press on the minimap. A mouse click walks at once. A finger only looks at the map, so a touch that is let go early walks nowhere
// (and says how to walk); held for MAP_HOLD_MS it walks, and goes on walking to where it is dragged.
export const MAP_HOLD_MS = 400;
export const mapPress = ({ touch, pointerType, heldMs }) => (!touch || pointerType === 'mouse' ? 'walk' : heldMs >= MAP_HOLD_MS ? 'walk' : 'hint');

// Where the edge pointer's disc goes when the spot straight towards the goal is taken (by a tile of the player's own field, or the seed
// list): slid along the edge it sits on, a step at a time to either side, to the nearest free spot; null when the whole edge is taken.
// `edge` is the rectangle the disc's centre stays inside; `blocked(x, y)` says whether a spot is covered.
export function edgePointerSpot({ x, y, edge, blocked, step = 36 }) {
  if (!blocked(x, y)) return { x, y };
  const onSide = Math.abs(x - edge.minX) < 2 || Math.abs(x - edge.maxX) < 2;   // on a vertical edge it slides in y, else in x
  const lo = onSide ? edge.minY : edge.minX, hi = onSide ? edge.maxY : edge.maxX, at = onSide ? y : x;
  for (let k = 1; k * step <= hi - lo; k++) {
    for (const s of [-1, 1]) {
      const v = Math.min(hi, Math.max(lo, at + s * k * step));
      const p = onSide ? { x, y: v } : { x: v, y };
      if (!blocked(p.x, p.y)) return p;
    }
  }
  return null;
}

// The edge pointer is for a goal that is out of the way. It is not drawn when the goal is a tile of the player's own field close by (the
// frame on the tile marks it, and the pointer would sit on the crops), nor when the goal is near enough, or in view.
export const FIELD_NEAR = 300;
export function edgePointerShown({ target, near, onScreen, tileGoal, dist }) {
  if (!target || near || onScreen) return false;
  return !(tileGoal && dist < FIELD_NEAR);
}

// The slip's tab: shown when the slip is closed by the player and could be opened.
export const slipTabShown = ({ sellable, closed }) => !!sellable && !!closed;   // `closed`: shut by the player, or (on a phone) not asked for

// Where the player stands on a phone's picture while the slip is up: just above its top edge, the feet clear of it, and not above
// the margins. Returns the offset of the player's screen position from the middle of the picture (negative: up).
export function slipLift({ slipTop, height, minY = 190, feet = 40 }) {
  const want = Math.max(minY, slipTop - feet);
  return Math.min(0, want - height / 2);
}

// A tap on the world at (x, y) when the stall or the church stands there (their places and a radius): reopens a closed slip.
export function placeTapped(x, y, places, radius = 48) {
  return places.find((p) => Math.hypot(p.x - x, p.y - y) <= radius) || null;
}

// What to say after a swing that cut nothing, or null. `ripe` are my ripe crops [{tx, ty}], `inReach(tx, ty)`, `near(tx, ty)`: ripe
// crops that are within a few paces beyond the reach are the ones worth a line.
// `cut`: the server's answer to the swing gave something (weeds, a find): it cut, so it is no miss (np30 030).
export function swingMissLine({ reaped, cut = false, ripe, inReach, near }) {
  if (reaped || cut) return null;
  if (ripe.some((o) => inReach(o.tx, o.ty))) return null;   // the game cuts these: nothing to say
  return ripe.some((o) => near(o.tx, o.ty)) ? 'out' : null;
}
