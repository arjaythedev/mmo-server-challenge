# Game layer constraints

Where the Phase 2 boss demo may live. The boss decision is ADR-011 in [`../Plan.md`](../Plan.md). Which noun lives where is ADR-012 in the same file. If this note and those ADRs disagree, the ADRs win. Dates and rejected alternatives are in [phase-2.md](phase-2.md). Plot stays in [`../ChristmasGame/GameIdeas.md`](../ChristmasGame/GameIdeas.md).

## What this phase is

One boss. Its position is the hotspot. Each 1,200-tick jump replaces that identity (Goblin King, then Arakokra, Medusa, one interim, then Santa/Krampus as a phase of the last period). No other NPCs until a score is locked.

Engagement range is **150**, the enter radius. An observer kept visible out to 155 can see the boss and cannot hit it. Casts are a direction. The server checks range against its own positions. At most one cast per 10 ticks. Combat must not pull players into a tighter ring than the interest radius.

The client is the existing canvas in `web/` (ADR-002). No WebGL and no Node toolchain on the scoring box.

```mermaid
flowchart LR
  core["Core loop<br/>tide-bot check + ramp"]
  measure["Histograms<br/>worst observer"]
  boss["One boss frame<br/>observers within 150"]
  core --> measure --> boss
```

No boss bytes until the per-observer histograms in phase-2 exist. The demo must not drop the local score of 3500.

## Wire

| Seam | Use in this phase | Bound |
|---|---|---|
| `flags` on `STATE` and `TICK_END` | Continuous client-only state. Bots discard the byte | 8 bits. Layout is a Dec 17 ADR, not code before that |
| Boss frame `0xA0–0xAF` | Unreliable tail of that tick's snapshot, after `STATE` and before `TICK_END` | Only observers within 150. Target ≤25 bytes each. Another datagram is allowed **inside the same snapshot** when the tail does not fit. `nseg` still covers every datagram of the tick |
| Personal result | Reliable, attacker only, same class as `RESULT` | Not broadcast. Not every tick |
| `USE` / `RESULT` / `REJECT` | The loot roll. Balance stays the sum of USE rewards only | Cooldown 20 ticks. Do not add a second USE protocol |
| `LAYER` and `terrain.txt` | Terrain variety and legal hotspot cells | Not a visibility split. Two players on the same point see each other |

Nothing is sent between ticks. A boss frame stamped with the tick `Step` is still filling makes clients drop that tick's `STATE`.

Extension ceiling, after the histograms: **≤1 KB/tick extra on the worst observer**. That is a cap, not a budget to spend. Steady state is the boss frame plus rare personal events.

Bots receive the same bytes as humans. They ignore `0xA0–0xFF` and they still count those datagrams toward the 100 KB/s and 100 datagrams/s caps.

## Where it runs

Boss identity, cast validation, and the frame are methods on `World` inside `Step`. They are not actors.

```mermaid
flowchart TB
  grid["Grid rebuild"]
  hot["Hotspot position for this tick"]
  boss["BossSim follows that point"]
  cast["Validate a parked cast: direction, cooldown, range 150"]
  pack["Unreliable boss frame for observers within 150"]
  grid --> hot --> boss --> cast --> pack
```

`Ask` is not part of hit detection. A mailbox that must answer during `Step` does not belong on this path.

Akka stays on the sockets: ingress, egress, supervision. No `WorldActor`, no per-player actor, no region actor, no Cluster. ADR-012 is that rule applied to every game noun.

## Noun to home

| Noun | Home | Actor? |
|---|---|---|
| Connection | `IngressActor` / `EgressActor` | Yes. Sockets and the UDP cookie only |
| Player | `SessionRow` + hot SoA | No. `playerId` is a row id. Balance changes in `ApplyParkedUses` |
| Cast cooldown | One `uint` beside `NextUseTick` | No. Same pattern as USE. Not hot SoA |
| Boss | One `BossSim` on `World` | No. Position is `HotspotPath.X/Y`, not a second copy |
| Five periods | Static `BossRoster` rows | No. Not entities, not grid ids. Period index is `Hotspot.Period % 5` |
| Cast shape | Value type + pure `Hits` | No. The tick advances one phase on the single `BossSim` |
| Player attack | Method on `World` after the hotspot point is known | No. Direction, range 150, cooldown 10 ticks, reliable result to the attacker |
| Boss offense (hold, chain, lost cast) | Same pure function, later | No. Observers already inside 150. At most one `uint` on the session. Not in the thin demo |
| USE loot | `UseTable` | No. Names are client strings. No second balance |
| Camps, townsfolk, shops, wizard, adds | `ChristmasGame/GameIdeas.md` only | No. A later spawn, after a score is locked, is still a struct array inside `World` |

`ChristmasGame/docs/CharacterIdeas.md` does not fill the roster. Proper names, the 18/22-tick rhythm, and hold/root effects wait until a review copies them into `ChristmasGame/content.md`.

## BossSim

One struct. Not one struct per period.

| Field | Source |
|---|---|
| Period index | `Hotspot.Period % 5` |
| Phase | 0, or 1 when the index is 4 and `tick % 1200 >= 600` (Krampus) |
| Cast phase | Idle, telegraph, resolve, recovery. One phase for the whole fight |
| Cast start tick | Tick the current phase began |
| Aim angle | Server-owned |
| HP | Scalar, present when the frame needs a band |

The frame that eventually rides the unreliable tail carries period, phase, cast id, aim, ticks left in the phase, and the HP band. Those are field names. Opcode numbers and the eight `flags` bits stay the Dec 17 ADR (Q11).

## Where the files go, after the histograms

Nothing in `FantasyPilotMike/Game/` exists before that gate. When it opens, and only if 3500 still holds:

| File | Role |
|---|---|
| `FantasyPilotMike/Game/BossRoster.cs` | Static rows. Test: five periods, Santa is the only two-phase row, every shape ends at 150, no second entity id |
| `FantasyPilotMike/Game/BossSim.cs` | The one struct and the phase stepper |
| `FantasyPilotMike/Game/CastGeometry.cs` | Pure functions. Tests need no socket |

`World.Step` calls them after `AdvanceHotspot` and before snapshot/pack. It does not `Tell`. `ChristmasGame/` stays off the tick. It is the review surface, not a runtime assembly.

## Lanes

| Lane | Owns | Leaves alone |
|---|---|---|
| Ubuntu, P2-1, through Dec 16 | `Hosting/TickTelemetry.cs`, `Hosting/GameMetrics.cs`, egress evidence, `docs/egress-timeline-findings.md` | `Game/`, opcodes `0xA0–0xAF`, flag bits, catalog rows |
| This architecture | ADR-012 and this note | Boss bytes, content fill |
| Catalog and client, on paper | Review `CharacterIdeas.md` into `ChristmasGame/content.md` and silhouette notes into `docs/client.md` | `World.Step` |
| Server game code, Dec 17–23 | The three `Game/` files and the frame, after the histograms and only if 3500 still passes | Feature work after Dec 24 |

## What does not fit

- Per-tick hit points for every visible id
- A reliable boss frame every tick
- Scattered NPCs, camps, or a second boss entity
- Melee range inside 150
- Layers used to hide players from each other
- WebGL, or a second client stack
- Towns as the spawn policy (Q7 stays uniform)
- Demo cheats (`/santa`, `/kill`, and the rest) in this window
- Map-wide Santa broadcasts every tick

Client animation (a larger sprite, a cast bar, an HP band) is driven by the one boss frame and by `flags`, not by a mesh stream.
