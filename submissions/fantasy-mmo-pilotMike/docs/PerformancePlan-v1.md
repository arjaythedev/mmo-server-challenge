# Performance plan v1 (archived)

**Archived 2026-12-14.** Interest-walk / pack / join-slack era. Superseded by [`../PerformancePlan.md`](../PerformancePlan.md). Keep this file as the measurement history; do not treat it as the active prompt.

Architecture, the tick, and the wire format stay in `Plan.md`. If this file and `Plan.md` disagree, `Plan.md` wins. Raw ramp logs and the long 2026-12-13 working note live in `tmp/perf/` (gitignored).

The block at the bottom is the v1 new-chat prompt (historical).

## Rules for a performance session

- One lever per experiment. Re-measure before the next idea.
- One ramp at a time on this 16-vCPU laptop. A second ramp steals the CPU the cliff is measured on.
- No boss bytes, no `GCHeapCount` change, no reliable-lane drops. That window is `docs/phase-2.md`.
- Revert a lever that makes 11 000 fail. The 2026-12-13 distance-bound attempt made 9 000 fail. The bar has since moved through 9 500 to 11 000.
- Timeline profiles show the shape of the pipe. The score is an unprofiled ramp. Profiler overhead moves the cliff earlier.
- Publish with `/usr/share/dotnet` on `PATH` (`global.json` pins .NET 11, `rollForward` latestFeature; this machine has the 11.0.101 SDK there).

## Machine and score

Ubuntu 26.04 laptop, 16 vCPU, 61 GiB. Not an official `c6in.2xlarge` score. Seed 42, `terrain.txt`, UDP 7000–7015.

| Entry | Ramp score | First fail | Half-step |
|---|---|---|---|
| FantasyPilotMike | **13 000** | 14 000 (tick p95/p99 2001/2001 ms) | 13 500 FAIL |
| Tidepool | **16 500** | 17 000 (804/888 ms) | 16 500 PASS |

13 000 passes with tick p95 22. 14 000 falls off, and the 13 500 half-step never catches up (tick p95/p99 2001/2001, missed 7.42%). FantasyPilotMike is about 79% of Tidepool on this box. The previous full ramp, before the edge position check, scored 11 000. The ramp before the interest fan-out scored 9 500.

## What the unprofiled counters decided

Short cliff ramp, published binary, `Features__LogTickTelemetry=true`, `--start 8000 --step 500 --step-secs 60 --window 45 --half 500 --max 10000`. Artifacts: `tmp/perf/laptop-ci/fantasy-pilotmike-cliff-*`.

Score **9 000**. **9 500** failed (bot tick p95/p99 **2001/2001** ms, missed 4.68%). That is the same cliff as the full ramp (9 000 pass, 10 000 fail, half-step 9 500 fail), seen at a 500-player step.

| | 8 000 pass | 9 000 settled | 9 500 climb |
|---|---:|---:|---:|
| step p50 / p95 / p99 | 23 / 34 / 38 | 31 / 46 / 52 | **50 / 56 / 60** |
| late p99 | 0 | 7, then climbs at the end of the step | **~40 ms/s, ~2 000 ms mid-window** |
| interest p99 | 22 | 36 | 41 |
| pack p99 | 9 | 13 | 15 |
| egress mailbox p99 | 14 | 15 | 17 |
| send p99 | 16 | 20 | 30 |
| slot_replace / aged_sent | 0 / 0 | 0 / 0 | 0 / 0 until the process is already seconds late |
| gc pause | ~0 | 0 | 0 |
| RSS | ~0.4 GiB | ~1.15 GiB | **~1.22 GiB** |

The bot’s 2001 ms tick p95 is schedule slip. Step itself stays near 50–60 ms. Interest is the largest tick-thread phase. Interest plus pack cross the 50 ms budget, so lateness compounds. Mailbox p99 stays under one tick, so egress is keeping up. GC is not the stall. RSS does not jump to the profiled ~3 GB.

The Rider Timeline (`~/FantasyPilotMike - [2026-12-13 16-22-15].dtp`, 8 000 pass → 8 500 fail) showed interest as the base and then a pack / `sendmmsg` surge. That surge is the profiled pipe, not the unprofiled score. Do not optimize `sendmmsg` or the mailbox until a later unprofiled ramp shows mailbox p99 past ~50 ms while step p50 is still inside the budget.

## Near versus far

Same cliff shape after near/far CPU sums and per-observer histograms (`tmp/perf/laptop-ci/fantasy-pilotmike-split-*`). Still **9 000 pass / 9 500 fail**.

At settled 9 000, median of the one-second lines:

| Counter | Value |
|---|---:|
| interest wall p99 | 34 ms |
| near CPU p50 / p99 | **137 / 246 ms** |
| far CPU p50 / p99 | 70 / 131 ms |
| visible max (exact) | **3094** (hot and cold both ~3 000) |
| packed bytes max | **~42 KB** (hot and cold both ~40 KB) |
| state_max | 3094 (a stripe tick emits STATE for the whole visible set) |
| dgram_max | 32 (`nseg_max` matches; the 255 cap is not binding) |

Near is about two-thirds of interest CPU because it runs on three of every four ticks. Per session the far walk costs more, and it is not the larger total. `alloc_B` on settled seconds stays under 1 MB/s. This is not a per-session allocation problem.

How to read the tick line:

- `interest_ms`, `pack_ms`, `step_ms`, `near_cpu_ms`, and `far_cpu_ms` p99 values are over the last 512 ticks (~26 s), not the last second.
- `near_cpu_ms` and `far_cpu_ms` are sums of per-session CPU time. Parallel ports add. They are not wall time. Compare them to each other.
- `vis_p50` / `vis_p99` / `bytes_p50` / `bytes_p99` are bucket ceilings. `vis_max`, `bytes_max`, `state_max`, and `dgram_max` are exact. Hot means within `HotspotRadius` (200).

## Failed lever (reverted)

Skip `LeavesView` for held ids that cannot walk out of the 155 keep radius in one tick (`StepUnits` is 5), and leave closing ids from a once-per-tick stamp. Full ramp shape, telemetry on (`tmp/perf/laptop-ci/fantasy-pilotmike-lever-*`).

| Step | Result | Tick p95 |
|---|---|---:|
| 8 000 | PASS | 37 ms |
| 9 000 | **FAIL** | **50 ms** |
| 8 500 half-step | PASS | 33 ms |

Score **8 500**. The bound still walked every held id, and the extra distance list pushed 9 000 onto the 50 ms line. Do not retry a per-id side list, stored distance, or aging bound.

## How to run

From `submissions/fantasy-mmo-pilotMike`:

```text
docs/laptop-ci/run-ramp.sh fantasy
```

That is the official local shape (`--start 1000 --step 1000 --step-secs 60 --window 45 --half 500`), seed 42, and `Features__LogTickTelemetry=true`. Logs go to `tmp/perf/laptop-ci/`.

Cliff window, when the question is the 11 000 / 12 000 edge rather than the full score:

```text
tide-bot --port 7000 --seed 42 --transport udp --terrain terrain.txt \
  --mode ramp --start 10000 --step 500 --step-secs 60 --window 45 --half 500 --max 12000
```

Start the published binary the same way `run-ramp.sh` does (`env -i`, `HOTSPOT_SEED=42`, `PORT=7000`, `Features__LogTickTelemetry=true`). Rider Timeline, when needed, uses `docs/laptop-ci/run-ramp-profile.sh` with the same seed. Sampling averages the fail window away.

Read the server log with `tools/ticklog.py`. It knows the `tick stats` field names. Do not match that line with a new regular expression: `egress_mb_ms` is `p50` then `p99`, and `near_cpu_ms` is not the cell or held counter. `interest_ms`, `pack_ms`, `step_ms`, and the cpu fields are percentiles over the last 512 ticks. `pairs` and `state` are that second's means.

```text
python3 tools/ticklog.py median tmp/perf/laptop-ci/<server-log> \
  --pairs-min 1.22e7 --pairs-max 1.32e7 --late-max 1 --slot-max 0
python3 tools/ticklog.py climb tmp/perf/laptop-ci/<server-log> \
  --pairs-min 1.2e7 --late-min 20
```

Success for one lever: first fail past 12 000, with tick p95 still in the pre-cliff band at 11 000. Tidepool parity is not the bar. Revert if 11 000 fails.

## Near cell versus held ids

Same cliff after splitting `BuildNearInterest` (`tmp/perf/laptop-ci/fantasy-pilotmike-cellheld-*` for the timers, `fantasy-pilotmike-heldlever-*` for the reverted lever). Timers only: score **8 500** (9 000 bot tick p95 80 ms) on a powersave governor; treat that as probe noise. The lever build, same timers, scored **9 000** / 9 500 fail (bot tick p95 43 ms at 9 000, 2001 ms at 9 500).

Settled ~8.5e6 pairs, late still 0, median of the one-second lines:

| | Timers only | Shell lever |
|---|---:|---:|
| near CPU p50 | 131 | 123 |
| cell CPU p50 | 26 | 25 |
| held CPU p50 | **94** | **87** |

The held-id passes are about three times the 3×3 cell scan. Cell-skip is the smaller region.

## Failed lever (reverted): shell walk

Keep the visible list in place. Drop `LeavesView` for cells whose farthest corner is inside 155, and emit closing `LEAVE`s from a once-per-tick departed list. Still stamp every held id. Cliff ramp, telemetry on (`fantasy-pilotmike-heldlever-*`).

| Step | Result | Tick p95 |
|---|---|---:|
| 8 000 | PASS | 42 ms |
| 8 500 | PASS | 37 ms |
| 9 000 | PASS | 43 ms |
| 9 500 | **FAIL** | **2001 ms** |

Score **9 000**. Held CPU p50 moved 94 → 87. The 50-unit cells that are not strictly inside 155 still hold most of the far set, so the shell walk replaces the leave loop with a similar number of visits. Do not retry a keep-radius cell shell, an in-place visible list, or a departed-id side list.

## Band lever (kept)

Near interest partitions the visible list on the stripe (and on any full held walk) into three bands, using distance already computed for that walk. Two counts on the session describe the bands. There is no per-id distance list.

A pair can separate by at most about 10.5 units in one tick (`StepUnits` is 5, both players, plus a 0.25 f32 slack). Three near ticks sit between stripes, so 31.5 units:

- stamp band, `d ≤ 50 + 31.5`: might enter the 3×3, so those ids are stamped
- middle, up to `d ≤ 155 − 31.5`: cannot reach 50 or leave 155 before the next stripe; copied as a block, no `LeavesView`
- edge: `LeavesView` only

A closing player, a player removed after interest, or `TrySetPosition` forces the old full held walk for that tick and rebuilds the bands. Legal `MOVE` steps do not.

Cliff ramp, telemetry on, powersave governor (`fantasy-pilotmike-band-*`). Score **9 000**. **9 500** failed the 100 ms gate (bot tick p95/p99 **121/139**, input p95 108) with visibility still 100%. That is not the old 2 001 ms collapse.

Settled 9 000, median of the one-second lines, late still under 20:

| | Before | Band lever |
|---|---:|---:|
| near CPU p50 | 137 | **78** |
| cell CPU p50 | 26 | 27 |
| held CPU p50 | **94** | **44** |
| far CPU p50 | 70 | **90** |
| interest wall p99 | 36 | 33 |
| step p50 / p95 / p99 | 31 / 46 / 52 | 28 / 44 / 50 |

Held is no longer ~3× the cell scan. Far rose because the stripe pays a partition pass over the visible set. Mailbox p99 stayed ~16 ms.

## Far-debt lever (kept)

A stripe's far `STATE` stays owed until a batch that carried it is claimed. The next tick repays that set. The repay used to move the marker onto the new batch, so a claim of the original batch no longer matched. One overrun then repaid on every later tick. Held CPU and the state-record count climbed, and 9 500 missed 100 ms.

The marker now also accepts the previous far-bearing generation. A claim that lands one tick late clears the debt. A replaced batch is still repaid, and taking that repay still clears it (`EgressSlotTests`).

Cliff, powersave, telemetry on (`fantasy-pilotmike-debt-*`). **9 500 PASS** (bot tick p95/p99 17/22, input p95 85, visibility 100%). **10 000 FAIL** (1149/1234). Settled ~9.2e6 pairs, late 0, `slot_replace` 0:

| | Band lever, 9 000 | Debt lever, 9 500 |
|---|---:|---:|
| step p50 / p95 / p99 | 28 / 44 / 50 | **25 / 34 / 37** |
| interest wall p99 | 33 | **24** |
| near / cell / held / far CPU p50 | 78 / 27 / 44 / 90 | **66 / 24 / 37 / 75** |
| state records | ~3.1e6, then ~6e6 once late | **~3.4e6** (ratio to pairs ~0.36) |

Full ramp, same governor (`fantasy-pilotmike-debtfull-*`). Score **9 500**, tie-break 72 688 bytes/player/s. 9 000 tick p95 18. **10 000 FAIL** (bot tick p95/p99 **274/643**, input p95 82, visibility 100%). Half-step **9 500 PASS** (tick p95 20, input p95 87, visibility 100%).

On the 10 000 cliff the state/pairs ratio stayed ~0.47 while late p99 climbed to ~1 200 ms and step p95 sat at ~64 ms (interest p99 ~53, pack p99 ~17). The debt was not stuck. Lateness then fell and step p50 returned to the high 20s. The bot window still fails. The ratio-1 spike at the end is teardown (`slot_replace` and `aged_sent`), not the steady step.

## Closing-id drop (kept)

A disconnect used to set `ForceFullHeldWalk` for every observer, twice: on the closing tick and again after the slot was freed. That distance-checked the whole visible set, including the middle band, and rebuilt the bands. Held CPU p99 sat near 128 while p50 stayed ~37. The reference server drops only the ids that left.

Closing ids are stamped once on the tick thread. The banded near walk removes them from the stamp and middle bands and emits `LEAVE`. The edge still uses `LeavesView`. A player closed during pack (reliable backlog), after interest has already run, is stamped on the next tick. Teleports still force the full walk. The hot path is still a block copy when nobody is closing.

Short cliff, powersave, telemetry on (`fantasy-pilotmike-drop-*`). **9 500 PASS** (bot tick p95/p99 14/19, input p95 85, visibility 100%). **10 000 FAIL** (p50 9, p95/p99 **607/670**, input p95 115, visibility 100%). Same governor as the debt cliff, where 10 000 was p50 163 and p95/p99 1149/1234. Settled seconds with pairs 9.0–10.2e6 and late 0:

| | Debt cliff | Closing-id drop |
|---|---:|---:|
| step p50 / p95 | 25 / 33 | **26 / 29** |
| interest wall p99 | 24 | **18** |
| held CPU p50 / p99 | 37 / **128** | 38 / **52** |
| cell CPU p99 | 34 | 31 |
| far CPU p50 / p99 | 75 / 86 | 77 / 88 |

This cliff did not move the first fail, so it did not earn a full ramp. The score at that point was still the debt-fix ramp (**9 500**, 10 000 at 274/643).

At the 10 000 spike, pairs hit ~13.7e6, step p99 crossed to 66, and late climbed to ~639 before the window slid off. Held p50 stayed ~40. Far p99 and cell p99 rose with the crowd. State/pairs peaked ~0.51, not 1. The miss is that density spike, not a stuck full walk.

## Interest fan-out (kept)

Interest no longer runs as one serial chain per port. Worker count is `Environment.ProcessorCount`. Each worker has its own stamp and takes welcomed sessions in chunks of 64. Pack stays one body per port: the batch and the pack scratch are per socket, and `Parallel.For` already caps that loop at the CPU count. `Plan.md` ADR-004 records this. Branch `perf/interest-fanout`.

Short cliff, powersave, telemetry on (`fantasy-pilotmike-fanout-*`). **10 000 PASS** (bot tick p95/p99 29/38, input p95 93, visibility 100%). The ramp's max was 10 000, so that cliff had no later fail. Settled ~1.03e7 pairs, late 0, `slot_replace` 0:

| | Closing-id drop, 9 500 | Fan-out, ~10 000 |
|---|---:|---:|
| step p50 / p95 / p99 | 26 / 29 | **27 / 38 / 45** |
| interest wall p99 | 18 | **26** |
| pack p99 | — | 14 |
| mailbox p99 | — | 17 |
| held CPU p50 / p99 | 38 / 52 | 48 / 93 |
| far CPU p50 / p99 | 77 / 88 | 101 / 196 |

Per-session CPU rose. The wall did not. Pairs peaked at 1.40e7 with late still 0 and step p99 45. The old 10 000 miss was that same density with step p99 66 and late climbing to ~639.

Full ramp, same governor (`fantasy-pilotmike-ramp-*`, previous transcripts kept as `*-before-fanout*`). Score **11 000**, tie-break 89 415 bytes/player/s. 10 000 tick p95 33. **11 000 PASS** (tick p95/p99 27/44, input p95 91, visibility 100%). **12 000 FAIL** (1679/1916, input p95 97, visibility 100%, missed 0). Half-step **11 500 FAIL** (p50 1931, p95/p99 2001/2001, missed 4.02%, chasers 0%).

On the 12 000 climb, pairs went from ~1.43e7 to **1.86e7**. Step p50 stayed ~29 while p99 went from 55 to 76. Interest p99 went 32 → 43, pack 19 → 26, mailbox 29 → 34, send up to 58. `slot_replace` stayed 0. State/pairs stayed ~0.49. Late then stuck near 2 100 ms, and the 11 500 window inherited that. The half-step is the unrecovered cliff, not a separate 11 500 budget miss. Cell p99 stayed under held p99. Mailbox p99 stayed under a tick.

## Distance SIMD (kept)

The 3×3 and 9×9 distance tests use one scanner chosen at startup: AVX-512, then AVX2, then SSE, then scalar. This laptop is AVX2 (`VectorSize=256`). Multiply and add are not fused, so a distance on the radius matches the scalar `d2 > limit` check. Cells shorter than the lane width stay on the scalar tail. The full-ramp score is still **11 000**. Do not revert this on the short cliff below.

Isolated walk, BenchmarkDotNet ShortRun (`DistanceWalkBenchmarks`, 8 observers × 81 cells × 47 entities). AVX-512 did not run here.

| Limit | Scalar | SSE | AVX2 |
|---|---:|---:|---:|
| Near (50) | 46.69 µs | 13.52 µs (0.29) | **10.86 µs (0.23)** |
| Keep (155) | 58.16 µs | 32.36 µs (0.56) | **30.98 µs (0.53)** |

The 50-unit case is mostly rejections, so the mask pays off. At 155 units the hits are recorded one by one, and SSE and AVX2 sit together.

Short cliff, powersave, telemetry on, published binary (`fantasy-pilotmike-simd-*`). Start 10 000, step 500, max 12 000. Bot: **10 000 PASS** (tick p95/p99 42/50), **10 500 PASS** (32/42), **11 000 FAIL** (185/213, visibility 100%). Score line **10 500**. That 11 000 step is minute 2 of a server that started at 10 000. The full-ramp 11 000 pass is minute 11 of a server that started at 1 000. Same seed, different hotspot minute. Not a reason to revert.

Settled seconds with late still 0, pairs 1.15e7–1.30e7, median of the one-second lines, against the full ramp in the same pair band:

| | Full ramp | SIMD cliff |
|---|---:|---:|
| step p50 / p99 | 27 / 47 | **26 / 40** |
| interest wall p99 | 28 | **21** |
| pack p99 | 15 | **13** |
| cell CPU p50 | 32 | **25** |
| held CPU p50 | 51 | **47** |
| far CPU p50 / p99 | 100 / 160 | **93 / 158** |

The scan got cheaper. Far p99 did not, because that tail is the crowded stripe writing hits, and the keep-radius bench was only ~1.9×. Then one overrun put late p99 near 177 while step p50 stayed 28. Those p99 numbers are the last 512 ticks (~26 s), so the 177 sat on the line for about that long. Pairs were still ~1.23e7 and `slot_replace` was 0. The 11 000 join then pushed pairs to ~1.65e7, pack p99 to 97, `slot_replace` to 96, and state/pairs to 1. That is the failed step falling over, the same shape as the old 12 000 teardown, not a slower distance loop.

Timeline of this SIMD publish, Running only, shape capture (profiler moves the cliff). Settled window 65–80 s: late 0, step ~28/32/34, pairs ~1.09–1.15e7. Worker Running under `SnapshotAndPack` was 72011 ms. `BuildNearBanded` own 29.8% (the AVX2 kernel, `ScanNear`, and `AppendState` inlined into it). Named `DistanceScanner.ScanNear` own 0.3%, `CollectKeep` own 0.7%. `EmitSnapshotDatagrams` own 17.9% (`Wire.AppendState` inlined). `BuildInterest` own 5.6%.

The first busy bucket (93.45–95.98 s, 2.5 s, not one tick) is where CPU went from ~1100% to 1495% and the log went late 8→321, step p99 61→72. Worker time rose from 4.8 to 6.0 cores. `BuildNearBanded`'s share fell to 27.0% (its own-time rate rose 13%, the workers rose 25%). `EmitSnapshotDatagrams` stayed 17.1%. `BuildInterest` own rose to 7.5%. The frames that were under 1% in the settled window are the new cost: `GC.AllocateArray` inside `PortBatch.TakeSlot` (pinned MTU buffers crossing a high-water), `Array.Resize` in `EnsureStateCapacity`, `List.AddWithResize` on the visible lists and `EnqueueReliableScratch`, `CompactOutbound`'s `RemoveRange`, and `Wire.WriteStr`. Server `gc_pause_ms` on those seconds is ~27 ms. The tick thread's wait is the `Parallel.For` join plus `Sleep`. About 2.8 of the ~4 extra cores are outside the two worker methods, so this tree does not name the rest of the CPU jump. The kernel is not the new spend. The burst is capacity growth as the crowd arrives.

## STATE encode once (kept)

Each welcomed player's 13-byte record is written once per tick, indexed by player id. Interest stores the id. Pack copies those bytes into the STATE frame. The layout stays `u32 id, f32 x, f32 y, u8 flags`. The SIMD scanner stays.

Short cliff, powersave, telemetry on, published binary (`fantasy-pilotmike-encode-*`). Start 10 000, step 500, max 12 000. Bot: **10 000 PASS** (tick p95/p99 40/48), **10 500 PASS** (35/45), **11 000 FAIL** (34/131, visibility 100%). Score line **10 500**. Same score as the SIMD cliff, so this does not earn a full ramp. The 11 000 miss is thinner than that cliff's 185/213: p95 stayed in the passing band, and p99 is the tail.

Settled seconds with late still 0. This cliff's 11 late-0 lines in the 1.15e7–1.30e7 pair band all sit at 1.25e7–1.30e7. The SIMD cliff has one late-0 second in that slice (interest p99 25, pack 13, cell 23, far p99 180) and 29 lines across the wider band (interest p99 21, pack 13, cell 25, far p99 158). Median of the one-second lines, against that dense SIMD second:

| | SIMD, 1.25e7 | Encode |
|---|---:|---:|
| step p50 / p99 | 25 / 42 | **22 / 40** |
| interest wall p99 | 25 | 27 |
| pack p99 | 13 | **7** |
| cell CPU p50 | 23 | **20** |
| held CPU p50 | 45 | 51 |
| far CPU p50 / p99 | 88 / 180 | 92 / 178 |

Pack is the move. The near cell scan got a little cheaper, because `AppendState` no longer reloads x, y, and flags on that walk. Far p99 did not: the stripe still writes the hits. Held did not, because a banded tick copies the middle and only appends STATE for a repay. State/pairs stayed 0.36. `slot_replace` stayed 0.

On the 11 000 climb, late p99 stuck near 96 while step p50 stayed 23 and pack p99 stayed 10. The ratio-1 spike, pack p99 37, and `slot_replace` 160 are the failed step falling over, the same shape as the SIMD teardown. Do not treat them as the steady pipe. Do not revert this on that 11 000.

## Stripe bands at the hit (kept)

The stripe no longer records every keep hit into a distance list and then partitions it. Each hit is stored once, already in order: near, the rest of the stamp band, the middle, the edge. Near is a prefix of the stamp band, so that order is also near-then-far `STATE`. Pack still copies the 13-byte records. The wire layout is unchanged. The SIMD scanner stays. The encode stays.

Short cliff, powersave, telemetry on, published binary (`fantasy-pilotmike-stripe-*`). Start 10 000, step 500, max 12 000. Bot: **10 000 PASS** (tick p95/p99 36/43), **10 500 PASS** (33/42), **11 000 PASS** (33/94), **11 500 PASS** (25/43), **12 000 FAIL** (554/625, input p95 121, visibility 100%). Score line **11 500**. 12 000 did not pass, so this does not earn `run-ramp.sh fantasy`. The full-ramp score is still **11 000**.

Indexed `for` loops over `Visible` and `Touched` are in the working tree and were not in this publish. The 11 500 line is the banded hit record only.

31 seconds with late p99 ≤ 1, `slot_replace` 0, pairs 1.22e7–1.32e7, against the encode cliff's late-0 seconds at 1.25e7–1.30e7:

| | Encode, 1.25e7 | Stripe bands |
|---|---:|---:|
| step p50 / p99 | 22 / 40 | **21 / 38** |
| interest wall p99 | 27 | **25** |
| pack p99 | 7 | 7 |
| cell CPU p50 | 20 | 22 |
| held CPU p50 | 51 | 59 |
| far CPU p50 / p99 | 92 / 178 | **74 / 154** |

Far is the move. Pack stayed at 7. State/pairs stayed 0.37. Held did not fall. Settled 11 500, late 0, pairs ~1.54e7, `slot_replace` 0: step 22/33, interest 22, pack 6, cell 23, held 65, far 79/143, mailbox p99 18.

On the 11 000 climb, late p99 stuck near 60 while step p50 stayed 21 and pack p99 stayed 11. That window still passed (bot tick p99 94). On the 12 000 climb, pairs went to ~2.14e7, step p50 stayed 23 while p99 sat at 66, interest p99 went to 43, and late stuck near 588. Mailbox p99 touched 63 only after late was already climbing. `slot_replace` stayed 0. The ratio-1 spike, pack p99 37, and `slot_replace` 144 are that failed step falling over. Do not treat them as the steady pipe. Do not revert this on that 12 000.

## Join slack (kept)

Crowded visible lists, the scratch twin, and the state-id array double when a cohort arrives and many observers cross the same power of two. The stripe cliff's 12 000 second allocated 240 MB and then 211 MB. Those buffers now keep 1 024 ids of slack once the view holds at least 256 ids. A healthy tick (interest wall under 28 ms) reserves at most 1 MB of new arrays, so the doubling is paid during the previous step. Sparse views are left alone. The SIMD scanner, the once-per-tick STATE encode, and the one-store stripe bands stay. Indexed `for` loops over `Visible` and `Touched` were already in the tree and are in this publish; they were not in the stripe 11 500 binary.

Short cliff, powersave, telemetry on, published binary (`fantasy-pilotmike-headroom-*`). Start 10 000, step 500, max 12 000. Bot: **10 000 PASS** (tick p95/p99 39/46), **10 500 PASS** (33/41), **11 000 PASS** (31/42), **11 500 PASS** (26/34), **12 000 FAIL** (227/329, input p95 110, visibility 100%). Score line **11 500**, tie-break 99 517 bytes/player/s. 12 000 did not pass, so this does not earn `run-ramp.sh fantasy`. The full-ramp score is still **11 000**. 11 000's tail improved (stripe cliff p99 94 → 42) and did not fail.

The 12 000 second no longer doubles the lists. Alloc on that climb was 51 MB then 58 MB, against 240 MB then 211 MB. An earlier second, around 1.44e7 pairs, still allocated 262 MB while late stayed 0; the following window remembered late 60 and the 11 000 bot still passed.

Settled seconds, late p99 ≤ 1, `slot_replace` 0, pairs 1.22e7–1.32e7, against the stripe cliff in that band:

| | Stripe bands | Join slack |
|---|---:|---:|
| step p50 / p99 | 21 / 38 | 22 / 39 |
| interest wall p99 | 25 | 25 |
| pack p99 | 7 | 6 |
| cell CPU p50 | 22 | 22 |
| held CPU p50 | 59 | 58 |
| far CPU p50 / p99 | 74 / 154 | 75 / 157 |

The steady pipe did not move. Settled ~1.55e7, late 0, `slot_replace` 0 (7 seconds): interest 21, pack 6, far 77/148, mailbox p99 17.

On the 12 000 climb, pairs went to ~2.07e7, step p50 stayed 24 while p99 sat at 59, interest p99 went to 39, pack p99 to 16, and late stuck near 284. `slot_replace` stayed 0. Mailbox p99 touched 55 only while late was already climbing. The ratio-1 spike and `slot_replace` 272 are that failed step falling over. Do not treat them as the steady pipe. Do not revert this on that 12 000. The bot tail moved 554/625 → 227/329 and still fails the window.

## Failed lever (reverted): FarOwed middle bulk repay

When `FarOwed` and nobody is closing, the middle band repay copied into `Visible` and `StateIds` as blocks instead of walking id-by-id with `AppendState`. Wire outcome unchanged (`NearBand_FarOwedMiddle_RepaysIntoStateIds`). Short cliff, powersave, telemetry on, published binary (`fantasy-pilotmike-repay-*`). Start 10 000, step 500, max 12 000. Bot: **10 000 PASS** (45/54), **10 500 PASS** (33/42), **11 000 PASS** (28/38), **11 500 PASS** (25/34), **12 000 FAIL** (**647/718**, input p95 127, visibility 100%). Score line **11 500**. The join second got worse than join slack (227/329), so this is reverted.

Settled seconds, late p99 ≤ 1, `slot_replace` 0, pairs 1.22e7–1.32e7, against join slack:

| | Join slack | Bulk repay |
|---|---:|---:|
| step p50 / p99 | 22 / 39 | 23 / 39 |
| interest wall p99 | 25 | **26** |
| pack p99 | 6 | 7 |
| held CPU p50 / p99 | 58 / 112 | 59 / 111 |
| far CPU p50 / p99 | 75 / 157 | 76 / 145 |

The steady pipe did not improve. On the 12 000 climb, pairs ~2.06e7, interest p99 41, pack p99 18, held p99 173, late stuck near 675 (join slack was interest 39, pack 16, late ~284). Do not retry a middle-band bulk repay copy, and do not treat `state/pairs` ~0.5 on that climb as a reason to widen the generation match (`slot_replace` stayed 0).

## Failed lever (reverted): retire far debt mid-tick

The reference server (`crates/server/src/game.rs`) does not repay a snapshot. Every viewer scans the keep circle every tick, one contiguous span per row, on 25-unit cells. Far `STATE` follows the observed id, `(tick + id) % 4 == 0`, so no viewer writes its whole visible set on one tick. Those bytes are built inside the same fan-out. `Plan.md` keeps the per-viewer stripe, the 50-unit grid, and the repay, so this lever did not copy that schedule.

The near walk re-read the egress claim and cleared `FarOwed` when that generation was already taken. A take that landed during the tick skipped the repay. An untaken batch still repaid. Short cliff, powersave, telemetry on, published binary (`fantasy-pilotmike-retire-*`). Start 10 000, step 500, max 12 000. Bot: **10 000 PASS** (42/50), **10 500 PASS** (34/42), **11 000 PASS** (27/35), **11 500 PASS** (23/31), **12 000 FAIL** (**332/456**, input p95 114, visibility 100%). Score line **11 500**. 12 000 was worse than join slack (227/329), so this is reverted.

Settled seconds, late p99 ≤ 1, `slot_replace` 0, pairs 1.22e7–1.32e7, against join slack:

| | Join slack | Mid-tick retire |
|---|---:|---:|
| step p50 / p99 | 22 / 39 | 22 / 39 |
| interest wall p99 | 25 | 25 |
| pack p99 | 6 | 7 |
| held CPU p50 / p99 | 58 / 112 | 55 / 104 |
| far CPU p50 / p99 | 75 / 157 | 77 / 132 |

The steady pipe did not move. On the 12 000 climb, pairs went to ~2.16e7, `state/pairs` stayed ~0.42 (the join-slack spike was ~0.52), interest p99 was 40, pack p99 was 12, and late stuck near 418. Skipping some repays did not save the window. Do not sample the claim again inside the near walk. Do not treat the lower ratio as a reason to widen the generation match (`slot_replace` stayed 0). Do not switch to the reference schedule (every-tick 155 scan, per-id far turn, pack inside the fan-out) unless `Plan.md` changes; that is a different interest contract, not a smaller repay.

## Failed lever (reverted): datagram high-water slack

The 12 000 second's leftover 51 MB then 58 MB is about the size of new pinned 1 400-byte datagram slots (`PortBatch.TakeSlot` grows one buffer at a time past the old high water). Healthy ticks reserved free batches out to 3/2 of the most datagrams that port had packed, at most 1 MB of new slots on a tick whose interest wall was under 28 ms. Short cliff, powersave, telemetry on, published binary (`fantasy-pilotmike-dgram-*`). Start 10 000, step 500, max 12 000. Bot: **10 000 PASS** (42/50), **10 500 PASS** (32/41), **11 000 PASS** (25/33), **11 500 PASS** (23/32), **12 000 FAIL** (**595/654**, input p95 126, visibility 100%). Score line **11 500**. 12 000 was worse than join slack (227/329), so this is reverted.

Settled seconds, late p99 ≤ 1, `slot_replace` 0, pairs 1.22e7–1.32e7, against join slack:

| | Join slack | Datagram slack |
|---|---:|---:|
| step p50 / p99 | 22 / 39 | 23 / 40 |
| interest wall p99 | 25 | 25 |
| pack p99 | 6 | 7 |
| held CPU p50 / p99 | 58 / 112 | 59 / 108 |
| far CPU p50 / p99 | 75 / 157 | 75 / 138 |

The steady pipe did not move. The 12 000 second did stop pinning those buffers (alloc 14 MB then 12 MB, not 51 MB then 58 MB). The slack itself was paid earlier: the 11 000 climb allocated 109 MB then 97 MB and went late 81, and that step still passed (bot tick p99 33). On the 12 000 climb, pairs went to ~2.07e7, interest p99 was 43, pack p99 was 16, and late stuck near 613 (join slack was interest 39, pack 16, late ~284). Held p99 rose to 194 and far p99 to 200. `slot_replace` stayed 0. Moving the alloc off that second did not keep the tick under budget, and the extra retained slots made the storm stick. Do not retry a datagram high-water slack.

## 8-core paired cliff

This is a measurement, not a code lever. Source was not changed. Fantasy ran the already published `FantasyPilotMike`. Tidepool ran `target/release/tide-server` from `cargo build --release -p tide-server`. Governor was `powersave`. The shell's hard nofile limit is 524 288, so `ulimit -n 1000000` did not raise it. Tidepool logged `fd limit: 524288`.

Server `taskset -c 0-7`. Bot `taskset -c 8-15` with `--threads 8`. Tidepool also got `--workers 8`. Both servers reported `Cpus_allowed_list: 0-7`. Tidepool's startup line was `tidepool server on 0.0.0.0:7000-7015 (udp) | io threads 16 | fan-out threads 8 | frenzy seed 42`. Both bot logs say `tide-bot: 8 shards`. Seed 42, Fantasy telemetry on, start 10 000, step 500, 60 s steps, window 45, half 500, max 12 000. Artifacts: `tmp/perf/laptop-ci/fantasy-pilotmike-cpu8-*` and `tidepool-cpu8-*`. Fantasy's bot ran 180 s. Tidepool's bot ran 300 s.

One ramp at a time. Fantasy: **10 000 PASS** (tick p95/p99 36/48), **10 500 PASS** (24/32), **11 000 FAIL** (37/170, input p95 93, visibility 100%). Score line **10 500**, tie-break 91 857 bytes/player/s. 11 500 and 12 000 did not run. Tidepool: **10 000 PASS** (33/39), **10 500 PASS** (40/46), **11 000 PASS** (48/56), **11 500 PASS** (43/52), **12 000 PASS** (46/53). Score line **12 000**, tie-break 64 986 bytes/player/s. No step failed. This cliff stops at 12 000, so the 16-wide full-ramp score stays **16 500** (first fail 17 000).

| | FantasyPilotMike | Tidepool |
|---|---:|---:|
| Score | **10 500** | **12 000** |
| First fail | 11 000 (37/170) | none (12 000 passed) |
| 10 000 tick p95/p99 | 36/48 | 33/39 |
| 10 500 tick p95/p99 | 24/32 | 40/46 |
| 11 000 tick p95/p99 | 37/170 | 48/56 |
| 11 500 tick p95/p99 | did not run | 43/52 |
| 12 000 tick p95/p99 | did not run | 46/53 |

Settled seconds, late p99 ≤ 1, `slot_replace` 0, pairs 1.22e7–1.32e7 (n=28), against the join-slack 16-wide cliff in that band:

| | Join slack | 8-core pin |
|---|---:|---:|
| step p50 / p99 | 22 / 39 | 24 / 33 |
| interest wall p99 | 25 | 22 |
| pack p99 | 6 | 6 |
| held CPU p50 / p99 | 58 / 112 | 36 / 59 |
| far CPU p50 / p99 | 75 / 157 | 53 / 83 |

Mailbox p99 was 13 and send p99 was 19. The 12 000 climb (`--pairs-min 1.9e7 --late-min 20`) printed `n=0`.

Eight dedicated cores make the short cliff tighter than the shared 16-wide laptop. Fantasy scores 10 500 and fails 11 000 on tick p99 170, while that settled band stays inside the budget (interest p99 22, pack p99 6). The join-slack cliff scored 11 500 and first failed at 12 000 (227/329). Tidepool on this same pin passes 12 000 at tick p95/p99 46/53, ahead of Fantasy from 11 000 up, and still at the top of a cliff that ends before its 16 500 full-ramp score.

## 8-core cliff, current tree

Measurement only. Source was not changed. The published binary is the burst-reserve tree (stamp generation, quiet edge, join slack). Same pin as the section above: server `taskset -c 0-7` (`Cpus_allowed_list: 0-7`), bot `taskset -c 8-15 --threads 8`, powersave, nofile 524 288, seed 42, telemetry on, start 10 000, step 500, 60 s steps, window 45, half 500, max 12 000. Artifacts: `tmp/perf/laptop-ci/fantasy-pilotmike-cpu8now-*`. The bot log says `tide-bot: 8 shards`. Bot wall 300 s. Tidepool was not re-run; the recorded `tidepool-cpu8` line is the comparison.

**11 500**, tie-break 101 575 bytes/player/s. **10 000 PASS** (35/43), **10 500 PASS** (26/33), **11 000 PASS** (22/30, input p95 85, visibility 100%), **11 500 PASS** (17/24, input p95 86, visibility 100%), **12 000 FAIL** (327/423, input p95 106, visibility 100%). No half-step was printed. The earlier pin on this box scored 10 500 and failed 11 000 at 37/170.

| | Earlier Fantasy | Current Fantasy | Recorded Tidepool |
|---|---:|---:|---:|
| Score | **10 500** | **11 500** | **12 000** |
| First fail | 11 000 (37/170) | 12 000 (327/423) | none (12 000 passed) |
| 10 000 tick p95/p99 | 36/48 | 35/43 | 33/39 |
| 10 500 tick p95/p99 | 24/32 | 26/33 | 40/46 |
| 11 000 tick p95/p99 | 37/170 | **22/30** | 48/56 |
| 11 500 tick p95/p99 | did not run | **17/24** | 43/52 |
| 12 000 tick p95/p99 | did not run | 327/423 | **46/53** |

Settled seconds, late p99 ≤ 1, `slot_replace` 0, pairs 1.22e7–1.32e7 (n=51), against that earlier pin:

| | Earlier 8-core | Current 8-core |
|---|---:|---:|
| step p50 / p99 | 24 / 33 | 22 / 33 |
| interest wall p99 | 22 | 21 |
| pack p99 | 6 | 7 |
| held CPU p50 / p99 | 36 / 59 | **20 / 61** |
| far CPU p50 / p99 | 53 / 83 | 54 / 95 |

Mailbox p99 was 16 and send p99 was 22. On the 12 000 climb the first late line was pairs 2.10e7, step 26/61, interest 41, pack 12, held 22/76, far 58/135, late 177, `slot_replace` 0. The next was pairs 2.06e7, interest 42, pack 12, late 337. This cliff stops at 12 000, so it does not move the 16-wide full-ramp score. Tidepool's recorded 12 000 pass is still one step ahead. 11 500 on this pin is inside the budget (tick p99 24) while Tidepool's 11 500 was 52.

## Stamp clear removed (kept)

The per-observer stamp zero was redundant. Each observer on a worker takes `gen` and `gen + 1`, and the next observer takes `gen + 2`, so a stale mark cannot match. The array is zeroed only when the generation would pass `int.MaxValue - 2`. The touched list existed to walk those zeros, so it is gone. Membership writes stay. `Plan.md` ADR-009 records this. The SIMD scanner, the once-per-tick STATE encode, the one-store stripe bands, and the join slack stay.

Short cliff, powersave, telemetry on, published binary (`fantasy-pilotmike-gen-*`). Start 10 000, step 500, max 12 000. Bot: **10 000 PASS** (tick p95/p99 38/46), **10 500 PASS** (32/39), **11 000 PASS** (33/42), **11 500 PASS** (26/35), **12 000 FAIL** (**46/165**, input p95 100, visibility 100%). Score line **11 500**, tie-break 101 074 bytes/player/s. 12 000 did not pass, so this does not earn `run-ramp.sh fantasy`. The full-ramp score is still **11 000**. 11 000 did not fail. The bot tail moved 227/329 → 46/165: p95 is back in the passing band, and p99 still fails the window.

Settled seconds, late p99 ≤ 1, `slot_replace` 0, pairs 1.22e7–1.32e7 (n=59), against join slack:

| | Join slack | Stamp gen |
|---|---:|---:|
| step p50 / p99 | 22 / 39 | **21 / 36** |
| interest wall p99 | 25 | 25 |
| pack p99 | 6 | 6 |
| cell CPU p50 | 22 | 25 |
| held CPU p50 / p99 | 58 / 112 | **53 / 111** |
| far CPU p50 / p99 | 75 / 157 | **74 / 146** |

The interest wall did not move. Held and far sums did: those passes were the extra zero. Cell p50 went 22 → 25. State/pairs stayed 0.37. `slot_replace` stayed 0.

On the 12 000 climb, pairs went to ~2.08e7 with `slot_replace` still 0. The first late line was step 22/50, interest 30, pack 14, held 53/122, far 72/135, late 38, state/pairs 0.48. The next was pairs ~1.90e7, step 22/57, interest 33, pack 15, late 121. Late did not stick near 284. The ratio-1 spike and `slot_replace` 144 are that failed step falling over. Do not treat them as the steady pipe. Do not put the per-observer zero back on that 12 000.

## Edge position check (kept)

With nobody closing, the keep-edge walk no longer loads the session row. `DropStamp` already names a closing id, and a legal move cannot carry an edge id into the 50-unit scan before the next stripe. The kept ids are written into the visible list with one count update. A distance past 155 still emits `LEAVE`. A far repay still appends `STATE` for the ids that stay. A tick that is closing someone still uses `LeavesView`. The SIMD scanner, the once-per-tick STATE encode, the one-store stripe bands, the join slack, and the stamp generation stay.

Short cliff, powersave, telemetry on, published binary (`fantasy-pilotmike-edge-*`). Start 10 000, step 500, max 12 000. Bot: **10 000 PASS** (tick p95/p99 37/43), **10 500 PASS** (32/40), **11 000 PASS** (33/48), **11 500 PASS** (24/32), **12 000 PASS** (22/30, input p95 86, visibility 100%). Score line **12 000**, tie-break 100 619 bytes/player/s. 12 000 passed, so this earned `run-ramp.sh fantasy`. The previous cliff's 12 000 was 46/165.

Settled seconds, late p99 ≤ 1, `slot_replace` 0, pairs 1.22e7–1.32e7 (n=41), against the stamp-generation cliff:

| | Stamp gen | Edge check |
|---|---:|---:|
| step p50 / p99 | 21 / 36 | 20 / 41 |
| interest wall p99 | 25 | 25 |
| pack p99 | 6 | 6 |
| cell CPU p50 | 25 | 24 |
| held CPU p50 / p99 | 53 / 111 | **26 / 93** |
| far CPU p50 / p99 | 74 / 146 | 74 / 157 |

Held is the move. The wall at that pair band did not move. Far did not. State/pairs stayed 0.37. `slot_replace` stayed 0.

On the old 12 000 second, pairs ~2.02e7, late stayed 0 (n of late lines at ≥1.9e7 was 0). Step 22/33, interest p99 16, pack 7, held 27/86, far 73/135. The stamp-generation climb there was interest 30 then 33, pack 14 then 15, late 38 then 121.

Full ramp, same governor (`fantasy-pilotmike-edgefull-*`). Score **13 000**, tie-break 106 969 bytes/player/s. 11 000 tick p95/p99 31/49. **12 000 PASS** (28/38, input p95 85, visibility 100%). **13 000 PASS** (22/36, input p95 88, visibility 100%). **14 000 FAIL** (2001/2001, input p95 153, visibility 100%, missed 9.22%, chasers 0%). Half-step **13 500 FAIL** (2001/2001, missed 7.42%, chasers 0%). The half-step is the unrecovered cliff, the same shape as the old 11 500.

Settled seconds on that full ramp, late p99 ≤ 1, `slot_replace` 0, pairs 1.22e7–1.32e7 (n=27), against the stamp-generation cliff:

| | Stamp gen cliff | Edge full ramp |
|---|---:|---:|
| step p50 / p99 | 21 / 36 | **20 / 33** |
| interest wall p99 | 25 | **19** |
| pack p99 | 6 | 7 |
| cell CPU p50 | 25 | 23 |
| held CPU p50 / p99 | 53 / 111 | **24 / 89** |
| far CPU p50 / p99 | 74 / 146 | **69 / 135** |

The 14 000 climb's first late line was pairs ~2.01e7, step 22/58, interest 30, pack 16, held 30/102, far 82/150, late 7, alloc 115 MB, `slot_replace` 0, state/pairs 0.43. The next was pairs ~2.43e7, step 22/72, interest 40, pack 24, late 275. Late then stuck and the 13 500 window inherited it. The ratio-1 spike and `slot_replace` 199 are that failed step falling over. Do not treat them as the steady pipe. Do not put the session-row check back on the quiet edge.

An earlier second around 1.78e7 allocated 317 MB and went late 42 (interest 29, pack 16). The following window came back to late 0, and 11 000, 12 000, and 13 000 still passed. That alloc is not the 14 000 miss.

## Failed lever (reverted): INFO frame cache

The full ramp's 14 000 second is a join, not a bigger steady STATE copy. At pairs ~2.01e7 reliable bytes went 18 MB → 164 MB while STATE went 1773 MB → 2062 MB. Pack went 7 → 16. `dgram_rel` went 153k → 334k. That is `INFO` for the arriving cohort. A name does not change after welcome, so each player's `INFO` frame was encoded once and pack copied those bytes. The wire bytes stayed `AppendInfo`. Short cliff, powersave, telemetry on, published binary (`fantasy-pilotmike-info-*`). Start 12 000, step 500, max 14 000. Bot: **12 000 PASS** (tick p95/p99 41/50), **12 500 PASS** (30/39), **13 000 PASS** (20/27, input p95 87, visibility 100%), **13 500 FAIL** (1155/2001, input p95 181, visibility 100%, missed 14.28%, chasers 0%). Score line **13 000**, tie-break 116 710 bytes/player/s. 14 000 did not run. The bot printed no half-step. This does not earn `run-ramp.sh fantasy`.

12 000 at 41/50 is minute 1 of a server that started at 12 000. The edge cliff's 12 000 at 22/30 was a later minute of a server that started at 10 000.

Settled seconds, late p99 ≤ 1, `slot_replace` 0, pairs 1.7e7–1.9e7 (n=55). The edge full ramp's settled band is the lower pair range, so this is the denser minute:

| | Edge full ramp, 1.22e7–1.32e7 | INFO cache, 1.7e7–1.9e7 |
|---|---:|---:|
| step p50 / p99 | 20 / 33 | 21 / 33 |
| interest wall p99 | 19 | 20 |
| pack p99 | 7 | 7 |
| cell CPU p50 | 23 | 26 |
| held CPU p50 / p99 | 24 / 89 | 30 / 96 |
| far CPU p50 / p99 | 69 / 135 | 80 / 122 |

Steady pack did not move. Settled reliable bytes stayed ~17 MB. `INFO` is rare once the view is built. State/pairs stayed 0.36.

The 13 500 join, last late-0 second: pairs 1.95e7, step 21/43, interest 26, pack 10, reliable 135 MB, alloc 197 MB, gc 0, `slot_replace` 0, state/pairs 0.41, vis_max 5113. The next second: pairs 2.42e7, step 21/68, interest 39, pack 23, reliable 159 MB, alloc 300 MB, gc 11, late 259. Late then stuck. The full ramp's 14 000 climb was reliable 164 MB, then interest 40, pack 24, late 275. Same avalanche. The cached frame cut the first second's pack relative to that climb (pack 16, and that second was already late 7) and this first second stayed late 0. The density spike still fell over, and alloc was worse (197 then 300, against 115 then 135). Do not retry encoding `INFO` once per player. The bytes still have to be copied into cold reliable bodies. Do not pre-warm those bodies; that is the datagram high-water slack again.

## Failed lever (reverted): shared reliable body

A join's `INFO` is many 1 300-byte reliable chunks, each rented as its own ~2 KB array. When one enqueue split into more than one chunk, consecutive chunks that fit in 32 KB shared one rented buffer. A single chunk kept its own array, so a HOTSPOT frame could still be rewritten in place. The shared array returned to the port pool when the last chunk was acked. The wire bytes stayed the same. Short cliff, powersave, telemetry on, published binary (`fantasy-pilotmike-slab-*`). Start 12 000, step 500, max 14 000. Bot: **12 000 PASS** (tick p95/p99 39/49, input p95 86, visibility 100%), **12 500 PASS** (30/40, input p95 89, visibility 100%), **13 000 FAIL** (548/621, input p95 130, visibility 100%). Score line **12 500**, tie-break 106 887 bytes/player/s. 13 500 and 14 000 did not run. The INFO-cache cliff on this same start passed 13 000 at 20/27. This does not earn `run-ramp.sh fantasy`.

Settled seconds, late p99 ≤ 1, `slot_replace` 0, pairs 1.7e7–1.9e7 (n=50): step 22/31, interest p99 16, pack 7, cell 25, held 29/95, far 79/108, reliable ~24 MB, alloc ~3 MB. The steady pipe was inside the budget. Sharing chunks did not change that minute.

The join's first fat second: pairs 1.96e7, step 22/61, interest 23, pack 20, reliable 158 MB, `dgram_rel` 327k, alloc 256 MB, gc 9, late 3, `slot_replace` 0, state/pairs 0.43, vis_max 5084. The next: pairs 2.38e7, step 23/68, interest 33, pack 27, reliable 176 MB, alloc 326 MB, gc 3, late 314, `slot_replace` 4. Late then stuck (524, then 580) and the 13 000 window inherited it. The INFO-cache join was alloc 197 MB then 300 MB, pack 10 then 23, and the first fat second stayed late 0. This first fat second was already late, pack was higher, and alloc was higher. Sharing the body did not shrink the cold copy. Do not retry a shared buffer across reliable chunks.

## Burst reserve (kept)

The join's explosive alloc is two buffers. A full `INFO` chunk is a fresh `byte[2048]` when that bucket is empty (197 MB then 300 MB on the INFO-cache cliff, 115 MB on the full ramp's first late second). The pinned 1 400-byte slots are the smaller second payment: each of the three batches grows on its own first use (51 MB then 58 MB after join slack).

The shared slab's 500-point drop is a real regression on the same start. 13 000 at 548/621 against the INFO-cache cliff's 20/27, with alloc higher, is wider than run-to-run noise. The slab's arrays come back to a size class the next 1 300-byte rent does not look at. The datagram 3/2 slack kept the 11 500 score line. Its 12 000 tail (595/654 against join slack's 227/329) is a weak revert by itself: stamp generation moved that same fail from 227/329 to 46/165 with the steady pipe almost unchanged. The part that holds is the extra retention. It kept slots no batch had packed, and the 11 000 climb allocated 109 MB then 97 MB while late on the 12 000 climb stuck near 613.

The reserve in the tree spends the same 1 MB join budget, after the lists, on a tick whose interest wall is under 28 ms. A port with at least 256 welcomed sessions fills its 2 048-byte bucket toward 20 bodies per session: one 500-player step of 24-byte `INFO` is 10 chunks, and the cliff's second fat second arrives before those acks return. A full chunk rents that body. A shorter chunk stays on its own class, so a `HOTSPOT` or `REJECT` does not empty the wave. Leftover budget grows the port's other batches up to the most slots one batch already holds. There is no 3/2 multiplier and no shared slab. Wire bytes are unchanged. `BurstReserveTests` covers the budget stops, the short-chunk refusal, the high-water cap, and a 280-player wave that adds full-chunk bodies with zero fresh 2 048-byte rents.

Short cliff, powersave, telemetry on, published binary (`fantasy-pilotmike-burst-*`). Start 12 000, step 500, max 14 000. Bot: **12 000 PASS** (tick p95/p99 41/50), **12 500 PASS** (32/42), **13 000 PASS** (20/27), **13 500 PASS** (17/34, input p95 88, visibility 100%), **14 000 FAIL** (2001/2001, input p95 179, visibility 100%, missed 13.21%, chasers 0%). Score line **13 500**, tie-break 125 078 bytes/player/s. The bot printed no half-step. 14 000 did not pass, so this does not earn `run-ramp.sh fantasy`. The full-ramp score is still **13 000**. The INFO-cache cliff on this same start passed 13 000 at 20/27 and failed 13 500 at 1155/2001. The shared-body cliff failed 13 000 at 548/621. 13 000 did not fail.

Settled seconds, late p99 ≤ 1, `slot_replace` 0, pairs 1.7e7–1.9e7 (n=58), against the INFO-cache cliff in that band (n=55):

| | INFO cache | Burst reserve |
|---|---:|---:|
| step p50 / p99 | 21 / 33 | 21 / 30 |
| interest wall p99 | 20 | 18 |
| pack p99 | 7 | 6 |
| cell CPU p50 | 26 | 25 |
| held CPU p50 / p99 | 30 / 96 | 31 / 102 |
| far CPU p50 / p99 | 80 / 122 | 83 / 124 |

The steady pipe did not move. State/pairs stayed 0.36. `gc_pause_ms` stayed 0. While the crowd was still connecting, alloc sat around 20–40 MB/s, which is the 1 MB budget. The join still allocated. The first fat second was pairs 1.92e7, step 21/53, interest 28, pack 19, reliable 124 MB, alloc 301 MB, gc 8, late 35, `slot_replace` 0. Late peaked at 140 and returned to 0 after 29 seconds (step 22/31, interest 18, pack 6). The next fat second was pairs 2.32e7, alloc 118 MB, reliable 165 MB, interest 37, pack 24, late 225, then 392. Late peaked at 427 and returned to 0 after 33 seconds. Those windows still passed. The reserve did not remove the 301 MB second. It did leave enough slack that those two seconds recovered inside the step.

On the 14 000 climb the server was already settled: pairs 1.86e7–1.95e7, late 0, step 21/28, interest 14–16, pack 6, alloc 6–19 MB (n=31 in the 1.80e7–1.96e7 late-0 band: interest 15, pack 6, cell 26, held 32/104, far 83/118, alloc 0.8 MB). The next second was pairs 1.98e7, step 22/55, interest 34, pack 16, reliable 62 MB, alloc 4 MB, gc 0, late 76, `slot_replace` 0. Late then stuck (184, 298, 388, and on to the 2001 bot window). Mailbox p99 was 41 on that first late second, under a tick, and only later touched 60 while late was already climbing. This miss is interest and pack leaving the budget with the tick thread still near 22 ms p50. It is not an allocation spike. Do not sample the 2001 ms collapse for this lever: the profiler moves the cliff, and the counters already name the miss. Do not revert the reserve on that 14 000. Do not add another pre-warm to chase it.

## Shape trace

A Running-only shape capture, not a score. Workers show up as `DisplayClass68_0` `b__0` / `b__1`. `FillBands` is the old `PartitionBands`. The AVX2 kernel is inlined into `BuildNearBanded`, so a missing `InsideMask` frame means that own time. Timeline **65816 ms**. Settled snapshot **32000–35000** (wall 3000 ms): late 0, step about 8–10/16–19/18–21, pairs about 5.1–6.6e6. Spike snapshot **47388–48704** (wall 1316 ms, bucket 36): first Running jump 1042%→1812%, log s≈124–125, late 22→28, interest 24→29, pairs about 1.58e7. SnapPack worker Running denom: settled **4220 ms** (2974+1247), spike **6508 ms** (5208+1300). `World.Step` inclusive Running: settled 1001 ms, spike 1142 ms. Tick thread in the spike: Running 1162 ms, Waiting 155 ms, of which the `Parallel.ForWorker` join is 143 ms. GC wait in range is about 15 ms. Server `gc_pause_ms` at s=124 is 12. `sendmmsg` own in the spike is 1765 ms and is concurrent egress.

Own time, settled then spike:

| Symbol | Settled own | Spike own |
|---|---:|---:|
| `BuildNearBanded` | 1284 ms (30.4%) | 2037 ms (31.3%), excess about 1474 ms |
| `MemmoveNative` under `FillBands` | 383 ms (9.1%) | 1585 ms (24.4%), excess about 1417 ms |
| `MemmoveNative` under `BuildInterest` | 557 ms (13.2%) | 102 ms |
| `CollectKeep` | 97 ms | 558 ms |
| `ScanNear` (named residue) | 26 ms | 171 ms |
| `EmitSnapshotDatagrams` | 505 ms (12.0%) | 625 ms (9.6%) |

`FillBands` concatenates the four band buffers into the visible list. The stripe then copies that same id list into `StateIds` (`InterestView.BuildInterest`, the `CopyTo` immediately after `FillBands`). `BuildNearFull` was 0 in the settled window.

The same drill on both windows names that `StateIds` copy. Settled it is **557.1 ms**, which is the 557 ms already in the table. In bucket 36 it is **102.2 ms**. One direct `MemmoveNative` under `BuildInterest`. The `FillBands` child is separate and is **1584.9 ms** there. `FillBands` itself owns 4.0 ms; `CollectKeep` as a direct child owns 557.6 ms, which is the 558 ms in the table. The second copy shrank while the concat grew. The concat is the id-move. Do not write the bands straight into the buffer pack already reads.

Bucket 36, per SnapPack worker, 18 threads. The sums match the merged totals, so the merged rows were the whole copy.

| | Busiest | Sum | Busiest / sum |
|---|---:|---:|---:|
| `BuildNearBanded` own | 179.5 ms | 2037.2 ms | 0.088 |
| `MemmoveNative` under `FillBands` | 149.7 ms | 1585.0 ms | 0.094 |

Neither symbol sits on one worker. A crowded stripe in one chunk of 64 is not this spike. The wall is the copy, and the workers already share it. Do not repartition the chunk of 64 to chase one stripe. `vis_max` was not taken. Do not take another timeline for these two reads. Do not sample `sendmmsg`, a GC stack, or the 2001 ms collapse for them.

## Failed lever (reverted): count then place

The stripe counted keep hits, then walked the same cells again and wrote each id once into the visible list. That removed the four-buffer concat. Pack still copied the id list. The wire layout was unchanged. Short cliff, powersave, telemetry on, published binary (`fantasy-pilotmike-place-*`). Start 12 000, step 500, max 14 000. Bot: **12 000 PASS** (tick p95/p99 41/51), **12 500 PASS** (27/35), **13 000 PASS** (19/39, input p95 89, visibility 100%), **13 500 FAIL** (788/906/920, input p95 131, visibility 100%, missed 0.59%). Score line **13 000**, tie-break 111 174 bytes/player/s. 14 000 did not run. The burst-reserve cliff on this same start passed 13 500 at 17/34. This does not earn `run-ramp.sh fantasy`.

The second walk is the regression. The 1.7e7–1.9e7 band had no late-0 second (`--late-max 1` was n=0). The one second there with late p99 ≤ 20 and `slot_replace` 0 was interest 32, pack 15, cell 24, held 28/90, far **122/208**, against the burst reserve's settled late-0 band (interest 18, pack 6, cell 25, held 31/102, far 83/124). Far p50 moved 83 → 122. The 13 500 join was pairs 2.24e7, interest 42, pack 22, far 122/263, late 295, and late stuck. Do not retry a count-then-place second keep walk. The concat stays. Do not write the bands into the buffer pack reads.

## Next phase

The full-ramp score is **13 000**. A start-at-12 000 cliff with the burst reserve scored **13 500** and failed 14 000 at 2001/2001 (missed 13.21%). The same start with the INFO-frame cache scored **13 000** and failed 13 500. The shared-body start scored **12 500**. Both of those levers stay reverted. Do not run `run-ramp.sh fantasy` again until a short cliff's 14 000 passes. The quiet edge no longer loads the session row. Settled 1.22e7–1.32e7 on the full ramp is inside the budget (interest p99 19, pack 7, held 24/89, far 69/135, late 0). On the INFO-cache cliff, settled 1.7e7–1.9e7 is also inside it (interest 20, pack 7, held 30/96, far 80/122, late 0). Cell p50 is 26 there and held p50 is 30. Cell has not overtaken held.

The 14 000 second on the full ramp is a join. Reliable bytes went 18 MB → 164 MB while STATE went 1773 MB → 2062 MB, and pack went 7 → 16. Interest p99 went 30 then 40, pack 16 then 24, step p50 stayed 22 while p99 went 58 then 72, and late went 7 then 275 and stuck. `slot_replace` stayed 0 until the step fell over. State/pairs was 0.43 then 0.55, not 1. The INFO-frame cache's start-at-12 000 cliff failed 13 500 the same way: first second pack 10 and late 0, next second pairs 2.42e7, interest 39, pack 23, late 259. The shared-body cliff's first fat second was already late 3 at pack 20 and alloc 256 MB, and the next was late 314. Both levers are reverted.

Do not put `ForceFullHeldWalk` back on close. Do not put the per-observer stamp zero back. Do not put the session-row check back on the quiet edge. Do not put pack onto a session partitioner. Do not retry a per-id distance list, a keep-radius cell shell, an in-place visible list, a departed-id side list, another held-id scan of the middle band, a FarOwed middle bulk repay copy, a second far-debt sample inside the near walk, a 3/2 datagram high-water slack, encoding `INFO` once per player, a shared buffer across reliable chunks, or a count-then-place second keep walk. The place cliff scored **13 000** and failed 13 500 at 788/906. Far p50 on the dense second was 122 against the burst reserve's 83. Keep the burst reserve. The concat stays. The 14 000 miss allocated 4 MB with gc 0 while interest went 14 → 34 and pack 6 → 16. Do not pre-warm further for that second. Do not widen the generation match unless a ramp shows state/pairs near 1 while `slot_replace` is still 0. Do not replace the SIMD scanner until a full ramp says the cell scan grew back. Do not undo the one-store stripe bands. Do not undo the join slack. Do not switch to the reference every-tick 155 scan or per-id far turn unless `Plan.md` changes.

The two **Shape trace** reads are in. They close the double id-move and the crowded chunk. The spike's id-move is the `FillBands` concat (1585 ms, shared, busiest worker 0.094 of it). The `StateIds` copy is 102 ms. Full `run-ramp.sh fantasy` only if a short cliff's 14 000 passes. Revert if a full ramp's 13 000 fails. A start-at-12 000 cliff is a different hotspot minute than the full ramp.

Stay away from these unless a new ramp contradicts the table above: `sendmmsg` batching, mailbox back-pressure, datagram pooling, `GCHeapCount`, and any change whose main cost is another write per visible id. The 3×3 cell-skip stays on the shelf until a ramp shows cell CPU overtaking held.

## New-chat prompt

```text
Historical v1 prompt — use submissions/fantasy-mmo-pilotMike/PerformancePlan.md instead.
This archive is submissions/fantasy-mmo-pilotMike/docs/PerformancePlan-v1.md.
Plan.md wins on architecture and the wire format.
Logs and the long 2026-12-13 note are in submissions/fantasy-mmo-pilotMike/tmp/perf/ (local only).
Read tick stats with submissions/fantasy-mmo-pilotMike/tools/ticklog.py.
Do not write a new regex for those lines.

Current conclusion: full-ramp score is 13 000. Keep the SIMD scanner
(AVX-512, else AVX2, else SSE, else scalar; this laptop is AVX2). Keep the
once-per-tick STATE encode. Keep the stripe hit record: each keep hit is
stored once, already in near / stamp / middle / edge order, and that order
is the near-then-far STATE list. Pack still copies the 13 bytes. The wire
layout is unchanged. Keep the join slack: visible, scratch, and state-id
buffers hold 1 024 ids of room once the view has at least 256 ids, paid at
most 1 MB of new arrays on a tick whose interest wall is under 28 ms.
Keep the stamp generation: gen and gen+1 isolate the observer, the next
observer takes gen+2, and the stamp array is zeroed only when the generation
would pass int.MaxValue-2. Do not put the per-observer zero or the touched
list back. Keep the quiet edge check: with nobody closing, the edge walk
reads positions only and writes the kept ids in one count update. A distance
past 155 still emits LEAVE. A closing tick still uses LeavesView. Do not put
the session-row check back on that quiet edge. Keep the burst reserve:
after the lists, the same 1 MB budget fills the 2 048-byte reliable bucket
(20 bodies per welcomed session once a port has 256) and then grows the
port's other batches up to the slot high water already paid. A shorter
chunk stays on its own class. The start-at-12 000 cliff scored 13 500,
tie-break 125 078. 12 000 passed at 41/50, 12 500 at 32/42, 13 000 at 20/27,
13 500 at 17/34 (input p95 88, visibility 100%). 14 000 failed at 2001/2001
(input p95 179, visibility 100%, missed 13.21%, chasers 0%). No half-step
was printed. 14 000 did not pass, so the full-ramp score is still 13 000.
Do not full-ramp until a short cliff's 14 000 passes. The steady 1.7e7–1.9e7
band (n=58, late 0, slot_replace 0) was interest 18, pack 6, cell 25,
held 31/102, far 83/124. The join still allocated 301 MB (gc 8, late 35,
then 140) and recovered in 29 seconds, then 118 MB (late 225, peak 427)
and recovered in 33 seconds. 13 000 and 13 500 still passed. The 14 000
climb started settled (interest 15, pack 6, alloc under 1 MB) and the next
second was alloc 4 MB, gc 0, interest 34, pack 16, late 76, and late stuck.
Do not sample the 2001 ms collapse. Do not add another pre-warm for it.

A Running-only shape trace (65816 ms, not a score) already separates the
first busy bucket from that collapse. Settled snapshot 32000–35000,
pairs about 5.1–6.6e6, late 0. Spike snapshot 47388–48704 (bucket 36),
pairs about 1.58e7, late 22→28, interest 24→29. Worker denom settled
4220 ms, spike 6508 ms. BuildNearBanded own 1284→2037 ms (the inlined
AVX2 kernel). MemmoveNative under FillBands 383→1585 ms (the four band
buffers concatenated into the visible list). EmitSnapshotDatagrams own
505→625 ms. Tick-thread wait is the Parallel.For join (143 ms of 155 ms).
GC wait in the spike is about 15 ms. sendmmsg own 1765 ms is concurrent
egress. The stripe then copies that visible id list into StateIds
(InterestView.BuildInterest, the CopyTo after FillBands). The same drill
on both windows: settled 557.1 ms, spike 102.2 ms. The FillBands child
in the spike is 1584.9 ms and was excluded. The second copy shrank. The
concat is the id-move. Do not write the bands straight into the buffer
pack already reads.

Per SnapPack worker in bucket 36, 18 threads, sums 2037.2 and 1585.0.
BuildNearBanded busiest 179.5 / 2037.2 = 0.088. FillBands memmove
busiest 149.7 / 1585.0 = 0.094. The wall is the copy, shared. Do not
repartition the chunk of 64 to chase one stripe. vis_max was not taken.
Do not re-open these two reads. Do not sample sendmmsg, a GC stack, or
the 2001 ms collapse for them.

A start-at-10 000 cliff scored 12 000. 10 000, 10 500, 11 000, 11 500,
and 12 000 passed. 12 000 was bot tick p95/p99 22/30 (input p95 86, visibility
100%). The previous cliff failed 12 000 at 46/165. At pairs 1.22e7–1.32e7
with late p99 ≤ 1 (n=41, slot_replace 0): interest p99 25, pack 6, cell 24,
held 26/93, far 74/157. Held p50 moved 53→26. The wall stayed 25. The 2.02e7
second stayed late 0, interest 16, pack 7, held 27/86.

The full ramp then scored 13 000, tie-break 106 969 bytes/player/s.
11 000 passed at 31/49. 12 000 passed at 28/38. 13 000 passed at 22/36.
14 000 failed at 2001/2001 (input p95 153, visibility 100%, missed 9.22%).
The 13 500 half-step failed at 2001/2001 (missed 7.42%). That half-step is
the unrecovered cliff. Do not full-ramp again until a short cliff's 14 000
passes. At pairs 1.22e7–1.32e7 with late p99 ≤ 1 (n=27, slot_replace 0):
interest p99 19, pack 7, cell 23, held 24/89, far 69/135. On the 14 000
climb the first late line was pairs ~2.01e7, step 22/58, interest 30, pack 16,
held 30/102, far 82/150, late 7. The next was pairs ~2.43e7, step 22/72,
interest 40, pack 24, late 275, and late stuck. slot_replace stayed 0 until
the step fell over. The ratio-1 spike is that failed step. An earlier 317 MB
second around 1.78e7 went late 42 and recovered; 11 000 through 13 000
still passed. That alloc is not the 14 000 miss.

A start-at-12 000 cliff with an INFO-frame cache scored 13 000, tie-break
116 710. 12 000 passed at 41/50, 12 500 at 30/39, 13 000 at 20/27.
13 500 failed at 1155/2001 (missed 14.28%). 14 000 did not run. The cache
is reverted. Settled 1.7e7–1.9e7, late 0 (n=55): interest 20, pack 7,
cell 26, held 30/96, far 80/122. The join's last late-0 second was pairs
1.95e7, pack 10, reliable 135 MB, alloc 197 MB. The next was pairs 2.42e7,
interest 39, pack 23, alloc 300 MB, late 259.

A start-at-12 000 cliff that shared one reliable buffer across chunks
scored 12 500, tie-break 106 887. 12 000 passed at 39/49. 12 500 passed at
30/40. 13 000 failed at 548/621 (input p95 130, visibility 100%). 13 500
and 14 000 did not run. The shared body is reverted. Settled 1.7e7–1.9e7,
late 0 (n=50): interest 16, pack 7, cell 25, held 29/95, far 79/108.
The first fat second was pairs 1.96e7, pack 20, reliable 158 MB, alloc
256 MB, late 3. The next was pairs 2.38e7, interest 33, pack 27, alloc
326 MB, late 314, and late stuck.

An 8-core pin of the current tree scored 11 500, tie-break 101 575.
10 000 passed at 35/43, 10 500 at 26/33, 11 000 at 22/30, 11 500 at 17/24.
12 000 failed at 327/423 (input p95 106, visibility 100%). The earlier
Fantasy pin on this box scored 10 500 and failed 11 000 at 37/170.
Recorded Tidepool on the same pin still passes 12 000 at 46/53. That
cliff stops at 12 000, so the 16-wide full-ramp score stays 13 000.

Do not put the full held walk back on close. Do not put the per-observer
stamp zero back. Do not put the session-row check back on the quiet edge.
Do not partition pack below a port.
Do not retry a per-id distance list, a keep-radius cell shell, another
held-id scan of the middle band, a FarOwed middle bulk repay, a second
far-debt sample inside the near walk, a 3/2 datagram high-water slack,
encoding INFO once per player, a shared buffer across reliable chunks,
or a count-then-place second keep walk. That walk scored 13 000 and
failed 13 500 at 788/906 (missed 0.59%). Far p50 on the dense second
was 122 against the burst reserve's 83. The concat stays.
The 13 500 join still copied ~135 MB of reliable bytes into cold bodies
(alloc 197 MB, then 300 MB). The shared 32 KB slab failed that same
start's 13 000 at 548/621. That drop is a real regression. The 3/2 slot
slack kept its score line and retained slots no batch had packed.
Keep the burst reserve. Its start-at-12 000 cliff is the 13 500 line
above. The 14 000 miss allocated 4 MB. Do not pre-warm further for it.
Do not undo the one-store stripe bands.
Do not undo the join slack. Do not widen the far-generation match unless
state/pairs sits near 1 while slot_replace is still 0. Do not replace the
scanner until a full ramp says the cell scan grew back. Do not switch to
the reference every-tick 155 scan or per-id far turn unless Plan.md changes.
Revert a lever that makes a full ramp's 13 000 fail.
```
