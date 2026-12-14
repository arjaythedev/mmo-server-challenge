# Game catalog

Paper only. ADR-011 in [`../Plan.md`](../Plan.md) is the server rule: one boss, and its position is the hotspot. This file is the roster those identities are chosen from. Nothing here is spawned except the identity for the current 1,200-tick period.

Plot notes stay in [GameIdeas.md](GameIdeas.md). If this file and the plan disagree, the plan wins.

## Boss identity

One row per hotspot period. Only the current row exists at runtime. Santa/Krampus is a phase of period 4, not a second entity.

Period still advances on the **clock** (every 1,200 ticks). HP 0 does not despawn the boss or unlock Santa in this phase. Desired HP death, piece-gated Santa, and Santa→Krampus on defeat stay in [GameIdeas.md](GameIdeas.md) Deferred fiction until after 2026-12-26.

| Period | Name | Phases | Cast id | Notes |
|---|---|---|---|---|
| 0 | Goblin King | 1 | 0 | ADR-013 |
| 1 | Arakokra | 1 | 1 | |
| 2 | Medusa | 1 | 2 | |
| 3 | Interim | 1 | 3 | Name still open. See GameIdeas.md |
| 4 | Santa | 2 | 4 | Second phase is Krampus, cast id 5. Same entity. Phase 1 today when `tick % 1200 >= 600` |

Next step when this table is filled in: the server reads the period index and copies that row onto the one boss. Do not add a row that is not a hotspot period.

## Cast

Direction only. The client does not send a position. The server checks range 150 against the boss. Cooldown is 10 ticks. At most one cast per player per cooldown. Hit test is a wedge from the player (`CastGeometry`); shapes also cover lane, band, circle, and annulus for later boss/monster casts.

Cast ids are ADR-013. Client opcode `0xA1` (`i16 aim`). Attacker-only `0xA2` (`u8 outcome`, `u8 hpBandAfter`). Boss telegraph advances on the one `BossSim`; fan-out of boss hits to every observer in 150 is still deferred.

## Item

The item is the core `USE` roll. The balance is still the sum of USE rewards only. There is no second inventory.

Next step: name the USE result in the client. Do not add a new reward into the balance.

## Not instantiated

Camps, townsfolk, extra bosses, and demo cheats stay in [GameIdeas.md](GameIdeas.md). They are not rows in the table above and they are not server entities in this phase.

## Kagi prompt

Paste the block below into a new Kagi Search AI session. Attach [GameIdeas.md](GameIdeas.md) as the session context. It is flavor. Where it asks for camps, townsfolk, extra bosses, melee, or an actor per creature, do not follow it.

```
You are helping fill a paper game catalog. The attached GameIdeas.md is the fiction reference. Do not treat it as the architecture.

Hard limits:
- Exactly one live boss. Its position is the hotspot. Every 60 seconds (1,200 ticks) that one entity is replaced.
- Five periods, in order: Goblin King, Arakokra, Medusa, one interim still unnamed, Santa. Santa's second phase is Krampus on the same entity. A wizard who "collects a trophy" is a client moment, not a second NPC.
- Players hit the boss from 150 units away with a direction-only cast, at most once per 0.5 seconds. No melee ring, no aim point, no extra monsters in the fight.
- Loot is the existing USE roll (once per second). Name the rewards. Do not invent a second inventory or a balance besides that roll.
- Fun that needs another spawned character, a shopkeeper, or a camp is out of scope. Say so and offer a cosmetic or a name instead.

Please return:
1. A name, one-sentence fiction, and a single signature cast for each of the five periods. The cast must read clearly at 150 units and must not require adds.
2. A name for period 3 that bridges Medusa and Santa, taken from the Christmas-fantasy tone of GameIdeas.md.
3. Two phases for Santa, the second being Krampus, each with a cast that is still the same cooldown and range.
4. Six USE reward names that feel like gifts or curses, with no new stats.
5. A short list of ideas from GameIdeas.md that you are deliberately not using, and the cosmetic substitute for each (a hat, a color, a cast shape).

Do not propose network protocols, Akka actors, or extra entities.
```
