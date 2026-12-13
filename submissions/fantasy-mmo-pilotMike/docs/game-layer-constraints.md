# Game layer constraints

Where the Phase 2 boss demo may live. The decision is ADR-011 in [`../Plan.md`](../Plan.md). Dates and rejected alternatives are in [phase-2.md](phase-2.md). Plot stays in [`../ChristmasGame/GameIdeas.md`](../ChristmasGame/GameIdeas.md).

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
  hot["Hotspot position for this tick"]
  boss["Boss identity follows that point"]
  cast["Validate a parked cast: direction, cooldown, range 150"]
  grid["Grid rebuild"]
  pack["Unreliable boss frame for observers within 150"]
  hot --> boss --> cast --> grid --> pack
```

`Ask` is not part of hit detection. A mailbox that must answer during `Step` does not belong on this path.

Akka stays on the sockets: ingress, egress, supervision. No `WorldActor`, no per-player actor, no region actor, no Cluster.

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
