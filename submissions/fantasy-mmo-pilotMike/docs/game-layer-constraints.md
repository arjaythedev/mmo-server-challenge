# Game layer constraints

Where the Phase 2 boss demo may live. The boss decision is ADR-011 in [`../Plan.md`](../Plan.md). Which noun lives where is ADR-012 in the same file. If this note and those ADRs disagree, the ADRs win. Dates and rejected alternatives are in [phase-2.md](phase-2.md). Plot stays in [`../ChristmasGame/GameIdeas.md`](../ChristmasGame/GameIdeas.md).

## What this phase is

One boss. Under ADR-015 (2026-12-18; landed 2026-12-20) its position is a fixed period anchor, not the hotspot: `(5000,4350)` Grubnas the Goblin King on open snow south of the center pad, `(5000,5650)` Arakokra on open snow north of the center pad, `(5400,4600)` Medusa over the frozen mere, `(4600,5400)` The Tannenbaum and Santa/Krampus at the market/square (`BossAnchors`, exported to `web/protocol.js` as `BOSS_ANCHORS`; Krampus is phase 1 of period 4 at the same anchor). Under ADR-018 (landed 2026-12-20) identity is defeat-driven: a boss at HP 0 holds defeated for 30 ticks (`hpBand 0`, no damage or piece credit), each trophy boss (periods 0–3) credits a distinct piece once per cycle, three distinct pieces summon Santa at the market anchor, defeating Santa spawns Krampus at the same anchor, and defeating Krampus resets the pieces and spawns Grubnas. A straight run is Grubnas → Arakokra → Medusa → Santa (The Tannenbaum is the fourth trophy boss and is skipped once the 3-piece gate is met). The hotspot still advances on its 1,200-tick clock for bots/presents, but it no longer selects boss identity. No other NPCs until a score is locked.

The core hotspot stays server-seeded. ADR-014 presents it to the browser as a falling-present shower with a tab-local collected count; the client gates its `USE` and `CAST` (`F`) inputs on that count (one present per send, `"No presents"` at 0, nothing sent), while server `USE`/`CAST` and bots are unchanged. ADR-016/ADR-017 are landed and active: the scoring terrain is the experimental open-pads map (`free 3` / `hotspot 2`), with layer 0 on every cell (160,000 cells), nine 7x7 layer-1 hotspot pads (441 cells), and a 3x3 mask-9 locked-layer patch (9 cells); `DrawUniformSpawn` rejects candidates outside the precomputed legal-spawn mask over open floor (525-unit bubble around hotspot cells; 140,875 legal cells) and falls back to layer 0 when that mask is empty (fixtures). The layered valley (`free 7` / `hotspot 4`, 1,468 legal cells) remains a fixture.

Engagement range is **150**, the enter radius. An observer kept visible out to 155 can see the boss and cannot hit it. Casts are a direction. The server checks range against its own positions. At most one cast per 10 ticks. Combat must not pull players into a tighter ring than the interest radius.

The client is the existing canvas in `web/` (ADR-002). No WebGL and no Node toolchain on the scoring box.

```mermaid
flowchart LR
  core["Core loop<br/>tide-bot check + ramp"]
  measure["Histograms<br/>worst observer"]
  boss["One boss frame<br/>observers within 150"]
  core --> measure --> boss
```

The per-observer histograms exist, and ADR-013 puts the boss frame on the unreliable tail. The aimed cast and the canvas HUD still have to keep the local score of 3500.

## Wire

| Seam | Use in this phase | Bound |
|---|---|---|
| `flags` on `STATE` and `TICK_END` | Continuous client-only state. Bots discard the byte | ADR-013. Bit 0 is `Engaged` on `TICK_END` inside 150 of the boss anchor (ADR-015; hotspot before). `STATE` flags stay 0. Bits 1–7 stay 0 |
| Boss frame `0xA0` | Unreliable tail of that tick's snapshot, after `STATE` and before `TICK_END` | Observers within 150 of the boss anchor (ADR-015). 11 bytes; no x/y fields — the client derives the anchor from the period index and `protocol.js`. The packer reserves that tail with `TICK_END`. `0xA1` (`CAST`) and `0xA2` (`PERSONAL`) are the player attack loop. `0xA3` is reliable `STORY` (ADR-018: `u8 period, u8 phase, u8 castId, u8 pieces, u8 defeated`, 8 bytes) sent on join with WELCOME/HOTSPOT and to every welcomed session on each defeat or spawn change. `0xA4` is demo `TELEPORT`; `0xA5–0xAF` must not be sent |
| Personal result | Reliable, attacker only, same class as `RESULT` | Not broadcast. Not every tick |
| `USE` / `RESULT` / `REJECT` | The core loot roll. Balance stays the sum of USE rewards only. ADR-014 presents are client-side only; the client sends `USE` only with a local present count >0 | Cooldown 20 ticks. Do not add a second USE protocol, a server present counter, or a zero-present reject |
| `LAYER` and `terrain.txt` | Terrain variety and legal hotspot cells. Current scoring map (ADR-017 open pads): layer 0 on every cell, nine 7x7 layer-1 hotspot pads (mask 3), 3x3 mask-9 locked-layer patch (layer 3 locked since `free 3`). Layered valley fixture (ADR-016): layer 0 town spawn floor, layer 1 buffer, layer 2 hotspot field, layer 3 locked crag plus trailhead (`free 7` / `hotspot 4`) | Not a visibility split. Two players on the same point see each other. Current scoring map is `free 3` / `hotspot 2` (ADR-017; 441 hotspot cells, 160,000 layer-0 cells) |

Nothing is sent between ticks. A boss frame stamped with the tick `Step` is still filling makes clients drop that tick's `STATE`.

Extension ceiling, after the histograms: **≤1 KB/tick extra on the worst observer**. That is a cap, not a budget to spend. Steady state is the boss frame plus rare personal events.

Bots receive the same bytes as humans. They ignore `0xA0–0xFF` and they still count those datagrams toward the 100 KB/s and 100 datagrams/s caps.

## Where it runs

Boss identity, cast validation, and the frame are methods on `World` inside `Step`. They are not actors.

```mermaid
flowchart TB
  grid["Grid rebuild"]
  hot["Hotspot period for this tick"]
  anchor["Boss anchor from BossAnchors (ADR-015)"]
  boss["BossSim.Sync: defeat hold, piece mask, next spawn (ADR-018)"]
  story["Broadcast STORY 0xA3 on state version change"]
  cast["Validate a parked cast: direction, cooldown, range 150 to live anchor"]
  pack["Unreliable boss frame for observers within 150 of anchor"]
  grid --> hot --> boss --> story --> cast --> pack
  boss --> anchor --> cast
```

`Ask` is not part of hit detection. A mailbox that must answer during `Step` does not belong on this path.

Akka stays on the sockets: ingress, egress, supervision. No `WorldActor`, no per-player actor, no region actor, no Cluster. ADR-012 is that rule applied to every game noun.

## Noun to home

| Noun | Home | Actor? |
|---|---|---|
| Connection | `IngressActor` / `EgressActor` | Yes. Sockets and the UDP cookie only |
| Player | `SessionRow` + hot SoA | No. `playerId` is a row id. Balance changes in `ApplyParkedUses` |
| Cast cooldown | One `uint` beside `NextUseTick` | No. Same pattern as USE. Not hot SoA |
| Boss | One `BossSim` on `World` | No. Position is `BossAnchors.ForPeriod(Boss.PeriodIndex)` (ADR-015), not a second copy of `HotspotPath.X/Y`; identity advances on defeat (ADR-018) |
| Five periods | Static `BossRoster` rows + anchor table | No. Not entities, not grid ids. Period index is the live `BossSim.PeriodIndex` (defeat-driven, ADR-018), no longer `Hotspot.Period % 5` |
| Story state | One `BossSim` struct + reliable `STORY` (`0xA3`) | No. Defeat hold, distinct piece bitmask/count, and state version live on `BossSim`; broadcast by `World`. Not an actor |
| Cast shape | Value type + pure `Hits` | No. The tick advances one phase on the single `BossSim` |
| Player attack | Method on `World` after the anchor is known | No. Direction, range 150 to live anchor, cooldown 10 ticks, reliable result to the attacker; casts while defeated answer `Miss` |
| Boss offense (hold, chain, lost cast) | Same pure function, later | No. Observers already inside 150 of anchor. At most one `uint` on the session. Not in the thin demo |
| USE loot | `UseTable` | No. Names are client strings. No second balance |
| Presents (ADR-014) | Browser tab only | No. Deterministic client field on the core hotspot; local count gates client input only. No server bytes or entity |
| Camps, townsfolk, shops, wizard, adds | `ChristmasGame/GameIdeas.md` only | No. A later spawn, after a score is locked, is still a struct array inside `World` |

`ChristmasGame/docs/CharacterIdeas.md` does not fill the roster. Proper names, the 18/22-tick rhythm, and hold/root effects wait until a review copies them into `ChristmasGame/content.md`.

## BossSim

One struct. Not one struct per period.

| Field | Source |
|---|---|
| Period index | Defeat-driven ladder in `BossSim` (ADR-018): starts at 0 (Grubnas the Goblin King); next unfought trophy period, Santa at period 4 when `pieces >= 3`, Krampus (phase 1) after Santa falls, reset to 0 after Krampus falls |
| Anchor | Static period table in `BossAnchors` (ADR-015), indexed by live `PeriodIndex` |
| Phase | 0, or 1 for Santa's Krampus phase; Krampus spawns when Santa is defeated (ADR-018) |
| Piece mask / count | Distinct trophy bits for periods 0–3; popcount is `Pieces` (0–4); reset when Krampus falls |
| Defeated / hold | `Defeated` becomes true at HP 0; `DefeatTicksLeft` holds 30 ticks with `hpBand 0` and blocks damage/piece credit; then the next identity spawns |
| Cast phase | Idle, telegraph, resolve, recovery. One phase for the whole fight; idle during the defeat hold |
| Cast start tick | Tick the current phase began |
| Aim angle | Server-owned |
| HP | Scalar, present when the frame needs a band |
| State version | Bumped on defeat and spawn; `World` broadcasts reliable `STORY` (`0xA3`) on change |

The frame on the unreliable tail carries period, phase, cast id, aim, ticks left in the phase, and the HP band. Opcode numbers and the eight `flags` bits are ADR-013; `STORY` is ADR-018.

## Where the files are

`FantasyPilotMike/Game/` is the ADR-013 boss. The aimed cast is still the Dec 19–23 loop, and only if 3500 still holds:

| File | Role |
|---|---|
| `FantasyPilotMike/Game/BossRoster.cs` | Static rows and ADR-018 constants (`PiecesToSummonSanta = 3`, `TrophyPeriodCount = 4`, `DefeatHoldTicks = 30`, names Grubnas the Goblin King / The Tannenbaum). Test: five periods, Santa is the only two-phase row, every shape ends at 150, no second entity id |
| `FantasyPilotMike/Game/BossSim.cs` | The one struct, defeat hold, piece mask/count, spawn ladder, and the phase stepper |
| `FantasyPilotMike/Game/CastGeometry.cs` | Pure functions. Tests need no socket |

`World.Step` calls them after `AdvanceHotspot` and before snapshot/pack. It does not `Tell`. `ChristmasGame/` stays off the tick. It is the review surface, not a runtime assembly.

## Lanes

| Lane | Owns | Leaves alone |
|---|---|---|
| Measurement, through Dec 16 | Histograms in `Hosting/TickTelemetry.cs`. Done | A second send-path change without a new ramp |
| This architecture | ADR-012, ADR-013, and this note | Aimed casts, canvas drawing |
| Catalog and client, on paper | Review `CharacterIdeas.md` into `ChristmasGame/content.md` and silhouette notes into `docs/client.md` | `World.Step` |
| Server game code, Dec 19–23 | The aimed cast and the canvas HUD, only if 3500 still passes | Feature work after Dec 24 |

## What does not fit

- Per-tick hit points for every visible id
- A reliable boss frame every tick
- Scattered NPCs, camps, or a second boss entity
- Melee range inside 150
- Layers used to hide players from each other
- WebGL, or a second client stack
- Authored spawn points or spawn bias; ADR-016/ADR-017 restrict legal spawn cells to open layer-0 floor outside a 525-unit bubble around hotspot-legal cells (landed and active on the scoring open-pads map; layered valley remains a fixture)
- A server-side present count, a present entity, or a zero-present `USE` reject (ADR-014 keeps presents client-side)
- Demo cheats (`/santa`, `/kill`, and the rest) in this window
- Map-wide Santa broadcasts every tick

Client animation (a larger sprite, a cast bar, an HP band) is driven by the one boss frame and by `flags`, not by a mesh stream.
