# FantasyPilotMike

This folder is one entry in the MMO Server Challenge. It is an Akka.NET server for a single 8-vCPU box. The core loop is conformant. The next game work is `docs/phase-2.md`: measure the hotspot first, then one boss at that hotspot.

`Plan.md` in this folder is the spec. Read it before changing architecture, the tick, visibility, or the wire format. If this file and the plan disagree, the plan wins. Update the plan in the same change when a decision changes. Do not start a second design document.

## Read first

1. `Plan.md` sections 3, 7, 8, and 9 (architecture, the tick, sessions, the current milestone), plus ADR-011. `docs/phase-2.md` is the task list through 2026-12-26. It is not a second spec.
2. The challenge contract, from the repo root: `docs/CORE.md` and `docs/PROTOCOL.md`.
3. `data/core.json` in this folder. It is a copy. Do not read or write `data/` or `crates/` outside this submission. The entry has to build and run without them.

## Decisions already made

- .NET 11 (`net11.0`), Akka.NET 1.5.76, Akka.Hosting. One process. No Cluster, no Sharding, no Akka.Streams, no NativeAOT.
- The dedicated tick thread calls `World.Step` and publishes one batch per port into a slot. It tells egress to flush only when a flush is not already pending. It does not `Ask` and it does not wait. There is no `WorldActor`. Hotspot, USE, and movement are methods on `World`, not actors. On macOS the thread takes a preemptible time constraint so a background `Sleep(50)` stays on the 50 ms grid.
- Actors own sockets and the stateless UDP cookie. Session rows, visible sets, balances, and reliable cursors live in `World`.
- Nothing is sent between ticks. A resend rides a later snapshot, at least 5 ticks after the batch that carried it was claimed. Stamping a resend with the tick `Step` is still building makes clients drop that tick.
- UDP `HELLO` / `CHALLENGE` / `CONNECT` is not game `HELLO` (`0x01`). The first allocates no world row. The second creates the player.
- Visibility uses a 50-unit grid. Every tick walks the 3×3 near window (`SpatialGrid.NearCellRing` is 1) and publishes ids inside 50. The 9×9 window (`CellRing` is 4) runs on the viewer's stripe, `(tick & 3) == (playerId & 3)`, and that is when far `STATE` and far enter go out. A far id already visible stays in the set on other ticks, with no `STATE` and no `LEAVE`, unless the session is closing, the distance is past 155, or that stripe's far `STATE` is still unclaimed. An unclaimed stripe is repaid from the visible set. A held batch does not change which walk runs.
- Per-port `PortBatchPool`: three preallocated batches, LIFO, and one slot. The clock `Publish`es. A newer publish releases the previous unsent batch without claiming it. Egress takes the slot, claims that generation, sends the batch to completion, and `Release`s. `HandOff` is the fixture take. A batch nobody publishes or hands off is claimed when the next `Acquire` reclaims it. The pool grows only when takes are not released.
- Hot state is SoA (`x/y/dx/dy/layer/flags/sequences`); cold session metadata is AoS. Spawn is uniform over `[0, 10000]²` (Q7).
- Terrain is a separate 25-unit map in `terrain.txt` (M6). Visibility stays the 50-unit grid. `free 1`, `hotspot 1`: layer 0 on cells `[160, 240)`, north edge `3`, everywhere else locked layer 1 (`2`). No map file means the open world. Layers are not a visibility split.
- ADR-011: one boss, position = hotspot, engagement 150, unreliable boss frame for observers within 150, ≤1 KB/tick extra on the worst observer only after histograms. No other NPCs, no WebGL, spawn stays uniform. No boss bytes before `docs/phase-2.md` says the histograms exist.

## Where the code is

| Path | Role |
|---|---|
| `FantasyPilotMike/Program.cs` | Process entry. M0 wires Akka.Hosting and the clock here |
| `FantasyPilotMike/Simulation/World.cs` | `Step`. SoA hot state + cold rows. Phase order is fixed; later milestone bodies stay stubs |
| `FantasyPilotMike/Simulation/Movement.cs` | `UnitDir` / `StepPos` (f32, match core.rs) |
| `FantasyPilotMike/Simulation/TickSchedule.cs` | Absolute 50 ms deadlines. The tick index never skips |
| `FantasyPilotMike/World/SpatialGrid.cs` | Cell size and the 9×9 window |
| `FantasyPilotMike/Terrain/` | 25-unit map, validator, density generator |
| `terrain.txt` | Committed density map. Server loads it; bots get the same file via `--terrain` |
| `FantasyPilotMike/Transport/PortChannels.cs` | Per-port move lane and reliable lane |
| `FantasyPilotMike/Transport/PortBatchPool.cs` | Per-port batch checkout and one publish slot. `Publish` from the clock, `Release` after send |
| `FantasyPilotMike/Contracts/ProtocolConstants.cs` | Frozen numbers |
| `FantasyPilotMikeTests/` | Fixtures from `Plan.md` section 12 |
| `docs/phase-2.md` | Task list through 2026-12-26. ADR-011 in `Plan.md` is the decision |
| `web/` | Browser client (bridge serves it). `protocol.js` generated |
| `tools/GenProtocolJs/` | Regen `web/protocol.js` from server constants |
| `tools/ticklog.py` | Median and climb summary of a `tick stats` server log. Use this instead of a one-off regex |

`World.Step` calls methods and returns batches. It does not `Tell`. Do not add an `Actors/` folder for the world.

## Build and run

`global.json` pins the .NET 11 SDK. On this machine that SDK is `~/.dotnet` (11.0.100). `/usr/local/share/dotnet` is .NET 10 and cannot build this project. Put `~/.dotnet` first on `PATH`, or point the IDE at that SDK, before `dotnet build` or `dotnet test`.

Launch profile `FantasyPilotMike` sets `PORT=7000` and `HOTSPOT_SEED=1`. The server must answer UDP on `PORT` through `PORT+15`. Scoring uses `install.sh` / `build.sh` / `run.sh` on Ubuntu. Debug on the host with `dotnet run`; `docker/Dockerfile` is a prebuilt Linux smoke image, not the debugger.

Before an upstream (GitHub) submission PR: revert the home-Gitea `docker rm -f box` line in `.github/workflows/ci.yml` (see `README.md` → **Before submitting upstream**). Do not ship that workflow change upstream.

Tests:

```
dotnet test FantasyPilotMikeTests/FantasyPilotMikeTests.csproj
```

F-Window, F-Tick, F-Hello, F-Bye, F-Move, F-Hotspot, F-Use, F-Layer, and F-Resend are green. A milestone is not done while its fixtures in `Plan.md` section 12 are red.

Regen protocol constants for the browser (after changing `Opcodes` / `ProtocolConstants`):

```
dotnet run --project tools/GenProtocolJs
```

## Current work

**Phase 2** (`docs/phase-2.md`, ADR-011 in `Plan.md`). Through 2026-12-16: per-observer byte and visible-set histograms, and a read of the M6.5 send cliff. No boss bytes and no `GCHeapCount` change in that window. Feature freeze 2026-12-24. Submission deadline 2026-12-26. The M6.4 note below that says not to start M7 is historical; packaging has landed.

**Scale (this laptop, not an official score):** interest fans out across sessions, one scratch per core, chunks of 64 (`Plan.md` ADR-004). Pack stays one body per port. 8-core full ramp, seed 42, telemetry off: **12 000** (16-wide v1 era was 13 000). The working note is [`PerformancePlan.md`](PerformancePlan.md); v1 interest/pack history is [`docs/PerformancePlan-v1.md`](docs/PerformancePlan-v1.md). Read a ramp's `tick stats` lines with `python3 tools/ticklog.py`. Do not match those lines with a new regular expression.

**Parallel paper (worktree-friendly):** [`docs/client-dressing-plan.md`](docs/client-dressing-plan.md) is iterative canvas polish (tokens, winter place, snow; boss draw still waits on the gate). [`docs/terrain-world-plan.md`](docs/terrain-world-plan.md) is atrium / Christmas map paper; `PerformancePlan.md` Track A may draft maps for measurement, but Q7 spawn stays uniform until `Plan.md` records a change.

**Deferred, not M7:** `Plan.md` §14 is a to-do list for a later session. It covers the 11 write-only members the sweep reports, one authoritative metrics flow (three paths exist, and `move_drop` / `pauses` are counted twice), and a metrics best-practice pass. Each item is a decision to record, not work to start. `dotnet run --project tools/WriteOnlyFieldSweep` produces the findings; FPM0001 is not wired into the build.

M7 packaging is in this folder: `install.sh`, `build.sh`, `run.sh`, `README.md`, and `docker/rehearse-ci.sh`. `web/` is committed. Host debug is unchanged.

M6.5 gives each port one unsent snapshot. The clock publishes it. Egress takes it when the previous send returns and finishes that batch. Reliable credit starts at the claim, and an unclaimed far stripe is repaid from the visible set. Release ramp, 2026-12-12, `PORT=7200`, seed 1, `terrain.txt`: score **3500**, tie-break 22,197 bytes/player/s. 1000, 2000, 3000, and 3500 passed with visibility 100%. 4000 failed on input latency and 1.13% missed ticks. Mailbox p99 at that stall was 55 ms. `aged_sent` stayed 0 on the passing steps and spiked only while send p99 was about 200 ms. The 3500 half-step received ticks (`results/m6.5-egress-slot-ramp.json`).

M6.4 keeps near and far on fixed schedules. The near walk runs every tick. The 155 walk and far `STATE` run only on the viewer's stripe, including while a batch is still unreleased. A held batch no longer drops `STATE`. The 255 cap drops far records before near records. F-SnapshotOmit covers that. The two sheds on `m6.4-interest-shed` scored 1500 and 2000 (`docs/m6.4-shed-review.md`). This attempt's Release ramp scored **3000** (visibility 100% at 1000, 2000, and 3000). 4000 collapsed on a ~40 s mailbox backlog, and the 3500 half-step received no ticks (`results/m6.4-always-tier-ramp.json`). Do not start M7 `install.sh`, `build.sh`, or `run.sh` until a ramp clears 3000.

M6.3 is the parent. `LEAVE` is split at 322 ids and a tick is capped at 255 datagrams. One batch per tick. Egress stays a sender. The Release ramp scores 3000; 4000 and the 3500 half-step fail on visibility, and the process does not abort (`Plan.md` §9, `results/m6.3-ramp.json`).

M6.2 replaced the depth-2 A/B flip with `PortBatchPool`. The clock `HandOff`s a batch before `Tell`; egress `Release`s it after send. F-BatchHold is green. `Parallel.For` still leaves about 5 KB/step; an unpublished `Acquire` does not.

Release ramp, 2026-12-10, `PORT=7200`, seed 1, `terrain.txt`, same bot command as M6.1 (`docs/egress-timeline-findings.md`): **1000 PASS** (tick p99 11 ms), **2000 PASS** (tick p99 16 ms), **3000 PASS** (tick p99 32 ms, 0 drops, 0 missed ticks). Score 3000. Settled mailbox p99 about 3 / 8 / 14 ms and send p99 about 4 / 10 / 17 ms. No `Collection was modified`. `udp_fail` stayed 0. Send cost did not fall versus M6.1.

M6.2 aborted at the end of its 3000 step (`exit 134`) on `DATA datagram 1816 exceeds 1400`. M6.3 closed that abort. The open limit is visibility past 3000, which is M6.4.
