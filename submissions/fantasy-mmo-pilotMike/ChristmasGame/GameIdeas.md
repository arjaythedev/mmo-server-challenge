# Game Ideas
It's Christmas season coming up, so this fantasy mmo will have a Christmas thing, but it needs an over-arching plot.
So! In additional to the various monsters and such, there will be some number of big boss fights (say, 3). At the end
of each fight, a wizard appears and collects something from the fallen monsters to summon Santa! Santa can have 2 or 3
stages and will turn into Krampus for his final stage, marking the end of the game.

As for the project, there will be two planning components: the ideas for the gameplay itself and how to structure the
code within the Actor pattern.

**This file is fiction, not Phase 2 law.** Server rules win: [`../Plan.md`](../Plan.md) ADR-011–018, [`content.md`](content.md), [`../docs/client.md`](../docs/client.md). Camps, shops, cheats, and a second live wizard NPC are not spawned in this phase.

## Accepted directions (2026-12-18 paper; ADR-018 landed 2026-12-20; see `Plan.md`)

- **Presents at the hotspot (ADR-014):** the core hotspot is drawn in the browser as falling presents. Contact adds to a tab-local count, and the client sends `USE` or `CAST` (`F`) only while it holds presents (one per send; "No presents" at 0). The server `USE`/`CAST` paths and balance are unchanged; no server-side present entity or inventory.
- **Boss locations (ADR-015):** the boss is anchored by period at `(5000,4350)` Grubnas the Goblin King on open snow south of the center pad, `(5000,5650)` Arakokra on open snow north of the center pad, `(5400,4600)` Medusa over the frozen mere, and `(4600,5400)` The Tannenbaum / Santa / Krampus at the square/market. The hotspot remains the present shower. Landed 2026-12-20: the boss, period floor, cast range, `Engaged`, and boss frame use the period anchors; the hotspot stays server-seeded for presents.
- **Layered valley (ADR-016):** a town spawn floor on layer 0, layer-1 buffer, layer-2 hotspot/present field >525 units away, and locked layer-3 crag with a layer-1 trailhead. This gives new players a spawn away from the hotspot. Landed as a fixture; the 525-unit legal-spawn reject remains active.
- **Open-pads scoring map (ADR-017):** scoring `terrain.txt` is now an open walkable world (`free 3` / `hotspot 2`, layer 0 on every cell, 0 blocked), with nine 7x7 layer-1 hotspot/present pads at world 2000/5000/8000 (3,000u spacing), a 3x3 mask-9 locked-layer patch for `REJECT 17`, and the 525-unit spawn reject active over the open floor. Local published-binary ramps scored 15,000 (10k start, cap) and 18,000 (14k start; 19,000 FAIL). The layered valley remains a fixture.
- **Defeat-driven final battle (ADR-018, 2026-12-20):** bosses fall at HP 0 and hold defeated for 30 ticks (`hpBand 0`, no damage or piece credit during the hold). Trophy bosses (periods 0–3) each credit one distinct piece; 3 distinct pieces summon Santa (period 4 phase 0) at the market anchor `(4600,5400)`. A straight run is Grubnas the Goblin King → Arakokra → Medusa → Santa; The Tannenbaum is the fourth trophy boss and is skipped once the 3-piece gate is met. Defeating Santa spawns Krampus (period 4 phase 1) at the same anchor; defeating Krampus resets the pieces and spawns Grubnas the Goblin King. Reliable `0xA3` STORY carries period, phase, cast id, pieces, and defeated; the hotspot 1,200-tick clock no longer selects boss identity and remains the core hotspot/present clock. No inventory, second balance, or wizard server entity.
- **Wizard piece grab (client-side, 2026-12-20):** on the four trophy boss defeat beats (Grubnas the Goblin King, Arakokra, Medusa, The Tannenbaum), the client draws a flat-path wizard beside the fallen boss in purple smoke, takes the outgoing trophy, speaks one seeded line in a readable bubble, and vanishes. No wizard on Santa or Krampus. No server NPC or balance change; the server credits the piece count only.
- **Christmas market vendors (client-side, 2026-12-20):** three static vendor stalls and proximity speech bubbles at the square: Hot Chocolate ("Here's your overpriced hot chocolate!"), Candy Cane ("Here's a candy cane!"), and Gingerbread ("Here's a gingerbread man!"). This is market dressing only: no live NPC, shop UI, purchase, inventory, chat, or balance change.

The Deferred fiction below is now largely implemented by ADR-018 (HP death, distinct trophy pieces gating Santa at 3, Krampus on Santa's defeat, cycle reset on Krampus's defeat). The client wizard drawing remains cosmetic; there is still no inventory, second balance, or spawned wizard NPC.

## Deferred fiction (recorded history; implemented by ADR-018 on 2026-12-20)

1. **HP death.** Implemented: bosses fall when HP reaches 0 and hold defeated for 30 ticks before the next identity spawns (ADR-018). The core hotspot clock still advances independently for bots and presents.
2. **Wizard pieces.** Implemented as a server piece count per defeat cycle plus the client-side wizard drawing. There is still no inventory or second entity; pieces are a bitmask on `BossSim` and a count on the reliable STORY frame.
3. **Santa unlock.** Implemented: Santa spawns when at least **3 distinct** trophy pieces have been collected.
4. **Krampus on defeat.** Implemented: defeating Santa spawns Krampus at the same anchor; defeating Krampus resets the cycle to Grubnas.

## Game components or areas
## World
What sort of terrain types should there be? Should it be always snowy since it's christmas themed? Towns could have Christmas
decorations and creatures, including enemies, could have little christmas hats. This would reduce the amount of terrain additions a bit,
and snowy ground could be mixtures of partial snow and full snow coverage, with grass appearing underneath, and towns can have
their roads be nice stone cobble that's not covered in snow.

### Towns
There will be NPCs and places where players can buy items or rest to restore their health.
Perhaps Santa in one of his stages will fly on his reindeer to a town dropping gifts, which could be items or bombs.

There could also be an arch where there are a couple of nearby goblin camps causing problems, but when they are defeated
the Goblin king spawns with a small army for revenge.

Decorations? Lanterns, fences around houses, stalls for shops and shop keepers. They can get free hot-cocoa.
What about a christmas market? Perhaps Santa in stage 2 could fly off and start his attacks near the christmas market?

## Terrain
I'll need to investigate how layers work and such in the game, but terrain can be normal, like grassland or high grass,
shallow and deep water, hills and mountains that are difficult terrain and reduce walking speed, and flying.

## Bosses
Bosses could be at different levels, such as town/small area boss, mid tier or region boss, and level/high tier boss, which is Santa.
Bosses will also be bigger in size based on their type.

## Game plots
### Goblin King
Near a few towns are some goblin camps that are cleared out. When they are removed, a goblin king will spawn in the area
with a small army or various goblin types and strenghts that will need to be cleared. Perhaps the fall of the goblin king, as
a mid-level boss, could be an additional component for the "wizard" to appear, capture, and disappear.

### The Arakokra
There is a mid tier boss up in the mountains. It can fly, avoiding melee attacks, and when on the ground it can grab and throw boulders
for AoE attacks. I need to think of other things that it can do.

### Medussa/Leviathan Hybrid
This is a water based battle, which would require flight, magical items that allow walking on water, or a boat to reach.
She can do attacks like summoning ocean creatures like piranhas and sharks, or maybe drop snakes out of her hair that will attack players.
She could also cause a tidal wave in certain directions that would affect players. For air assaults, she could maybe do things like
cause a weather storm that would be difficult terrain for players but not her creatures, causing lightning area damage, and perhaps hail
for AoE.

### Perhaps one more boss idea, like a swamp creature??

### Santa/krampus
The final summon. Santa can:
- throw gifts from has big bag that could be helpful items, harmful items, or bombs.
- do a line attack where he summons his reindeer and sled, then launches forward in a line, then hops off as they disappear
- can summon elves and other winter themed creatures, can create a "winter wonderland" of bad weather

As Krampus:
- I need to find what sort of things would fit the idea of Krampus
- he could summon woodland creatures, attach with vines out of the ground

## Items and Equipment
Players will have access to various fantasy weapons and armor, spells, and items like potions, as well as some status inducing AoE's,
perhaps such as poison, or something that can create a difficult terrain temporarily.

Players will have a hotbar of actions they can perform and items that they can use, with the ability to use the number pad to invoke them.
Left and right click can be primary and secondary actions as well. Clicking will repeat the last action until they change it. This can
change when they have the option to use something instead of say, attacking it. Or using something can be a key, like E or something.

Items and abilities can have a cooldown before next use. Perhaps enemies will use their abilities either in scripted fashions, or arrange from most to least powerfull.

## Cheats
This game will allow a ` press to open a terminal row that can take commands to help with a demo.
- /santa will teleport them to the next boss. If the boss is over water, they get a boat they can ride on.
- /kill will kill the boss that's nearby
- /potion N will give them that many potions
- /heal will heal them

## Animations
I wonder if it's feasible for boss enemies, at least, to have 3 components to their avatars/characters that can be on top of each other
and "animate" up and down instead of being static, like in older video games. When the big bosses die, the parts fly apart and the
wizard comes and collections one, such as the wings from the Arakokra, the head of medussa, and the arms of the goblin king, who is giant and tall.

## Technicals
I need to determine how things like single target attack and AoE attacks work within the Actor model, and how those sorts of things are checked. Does the client send when they are hit? How to they get their messages out with the other payloads, such as the world tick?

How would interactions work, like buying items, how do the messages get in and out of the server?

How are things like shop inventories, items, creature details and specs, etc, best handled? Read from json files,
create them in code, sqlite is likely unnecessary for this challenge since it doesn't specify persistence.

