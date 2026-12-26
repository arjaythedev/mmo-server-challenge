# ChristmasKrampus: work packets

Written for: coding subagents, each starting cold. Every packet is self-contained. `PLAN.md` is the shared spec: read it
first (sections 2–5). Rules for all packets are in `MANAGER.md` section "Rules every subagent gets"; the manager pastes them
into the dispatch. Work in your own git worktree on your own branch off `krampus/main` (the manager creates it), commit per
logical step, never push.

Dependencies: K0 → K1 → K2 → K4, and K3 starts after K1 (it needs the grid/records interface) and merges before K4.
K2 and K3 touch different files by design (K2: threading and send; K3: `Visibility/`). Interface fixed in K1:
```csharp
interface IVisibility { // called in phase P3 for one viewer; appends the viewer's STATE records for this tick
    int Build(int viewerSlot, uint tick, Span<byte> dst, ref ViewerState vs); } // returns bytes written, 0..n frames
```

---
## K0 — Foundations, measurements, harness (about 2 h)
**Goal:** a building project with the shared modules copied, the harness verified, and the numbers that decide the visibility design.
1. Project `../ChristmasKrampus.csproj` already exists (empty `Program.cs`). Add a test project `../ChristmasKrampusTests` (xunit as in `../FantasyPilotMikeTests`) and register both in `../FantasyPilotMike.slnx`. Make `../build.sh` also publish Krampus to `../publish-krampus/` (keep the old publish unchanged; old server must still build and pass its 218 tests).
2. Copy the modules in `PLAN.md` §4 (keep BOMs, namespace `ChristmasKrampus.*`). Copy their golden tests; green.
3. Read `PLAN.md` §3.3 and measure with the OLD server (`bench/validate.sh` does not apply; use `bench/run-local.sh LABEL <entry> ramp Features__LogTickTelemetry=true START=14000 MAX=15000 BINNAME=FantasyPilotMike`): for 15k players near the hotspot transition, the distribution (p50/p90/p99/max) of visible-set size per viewer and near-tier count per viewer. If no tool exists, add a temporary counter in the old server in a scratch worktree (never commit to the old server's branch).
4. Read the bot's visibility check in `../../../crates/bot` (tide-bot, read only) and write down, in `docs/visibility-findings.md`, whether sending records inside 155 but outside 50 every tick is penalised, and the exact bytes-per-player/s fail rule.
5. Decide H1/H2 from the measurements (`PLAN.md` §3.3) and record the decision and numbers in `docs/visibility-findings.md`.
**Done when:** `dotnet build` and both test projects green; `bench/validate.sh L0 k0` passes; `docs/visibility-findings.md` exists with numbers; one commit per step.

---
## K1 — Single-worker conformant server (about 6 h; the largest packet)
**Goal:** `tide-bot --mode check` says CONFORMANT with `KRAMPUS_WORKERS=1`, written with the worker abstraction so K2 only adds threads.
1. `Program.cs`: plain `Main`, env parsing (`PORT`, `HOTSPOT_SEED`, `TERRAIN`, `KRAMPUS_WORKERS`, `KRAMPUS_PIN`, `KRAMPUS_CPU_MAP`, `TICK_CATCHUP`), bind 16 UDP sockets non-blocking (`SO_REUSEADDR`, big `SO_RCVBUF`/`SO_SNDBUF`), start workers, block until SIGTERM. No Akka, no hosting.
2. `Worker`, `TickClock` (absolute deadlines, `TickSchedule` catch-up), `Barrier` (spin-then-block; with N=1 it is a no-op).
3. Ingress: `recvmmsg` (P/Invoke, 64 per call), cookie handshake, parse, dispatch. Game opcodes ≥ 0xA0 ignored; malformed core opcode drops the client.
4. Session/reliable logic ported from `ReliablePipe.cs`/`SessionTable.cs`/`OutboundReliable.cs` with their tests.
5. World: global SoA arrays, spawn (uniform onto the legal mask; ADR-016/017 rules in Plan.md; copy `DrawUniformSpawn` logic and its test), movement via `Movement.cs`, hotspot via `HotspotPath.cs` (HOTSPOT also on `tick % 1200 == 0`), USE, LAYER, timeouts, LEAVE fan-out.
6. Visibility v0: straightforward and correct (50-unit grid, exact distances, hysteresis); implement `IVisibility`; keep it simple, K3 replaces it. Records table in cell order from the start (`PLAN.md` §3.2 P2).
7. Send: `sendmmsg`, GSO train as in `PortIo.SendTrainMmsg`, flush at 64 KB, never block.
8. Unit and deterministic tests: same seed + same scripted inputs as the old `World` ⇒ identical positions per tick for 300 ticks; golden bytes for every datagram class.
**Done when:** L0 green; `bench/validate.sh L1 k1` prints CONFORMANT; `validate.sh L2 k1` with `START=1000` passes 3 steps (at least 3k players, any speed); no allocations after warmup in a 60 s run (GC count flat; report the number); report the `CPU µs per player-tick` at 3k and 5k (use `perf stat` or `/proc/<pid>/stat` deltas).

---
## K2 — Worker team (about 5 h)
**Goal:** N workers, pinned, sharded sockets and slots, one barrier per phase boundary, inline send. Conformant at N=8 and faster per player-tick than the old server.
1. Port-to-worker mapping `p % N`, slot stripes `w + N*k`, per-worker session rows, send buffers, reliable queues. Remove any cross-worker lock.
2. Phase P1 → barrier A → P2 → barrier B → P3 → P4 exactly as `PLAN.md` §3.2. P2: first serial on worker 0 (measure the cost at 15k; only parallelize if > 0.5 ms).
3. `sched_setaffinity` pinning, `KRAMPUS_PIN=0` to disable, startup line printing `ProcessorCount`, the CPU map, per-CPU `thread_siblings_list`, N.
4. Late-tick handling at the first barrier; stats counters (per worker): `tick_ms` histogram, `late_ms`, `skip`, `send_fail`, `rx/tx datagrams`, GC counts, printed once per 5 s on stdout only when `KRAMPUS_STATS=1` (default off, matching the scoring `run.sh`).
5. Tests: barrier correctness (stress 1e6 epochs, N=8), deterministic result equal across N=1,2,8.
**Done when:** L0, L1 at N=8 and N=1 CONFORMANT; `validate.sh L2 k2` with `START=8000` passes 3 steps; report µs per player-tick vs K1 and vs the old server at 10k (same harness, same seed); no `send_fail` at 10k.

---
## K3 — Visibility engine (about 5 h; start after K1, merge after K2)
**Goal:** replace Visibility v0 with the design chosen in `docs/visibility-findings.md`, in `Visibility/` only.
1. Near tier per H1 (shared cell-block payload) if K0 showed dense clusters; otherwise exact per-viewer near walk using the cell-ordered table with run-copy of consecutive cells.
2. Far tier on the stripe with exact distance and enter 150 / keep 155 hysteresis (H2 bitset, or port `HistoryAoi.cs`). Enter/leave diffs produce reliable INFO (before the first STATE record of a newly visible player) and LEAVE frames (>155, split to fit 1,400 B) as the protocol requires.
3. Bytes check: verify per-player bytes/s and datagrams/s against the 100 KB / 100 datagram fail rule at 15k near the hotspot, and report them.
4. A property test: for random worlds, the new engine's visible sets equal a brute-force reference (≤50 always present each tick; 50–150 present within 4 ticks; nothing beyond 155; hysteresis).
**Done when:** the property test passes for 200 random worlds; L1 CONFORMANT; `validate.sh L2 k3` at `START=14000` passes 3 steps on the K2 build plus K3; report `interest` CPU µs per viewer-tick vs the old server.

---
## K4 — Hardening and ship decision (about 4 h)
**Goal:** pass the ship gate or record why not.
1. Join waves (all clients HELLO within seconds), timeouts, BYE, `LEAVE` fan-out, reliable resends under loss (`tide-bot` loss modes if any), terrain layers, memory cap behaviour (slot cap reached ⇒ close with no id, as the old server).
2. GC and memory: flat GC count, RSS under 2 GB at 20k.
3. Run `validate.sh L3` and `L4` through the manager. Fix regressions (profile with `perf` or counters, one change at a time, A/B each on a fixed seed).
4. Docs: `ChristmasKrampus/README.md` (design, env knobs, how to run the validation levels), update `../README.md`, `../AGENTS.md`, `../Plan.md` only if the owner decides to ship (changing `run.sh`/`build.sh` is the owner's call).
**Done when:** the T2 gate in `PLAN.md` §8 is either met with logs attached (paths in the final report) or the report states which gate item failed and the numbers.
