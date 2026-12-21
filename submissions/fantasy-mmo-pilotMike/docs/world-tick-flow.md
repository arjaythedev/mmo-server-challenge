# World tick flow

This is the **critical path**. Gameplay that cannot finish inside this pipeline, or that sends outside it, fights the challenge. The contract is [`../Plan.md`](../Plan.md) §7. Phase 2 tasks are [phase-2.md](phase-2.md).

Clock: dedicated thread. Deadline for tick `n` is `origin + n * 50ms`. On overrun, run `n+1` immediately — **do not skip** the counter to catch the wall clock.

`World.Step` is the only mutator of world state. It does not `Tell`. The clock publishes 16 batches, then may `Tell` egress **Flush** if a flush is not already pending.

## One tick, left to right

```mermaid
flowchart LR
  subgraph drain["1–2 Drain and sessions"]
    D["TryRead both lanes"]
    A["Apply acks now"]
    S["CONNECT / BYE / timeout / malformed"]
  end

  subgraph game["3 Game inputs"]
    H["Game HELLO → welcome + spawn"]
    L["LAYER then USE then MOVE"]
  end

  subgraph space["4–5 Space"]
    G["Rebuild 50-unit grid"]
    HS["Hotspot period / HOTSPOT frames"]
    BS["BossSim.Sync: defeat hold, pieces, spawn + live anchor (ADR-018)"]
    ST["Broadcast reliable STORY on state version change"]
  end

  subgraph view["6–7 Interest and pack"]
    N["Near 3×3 every tick"]
    F["Far 9×9 on stripe tick & 3"]
    P["Reliable prefix + STATE + BOSS within 150 + TICK_END"]
  end

  subgraph out["Handoff"]
    B["16 PortBatchPool slots"]
    E["Egress send when previous send returns"]
  end

  D --> A --> S --> H --> L --> G --> HS --> BS --> ST --> N --> F --> P --> B --> E
```

Order inside `Step` is fixed (`Plan.md` §7):

1. Drain lanes. Acks apply immediately. Park other frames. Coalesce `MOVE` to the greatest sequence this tick.
2. Session signals. `CONNECT` allocates a row **not** yet in the world. Closing rows are **out of the grid** this tick.
3. Live-row game inputs. Ignore frames for a row that does not exist yet. `LAYER` before movement. Rejects go in the reliable prefix. At most one `HOTSPOT` per player per tick.
4. Rebuild the grid from live, **welcomed** slots only.
5. Hotspot. Advance exactly one period when `tick / 1200` increases. Queue `HOTSPOT` on jump and on welcome. Then `BossSim.Sync(tick)` (ADR-013/ADR-018): first sync spawns Grubnas the Goblin King; at HP 0 the boss holds defeated for 30 ticks then the next identity spawns (3 distinct pieces summon Santa, Santa's defeat spawns Krampus, Krampus's defeat resets to Grubnas). If `Boss.StateVersion` changed, every welcomed session is marked `NeedsStory`. The boss anchor is `BossAnchors.ForPeriod(Boss.PeriodIndex)` (ADR-015); the hotspot clock no longer selects identity.
6. Snapshot. Hysteresis: enter 150², keep 155². `INFO` / `LEAVE` are reliable and precede `STATE`.
7. Pack per welcomed session, return 16 port batches. Reliable `STORY` (`0xA3`) rides on join (after HOTSPOT, before TICK_END) and whenever `NeedsStory` is set by a story change (ADR-018).

A player is excluded from the snapshot until game `HELLO` has been applied **and** `WELCOME` is in that same snapshot.

## Ingress → lanes → tick (no shared SoA)

```mermaid
flowchart TB
  UDP["recvfrom on ingress thread"]
  DEC["Decode to plain structs"]
  UDP --> DEC

  DEC -->|"UDP HELLO / CHALLENGE"| COOKIE["Cookie only — never a lane"]
  DEC -->|"CONNECT after cookie"| REL
  DEC -->|"MOVE"| MOV["Move lane SW/SR 1024"]
  DEC -->|"acks, USE, LAYER, game HELLO, BYE, bad frame"| REL["Reliable lane SW/SR 16384"]

  T["Tick thread TryRead loop"]
  MOV --> T
  REL --> T
```

- Move lane `FullMode = DropWrite`: a failed `TryWrite` is a counted drop of **direction only**.
- Reliable lane must not drop (`inbound_dropped_reliable` = 0). If full, ingress **stops reading** that socket until the next tick drains it.
- Decode never runs on the tick thread. The tick thread never shares SoA arrays with receive threads except through this drain.

## Interest: two walks, one visible set

```mermaid
flowchart TB
  start["Observer session"]
  stripe{"(tick & 3) == (playerId & 3)?"}
  near["Walk 3×3 near ring<br/>publish ids inside 50"]
  far["Walk 9×9 keep ring<br/>enter / far STATE / remaining LEAVE"]
  hold["Keep far ids in the set<br/>no STATE, no LEAVE"]
  pack["Pack near STATE every tick<br/>far STATE on stripe or if stripe still unclaimed"]

  start --> stripe
  stripe -->|yes| far
  stripe -->|no| near
  near --> hold
  far --> pack
  hold --> pack
```

Rules that game code must not violate:

- Skipping a far `STATE` record **must not** remove the id from the visible set (that would emit a false `LEAVE` and a new `INFO` four ticks later).
- A record **beyond 155** is illegal. `LEAVE` the same tick they pass 155 is legal.
- Near records pack **ahead of** far records. The 255-datagram cap drops far before near.
- While a previous batch is unclaimed, far `STATE` owed from a skipped stripe is repaid from the visible set. A held batch does **not** change which walk runs.

## Pack order and nseg

```mermaid
flowchart TB
  rel["Reliable frames in order<br/>WELCOME, HOTSPOT, STORY, INFO, LEAVE,<br/>RESULT, REJECT, aged resends"]
  st["STATE if any records this tick"]
  boss["BOSS 0xA0 when within 150 of boss anchor"]
  te["TICK_END always<br/>tick, lastMoveSeq, x, y, flags, layer"]
  rel --> st --> boss --> te
  empty["Empty view: omit STATE, still TICK_END"]
  st -.-> empty
```

- Client `DATA` order: reliable frames, then `STATE(T)`, then `BOSS` when the observer is within 150 of the boss anchor (ADR-015; hotspot before), then `TICK_END(T)`. Positions are **after** movement. `TICK_END` flags bit 0 is that same anchor range. `STATE` flags stay 0.
- Every server datagram counts toward `nseg` for the tick it **names**. The first datagram a client sees **freezes** `nseg`. Stamping a resend or ack with the in-progress tick makes the client **drop that tick’s STATE**.
- Therefore: **no sends between ticks**. Resend groups that are ≥5 ticks old after **claim** ride the next finished snapshot.

## Clock vs egress overlap

```mermaid
sequenceDiagram
  participant Clock
  participant World
  participant Pool as PortBatchPool
  participant Egress

  Clock->>World: Step(n)
  World->>Pool: Acquire + fill batch
  Clock->>Pool: Publish slot
  Note over Clock,Egress: Clock does not wait
  Clock->>Egress: Flush if not already pending
  Egress->>Pool: TryTake
  Egress->>Egress: Claim generation, sendmmsg/sendto
  Egress->>Pool: Release
  Clock->>World: Step(n+1) may already be running
```

A batch has one owner. Two writers on one MTU array is a use-after-return. Newer `Publish` releases an unsent previous batch **without claiming** it (that is how an unclaimed far stripe gets repaid).

## Where a game feature plugs in

| Phase | Safe game work | Unsafe |
|---|---|---|
| Drain | Parse a cast into a parked struct | Allocating per datagram, blocking |
| Inputs | One aimed cast and its cooldown, as methods. Range is 150 to the single boss anchor (ADR-015; hotspot before) | `Ask` another actor for hit detection; a melee ring |
| After hotspot, before pack | Boss identity advances on defeat from the fixed anchor table (`BossSim.Sync`, ADR-015/ADR-018) and broadcasts reliable `STORY` on change; hotspot is the present-shower point (ADR-014, client only) | A second NPC, or O(N²) combat; a reliable boss frame every tick |
| Snapshot | `flags` bits; the boss frame only for observers within 150 of the boss anchor | A boss frame for the whole map, or a reliable boss frame every tick |
| Pack | The boss frame on the unreliable tail. A rare personal result on the reliable prefix, attacker only | Growing unacked beyond 512 KB |
| Egress | Nothing gameplay-related | Building frames on the send thread |

ADR-011 is the boss. The frame is a method on `World` inside `Step`. The interest grid is not a second combat spatial structure: range is distance to one point.
