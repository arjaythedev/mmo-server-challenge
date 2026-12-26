# Game lane plan

Paste this file into a review session. Attach these as context:

- [GameIdeas.md](GameIdeas.md) is fiction. It is not the spec. Ignore its request to structure the game as actors.
- [content.md](content.md) is the catalog under review.
- [`../docs/client.md`](../docs/client.md) is the canvas lane under review.
- [`../docs/phase-2.md`](../docs/phase-2.md) is the server schedule.
- [`../Plan.md`](../Plan.md) ADR-011 is the server rule. If this file and that plan disagree, that plan wins.

You oversee and review upcoming game work. You do not invent a second server, and you do not start boss bytes.

## What is already decided

- One boss. Under ADR-015 (2026-12-18; landed 2026-12-20) its position is the fixed period anchor from `Plan.md` ADR-015, not the hotspot. Under ADR-018 (landed 2026-12-20 on `ui/final-battle`) identity advances on defeat: a boss at HP 0 holds defeated for 30 ticks, trophy bosses (periods 0–3) credit distinct pieces, 3 distinct pieces summon Santa at the market anchor, defeating Santa spawns Krampus at the same anchor, and defeating Krampus resets the cycle to Grubnas. Order: Grubnas the Goblin King, Arakokra, Medusa, The Tannenbaum, Santa (The Tannenbaum is skipped once the 3-piece gate is met). Krampus is a phase of Santa at the same anchor, not another entity. The reliable `0xA3` STORY frame drives client identity; the client draws the boss, period floor, telegraph, and HUD at the anchor; the hotspot remains the present shower and keeps its 1,200-tick core clock.
- Engagement range is 150 against the boss anchor. A player kept visible out to 155 can see the boss and cannot hit it. Casts are a direction. At most one per 10 ticks.
- Loot is the core USE roll. The balance is only the sum of USE rewards. ADR-014 presents are client-side: a deterministic shower at the core hotspot, a tab-local count, and client input gating (`USE` and `CAST`/`F` only while count >0, one present per send). The server `USE`/`CAST` paths never reject for zero presents.
- ADR-016 (2026-12-18) laid out the layered valley (`free 7` / `hotspot 4`, town spawn floor, buffer, hotspot field, locked crag/trailhead); it is now a fixture. Its 525-unit legal-spawn reject is landed and active.
- ADR-017 (2026-12-18) makes scoring `terrain.txt` the open-pads map: `free 3` / `hotspot 2`, layer 0 on every cell (160,000 cells, 0 blocked), nine 7x7 layer-1 hotspot pads (441 cells), 3x3 mask-9 locked patch for `REJECT 17`, and the 525-unit reject active over open floor (140,875 legal cells). Published-binary ramps scored **18 000** locally (from 14 000 start; 19 000 FAIL, half 18 500 FAIL; tie-break 49 808 B/player/s); a 10 000-start ramp passed all steps to the 15 000 cap. The open-pads map is kept.
- The client is the canvas in `web/`. No WebGL, no bundler, no icon pipeline yet.
- Camps, live townsfolk/NPCs, extra bosses, shop UI/purchases, chat, and demo cheats are not spawned in this phase. Static client-drawn vendor stalls and proximity speech bubbles are allowed market dressing (no entity, inventory, balance, or state change).
- Feature freeze is 2026-12-24. The submission deadline is 2026-12-26.

## What you review

When a proposal, a Kagi reply, or an edit arrives, check it before it lands in `content.md` or `docs/client.md`.

| Question | Pass | Fail |
|---|---|---|
| How many live entities does it add? | Zero, or it replaces the current period identity | A camp, an add, a wizard NPC, a second boss, spawned present entities |
| Where is the boss? | At its fixed period anchor from ADR-015 | Moving, or at an arbitrary authored point outside the anchor table |
| How does a hit land? | Direction, server checks 150 against the boss anchor | A client position, or a melee ring |
| What does loot change? | The name of a USE result; presents gate the client's USE and CAST inputs only (ADR-014) | A new balance, server present count, inventory, or reward number |
| What does the client draw? | Paths and colors for the one boss, a cast bar, a personal hit, the hotspot present shower, static client-drawn market vendor stalls and proximity speech bubbles | A sprite atlas, WebGL, shop UI, chat, purchase flow, inventory |
| What does a market vendor do? | Draws a flat-path stall/vendor and shows a proximity speech line from `content.md`; no state change | A live NPC, purchase, item grant, balance change, inventory, chat, opcode, flag bit, or wire byte |
| When can it ship? | Catalog and drawings now. Bytes only after `docs/phase-2.md` says the histograms exist | Boss frames, opcodes, or flag bits before that gate |

A fun idea that fails still gets a cosmetic substitute when one exists: a color, a silhouette, a one-second death animation, a gift name. Say which file that substitute belongs in.

## How to answer

For each proposal:

1. **Accept**, **reshape**, or **reject**.
2. The file it may be written into: `content.md`, `docs/client.md`, or nowhere.
3. The rule it would break if accepted as written.
4. The smallest version that keeps the fiction.

Do not expand the roster past the five periods. Do not move server work (`World.Step`, opcodes, the tick) into this project. `ChristmasGame` is not an actor and it is not on the tick until ADR-011's gate is met.

## Upcoming work, in order

1. Fill the open cells in `content.md`: period 3's name, one cast sentence per period, six USE reward names. Anchor rows are filled from ADR-015. Review that fill against the table above.
2. Fill `docs/client.md` with a silhouette and a telegraph per boss. Shapes only. The ADR-014/ADR-015 client slices landed 2026-12-20: present shower and catch flourish, anchor drawing (boss/floor/telegraph/HUD), tab-local count HUD, and client `USE`/`CAST` gating are in `web/app.js`; see `docs/client.md` and `docs/terrain-world-plan.md`.
3. Terrain/spawn/boss-anchor/present work is server/wire work in `Plan.md` ADR-014–016 and `docs/terrain-world-plan.md`; do not move it into `ChristmasGame/`. Review it against the pass/fail table above when it lands.
4. A local score below 3500 rejects the change even if the fiction is right.
5. Santa unlock / HP death / defeat-driven Krampus: reviewed 2026-12-14 as deferred, then accepted and implemented as ADR-018 (2026-12-20): HP-0 defeat hold, distinct trophy pieces, 3-piece Santa summon at the market anchor, Krampus on Santa's defeat, cycle reset on Krampus's defeat, and reliable `0xA3` STORY state. The client wizard beat is triggered by trophy defeats and remains a drawing only; no inventory, second balance, or spawned wizard NPC.
6. Terrain status for the story slices: scoring `terrain.txt` is the ADR-017 open-pads map (`free 3` / `hotspot 2`, layer 0 on every cell, nine 7x7 layer-1 pads for the hotspot, mask-9 patch for `REJECT 17`, 525-unit spawn reject active). The ADR-015 boss anchors (`(5000,4350)`, `(5000,5650)`, `(5400,4600)`, `(4600,5400)`) all sit on walkable layer-0 floor; the old valley/layered maps remain client-drawing/fixture history.
7. Client-only Christmas market dressing (2026-12-20): three static vendor stalls at the square and proximity speech bubbles ship in `web/app.js`; lines and anchors are in `content.md`, geometry and `?dress=market` in `docs/terrain-picture.md`, behavior in `docs/client.md`. Reviewed against the pass/fail table: accepted as drawings with zero live entities and no state or wire change.
