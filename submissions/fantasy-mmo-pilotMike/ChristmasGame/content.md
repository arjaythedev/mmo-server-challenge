# Game catalog

Paper only. [`../Plan.md`](../Plan.md) is the server rule: ADR-011/ADR-015 give one boss at a fixed period anchor, ADR-014 makes presents a client-side presentation of the core hotspot, and ADR-017 makes scoring `terrain.txt` the open-pads map (`free 3` / `hotspot 2`, layer 0 on every cell, nine 7x7 layer-1 hotspot pads at world 2000/5000/8000, 525-unit spawn reject active). This file is the roster those identities and anchors are chosen from. Nothing here is spawned except the identity for the current 1,200-tick period. ADR-015 anchors landed 2026-12-20 (`BossAnchors`, exported as `BOSS_ANCHORS` in `web/protocol.js`); the anchor table below is live, and the hotspot remains the client present shower.

Plot notes stay in [GameIdeas.md](GameIdeas.md). If this file and the plan disagree, the plan wins.

## Boss identity

One row per period. Only the current row exists at runtime. Santa/Krampus is a phase of period 4, not a second entity.

Bosses are **defeat-driven** under ADR-018 (2026-12-20): a boss at HP 0 holds defeated for 30 ticks (1.5 s), then the next identity spawns at full HP. Trophy bosses (periods 0–3) each credit one distinct piece; once 3 distinct pieces are collected, the next spawn is Santa at the market anchor `(4600, 5400)`. A straight run is Grubnas the Goblin King → Arakokra → Medusa → Santa (The Tannenbaum is the fourth trophy boss and is skipped once the 3-piece gate is met). Defeating Santa spawns Krampus at the same anchor; defeating Krampus resets the pieces and spawns Grubnas the Goblin King. The hotspot still moves on its 1,200-tick core clock (for bots and the present shower), but it no longer selects boss identity. The reliable `0xA3` STORY frame carries the live period, phase, cast id, pieces count, and defeated flag.

| Period | Name | Anchor `(x, y)` (ADR-015) | Place | Phases | Cast id | Notes |
|---|---|---|---|---|---|---|
| 0 | Grubnas the Goblin King | `(5000, 4350)` | Open snow just south of the center hotspot pad on scoring open-pads map; layer 0 walkable | 1 | 0 | ADR-018 |
| 1 | Arakokra | `(5000, 5650)` | North valley floor open snow, north of the center pad; layer 0 walkable | 1 | 1 | |
| 2 | Medusa | `(5400, 4600)` | Frozen mere center (client tint; ice stays layer-0 walkable) | 1 | 2 | Range 150 reaches the mere's long axis and most of the short axis; do not make the mere unwalkable water |
| 3 | The Tannenbaum | `(4600, 5400)` | Tree sprite at the square center (client tint); layer 0 walkable | 1 | 3 | Fourth trophy boss; skipped once 3 distinct pieces summon Santa |
| 4 | Santa | `(4600, 5400)` | Christmas market / square (client tint); layer 0 walkable | 2 | 4 | Second phase is Krampus, cast id 5. Same entity and anchor. Santa spawns when 3 distinct pieces are held; defeating Santa spawns Krampus |

The server reads the live period index from `BossSim` and copies that row, including its anchor, onto the one boss. Do not add a row that is not a period. The hotspot does not fix the boss position; the client receives the reliable `0xA3` STORY identity and the 11-byte `0xA0` frame with no x/y, and derives the anchor from the period index and generated constants.

## Cast

Direction only. The client does not send a position. The server checks range 150 against the boss anchor (ADR-015; hotspot before). Cooldown is 10 ticks. At most one cast per player per cooldown. Hit test is a wedge from the player (`CastGeometry`); shapes also cover lane, band, circle, and annulus for later boss/monster casts.

Cast ids are ADR-013. Client opcode `0xA1` (`i16 aim`). Attacker-only `0xA2` (`u8 outcome`, `u8 hpBandAfter`). Boss telegraph advances on the one `BossSim`; fan-out of boss hits to every observer in 150 is still deferred.

## Item

The item is the core `USE` roll. The balance is still the sum of USE rewards only. There is no second inventory or second balance.

**Presents (ADR-014, client-side only).** The hotspot is presented as a shower of presents: the browser derives a deterministic field inside the ring from `HOTSPOT` and the local player's `TICK_END` position. Contact adds to a count in that browser tab only. While the local count is >0 the client sends the core `USE` (opens a present) or `CAST` (`F` at the boss), decrementing once per send; at 0 it sends neither and draws "No presents". Every `USE`/`CAST` the server receives is still handled by the unchanged server path (`USE` rolls the table below and answers `RESULT`; `CAST` is range/cooldown checked at the boss anchor). Do not add a server present counter, a present entity, a new opcode, or a reward change.

The client names the USE result in the toast and plays the existing gift flourish; do not add a new reward into the balance.

## Wizard lines (client-side only, 2026-12-20)

On the four trophy boss defeat beats (Grubnas the Goblin King, Arakokra, Medusa, The Tannenbaum) the client draws a wizard figure beside the fallen boss in purple smoke, takes the outgoing trophy, and speaks one line in a readable speech bubble. The line is chosen deterministically from the defeat state so nearby tabs show the same text; it is a client drawing only, not a second NPC, inventory, or server entity. The server credits the distinct piece, but there is no inventory or balance change. No wizard on Santa's or Krampus's defeat.

| Outgoing boss | Trophy label | Line pool |
|---|---|---|
| Grubnas the Goblin King | bell-crown | "Grubnas the Goblin King's bell-crown, for strength!", "A bell-crown from Grubnas the Goblin King!", "That's one piece closer to the summoning!" |
| Arakokra | wing-cloak | "A wing-cloak from the Arakokra, for strength!", "The Arakokra's wing-cloak, for the summoning!", "One wing-cloak, and the summoning draws near!" |
| Medusa | snake-hat | "Medusa's snake-hat, for the summoning!", "A snake-hat from Medusa, for strength!", "That's another piece for the summoning!" |
| The Tannenbaum | Tannenbaum star | "The Tannenbaum's star, for the summoning!", "A star from the Tannenbaum, for strength!", "Another piece for the summoning!" |

Shared summon lines (available on any of the four beats): "Just one more piece and he can be summoned!", "Another piece for the summoning!", "His summoning draws near!"

## Market vendors (client-side only, 2026-12-20)

Three static client-only vendor stalls sit around the square tree. Each stall is a drawing in `web/app.js` with a proximity speech bubble; the vendor is not a spawned NPC. The line is display text only and does not grant an item, open a shop, or change the balance. Proximity enters at 80 units and stays until 95; only the nearest qualifying vendor speaks. See [`../docs/client.md`](../docs/client.md) and [`docs/terrain-picture.md`](docs/terrain-picture.md).

| Vendor | Anchor `(x, y)` | Line |
|---|---|---|
| Hot Chocolate | `(4435, 5440)` | "Here's your overpriced hot chocolate!" |
| Candy Cane | `(4600, 5535)` | "Here's a candy cane!" |
| Gingerbread | `(4765, 5435)` | "Here's a gingerbread man!" |

## Not instantiated

Camps, live townsfolk, extra bosses, shops, and demo cheats stay in [GameIdeas.md](GameIdeas.md). They are not rows in the table above and they are not server entities in this phase. The three market vendor stalls above are client-only drawings with speech bubbles, not spawned NPCs, items, shop UI, inventory, or balance changes. Boss anchors are static positions, not extra entities. Present showers are a client drawing of the core hotspot, not spawned present entities. The old per-period `hotspot`-mask idea is rejected: one `hotspot` mask stays, and the boss uses the anchor table instead of the hotspot.

## Kagi prompt

Paste the block below into a new Kagi Search AI session. Attach [GameIdeas.md](GameIdeas.md) as the session context. It is flavor. Where it asks for camps, townsfolk, extra bosses, melee, or an actor per creature, do not follow it.

```
You are helping fill a paper game catalog. The attached GameIdeas.md is the fiction reference. Do not treat it as the architecture.

Hard limits:
- Exactly one live boss. It sits at its fixed period anchor from ADR-015 (Grubnas the Goblin King `(5000,4350)`, Arakokra `(5000,5650)`, Medusa `(5400,4600)` over the frozen mere, The Tannenbaum/Santa/Krampus `(4600,5400)` at the square/market). Bosses fall at HP 0 (ADR-018, defeat hold 30 ticks); each trophy boss credits a distinct piece, 3 distinct pieces summon Santa at the market anchor, defeating Santa spawns Krampus at the same anchor, and defeating Krampus resets the cycle to Grubnas. The core hotspot is the separate seeded present-shower point (ADR-014).
- Five periods, in order: Grubnas the Goblin King, Arakokra, Medusa, The Tannenbaum, Santa. Santa's second phase is Krampus on the same entity. A wizard who "collects a trophy" is a client moment (trophy bosses only), not a second NPC.
- Players hit the boss from 150 units away with a direction-only cast, at most once per 0.5 seconds. No melee ring, no aim point, no extra monsters in the fight.
- Loot is the existing USE roll (once per second). Name the rewards. Presents at the hotspot are a client-side count/input gate for client `USE` and `CAST` only (ADR-014), not a new inventory or reward. Do not invent a second inventory or a balance besides that roll.
- Fun that needs another spawned character, a shopkeeper, or a camp is out of scope. Say so and offer a cosmetic or a name instead.

Please return:
1. A name, one-sentence fiction, and a single signature cast for each of the five periods. The cast must read clearly at 150 units and must not require adds.
2. A name for period 3 that bridges Medusa and Santa, taken from the Christmas-fantasy tone of GameIdeas.md.
3. Two phases for Santa, the second being Krampus, each with a cast that is still the same cooldown and range.
4. Six USE reward names that feel like gifts or curses, with no new stats.
5. A short list of ideas from GameIdeas.md that you are deliberately not using, and the cosmetic substitute for each (a hat, a color, a cast shape).

Do not propose network protocols, Akka actors, or extra entities.
```
