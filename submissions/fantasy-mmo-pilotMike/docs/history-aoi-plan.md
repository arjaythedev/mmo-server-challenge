# History AOI: implementation plan

Status: plan only. The prototype is `FantasyPilotMike/Simulation/HistoryAoi.cs` (not wired in), with a differential test (`HistoryAoiTests`) and `--history-probe`. `Plan.md` wins over this file; a decision below that lands must be recorded there (new ADR-019) in the same change.

## Why

At 19k the interest phase is the wall: near ~43 ms CPU/tick and far ~55 ms CPU/tick summed over workers, and the 60 s hotspot transit doubles pairs. The far cost is the per-session visible list: `CollectKeep`, band staging, `FillBands`, the seen-bit clear and the leave walk. The prototype drops the list. On the settled disc it costs 22.4 ms (16k) / 33.7 ms (20k) of single-thread CPU against 43.2 / 58.9 ms for far + near today. That is a settled-disc number with zero enters and leaves. It does not yet say anything about the transit.

## Semantics (decisions to record as ADR-019)

1. **State is derived, not stored.** "Known to viewer v" = within 150 of v at v's last survey tick, read from a ring of per-id positions. Enter = within 150 now and not known. Leave = known and not within 150 now.
2. **Leave at 150, not 155.** A derived set cannot carry hysteresis. CORE only requires: everyone within 150 visible, nobody past 155, enter/leave within 4 ticks. Cost: a player oscillating at 150 produces INFO/LEAVE churn at survey cadence. Measure `info/s` and `leave/s` in the transit before accepting.
3. **LEAVE by distance may lag to the next survey (<= 4 ticks).** Positions are only sent for ids within 150 now, so nothing past 155 is ever sent. The ADR-009 "same tick" rule is stricter than CORE.
4. **Near (<= 50) every tick.** An id inside 50 that is not known can only be a newborn or a teleport: relative motion is 10 u/tick, so at most 30 u in the 3 ticks since the last survey, and anything known started within 150 and stays within 180. Keep a short recent-joins list (ids welcomed in the last 4 ticks). Near ticks check only those ids for an immediate INFO.
5. **Session close.** LEAVE on the close tick for every observer that knew the id. Walk the 11x11 window around the closer and test each observer's last-survey distance from the ring. At about 3 closes/s this is cheap. Keep `DropStamp`'s role, which is to free the slot after the snapshot is packed.
6. **Teleport / `TrySetPosition`.** Bump a per-id generation and write the `Unseen` sentinel into that id's ring slots. Observers then treat it as an enter, and its own survey re-INFOs everyone.
7. **Held batch (`FarOwed`).** A survey whose unreliable batch is replaced is simply re-run next tick. The known set is anchored to `lastSurveyTick`, stored per viewer, so the ring must be deep enough for the gap. Use depth 8 and force a survey no later than 7 ticks after the last one. INFO/LEAVE are reliable and go through the outbox, so they are not lost with a held batch.
8. **255-segment / near-first cap.** Current rule: far records drop before near. Fast path: emit the survey as runs. If `records` exceeds the cap threshold (never hit in the ramps; worst observer ~2,000 records), take a slow path that partitions near first.

## Tests that encode the old contract (will change)

Re-read before coding; each is either kept, rewritten for the new rule, or deleted with a note in `Plan.md`:

- Keep unchanged: F-Hello, F-Bye (LEAVE on close tick), F-Move, F-Resend, F-Window, `F-Info` (no duplicate INFO for an id already known), F-LeaveSplit (cut at 322 ids), NsegCap, WireGolden.
- Rewrite: `F_Leave_BeyondKeepRadius_SameTick` and `F_SnapshotOmit_NonStripeLeave_WhenPastKeep` (leave at next survey, <= 4 ticks, never a record past 155); the 150/155 hysteresis cases in `InterestTests` and `StripeInterestTests`; the FarOwed repay tests (`NearBand_FarOwedMiddle_RepaysIntoStateIds`).
- New: a differential fixture that runs old and new on the same world and checks, per viewer per tick: far STATE ids are within 150, every id within 150 appears at least every 4th tick, near ids appear every tick, no record past 155, INFO exactly once per enter, LEAVE once per exit, and the union is correct after churn and closes.

## Milestones and gates

Each gate can stop the work. Default stays the current path until M5.

**M1: transit-shaped probe (0.5 day).** Extend `HistoryAoiProbe` to move the crowd (chasers walk toward a new hotspot over 600 ticks, 40% swarmers), so enters, leaves and edge cells are non-zero. Report single-thread CPU, enters/s and leaves/s against `--stripe-probe` run on the same movement. **Gate: history total CPU is under 65% of far + near at 20k in the transit, and INFO+LEAVE per player-second is within 2x of today.** If not, stop and keep the notes.

**M2: shadow mode (1 day).** Env `AOI_MODE=stripe|history|shadow`. `shadow` runs both on a live `World` in tests and a short local ramp, and asserts the correctness list above. No behavior change in `stripe`.

**M3: wire into the pack (1 day).** `HistoryAoi` fills the existing `SessionRow` fields (`StateGrid`, `StateCount`, `StateNearCount`, `PendingInfoIds`, `PendingLeaveIds`, `FarOwed`), so `SnapshotPacker` and the wire stay unchanged. Add `lastSurveyTick` per viewer, recent-joins list, per-id generation. `Visible` becomes unused in this mode; fix the three other readers (`World.cs` lines ~253, 764, 898). Run grid-run copies through the existing grid-ordered STATE span path. Parallel loop stays `Parallel.For` over `InterestChunk`.

**M4: conformance and tests (0.5 day).** Update or rewrite the tests above, `dotnet test` green, `tide-bot --mode check` CONFORMANT with `AOI_MODE=history`, input p95 within 5 ms of today.

**M5: ramps (0.5 day).** Telemetry-off 8-core ramps, history vs stripe, interleaved and repeated at least twice because single ramps here vary by 1k. Then one official-shape 300 s hold. **Ship `history` as the default only if it holds at least +1,000 over stripe in both runs and visibility is 100%.** Otherwise leave the flag off.

## Schedule against the freeze (today 2026-12-21; freeze 12-24; deadline 12-26)

| Day | Work |
|---|---|
| 12-21 | ADR-019 draft, M1 probe and gate |
| 12-22 | M2 shadow mode, M3 wiring |
| 12-23 | M4 tests and conformance, first M5 ramp pair |
| 12-24 | Remaining ramps, one hold, decision. Anything not green by noon ships off. |
| 12-25/26 | Conformance recheck on the chosen default, PR update |

## Risks

- **Transit cost.** The edge-cell share grows when the crowd moves. M1 exists to catch this early.
- **Leave churn at 150.** More INFO/LEAVE bytes on the reliable lane near the boundary; budget and `JoinSlack` accounting may need a look.
- **Closed-session and teleport corners** are where a stateless design breaks first. They get their own differential cases before M3.
- **Test churn.** Several tests assert same-tick LEAVE. Changing them is a spec decision, not a mechanical edit.
- **Local to official gap.** Even a clear local win is a local win; an official benchmark run is the only real check.

## Not in scope

Wire format, terrain, spawn, boss and game rules, egress/GSO (separate lane), and the ADR-009 hysteresis if M1 shows the churn is too costly (in that case this design is dropped, not patched).

## M1 result (2026-12-21): gate passed

`dotnet run -c Release --project FantasyPilotMikeBenchmarks -- --history-transit 16000 20000`, pinned to 8 cores, 720 ticks per size in 60-tick windows. Scenario (`HistoryTransitProbe`): 40% chasers start after a 0-100 tick stagger and walk 3,000 units to a pad, then stop; of the rest, half wander and half stand. Both paths see the same moving world: `World.Step` runs the real interest path, then `HistoryAoi` runs on the same grid.

| n | window (ticks) | pairs | current far+near CPU (ms) | history CPU (ms) | ratio |
|---:|---|---:|---:|---:|---:|
| 20,000 | 0-59 (peak) | 17.5M | 66.8 | 40.2 | 0.60 |
| 20,000 | 300-359 (mid transit) | 6.0M | 30.8 | 15.9 | 0.52 |
| 20,000 | 600-659 (arrival) | 7.0M | 35.5 | 18.7 | 0.53 |
| 16,000 | 0-59 (peak) | 11.1M | 50.1 | 29.7 | 0.59 |
| 16,000 | 300-359 (mid transit) | 3.8M | 21.6 | 11.0 | 0.51 |
| 16,000 | 540-599 (arrival) | 3.7M | 28.2 | 11.9 | 0.42 |

Gate: ratio under 0.65 in every window (worst 0.60), and INFO+LEAVE volume within 2x. History enters+leaves per tick vs the current path's INFO+LEAVE (sampled viewers, scaled): 370k vs 347k, 296k vs 288k, 56k vs 51k at 20k; the ratio stays 0.95-1.10 throughout. Leaving at 150 instead of 155 did not add churn in this scenario.

What this does and does not show:

- Absolute saving at the 20k peak is about 27 ms of CPU per tick, roughly 3 ms of wall time on 8 cores. It narrows the interest phase, it does not remove the wall by itself.
- The history number is one thread timed uncontended. The current number is summed across 8 workers inside `Parallel.For`, which carries some contention and cache-sharing cost. That favours history; the true ratio is probably a bit higher than 0.5.
- Walkers move in straight lines and wanderers turn every 10-40 ticks. A player oscillating exactly at the 150 boundary is not modelled, so the churn risk is not closed. Add a boundary-jitter case in M2.
- History here omits closes, teleports, the held-batch re-survey, INFO/LEAVE framing and the cap path. Those add cost.
- The probe's absolute pairs differ from live ramps (no bots' pathing, no churn).

Next: M2 shadow mode, with a boundary-oscillation case added to the differential fixture.

## M2 result (2026-12-21): protocol proven in a client-model shadow test

M2 became a protocol proof instead of an in-server flag. The `AOI_MODE` switch moves to M3, where there is something to switch. `HistoryAoi` now produces real INFO/LEAVE id lists, and `HistoryAoiTests` (12 seeds, 1,100-1,400 players, 80 ticks) runs every viewer against a client-side known set built only from those ids. Asserted every tick: at each survey the client set equals the brute-force set within 150; INFO only for ids the client did not know; LEAVE only for ids it knew; every id within 50 is known every tick; no closed id is ever known after its close tick; record counts match. The world includes random walkers, 40 boundary oscillator pairs (separation 149-151, crossing 150 every 2 ticks), late joiners, 12 closes, 13 teleports and held surveys (gap 5). `dotnet test` is 204/204.

Prototype changes that this needed (and that M3 must carry into `World`):

- **Ring depth 8, last survey stored per viewer.** The reference for enters/leaves is the viewer's actual last survey tick, not "t-4". A held batch then gives a gap of 5-7 and everything stays exact. A gap of 8 or more, or no earlier survey, reads as a newborn viewer and re-tells everything, so a survey must never be delayed past 7 ticks. Only gap 4 uses the cached per-cell old boxes; other gaps test every player in the window.
- **Off-survey enters need a per-viewer `nearJoined` list.** An id inside 50 that the viewer cannot know (newborn, jumper) gets INFO on that tick. Without remembering it, the next survey would INFO it again; with it, the survey treats the id as known, and sends a LEAVE if it ever passes 150. The list is empty for almost every viewer.
- **A close needs a second source of observers.** The window walk finds viewers whose last survey included the closer. Viewers told off-survey are not in any ring, so the server needs a small registry `subject -> viewers told off-survey` (`nearTold` in the test), removed when the viewer's next survey consumes its `nearJoined`. Both sources are required; either alone misses observers (the test found this).
- **Teleports (test seam only; the live game has none).** LEAVE to everyone who knew the subject at its old position (window walk), LEAVE for the jumper's own whole known set (`KnownSet`), then `Invalidate` its history. Simultaneous jumpers and closers have to be derived from histories before any of them is wiped, and a viewer that closes or jumps in the same tick as its subject is outside the other's window. The test encodes the order: derive all, then invalidate.
- **Invalidate** must also force the id's cell to per-player tests, because the cached old box still bounds the old position.

Not yet shown: cost of the exact near-tick known check (it is a ring lookup per near hit; M3 can replace it with the recent-joins list), the 255-record cap path, and wiring into `SessionRow`/`SnapshotPacker`. The transit probe, re-run with the final algorithm (ring 8, last-survey per viewer, surveys during warm-up) at 20k, gives history/current CPU ratios of 0.52-0.59 in every window (peak window 39.6 vs 67.3 ms), and enters+leaves track the current path's INFO+LEAVE (370k vs 347k at the peak, 99k vs 99k at the end).

Next: M3, wiring `HistoryAoi` into `SnapshotAndPack` behind `AOI_MODE`, filling `SessionRow` fields, with per-session `lastSurveyTick`, `nearJoined`, and the `nearTold` registry on `World`.


## M3/M5 result (2026-12-21): not the default

In-server A/B on the loopback ramp, 8-core pin, egress threads on, start 21,000, two rounds each:

| | stripe | history |
|---|---|---|
| highest passing step | 22,000, 22,000 | 22,000, 22,000 |
| interest_ms p99 near the cap | 26.5, 31 | 40, 38 |
| step p95 | 37, 47 | 50, 52 |

Both cap at 22,000 and fail 22,500 and 23,000 with a tick runaway. The probe's 0.5x CPU ratio did not carry into the server:
the per-session survey and the close/teleport bookkeeping cost more than the probe modeled. The gate (+1,000 in both runs) is not met,
so `AOI_MODE=history` stays opt-in. Tests and the protocol proof remain.

## Dedicated tick-team threads (2026-12-21): rejected

Replacing `Parallel.For` in the interest and pack phases with 7 spinning helper threads scored 22,000 in both rounds
against 23,000 for the thread pool (start 22,000, 8-core pin), with worse tails at 23,000. Spinning helpers compete
with the egress and ingress threads for the same 8 cores. The code was not kept.

## Calibrated send-cost proxy and egress threads (2026-12-21)

Loopback has no NIC cost, so `SEND_COST_NS` (diagnostic, default off) burns CPU per datagram sent. The old commit
`822b476` with 2,500 or 5,000 ns passes through 15,000 and collapses at 16,000 with a 1-2 s tick, the shape of the official
ramp (pass 15,000, fail 16,000 at 2001 ms). Current build, same costs:

| egress threads | cost 2,500 | cost 5,000 | cost 0 (start 22,000) |
|---|---|---|---|
| old actors (822b476) | 15,000 | 15,000 | |
| 4 | 15,500 | 15,000 | 22,000-23,000 |
| 6 | | 15,000 | |
| 8 | 19,000 (cap) | 16,000 | 23,000 |

With a per-packet cost the send work is several cores, so the thread count caps egress. Default is now 8.

## Official 14k result, recalibrated proxy, reliable+STATE merge (2026-12-23)

Official run of `b5b9acf`: **14,000** (ramp 14k pass at tick p95 16 ms, 14.5k fail 130 ms, 15k fail 180 ms; hold at 14k passed with p99 99 ms; 41,018 B/player/s). The local proxy at `SEND_COST_NS=2500` had predicted 19k, so it was too cheap.

Recalibration (old behaviour, `MERGE_REL=0`, 8 egress threads, loopback, 8-core pin): 5,000 ns scores 16k; 7,500 ns scores 13.5k; 10,000 ns scores 12.5k. **7,000 ns is the calibrated cost** (14k-14.5k, matching the official 14k). Use it for local A/B runs.

The 18k hold counters showed 16% of datagrams were reliable-only (avg 58 B) while STATE datagrams averaged 1,150 B, so the low 885 B average came from the tiny reliable datagrams, not from under-filled STATE. The last reliable datagram of a tick now also carries the first STATE records that fit (`MERGE_REL=0` disables it).

A/B at 7,000 ns, start 13k, two rounds each (single ramps are noisy):

| Run | merge on | merge off |
|---|---|---|
| 1 | 15,000 | 14,500 |
| 2 | 14,500 | 14,000 |

Merge adds about +500 to +1,000 players. `tide-bot --mode check` is CONFORMANT with the merge on. ENA does UDP segmentation in software, so GSO saves syscalls but not per-packet cost, and the PPS policer counts every datagram: datagram count is the lever.

## Egress nice and ingress threads (2026-12-23, SEND_COST_NS=7000)

`EGRESS_NICE=N` runs each egress thread at nice +N so the simulation wins CPU contention in a surge.

Ramps from 14k (single ramps, two rounds):

| Config | Round 1 | Round 2 |
|---|---|---|
| base (merge on) | 14,500 | 15,000 |
| `EGRESS_NICE=10` | 14,500 | 16,000 |
| `INGRESS_THREADS=1` | 14,500 | 15,000 |
| both | 16,500 | 16,500 |

5-minute holds at 14k (tick p95 / p99, missed ticks):

| Config | Tick p95 / p99 | Missed |
|---|---|---|
| base | 108 / 622 ms | 5.4% |
| `EGRESS_NICE=10` | 29 / 62 ms | 2.3% |
| `INGRESS_THREADS=1` | 62 / 459 ms | 3.6% |
| both | 24 / 54 ms | 1.5% |

Nice is the effective change; one ingress thread alone does nothing. **`EGRESS_NICE` now defaults to 10**; `INGRESS_THREADS` stays 2.

Open problem: every local hold at 7,000 ns fails the "dropped connections" mark (50-80%; the bot drops a bot that receives nothing for 1 s or does not log in within 5 s). The official 14k hold passed, so the local hold at this cost is harsher than the real box, or something in the join phase differs. Tick tails are the comparison that held up; the drop figures are not understood yet. Holds at 15-16k: base 16k collapses (tick 2,001 ms); both 15k fails (p95 62 ms, missed 7.9%).

## Stats line additions (2026-12-23)

Memory at 7,000 ns: the server peaked at 1.9 GB (14k hold) and 3.0 GB (16k collapse); it grows steadily with time and load, with no spike at a collapse. The 5 s stats line now also prints `rss_mb`, `hwm_mb`, `heap_mb`, `mem_avail_mb`, and NIC counters read with the SIOCETHTOOL ioctl (no ethtool binary, no root): `nic_throttled[pps=.. bw_in=.. bw_out=.. conntrack=.. linklocal=..]` (ENA `*_allowance_exceeded` deltas) and `txq_stop` (TX queue stops). A `nic dev=.. driver=.. stats=..` line prints once at start. On the local Wi-Fi NIC there are no allowance counters, so the ENA path is untested until an official run.

## Threading/send rework results (2026-12-23, `perf/rework`)

See `docs/threading-rework-plan.md` for the full A/B. Summary: `TICK_CATCHUP=1` (skip to elapsed
tick beyond one whole interval), contiguous GSO trains per viewer, `JOIN_RESERVE` off by default
(heap down from 1.8-2 GB to < 1.2 GB at 18k; join gen2 pauses 21-30 ms removed from steady
runs), and `EGRESS_THREADS=4` moved the local harness ramps from 16,000 to **18,500** (18.5k pass
p50/p95/p99 5/15/26 ms, input p95 93; 19k fails p95 79 / missed 1.33%). Claiming every signaled
egress port before sending any batch removed far-STATE repayment feedback (18k hold before that fix
failed with 16% missed ticks and 1.4M state datagrams/s; steady 18.5k now runs ~0.85M/s). Full local suite
216/216 and `tide-bot --mode check` CONFORMANT. `AOI_MODE=history` remains opt-in and is the next
compute lever for interest.
