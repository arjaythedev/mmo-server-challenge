// Every word the player reads, in one file, in the voice of the night print: dry, level, a little eerie, and clear first.
// Same exports and parameters as the client's texts.js, so it can be dropped in. Extras (new keys, not changes): NAMES.senders,
// NAMES.sealNote, UI.helpRows, UI.market*/church*/shopWant*/restoreLine..., LETTERS and letter().

export const NAMES = {
  game: 'The Nether\u2019s Farm',
  crops: ['', 'Dead-nettle', 'Mandrake', 'Love-lies-bleeding', 'Crystal Lotus', 'Holy Punica'],   // crop 1 to 5, quickest first
  weeds: 'Weeds',
  relic: 'Royal Flesh',
  key: 'The Silver Key',
  coins: 'coins',
  tools: ['Scythe', 'Seeds', 'Can'],
  market: 'Market',
  church: 'Church of Stellura',
  castle: 'Evernight Castle',
  altar: 'Altar',
  blessing: 'Stellura\u2019s Blessing',
  blessingTitle: 'Stellura\u2019s Blessing',
  grace: 'Grace',
  plots: 'Plots',
  rank: 'Rank',
  // 0 to 3 a body, 4 and 5 a post at the castle, 6 and 7 something stranger
  ranks: ['Ragged Corpse', 'Stiff Hand', 'Dry Bones', 'Tidy Skeleton', 'Under-Gardener', 'Keeper of the Garden Key', 'The Hedge That Walks', 'The Quiet Thing'],
  land: 'The land',
  landStages: ['Bare earth', 'Scraped clean', 'Weeds in rows', 'A few green things', 'Moss on the walls', 'Hedges, tidied', 'Roses, mostly', 'Nearly the garden it was', 'Restored'],
  living: 'The living',
  neighbour: 'a fellow resident',
  upgrades: { scythe: 'Scythe', can: 'Can', plot: 'Plot tile: adds a plot' },
  toolReach: ['one tile', 'a row of 3', 'a square of 3 x 3', 'a square of 5 x 5'],
  senders: ['The Parish', 'The Witch', 'The Adventurers'],
  queen: 'Queen Anastasia',
};

// The works after the castle's eighth step: one per hamlet landmark, in the order of the altars (`Balance.restoration_works/1`, `game.restoration().work`).
// `thing` is what the work needs, `for` how the goal line names the work; the crop that supplies it is `WORK_CROPS` in game.js (`Balance.work_crops/0`).
// `at` is what is being mended, `done` what the notice says when it is; from the second round of nine the same names come back with a count.
export const WORKS = [
  { at: 'the ferry\u2019s boat', thing: 'caulking', for: 'the boat', done: 'The ferry has its boat back.' },
  { at: 'the tower\u2019s bell', thing: 'bell-rope', for: 'the bell', done: 'The tower of goodbyes has its bell back.' },
  { at: 'Gatehill\u2019s gate', thing: 'hinge-oil', for: 'the gate', done: 'Gatehill\u2019s gate stands straight. It still opens onto nothing.' },
  { at: 'the lotus pools', thing: 'cuttings', for: 'the pools', done: 'The lotus pools have flowers again.' },
  { at: 'the Muster\u2019s dummies', thing: 'stuffing', for: 'the dummies', done: 'The Muster has fresh dummies to hit.' },
  { at: 'the mill\u2019s sail', thing: 'dye', for: 'the sail', done: 'The mill at Millstead has both its sails.' },
  { at: 'the Stonering', thing: 'blessing', for: 'the Stonering', done: 'The Stonering stands, all seven.' },
  { at: 'the well\u2019s bucket', thing: 'handle', for: 'the bucket', done: 'The Dry Well has a bucket. It is still dry.' },
  { at: 'the queen\u2019s head', thing: 'garland', for: 'the queen', done: 'The queen\u2019s head is back on, facing the moon.' },
];
const ORDINAL = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const ordinal = (n) => ORDINAL[n] || `${n + 1}th`;   // n counts from 0
export const workAt = (w) => `${WORKS[w.landmark].at}${w.round > 0 ? `, the ${ordinal(w.round)} time` : ''}`;
// the work's need in a sentence: "The bell-rope wants Dead-nettle: offered, it counts double."
export const workNeed = (w) => `The ${WORKS[w.landmark].thing} wants ${crop(w.crop)}: offered, it counts double.`
export const workDone = (landmark, round) => (round > 0 ? `${WORKS[landmark].done.replace(/\.( |$)/, `, the ${ordinal(round)} time.$1`)}` : WORKS[landmark].done);
const notWhole = (g) => (g.params && g.params.stage >= g.params.max ? 'the work goes on' : 'the castle is not whole');

// Where a place is, from the player (game.whereIs): "at your field by The Ferry", or "260 paces north-east"
export const where = (w, what = 'your field') => (!w ? '' : w.hamlet >= 0 ? `${what} by ${HAMLET_NAMES[w.hamlet]}` : `${what}, ${count(Math.round(w.dist / 10) * 10, 'pace')} ${w.dir}`);

// An offering that passes several steps of the castle names each one (np24: 6 of 8 to whole in one offering, and 7 and 8 went by unseen)
export const stepsPassed = (e) => {
  const from = Math.min(e.was, 8) + 1, to = Math.min(e.stage, 8);
  if (e.works > 0 && e.was >= 8) return '';
  return to - from >= 1 ? `${to - from + 1} steps in one offering: ${NAMES.landStages.slice(from, to + 1).map((n) => n.toLowerCase()).join('; ')}. ` : '';
};

// `1 point`, `2 points`
const n = (v) => Number(v).toLocaleString('en-US');
export const count = (n, one, many = `${one}s`) => `${Number(n).toLocaleString('en-US')} ${Number(n) === 1 ? one : many}`;
// A distance the player might walk: "1,297 paces, 13 s" (a walk is 100 paces a second)
export const WALK_PACES_PER_SEC = 100;
export const walkSecs = (paces) => `${Math.max(1, Math.round(paces / WALK_PACES_PER_SEC)).toLocaleString('en-US')} s`;
export const pacesWalk = (paces) => `${count(Math.round(paces), 'pace')}, ${walkSecs(paces)}`;
export const crop = (c) => NAMES.crops[c] || '?';
// What a bag's relics and keys are called, in a sentence: "the Silver Key and 2 Royal Flesh"
export const relicsNamed = (relic, key) => [key ? (key === 1 ? 'the Silver Key' : `${key} Silver Keys`) : '', relic ? (relic === 1 ? 'Royal Flesh' : `${relic} Royal Flesh`) : ''].filter(Boolean).join(' and ');
const hamlet = (i) => HAMLET_NAMES[i] || NAMES.market;
export const seed = (c) => `${crop(c)} seed`;
export const itemName = (item) => (item === 0 ? NAMES.weeds : item >= 1 && item <= 5 ? crop(item) : item === 6 ? NAMES.relic : item === 7 ? NAMES.key : item >= 17 && item <= 21 ? seed(item - 16) : '?');
export const plural = (n, word) => `${n} ${word}`;
export const clock = (n) => `${Math.floor(Math.max(0, n) / 60)}:${String(Math.round(Math.max(0, n)) % 60).padStart(2, '0')}`;
// a span as a clock, or in seconds under a minute
export const span = (n) => (n >= 60 ? clock(n) : `${Math.max(0, Math.round(n))}s`);
export const WANT_FOR = '3 min';   // how long a market wants one crop (wants.js PERIOD_SECS = 180 s; a test compares)
export const secs = (n) => (n >= 90 ? `${Math.floor(n / 60)}m ${String(Math.round(n % 60)).padStart(2, '0')}s` : `${Math.max(0, Math.round(n))}s`);

// Labels of the interface (index.html's elements are filled from here by hud.js)
export const UI = {
  join: { title: NAMES.game, tag: 'The queen has her throne back and the land is a ruin: bring a scythe.', name: 'Your name', button: 'Enter the Nether', error: 'Nobody answered. Could not reach the game server: is the bridge running?', gone: 'The line to the Nether has gone quiet.', reconnect: 'Try again' },
  money: 'Coins',
  tool: 'In hand',
  goal: 'To do',
  map: 'Map',
  walkingTo: (name) => `Walking to the market at ${name}.`,
  sellEnds: (secs) => `The double price ends in ${secs}s.`,
  // the button says what it sells: weeds alone are named as weeds, not as "everything"
  sellAll: (v, n, weeds = 0, crops = n) => (!n ? 'Nothing to sell here' : crops ? `Sell everything: ${count(v, 'coin', NAMES.coins)}` : `Sell the weeds: ${count(v, 'coin', NAMES.coins)}`),
  // the church's relics and keys (G), the crops of the bag in the basket (O), and what the slip says when there is nothing to offer
  offerRelics: (v, n) => (n ? `Relics and keys: ${count(v, 'point')}` : 'No relics or keys in the bag'),
  offerCrops: (p, n) => (p ? `Offer the crops: ${count(p, 'point')}` : n ? 'These crops are worth less than a point' : 'No crops in the bag'),
  // under the market's basket: the work's crop counts double once the castle is whole (and the bag holds some)
  basketDouble: (w) => `${crop(w.crop)} counts double: it is for ${WORKS[w.landmark].for}.`,
  // the key that does what each button says (a key cap beside the sentence, on a keyboard only)
  sellKey: 'G', offerCropsKey: 'O',
  // under the basket's button: what the points bring now (np30: "selling is just better"). `b`: { points, rank (name), reached, rem, plots, step (reached), stepRem, work }
  bringLine: (b) => {
    const parts = [];
    if (b.rank) parts.push(b.reached ? `${NAMES.ranks[b.rank]} now (${count(b.plots, 'plot')})` : `${NAMES.ranks[b.rank]} in ${b.rem} more (${count(b.plots, 'plot')})`);
    parts.push(b.stepRem === null ? 'the castle is whole' : b.step ? `the castle\u2019s next ${b.work ? 'work' : 'step'} now` : `the castle\u2019s next ${b.work ? 'work' : 'step'} in ${b.stepRem.toLocaleString('en-US')} more`);
    return `${b.points ? count(b.points, 'point') : 'Points'}: ${parts.join('; ')}.`;
  },
  // under the plot row: the next price and the rise, and what five cost in all
  plotRise: (five, step) => `x5 costs ${five.toLocaleString('en-US')} in all. Each plot costs ${step} more than the last.`,
  basketNote: (k) => `Points use the plain price: one per ${k} coins, no change.`,
  churchTakes: 'The church takes crops, relics and keys, and nothing else.',
  toNextStep: (n, land) => (n === null ? 'The castle is whole.' : `${count(n, 'point')} to ${land && land.work ? 'the next work' : 'the next step'}`),
  castleBar: (n) => (n === null ? 'Whole' : `${count(n, 'point')} to go`),
  castleShort: (stage, max, land) => (land && land.work ? `Work ${land.work.n}` : `Castle ${stage} of ${max}`),
  // the margin's box, once the castle is whole: what the work in hand wants (a phone keeps the crop's picture and a few words)
  castleCrop: (land) => workNeed(land.work),
  castleCropShort: (land) => `${crop(land.work.crop)}: double`,
  buySeed: (c, price) => `${crop(c)}  ${price}`,
  // how long a crop takes to ripen when nobody waters it (three stages), shown beside its seeds
  ripens: (c, stage) => `ripe in ${secs(stage * 3)}`,   // name, two spaces, price: the page splits there to make a column
  buyUpgrade: (kind, level, price) => (price === null ? `${NAMES.upgrades[kind]} (the best there is)` : `${NAMES.upgrades[kind]}: ${['a row of 3', '3 by 3', '5 by 5'][level] || 'better'}  ${price}`),   // an upgrade is named by what the next one reaches, not by a level number
  buyPlot: (price) => `${NAMES.upgrades.plot}  ${price}`,
  shopTitle: NAMES.market, churchTitle: NAMES.church,
  // the slip's title names the stall it is about; a signpost names the hamlet it points to ("To Gatehill"), never the one it stands in
  marketTitle: (i) => (HAMLET_NAMES[i] ? `${HAMLET_NAMES[i]} ${NAMES.market.toLowerCase()}` : NAMES.market),
  signpost: (name) => `To ${name}`,
  graceOn: 'Grace on: ripens at once', graceOff: 'Grace off: kept for later',
  // the rank's progress, said as points (a bare "12 / 20" beside the rank's name was read as the bag's room)
  rankPoints: (points, next, rank = 0) => (rank >= 7 ? `${n(points)} points` : `${n(points)} / ${n(next)} points`),
  rankTitle: (rank, points, next) => (rank >= 7 ? `Rank points: ${n(points)}` : `Rank points: ${n(points)} of ${n(next)}, to ${NAMES.ranks[rank + 1]}`),
  rankLine: (rank, points, next) => `${NAMES.ranks[rank]}: ${n(points)} / ${n(next)} points`,
  // the number is the crops planted out of the plots allowed (a harvest frees one, a rank or a bought tile adds one)
  plotsLine: (used, cap) => `Planted ${used} of ${cap}`,
  rankPlots: (cap) => `Plots: ${cap} now, the ones you bought counted.`,
  // `on` is null while there is too little grace to use (under 5), else whether the can spends it: the state is always on the line
  // under `per` grace there is nothing to spend, and the line stays short (it was cut off in the bar: "Grace 3/30: a cro"); the title says why
  graceLine: (g, cap, on = null, per = 5) => `${NAMES.grace} ${g} / ${cap}${on === null ? '' : on ? ', on' : ', off'}`,
  graceTitle: (g, per = 5) => (g < per ? `Ripening a crop takes ${per} grace. Swing in the Blessing for more.` : ''),
  // V: said plainly, with what it does (under 5 grace the can has nothing to spend, on or off)
  graceToggle: (on, g, per = 5) => (g < per ? `Grace ${on ? 'on' : 'off'}. You have ${g}: ripening a crop takes ${per}.` : on ? 'Grace on: watering ripens crops at once, 5 grace each.' : 'Grace off: watering only shortens the wait. The grace is kept.'),
  // `b.go` (game.js) is true when the ring can be reached with 15 seconds of Blessing left to swing in (walking is 100 paces a second)
  blessingReach: (b) => b.known && !b.inside && !!b.go,
  blessingLine: (b) => (!b.known ? 'Blessing: unknown' : b.inside ? 'In the Blessing' : `Blessing: ${pacesWalk(b.edge)}. ${b.go ? 'Go.' : `Too far. Next in ${span(b.secsLeft)}.`}`),
  blessingMoves: 'moves in',   // before the countdown under the moon: the time until the Blessing leaves for another place
  blessingHint: 'click the moon: walk there',
  // the margin's line: what the nearest market pays double for, and until when (the crop's picture stands in front of it)
  // two lines: the crop, doubled; and where, until when
  // a want that ends before the crop could ripen from now is not shown as a want: the next one that can be met is, with when it starts (wants.js)
  // a want that is on says "now" and what is left; one that is coming says "in" and how long it lasts: never "from" (np22, np24: it read as "lasts")
  doubleNow: (left) => `double now, ${span(left)} left`,
  doubleComing: (from) => `double in ${span(from)}, for ${WANT_FOR}`,
  wantShort: (w) => (w.late && w.show
    ? [`${hamlet(w.market)}: double`, `${crop(w.show.crop)} in ${span(w.show.from)}, for\u00a0${WANT_FOR.replace(' ', '\u00a0')}`]
    : [`${hamlet(w.market)}: double`, `${crop(w.crop)} now, ${span(w.secsLeft)} left`]),
  wantLine: (w) => (w.late && w.show ? `${hamlet(w.market)} pays double for ${crop(w.crop)} for ${secs(w.secsLeft)} more: too little to grow one. Next, ${crop(w.show.crop)}: double in ${span(w.show.from)}, for ${WANT_FOR}. Every ${NAMES.market.toLowerCase()} wants its own.` : `${hamlet(w.market)} pays double for ${crop(w.crop)} now, ${secs(w.secsLeft)} left, then ${crop(w.next[0])}, then ${crop(w.next[1])}. Every ${NAMES.market.toLowerCase()} wants its own.`),
  // the porter: the key, what the goal line's button says, and the margin's help
  porterKey: 'T',
  porterButton: (v) => `Porter: ${v}`,
  porterTitle: (v) => `A porter takes the crops here for half the price (${v}). He does not say where.`,
  landLine: (r) => `${NAMES.land}: ${NAMES.landStages[r.stage]} (${r.stage} / ${r.max})`,
  help: 'WASD or arrow keys: walk. Space: swing the scythe. 1 2 3: scythe, seeds, can. Q: next kind of seed. F: use what is in your hand (the goal says which tool to take). A click: use it on a tile in reach. E: walk to the goal. G: sell. T: a porter takes the crops for half, anywhere. O: offer the crops. B: market. V: grace on or off. M: sound. H: this page.',
  helpRows: [
    ['WASD, arrows', 'Walk. A movement key stops any other walk'],
    ['Space', 'Swing the scythe'],
    ['1  2  3', 'Scythe, seeds, can'],
    ['Q', 'Next kind of seed'],
    ['F', 'Use what is in hand on the best tile in reach. Hold it to repeat. The goal shows the key of the tool to take'],
    ['A click', 'Use what is in hand on a tile in reach. Hold to repeat. Out of reach does nothing'],
    ['E', 'Walk to what the goal says, then on to the next goal'],
    ['The map', 'Click it to walk there'],
    ['The moon', 'Click it to walk to the Blessing'],
    ['The castle line', 'Click it to walk to where the bag can be offered: the church for a relic or a key, a market\u2019s basket for crops'],
    ['Queen Anastasia', 'She comes once the castle is whole. Her line in the margin walks to her'],
    ['G', 'Sell at a market, or offer relics and keys at the church (walks to the nearest first)'],
    ['T', 'A porter takes the crops of the bag where you stand, for half the price. Weeds stay'],
    ['O', 'Offer crops at a market\u2019s basket or at the church, for points and the castle, not coins. Once the castle is whole, the crop the margin names counts double'],
    ['B', 'Open the market'],
    ['V', 'Grace on or off. Shift flips it while held'],
    ['Enter', 'Say something to the people near you (120 letters, one in two seconds). Esc shuts the box. Click a slip over a head to mute who wrote it'],
    ['M', 'Sound'],
    ['H  ?  Esc', 'This page, open and shut. A walk goes on behind it. Esc also shuts the market'],
  ],
  // The help page on a touch screen: what a finger does (no keys there)
  helpTouchRows: [
    ['The stick', 'Walk. Let go and you stop'],
    ['The round button', 'One action, named on the button (Swing the scythe, Plant, Water): what the goal says when its tile is in reach, else what is in hand. Hold it to repeat'],
    ['The three boxes', 'Scythe, seeds, can. Tap the seeds for the list of kinds, then the kind'],
    ['A tap on a tile', 'Use what is in hand on that tile, when it is in reach. Out of reach does nothing'],
    ['The map', 'Hold your finger on it to walk there (a tap only looks). A marker walks you to that place'],
    ['The moon', 'Tap it to walk to the Blessing. The line under it says whether you can make it'],
    ['The castle box', 'Tap it to walk to where the bag can be offered: the church for a relic or a key, a market\u2019s basket for crops'],
    ['Queen Anastasia', 'She comes once the castle is whole. Her box under the castle\u2019s walks to her'],
    ['The goal', 'Tap it to walk to what it says. When the market is far it offers a porter: the crops sold where you stand, for half'],
    ['A stall or the church', 'Tap it to open its slip. The cross on the slip, or a tap on the ground, closes it'],
    ['The slip print', 'Say something to the people near you: type, or tap one of four stock lines. Tap a slip over a head to mute who wrote it'],
    ['The speaker', 'Sound on or off'],
  ],
  helpMore: 'More below',
  helpClose: 'Close',
  helpCloseTouch: 'The cross, or a tap outside, closes this page',
  slipClose: 'Close',
  slipOpen: (church) => (church ? 'Open church' : 'Open market'),
  // the Blessing under the moon on a phone: two short lines, the moon being the button
  blessingShort: (b) => (!b.known ? 'Blessing: unknown' : b.inside ? 'In the Blessing' : pacesWalk(b.edge)),
  blessingShortHint: (b) => (b.known && !b.inside ? (b.go ? 'Tap the moon: go' : `Too far. Next in ${span(b.secsLeft)}`) : ''),
  // what the round button says when it did nothing
  swingOut: 'Ripe, but out of reach. Step closer.',
  pressNothing: (tool) => (tool === 0 ? 'The scythe is not ready yet.' : 'Not so fast. One moment.'),
  actions: ['Swing', 'Plant', 'Water'],   // the big action button of the phone, by tool in hand
  reapAll: (n) => `Reap all in reach (${n})`,   // the phone's button with the scythe in hand and n ripe crops in reach
  reapStop: (n) => (n > 0 ? `Stop (${n} left)` : 'Stop'),   // while the run lasts
  helpTitle: 'How to get on',
  helpFoot: 'Swing where Stellura\u2019s Blessing lies: everyone does. What it gives you, plant.',
  // the extras of the night print
  seedHint: 'Q: next',
  walkFirst: 'Walking by itself. Any movement key stops it.',
  walkFirstTouch: 'Walking by itself. Touch the stick to stop it.',
  firstSale: 'Coins buy seeds, and better tools, at the stall.',
  mapHint: 'Hold your finger on the map to walk there.',
  // what a held finger on the map is walking to, said as the walk starts
  mapWalk: { field: 'Walking to your field.', church: 'Walking to the church.', blessing: 'Walking to the Blessing.', market: (name) => `Walking to the market at ${name}.`, point: 'Walking there.', queen: `Walking to ${NAMES.queen}.` },
  castleReapFirst: 'Your ripe crops first: reap them, then make the offering.',
  soundOn: 'Sound on', soundOff: 'Sound off', helpKey: 'Help (H)',
  marketWant: (name) => `${name} wants`, marketNext: 'then', marketSeeds: 'Seeds', marketUpgrades: 'Upgrades',
  churchOffered: 'Offered by everyone', relicsWord: 'points', churchSub: 'The side door is open',
  relicFirst: 'The church takes it. Offerings rebuild the castle.',
  // the first time of each rare find says what it is and what it is for
  rareFirst: { 3: 'Plant it: it grows the dearest crop there is.', 4: 'The church takes it. Offerings rebuild the castle.', 5: 'The church takes it. Once you have planted, the others hear of a find like this one.' },
  you: 'you',
  // the margin names what is being rebuilt now: the next step of the castle, or after the eighth the work in hand
  castleLine: (stage, max, land) => (land && land.work ? `Work ${land.work.n}: ${workAt(land.work)}` : `Castle: ${stage} of ${max}, next ${NAMES.landStages[stage + 1].toLowerCase()}`),
  churchCastle: (stage, max, land) => (land && land.work ? `${NAMES.castle} whole. Work ${land.work.n}: ${workAt(land.work)}` : `${NAMES.castle}: ${stage} of ${max} rebuilt`),
  canAhead: 'The can wets the ground ahead of you, not round you. Face the crops.',
  churchNote: 'Offerings are paid in points, not coins. The queen counts.',
  churchCrowd: 'What the crowd cuts in the Blessing counts too, a little.',
  // the castle line, clicked: where it walks, or how the castle is rebuilt when there is nothing to carry
  castleToChurch: `Walking to the church. It takes relics and keys.`,
  castleToMarket: (name) => `Walking to the market at ${name}. Its basket takes your crops for the castle.`,
  // the same click once the castle is whole: it talks about the work in hand
  castleWholeLine: 'The castle is whole',
  castleWork: (land) => `Work ${land.work.n}: ${workAt(land.work)}. ${land.toNext.toLocaleString('en-US')} points to go. ${workNeed(land.work)} Crops go in a market\u2019s basket or at the church; relics and keys only at the church.`,
  castleHow: 'The castle is rebuilt with offerings: crops at any market\u2019s basket or at the church, relics and keys at the church. Queen Anastasia comes when it is whole.',
  castleQueenTitle: 'Queen Anastasia comes when the castle is whole.',
  // the margin's line for the queen (once the castle is whole), the word before the goal line, and what her click says when she is beside the player
  queenLine: (key) => `${NAMES.queen}: ${QUEEN.at[key]}`,
  queenTitle: 'Click to walk to her',
  queenHere: 'She is right here.',
  goalNext: 'Next',
  rankUpTitle: 'Rank gained',
  rankLines: ['You are a body, and it is a start.', 'Your hand works. The rest follows.', 'Nothing left but the useful parts.', 'Standing up straight, now.', 'The castle has a post for you: the garden.', 'Her Majesty has given you a key. It is a title, nothing to carry: keys you find go to the church.', 'The hedges have started to follow you.', 'Nobody is sure what you are. The queen is.'],
  rare: { 3: ['Rare seed', 'Holy Punica, the rarest kind.'], 4: ['Royal Flesh', 'A piece of the old king. The church will want it.'], 5: ['The Silver Key', 'It opens something. Keep it.'] },
  stats: (me, n, ping, fps) => `${n} nearby, ${Math.round(ping)} ms, ${Math.round(fps)} fps`,
};

// What the goal says. `g` is the goal (goals.js); `touch` is true on a touch screen (no keys there).
export const GOAL = {
  connect: () => 'Reaching the Nether',
  swing: (g) => (g.variant === 'seeds' ? 'No seeds, no coins. Swing for seeds.' : 'Swing your scythe to find seeds'),
  plant: (g) => (g.params.workFor !== undefined ? `Plant ${crop(g.params.crop)} for ${WORKS[g.params.workFor].for}: ripens in ${span(g.params.ripe)}.` : g.params.want && g.variant === '' ? `Plant ${crop(g.params.crop)}: ${hamlet(g.params.market)}, ${g.params.from > 0 ? `double in ${span(g.params.from)}, for ${WANT_FOR}` : `double now, ${span(g.params.left)} left`}.` : g.variant === 'away' ? 'Walk to open ground and plant a seed' : g.variant === 'hamlet' ? `Back to the ${NAMES.market}: plant beside it` : `Plant a ${crop(g.params.crop)} here`),
  water: (g) => (g.variant === 'grace' ? 'Water with grace: it ripens at once' : 'Water your crop: it ripens sooner'),
  harvest: (g) => (g.params.far ? `Walk back: your ${crop(g.params.crop)} rots in ${secs(g.params.secs)}` : g.variant === 'rotting' ? `Reap the ${crop(g.params.crop)} before it rots` : `Your ${crop(g.params.crop)} is ripe: swing over it`),
  home: () => 'Walk back to your field',
  queen: (g) => QUEEN.arrived(g.params.key),
  grow: (g) => `${crop(g.params.crop)}: ripe in ${secs(g.params.secs)}. Swing.`,
  offer: (g) => (g.variant === 'finish'
    ? `${g.params.here ? 'Offer here' : 'Offer at a basket'}: ${count(g.params.points, 'point')} finish the step`
    : `${g.params.here ? 'Offer here' : 'Offer at a basket'}: ${g.params.points ? count(g.params.points, 'point') : 'a few points'} for the castle`) + (g.params.double ? ` (${crop(g.params.double)} counts double)` : ''),
  sell: (g) => (g.params.porter > 0 ? porterSay(g) : g.variant === 'want' ? (g.params.here ? `${crop(g.params.crop)} pays double here: sell it` : `${hamlet(g.params.market)}: ${crop(g.params.crop)} pays double${g.params.dist > 0 ? `, ${pacesWalk(g.params.dist)}` : ''}`) : g.variant === 'here' ? 'Sell your bag' : g.variant === 'first' ? `Sell your first harvest at a ${NAMES.market}` : g.params.weedsOnly ? `Sell your weeds at a ${NAMES.market} (${g.params.value})` : `Sell your bag at a ${NAMES.market} (${g.params.value})`),
  buySeeds: (g) => (g.params.here ? `Buy ${seed(g.params.crop)}s here` : `Buy ${seed(g.params.crop)}s at a ${NAMES.market}`),
  blessing: (g) => (g.variant === 'inside' ? 'Keep swinging. Her light fills your can.' : 'Walk into her light and swing'),
  help: (g) => `Water a neighbour\u2019s ${crop(g.params.crop)}`,
  // where it came from is in the line: the first mention of a find is a goal "from nowhere" otherwise (np23 038)
  relic: (g) => (g.params.here ? 'Offer it here' : `${g.variant === 'key' ? NAMES.key : NAMES.relic}, found by your swing: take it to the church`),
  upgrade: (g) => (g.params.here ? `Buy the ${NAMES.upgrades[g.params.kind]} upgrade here` : `Upgrade your ${NAMES.upgrades[g.params.kind]} at a ${NAMES.market}`),
  rank: (g) => `${count(g.params.toGo, 'point')} to ${NAMES.ranks[g.params.rank + 1]}`,
  restore: (g) => (g.variant === 'church' ? `Take your relic or key to the church: ${notWhole(g)}` : g.variant === 'basket' ? `Offer your crops at a ${NAMES.market}\u2019s basket: ${notWhole(g)}` : `Grow crops to offer: ${notWhole(g)}`),
};
// The porter, on the line whenever he stands at the player's field: the two prices side by side, so that it reads as a choice (the button beside it says his price)
const porterSay = (g) => `${hamlet(g.params.market)} pays ${g.params.value}, ${Math.round(g.params.dist / 100)} s away. The porter takes it here for ${g.params.porter}.`;
// E, or a tap on the goal line, when there is no walk to make: the line says why (np33 077: E did nothing for 39 s)
const HAND_GOALS = ['swing', 'harvest', 'grow', 'blessing', 'plant', 'water', 'help'];
export function walkNowhere(g, take = null, touch = false) {
  if (!g) return 'Nothing to walk to.';
  const head = g.target ? 'You are there.' : 'Nothing to walk to.';
  if (touch) return HAND_GOALS.includes(g.id) ? `${head} Use the round button.` : head;
  const k = goalKey(g, false, take);
  return k ? `${head} ${k} does it from here.` : head;
}
// A held F that ran out of the kind it started with: which kind, and the key of the next (np33 047: it read as broken)
export const seedSpent = (e, touch = false) => `${crop(e.crop)} is spent. ${e.next ? (touch ? `Tap the seeds: ${crop(e.next)} is next.` : `Q: ${crop(e.next)} is next.`) : 'No other seeds: buy some.'}`;
export const goalText = (g, touch = false) => (g ? (GOAL[g.id] || (() => g.id))(g, touch) : '');

// The key that does what the goal asks, shown next to its line on a keyboard (a touch screen has the round button instead: UI.actions).
// A goal that is a walk shows E; a bag worth selling or offering shows G or O, which walk to the nearest market and do it there;
// the rest show the key of the action. `walk`: the goal's place is out of reach (game.goalIsWalk).
const GOAL_KEYS = { swing: 'Space', harvest: 'Space', grow: 'Space', blessing: 'Space', plant: 'F', water: 'F', help: 'F' };
export function goalKey(g, walk = false, take = null) {
  if (!g) return '';
  if (g.id === 'sell') return 'G';
  if (g.id === 'offer' || (g.id === 'restore' && g.variant === 'basket')) return 'O';
  if (g.id === 'relic' && g.params.here) return 'G';
  if (walk) return 'E';
  // a tool goal whose tool is not in hand: the cap is the key that takes it (F uses only what is in hand)
  if (take !== null && GOAL_KEYS[g.id] === 'F') return String(take + 1);
  return GOAL_KEYS[g.id] || '';
}
// F with nothing to do for the tool in hand, while the goal line wants another tool: one line says which, and its key.
const HAND_VERB = ['swing', 'plant', 'water'], TOOL_WORD = ['the scythe', 'seeds', 'the can'];
export function handNothing(tool, want, touch = false) {
  const first = `Nothing to ${HAND_VERB[tool] || 'do'} here.`;
  if (want === null || want === undefined) return first;
  return `${first} The goal asks for ${TOOL_WORD[want]}: ${touch ? 'tap it' : `key ${want + 1}`}.`;
}
// The cap says "hold F" the first time a goal can be repeated by holding F (hud.js), then never again.
export const HOLD_KEY = 'hold F';
// What the edge pointer points at, in a word: shown beside the distance, so that nobody takes it for a decoration.
export const GOAL_PLACE = { sell: NAMES.market, offer: NAMES.market, buySeeds: NAMES.market, upgrade: NAMES.market, relic: 'Church', blessing: 'Blessing', plant: 'Field', home: 'Field', queen: NAMES.queen, harvest: 'Crop', water: 'Crop', grow: 'Crop', help: 'Crop' };
// at a market's coordinates `m` ({x, y} of the goal's target), the hamlet it belongs to; `markets` is the list of {x, y} in HAMLET_NAMES order
export const marketHamlet = (t, markets) => { let best = -1, bd = 400; markets.forEach((m, i) => { const d = Math.hypot(m.x - t.x, m.y - t.y); if (d < bd) { bd = d; best = i; } }); return best; };
export const goalPlaceNamed = (g, markets) => { const p = goalPlace(g); if (p !== NAMES.market || !g.target || !markets) return p; const i = g.id === 'sell' && g.params.market >= 0 ? g.params.market : marketHamlet(g.target, markets); return HAMLET_NAMES[i] || p; };
export const goalPlace = (g) => (g ? (g.id === 'restore' ? (g.variant === 'church' ? 'Church' : NAMES.market) : GOAL_PLACE[g.id] || '') : '');


// Refusals, by what was asked and why (the codes of game.js's reasonCode, and our own before sending)
const REFUSE_ANY = {
  far: 'Too far: walk closer.',
  rate: 'Slow down a little.',
  noCoins: 'Not enough coins.',
  noShop: `Find a ${NAMES.market} first.`,
  other: 'That did not work.',
};
const REFUSE = {
  click: { out: 'Out of reach.' },
  plant: { noSeeds: 'No seeds of that kind. Press Q for another, or buy some.', plotCap: 'No plots left. Harvest one, or rank up for more.', taken: 'Something is growing there already.', noRoom: 'No free ground in reach. Walk a few steps, or press E.', noItem: 'No seeds of that kind.', blocked: 'That ground is kept clear around the buildings. Plant a few steps away.', inactive: 'The ground is not ready yet.' },
  water: { nothing: 'Nothing to water there.', already: 'Watered already. Someone else can add a second.', noItem: 'Not enough grace. Swing in the Blessing to fill the can.' },
  harvest: { notRipe: 'Not ripe yet.', notYours: 'That is not your crop.' },
  porter: { noCrops: 'The porter takes crops, not weeds. Nothing to carry.', nothing: 'The porter takes crops, not weeds. Nothing to carry.' },
  sell: { nothing: 'Nothing to sell here.', noShop: `Go to a ${NAMES.market} or the ${NAMES.church}.` },
  offer: { noRelics: 'No relics or keys in the bag. Crops go in with O.', noCrops: 'No crops to offer.', tooLittle: 'Worth less than a point: grow a few more first.', noShop: `Go to a ${NAMES.market} or the ${NAMES.church}.` },
  buy: { maxed: 'That is the best there is.', noItem: 'That is not for sale.' },
};
// On a touch screen there are no keys: these refusals name a finger's way instead
const REFUSE_TOUCH = {
  plant: { noSeeds: 'No seeds of that kind. Tap the seeds for another kind, or buy some.', noRoom: 'No free ground in reach. Walk a few steps, or tap the goal.' },
  offer: { noRelics: 'No relics or keys in the bag. Crops go in with \u201cOffer the crops\u201d.' },
};
// A purchase that cannot be paid for: what it is, what it costs and what the player has ("5 plots cost 400. You have 260.")
export function cantAfford(e) {
  const what = e.kind === 0 ? `${e.count === 1 ? '' : `${e.count} `}${crop(e.item)} ${e.count === 1 ? 'seed' : 'seeds'}`.trim() : e.kind === 2 ? count(e.count, 'plot') : `The ${NAMES.upgrades[e.item === 0 ? 'scythe' : 'can']}`;
  const verb = e.kind === 1 || e.count === 1 ? 'costs' : 'cost';
  return `${what.charAt(0).toUpperCase()}${what.slice(1)} ${verb} ${e.cost.toLocaleString('en-US')}. You have ${e.coins.toLocaleString('en-US')}.`;
}
// A walk's goal that was dropped because it can no longer be done, said in one line
export const GOAL_DROPPED = {
  sell: 'Nothing left to sell.', offer: 'Nothing left to offer.', buySeeds: 'Not enough coins for seeds.', upgrade: 'Not enough coins for that now.',
  relic: 'Nothing left to take to the Church.', help: 'That crop is out of reach now.',
};
export function refusalText(what, code, touch = false) {
  return (touch && REFUSE_TOUCH[what] && REFUSE_TOUCH[what][code]) || (REFUSE[what] && REFUSE[what][code]) || REFUSE_ANY[code] || REFUSE_ANY.other;
}

// The short notices events make
export const NOTICE = {
  harvest: (e) => `+${e.count} ${crop(e.crop)}${e.blessed ? ' (blessed)' : ''}`,
  helped: (e) => `Well watered: +1 ${seed(e.crop)}, +${count(e.points, 'point')}`,
  ripe: (e) => `Your ${crop(e.crop)} is ripe`,
  rotting: (e) => (e.far ? `Your ${crop(e.crop)} is starting to rot: ${where(e.where, 'it is at your field')}. ${secs(e.secs)} left.` : `Your ${crop(e.crop)} is starting to rot`),
  // crops that ripen out of sight: the walk back and the time they have, said once (np23: the first warning came 150 s before the rot)
  ripeFar: (e) => `${e.n > 1 ? `${e.n} of your crops are` : `Your ${crop(e.crop)} is`} ripe ${where(e.where, 'at your field')}. The walk back is ${secs(e.secs)}; ${e.n > 1 ? 'the first rots' : 'it rots'} in ${secs(e.left)}.`,
  leavingField: (e) => `${e.n > 1 ? `${e.n} of your crops` : `Your ${crop(e.crop)}`} will rot in ${secs(e.left)}, and this walk takes about ${secs(e.trip)} there and back. ${where(e.where, 'It is at your field')}.`,
  rotted: (e) => `${e.n > 1 || !e.crop ? (e.n > 1 ? `${e.n} of your crops have` : 'One of your crops has') : `Your ${crop(e.crop)} has`} rotted away${e.where ? `: ${where(e.where)}` : ''}.`,
  // a purchase, said as it is sent: seeds by kind, a tool by what its next level reaches, plots
  bought: (e) => (e.kind === 0 ? `Bought ${count(e.count, `${crop(e.item)} seed`)}.` : e.kind === 1 ? `Bought the ${NAMES.upgrades[e.item === 0 ? 'scythe' : 'can']}: it reaches ${NAMES.toolReach[e.level] || 'further'} now.` : `Bought ${count(e.count, 'plot tile')}.${e.cap ? ` You have ${e.cap} plots, ${e.used} planted.` : ''}`),
  blessingNear: () => 'Swing in her light: it fills the can with grace. Grace ripens a crop at once.',
  graceHow: () => 'Grace in the can. Water a crop with it: every 5 ripen one at once.',
  waterCut: (secs) => `-${secs} sec`,
  neighbourHelped: () => 'Someone watered your crop',
  blessedCrops: (e) => `${e.n} of your crops ${e.n > 1 ? 'were' : 'was'} blessed and ripened at once`,
  sold: (e) => (e.shop === 3 ? `A porter took the crops for ${count(e.coins, 'coin', NAMES.coins)} and set off for ${hamlet(e.where)}, in no hurry.` : e.shop === 0 ? `Sold for ${count(e.coins, 'coin', NAMES.coins)}` : `Offered: +${count(e.points, 'point')}. ${e.toNext === null || e.toNext === undefined ? 'The castle is whole.' : `${e.toNext.toLocaleString('en-US')} more for the castle\u2019s next step.`}`),
  rankUp: (e) => `${NAMES.ranks[e.rank]}`,
  restored: (e) => (e.whole ? `${NAMES.castle} is whole.` : e.works > 0 ? workDone(e.landmark, e.round) : e.stage >= e.max ? `${NAMES.castle} is whole.` : `${NAMES.castle}: ${e.stage} of ${e.max} rebuilt.`),
  restoredBy: (e) => stepsPassed(e) + (e.whole ? `The queen looked at it for a while and said nothing. That is praise.${e.works > 0 ? ` Then the works began: ${workAt({ landmark: 0, round: 0 })}.` : ` Next, the works: ${workAt({ landmark: 0, round: 0 })}.`}` : e.works > 0 ? `Work ${e.works} is done. Next: ${workAt({ landmark: e.works % 9, round: Math.floor(e.works / 9) })}.` : `Offerings did it. The land: ${NAMES.landStages[e.stage]}.`),
  graceFirst: () => 'Grace',
  wantChanged: (e) => `${NAMES.living} now pay double for ${crop(e.crop)}`,
  blessingMoved: (e = {}) => (e.inside ? `${NAMES.blessingTitle} moved here: swing` : e.paces > 0 ? `${NAMES.blessingTitle} moved: ${pacesWalk(e.paces)}` : `${NAMES.blessingTitle} moved`),
  blessingSoon: (e) => `${NAMES.blessingTitle} moves on in ${e.secs}s`,
  loot: (e) => e.items.map((i) => `+${i.count} ${itemName(i.item)}`).join(', '),
};

// What the living send: three senders (0 the parish, 1 the witch, 2 the adventurers) times five crops. They live above ground and
// know nothing of the Nether\u2019s queen: they only know that something down here grows well. One or two dry sentences each.
export const LETTERS = [
  [ // the parish: formal, a little worried
    '',
    'The parish needs Dead-nettle for the winding sheets, at twice the usual price. Deliver it dry, and by the side door.',
    'The parish will pay double for Mandrake. Kindly make sure it has stopped screaming before it arrives.',
    'We need Love-lies-bleeding for the altar, at twice the tariff. The sexton asks that it be left outside the vestry.',
    'The parish seeks Crystal Lotus for the north windows, at double. Please do not trim the petals.',
    'The parish requires Holy Punica for the rites, at twice the price. It is not to be eaten. This has been a problem.',
  ],
  [ // the witch: odd
    '',
    'I need Dead-nettle, the kind that has been walked on. Double price, and I will not say what for.',
    'Bring me Mandrake, and do not look at its face. Double price, and a favour I will forget to repay.',
    'Love-lies-bleeding, by the armful. Mine keeps lying and needs more to bleed. Twice the price.',
    'One Crystal Lotus, please, for the kettle. It is not a good kettle. I pay double.',
    'Holy Punica, three, seeds in. The cat asked for them. Twice the going price.',
  ],
  [ // the adventurers: loud, broke, in bulk
    '',
    'Dead-nettle, a full cart, double price and no questions. Ask for Tam, the one with the shield.',
    'We need a cartful of Mandrake for the dungeon. Double, but we are skint, so do not get greedy.',
    'Love-lies-bleeding, as much as you have. We lost the last lot in a pit. Double, cash on the spot.',
    'Crystal Lotus, every one you have. Double. We will argue about the share afterwards.',
    'Holy Punica, any number, at double. The party needs healing. Do not ask about the last cleric.',
  ],
];
export const letter = (sender, c) => (LETTERS[sender] && LETTERS[sender][c]) || '';

// The nine hamlets, in the order of the altars; the signposts on the roads read them.
export const HAMLET_NAMES = ['The Ferry', 'The Watch', 'Gatehill', 'Lotus Pools', 'The Muster', 'Millstead', 'Stonering', 'Dry Well', "Queen's Head"];

// ---- nearby chat (chat.js, ui/speak.js, ui/says.js): every word of it
export const CHAT_TEXT = {
  someone: 'Someone',
  overheard: 'Overheard',
  hideOthers: 'Hide others\u2019 words',
  showOthers: 'Show others\u2019 words',
  hideShort: 'hide', showShort: 'show',
  placeholder: 'Say something to those near you',
  placeholderTouch: 'Type here, or tap a line',
  send: 'Say', close: 'Close', speakButton: 'Speak',
  // the four stock lines of a phone, in the game's voice
  stock: ['Good evening.', 'Ripe here.', 'Follow me.', 'Thank you.'],
  wait: 'Not so fast. The dead are patient.',
  same: 'You said that already.',
  muted: (name) => `${name} is muted until you leave`,
  hidden: 'Others\u2019 words are hidden',
  tapToMute: 'Tap a slip to mute who wrote it',
};

// ---- round fourteen: a hold of F or a press-and-drag that ends, and why
REFUSE.plant.holdOut = 'That kind of seed is spent.';
// ---- round fifteen: a hold ends, and the true cause
REFUSE.plant.holdYard = 'The free ground here is a market\u2019s yard, and a yard cannot be dug. Step away from it.';
REFUSE.plant.holdKept = 'The free ground here is kept clear round the buildings. Step away from them.';
REFUSE.plant.holdPlanted = 'Every tile in reach is taken. Walk a few steps from the field.';
REFUSE.plant.holdRough = 'Nothing here can be dug. Walk a few steps.';
REFUSE.plant.holdPlots = 'No plots left. Harvest one, or rank up for more.';
REFUSE.water.holdDry = 'Nothing left to water in reach.';
REFUSE.harvest.reapDone = 'Nothing ripe left in reach.';

// ---- round fifteen: the visitors (visitors.js, art/visitors.js)
export const PORTER = { tag: 'Porter' };
// Queen Anastasia: where she is (said once, on the goal line, when she arrives), and the one line she has for each place (a slip over her, within 150 units, once per place per session).
// Keys: 'castle', then the nine landmarks by the hamlet's index.
export const QUEEN = {
  tag: NAMES.queen,
  at: { castle: 'the castle', 0: 'the ferry', 1: 'the tower', 2: 'Gatehill', 3: 'the lotus pools', 4: 'the Muster', 5: 'the mill', 6: 'the Stonering', 7: 'the well', 8: 'her statue' },
  arrived: (key) => `${NAMES.queen} is at ${QUEEN.at[key]}.`,
  pointer: (paces) => `${NAMES.queen}, ${pacesWalk(paces)}`,
  lines: {
    castle: 'Welcome to my humble castle! Well, my place of work. I live in the villa.',
    0: 'Ruler\'s privilege: I\'ll be cutting the line of souls again.',
    1: 'In you go. Some doors only open one way.',
    2: 'May the Silver Key guide me to the Ultimate Gate, preferably without another hour of swimming.',
    3: 'They glow white when I touch them. I\'ll take that as good karma.',
    4: 'Good day, everyone.',
    5: 'Bread flour, cake flour, whole wheat… The bread machine will be pleased.',
    6: 'Seven stones? At the Ultimate Gate, an arch was enough.',
    7: 'Ms. Clementia, please don\'t dive into the bucket this time.',
    8: 'Is this something unique because I\'m a princess now?',
  },
};
// The goal line on a long walk (10 s or more left), once per walk: the road has seeds while the scythe is held
const WALK_PLACE = { Field: 'your field', Church: 'the Church' };
export const walkHint = (place, secsLeft, touch = false) => `${Math.round(secsLeft)} s to ${WALK_PLACE[place] || place}. ${touch ? 'Hold Swing' : 'Hold F'}: the road has seeds.`;

// ---- rare finds announced (news.js): one line in the margin, told to everyone but the finder
export const NEWS = {
  items: { 6: 'Royal Flesh', 7: 'the Silver Key' },
  // "Wren found the Silver Key at Gatehill." (within 300 paces of a hamlet), else "near"
  found: (name, item, hamlet, close) => `${name} found ${NEWS.items[item]} ${close ? 'at' : 'near'} ${hamlet}.`,
  hamlet: (i) => (HAMLET_NAMES[i] || '').replace(/^The /, 'the '),
  label: 'News',
};
