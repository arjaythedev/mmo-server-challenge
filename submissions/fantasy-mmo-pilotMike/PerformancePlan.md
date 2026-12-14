# Performance plan

Active prompt for scale work on this entry. Architecture, the tick, and the wire format stay in `Plan.md`. If this file and `Plan.md` disagree, `Plan.md` wins. Do not start a second design document. Raw ramp logs and the long 2026-12-13 working note live in `tmp/perf/` (gitignored). This file is the copy that travels with the repo.

Paste the block at the bottom into a new chat.

## Rules for a performance session

- One lever per experiment. Re-measure before the next idea.
- One ramp at a time on this 16-vCPU laptop. A second ramp steals the CPU the cliff is measured on.
- No boss bytes, no `GCHeapCount` change, no reliable-lane drops. That window is `docs/phase-2.md`.
- Revert a lever that makes 9 500 fail. The 2026-12-13 distance-bound attempt made 9 000 fail; that bar has moved.
- Timeline profiles show the shape of the pipe. The score is an unprofiled ramp. Profiler overhead moves the cliff earlier.
- Publish with `~/.dotnet` on `PATH` (`global.json` pins .NET 11). `/usr/share/dotnet` on this machine cannot build this project.

## Machine and score

Ubuntu 26.04 laptop, 16 vCPU, 61 GiB. Not an official `c6in.2xlarge` score. Seed 42, `terrain.txt`, UDP 7000–7015.

| Entry | Ramp score | First fail | Half-step |
|---|---|---|---|
| FantasyPilotMike | **9 500** | 10 000 (tick p95/p99 274/643 ms) | 9 500 PASS |
| Tidepool | **16 500** | 17 000 (804/888 ms) | 16 500 PASS |

Tick p95 stays under 30 ms through 9 500, then falls off. FantasyPilotMike is about 58% of Tidepool on this box. Before the far-debt claim fix the score was 9 000, with 10 000 at 1860/1952 ms and a failed 9 500 half-step.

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

Cliff window, when the question is the 9 000 / 9 500 edge rather than the full score:

```text
tide-bot --port 7000 --seed 42 --transport udp --terrain terrain.txt \
  --mode ramp --start 8000 --step 500 --step-secs 60 --window 45 --half 500 --max 10000
```

Start the published binary the same way `run-ramp.sh` does (`env -i`, `HOTSPOT_SEED=42`, `PORT=7000`, `Features__LogTickTelemetry=true`). Rider Timeline, when needed, uses `docs/laptop-ci/run-ramp-profile.sh` with the same seed. Sampling averages the fail window away.

Success for one lever: first fail past 10 000, with tick p95 still in the pre-cliff band at 9 500. Tidepool parity is not the bar. Revert if 9 500 fails.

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

The full ramp score is still the debt-fix ramp (**9 500**, 10 000 at 274/643). This cliff did not move the first fail, so it did not earn a full ramp.

At the 10 000 spike, pairs hit ~13.7e6, step p99 crossed to 66, and late climbed to ~639 before the window slid off. Held p50 stayed ~40. Far p99 and cell p99 rose with the crowd. State/pairs peaked ~0.51, not 1. The miss is that density spike, not a stuck full walk.

## Next phase

10 000 still misses the bot's 100 ms tick gate when the crowd compresses (pairs ~1.3e7). Interest is still the base. The disconnect full-walk is no longer the held tail. Do not put `ForceFullHeldWalk` back on close. Do not retry a per-id distance list, a keep-radius cell shell, an in-place visible list, a departed-id side list, or another held-id scan of the middle band. Do not widen the generation match unless a ramp shows state/pairs near 1 while `slot_replace` is still 0.

One lever, then the short cliff (8 000 / 500 / max 10 000, telemetry on). Full `run-ramp.sh fantasy` only if that cliff moves. Revert if 9 500 fails.

Stay away from these unless a new ramp contradicts the table above: `sendmmsg` batching, mailbox back-pressure, datagram pooling, `GCHeapCount`, and any change whose main cost is another write per visible id. The 3×3 cell-skip stays on the shelf until a ramp shows cell CPU overtaking held.

## New-chat prompt

```text
Read submissions/fantasy-mmo-pilotMike/PerformancePlan.md and follow it.
Plan.md wins on architecture and the wire format.
Logs and the long 2026-12-13 note are in submissions/fantasy-mmo-pilotMike/tmp/perf/ (local only).

Current conclusion: full-ramp score is 9 500. That ramp's first fail is 10 000
(bot tick p95/p99 274/643, visibility 100%) and the 9 500 half-step passes
(tick p95 20). Interest is still the base. The near walk still partitions held
ids on the stripe. A one-tick-late claim of a far stripe clears the debt.
A closing id is dropped from the stamp and middle bands; a disconnect no longer
forces a full held walk. On the short cliff that change cut settled held CPU p99
from 128 to 52 and interest p99 from 24 to 18. 9 500 still passes (tick p95 14).
10 000 still fails when pairs spike to ~1.3e7 (bot tick p50 9, p95/p99 607/670).
Far and the 3×3 rise with that crowd. Held p50 stays ~40. Egress mailbox is not
backed up.

Do not put the full held walk back on close. Do not retry a per-id distance list,
a keep-radius cell shell, or another held-id scan of the middle band. Do not widen
the far-generation match unless state/pairs sits near 1 while slot_replace is still 0.
Revert a lever that makes 9 500 fail.
```
