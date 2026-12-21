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
