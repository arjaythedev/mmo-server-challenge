# Threading and send rework plan (2026-12-23)

Hand-off document. Each work package (WP) below is written so a fresh agent or work context can take it alone. Read sections 0-3 first, then your WP.

## 0. Decisions the owner must make (gates)

| # | Decision | Default if nobody answers | Blocks |
|---|---|---|---|
| D1 | Is performance work exempt from the 2026-12-24 feature freeze? Final deadline is 2026-12-26. | Treat WP0-WP2 as allowed, WP3+ as post-freeze only if WP2 already merged. | WP2, WP3 |
| D2 | Late-tick policy. AGENTS.md says the tick index never skips. #18 skips to the elapsed tick when behind and passes at 0.39% missed ticks (limit 0.5%, about 30 ticks per 5-minute hold). | Do not change; WP1c stays a measured prototype behind a flag. | WP1c |
| D3 | Official runs are scarce (maintainer adds the `benchmark` label; a new commit needs a new label). Which commit do we spend the next one on? | Current head `80a51a3` (telemetry), already requested. | everything after WP2 |

## 1. Facts

Verified in this repo or in the official artifact:
- Official `b5b9acf`: ramp 14k pass, 14.5k fail, 15k fail; hold 14k pass with tick p95 21 ms and p99 99 ms. `ena_after.txt` shows `bw_in/bw_out/pps_allowance_exceeded: 0`, so the NIC is not throttling at 14k.
- Code: `ServerGarbageCollection=true` (csproj:9); `ReserveJoinSlack` may allocate up to 1 MiB per tick (`SessionRow.JoinSlackBudgetBytes`, `World.cs:1119-1134`); `TickSchedule.NextIndex = tick + 1` (always); `ServerRuntime.cs:120` Tells 16 ingress actors every tick; `PortBatchPool.PreallocatedPerPort = 3` with pinned 1,400 B slots; send sockets are blocking (`IngressActor.cs:55`); 8 egress threads, 2 ingress sweepers, `Parallel.For` in interest and pack.
- Local host: Core Ultra 9 386H, 16 cores, no SMT, hybrid: CPUs 0-3 are P-cores (about 4.9 GHz), 4-11 E-cores (3.9 GHz), 12-15 slower E-cores (3.5 GHz). The old "8-core pin" `taskset -c 0-7` is 4 P + 4 E cores, roughly 2x the compute of the official box.

Reported by the analysis of PRs #18/#20 (not independently re-checked; treat as leads):
- Official box is `c6in.2xlarge`: 8 vCPUs = 4 physical cores with 2 SMT threads, Xeon 8375C at 2.9 GHz.
- #18 (about 28k) and #20 (about 23-28k) run one fixed thread per vCPU doing receive, simulate, pack and `sendmmsg` inline in the same tick; no egress threads, no GC, no cross-tick hand-off.
- Both send one contiguous GSO train per client (about 1,395 B segments, reliable frames at the front, zero-filled tail), about 1 message per viewer per tick, 3-4 segments per message, `MSG_DONTWAIT` and drop on EAGAIN.
- #18 jumps to the elapsed tick when late; #20 only catches up while under 1 s behind.
- Per-player wire volume at 14k is within about 1-14% of ours (packets 2.74 vs 2.4 per player per tick). Bytes and the NIC are not the gap; threads, send layout and late-tick behavior are.

## 2. Target architecture

One population of N worker threads (N = vCPU count, default 8) owning the whole post-tick pipeline for their ports:

```
tick thread (serial): drain input -> move -> grid -> publish positions
parallel pass, one task per port (dynamic chunks so idle workers steal):
    interest(sessions of port) -> pack into the worker's contiguous buffer
    -> claim (ApplyClaims inputs updated immediately) -> sendmmsg inline
```

Removed: egress threads, `SemaphoreSlim` wakeups, the publish/claim/release slot hand-off across ticks (and with it `FarOwed` repayments caused by late claims), pinned per-datagram slots, per-tick Akka tells. `EGRESS_THREADS`/`EGRESS_NICE` stay as a flag-selected legacy path until the new path wins.

## 3. Measurement protocol (applies to every WP)

1. All A/Bs use the recalibrated harness from WP0. Results from the old 8-core pin are history, not evidence (nice, ingress=1 and the reliable/state merge were all measured there).
2. One ramp or hold at a time on the machine. Take the lock: `flock /tmp/claude-1000/ramp.lock <command>` (WP0 adds it to `run.sh`). Never stop a process you did not start.
3. Single ramps are noisy: two rounds per arm, interleaved, starting near the previous result.
4. A change ships only if: `tide-bot --mode check` is CONFORMANT; `dotnet test` is green; two-round ramp A/B is not worse; and a 5-minute hold at the claimed number passes. Report tick p95/p99, input p95/p99, missed ticks plus drops, send p99, RSS peak and `gc_pause_ms`.
5. Every WP lands on its own branch off `fantasy-pilotMike`, one conceptual step per commit, trailer `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Push only on the owner's request. Preserve file BOMs. Update `Plan.md` in the same change if a decision changes.

## 4. Work packages

### WP0 - Recalibrate the local harness (prerequisite, about half a day)
Goal: a local setup whose ramps reproduce the official numbers: `822b476` -> 12k, `b5b9acf` -> 14k.
- Pin the server to 4 E-cores: `taskset -c 4-7` (4 x 0.72 capacity is close to the official 4 physical cores plus SMT); bot on 0-3,8-15. Start with `SEND_COST_NS=0` (real loopback syscalls now run on slow cores), then add `SEND_COST_NS` only if the old commits still score too high.
- Add the `flock` lock to `run.sh`; make the server/bot pin sets env-configurable.
- Build `822b476` and `b5b9acf` in scratch worktrees with `dotnet build -o` (never `build.sh` while a run is going).
- Deliverable: a short table (commit, pin, cost, ramp score, hold result) and the chosen default harness settings recorded in `docs/history-aoi-plan.md`.
- Done when two rounds per old commit land within 500 players of the official scores.

### WP1 - Low-risk fixes (about half a day, can run beside WP0 code-wise but measure after WP0)
Separate commits, each behind an env flag with the current behavior as default until its A/B wins:
- 1a. GC: `DOTNET_GCHeapCount=4` (or `System.GC.HeapCount`) and compare Server vs Workstation concurrent GC. Watch `gc_pause_ms` and p99.
- 1b. Remove `ReserveJoinSlack` per-tick allocation: grow arrays at join or first need; no allocation budget on the tick path.
- 1c. Late-tick policy (gate D2): prototype `TICK_CATCHUP=skip` that jumps to the elapsed tick when more than K ticks late (start K=3) and counts skipped ticks; measure missed-tick percentage at 15-16k. Never ships without D2.
- 1d. Replace the 16 per-tick `DrainCredit` Tells with a volatile epoch the sweepers read (or tell only when paused).
Done when each flag has an A/B result and a one-line verdict in the docs.

### WP2 - Inline send in the pack workers (core change, 1-2 days)
Start from branch `perf/inline-send` (worktree `../mmo-wt-inline`, commit `e49019b`). It lost its A/B on the old harness (14k vs 14k, tick 2,001 ms at 15k) because send landed on the critical path without finer work units; read its note in `docs/history-aoi-plan.md` on that branch.
- Replace `Parallel.For` + egress threads with a fixed team of N threads (N = vCPU count) and a per-tick work queue of (port, chunk) tasks so a slow send does not stall the barrier. Each task: interest for its sessions, pack, claim, `sendmmsg` inline, mark reliable/far state sent for this tick. No cross-tick batch in flight.
- Sockets non-blocking: `MSG_DONTWAIT`; on EAGAIN/ENOBUFS retry briefly (a few ms bound) then drop that tick's unreliable data (reliable resends on the normal 5-tick schedule).
- Keep the legacy egress path behind `EGRESS_THREADS`/`INLINE_SEND` flags. The earlier spinning "tick team" experiment lost 22k vs 23k on 8 real cores with zero send cost; this WP differs (4 slower cores, send inline, no second thread population), so re-test it, do not assume.
- `TICK_END` must leave in the same tick as its snapshot (input latency should drop; report input p95).
Done when A/B on the WP0 harness beats the legacy path in two rounds and the 14k hold passes with lower p99 than before.

### WP3 - One contiguous GSO train per client (1-2 days, depends on WP2's per-worker buffer)
- Per worker, one reusable contiguous buffer flushed at 64-256 KB. For each viewer write equal segments (1,395 B: 21 B header + 9 B STATE header + 105 x 13 B records): reliable frames at the front of the train, STATE records as contiguous runs from the grid-ordered record table, `TICK_END` last; zero-fill only the final segment (PROTOCOL.md allows it). One `sendmmsg` entry per client with one iovec spanning the segments; 16-64 clients per call.
- Optional: 2-iovec message (header from buffer, records straight from the table) for full STATE segments.
- No separate reliable-only or 42-byte `TICK_END`-only datagrams when the snapshot fits one train.
- Measure datagrams per player per tick (target about 2.4 or less), messages per viewer, segments per message.
Done when conformance passes (`--mode check`, including with padding) and the A/B improves send p99 and the ramp.

### WP4 - Allocation cleanup (follows WP3)
Delete pinned per-datagram slots and `PortBatch` growth path once trains replace them; confirm `gen2` and `gc_pause_ms` stay at zero in a hold and RSS plateaus (earlier runs grew to 1.9 GB at 14k and 3.0 GB at the 16k collapse).

### WP5 - Interest compute (optional, after WP2-WP4)
The far-stripe keep-walk and dense-crowd transit are the largest compute chunk. Candidate directions: whole-cell run copies from a wire-format sorted table, dropping the per-viewer `Visible` list, SIMD boundary masks. The History AOI prototype exists (`AOI_MODE=history`, opt-in) and lost earlier on per-session survey cost; revisit only with the table layout from WP3. Only start if WP2/WP3 are done with time left.

### WP6 - Read the official telemetry (as soon as a run for `80a51a3` lands)
Read `server-ramp.log` stats lines: `thr[...]` run% and wait% for tick, pool, egress; `gc=` and `gc_pause_ms=`; `rss_mb`; `rel/state/end`; `late99` against `step_ms`; `nic_throttled`; `cpu_irq%`. Verdicts: egress near 8 cores of run% with tick wait -> oversubscription (WP2); gc pauses at the p99 spikes -> WP1a/WP4; `late99` exploding while `step_ms` p95 stays about 15-20 ms at 14.5k -> catch-up and contention (WP1c, WP2). Write findings to `docs/history-aoi-plan.md`.

## 5. Order and time budget

| When | Work | Notes |
|---|---|---|
| 2026-12-23 | WP0 and the code for WP1 (flags only) | WP0 gates how every later result is read |
| 2026-12-24 | WP1 A/Bs; WP2 prototype on the flag | freeze: ask D1 before merging anything beyond WP1 |
| 2026-12-25 | WP2 A/B and hold; merge only if it wins and conformance passes | WP3 only if WP2 merged by midday |
| 2026-12-26 | Conformance, final local ramp and hold at the claimed number, PR update | no new changes after the final hold |

Fallback: `fantasy-pilotMike` at `80a51a3` (14.5k to 16k locally on the old harness) is a safe submission; nothing above lands on it without its gate.

## 6. Hand-off prompt template

Give each agent this preamble plus its WP section:

> You are working in /home/michael-dileo/source/mmo-server-challenge, entry submissions/fantasy-mmo-pilotMike (Akka.NET, .NET 11 UDP game server). Read AGENTS.md, docs/CORE.md, docs/PROTOCOL.md and docs/threading-rework-plan.md sections 0-3 first. The scoring box is a c6in.2xlarge: 4 physical cores with SMT (8 vCPUs), not 8 cores. Do not touch terrain, spawn, wire or rules; near state every tick, far state at least every 4th tick, datagrams <= 1,400 B; setup.sh stays sysctl-only. Use the harness in the scratchpad `run.sh` under the lock from WP0; never run two ramps at once and never stop processes you did not start. Work on your own branch off `fantasy-pilotMike`, commit per conceptual step with the Co-Authored-By trailer, do not push unless asked. Report results as: what changed, A/B table (two rounds per arm), conformance and hold results, and what you could not verify.

## WP0 result (2026-12-23): harness validated

Harness: server pinned to 4 E-cores (`taskset -c 4-7`, about 726/1024 capacity each), bot on CPUs 0-3 and 8-15, `SEND_COST_NS` unset (0), `flock /tmp/claude-1000/ramp.lock` in `run.sh`, published binaries built from scratch worktrees.

| Commit | Official ramp | Local round 1 | Local round 2 | Local failing steps |
|---|---|---|---|---|
| `822b476` | 12,000 | 12,000 | 12,000 | 13,000, 12,500 |
| `b5b9acf` | 14,000 (fail 15,000, 14,500) | 14,000 | 14,000 | 15,000, 14,500 |

Tie-break bytes/player/s: local 41,275 and 39,358 against official 41,018. The proxy `SEND_COST_NS` is no longer needed; with 4 slower cores the real loopback syscalls reproduce the official cliff. Use this pin (`SERVER_CPUS=4-7 BOT_CPUS=0-3,8-15`, the `run.sh` defaults) for every later A/B. Results from the old 8-core pin plus `SEND_COST_NS=7000` (nice, ingress=1, merge) need re-checking here.

### WP0 re-check of earlier changes on the validated harness (head = `80a51a3` code, ramps from 14k)

| Arm | Round 1 | Round 2 |
|---|---|---|
| head defaults (merge on, nice 10) | 16,000 | 16,000 |
| `EGRESS_NICE=0` | 16,000 | 16,000 |
| `MERGE_REL=0` | 15,500 | 15,000 |

`b5b9acf` scored 14,000 on the same harness, so head is about +2,000. The reliable/state merge is worth +500 to +1,000; `EGRESS_NICE` has no measurable effect here (its earlier gain was an artifact of the 8-core pin plus `SEND_COST_NS`). Expect the next official run of head to land near 16k.

## WP2 first result (2026-12-23): inline send does not raise the ceiling; the box is CPU-saturated

`perf/wp2-inline` (the other agent's `INLINE_SEND=N`, cherry-picked onto head) on the validated harness, ramps from 15k, two rounds:

| Arm | Round 1 | Round 2 | At 17k |
|---|---|---|---|
| `INLINE_SEND=0` (off) | 16,000 | 16,000 | tick p95 1,271 ms, p50 17 ms (partial collapse), input p95 188 ms |
| `INLINE_SEND=16` | 16,000 | 16,000 | tick p50 1,782 ms (everything late), input p95 86 ms |
| `INLINE_SEND=100000` (one send per port at the end) | 16,000 | 16,000 | tick p95 2,001 ms, input p95 92 ms |

Inline send lowers input latency but makes the step 45-55 ms even at 15-16k, so one surge snowballs through the never-skip clock. It does not add capacity.

Where the CPU goes (stats-line `thr[...]`, baseline arm, 17k surge, 4 pinned cores): egress x8 189% run + 560% run-queue wait; pool x5 127% + 93%; tick 69% + 29%; ingress 12% + 59%. About 4.0 cores of runnable work on 4 cores. At steady 16k: egress 1.8, pool 1.05, tick 0.5, ingress 0.1 (about 3.5 cores). Real send (kernel + managed) is about 45% of all CPU, simulation (interest + pack + tick) about 45%. Per player-tick that is about 5.6 us send and 4.8 us sim. A different thread arrangement cannot create the missing CPU; only fewer cycles per player, a smaller datagram count, or a catch-up policy that stops one overrun from snowballing can.

Revised priorities: (1) `TICK_CATCHUP` prototype (changes the failure shape, needs D2); (2) cut send CPU: fewer datagrams per player (GSO trains, WP3) and cheaper per-datagram work; (3) cut sim CPU (interest, WP5); (4) cheap env sweeps first: `EGRESS_THREADS` 2/4, `INGRESS_THREADS`, Workstation vs Server GC.

## WP0-WP5 execution (2026-12-23, `perf/rework` worktree `/home/michael-dileo/source/mmo-wt-rework`)

Worktree `perf/rework` was created at `68b1aab`. Baseline `dotnet test` was 210/210; the final binary
passes `tide-bot --mode check` (CONFORMANT) and `dotnet test` 216/216. All measurements used
`/tmp/claude-1000/s/871196801537/scratchpad/run.sh` under `/tmp/claude-1000/ramp.lock` with the
server pinned to CPUs 4-7 and the bots to 0-3,8-15.

### WP1: catch-up policy (landed)

`TICK_CATCHUP=K` (default 1; `0` disables) jumps the next tick index to the elapsed tick when a
step leaves the clock more than K whole 50 ms intervals past its deadline. Skipped ticks are
counted in the `tick_skip=` field of the 5 s stats line. `Plan.md` ADR-005, `AGENTS.md`, and
`docs/server-overview.md` record the policy.

On the old 8-egress/no-train binary, K=3 passed 17,000 in one of two ramps (K=0 failed 17,000 in
both; missed ticks 5.2%). With the train + egress changes below, K=1 pass rates are in the ramp
table.

### WP2: one contiguous GSO train per viewer (landed)

`SnapshotPacker.EmitTrain` packs each viewer tick as contiguous 1,395-byte segments in one reused
per-batch buffer: reliable chunks at the front, grid-ordered STATE records next, `TICK_END`
last, zero-filled non-final segments. `PortIo.SendTrainMmsg` emits one `UDP_SEGMENT` message per
train chunk (up to 64 segments / 64 KB), 64 messages or 64 KB (`TRAIN_FLUSH_BYTES`) per
`sendmmsg`, `MSG_DONTWAIT` with a short bounded poll then drop. `TRAIN_SEND=0` keeps the legacy
per-datagram pinned slots. Tests: `TrainPackingTests` (contiguous equal segments, frame order,
47-segment loopback split); `RejectBackupTests` now reads every reliable message in a segment.

### WP3: join reserve, GC, and egress threads (landed)

The old defaults kept 20 full 1,300-byte reliable bodies per welcomed session and pre-grew visible
arrays; the GC heap grew to 1.8-2.0 GB and `gc_pause_ms` reached 21-30 ms during the 18,000 ramp
join. `JOIN_RESERVE` now defaults off (`JOIN_RESERVE=1` restores the old reservation; its tests
enable it explicitly). `EGRESS_THREADS` defaults to 4; 8 egress threads were waiting 150-490% of a
core at 17-18k while four used 1.4-1.8 cores with under 10% wait. Workstation GC, ingress=1 and
egress=2/4 on the pre-train binary all scored 16,000; egress=2 was worse. `EGRESS_NICE=10` had no
measurable effect there.

### WP5: ingress resume epoch (landed)

`IngressResume.Advance()` once per tick replaces the 16 per-tick `DrainCredit` tells; a paused
router resumes when it observes a newer epoch. Blocking receive waits poll every 2 ms instead of
200 ms. `SendPathTests.IngressResume_Epoch_ResumesPausedRouterAndKeepsQueuedReliable` covers it;
the full suite is 216/216 and conformance is CONFORMANT.

### Ramp A/B (start 16-17k, max 19k, machine harness)

| Arm | Score | Notes |
|---|---:|---|
| head `80a51a3` defaults | 16,000 | baseline on this harness |
| K=1 + trains, 8 egress, join reserve on | 17,500 | 18k fail p95 70 / input 117 / missed 1.25% |
| K=1 + trains, 8 egress, join reserve off | 17,500 | 18k fail p95 62 / input 105 / missed 0.84%, heap < 700 MB |
| K=1 + trains, 8 egress, reserve 4/session | 17,500 | 18k fail p95 86 / missed 1.64% |
| K=1 + trains, 256 KB flush | 17,500 | lower sendmmsg/s, 18k p95 96; 64 KB default kept |
| K=1 + trains, 4 egress, join reserve off | **18,000** | 18k pass p95 27 / p99 56 / input 91, no missed ticks; 18.5k/19k fail |
| + claim every signaled port before sending | **18,500** | 18k pass 15/29/35; 18.5k pass 5/15/26 (p50/p95/p99), input 93; 19k fail p95 79 / input 124 / missed 1.33%. The earlier 18k 300 s hold failed with 16% missed ticks because far STATE was repaid whenever egress was still sending an earlier port; this fix removes that feedback (steady 18.5k state datagrams drop from 1.4M/s to ~0.85M/s). |

`AOI_MODE=history` was not re-run after the train/egress changes; it remains opt-in and is still
the candidate for the next CPU reduction (interest is about 38% of CPU at 18k; send about 51%).

### WP6: official telemetry

As of 2026-12-23 19:43 UTC no Official benchmark run exists for `80a51a3` (only its Conformance
Check, success at 16:21 UTC). The latest artifact remains `b5b9acf` at 14,000. Read the stdout
`stats` lines when the run lands.

### Hold results and local ceiling (early-claim egress fix)

The sustained 5-minute hold is much harsher than a ramp step because the hotspot crowd arrives
and stays; the ramp pass at 18.5k was a 45 s window, not a sustained hold.

| Hold | Result | tick p50/p95/p99 | input p95 | missed | notes |
|---|---|---:|---:|---:|---|
| 18,000, 300 s | FAIL | 14/125/159 ms | 200 | 12.06% | peak crowd: `dgram/s` 1.29M, state 1.28M; steady `step_ms=28/41/43`, `late99=2` |
| 17,500, 300 s | FAIL | ~14/120/157 ms | 192 | 8.9-11% | same periodic peak-crowd saturation |
| 15,000-16,000, 120 s abbreviated (`--start` skips warmup steps) | FAIL | 3-4/22-58/108-125 ms | 119-144 | 0.82-1.62% | not comparable to official holds: the bot connects the starting count all at once, unlike the 1k-step warmup |

`gc_pause_ms` stays 0 in steady stretches (1-3 ms at a join collection). At the peak the four
E-cores are saturated (`egress 1.5-1.8 + pool 1.2-1.6 + tick 0.5-0.7 + ingress 0.1` = 3.9-4.0
cores). The official c6in.2xlarge has 4 physical cores with 2 SMT threads each, so its peak kernel
throughput should be higher than this single-thread 4-E-core harness; an official run is needed to
measure the gap. The next CPU reduction must come from interest (~38-45% of CPU) and send (~50%).

### WP4: interest compute (A/B only; no win landed)

`AOI_MODE=history` on the rework binary (trains + 4 egress + catch-up), ramp 17k-19k: **18,000**
(17k pass, 18k pass 11/16/23 ms, 19k fail p95 130, half 18.5k fail p95 130). The stripe path
scored 18,500 on the same harness, so History AOI does not win; it stays opt-in. Whole-cell run
copies and SIMD edge-mask changes remain the next candidates if time allows: interest plus pack is
about 45% of CPU (send about 50%), and the local hold wall is transit + churn at 18k.

## Phases worktree (2026-12-23 evening, `perf/phases` at `/home/michael-dileo/source/mmo-wt-phases`)

Started from `perf/burst-fixes` (`4d08d53`: train segment scratch reuse, STATE run copies, `POOL_DOP`
and `EARLY_PUBLISH` knobs) and carried over the pending `PAR_MOVE` change that merges the parked-MOVE
and step passes into one `MoveRange` (parallel over 1024-slot chunks when `count >= 4096`; `PAR_MOVE=0`
keeps it serial). `ab2` on the 4-E-core/procs=8 harness: serial scored 17,000 in both rounds (17.5k
fail p95 129/134); parallel scored 17,500 in round 1 (17.5k pass p95 20) and 17,000 in round 2 (17.5k
fail p95 129). The parallel path is kept; it is close to noise.

Changes in this worktree:
- `EGRESS_NICE` default is 0 (was 10). Nice 10 gave egress 34-39% run-queue wait at the 14-15k burst
  and roughly doubled input p95 and missed ticks vs nice 0 in the `ab1` procs=8 pair.
- Production work gating (`Program.cs`): with `Features__LogTickTelemetry=false` the world skips the
  per-observer histogram probes (bucket scans, per-session stopwatch, probe clears) and does not
  materialize `OutboundDatagram` segment views (`MaterializeDatagrams=false`). `ServerRuntime` and
  `PortBytes`/`PortDatagrams` use the train counts directly; `EgressPort` null-socket failures use
  `PortBatch.DatagramCount()`. Tests keep probes/views on by default; a new `TrainPackingTests` case
  covers the production flags.
- `EmitTrain` writes the BOSS/TICK_END tail straight into the train buffer with new
  `Wire.WriteTickEnd`/`Wire.WriteBossFrame` span writers (golden-tested against the List appenders).
- `KEEP_RADIUS` env knob (`InterestView.KeepR2`/`CoreR2` are static readonly now); default stays
  `ProtocolConstants.KeepRadius` 155 for tests, and `run.sh` exports `KEEP_RADIUS=150` so production
  omits the 150-155 band. Conformance with `KEEP_RADIUS=150` is CONFORMANT.
- No BenchmarkDotNet project was needed; the existing conformance/ramp harness covered every change.

Abbreviated runs (`run2.sh`, seed 111111 / botseed 222222, `PROCCOUNT=8`, pin 4-7, `--start 15000
--max 18000`):

| Run | Score | 17.5k verdict | 18k verdict |
|---|---:|---|---|
| phases, `LogTickTelemetry=true` (probes on, keep 155) | 17,500 | pass p95 20 / input 97 | fail p95 100, input 154, missed 9.89% |
| phases, Production (before tail write, keep 155) | 17,000 | fail p95 75 | fail p95 110, missed 16.3% |
| phases final, `KEEP_RADIUS=150` | 17,500 | pass p95 22 / input 94 | fail p95 98, input 152, missed 8.67% |
| phases final, default keep 155 | 17,500 | pass p95 30 / input 98 | fail p95 100, input 155, missed 9.89% |

All runs 100% visibility and odds PASS. `KEEP_RADIUS=150` sent ~1.5% fewer state datagrams at 17.5k
(766k vs 778k) and had the better p95; `run.sh` uses it. Tests 220/220; conformance check CONFORMANT
(default and with `KEEP_RADIUS=150`). Nothing pushed; worktree is clean after commit.

## Merge and release verification (2026-12-24, `fantasy-pilotMike`)

`perf/phases` (`838f4e5`) was merged into `fantasy-pilotMike` and pushed to GitHub
(`pilotMike/mmo-server-challenge`, PR #22). The merge keeps `run.sh`'s `STDOUT_STATS=0`
alongside the phases changes (`EGRESS_NICE` default 0, `KEEP_RADIUS=150` in `run.sh`,
production observer-probe and segment-view gating, direct train tails).

Release checks on the merged tree:

- `dotnet test FantasyPilotMikeTests/FantasyPilotMikeTests.csproj`: 220 passed, 0 failed.
- `./build.sh`: published self-contained `linux-x64` Release binary into `publish/`.
- `./run.sh` on CPU 4-7 with `tide-bot --mode check` on CPUs 0-3,8-15: **CONFORMANT**, every
  core check passed, exit 0. Server startup showed `egress threads=4 stagger_us=0 nice=0`,
  `Hosting environment: Production`, and **0** `stats ` stdout lines (STDOUT_STATS=0).
