# The Nether's Farm: design

The game as built: the premise and the look, the rules, the messages and the browser client.

| To work on | Read |
|---|---|
| the game's design | "Premise" to "Mechanics" |
| the browser client | "Extension messages" and "Browser client" |
| the server | "Extension messages" and "As built on the server" |

## Premise

The Nether is the realm of the undead. It has no sun and no night: a moon lights it at all times, and the
land is rich in mana. Its young queen has just taken the throne back from a bad king, and the land is a ruin.
Her people, the players, work it for her: they cut the wild growth, grow what the living cannot grow in their
thin air, sell it to three customers who live above and never come down, and offer relics to the church in
Evernight Castle's shadow. Everyone's offerings together repair the land, one visible step at a time.

The tone is dry, blunt and courteous. Nobody is sad about being dead and nobody is cute about it. Texts are short
sentences with at most one joke; the three customers write letters (the parish, formal and worried; a witch,
odd; adventurers, loud and broke).

The game is an homage to *Free Life Fantasy Online: Immortal Princess* by Akisuzu Nenohi. Stellura (the
goddess of the Nether), her Blessing, Evernight Castle, Holy Punica, Crystal Lotus, Royal Flesh and The Silver
Key come from it. The text, the pictures and the character designs are ours. Every name the player reads is in one
table, `NAMES` in `web/texts.js`.

## The look

A night print: a woodcut made from several blocks, like the chiaroscuro prints of the 1500s. It was chosen
because a plain black-and-white woodcut suits the realm of the dead but hides things, so it carries a little
colour, and because every other entry looks like a game and this one looks like a printed object.

- **The tone block** is one flat dark verdigris over the ground. It is the night, and it makes black ink and
  bone white both readable. Each hamlet shifts the tone a little, so that the ground says where you are.
- **Paper** is rare and always light: faces, spirits, moonlit edges from the upper left, and the ground inside
  the Blessing, the only bright place in the world.
- **Ink** is angular, nicked and swelling. Shade is parallel cuts. There is no gradient, no glow, no transparency
  and no grey.
- **Pigment** is flat and printed a little off the line, and a colour always means something: madder red is you
  (and the queen); a crop has colour only when it can be picked; each person in the crowd has one quiet colour.
- **Lettering** is Pirata One for the title and signs and IM Fell English for the rest, with Alegreya Sans for
  digits (the files are in `web/fonts/`, with their licences).
- **The interface** is printed margins around the world, not floating cards. Real text and buttons sit on ink
  drawn on canvases.

**The moon watches.** Its carved face sits in the margin. Its eyes point to where the Blessing is and its
eyelids sink as the minute runs out, so it replaces a compass, a timer and a line of text.

**The Blessing** is Stellura's black hand, rising from a crack in a disc of bare paper. It folds one finger
every twelve seconds, closes into a fist and is dragged under when the minute ends.

**The land shows who worked it.** Wild growth stands in patches, and every swing, yours or anybody's, cuts a
swath that stays visible until it grows back (about 90 s outside the Blessing, about 10 s inside it). When the Blessing lands, pale growth
shoots up on its bright ground and the crowd mows it down together. This is worked out in the client from
positions and the core `flags` swinging bit, so it costs the server nothing, and what a swing yields stays the
contest's odds.

**The crowd** is the thing this contest guarantees, so it is drawn to be looked at: mostly spirits, some
see-through and some solid, with skeletons and walking armour among them. Each body is derived from the
player id, with one patch of pigment. Rank shows on the body: 0 a ragged corpse, 1 a fresher one, 2 whole,
3 dressed, 4 in the castle's livery, 5 an officer of the court with a sash and a tool of office, 6 and 7 uncanny
(covered eyes, small things in orbit).

**The world.** Nine hamlets, each at an altar and each with a landmark of its own, in the order of the altars: a boat at a river
crossing, a tower, a gate on a hill, a pool of lotuses, training dummies, a windmill, standing stones, a dry well and a statue. Their names are in
`HAMLET_NAMES` in `web/texts.js`. Evernight Castle stands in the middle with the church beside it, and is rebuilt in eight steps (nine stages). Roads join the
hamlets and odd things stand along them.

## What the contest fixes, and what that means for us

| Fixed by the core | What it means for the design |
|---|---|
| One shared 10,000 × 10,000 world, 20 ticks/s, everyone walks at exactly 100 units/s | No sprinting or speed buffs. Distance is a real cost. |
| Everyone within 150 units sees everyone | Neighbours always see each other, and each other's crops if we send them. |
| USE: a server roll on a fixed 6-tier table (60% / 25% / 10% / 4% / 0.9% / 0.1%), at most once a second. The reward adds to a USE-only running total. | The scythe. The odds can't depend on location, tools or blessing. Bonuses go on top, as our own extension rewards. |
| The hotspot: radius 200, jumps exactly 3,000 units every 60 s, and the crowd chases it | Stellura's Blessing. |
| Terrain: optional map of 25-unit cells, ≤ 20% blocked, all connected | Nine altars (`terrain.txt`, a copy of `maps/lattice.txt`): nothing is blocked, and the map only says where the Blessing may land. The rules leave the hotspot's sites to the entry (a `hotspot` layer in the map), so the Blessing moves between nine altar platforms, 3,000 units apart, in a 3 x 3 square. Every jump then runs along a row or a column, and the crowd that chases it walks in a straight band instead of squeezing through a diagonal staircase, which is what made the densest ticks. Walls, rivers and mazes were tried in simulation and all made the crowd denser, so there are none. Deleting `terrain.txt` gives the open map back. |
| Spawn points are free | Random spawns spread the crowd, which helps the score. |
| Bots never send extension messages, and they get everything a human gets | Farming driven by player actions costs nothing in the benchmark. Server-driven state streamed to every player costs bandwidth and CPU per bot: avoid it. |

The score is decided almost entirely by the hotspot crowd (in the 5-minute hold, everyone has
settled into it) and by how fast the server fans positions out.

## Mechanics

**Spawning.** Every player appears at a random open point of the map, which keeps the crowd spread out. A newcomer has 6 seeds of crop 1.

**The crops.** Crop 1 to 5 are Dead-nettle, Mandrake, Love-lies-bleeding, Crystal Lotus and Holy Punica, quickest
first. The names, with every other word the player reads, are in `web/texts.js`.

**Three tools.** The scythe, the seeds and the can. Planting digs the hole and claims the tile in one
gesture; the scythe also reaps ripe crops.

**The swing (USE).** Swinging the scythe cuts the wild growth where you stand, with the core odds. It gives
one item and no multiplier, ever:

| Core tier | Weight | Core reward | Item |
|---|---:|---:|---|
| common | 600 | 1 | weeds |
| uncommon | 250 | 5 | a seed of crop 1 or 2 (coin flip) |
| rare | 100 | 25 | a seed of crop 3 or 4 (coin flip) |
| epic | 40 | 100 | a seed of crop 5 |
| legendary | 9 | 1,000 | a relic |
| mythic | 1 | 10,000 | a key |

- The core USE balance stays the player's lifetime *Offering score*. Coins are a separate currency, earned by
  selling, so spending never touches the score (that's a core rule).
- Wild growth gives seeds and a few coins; money comes from what you grow. Swinging alone earns about 36 coins a minute; six tiles of crop 1, watered, about 120 (simulated).

**The Blessing (the hotspot).** It jumps every 60 seconds between the nine altars, as the core says.
- Swinging inside it gives 2 rank points (`Balance.blessing_points`) and 1 grace, up to what the can holds (30/45/60/90 by can level).
- Watering with grace (5 a tile) takes a growing crop straight to ripe, whatever its stage, and *blesses* it until harvest: a blessed
  crop gives 8 items instead of 5. The player picks it in the message (`withGrace`).
- When the Blessing jumps, every growing crop within 250 units of the new centre is ripe at once and
  blessed, once per landing. A field beside an altar gets the landing about once in nine minutes on average, and then it pays everyone's crops there.
- Crops that ripen under her light are worth the trip: in a simulation of players who chase the Blessing against players who stay home, the chasers climb about three times faster in the first minutes and the settled farmers win later. A good player mixes both.

**Crops.** A harvest is 5 items, 8 if blessed.

| Crop | Stage (x3) | Sells for (each) | Seed costs | Rank points per harvest | Seeds back |
|---|---:|---:|---:|---:|---:|
| 1 | 10 s | 2 | 2 | 2 | 1 |
| 2 | 30 s | 8 | 7 | 3 | 0 |
| 3 | 50 s | 16 | 14 | 5 | 0 |
| 4 | 80 s | 32 | 28 | 8 | 0 |
| 5 | 120 s | 65 | 55 | 12 | 0 |

Weeds sell for 1. A ripe crop rots after 10 minutes (the tile is freed); its last quarter is flagged.

**Farming your plot.**
- Planting a free tile claims it, up to a per-player cap that grows with rank (6, 9, 12, 16, 20, 25, 30, 36)
  plus bought tiles (up to 64, the n-th costs 30 + 10n). Harvesting your crop, or letting it rot, frees the tile.
- A watering takes 40 % off the time left to the next stage, whatever the can. A stage takes at most two waterings, each by a different player; the stage still ends by time alone. Neighbours see your crops and help water them (co-op) but can't harvest them. A helper gets a seed of
  that crop and 3 rank points.
- **Tools change the gesture, not a percentage.** `HARVEST` and `WATER` name one tile and the tool's level
  decides how many are done around it: level 0 that tile, 1 a row of 3, 2 a square of 3 x 3, 3 a square of
  5 x 5. A tile that can't be done is skipped without a word. Scythe level 1/2/3 costs 200/800/3,200 coins, the
  can 150/600/2,400.

**Ranks.** One rank, 0 to 7, that others see on your body (core `flags`). Everything earns towards it:
points at 0, 20, 60, 150, 350, 800, 1,800 and 4,000. A relic offered at the church gives 60 points, a key 150.

**Selling.**
- Weeds and produce go to any of **nine markets**, one at each altar (`{2000, 5000, 8000}` squared), 217 units west and
  110 south of it, so just outside the Blessing's spots. Nobody is far from a stall.
- **Each market wants its own crop**, at double price, for 3 minutes (the same 3 minutes everywhere). Market `i` (0 to 8, the
  order of `Balance.markets/0`: altars by column, then row) wants entry `rem(tick div 3600 + 7 i, 20)` of a fixed list of 20
  (`Balance.wanted/2`, `@wants`, `@want_stride`), which the client has too, so the next ones are known and nothing is sent. At
  any moment at least four crops are wanted somewhere, and the walk becomes a choice of where. The test suite compares the list,
  the stride and the porter's divisor with `web/farm.js`.
- **A porter sells where you stand, for half** (`SELL` shop `3`, key `T`): all the produce of crops 1 to 5 in the bag, anywhere,
  for `div(value at base prices, 2)` coins in all; the double price never applies, weeds, relics, keys and seeds stay, and
  a bag with no produce is refused (`42`). Nothing but the sale changes on the server.
- Relics and keys go to the church, in the middle (5240, 5090) for rank points. The church counts everyone's
  offerings since the server started, and every `INV` carries that total, so everyone who farms sees the castle rise (the restoration stages follow it).
- **Produce can be offered instead of sold.** At the church or at any market (every market holds the church's basket) a
  farmer can offer all the produce of crops 1 to 5 in the bag: it gives rank points, one per 4 coins of its base market value
  (the market's double price never applies, and the remainder is lost), and the same points go to the castle's total.
  **Once the castle is whole, one crop counts double** (below): the one the work in hand asks for, for the castle and the rank alike.
  Weeds, relics, keys and seeds are not taken, and a basket worth under one point is refused. So a farmer who never finds a relic
  still moves the castle, and what they offer is coins they don't earn.
- Coins buy seeds, tool levels and more plot tiles, at a market. The margin's "Planted 7 of 10" is the crops planted out of the plots allowed (a harvest frees one; a rank or a bought tile adds one); a purchase says "You have 7 plots, 6 planted.", a rank-up "Plots: 9 now, the ones you bought counted." (the cap, bought plots included, the same number as the margin's: a rank-up that comes from loot raises `inv.plotCap` on the client at once), and a bought plot counts at once on the client (`inv.plotCap`, taken back if the server refuses). The rank bar reads "12 / 20 points" (a tooltip: "Rank points: 12 of 20, to Stiff Hand"), never a bare "12 / 20", which was read as bag room. The key in "Her Majesty has given you a key" is a title: no item is given, and the line says keys found go to the church. The first sale of all stays up 8 s with a second line.
- Helping a neighbour earns something: watering another player's crop gives a seed of it and 3 rank points.

**The restoration.** The church counts the rank points that everyone has offered there since the server started (`offeredByAll`). The land has nine
stages, from bare earth to restored, which begin at the totals 0, 40, 150, 500, 1,500, 4,000, 10,000, 25,000 and
60,000 (`Balance.restoration_steps`, repeated as `RESTORATION` in `web/game.js`). After the eighth the count goes on as
works of 3,000 points each (work 1 is done at 63,000, work 2 at 66,000, and so on, with no end): work n restores the landmark of hamlet
`(n - 1) mod 9`, in the order of the altars (the ferry's boat, the watch tower's bell, Gatehill's doors, the lotus pools, the Muster's dummies, the
mill's sail, the stone ring, the well's bucket, the queen's head), and from the tenth work on the same nine come round again, named "the second time" and so on
(`Balance.restoration_works/1`, `restoration_landmark/1`; the client's `WORKS` in `web/texts.js`). The client draws the castle and
the land from the total alone, and a rebuilt notice carries a small picture of the castle or the landmark.

**Each work asks for one crop**. Once the castle is whole, the work in
hand names a crop, and **that crop counts double when offered at a basket** (`SELL` shop `2`, the church's or a market's), for the castle's total and the offerer's rank points
alike: the margin says so, the offer slip and the offer goal show the doubled points, and the goal line can say to plant it. The table is fixed, by landmark
(`Balance.work_crops/0`, repeated as `WORK_CROPS` in `web/game.js`; the words, `thing` and `for`, in `WORKS` in `web/texts.js`), mixing cheap and dear crops so that
every kind of field has a work:

| Work (landmark) | Crop | The work needs |
|---|---|---|
| 1 the ferry's boat | Mandrake | caulking |
| 2 the tower's bell | Dead-nettle | bell-rope |
| 3 Gatehill's gate | Love-lies-bleeding | hinge-oil |
| 4 the lotus pools | Crystal Lotus | cuttings |
| 5 the Muster's dummies | Dead-nettle | stuffing |
| 6 the mill's sail | Love-lies-bleeding | dye |
| 7 the Stonering | Holy Punica | blessing |
| 8 the well's bucket | Mandrake | handle |
| 9 the queen's head | Holy Punica | garland |

(the second round of nine asks the same again). Nothing is sent: the client takes the work from the total it has (`game.restoration().work.crop`, `game.workCrop()`). The margin's
castle box reads "Work 2: the tower's bell" / the crop's picture and "The bell-rope wants Dead-nettle: offered, it counts double." / the bar / "2,381 points to go"; on a phone the
box keeps the picture and says "Dead-nettle: double", without the sentence. Under a market's basket button, with the work's crop in the bag, the plain-price note gives way to
"Dead-nettle counts double: it is for the bell." and the button's points and the offer goal ("... 32 points for the castle (Mandrake counts double)") are the doubled ones. While crops grow, the goal line
can name the work's crop to plant ("Plant Dead-nettle for the bell: ripens in 30s."): with seeds of it in the bag and fewer than 3 of it growing, **the work's crop wins over a market's
want** (`goals.js` `plantFor`), because a market wants a crop for three minutes and the work wants it for as long as the work lasts (500 points, many offerings), so it is the plan that
is still true when the crop is ripe; seeds to buy are that crop when four are affordable.

**The porter comes to the field.** While the goal line offers him (a sell goal whose market is 20 s of walking away or more, a bag with produce in it), a porter stands two tiles off the edge of the player's field (a free tile between), on the side away from the player and at their height, and never on a tile of it; beside the player when none of their crops is within 260 units (`porterSpot`). He is a very tall, stooped undead bearer with a wicker basket on his back, the produce in its rim (the bag's three most plentiful crops, drawn with the crop sprites at half size) and a "Porter" tag. The line sets the two prices side by side ("Dry Well pays 108, 21 s away. The porter takes it here for 54.") with the button "Porter: 54 (T)" (a phone has the button on its own row, no key); a click or tap on his figure (13 units each side) sells to him, as `T` does, but never a tile of the field under the finger: that tap is the tile's. Once the server confirms the sale he walks off towards the market at a slow pace and fades over about three seconds; an offer that lapses without a sale fades him where he stands. He is each client's own: nothing is sent or received for him, and the line says both prices every time, not only the first.

**The queen comes to see.** From the offered total alone: once the castle is whole (step 8), Queen Anastasia stands at the castle's door; after each work she stands at the landmark that work mended (`queenPlace`: the last work's hamlet, round after round), until the next work is done. She is drawn once as a sprite (madder gown, the only crown in the game, a "Queen Anastasia" tag), standing still with a slow bob, and turns to face the player; the crowd round her is drawn as everywhere else. The minimap marks her (a madder disc under a crown). For 25 s after she arrives somewhere the edge pointer points to her while she is off screen ("Queen Anastasia, 1,200 paces, 12 s"; a click walks to her and the pointer stays until the walk ends), and her arrival is the goal line ("Queen Anastasia is at the ferry.", `E` as the key; nothing for a player who joins when she is already somewhere): it holds for 20 s and for as long as a walk to her goes on, until the player is within 150 units of her, and nothing but a crop about to rot comes before it (`game.queenInput`, `goals.js`). `E` and a tap on the line walk to her and end 120 units from her, inside her slip's 150 (`game.goalWalk.id` is `'queen'`, and the chain on to a crop's tile is not made after it). Within 150 units of her a slip over her carries her one line for that place, once per place per session: the castle ("Welcome to my humble castle! Well, my place of work. I live in the villa."), the ferry's boat, the tower's bell, Gatehill's gate, the lotus pools, the Muster's dummies, the mill's sail, the Stonering, the well's bucket and the queen's head (`QUEEN` in `web/texts.js`).
**The land shows the stage where you stand** (`web/landplan.js`, `web/art/land.js`; nothing new from the server): every hamlet and road wears the
castle's stage, each keeping the earlier ones. 1 rubble heaps gone, graves upright (they lean before), roadside holes filled and their shovels stood up;
2 the wild growth near hamlets (330 units of an altar) and roads (110) in furrowed rows, 18 units apart, over an ink furrow; 3 green sprigs in each hamlet and
market; 4 moss (verdigris, only over what is already drawn) on graves, the church and every landmark; 5 low clipped hedges along the way from each altar to its
market, the first stretch of every road out of a hamlet, and either side of each stall; 6 pale roses (paper, not madder) on the hedges and rose bushes by altar
and stall; 7 the roadside lamps lit (ochre; dark before); 8 flowers round every altar. Each landmark has two drawings: worn until its own first work (the
ferry without its boat, the tower's belfry empty, the gate's doors broken, the lotus pools dry (the water stays), the dummies down, the mill's arms bare,
three stones fallen, the well's rope ending in nothing, the queen headless with her head at her feet) and mended after (`mended(landmark, works)`: works > landmark, for ever).
When a step or a work rises, the new state spreads from the player's own position in an ellipse over 3 s (things inside it are drawn new, outside old; a broken
ink-and-paper line marks the edge), after the existing castle burst. The crowd counts too, a little: every 100 swings made inside the Blessing, by anyone, add one point to the total, up to 2 points a minute
on average since the server started (`Balance.crowd_points/2`), so a farmer sees the castle's bar move between their own offerings, and a crowd of any size can't rebuild it before anyone has offered. Nothing is sent for it beyond the total that `INV`, `SOLD` and `FARM_INFO` already carry.

**The goal.** The client shows one goal at a time, chosen from the player's state (`web/goals.js`): swing,
plant, water, harvest, sell, buy seeds, swing in the Blessing, help a neighbour, upgrade, rank up, restore the
land. For a newcomer the first loop comes first: plant one seed, water it, reap it, and carry that first harvest to the nearest market; the field is planted beside that hamlet afterwards. A bag worth selling comes before planting more, and when the goal is a field out of sight, the goal leads back to it.

## Proving crops in a shared world at scale

The official bots only play the core: they never plant or water. So the official benchmark
**cannot** exercise crops in a shared world, whatever we build. Two ways to get there:

- **A. Make the core drive the crops.** For example, every USE also changes the tile it reaps, for
  everyone within view to see. The official bots would then generate real crop traffic. But at the
  hotspot, thousands of bots see each other's tiles change every second. That multiplies our
  traffic, and probably costs a large share of the score.
- **B. Crops on extension messages, plus our own "farmer bot" load test.** The contest score stays
  untouched. Separately, a dev-only load generator (in `dev/`, never submitted) connects players
  that plant and water like humans. It measures crop sync at scale, with as many farmers as
  we want. This is closer to the real game too: we can test crops with no hotspot crowd, or with
  one.

**Chosen: B.** Crops stay on our own extension messages, so the contest
score is untouched, and the real game gets a load-test tool it can keep.

## Carrying over to the real game (2^64 × 2^64 grid)

- The contest world is bounded, but the server should key its spatial index by chunk coordinates
  (a hash map of chunks, not a fixed array), so the same structure works on an unbounded grid.
- Crop state is per tile and per chunk. Sync it the way players are synced: a snapshot when a chunk
  comes into view, then changes only, to players who can see it.

## Extension messages

The farming layer. The server speaks all of these (`lib/nether_farm/farm/`), and so does the client
(`web/farm.js`), which stays inert until the server sends `FARM_INFO`: nothing here is needed for the core
to work. All opcodes are in the game range `0xA0-0xFF`, so
`tide-bot` ignores them.

**Rules that shape it**

- *One code path for bots and humans* (core rule). The server sends `FARM_INFO`, `INV` and the chunk
  snapshots to every session, bot or human, from the same code. There is no opt-in handshake. A bot
  just never sends a farming message, and ignores the ones it gets.
- *Costs stay local.* Nothing is streamed per tick. `INV` is sent when it changes (not after a swing, unless
  the rank changed: the client adds up the `LOOT`s), a chunk snapshot once when a chunk enters your view, and
  tile changes only to viewers of that chunk. A hotspot crowd on bare ground gets nothing beyond `FARM_INFO`
  and one `INV` at join. The server skips crop chunks in areas nobody farmed: a chunk with no tiles is never
  tracked or sent, for bots and humans alike, so it stays one code path.
- *Chunk snapshot, then changes* (see "Carrying over to the real game"). A chunk is 8 x 8 tiles of
  25 units (200 x 200 units). Tile coordinates are `i32` here and widen to `i64` in the real game.
- All integers are little-endian, as everywhere. Reliable lane for all of it (they are rare and
  must not be lost). Messages below are sent in the order given.

**Ids.**

| Id | Meaning |
|---|---|
| item `0..7` | `0` weeds, `1..5` the produce of crop `c`, `6` relic, `7` key |
| item `16 + c` | a seed of crop `c` |
| crop `1..5` | the five crops, by growing time |
| tool `0 / 1 / 2` | scythe / seeds / can (in hand, and `BUY kind 1`'s `item` is `0` or `2`) |
| shop `0 / 1 / 2` | any market (weeds and produce, for coins) / the church (relics and keys, for rank points) / the church or any market (offer the produce, for rank points; the work's crop counts double once the castle is whole) |
| tile flags | bit 0 dug (set on every live tile), bit 1 watered, bit 2 rotting, bit 3 blessed |
| crop stage | `0` seedling, `1`, `2`, `3` ripe |

### Client to server

Every message names its tile (`i32 tx, i32 ty`, in 25-unit tiles, `tx = floor(x / 25)`). The named tile
must be within **85 units** of the player (distance to its centre); the other tiles of a tool's pattern are not checked for reach.

| Op | Name | Payload | Effect |
|---|---|---|---|
| `0xA2` | `PLANT` | `i32 tx, i32 ty, u8 crop` | Digs the hole on a free tile, claims it and plants it; uses one seed of `crop`. |
| `0xA3` | `WATER` | `i32 tx, i32 ty, u8 withGrace` | Waters the tile and the others of the can's pattern, yours or a neighbour's (co-op). With grace (`1`): 5 grace a tile, the crop is ripe at once and blessed. |
| `0xA4` | `HARVEST` | `i32 tx, i32 ty` | The scythe reaps your ripe crops on the named tile and the others of its pattern. Frees the tiles. |
| `0xA5` | `SELL` | `u8 shop` | Within 80 units of a market (shop `0`), of the church (shop `1`), of the church or a market (shop `2`): sells everything that shop buys. Shop `1` takes relics and keys for rank points and the castle (60 and 150), at the church only (a market refuses it with `40`). Shop `2` offers the produce of crops 1 to 5 for rank points and the castle, no coins; once the castle is whole the work in hand's crop counts double (`SOLD` carries the doubled points). Shop `3`, a porter, anywhere (no reach check): sells the produce of crops 1 to 5 for half the base price in all, rounded down; `SOLD` answers with shop `3`. Shops above `3` are `40`. |
| `0xA6` | `BUY` | `u8 kind, u8 item, u16 count` | `kind` `0` seeds of crop `item`, `1` the tool `item` one level up, `2` plot tiles. Within 80 units of a market. |

| `0xA8` | `CHAT` | `str text` | Says something to the people near you: 1 to 120 bytes of UTF-8, at most one in 2 s (40 ticks; sooner is `REJECT` 43), and not the same text twice in a row. A malformed one (empty, over 120 bytes) is ignored like any extension message. |

(`0xA1` is not used by the client: a message with that opcode is ignored like any unknown one.)
Each action sits on a limit of **10 per second** per player (extra ones get `REJECT` 43), on top of
the reference server's 256 packets per tick.

### Server to client

| Op | Name | Payload | To / when |
|---|---|---|---|
| `0xA0` | `FARM_INFO` | `u8 version` (2), `u64 offeredByAll` | Everyone, once, right after `WELCOME`. Turns the farm UI on. |
| `0xA1` | `INV` | `u64 coins, u16 plotCap, u16 plotUsed, u8 rank, u32 points, u32 pointsNext, u8 scythe, u8 can, u8 grace, u8 n, n x (u8 item, u32 count), u64 offeredByAll` | You only: after `FARM_INFO`, then whenever a field changes, except after a swing or a helper's reward (those are `LOOT`s) unless the rank changed. The core `RESULT` balance stays the Offering score and never changes with coins. |
| `0xA2` | `CHUNK` | `i32 cx, i32 cy, u16 n, n x (u8 idx, u8 crop, u8 stage, u8 flags, u32 owner, u32 nextTick)` | When a chunk with any tile first touches your 155-unit view. `idx = ly * 8 + lx`; free tiles are left out. Chunks with no tiles are never sent (unknown means free). |
| `0xA3` | `CHUNK_DROP` | `i32 cx, i32 cy` | A chunk you were sent has left your view (with a few units of hysteresis). Forget its tiles. |
| `0xA4` | `TILES` | `u32 tick, u16 n, n x (i32 tx, i32 ty, u8 crop, u8 stage, u8 flags, u32 owner, u32 nextTick)` | Changes to tiles in chunks you hold, in the tick they happened. `crop 0` with no flags means the tile is free again. Stage changes, including a blessing by grace or by the Blessing landing, arrive here too. |
| `0xA5` | `LOOT` | `u32 useSeq, u8 n, n x (u8 item, u16 count), u16 points, u8 grace` | You only, right after the `RESULT` for `useSeq`: what the swing gave (one item, and inside the Blessing 2 points and the grace actually gained). Also after a `HARVEST` tile with `useSeq = 0` (items, the crop's points) and for a helper's reward (a seed and 3 points). The server decides the seed coin flips. |
| `0xA6` | `SOLD` | `u8 shop, u32 coins, u32 points, u64 offeredByAll` | You only, after a `SELL`: the coins (market) or the points (church, or an offering of produce: shop `2`, coins `0`), and what everyone has offered at the church. |
| `0xA7` | `CHAT` | `u32 fromId, str text` | Everyone in the speaker's view (150 units in, 155 out) and the speaker, when someone says something. Bots are sent it like humans; bots never say anything. |
| `0xA9` | `ANNOUNCE` | `u32 finderId, u8 item, f32 x, f32 y, str name` | Every connected player but the finder (bots too, like chat), when a player who has planted at least once finds the Silver Key (item 7) with a swing: the finder's id and name (at most 16 bytes), the item and the position of the find. At most one every 5 s server-wide: a find inside the cooldown is not announced. The client names the hamlet nearest `x, y`. Reliable lane. |

**Nearby chat** (`lib/nether_farm/chat.ex`). Nothing per tick and nothing per swing; a line costs work only when it is said. The text is cleaned
on the server: valid UTF-8 only, control, bidi and zero-width characters (`Cc`, `Cf`, line and paragraph separators) become spaces, spaces
collapse, a blank line or a repeat of the speaker's last line is dropped without a word. The speaker's shard (phase 1) checks the rate
(`:nf_chat_last`, `{id, tick, text}`, rows only for people who have spoken) and reads the speaker's view set; the ids go to the `Chat`
process, which finds each one's shard and slot in `:nf_where` (`{id, shard_pid, slot}`, one insert per join) and sends each shard the
frames as `{:farm_out, ...}`, queued like a stripe's. Above 1,500 frames in a tick a line goes to the speaker and 100 others. Both tables
are swept of ids that left every 30 s. There is no world channel, so a line never travels farther than 155 units.

**Rare finds announced** (`lib/nether_farm/announce.ex`). Only the **Silver Key** (the core's mythic tier, 1 swing in 1,000; a relic is 9
in 1,000 and would be told every few seconds at 20 farmers swinging once a second, so it is not announced), and only when the finder has
planted at least once (`Farm.State.planted`, set by the first plant; bots never plant, so a load test never gets one). In the shard, on a
USE the core accepted, `Play.rare_find/1` reads the swing's tier and that flag (two pattern matches); only on a key does the shard read the
position and cast `Announce.found/5` and go on. The `Announce` process keeps the cooldown (5 s server-wide by the monotonic clock: a find inside it is dropped,
not queued), selects every row of `:nf_where` (the chat's table) but the finder's, and sends each shard its frames as `{:farm_out, ...}`,
which the shards already queue for the next tick. A key is one swing in a thousand and a player swings at most once a second, so the news costs
nothing at any size of crowd. The client (`web/news.js`) puts one line on an ink strip at the top right, six seconds each, at most two waiting: "Wren found
the Silver Key at Gatehill." ("near" when the find is over 300 paces from every hamlet); the finder's own client shows its find notice instead, which says the others hear of such a find once the finder has planted (`UI.rareFirst` 5; not a promise that this one was told, since the 5 s cooldown can swallow it).

`nextTick` is the server tick when the crop reaches its next stage (or rots, once ripe), so clients
can draw a growth bar without more messages. `owner` is the player id (0 for none).

**Rejects.** Core `REJECT(op, reason)` is reused, `op` being the client opcode that failed.
Extension reasons start at 32: `32` too far, `33` not your tile (or no tile), `35` tile occupied or blocked,
`36` no such seed, crop, tool or grace, `37` not ripe, `38` nothing to water, `39` plot cap reached, `40` no
shop in reach, `41` not enough coins, `42` nothing to sell, `43` rate limited. Only the named tile of a
pattern can bring a reject.

**Core `flags` byte** (in `STATE` and `TICK_END`, game defined): bit 0 swinging the scythe (set for
the 20 ticks after your last `USE`), bits 1-3 rank (0-7), bits 4-5 tool in hand (0 scythe, 1 seeds, 2 can).
It stays within the bits the native code accepts (at most `0x3E` above bit 0). Bots have these too, from the same code.

Growth times, prices, ranks and plot caps are balance, all in `lib/nether_farm/farm/balance.ex`.

### As built on the server

The server speaks every message above (`lib/nether_farm/farm/`). Where the rules were silent or ambiguous
this is what the server does; the numbers are all in `Farm.Balance`.

**Who owns what.**
- *The player* (coins, items, rank points, grace, plot count, tool levels, the rate bucket) lives in its shard,
  in `Player.farm`: 13 fields, and a new player's state is one literal built at compile time that all of a
  shard's players share until they act. The rank is computed from the points. Everything that needs only the player is checked
  there: reach, rate, plot cap, seed in the bag, grace, coins, shop distance, terrain. What a request costs (a plot and a seed, grace) is
  taken at once and said so with an `INV`; a stripe's reject gives it back and says so with another `INV`.
- *The tiles* belong to 8 **stripes** (`Farm.Stripe`, one process each). A chunk `{cx, cy}` belongs to
  the stripe `phash2({cx, cy}, 8)`, so one tile is always changed by one process: two shards asking for
  the same tile in the same tick are answered in the order their requests arrive (the first gets it,
  the second a `REJECT 35`).
- *Chunks* are a map keyed by `{cx, cy}` inside the stripe (never an array), and only chunks that hold
  tiles are in the native set (`farm_chunk/3`, `c_src/p1_core.c`) the shards poll.

**How a change reaches the sessions.** Each shard looks at where its players are every 4 ticks (one
native call, `p1_touch`; while no chunk holds a tile it is a single load): a chunk of the set within 155
units is an *enter*, a held one past 170 units (or gone from the set) is a *drop*. The shard sends the
events to the stripes that own those chunks. The stripe answers an enter with the `CHUNK` snapshot and
registers the viewer `{shard, slot, id}`; it sends the `TILES` of a tick once per chunk to the shards
that hold viewers, and the `CHUNK_DROP` itself, so a drop is always after the changes before it
(messages from one process to another arrive in order). The shard puts the frames on the session's
events, which the next phase 1 hands to the native session like any other frame. Nobody waits for
anybody: shards and stripes only `send`, so a slow stripe delays crops, never a tick.

**Growth.** A planted tile has one entry in the stripe's due set (a stage change; at ripeness the rot
warning and the rot). A stripe wakes for the earliest entry and does nothing in between: a crop's stage
is a function of the tick, and only a stage change, a watering or a rot produces a `TILES`. Stages are
10-120 s each (three of them, then ripe), a ripe crop rots after 600 s (`rotting`, flags bit 2, from the last 150 s).

**The Blessing landing on fields.** A stripe that holds tiles keeps one more entry in its due set, at the next
period boundary (`1200k` ticks). It replays the hotspot's seeded path itself (`Chunks` holds a `Hotspot` made from the same
seed and terrain as the coordinator's, and seeks it to the period), and at the landing it looks at the tiles of the
square around the new centre and ripens every growing crop within 250 units at once, blessed. A stripe with no tiles
queues no landing, so an empty farm costs nothing, and nothing in it makes a tick wait (the coordinator is not asked).
`test/farm_chunks_test.exs` checks that the stripe's position equals the coordinator's for six periods, on the open map and
on a map where the hotspot's draws miss.

**Tools' patterns.** The shard turns one `HARVEST` or a plain `WATER` into one request per tile of the pattern (the named
tile first, then the others row by row from the top left, tiles outside the world left out) and the stripes answer each: a tile
that can't be done says nothing. A watering with grace is one request that walks the same order: the shard takes the grace of as
many tiles as it holds (5 each, at most the pattern's), and the stripes pass the request from tile to tile (each stripe does the
tiles it owns in a row, then sends it to the next tile's stripe). Each growing crop met is ripened and uses one tile's grace; a tile
with nothing growing costs nothing and doesn't count, so a 3 by 3 can with grace for 2 ripens the first two growing crops of its
nine tiles. The last stripe tells the shard what was left, which is given back; if nothing in the pattern grew the answer is `38`.

**Where the rules were open.**
- *Watering.* A watering takes 40 % off the time left to the next stage and sets bit 1 until that stage ends. A stage
  takes **two** waterings by two different players (the owner and a neighbour: that is the co-op), never the same
  player twice (`38`). A ripe or empty tile has nothing to water (`38`). A grace watering is not one of the two (it ripens the crop whoever has watered it, but not a ripe one);
  it needs 5 grace (`36` otherwise), and ripens as many growing crops of the pattern, in the order above, as the grace pays for (`38` if none grows).
  A helper (not the owner) gets a seed of that crop and 3 points, with grace or not.
- *Rejects.* `32` too far, and a tile outside the world; `35` PLANT on a tile that is taken or blocked terrain;
  `33` HARVEST of a tile that is free or another's, `37` HARVEST of an unripe crop, `36` PLANT without that seed (or a
  crop that does not exist), WATER with grace but under 5 grace, and BUY of something that does not exist or a tool already at the
  top, `39` the plot cap (PLANT) or the limit of bought tiles (BUY), `40` too far from the shop, `41` not enough coins, `42` nothing
  to sell, `43` over 10 actions a second (every farming message counts, a refused one too). Order of checks: `43`, `32`, then
  the kind's own (PLANT: seed `36`, terrain `35`, cap `39`).
- *BUY.* `kind 0`: `item` is the crop id `1..5` (a seed of it), `count` seeds. `kind 1`: `item` is `0` (scythe) or `2` (can),
  one level up (the count is ignored). `kind 2`: `count` plot tiles, `item` ignored. All of it at a market. A count of 0 does nothing.
- *Tools.* The **tool in hand** (`flags` bits 4-5) is the tool of the last action: scythe after a USE or a HARVEST, seeds after
  PLANT, can after WATER. `flags` bit 0 is set from the tick of a USE for 20 ticks; bits 1-3 are the rank.
- *Rank.* Swinging in the Blessing gives 2 points; harvests, helping and the church give the rest. `pointsNext` is the next rank's
  threshold (4,000 at the top). A rank change is told with an `INV`, and the shard sets the flags from it (also after a harvest).
- *Selling.* A market buys items `0..5` at the prices of the table, double for the crop *that market* wants at the tick of the sale (`Balance.wanted(tick, i)`, `i` the market whose reach holds the player); a porter (shop `3`, anywhere, any tick) takes items `1..5` for `div(value at base prices, 2)` coins, no double, refused with `42` for no produce; the church
  and any market (shop `1`: `near_shop?/2` is the church's reach or a market's) buy items `6` and `7` for points, and an offering (shop `2`) takes items `1..5` for `div(value at base prices, 4)` points (`Balance.offer_divisor`), refused with `42` when that is 0; **the work's crop is valued twice in that sum**: `Farm.Play` reads `Offerings.total()` before adding (only for shop `2`), and only when `Balance.restoration_stage(total) >= 8` doubles the value of item `Balance.work_crop(restoration_landmark(total))` (`Balance.work_crop_at/1`), so before the castle is whole nothing changes, and the double is the same points for the rank (`gain`) and the castle (`Offerings.add`); the market's coin price and the porter never double it; the points of both go to the total all shards share (`Farm.Offerings`: one atomic, plus `Balance.crowd_points(swings, seconds up)` from a write-concurrent counter that every swing inside the Blessing adds 1 to; not kept across
  a restart). Seeds are not bought back.
- *LOOT.* A USE sends `LOOT(useSeq, [(item, 1)], points, grace)` and nothing else (14 bytes). A HARVEST tile sends `LOOT(0, [(produce, 5 or 8), (seed, 1) for crop 1], points, 0)` and an `INV` (the plots used changed).
- *`TILES.tick`* is the tick the stripe flushed in. A freed tile is `crop 0, stage 0, flags 0, owner 0, next 0`.

## Browser client (`web/`)

Plain ES modules and canvas drawing, no build step and no image files (only three font files). `index.html` is served at `/`
by `crates/bridge`, which also carries the WebSocket at `/ws`. The game's rules live in `game.js` with no DOM,
so they run in Node tests; the drawing and the interface only read it and listen to its events.

| File | Role |
|---|---|
| `index.html`, `style.css` | The page: join screen, the margins (moon, map, money, rank, tools, goal), the market slip, help, the lost-connection screen |
| `app.js` | Wires the pieces together and runs the loop |
| `net.js` | Frame codec and the connection (splits the byte stream into frames) |
| `world.js` | Constants, the places (church, castle, altars, markets), the optional terrain map, the movement rule |
| `chat.js`, `ui/says.js`, `ui/speak.js` | Nearby chat: what was said and who is muted (no DOM); the paper slips over heads (at most 5 in a crowd, newest and nearest first, 4 s and 60 ms a character, 8 s at most, no fade, a bar in the speaker's colour and madder red for you; a click or tap mutes its speaker); the box (`Enter` opens, `Enter` sends, `Escape` closes, no game key acts while typing; a phone's speak print beside sound and help opens the panel with the text field first (hint "Type here, or tap a line", the keyboard stays down until the field is tapped) and the four stock lines under it, each a single tap that sends and closes), the margin's "Overheard" (last 5 lines, 40 s) and the "hide others' words" switch kept in `localStorage` |
| `farm.js` | The farming protocol: the numbers of the rules, decodes every extension message, keeps the tiles and the bag; inert until `FARM_INFO` arrives |
| `game.js` | The whole state and the rules of the client, with no DOM: prediction, swings, actions, the Blessing, wants, the restoration |
| `goals.js` | The one current goal, picked from the state |
| `texts.js` | Every word the player reads and every name (`NAMES`, `UI`, `GOAL`, the letters, `HAMLET_NAMES`) |
| `input.js` | Keyboard, mouse and touch turned into intentions |
| `hud.js` | The interface around the world: the margins, notices, help, the keyboard play of the market |
| `panels.js` | How the help page, the market's slip and the phone's seed list open and close: plain functions, tested |
| `view.js` | The drawing: camera, ground, wild growth and its cuts, tiles, the crowd, the Blessing, the places |
| `sound.js` | WebAudio sounds and a quiet ambient pad, all synthesised, driven by the game's events; created on the first click or key |
| `art/ink.js` | The primitives of the print: palettes, seeded noise, knife-cut shapes, the sprite cache |
| `art/chars.js`, `art/people.js` | The dead (skeletons, spirits in shrouds) and how they are dressed, ranked and cached |
| `art/crops.js` | The five crops in five stages, with blessed and rotting looks |
| `art/ground.js`, `art/growth.js`, `art/cuts.js` | The tone block and paths and ponds; wild growth; the map of cuts and their regrowth |
| `art/blessing.js`, `art/hand.js` | The disc of bare paper and Stellura's hand |
| `visitors.js`, `art/visitors.js`, `ui/visitors.js` | The two visitors drawn from the client's own state: the rules (where the porter stands, where the queen stands, the road's hint; plain functions, tested in `dev/web-test/visitors.test.js`), the two figures (baked once into sprites), their state, tags and the queen's slip |
| `art/places.js`, `art/props.js` | Evernight Castle in nine stages, the church, altars, hamlet landmarks; stalls, fences and other props |
| `landplan.js`, `art/land.js` | The land's answer to the castle: what each stage draws, when a landmark is mended, the ring that spreads from the player (plain functions, tested in `dev/web-test/land.test.js`); hedges, sprigs, rubble, roses, flowers and the ring itself |
| `ui/ink.js`, `ui/paper.js` | The interface's pigments and the printed plates behind text and buttons |
| `ui/moon.js`, `ui/prints.js` | The watching moon; small woodcuts for the margins (coins, crops, relic, key) |
| `ui/market.js`, `ui/join.js` | The market and church handbill; the join poster and the lost-connection screen |
| `fonts/` | Pirata One, IM Fell English and Alegreya Sans, with their licences |

**Controls** (the client acts only once the server has sent `FARM_INFO`; without it the plain core game is playable).

| Input | Does |
|---|---|
| WASD, arrows, the stick | Walk. A click or tap on the world never walks |
| Space | Take the scythe and swing it (harvests the ripe crops of yours in reach); held, it swings as often as the core allows. **It reaps the tile the white box is on** when the pointer holds it (`game.pointedHarvest`), not the best tile in reach: `E` then `Space` reaped the box's neighbour. **A swing on the way does not end the goal's walk** (it goes on to where it was bound; every other walk ends with the hands' work) |
| `1` `2` `3`, a click on a tool slot | Scythe, seeds, can. `Q`, or a tap on a seed, picks the next kind. **The hand changes only by these and by Space or the Swing button (the scythe).** Neither `F` nor the goal moves it, and a click on the world always uses what is in hand |
| `F`, the action button | **`F` uses what is in your hand; the goal tells you which tool to take.** One press is one action, however short or long the finger stays: one tile, or one pattern for a tool that has one. It acts with the hand's tool only and never changes it, on the goal's own tile when the goal asks for that same tool and the tile is within reach, else on the best tile near the one ahead: a free tile for a seed, a growing crop for the can; the scythe swings, at the ripe crop whose pattern holds the most ripe crops in reach; a held scythe swings the moment it is ready (every 1.06 s, the core's cooldown), not on the hold's 330 ms beat. A held swing (held `Space`, `F` or the mouse with the scythe) takes the nearest ripe crop of the player's in reach each time (the pattern that holds the most when it is a 3 by 3 or 5 by 5), so it goes on to the next one when the first is gone, and swings at bare ground only when none is in reach; the tile a click began on does not outlast its crop. **With the scythe, the line on a ripe crop out of reach and none in reach, `F` and the round button walk to it** (the `E` walk, ending within reach) instead of swinging at weeds and saying "Out of reach". The same for a plant goal whose free ground beside the player's own field is out of reach (the tile ahead would start a second field), and for the can with nothing in reach to water and a crop that wants water within 150 units: the press walks, and a hold plants or waters nothing until the walk ends. It never sends an action the client knows the server would refuse. With nothing to do for the hand's tool in reach, one line says so and, when the line wants another tool, names it and its key ("Nothing to water here. The goal asks for seeds: key 2."; `handNothing`; the player-facing texts never say "the line"); nothing is sent. Selling, offering and the porter stay on `G`, `O`, `T`. Held for 450 ms it repeats about three a second with the same tool until the hand changes or the key is released (the goal line changing does not stop it). **A held plant keeps the seed kind it started with** (`hold.seed`): when that kind runs out the hold stops and says "That kind of seed is spent." once, and never spills into another kind. **A hold never sticks on a tile it was refused**: a tile under the pointer that is taken, has nothing to water or was watered already is left, and the hold goes on to the next valid tile in reach (a free tile for a seed, a crop that wants water for the can). A hold that ends says why, once, and the cause is the true one (`game.noRoomWhy`, `holdSaysWhy`): "The free ground here is a market’s yard, and a yard cannot be dug. Step away from it." only when the free tiles in reach lie inside a market’s yard (the market's 70 units), "The free ground here is kept clear round the buildings" for the church, an altar or the castle, "Every tile in reach is taken. Walk a few steps from the field." when crops cover it, "Nothing here can be dug" when the ground is not walkable, "No plots left. Harvest one, or rank up for more." at the plot cap, and "Nothing left to water in reach." for the can. The server refuses a plant only for reach, no seed, the terrain or an occupied tile (35) and no plots (39); the yards are the client's rule. A purchase that adds a kind of seed to the bag makes the next `2` take it, waiting up to 1.5 s for a target (a crop just planted, a spent token) before it gives up. Any other refusal ends it at once. A seed picked in the tray or with `Q` wins over the goal's seed |
| a click, a tap or a drag on the world | On a tile within reach (77 units; the server's is 85, `Balance.reach`), use the tool in hand there, once; held for 450 ms it repeats about three a second, and dragged onto another tile it acts there. The pattern always holds the tile clicked: the can's is moved, as far as it still covers that tile, to where it reaches the most crops; the scythe cuts a pattern around a ripe crop that holds it. A tile the tool cannot act on says why in one line (a growing crop clicked with the scythe: "Not ripe yet.") and nothing happens elsewhere. Farther away, only the tile is framed and "Out of reach." is said, **except on one's own ripe crop or one that wants water, within 400 units: the tap walks there (ending inside the safe reach) and reaps or waters it on arrival** (`game.walkToOwnCrop`; the scythe or the can is taken for it) |
| `V`, Shift | Grace on or off, said plainly in a notice ("Grace on: watering ripens crops at once, 5 grace each." / "Grace off: watering only shortens the wait. The grace is kept."; under 5 grace: "Grace 3 / 45: a crop takes 5" on the margin, and the notice adds what you have); Shift inverts it for one action |
| `E`, a tap on the goal line, a click or tap on the edge pointer | Walk to the goal. **The walk keeps its destination** (`game.goalWalk.dest`): the place the line named when the walk began, wherever the line points on the way (a crop in sight, another market, "plant here", nothing); it ends within the goal's `arrive` distance of that place (the field's walk 60 paces from the field's middle, which is the biggest block of the player's crops and remembered tiles: `game.fieldBlocks`). The Blessing alone is followed to where it is now. **A walk ends in reach of what the line wants:** when it arrives and the line has become a tile goal (a ripe crop, a plant tile, a can) that is still out of reach and within 400 units, the walk goes on to it, up to twice (a walk to the field's middle ended 2 to 3 tiles from the nearest crop). Where the goal's tile is already in reach, `E` and the goal line take the tool the line asks for (nothing else is left to walk to). The "Ripe, but out of reach" line is not said while a walk is under way. A touch on the thumb stick ends it like a key. ****A walk keeps the goal it started for** (`game.walkKeep`, `goals.keepGoal`): when `E`, a tap on the line or `G` starts a walk for a sale, an offering, seeds, an upgrade, a relic or key, or a neighbour's crop, the line keeps that goal while the walk goes on and for 8 s after it, whatever would pre-empt it (another goal, a snub for a stall) except a crop about to rot. It ends when the player does something with it (a sale, a planting, a watering, an offering), takes the keys, the stick or the map, or the goal can no longer be done (the bag emptied, the coins gone): then the line says why in one line ("Nothing left to sell."). **A walk goal holds** (`holdWalkGoal`): once the line shows a place to walk to (the field, a market, the church) it keeps it for 20 s against another such goal unless the player plants, waters, harvests, sells or offers, or has arrived. A walk by itself, whoever started it (`E`, the map, `G`), ends as soon as the player plants, waters, swings or touches a movement key or the stick; the first one says so once. The goal line keeps its market while another is less than 150 units nearer (`stickyMarket`), so that the pointer does not flip on the way, and the edge pointer is not drawn for a tile goal (plant, water, harvest, help) closer than 300 units: the frame on the tile marks it |
| a click on the moon | Walk to the Blessing |
| a click or tap on the castle line in the margin | With ripe crops of the player's within 320 units (a phone's screen), walk nowhere: "Your ripe crops first" (and, when the goal line says to reap, walk to them). Else with a relic or key in the bag, walk to the church (the only place that takes them; it ends any walk already under way); else with crops worth a point or more, walk to the nearest market (its basket takes them; nothing is offered until the player presses the button); else walk nowhere and say in one notice how the castle is rebuilt, or, once the castle is whole, the work in hand ("Work 2: the tower's bell. 500 points to go. ...") |
| `G` | Sell at the market in reach, or offer relics and keys at the church; far from a market, walk to the one the goal line names (`game.sellMarket`) and sell on arrival; with only relics and keys in the bag (no weeds, no crops), or relics when the church is nearer than the market, walk to the church (`game.shopPlace`); a bag with weeds or crops goes to the market, **except that a key, three relics, or any relic within 1,500 units of the church (or nearer than the market) goes to the church first**. At a market `G` sends `SELL` shop `0` only: relics and keys stay in the bag |
| `T` | A porter: sell the crops of the bag where the player stands, for half the base price (`SELL` shop `3`; no walk; weeds stay). The goal line shows it beside a sell goal when that market is 20 s of walking away or more ("Porter: 43 (T)", a button on a phone), and the porter himself comes to the field (below) |
| a click or tap on the porter | Sells to him, as `T` does: on his figure only, and a tile of the player's field (crop or bare) under the finger wins |
| `O` | Offer the bag's crops (`SELL` shop `2`) at the market's basket or at the church, in reach; far from a market, walk to the nearest and offer on arrival; the church counts when it is nearer than every market, or the bag holds only relics and keys (`game.shopPlace`). At a market it offers crops only (shop `2`). (`H` stays the help page) |
| `B` | Open the market with the keyboard (Tab, Enter; the slip's lines are its buttons, for a touch screen too); far from one, walk to the nearest. Escape closes the slip |
| `M` | Sound on or off |
| `H`, `?` | Help (again, `Escape`, the cross or a tap outside closes it) |
| the minimap | Marks the queen with a madder disc in a paper ring, a paper crown on it, once the castle is whole (below). A mouse click or drag walks there; a finger on a touch screen only looks: held for 400 ms it walks (and follows the drag) and says what it walks to ("Walking to your field.", the market's hamlet, the church, the Blessing, or "Walking there."), a tap says "Hold your finger on the map to walk there" and goes nowhere. Within 7 pixels (a finger: 14) of a mark (a market, the church, your field, the Blessing, the queen) it walks to that place. It marks the markets, the church and your own field: the field is a madder square in a bone frame, ploughed in rows, drawn from the remembered field (`game.home`) even when none of its crops is in sight |
| the wheel | Zoom |

On a touch screen a thumb stick walks, and one round button does what `F` does, with one difference for the scythe: **with ripe crops of the player's in reach, one press reaps them all in turn** (`game.pressReap`, `runReap`: one swing per core cooldown, about 1.06 s, the nearest or the richest pattern first), and its label says so, "Reap all in reach (6)", then "Stop (4 left)". It stops when none is left in reach ("Nothing ripe left in reach."), when the stick is touched or a walk starts, or on another press; with nothing ripe in reach it is the plain "Swing". Its label otherwise (Swing, Plant, Water) always names the hand's tool, the tool a tap on its box took. When the goal line wants a tool that is not in hand (plant, water, help), the line shows a small picture of that tool in place of a key; tapping its box takes it. No text on a touch screen names a key (`refusalText(what, code, touch)`, `UI.walkFirstTouch`, the tool boxes' number caps are hidden). The phone's first screen shows the goal line alone: the coins and rank appear with the first harvest, the Blessing's words with the first harvest or when it is near, the castle box with the first sale or a bag worth offering (`panels.firstScreen`, classes `calm-*` on the body). The
layout is the same ink and paper, narrowed.

**Panels** (the rules are in `panels.js`, with no DOM, and tested).
- *The help page* is a layer over the whole picture: nothing underneath is touched while it is open (the keys that act are ignored, held swings are let go; only `Escape`, `H`, `?` and `M` pass). **A walk goes on while it is open** (the goal's, the map's, the moon's: the page is read on the way; no menu, slip, seed list or speak box ends a walk). It is a wide sheet in columns (about 300 units each, up to 1,100 wide), so that all the rows are in view without scrolling from a 1280 x 720 window up; a narrower window gets fewer columns, a phone one. It never overflows: on a desktop the sheet ends above the bottom strip, and its text scrolls as soon as it is open (the wheel anywhere on the page, the arrow keys, PageUp and PageDown, Home and End, a drag); an ink "More below" bar at its foot shows while rows lie under the edge, and a click on it scrolls a page.  It closes with the cross at its corner, a tap or click outside the sheet, `Escape`, or `H`/`?` again. On a touch screen it lists what a finger does (stick, round button, the three boxes, a tap on a tile, the map, the moon, the castle box, the goal line, a stall, the speaker), never a key.
- *The slip* (market or church) has a cross at its corner. A tap on the ground closes it on a phone; on a desktop a click on the world acts as ever. A tap on a stall (64 units around its middle) or the church opens its slip within reach; on a phone, out of reach, it walks there and the slip opens on arrival. The slip opens only when asked, on a desktop as on a phone: at the end of a walk to the place (`E`, `G`, `O`, the map, the goal line), on a click or tap on the stall or church, with `B`, or with its tab; never because the player tended a field beside a stall. On a desktop it ends above the bottom strip and scrolls, so the goal line stays readable. A closed slip stays closed while the player stays in reach, and comes back with its tab ("Open market", "Open church"), a tap or click on the stall or the church, or `B`. On a phone the slip opens only when the player walked to the place for it (a goal-line walk, the castle line, the map: an automatic walk whose end is that stall or the church, `game.walkDest`) or tapped the stall or its tab, never because the way led past a stall, and never while a swing or a press is held; it also waits for the player to stop, it always opens at its top (Sell and Offer in view), opening the help page stops any walk, and while it is up the picture moves so that the player stands above its top edge, not under it.
- *The seeds in hand* are the highest crop the bag has seeds of (`game.takeBestSeed`): when they are taken (`2`, a tap or click on the box, `F` taking them for the goal) and when seeds come or go while they are in hand, unless the player picked a kind (`Q`, the tray: `seedChosen`), which holds until that kind is spent. Seeds just bought change nothing. The plant goal names that same kind (`bag.bestSeed`) and keeps its "double at <market>" or "for <work>" wording only when the wanted crop is the kind in hand; a held `F` that spends a kind keeps the hand on it until it is let go.
- *The seed list* of a phone is opened by a tap on the seeds' box and goes with the choice of a kind, any other tool, the round button, and any walk. A tap on a tool box always takes that tool (on a desktop a second press of the seeds takes the next kind). On a desktop the list follows the seeds in hand.
- *A press of the round button* either does something visible or says in one line why not: a refusal says what, "The scythe is not ready yet" / "Not so fast" when it did nothing and no refusal was put up, and a swing that cut nothing (no loot came back for it: a swing that cut weeds cut something) while one of the player's ripe crops lies within 150 paces but out of reach says "Ripe, but out of reach. Step closer."
- *The Blessing on a phone:* under the moon's countdown, two short lines: the distance in paces, and "Tap the moon: go" when the ring can be reached with 15 s to spare, else "Too far this time". The moon walks there either way.

The client loads the terrain named by `<meta name="terrain" content="/data/terrain.txt">` in `index.html` (`build.sh` copies the entry's
`terrain.txt` there), draws the altar platforms and uses it for prediction, and otherwise assumes the open map.
The countdown under the moon reads "moves in 0:26": the time until the Blessing leaves for another place. The line under it gives the distance and says "Go." only when the ring can be reached with at least 15 seconds of Blessing left to swing in (walking is 100 paces a second); it turns on at 20 seconds and off below 15, so that it does not flicker while the player walks. Otherwise it says "Blessing: 615 paces. Too far. Next in 0:41." (the phone's hint says "Too far. Next in 0:41" too), so the player knows to try again when it moves. The margin shows "Castle: n of 8 rebuilt" with a thin bar to the next step and "N to go" (on a phone, "Castle n of 8" on a small ink plate under the sound and help buttons); a click on it does what the table says. When the castle's total rises without the player (others' offerings, and the crowd's swings in the Blessing), a paper tick shows for a moment at the end of its bar; there is no notice. The castle's eighth step is the biggest moment: a slip of its own (key `whole`, 16 s, nothing replaces or pushes it out) with the castle whole in its picture, "Evernight Castle is whole." and the queen's one line, a larger burst and a doubled chime; the margin says "The castle is whole" for 20 s before it names the work in hand. A jump across the eighth step (an offering that also begins the first work) is told the same way (`restored.whole`).
The goal has no marker on the ground when it is in view: the frame is the only mark (a goal that acts on a tile out of reach gets the same frame on that tile; a market or the church none), and a goal off screen gets one pointer at the screen's edge with what it points at and the distance ("Market 840"), the hand of the goal line on an ink disc. The pointer is clickable (pointer cursor, a tooltip) and walks like `E`; only its disc takes a tap (the box round it and its label let the tap through to the ground). It keeps clear of the player's own field tiles on screen (slid along the edge to the nearest free spot, `panels.edgePointerSpot`, hidden when none is) and is hidden while the seed list is open. A frame is always on the tile the next action will hit (under the pointer when it is in reach, else where `F` acts): heavy ink with a paper line. The rest of the tool's pattern (a row of 3, 3 x 3, 5 x 5) is lighter: a thin ink line round the tiles it acts on, dashes round those it only covers; a refused tile is dashed in the rot colour. With the scythe the frame is on the ripe crop whose pattern reaches the most ripe crops. A second click on the seeds in hand takes the next kind of seed.
Watered soil is blue with rows of paper ripples and one drop, or two after a second watering; dry soil is cracked and pale. The ground around stalls, altars, the church and the castle is drawn as worn paving, and the client refuses to plant there, so that no crop hides under a building.
**The slips.** A buy button the coins do not cover looks unavailable (the hatched paper) but still answers a press with one line of what it costs and what the player has ("5 plots cost 300. You have 260."; plots cost 40, 50, 60... each, `game.cost`). The market slip has two actions under the want: "Sell everything: V coins (G)" and "Offer the crops: P points (O)" with a line that the church's basket gives points and no change (a point takes 4 coins' worth, `OFFER_DIVISOR` in `farm.js`, the server's `Balance.offer_divisor`; the test suite compares the two). P is `floor(value of the produce of crops 1 to 5 at base prices / 4)`: the doubled price, weeds, relics, keys and seeds count for nothing. When the crops are worth under a point the action is a quiet line ("These crops are worth less than a point"), and none is sent. The church slip has "Offer all n relics and keys: V points (G)" and the same crop action (O), and always says what it takes ("The church takes crops, relics and keys, and nothing else."). Under the castle's picture it says how many points are left to the next step, and, under "Offered by everyone", that the crowd's swings in the Blessing count too, a little. **The slip never changes its layout while it is open:** both buttons, the basket note and the double price's closing line always hold their place and size, and go flat and quiet (or blank) when there is nothing for them, so a harvest or a sale never moves a row under the pointer. The sell button names what it sells: "Sell everything" when the bag holds crops, "Sell the weeds: 6 coins" when it holds only weeds. Each seed row shows under the crop's name how long it takes to ripen unwatered ("ripe in 1m 30s": three stages, from `CROPS` in `farm.js`).
**The slips (client only).** *Plot prices:* the plot row shows the next plot's price (it rises by 10 with each plot bought: 40, 50, 60...) and a line under it says what five cost in all and that "Each plot costs 10 more than the last." *Market names:* a slip is titled by its own stall ("Millstead market", the nearest, which is also the margin's); a signpost reads as a direction ("To Gatehill": it stands near the hamlet it leaves and names the one the road goes to); the letter on the slip is about the crop the slip shows (when the running want is too short to grow, the slip shows the next one and the letter used to name the ended one). *What the points bring:* under the offer button, "230 points: Tidy Skeleton now (16 plots); the castle's next work in 270 more." (`game.brings`: the rank the bag's points reach, or the next one and how many more points, with the plots then; the castle's next step or work, now or in N more; with nothing to offer it reads "Points: Stiff Hand in 12 more (9 plots); ..."). Words only; the rates are the server's. *The queen's mark:* the minimap's crown is a mark like a market: a click within 7 pixels (a finger: 14) walks to her and says "Walking to Queen Anastasia."; so does her edge pointer. *A phone's seed list* names each seed, one row each (icon, name, count).

**The field and the hands (client only).** *The field stays where it was:* harvested tiles are plain ground to the server, so the client remembers every tile it has seen as the player's own with a crop in it (`game.fieldMem`, key to wall-clock time, kept in `localStorage` under `nf.field.<name>` so a reload keeps it). The bare ones (`game.fieldGaps()`) are drawn as ploughed ground at half strength inside the player's red string, so the field keeps its shape after a harvest; the plant goal (`fieldEdge`), `F` (`suggestPlantTile`) and a tap fill them before any other ground. A tile is forgotten when another player's crop stands on it, after 45 minutes, and the oldest bare ones go beyond the plot cap (at least 6). *The porter's tap* takes only his figure, and a tile of the field under the finger is the tile's (`game.isFieldTile`). *A held swing keeps a walk going:* the phone's Swing held, a held `F` or `Space` no longer stops a walk to a map point or the moon (only a goal walk survived a swing before); a single tap on Swing still stops it. *"Ripe, but out of reach"* waits for the server's answer to the swing (a ping and a little more) and is not said when the swing found anything: the weeds a held swing in the Blessing cuts were a miss to the client, which only knew the swing reaped no crop. *A held `F` never changes the kind of seed:* when the kind it started with runs out the hold stops, and the hand stays on that kind until the key is let go (the goal's fallback to a kind that is left, `refreshGoal`, waited for it).

Notices: an offering says what it gave and what the castle still needs ("Offered: +12 points. 180 more for the castle's next step."); when it rebuilds a step that notice is replaced by "Offerings did it", and a step rebuilt by others is announced the same way. Grace is announced the first time it is gained ("Grace in the can. Water a crop with it: every 5 ripen one at once."), the Blessing the first time it is within reach ("Swing in her light: it fills the can with grace. Grace ripens a crop at once."; not to a returning player), and the first relic says what the church does with it (the first of each rare find holds its slip, so a second find in the same swings does not push it out; the goal line for a relic or key says where it came from: "The Silver Key, found by your swing: take it to the church"). These lessons wait until no other notice is on show and come one at a time, each with its second line; a lesson asked while the Blessing was within reach is dropped if the Blessing has moved by the time it would show (it showed "Stellura's Blessing" alone, 3,168 paces from it) and is asked again the next time it is within reach. When one offering passes several steps of the castle, the notice names each ("3 steps in one offering: weeds in rows; a few green things; moss on the walls.") and stays on longer. On a phone a notice or a rank-up is drawn above the market's slip, never under it, and the rank-up stays 5 s there; the rank's name has the whole width of its plate, the points under it, and a long name gets a smaller letter ("Keeper of the Garden Key"). Every purchase gives one notice, said as it is sent ("Bought 5 Mandrake seeds.", "Bought the Scythe: it reaches a row of 3 now.", "Bought 5 plot tiles."). A watering that is sent shows the seconds it took off as an ink figure over its tile ("-4 sec", in the digits font so that it is never read as "-4 8"; with grace nothing: the crop is ripe at once).
**Rot.** The server sends only the tiles near the player, so the client remembers each of the player's crops that leaves the screen's reach, with the tick at which it rots (for one still growing, the latest it can). In the last quarter of `ROT_SECS` (the visible crop's flag, or the clock for a remembered one) a notice says where the crop is ("Your Mandrake is starting to rot: it is at your field, 260 paces north-east. 1m 10s left.", or "at your field by The Ferry" within 300 units of a market) and the goal line says "Walk back: your Mandrake rots in 1m 10s" with the field as its place. Two earlier warnings, once per crop: when a remembered crop ripens while the walk back takes 40 s or more ("Your Crystal Lotus is ripe at your field, 4,600 paces west. The walk back is 46s; it rots in 8m 40s."), and when a walk begun (the goal's, G, a map tap) would keep the player away longer than a remembered crop has before it rots (the walk there, 45 s at the far place, and back to the crop). Crops that qualify together share one notice. When it rots, the notice says what and where ("Your Mandrake has rotted away: your field by The Ferry."; several: "3 of your crops have rotted away: ...").
**The goal line and the basket.** Never before the first sale. After it, the first time the bag's crops are worth 3 points or more and the player has never offered crops, the goal is to offer that bag ("Offer your bag at the church's basket in any Market: 15 points for the castle, no coins"; with the key `O` when a basket is in reach, else `E` walks). After the first offering the goal suggests it only when the bag's points would finish the castle's next step ("the bag is worth 50 points, enough to finish the castle's next step"; the slip's basket note says points count the plain price, not the double); otherwise the bag is sold. A relic or a key makes its own goal ("Royal Flesh, found by your swing: take it to the church"; a key always, three relics or one within 1,500 units of the church). At the last rank the goal is, by what the bag holds: "Take your relic or key to the church" (the only reason the goal ever names the church), "Offer your crops at a Market's basket" (the nearest market), or "Grow crops to offer" with no place. While crops grow, the goal's waiting line gives the time to ripe for every crop ("Holy Punica: ripe in 5m 40s. Swing."); an upgrade the player can pay for comes before it.
**Names** show over the five people nearest to you, on paper tags. In a crowd your own figure is drawn last, solid red, with a red ring on the ground and a red arrow above it, and a small paper tag reading "you" on the arrow; the same tag shows over the head for the first minute of a session, whatever the crowd; behind a tower, a wall or the hand it is drawn again on top, with the arrow.
The market names what an upgrade reaches ("Scythe: a row of 3"), not a level. A harvest or a grace watering shows at once as a guess that follows the server's order; a tile
ripened by a guess goes back to what it was if the server has not confirmed it within three seconds.
The server's refusals show as a short sentence chosen by the operation and the reason code (`texts.js`, `refusalText`).

**The goal line's key cap (keyboard only; a phone has the round button).** `E` for every goal that is a walk (its place out of reach: `game.goalIsWalk`), `G` for a sell goal and `O` for an offer goal or the castle's basket line (they walk to the nearest market and do it there), `G` for a relic at the church, else the action's key (`Space`, or `F` when the goal's tool is in hand; when it is not, the key of the tool to take: `2` for seeds, `3` for the can; `game.goalToolToTake`). The first time `F` can be held to repeat (a plant or water goal, once the player has used a tool), the cap reads "hold F" for 7 s, and never again (`localStorage` `nf.holdTold`). **Fields grow as a block.** `F` (and the plant goal's tile) take the free tile in reach with the most of the player's own crops around it (a side counts three, a corner one), the tile ahead breaking ties and being the choice when none is near: the 3 by 3 and 5 by 5 tools then cover a block, not scattered tiles. **While any of the player's crops on the screen has a free neighbour, the plant goal is that neighbour** (`game.fieldEdge`): in reach, the best of them; out of reach, the nearest, and the line is a walk ("here" only when the tile is in reach, `goals.js` and `goalTile` use the same 77 units); ground near the player (or beside the remembered field within 300 paces) is for a player with no crop on the screen or a closed field. **A sale is put off** while a crop of the player's ripens before the walk to the market could end and within 20 s (`ripeBeforeMarket`): the line says to wait (swing, water, plant); a walk to sell that is already under way is never called back. **Rare finds** (the rare seed, the Royal Flesh, the Silver Key) each say once, the first time, what they are for (a long slip, 6.5 s); the tier is the highest of the loot's items. **Grace** shows its state on the margin's line ("Grace 17 / 45, on" or ", off" once the can holds 5; under 5 only "Grace 3 / 45", the tooltip says a crop takes 5: the longer line was cut off in the bar), and the can's button is struck through when it is off. The edge pointer's label writes a distance as the margin does ("Market 1,179 paces"). Keys typed while a button of the market slip has the focus: `G` and `O` still sell and offer, as the slip's buttons do. "Walking to the market at ..." (a `B`, `G`, `O` or castle-line walk) is taken down as soon as the slip opens. The can's pattern lies ahead of the player: the notice for buying a can says so ("The can wets the ground ahead of you, not round you. Face the crops."), and a bigger can's first watering says it once if the purchase was not seen.

**The road's hint.** A goal walk (E, a tap on the goal, G) with 10 s or more left and the scythe in hand says, for 8 s and once per walk, that the road has seeds: "31 s to Dry Well. Hold F: the road has seeds." (a phone: "Hold Swing"). It is not said again to a player who has swung on a walk once in the session (`game.walkSwung`). A held scythe never stops the walk, and a held swing takes the next ripe crop of the player's own in reach without turning the walk back to the field.

**The queen, the field and the words (client only).** *The queen reachable* (see "The queen comes to see"): a click on her pointer hid it without walking. *"Your field" is the biggest block* (`game.fieldBlocks`, `homeField`): the player's crops in sight, their crops out of sight (`game.away`, with their ripeness from when they were last seen) and the remembered bare tiles (`fieldGaps`) are linked when they lie within 4 tiles of each other; a block scores 3 for a ripe crop, 2 for a growing one and a quarter for bare ground, plus 4 for the block the mark is at already (so that it does not flip between two of nearly the same size). The goal line's "Walk back to your field" and the minimap's field mark (`game.home`) follow the best block, not the newest planting. *Bare remembered ground reads apart from seedlings*: it is drawn as furrows only, straight on the ground, with no tile and no green (`Crops.drawBare`), where a seedling keeps the tile's colour and its sprout. *A movement key stops every walk*, as the help says: an `O` or `G` walk, the map's, the goal's (`syncDir` in `input.js`, `wantDir` in `game.js`; a real session checks it). *`E` is never silent:* a tap on the goal line and `E` go through `game.pressGoalWalk`, and with no walk to make one line says why ("Nothing to walk to. Space does it from here.", "You are there. G does it from here."; a phone: "Use the round button."). *Walk times:* wherever paces are shown for a walk the player might take they carry the seconds at 100 paces a second ("1,297 paces, 13 s": the Blessing's line under the moon, the edge pointer, the queen's pointer, a market's want in the goal line); a distance in a rot notice keeps paces alone, since the notice names the walk's time itself. *The wheel* scrolls the market's slip while one is open and has more below, wherever the pointer is (`wheelGoesTo` in `panels.js`), and zooms the map otherwise. *Goal texts never cut:* the offer goal is shortened ("Offer at a basket: 220 points, enough for the castle's next step"); a test holds every goal text to 88 characters, two lines of the desktop's goal box (a phone's wraps freely). *A held `F` stopped by a spent kind says so* on the goal line for 6 s as well as in a notice: "Mandrake is spent. Q: Love-lies-bleeding is next." (a phone: "Tap the seeds: ..."; with no other seeds: "No other seeds: buy some.").

**The interface (client only).** *One interface scale*, `ui` (`ui/scale.js`): `clamp(min(width / 1800, height / 900), 1, 2.5)` in steps of 0.05, always 1 when the window is 700 wide or less. 1280 x 720 is 1, 1920 x 950 is 1.05, 2560 x 1271 is 1.4, 3840 x 2000 is 2.15. The page (`#hud`, the join and the lost-connection screens) keeps its own units: it is `width: 100% / ui` and grown by `transform: scale(ui)` from the top left, so offsets and sizes in the page stay local and `getBoundingClientRect` stays in screen pixels. Every canvas is backed by `ui` times the screen's own density (`paper.js density()`, at most 4) and drawn again when a resize changes it (the plates, the nine-slice pictures, the icons, the moon, the map, the seal, the pointers). The text on the world canvas (names, floaters, watering figures, the "you" tag and arrow, the chat slips and the visitors' tags and slip) grows by the same factor, and so do the boxes a click on a slip lands on; the world's own zoom is untouched. The edge pointers take the world's screen position and divide it by `ui` to sit in the page. *The margin is in flow* (desktop): the moon, the countdown, the Blessing's lines, the map, the market's want, the castle's box and Queen Anastasia's line follow each other in one column and the plate grows with them, "Overheard" below it, so no line can run into the next whatever its length. A phone keeps its placed layout. *Queen Anastasia has a line* in the margin once she is about, "Queen Anastasia: the castle" (or the landmark), with her crown; a click walks to her (`game.walkToQueen`). Before the castle is whole the castle line's title and the notice of a click with nothing to offer say that she comes when it is. The minimap's mark is bigger. *The goal line starts with the word "Next"* (title face) where the pointing hand was; the hand stays on the edge pointer. *The rank's name has the block's whole width* (22 px, 17 px on a phone, never shrunk or cut) with the points under it, beside the bar; a phone's rank plate grows to two lines for the longest names and the goal line moves down with it. The rank-up vignette is 430 wide.

**Choosing where to sell.** Each market's want is shown where the choice is made. The margin's line names the nearest market's: its crop's picture, two lines that say what it is: "The Ferry pays double" and "for Dead-nettle, 2:41" (desktop only; a phone has no margin line). The minimap puts an ochre coin over every market that wants a crop in the bag (`game.marketsWanting`). The market's slip says "<hamlet> wants", with that market's crop, the next two there, and the price doubled for it. The sell goal's market is `game.sellMarket`: the nearest (with `stickyMarket`'s 150 units of stickiness), unless a market that wants the bag's best crop (the produce worth most at base prices) is within **1.5 times the nearest's distance** (once chosen it is kept to 2 times), and its want outlasts the walk by 5 s (every market's want changes at the same tick); then the goal reads "The Muster: Pepper pays double", targets that market, and `G` and `E` walk to it. Standing at a market, the nearest is the market, so nobody is walked on. **The porter's offer:** when the sell goal's market is 20 s of walking or more away (2,000 paces) and the bag holds produce, the goal line carries a button beside the key cap, "Porter: 43 (T)" (no key on a phone), that sells the crops at once; the goal itself still points to a market, because walking pays more (a porter pays half of the base price, a market the base price or double). `T` works anywhere, with or without the offer; the notice reads "A porter took the crops for 43 coins and set off for The Ferry, in no hurry." (the nearest market). **The porter is said once** (`goals.js` `say`): on the first sell walk of 20 s or more the goal line itself says it, with the price against the walk's ("Lotus Pools: 96 coins, 21 seconds away. Press T: he takes the crops here for 24, half."; on a phone "Tap Porter"; the button stays beside it), for 9 s on screen, then never again (`localStorage` `nf.porterTold`; using the porter counts as told). The price is half, never the doubled one, so that it reads as a choice.

**A want that is on and one that is coming** are worded so that they cannot be confused: "double now, 2:53 left" against "double in 0:14, for 3 min", in the margin ("Gatehill: double" over "Dead-nettle in 0:14, for 3 min", or over "Dead-nettle now, 2:53 left"), the slip, its tooltip and the plant goal ("Plant Mandrake: Gatehill, double in 2:10, for 3 min.").

**Planting for what will be wanted** (`web/wants.js`). The client knows every market's wants (`wantAt`), so while the field grows the goal line names a crop to plant now: one with seeds in the bag whose ripening (three stages: 30, 90, 150, 240, 360 s) plus the walk (100 paces a second, markets within 3,100 units) falls inside a want of the running period or the next three, starting no more than 90 s after the crop ripens, and fewer than 3 of that crop already growing; the best crop that fits, at the nearest market ("Plant Mandrake: Dry Well, double in 2:10, for 3 min."; "double now, 2:40 left" when the want is on). It is the plant goal (`F` and `E` act on it as on any), after the field is planted up to 6 as well as before, and only with free plots and never before the first sale. **No want is advertised that ends before its crop could ripen from now** (`wantView`): the margin's line, the slip's want and the tooltip show the next want that can be met with when it starts and how long it lasts ("Mandrake, double in 2:10, for 3 min") when the running one is too short for any crop the player does not hold or has growing in time. Seeds to buy at the market the player stands at are not planned for.
