# Visibility findings (packet K0)

Status: measured 2026-12-24 (UTC) on the local box, harness v2. Feeds the K3 design (`PLAN.md` §3.3).

## 1. Measurement: visible-set and near-tier sizes at 15k (old server)

**Why a patched build.** `Features__LogTickTelemetry=true` exists and prints `vis_p50/p95/p99`, `vis_near_p99` and maxima,
but from power-of-two buckets (`ObserverHist.VisUppers`: 8, 16, 32, …), so a "p50" is a bucket ceiling and there is no p90
and no near p50/p90. The packet's fallback was used: a temporary exact counter in a detached scratch worktree of the old
server at the baseline commit `d3a3f3e` (never committed to any branch). The patch is kept for re-measurement as
`ChristmasKrampus/bench/k0-probe.patch` (apply to a scratch checkout of the old server only) and the summarizer as
`ChristmasKrampus/bench/k0-probe-summary.py`.

What the probe records, per viewer per tick, in the existing telemetry-on probe block of `World.Step` (production stripe
path, `AOI_MODE` unset):
- `vis` = `session.Visible.Count`: the viewer's visible set (everyone entered at ≤150 and kept to 155; harness v2 does not set
  `KEEP_RADIUS`, so keep = 155).
- `near` = `session.StateNearCount`: records this tick inside 50 units.
- `block` = number of players in the viewer's 3×3 block of 50-unit cells (the H1 superset).
- `cell` = number of players in the viewer's own cell (how many viewers share one block payload under H1).
- each split into all viewers and "hot" viewers (inside the 200-unit hotspot radius).

**Run.**
```
OUT=/tmp/claude-1000/krampus-runs PUBDIR=publish-probe BINNAME=FantasyPilotMike START=14000 MAX=15000 SEED=111111 BOTSEED=222222 \
  ChristmasKrampus/bench/run-local.sh k0-vis /tmp/claude-1000/s/874170112364/scratchpad/wt-probe/submissions/fantasy-mmo-pilotMike ramp \
  Features__LogTickTelemetry=true KRAMPUS_PROBE_FILE=/tmp/claude-1000/krampus-runs/k0-vis-probe.txt
```
Binary: the scratch worktree published with `build.sh`'s flags into its own `publish-probe/` (the entry's frozen `publish/` was
not touched). Same `terrain.txt` as the main checkout (`cmp` equal). Result: 14,000 PASS, 15,000 PASS (tick jitter p95 20 /
p99 27 ms, vis 100.000%, chasers at the hotspot 44%), score 15,000.
Logs: `/tmp/claude-1000/krampus-runs/k0-vis-bot.txt`, `k0-vis-server.txt`, `k0-vis.json`, `k0-vis-probe.txt`, `k0-vis-meta.txt`.

**15,000-player step** (55 one-second windows, 1,100 ticks, 14,959–15,000 viewers per tick; the window contains a hotspot
jump at about 03:55:33 UTC, after which hot viewers rise from ~890 to ~2,650 per tick). Exact ranks over all viewer-ticks:

| per viewer per tick | samples | p50 | p90 | p99 | max | mean |
|---|---:|---:|---:|---:|---:|---:|
| visible set, all viewers | 16,497,618 | 23 | 1,108 | 1,526 | 1,927 | 274.2 |
| visible set, hot viewers | 1,726,177 | 1,346 | 1,523 | 1,651 | 1,927 | 1,197.9 |
| near (≤50) count, all | 16,497,618 | 3 | 149 | 213 | 363 | 37.1 |
| near (≤50) count, hot | 1,726,177 | 149 | 175 | 230 | 363 | 136.3 |
| 3×3 block count (H1 superset), all | 16,497,618 | 9 | 402 | 499 | 740 | 97.0 |
| 3×3 block count, hot | 1,726,177 | 431 | 484 | 602 | 740 | 386.4 |
| own-cell count, all | 16,497,618 | 2 | 49 | 97 | 164 | 13.8 |
| own-cell count, hot | 1,726,177 | 47 | 61 | 79 | 164 | 44.4 |

Transition detail (per one-second window, all viewers): before the jump vis p99 ≈ 870 and near p99 ≈ 225; during the
transit (03:55:34–03:55:38) vis p99 peaks at 1,762 (max 1,927), near p99 at 323 (max 363), block p99 at 645; after the
crowd settles vis p99 ≈ 1,450–1,600, near p99 ≈ 180–200, block p99 ≈ 470–520.
The two windows after the step ended (03:56:08, bot shutting down) reached vis max 2,574, near max 386, block p99 853;
they are outside the scored step and not in the table, but show where a denser crowd goes.

For comparison, the 14,000 step (cold start, crowd still gathering, 16% chasers at the hotspot): vis p50/p90/p99/max
14/98/478/619, near 2/17/59/92.

**Traffic at 15k (bot side, the scored numbers):** 32,202 bytes and 38.4 datagrams per player per second
(`bytes_in` 21,732,410,256 and `dgrams_in` 25,934,608 over 13,497,380 tick slots = 674,869 player-seconds);
loop_slow 5 of 7,517,510 iterations. Server side: worst single observer about 22–24 KB in one tick (median of the
per-second `bytes_hot_max`), 16–18 datagrams in one tick.

**Old-server CPU at the end of the 15k step** (telemetry-on, summed over interest workers, ms per tick, integer-rounded):
near walk p50 19 / p99 55, far walk p50 36 / p99 53, interest wall p99 15, pack p99 9. Per viewer: about 1.3 µs per near
tick, about 9.6 µs per far-stripe tick.

## 2. What the bot checks (tide-bot, `crates/bot`, read at commit `39fd6b0`)

Paths are relative to the repo root. Read only; nothing in `crates/` was changed.

**Extra records inside 155 are not penalised.** Only three things look at STATE records:
1. Over-sharing (`crates/bot/src/shard.rs:1276-1300`): every 8th received record (`shard.rs:811`) is queued; once both
   histories exist it counts `over_checks` and fails the record only if the observer–target distance at that tick is
   `> 155.5` (`shard.rs:1291`). The step fails if `over_fail / over_checks > 0.0001` (`main.rs:119`, `main.rs:210-213`).
   The same sampled record also checks the position is exact within 0.01 (`shard.rs:1286-1288`).
2. Visibility (`shard.rs:1320-1381`): 24 sampled observers per evaluated tick; candidate pairs are skipped if they were
   farther than 148 at any of the last 5 ticks (`shard.rs:1361`). A pair at ≤49 now must have a record for this tick
   (`shard.rs:1366-1369`); a pair in 49–148 must have one in any of the last 4 ticks (`shard.rs:1371-1374`). Pass needs
   ≥ 99.9 % (`main.rs:118`, `main.rs:198-209`). It only checks for missing records, never for surplus ones.
3. Framing: a STATE's byte length must match `n` (`shard.rs:782-787`); records for unknown ids are skipped
   (`shard.rs:795`); records only count when their tick is the next open tick (`shard.rs:789-792`).

So a record for a player at 50–155 sent every tick (the H1 superset, at most 141 units away) is neither a failure nor
counted anywhere except in traffic. CORE.md's INFO-before-first-position rule is *not* bot-checked
(`docs/CORE.md:166`) but is still a rule (`docs/CORE.md:67`, `docs/PROTOCOL.md:86`): any id that gets a record must have
had INFO first.

**Bytes and datagrams per player per second: the exact rule** (`main.rs:136-137`, `main.rs:249-260`):
```
bpps = bytes_in  / (tick_slots / 20)        // every UDP datagram payload the bots receive (shard.rs:678), per player-second
dpps = dgrams_in / (tick_slots / 20)        // every datagram (shard.rs:679)
over_budget = bpps > 100_000 || dpps > 100
slow = loop_slow / loop_iters               // bot event-loop iterations that took > 10 ms (shard.rs:417)
fail  "over traffic budget"   if over_budget && slow > 0.01
void  "load generator overloaded" if slow > 0.01 && !over_budget
```
It is an average over all players in the step window, not a per-player maximum, and being over budget alone does
**not** fail a step: it fails only when the bot's own loop is also more than 1 % slow (otherwise an overloaded bot voids
the step). `tick_slots` counts the ticks each connected bot should have received. The tie-break is the same `bytes_in`
average over the whole run (`main.rs:612-613`). Separately, any datagram over `DGRAM_MAX` (1,400 B) is a protocol
violation (`shard.rs:655-658`).

## 3. Decision: H1 and H2

### H1 (near tier as a shared 3×3 cell-block payload): **not adopted as the default.** Near tier = exact per-viewer walk.

The density condition holds: a hot viewer shares its cell with a median 47 others (p90 61), so one block payload would
be reused about 45 times. It is legal: block members are at most 141 units away, and the bot never penalises surplus
records inside 155 (§2). It still does not pay, for these measured reasons:

1. **It only touches the cheaper tier.** At 15k the old server spends near p50 19 ms vs far p50 36 ms CPU per tick
   (summed over workers). H1 cannot help the far tier.
2. **The per-viewer work stays O(block) either way.** With the cell-ordered record table (`PLAN.md` §3.2 P2) the 3×3
   block is three contiguous runs (three adjacent cells per row, row-major). The exact walk reads the same three runs of
   X/Y (block mean 97, hot mean 386 candidates) with a vectorisable ≤50 test and copies the hits (near mean 37, hot 136).
   H1 skips only the distance test, but still has to prove INFO-before-first-position for every block member each tick
   (`docs/CORE.md:67`), which is one membership test per block member: the same order of work as the distance test.
3. **It inflates traffic by about 47 %.** STATE records per viewer-tick go from `near + (vis − near)/4` to
   `block + (vis − block)/4`: all viewers 96 → 141 (mean), hot viewers 402 → 589. At 13 B a record that is about
   +11.7 KB per player-second (32.2 → about 44 KB) and roughly 4 → 6 datagrams per tick for a hot viewer. That is under
   the 100 KB / 100 datagram average (§2), so it is not a fail risk at 15k, but egress was the second-largest CPU
   consumer of the old server at the burst (197 % of about 560 %, `PLAN.md` §1) and the traffic is also the tie-break.
   Trading about 1 µs of near CPU per viewer-tick for +45 records per viewer-tick in the kernel send path is a loss on
   the expected numbers.

Recorded for K3: implement the near tier as the exact walk over the three row runs of the cell-ordered table (`PLAN.md`
§3.3, PACKETS K3.1 "otherwise" branch). H1 may be tried later only as a flagged A/B (`validate.sh L3`), not by default.
Re-check this decision if a K3 profile shows the near walk above about 30 % of interest CPU.

### H2 (per-viewer visibility bitset for the far tier): **adopted.**

1. The far tier needs an exact distance test per stripe viewer over the 9×9 window anyway; what H2 changes is the
   enter/leave diff and hysteresis. A bitset gives both exactly (enter at ≤150 if the bit is clear, keep to 155 if set,
   leave otherwise; diff by XOR) and keeps the old server's semantics, which `HistoryAoi` does not (it leaves at 150 with
   no hysteresis and derives membership from a position ring; `docs/history-aoi-plan.md` §Semantics 1–2). Porting
   `HistoryAoi.cs` (887 lines, never wired into the shipping server) is also larger than K3's budget.
2. The same bitset makes the near tier's INFO-before-STATE check one bit test per near hit, every tick, with no
   recent-joins special case.
3. Cost: `cap/64` words per viewer. Visible sets reach 1,927 (2,574 in the post-step window) of 15,000, so a sorted list
   would be 2–4 KB per hot viewer anyway; a bitset at cap 24,000 is 3 KB per viewer (72 MB), at 32,000 it is 4 KB
   (128 MB). Recommend cap 32,000 (env-configurable), well under the 2 GB RSS target, so the slot cap is not hit before
   the server is. The XOR scan is 375–500 words per stripe viewer (about 3,750 stripe viewers per tick at 15k), small
   next to the window scan.
4. Index the bitset by slot, not by protocol id; a slot reused after a leave must be cleared in every viewer that had
   it, which the LEAVE fan-out already visits.

Numbers K3 must beat (same harness, same seed 111111 / 222222, 15k step): near CPU about 1.3 µs per viewer-tick and far
about 9.6 µs per stripe viewer, 32,202 B and 38.4 datagrams per player per second.

## 4. K3 results

Engine: `ChristmasKrampus/Visibility/GridVisibility.cs` (exact walk per §3; H1 not used, H2 bitset used). Merge on top of K2
is `8df75f5`.

**How it works.** Each 50-unit cell row is cut to the circle (radius plus 0.5). The distance test runs 8 candidates at a
time with Vector256, and the hysteresis is enter ≤150 / keep ≤KEEP_RADIUS. Each 13-byte record is copied with two
overlapping 8-byte moves. Block copies of runs were measured and dropped: near and far hits are mixed in the 3×3 block,
so runs there are only 1–2 records long. A summary bitset (one bit per non-zero known word) lets the LEAVE diff visit
only words that hold known players. No allocation. Output is byte-identical to v0.

**Correctness.** `ChristmasKrampusTests/VisibilityPropertyTests.cs` runs 200 random worlds × 24 ticks (873,543
viewer-ticks) against a brute-force reference and v0, plus checks of the rules. All pass. L1 is CONFORMANT at
`KRAMPUS_WORKERS=1` and `=8` (`k3m-n1`, `k3m-n8`).

**Interest CPU per viewer-tick.** BenchmarkDotNet `FantasyPilotMikeBenchmarks/VisibilityBenchmarks.cs`, ShortRun,
single thread, static 15k world: 2,650 players in the hotspot disk, mean visible 199 (hot 1,047), near 27.8 (hot 149.5).
The old server is its `InterestView` on the same positions. Allocated is 0 B everywhere.

| per viewer-tick | K3 | v0 (K1) | old server |
|---|---:|---:|---:|
| near tick, all viewers | 0.22 µs | 0.33 µs | 0.59 µs |
| stripe tick, all viewers | 1.16 µs | 1.65 µs | 1.94 µs |
| near tick, hot viewers | 0.64 µs | 1.41 µs | 1.74 µs |
| stripe tick, hot viewers | 4.17 µs | 6.39 µs | 7.71 µs |

**L2 START=14000** (`k3-L2`, N=8, seeds 898306017/334526947, on `8df75f5`):

| step | result | tick p95 / p99 | input p95 |
|---:|---|---:|---:|
| 14,000 | PASS | 31 / 35 ms | 76 ms |
| 15,000 | PASS | 31 / 38 ms | 78 ms |
| 16,000 | PASS | 26 / 33 ms | 79 ms |

Overall: vis 100%, odds PASS, score 16,000, tie-break 31,292 B/player/s, 0 skipped ticks. Logs:
`/tmp/claude-1000/krampus-runs/k3-L2-{bot,server,meta}.txt`.

**15k hold** (`k3-hold15k`, seeds 111111/222222, `KRAMPUS_STATS=1`, 90 s judged after ramp warmup): PASS.
- Timing: tick jitter p50/p95/p99 8/27/35 ms, input p95 80 ms.
- Visibility: 100% (21,979,781 checks).
- Traffic, from the server tx counter over the last 95 s at 14,998 players: **33,140 B and 52.9 datagrams per player per
  second**. The budget is 100,000 B / 100 datagrams, so both are well inside it.
- CPU: 9.77 µs per player-tick (kernel 6.50).
- Other counters: P2 mean/max 0.215/0.514 ms, p3_slow 1.08, txfail 0, GC 20/8/5 flat, 0 skipped.
- Logs: `/tmp/claude-1000/krampus-runs/k3-hold15k-{bot,server,meta}.txt`.

Against the old server at 15k (§1: 32,202 B and 38.4 datagrams per player per second), Krampus sends about the same bytes
(+3%) but about 38% more datagrams. The record count is the same as v0 and the old rule, so this comes from the send path
(segmenting of the reliable prefix, STATE and TICK_END per train), not from visibility. Left for K4 and not changed here.

**Correction (K4, 2026-12-24):** the 38% figure is wrong. The two numbers were taken at different points in the hotspot
clustering, and the per-player datagram rate rises with elapsed run time. The bot-side counters in the ramp JSON are equal
for both servers at the same step (15000: 52.5 against 51.9; 16000: 48.4 against 46.7 datagrams per player per second).
See `docs/PROGRESS.md`, K4 row.
