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
   `> 155.5` (`shard.rs:1291`). The step fails if `over_fail / over_checks > 0.0001` (`main.rs:119`, `main.rs:207-210`).
   The same sampled record also checks the position is exact within 0.01 (`shard.rs:1286-1288`).
2. Visibility (`shard.rs:1320-1381`): 24 sampled observers per evaluated tick; candidate pairs are skipped if they were
   farther than 148 at any of the last 5 ticks (`shard.rs:1361`). A pair at ≤49 now must have a record for this tick
   (`shard.rs:1366-1369`); a pair in 49–148 must have one in any of the last 4 ticks (`shard.rs:1371-1374`). Pass needs
   ≥ 99.9 % (`main.rs:118`, `main.rs:198-208`). It only checks for missing records, never for surplus ones.
3. Framing: a STATE's byte length must match `n` (`shard.rs:782-787`); records for unknown ids are skipped
   (`shard.rs:795`); records only count when their tick is the next open tick (`shard.rs:790-792`).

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
