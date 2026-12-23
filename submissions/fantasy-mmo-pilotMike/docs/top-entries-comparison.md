# Top entries vs ours: why 14k, and a plan to 20k

Written 2026-12-22 from code reading, PR comments, and the artifact of our official run (`b5b9acf`). No local load test was run for this report: another session's ramp queue (`nz-*`) held the box. Tags: **[M]** measured, **[C]** read from code or a README, **[I]** my inference.

## 1. What the official run of `b5b9acf` already tells us

All **[M]**, from the run artifact (`gh api repos/arjaythedev/mmo-server-challenge/actions/runs/51171035247/artifacts`):

- **The NIC is not the limit.** `ena_before.txt` and `ena_after.txt` show every allowance counter at 0 (`bw_in/out`, `pps`, `conntrack`, `linklocal`) over the whole run, including the failing 14.5k and 15k steps. Top entries that hit the policer (PR #18) still scored 27k.
- **The hold at 14k:** 260.4M datagrams received by the bots in 300 s, which is 3.1 datagrams per player-tick, mean 903 B. That is about 870k datagrams/s on average.
- **The hold's p99 99 ms came from the start.** The bot log shows `tick p99 164 ms` early, decaying to 99 ms as the window filled. The first surge hurt most.
- **Input latency is close behind tick jitter.** Input p95 is 45 ms at 1k, 79 to 84 ms at 14k, 95 to 98 ms at the failing steps (limit 100). It is roughly 47.5 ms of tick phase plus the time from tick start until TICK_END is on the wire. Any fix that only helps tick jitter will hit this wall at about 18 to 20k.
- **The harness gives us a server-log channel.** `ops/bench/drive.sh` runs the server as `entrant` through `systemd-run`, with stdout going to a file. The last 2 MB of it is saved as `server-ramp.log` and `server-holdN.log` in the public artifact. Ours is only 970 bytes (startup lines) because telemetry is forced off. Anything we print to **stdout** is readable after the run. stderr is not captured.
- **The entry's own terrain already does what the top entries do.** Our `terrain.txt` has 9 pads of about 49 cells, 3,000 units apart (layer 1), the same layout PR #7 describes. That lever is already used.

## 2. Comparison table

Scores are official, latest per PR. Bytes/player/s is from the PR hold table.

| | **Ours** (#22) | **#18 Subota** | **#20 AGI** | **#7 Snow Man** | **#9 ABYSS** |
|---|---|---|---|---|---|
| Score | 14k (12k before) | **27k** [M] | 23k [M] | 22k [M] | 19k [M] |
| Language | C# .NET 11 + Akka [C] | Goose compiled to C, plus C shim [C] | Rust [C] | Rust [C] | C [C] |
| Threads | tick thread, `Parallel.For` pool for interest and pack, 8 egress, 2 ingress, Akka dispatchers, Server GC (8 heaps), about 50 threads on 8 cores [M] | 8 identical workers, each owns its sockets and sessions and runs recv, sim, barrier, rebuild, build, send in lockstep [C] | rayon pool of 8, 16 chunks per tick, build and send inline in the same worker [C] | 8 pinned workers: ingest (all), apply (worker 0 only), send (all, 64-client chunks with work stealing) [C] | 2 RX, 1 tick, fan workers, optional sender threads; pinned one per physical core first [C] |
| Pinning | none (the other session tests `EGRESS_NICE`) | optional, off by default | optional, off | pinned | topology-aware |
| Send | sendmmsg with GSO, one iovec per segment, from separate egress threads after pack on other cores | train of equal 1,395 B segments per player and tick, up to 40 segments per entry, one sendmmsg entry per player [C] | GSO up to 46 segments, 16 clients per sendmmsg so packed bytes stay in cache [C] | GSO grouped per client, fixed transmit hash per socket (one NIC queue per socket) [C] | GSO 46 segments, exact-size only, no padding [C] |
| Sockets, ports | 16 ports, port to egress thread by `port % 8` | 16, socket `s` to worker `s mod workers` | 16 | 16 | 16 |
| AOI | stripe (history AOI opt-in, no gain) | grid sorted by 32-unit cell, whole cells copied as runs, rim cells tested with AVX2/AVX-512 mask compares, enter/leave from a 5-tick history [C] | history ring plus AVX2 bitmask tests, Z-order inside cells, prefetch [C] | stateless history visibility, 64-member bitmask tests, Morton order [C] | whole-cell take, vector d2 filter, records encoded once in grid order [C] |
| Datagrams per player-tick | 3.1, 903 B mean (hold) [M] | about 2.5 (70 KB/p/s over 1,395 B) [I] | about 3.5 (61 KB/p/s) [I] | about 2M pps at 22-24k in a surge [C] | n/a |
| Bytes/player/s | 41k | 70k at 27k | 61k at 23k | n/a | n/a |
| Policer | counters 0 [M] | hit `bw_out` and `pps` and still won [M] | not hit [M] | "never moved" [C] | `bw_out` 1,989 [M] |
| setup.sh | sysctl only | sysctl only | sysctl only (rmem/wmem 128 MB, netdev budget, udp_mem) | sysctl only | adds iptables NOTRACK, ethtool, IRQ/XPS (not allowed for us) |
| Terrain | 9 pads | 16 plots, axis-aligned jumps | 144 venue lattice | 9 pads, spawn away from crowds | docks |
| Ramp at 14k | tick p95 16 ms, then cliff to 130 ms at 14.5k | p95 9 ms | p95 13 ms | n/a | n/a |
| Failure shape | cliff (16 -> 130 -> 180 ms) | 28k: p95 40 ms, missed ticks 0.6% | p95 31 ms at 24k, cliff at 25k | send phase hits 50-56 ms | n/a |

Takeaways:

1. At 14k our tick p95 (16 ms) is not much worse than #20's (13 ms) or #18's (9 ms). We fall off a cliff and they slide. **[M]** for the numbers, **[I]** for the reading.
2. They send as many or more datagrams per player-tick than we do. Our problem is not datagram count per player. It is CPU per datagram plus what happens when the box saturates. **[I]**
3. Rough all-in CPU per datagram at saturation (**[I]**, from numbers above): #7 about 4 us (2M pps on 8 cores), #18 under 3 us (about 3M pps peak), ours about 6 to 7 us (1.0 to 1.4M datagrams/s in a local surge at the cap, proxy on).

## 3. Where our bottleneck is: evidence and hypotheses

Facts:

- Locally with `SEND_COST_NS=0` we hold 22 to 23k **[M, history-aoi-plan.md]**. With 7,000 ns we get 14 to 14.5k. So interest, pack and tick logic are not the gap. The gap is everything that happens after pack, on the real box.
- Local surge profile **[M]**, `nz-base-1-server.txt`: steady 0.67M datagrams/s and 630 MB/s at 15k. In a surge, 1.0 to 1.4M datagrams/s and 1.0 to 1.37 GB/s. Reliable datagrams rise from 12% to 30 to 40% of the count (avg about 500 B). `late_ms p99` reaches 1,056 and `step_ms p50` goes from 14 to 40 ms (the overload feeds itself).
- Thread sampling of a live local run under the proxy **[M]**, from the other session's `nz-ing1-1` (config unconfirmed, probably `SEND_COST_NS=7000`): the 8 egress threads use 670 to 820% CPU. The tick thread runs 41 to 47% but also **waits in the run queue 50 to 75%** of wall time. The ingress sweeper waits 30 to 37%. The tick thread, the critical path, is queued behind egress threads that spin. The proxy exaggerates this, but a real kernel send path competes the same way.
- Other session's `EGRESS_NICE=10` single runs **[M]**: at 15k, tick p95 60 -> 33 ms and input p95 110 -> 87 ms (base vs nice10), failing only on missed ticks 0.65% (limit 0.5%). Both score 14.5k in that single pair. `INGRESS_THREADS=1` matches base. Repeat pairs are still running.

Hypotheses for the real-box penalty, ranked by my belief:

| # | Hypothesis | Why | Check |
|---|---|---|---|
| H1 | Two thread populations (compute pool, egress) time-share 8 cores with no coordination. At saturation the tick thread and `Parallel.For` workers are descheduled, the step barrier waits on the slowest, and the delay feeds back. | Run-queue wait above; top entries run lockstep phases with equal threads; #7 got 14k -> 18k from send-phase work stealing alone **[C]** | `tools/thread-sampler.sh` (section 5), `EGRESS_NICE` pairs |
| H2 | Per-entry, per-datagram kernel cost on ENA (software segmentation, qdisc, TX completion softirq on random cores) is higher for us because far fewer of our entries are multi-segment. Only crowd players get multi-segment trains. | Our merge counters were +4% only **[M]**; top entries emit trains of equal 1,395 B segments per player | `GSO_STATS=1` locally; on the box `/proc/net/snmp`, `/proc/softirqs` |
| H3 | GSO silently turned off on the real box. `PortIo.cs:SendMmsg` sets a process-global `_gso = false` on the first sendmmsg error 5, 22, 92 or 95, and logs nothing. | One transient error would cost us GSO for the whole run, and the artifact could not show it. Probability unknown, check is free. | Log the flip to stdout |
| H4 | Server GC (8 heaps, 8 GC threads) pauses everything. | We allocate per datagram (`OutboundDatagram`, lists); the tail p99 99 ms in the hold looks like stalls | `GC.GetTotalPauseDuration()` and `CollectionCount` in the stats line |
| H5 | Softirq (TX completion, RX) runs on the tick thread's core. | Why #9 sets IRQ affinity (not allowed for us); ENA has 8 queues for 8 vCPUs | per-CPU irq/softirq from `/proc/stat` |

Not the cause: NIC allowances (counters 0), bandwidth (4.6 Gb/s average, though surges are about 2.4x that), our terrain (already 9 pads), and local sim or pack cost (zero-cost loopback holds 22 to 23k).

## 4. Prioritised plan (14.5k -> 20k)

Gains are my estimates; none is measured on the real box. A/B means local at `SEND_COST_NS=7000`, `START=14000 MAX=17000`, at least two pairs, only after no `tide-bot` is running.

| P | Item | Expected gain | Risk to pass marks | Effort | A/B |
|---|---|---|---|---|---|
| 0 | **Telemetry to stdout** (section 5). Needed to turn guesses into facts; costs nothing at 1 line per 5 s. | 0 directly | none | 0.5 day | check lines appear |
| 1 | **Log and soften the GSO kill switch**: print on flip, count it, retry after 10 s instead of permanent off. | 0 if it never trips, large if it does (H3) | none | 1 hour | unit test of the fallback |
| 2 | **`EGRESS_NICE=10` as default** (unprivileged positive nice works for `entrant`); also try nice on ingress sweepers off, tick thread untouched. Finish the other session's pairs first. | +500 to +1,000 (single pair: 15k tick p95 60 -> 33) | low; if egress starves, send lag shows in `send_ms` and input p95 | done, needs repeats | `EGRESS_NICE` 0 vs 10, 3 pairs |
| 3 | **Pin and size threads**: reduce thread classes. Try `EGRESS_THREADS=6`, 2 cores worth of GC (`GCHeapCount=4`, `GCgen0size`), concurrent GC off. | +0 to +1,500 (H1, H4) | low; GC settings are env or runtimeconfig | 0.5 day | per setting, 2 pairs |
| 4 | **Inline send in pack workers, 16 clients per sendmmsg** (as #20) instead of handing batches to egress threads: pack then send with the bytes still in cache, no cross-thread wake (`SemaphoreSlim`), no second thread class. Keep egress threads as the fallback behind a flag. | +2,000 to +4,000 (H1, H2) | medium: restructures the tick-to-send handoff, changes `EgressPort` ownership, reliable claim order | 1.5 days | flag on/off |
| 5 | **Train layout**: one equal-size run per player-tick (reliable chunks at the front, STATE after, TICK_END last), padded or filled so one sendmmsg entry carries the whole tick as in #18. Today's padding test was +4% merge for +5% bytes; the new layout is different: it removes the short reliable datagram and the short tail by filling, not padding. | +500 to +1,500 (H2) | medium (wire layout inside the allowed freedom; must keep reliable resend and 1,400 B limit) | 1 day | `GSO_STATS=1` per-entry segments, then ramp |
| 6 | **Catch-up policy after a late tick**: do not run ticks back-to-back after a stall (the log shows `late_ms` 1,056 and `step_ms` doubling). Rule "tick index never skips" stays; only the pacing changes. | prevents the cliff, +1,000 or more near the edge (**[I]**) | medium: jitter p95 rules; verify with the bot | 0.5 day | ramp at 15k and 16k |
| 7 | **Far ring leave radius 150 instead of 155** on the stripe path (history AOI already does). 7% fewer far records, about 5% of bytes. | +300 to +700 | low-medium: more INFO/LEAVE churn | 0.5 day | `tide-bot --mode check`, ramp |
| 8 | Input path: drain ingress right before the sim and answer MOVE in the same tick, so input p95 stays under 100 ms above 18k. | needed past about 18k, 0 at 14k | low | 0.5 day | input p95 column |
| - | Rejected or exhausted: tick-team spinners, GSO padding, egress stagger, history AOI default. Terrain and spawn: off limits, already used. | | | | |

**Realistic ceiling.** If H1 or H3 explains most of the gap, items 2 to 4 plausibly reach **17 to 19k**. 20k needs items 4, 5 and 6 to work together and the real-box all-in cost per datagram to fall from about 6 to 7 us to about 4.5 us, which is #7's level. I would call 20k possible but below 50% odds before another official run. 24k or more looks out of reach with this runtime and thread structure in the 2 days left: the winners get under 3 us per datagram with a shared-nothing C or Rust pipeline. Official runs take 30 to 120 minutes and need a maintainer label, so budget one, at most two.

## 5. Analysis and telemetry design

### Local, per-phase (when the box is free)

1. `tools/thread-sampler.sh PID SECS`: for each second prints CPU%, run-queue wait% (`/proc/PID/task/*/schedstat`) and non-voluntary context switches per thread class. Run during the first surge (about 60 s into a 15k step) with `SEND_COST_NS=7000`. Read: tick-thread wait above 20% of wall means H1. This needs no `perf` and no diagnostics.
2. `GSO_STATS=1` plus `Features__LogTickTelemetry=true` at 15k: datagrams per message (H2), datagrams per player-tick (existing `dgrams/s`, divide by `players*20`).
3. Kernel vs managed split per datagram: run once with `SEND_COST_NS=0` and read `utime` vs `stime` of the egress threads from `/proc/PID/task/*/stat` (fields 14 and 15). `dotnet-trace` (`DOTNET_EnableDiagnostics=1`) only for a managed-side CPU sample of pack; `perf` stays blocked.
4. A/B template: `START=14000 MAX=17000`, `SEND_COST_NS=7000`, 2 rounds per variant, record highest pass, tick p95 and input p95 at 15k.

### Official run (what to add, then read from the artifact)

Print one stdout line every 5 s (about 300 B), plain `key=value`, ending up in `server-ramp.log` and `server-holdN.log`:

- players, datagrams/s out by kind (rel, state, end), sendmmsg messages/s and datagrams per message, EAGAIN and error counts, `gso_off_events`;
- step, pack and send p95/p99, `late_ms` p99, tick thread runtime and run-queue wait from `/proc/self/task/<tid>/schedstat`;
- GC: `GC.CollectionCount(0/1/2)` and `GC.GetTotalPauseDuration()` deltas;
- host: `/proc/stat` per-CPU busy, irq, softirq, steal; `/proc/softirqs` NET_TX and NET_RX deltas; `/proc/net/snmp` Udp `OutDatagrams`, `SndbufErrors`, `RcvbufErrors`, `InErrors`; `/proc/net/softnet_stat` drops and time squeezes (the shape #18 prints).

Run it as the diagnostic commit's `run.sh` export (for example `NET_STATS=1`), and keep it in the final build only if it measures as free. If someone has a shell on an 8-vCPU `c6in.2xlarge`, ask for: `ethtool -S <dev>` (per-queue `tx_queue_stop`, `tx_missed_tx`, `tx_linearize`, `tx_doorbells`), `ethtool -k <dev> | grep -i udp-segmentation`, `cat /proc/interrupts` and `/proc/softirqs` before and after a 15k surge, `cat /proc/sys/net/netfilter/nf_conntrack_count` if the module is loaded, and `uname -r`.

## 6. Official-run strategy (updated: unlimited runs, label delay only, no instance access, PR comment table is the guaranteed output)

- The only guaranteed signal is the PR comment table: per-step tick p95/p99, input p95/p99, missed ticks, bytes/player/s, and the hold result. The run artifact (ENA counters, `server-*.log`) was readable with `gh api` on 2026-12-22, but treat it as best-effort.
- Use official runs as the A/B instrument. One variable per commit, one label per commit, compare ramp shape (the 14k/14.5k/15k rows) and hold p99, not just the score. A cliff moving from 14.5k to 15.5k is a win even if the score is unchanged.
- Order by value per label: (1) GSO kill-switch logging plus soften (also confirms via artifact if available); (2) `EGRESS_NICE=10` default; (3) GC/thread settings; (4) catch-up policy; (5) inline send in pack workers (largest, behind a flag so a bad run costs one label, not a revert); (6) train layout; (7) far leave radius 150.
- Keep local A/B only as a regression screen (conformance check, no worse at 7,000 ns).
- Because input p95 and the hold's early p99 matter as much as the ramp, read those two columns on every run.

## 7. Open questions

1. May I add the stdout telemetry and GSO log in a small commit on a new branch?
2. Can you open the run artifacts (Actions run, "benchmark-<id>") yourself?
3. Should I start item 5 (inline send behind a flag) now that runs are unlimited? It is the largest expected gain.
