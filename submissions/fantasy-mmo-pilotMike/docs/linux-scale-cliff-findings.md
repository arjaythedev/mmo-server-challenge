# Linux scale cliff (laptop CI + Timeline) — 2026-12-13

Working note for follow-up sessions. Complements [egress-timeline-findings.md](egress-timeline-findings.md) (macOS ~3k, `sendto`-dominated) and the unprofiled laptop rehearsal in [laptop-ci/COMPARISON.md](laptop-ci/COMPARISON.md). Architecture remains `Plan.md`.

**Machine:** Ubuntu 26.04 laptop (16 vCPU, 61 GiB). Not an official `c6in.2xlarge` score.

## Unprofiled baseline (COMPARISON.md)

| Entry | Ramp score | First fail | Half-step |
|---|---|---|---|
| FantasyPilotMike | **9 000** | 10 000 (tick p95/p99 **1860/1952** ms) | 9 500 FAIL |
| Tidepool | **16 500** | 17 000 (804/888 ms) | 16 500 PASS |

FantasyPilotMike is ~55% of Tidepool on this box. Tick p95 stays in the 30–40 ms band through 9 000, then falls off a cliff.

## Profile methodology

- **Mode:** Rider **Timeline** (not Sampling). Sampling averages away the fail window; Timeline keeps time ranges for MCP/`dotTraceGet*`.
- **Helper:** [laptop-ci/run-ramp-profile.sh](laptop-ci/run-ramp-profile.sh) — bot-only by default; start/attach the server under Rider.
- **Default load shape:** `--start 8000 --step 500 --step-secs 60 --window 45 --half 500 --max 10000`, seed **42**, `terrain.txt`.
- **Rider env must match the bot:** `HOTSPOT_SEED=42`, `PORT=7000`, `ASPNETCORE_ENVIRONMENT=Production`, `DOTNET_HOSTBUILDER__RELOADCONFIGONCHANGE=false`.
- **Analyze:** Cursor → `jetbrains_air_ide` / `execute_tool` → `dotTraceGetSnapshotInfo` → `dotTraceGetTimeline` → `dotTraceGetCallTree` with `--filterThreadState Running` and `--timeRangeStart/End`. Prefer User-code / Running; treat high `recvfrom` as idle ingress, not work.

Timeline overhead pulls the cliff earlier than the unprofiled score. Use profiles for **shape of the pipe**, not absolute player counts.

### Capture pitfalls (this session)

| Mistake | Symptom | Fix |
|---|---|---|
| Seed mismatch (Rider default 1 vs bot 42) | `hotspot position N/N` fail with healthy ticks | Set `HOTSPOT_SEED=42` on the profiled process |
| Cold start at 7.5k–8k under Timeline | Fail before the real tick cliff; hotspot or early tick p99 | Match seed; prefer 8k→8.5k step or warm without profiler then attach |
| Stop before flush | Last 1–2 s of Timeline ragged | Keep recording until the bot prints SCORE; peak window is still usable |

## Snapshots (this session)

| File | Duration | Bot result | Keep? |
|---|---|---|---|
| `~/FantasyPilotMike - [2026-12-13 16-14-50].dtp` | 69.9 s | 7500 hotspot fail (seed) | Discard for cliff |
| `~/FantasyPilotMike - [2026-12-13 16-19-23].dtp` | 59.3 s | 8000 hotspot + tick p99 101 | Interest-heavy stress only |
| `~/FantasyPilotMike - [2026-12-13 16-22-15].dtp` | **132.1 s** | **8000 PASS → 8500 FAIL** (tick p95/p99 **300/683**, missed 1.36%) | **Primary** |

Bot artifacts for the good run: `docs/laptop-ci/fantasy-pilotmike-profile-ramp.{json,bot.txt}`.

## Primary Timeline (16-22-15)

### Heatmap (wall clock ≈ bot steps)

| Wall time | CPU | Interpretation |
|---|---|---|
| ~25–50 s | ~600% | Settled 8k (pass window) |
| ~55–58 s | ~1500% | Connect spike into 8.5k |
| ~60–105 s | ~780% | Settled 8.5k before tip |
| **~111–114 s** | **~1694%** | **Tick cliff** |
| ~127 s+ | ~200% | Bot stopped |

Heatmap GC ≈ 0 ms across the capture. No useful exception / contention intervals in the fail window.

### Running work — pass vs fail peak

Ignore ingress `recvfrom` (~30–45%): idle waiting on sockets.

**Work rate** (Running ms ÷ wall seconds in the window):

| Stage | Pass 8k (35–50 s) | Fail peak (110–118 s) | Δ |
|---|---:|---:|---:|
| Interest (`BuildNearInterest` + `BuildInterest`) | ~1.3k ms/s | ~3.7k ms/s | **~2.7×** |
| Pack / `EmitSnapshotDatagrams` | ~0.4k | ~1.9k | **~4×** |
| Egress `sendmmsg` | ~0.04k | ~0.8k | **~20×** |

Share of Running at the spike (approx.): interest **~26%**, pack **~13%**, `sendmmsg` **~6%** (pass was ~22% / ~7% / ~1%).

Mid-8.5k **before** the spike (~70–90 s) still looks interest-dominated, similar mix to pass. The tip is when **pack + egress surge** while interest remains the largest absolute base.

Waiting during the spike: time in `sendmmsg` (syscall block) and Helios pool wait — egress mailbox / send path backing up while tick workers stay in interest + pack.

### Verdict (Linux laptop, Timeline)

1. **Steady cost:** AOI / interest (`InterestView.BuildNearInterest`, `BuildInterest`) — largest sustained Running share.
2. **Cliff tip:** `SnapshotPacker.PackSession` → `EmitSnapshotDatagrams` (incl. `AddPackedDatagram` / alloc paths seen in earlier captures) plus **egress** `EgressActor.Drain` → `PortIo.sendmmsg`.
3. **Not the story here:** GC pauses on the heatmap; ingress parse; pure macOS `sendto`-only saturation from Dec 9 (Linux already uses `sendmmsg`, and interest/pack matter more until the tip).

Compared to [egress-timeline-findings.md](egress-timeline-findings.md): macOS failure was ~73% Running in `sendto`. This Linux cliff is a **two-phase** picture — interest base, then pack/egress explosion — closer to “tick work + outbound volume” than “syscall only.”

## Code map (symbols to open next)

| Stage | Primary symbols | Files |
|---|---|---|
| Interest | `BuildNearInterest`, `BuildInterest` | `FantasyPilotMike/Simulation/InterestView.cs` |
| Pack | `PackSession`, `EmitSnapshotDatagrams`, `AddPackedDatagram`, `EnqueueReliableScratch` | `FantasyPilotMike/Simulation/SnapshotPacker.cs` |
| Tick orchestration | `SnapshotAndPack`, `Parallel.For` over ports | `FantasyPilotMike/Simulation/World.cs` |
| Clock | `ClockLoop` | `FantasyPilotMike/Hosting/ServerRuntime.cs` |
| Egress | `EgressActor.Drain`, `PortIo.SendMmsg` / `sendmmsg` | `FantasyPilotMike/Transport/EgressActor.cs`, `PortIo.cs` |

`PortCount = 16`, tick = 50 ms. `Parallel.For` is over **ports**, not sessions — ~N/16 sessions serialize per port per phase.

## Next performance steps (ordered)

Do these in order unless a later measurement contradicts an earlier assumption. Prefer **one lever per experiment**, re-measure with unprofiled `run-ramp.sh` and a short Timeline attach around the cliff.

### 1. Confirm with server telemetry (no code change)

- Enable / read existing tick lines: interest vs pack vs send ms, mailbox depth, `dgrams/s`, `aged_sent`, `late_ms` over the last ~45 s of 9k vs the fail second of 10k (unprofiled).
- Goal: match Timeline stages to per-second counters so follow-ups do not require a full profile every time.

### 2. Interest cost (steady base)

- Profile or instrument `BuildNearInterest` vs `BuildInterest` (near walk 3×3 vs far ring) at 8–9k settled.
- Check grid rebuild / query cost vs visible-set size (ties to phase-2 histogram tasks in [phase-2.md](phase-2.md)).
- Candidates only after numbers: tighter near walk, cheaper far probes, avoid per-session alloc in the interest path.

### 3. Pack / emit (cliff multiplier)

- Break down `EmitSnapshotDatagrams`: STATE segment count, reliable enqueue, `AddPackedDatagram` allocations (`GC.AllocateArray` showed up in earlier Timelines).
- Per-observer packed-byte and visible-set histograms (already on the phase-2 measure list) — hotspot observers likely dominate emit CPU and bytes.
- Candidates: reduce STATE fan-out, pool datagram buffers, avoid resize in `List.AddWithResize` on hot paths, coalesce reliable where already safe ([egress-timeline-findings.md](egress-timeline-findings.md)).

### 4. Egress / mailbox (cliff tip)

- On Linux, verify `sendmmsg` batch sizes and whether tick `Tell`s outrun drain (mailbox lag > ~1 tick → double-buffer hazard from Dec 9).
- Measure `send_ms` / mailbox p99 at 9k vs fail; compare to interest/pack ms on the same second.
- Candidates: back-pressure / skip stale snapshot if previous batch undrained (protocol-careful), deeper or safer batching, keep reliable+unreliable batching rules from the egress note.

### 5. Re-score without Timeline

- After any change: `docs/laptop-ci/run-ramp.sh fantasy` (full official shape) and optional Tidepool side-by-side.
- Success signal: first fail moves past 10k and/or half-step 9.5k passes; tick p95 stays in the pre-cliff band longer. Absolute Tidepool parity is not required for a single lever.

## Follow-up session checklist

Copy into a new chat:

```text
Context: docs/linux-scale-cliff-findings.md + docs/laptop-ci/COMPARISON.md
Primary snapshot: ~/FantasyPilotMike - [2026-12-13 16-22-15].dtp
Unprofiled cliff: 9k pass / 10k fail (p95 ~1860); profile cliff: 8k pass / 8.5k fail under Timeline

Next work:
1. …
Use Rider MCP dotTraceGet* if re-analyzing the .dtp; prefer Running + time ranges around 110–118 s (fail) vs 35–50 s (pass).
```

Suggested first follow-ups (pick one):

- [ ] Wire or dump interest/pack/send ms for unprofiled 9k vs 10k fail second  
- [ ] Drill `BuildNearInterest` source + allocs; decide if near or far is the 2.7× driver  
- [ ] Drill `EmitSnapshotDatagrams` + datagram/byte histograms for hotspot observers  
- [ ] Egress mailbox / `sendmmsg` lag vs tick at the cliff (double-buffer safety)  
- [ ] Short Timeline re-capture after the first code lever (same seed 42, start 8k step 500)

## Related docs

| Doc | Role |
|---|---|
| [laptop-ci/COMPARISON.md](laptop-ci/COMPARISON.md) | Unprofiled Fantasy vs Tidepool scores |
| [laptop-ci/run-ramp-profile.sh](laptop-ci/run-ramp-profile.sh) | Short ramp for Rider Timeline |
| [egress-timeline-findings.md](egress-timeline-findings.md) | macOS Dec 9 egress / double-buffer notes |
| [phase-2.md](phase-2.md) | Measure gate (histograms) before boss bytes |
| [world-tick-flow.md](world-tick-flow.md) | Tick pipeline narrative |
