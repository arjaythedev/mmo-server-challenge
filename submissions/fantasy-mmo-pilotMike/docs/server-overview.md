# Server overview (FantasyPilotMike)

High-level picture of the **core loop** that already exists. Game content rides this loop; it does not replace it. The contract is [`../Plan.md`](../Plan.md). Phase 2 tasks are [phase-2.md](phase-2.md).

**Runtime:** one .NET 11 process, one machine, 8 vCPU target. Akka.NET 1.5.76 + Akka.Hosting. No Cluster, no Sharding, no Akka.Streams, no persistence.

## What this process is

A UDP MMO **interest server**: 16 bound ports (`PORT` … `PORT+15`), a 10,000 × 10,000 world, a **20 Hz** clock (50 ms, tick index starts at 0). Bots and humans share the same protocol.

The scoring box cares about:

- Correctness (`tide-bot --mode check`)
- Tick jitter and missed ticks
- Bytes and datagrams per player per second (hard cap 100 KB / 100 datagrams)
- Visibility: enter at 150, keep until 155, near (≤50) every tick, far (50–155) every 4th tick on a stripe

A fun demo is judged later (community vote). The core still has to match `docs/CORE.md` / `docs/PROTOCOL.md` in the repo root.

## Ownership (the one architectural fact)

```mermaid
flowchart TB
  subgraph sockets["I/O — Akka actors"]
    I["IngressActor × 16<br/>bind, cookie, recvfrom thread"]
    E["EgressActor × 16<br/>sendmmsg / sendto of a finished batch"]
  end

  subgraph lanes["Per-port channels"]
    M["Move lane<br/>capacity 1024, DropWrite"]
    R["Reliable lane<br/>capacity 16384, never drop"]
  end

  subgraph sim["Simulation — not actors"]
    T["Dedicated tick thread<br/>TickSchedule, 50 ms absolute"]
    W["World.Step(tick)<br/>rows, grid, hotspot, USE, snapshot"]
    P["PortBatchPool × 16<br/>one publish slot, LIFO batches"]
  end

  I --> M
  I --> R
  M --> T
  R --> T
  T --> W
  W --> P
  T -->|"Tell Flush, do not Ask"| E
  P --> E
```

| Piece | Count | Owns | Must not own |
|---|---|---|---|
| `IngressActor` | 16 | One UDP socket, CHALLENGE cookie, receive thread, decode into lanes | World rows, visibility, send |
| Tick thread + `World` | 1 | Every session row, SoA positions, spatial grid, balances, snapshots | Sockets, `Ask`/`Tell` inside `Step` |
| `EgressActor` | 16 | Sending one claimed batch to completion | Who is visible, tick index, resend policy |

There is **no `WorldActor`**. Hotspot, USE, LAYER, and movement are methods on `World`. Actors exist so sockets can be supervised and so send cannot stall `Step`.

## Why Akka is at the edge

Akka is used for:

- One actor per port that owns the socket lifetime
- A mailbox so egress can finish `sendmmsg` without blocking the clock
- Supervision if a send path dies (lose a buffer, not the reliable cursor — cursors live in `World`)

Akka is **not** used for:

- The 50 ms barrier (`TimerScheduler` is off the tick)
- Per-player actors, region actors, shard entities
- Interest queries, combat resolution, or NPC AI as mailboxes on the hot path

A later **chat / feed / demo command** fan-out may use Dataflow or extra actors **off** the tick. Ingress, snapshot, pack, and resend stay a pull from channels inside `Step`.

## Two HELLO messages

```mermaid
sequenceDiagram
  participant C as Client
  participant I as IngressActor
  participant W as World.Step

  Note over C,I: UDP handshake — no World row
  C->>I: UDP HELLO
  I->>C: CHALLENGE cookie bound to IP+port
  C->>I: CONNECT + cookie
  I->>W: reliable-lane allocate-row signal

  Note over C,W: Game HELLO is a core frame 0x01
  C->>I: DATA with game HELLO name
  I->>W: reliable lane
  W->>C: WELCOME + current HOTSPOT, then BOSS if within 150 of the boss anchor, then TICK_END
```

UDP `HELLO` / `CHALLENGE` / `CONNECT` never allocate a player id. Game `HELLO` welcomes, spawns, and first appears in that tick’s snapshot.

## Data layout (why it is fast)

- **Hot:** SoA — `x, y, dx, dy, layer, flags, sequences`
- **Cold:** AoS session row — name, endpoint, visible-id lists, reliable chunks
- **Space:** 50-unit uniform grid, 200 × 200 cells, rebuilt **once** per tick (counting sort). Query ring 4 → 9×9 window for the 155 keep radius. Near walk is 3×3 every tick.
- **Terrain:** separate 25-unit map (`terrain.txt`). Visibility does not use terrain cells. Current scoring map is the experimental ADR-017 open-pads map (`free 3` / `hotspot 2`): layer 0 on every cell (160,000 cells, 0 blocked), nine 7x7 layer-1 hotspot pads (441 cells) at cell columns/rows 80/200/320, and a 3x3 mask-9 locked-layer patch (9 cells) for `REJECT 17`. The precomputed legal-spawn mask and 525-unit reject are active in `DrawUniformSpawn` over the open floor (140,875 legal cells; empty mask falls back to the layer 0 rule on fixtures). Layered valley (`CreateLayeredValley()`, `free 7` / `hotspot 4`, 1,468 legal cells) and legacy `CreateValley()` (`free 1` / `hotspot 1`) are fixtures.
- **Send:** `PortBatchPool` — clock publishes; egress takes, claims, sends, releases. Nothing is sent **between** ticks. Resends ride a later snapshot, ≥5 ticks after the batch that carried them was claimed.

## Session states

| State | Truth |
|---|---|
| Cookie | Handshake only |
| Connected | Row exists, not in snapshot |
| Welcomed | Game `HELLO` applied; `WELCOME` in this tick’s reliable prefix |
| Closing | BYE, 5 s silence, bad core opcode, or 512 KB unacked reliable — observers get `LEAVE`, then the slot is freed |

Player ids are never reused. Flags on the wire are `0` until the game defines them. Extension opcodes are `0xA0–0xFF` (ignored by bots until you define them). Unknown **core** opcodes (`< 0xA0`) drop the client.

## Numbers that bound the game

| Constraint | Value |
|---|---|
| Tick | 20 Hz; late ticks skip to elapsed beyond `TICK_CATCHUP` (default 1) |
| Step | 5 units/tick, `f32`, clamp `[0, 10000]` |
| Datagram | ≤ 1,400 B; reliable body ≤ 1,300 B |
| `nseg` | `u8`, cap 255 datagrams per player per tick |
| USE | cooldown 20 ticks; `RESULT` same tick (latency gate) |
| Hotspot | radius 200, jump every 1,200 ticks (60 s) |
| Budget | 100 KB/s and 100 datagrams/s per player |

Visible **pairs**, not player count, set snapshot cost. Swarmers pile into a 300-radius disc around the hotspot. Game systems that add per-observer reliable frames in that disc compete with `INFO` / `LEAVE` / `STATE`.
