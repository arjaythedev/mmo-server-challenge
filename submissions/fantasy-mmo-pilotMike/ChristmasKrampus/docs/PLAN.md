# ChristmasKrampus: plan

Status: draft 2026-12-23. Owner decides what ships. Deadline 2026-12-26, last push 2026-12-25.
Companion files: `MANAGER.md` (manager agent prompt), `PACKETS.md` (work packets K0–K4 for subagents).

## 1. Why this project exists

`FantasyPilotMike` (Akka.NET, the entry in `../FantasyPilotMike/`) scored 14k officially. Seven micro-changes
(egress nice, early publish, pool width, scratch arrays, run-copy, parallel move, catch-up) measured no gain, so the remaining gain
has to come from a different structure. The top entry (#18, about 28k, same box) differs in structure, not in language:

| | FantasyPilotMike (14k) | Top entry #18 (~28k) |
|---|---|---|
| Threads | tick thread + Parallel.For pool (8) + 4 egress + 2 ingress ≈ 20 runnable on 8 vCPU | N pinned workers (N = hardware threads), nothing else |
| Hand-off | pack on one core → egress on another core, about 1.3 GB/s crossing cores at the burst | build and `sendmmsg` on the same core, data hot |
| Ownership | shared tables, a serial tick thread does drain/move/grid | each worker owns sockets (ports `p % N`) and player slots |
| Sync | tick thread + two fork/join barriers + signals | one spin/futex barrier per tick |
| GC | Server GC, 8–17 ms pauses at join waves | none |

Evidence for "CPU per player-tick, made worse by oversubscription": at 15k the burst used about 560% of the box's roughly 500%
SMT-adjusted capacity (pool 296%, egress 197%, tick 67%); pool cost per player-tick is 5.8 µs officially vs 3.1 µs locally; the
fork/join barriers cost about 0.05 ms per tick, so locks are not the problem. Reading: `../docs/threading-rework-plan.md`,
`../docs/top-entries-comparison.md`. The top entry's source is read-only reference at
`/tmp/claude-1000/s/871196801537/scratchpad/top18/{worker.goose,shim.c}` (may be gone; do not copy code from it, copy ideas).

**Goal:** a from-scratch server with the top-entry shape that is conformant first, then measurably faster than the shipping
server on our harness. **Honest expectation:** conformant core plausible in the time left; beating 14k officially is uncertain; we
cannot see official-box SMT effects locally. The ship gate (section 8) decides, not hope.

## 2. Scope

In: everything `tide-bot --mode check` and a ramp need: UDP cookie handshake, game HELLO/WELCOME/INFO, MOVE, USE/RESULT, LAYER,
HOTSPOT, STATE/TICK_END, LEAVE, reliable lane (resend, cursors), 5 s timeout, terrain (`terrain.txt`), `/web` client unchanged.
Out: Akka, Generic Host, DI container, actors, boss/story/cast game layer (opcodes ≥ 0xA0 are ignored by the server per
Plan.md; confirm `check` passes without them), telemetry export. Do not touch terrain, spawn, wire or rules (AGENTS.md).

Contract source of truth: repo-root `docs/CORE.md`, `docs/PROTOCOL.md`, `../Plan.md` §2–§3 (fixed contract table), `../data/core.json`.
Where `../Plan.md` and any other file disagree, Plan.md wins.

## 3. Architecture

### 3.1 Threads and ownership
- `N = KRAMPUS_WORKERS` env, default `Environment.ProcessorCount` (the official box reports 8; harness v2 sets `DOTNET_PROCESSOR_COUNT=8`).
- Worker `w` is a dedicated `Thread` (not ThreadPool), `sched_setaffinity` to CPU `w` via P/Invoke (env `KRAMPUS_PIN=0` disables; env `KRAMPUS_CPU_MAP=0,2,4,6,1,3,5,7` overrides because the SMT sibling layout of the official box is unknown).
- Worker `w` owns UDP ports `p` with `p % N == w` (16 ports → 2 each at N=8), their non-blocking sockets, and every player that connected through them. A player never changes owner. No cross-thread ingress queue exists.
- Player slots: global SoA arrays (`X,Y,Dx,Dy,Layer,Flags,Id`) sized to a hard cap (default 40,000) and preallocated. Worker `w` allocates slot `w + N*k`; it iterates only its own slot list. Cross-worker reads of X/Y happen only after the barrier that publishes them.
- No Akka, no `Task`, no `async` in the tick path, no allocation in the tick path (verify with `GC.CollectionCount` staying flat after warmup; `GCSettings.LatencyMode = SustainedLowLatency`, Server GC off, `TieredPGO` off, `TieredCompilation` quick-jit for loops off or ReadyToRun; measure).

### 3.2 Tick phases
One shared `epoch` counter and a spin-then-block barrier (spin about 20 µs with `Thread.SpinWait`, then `ManualResetEventSlim`/futex via `Monitor`; a pure spin barrier is allowed only with `workers ≤ vCPU`). Clock: worker 0 computes the absolute 50 ms deadline and publishes `tickIndex` at the first barrier; `TICK_CATCHUP=K` (default 1): if more than K whole intervals late, jump to the elapsed index (the existing `TickSchedule.NextIndexAfter` semantics; AGENTS.md rule amended by ADR-005, confirm in `../Plan.md`).

| Phase | Who | Work |
|---|---|---|
| P0 wait | all | sleep to deadline (worker 0), others wait on barrier |
| P1 ingress+simulate | each worker, own ports/players | `recvmmsg` (batch 64) on own sockets until EAGAIN; cookie/handshake; parse frames; apply HELLO/LAYER/USE/MOVE in the contract order; step own players; write X/Y/Flags to global SoA; collect own joins/leaves |
| barrier A | all | positions published |
| P2 grid | worker 0 (measure; others spin) or parallel histogram | counting sort of all players by 50-unit cell → `CellStart[]`, `Order[]`, and the 13-byte STATE record table in cell order (`Records[]`, written once per tick) |
| barrier B | all | grid published |
| P3 build+send | each worker, own viewers | per viewer: reliable frames, then STATE(T), then TICK_END(T); build directly into the worker's private send buffer; `sendmmsg` with UDP_SEGMENT (GSO) inline, flush at 64 KB, `MSG_DONTWAIT` |
| P4 housekeeping | each worker | timeouts (5 s silence), BYE, reliable resends (never stamped with the tick being built), stats counters |

Order rule that conformance depends on (Plan.md §3, "Wire traps"): reliable frames, then STATE(T), then TICK_END(T); a resend rides a
later snapshot at least 5 ticks after the batch that carried it; every datagram counts toward `nseg` for its tick.

### 3.3 Visibility engine (the part most likely to decide the score)
Rules: ≤50 every tick; 50–155 at least every 4th tick including enter/leave; enter at ≤150, keep to 155; never a record beyond 155; ≥99.9% visibility.
- **Near tier (≤50, every tick).** Cell size 50. The 3×3 block around the viewer's cell has maximum distance about 141 < 155, so a superset is legal. Hypothesis H1: build the block's record run once per cell-block per tick and give each viewer in that cell one `memcpy` (or an `iovec` gather) plus a small per-viewer header. At the hotspot this is O(viewers + cells) instead of O(viewers × visible). **Check before relying on it:** that the bot's visibility check does not penalize extra records inside 155, and what `--mode check` says; and the bytes budget (100 KB or 100 datagrams per player per second fails a step), because a superset sends more bytes.
- **Far tier (50–155, every 4th tick).** A cell superset cannot work (a 9×9 block reaches 353 units). Needs an exact distance test per viewer on its stripe `(tick & 3) == (id & 3)` and hysteresis (enter 150, keep 155). Hypothesis H2: a per-viewer visibility bitset (`ulong[cap/64]`, 40k players → 5 KB per viewer, 200 MB at 40k; use 24k cap by default, about 72 MB) gives exact enter/leave by XOR and the hysteresis; cost O(cap/64) per viewer per stripe tick. Alternative: the existing `HistoryAoi.cs` (`../FantasyPilotMike/Simulation/HistoryAoi.cs`, docs `../docs/history-aoi-plan.md`) — read it before choosing.
- **Measure first (packet K0):** at 15k and the hotspot, the distribution of visible-set sizes per viewer and bytes per player per second, from the existing server with `Features__LogTickTelemetry=true`. H1 only pays if clusters are dense; do not assume.
- Records come from the single cell-ordered table, so far-tier copies of consecutive cells are also runs (the run-copy trick, `Wire.WriteStateFrame`).

### 3.4 Send path
Per worker: one 64 KB send buffer, one `msghdr`/`iovec`/`cmsg` array, `sendmmsg` with UDP_SEGMENT = 1,395 B segments as in `PortIo.SendTrainMmsg` (`../FantasyPilotMike/Transport/PortIo.cs`), GSO fallback to plain `sendmmsg` on EIO. On EAGAIN/ENOBUFS keep unsent data for the next tick's head, count `send_fail`, never block. Datagrams ≤ 1,400 B. This is the only place the kernel is entered per tick besides `recvmmsg`.

### 3.5 Reliable lane and sessions
Per-session reliable state (cursor, pending body, resend queue) lives in a worker-private `SessionRow` array. Port `../FantasyPilotMike/Simulation/ReliablePipe.cs`, `SessionTable.cs`, `OutboundReliable.cs` logic and tests, minus the cross-thread lanes. Cookies: `../FantasyPilotMike/Transport/CookieJar.cs` (stateless, bound to IP:port).

## 4. Reuse (copy, then adapt; the entry must stay self-contained, so no ProjectReference from the server to FantasyPilotMike)

| Copy from `../FantasyPilotMike/` | Use |
|---|---|
| `Net/Wire.cs`, `Net/Opcodes.cs`, `Net/PlayerNames.cs`, `Net/FrameInspector.cs` | wire encoders and decoders (632 lines, golden-tested) |
| `Simulation/Movement.cs`, `SplitMix64.cs`, `HotspotPath.cs`, `UseTable.cs` | bit-exact game math (f32, f64 splitmix) |
| `Terrain/TerrainMap.cs`, `TerrainValidator.cs` | terrain mask; `../terrain.txt` and the `TERRAIN` env |
| `Transport/CookieJar.cs`, `EndpointId.cs` | handshake |
| `Transport/PortIo.cs` (send-train pieces only) | GSO `sendmmsg` P/Invoke, 1,395 B segments |
| `Simulation/TickSchedule.cs` | deadlines, catch-up |
| Tests: `../FantasyPilotMikeTests/WireGoldenTests.cs` and friends | golden bytes; the new test project may reference the old server project to compare outputs byte for byte (tests only) |

Preserve file BOMs when copying (AGENTS.md). Namespace `ChristmasKrampus.*`.

## 5. Build, publish, run

`../build.sh` today publishes `FantasyPilotMike` to `../publish/`. Krampus publishes to `../publish-krampus/` (`dotnet publish -c Release -r linux-x64 --self-contained false` as the existing script does) until the ship decision. `../run.sh` stays on `FantasyPilotMike` until the ship gate passes; shipping Krampus means changing `BIN` in `../run.sh` and `build.sh` to the Krampus binary in one commit (and updating `../README.md`, `../AGENTS.md`, `../Plan.md` where they describe the architecture; Plan.md wins). The old server stays in the repo as the fallback.

## 6. Test strategy
1. `tide-bot --mode check` is the conformance gate (needs a built `tide-bot`, `../../../target/release/tide-bot`).
2. Golden-byte unit tests for every encoder copied or changed (reuse `WireGoldenTests`).
3. Deterministic world tests: two servers (old and new) given the same seed and the same input script must produce the same positions per tick (movement, hotspot, spawn are shared math).
4. Harness v2 for performance (section 7). Never compare numbers across harnesses.

## 7. Harness and validation levels (details in `../ChristmasKrampus/bench/`)
`bench/run-local.sh` = harness v2 (server `taskset -c 4-7`, `DOTNET_PROCESSOR_COUNT=8`, bot `taskset -c 0-3,8-15`, random or fixed seeds, `flock /tmp/claude-1000/ramp.lock`). `bench/validate.sh` wraps it in levels:

| Level | Cost | Meaning |
|---|---|---|
| L0 | ~3 min | `build.sh` + `dotnet test` green |
| L1 | ~2 min | `tide-bot --mode check` CONFORMANT |
| L2 | ~6 min | abbreviated ramp: 3 steps from `START` (default 8,000): every step passes |
| L3 | ~25 min | A/B vs the shipping server, 2 seeds, 14k to 18k: Krampus score ≥ base score + 1 step in both rounds, or equal with p95 tick lower by ≥ 15% at the highest common step |
| L4 | ~7 min | 5-minute hold at the claimed count passes |

Calibration facts: harness v2 scores `3365485` at 14–15.5k depending on the ramp start; official was 14k. Ramps from 15k scored 17–17.5k, so absolute local numbers run 20–25% above official: gate on relative gains only.

## 8. Outcome tiers and ship gate
- T0 (target by the end of K1): conformant, single worker. Branch only.
- T1 (end of K2): conformant at N=8, ramp parity within 1 step of the shipping server at L2/L3.
- T2 (end of K3/K4): L3 win (rule above) in two rounds on two seeds, L4 hold passes, `dotnet test` green, check CONFORMANT, no `send_fail`, flat GC count after warmup. Only then does the owner decide to switch `run.sh`.
- Otherwise ship nothing; the work stays on the branch for later. One official run remains, so a regression cannot be seen before it is scored: that is why T2 requires the A/B win, not just conformance.

## 9. Schedule (about 36 hours of wall clock left at drafting time; agents run in parallel, the benchmark machine does not)
Packets are sized as large sessions so each ends with a runnable, validated artifact: K0 (about 2 h), K1 (about 6 h), K2 (about 5 h), K3 (about 5 h, can start in parallel with K2 behind an interface), K4 (about 4 h). Benchmarks serialize on the lock, so the manager schedules L2/L3 slots; a packet never starts a ramp itself unless the manager says so. If K1 is not conformant by hour 14, stop and keep the branch; do not spend the last day on this.

## 10. Risks
- Rewrite correctness: conformance traps in Plan.md §3 are subtle (nseg, resend stamping, HOTSPOT on period change, LEAVE fan-out). Mitigation: port logic with tests, do not re-derive from the protocol docs alone.
- SMT and the unknown sibling map: cannot be reproduced locally; `KRAMPUS_CPU_MAP`, `KRAMPUS_WORKERS` env knobs and a startup line printing CPU topology.
- Spin barrier on an oversubscribed box burns CPU: spin-then-block, verify with the harness that `ProcessorCount` workers do not starve the kernel's softirq (cpu_irq).
- Time: one official run left. This plan can legitimately end with "not shipped".
