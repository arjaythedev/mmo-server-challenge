# Performance plan

Active prompt for scale work on this entry. Architecture, the tick, and the wire format stay in `Plan.md`. If this file and `Plan.md` disagree, `Plan.md` wins. Do not start a second design document.

**v1** (interest / pack / join-slack history) lives in [`docs/PerformancePlan-v1.md`](docs/PerformancePlan-v1.md). Raw ramp logs live in `tmp/perf/` (gitignored).

Paste the block at the bottom into a new chat.

## Rules for a performance session

- Investigate before shipping a lever. This plan’s tracks are **measurement and ADR drafts**, not silent rewrites of spawn, terrain, or egress.
- One lever per experiment once a track graduates to code. Re-measure before the next idea.
- One ramp at a time on this 16-vCPU laptop. Prefer **8-core pin** (`taskset -c 0-7` server, `taskset -c 8-15 --threads 8` bot) when the question is “will this look like the scoring box?”
- Scoring-shaped runs leave `Features__LogTickTelemetry` unset (Production default `false`). Debug cliffs may turn it on.
- No boss bytes, no `GCHeapCount` change, no reliable-lane drops unless `docs/phase-2.md` / `Plan.md` say otherwise.
- Revert a lever that makes the last locked 8-core full-ramp **14 000** fail.
- Do not re-open closed v1 levers unless a new ramp contradicts them. The closed list is in v1’s “Next phase” / new-chat prompt.
- Timeline profiles show pipe shape. The score is an unprofiled ramp.

## Where we sit

Ubuntu laptop, 16 vCPU. Not an official `c6in.2xlarge` hold. Seed 42, `terrain.txt`, UDP 7000–7015.

| Run | Score | Notes |
|---|---|---|
| Full ramp, 16-wide (v1 era) | **13 000** | First fail 14 000; half 13 500 FAIL |
| 8-core full ramp, telemetry off (`fantasy-pilotmike-cpu8full`, 2026-12-14) | **12 000** | Previous lock. 13 000 FAIL (842/956); half 12 500 FAIL; tie-break 98 817 B/player/s |
| 8-core full ramp, telemetry off, atrium map (`atrium-full`, 2026-12-15) | **14 000** | Locked score. 15 000 FAIL (tick p95/p99 177/203, input p95 101, vis 100%); half 14 500 FAIL (2001/2001). Tie-break 60 926. No tick stats in the server log |
| 8-core short cliff, telemetry on, density `terrain.txt` | **12 000** | Same binary as the atrium row. 13 000 FAIL (tick p95 81, input p95 105); half 12 500 FAIL (tick p95 1 397). Tie-break 109 446 |
| 8-core short cliff, telemetry on, atrium draft | **16 000** | Not a locked score. 17 000 FAIL (tick p95 2 001, missed 12.77%); half 16 500 FAIL, unrecovered. Tie-break 89 093 |
| Tidepool on this box (v1) | **16 500** | Laptop relative |
| Official Tidepool (README) | **13 000** | Pre-terrain; remeasured at official runs |

**Official field (AWS 5-minute holds, PR bot comments as of 2026-12-14):** Hell Casino 22 000, DOORBUSTER 20 000, Ghost Town / ABYSS 19 000, Snow Man’s Land 18 000. Top 5 currently starts near **18 000**. Openwater (Tidepool fork) 11 000. The locked 8-core ramp is the atrium full ramp at **14 000**, still mid-pack with Tidepool / Openwater, not top 5. The telemetry-on short cliff that scored 16 000 on this box is not that lock, and it is not an official hold.

Catching top 5 is unlikely from more interest-walk micro-opts of the kind already A/B’d in v1. The field’s lead is mostly **crowd shape**, **AOI bookkeeping**, and **NIC egress**.

## Findings to investigate (not implement yet)

Source: public PRs on `arjaythedev/mmo-server-challenge` (READMEs + official benchmark comments). Canvas note: workspace `canvases/challenge-leaderboard-gap.canvas.tsx`.

### Track A — Crowd shape (terrain + spawn)

**What leaders do.** Multi-atrium / rooftop / desk geography so 40% swarmers do not settle in one 300 u disc. DOORBUSTER / ABYSS: nine atriums on a 3×3 grid spaced 3 000 u, free corridors, Kronecker R₂ spawns outside a ~525 u atrium buffer. Hell Casino: chip-cart desks / boarding parties within ~3 500 u of the cart. Snow Man’s Land: nine rooftops.

**What we do today.** `Plan.md` Q6 is the atrium map in `terrain.txt` (`free 3` / `hotspot 1`, nine radius-400 discs). Q7 stays **uniform spawn**, so a layer-0 redraw still lands on a disc. `CreateDensity` is the old square fixture and is not the committed file. v1 cliffs on that square died on pairs / join. [`docs/terrain-world-plan.md`](docs/terrain-world-plan.md) is still paper for a later map; it does not override Q6.

**Investigate**

1. Model visible pairs / records-per-tick if hotspot-legal cells are nine atriums spaced 3 000 u (same math as `Plan.md` §6, new geometry).
2. Validate CORE terrain rules + chase hold on a draft atrium map **without** changing spawn (Q7 still uniform).
3. Separately, draft an ADR that would reopen Q7 (low-discrepancy or atrium-biased spawn). Do not ship spawn bias until `Plan.md` records the decision.
4. Measure: short 8-core cliff on current binary vs same binary + atrium-only terrain (spawn unchanged). Attribute any score move to density, not code.

**Pass / fail for graduating Track A to code:** atrium terrain alone moves the 8-core full-ramp first-fail by ≥1 000 without breaking conformance or chase hold. Spawn bias needs its own ADR + ramp.

### Track A results (2026-12-14)

The map is `TerrainMap.CreateAtriumDraft`, and after the confirm ramp below it is `terrain.txt`. `CreateDensity` is still the old square. Regenerate a copy with `ATRIUM_OUT=tmp/perf/atrium-terrain.txt` on `AtriumDraft_Validates_WithoutReplacingDensity`. Header `free 3` / `hotspot 1`. Nine layer-0 discs, radius 400, centers at cells 80 / 200 / 320 (3 000 units). Every other cell is free layer 1. The disc rim is a dock (layers 0 and 1). A 3×3 patch in the center disc allows locked layer 2. Counts: 152 827 ocean, 6 372 floor, 792 dock, 9 locked. Blocked 0%. Validator empty. Spawn code is still uniform redraw onto layer 0, so new players land on the discs.

**Pairs model.** Swarmers still settle in one 300-disc. A 3 000 jump is a 30 s walk and the period is 60 s, so a crowd that has arrived moves as one disc. Nine atriums do not split it. Monte Carlo at 12 000 (40/40/20): density square 6.96e6 pairs, atrium steady 5.35e6. Worst-observer records 490 → 466. §6 center records at 4 800 swarmers are already 420, past the ~350-record sketch, so the hot observer stays disc-bound. The cut is the other 60%: on the density map they share the 2 000 square; on the draft, idlers stay home and wanderers use the ocean. Live pairs run higher than this model (density settled 12 000 was 1.44e7). Use the model for shape, the cliff for the score.

**Chase.** 200 bots, 120 s, seed 42, same draft file on server and bot: CONFORMANT. Within 1.5 radii: 79%, then 99%. `REJECT 17` 26/26. Visibility 100%.

**Cliff (debug, not the locked score).** One publish. `Features__LogTickTelemetry=true`. `taskset -c 0-7` server, `taskset -c 8-15` bot, `--threads 8`, seed 42, `--start 10000 --step 1000 --step-secs 60 --window 45 --half 500`.

| Map | Pass | Fail | Half | Settled pipe |
|---|---|---|---|---|
| Density | 10 000–12 000 | 13 000, tick p95 81, input p95 105, vis 100% | 12 500 FAIL, tick p95 1 397 | pairs 1.44e7 (n=48, band 1.35e7–1.55e7, late ≤2): step 26/34, interest 21, pack 7, mailbox 15, send 20 |
| Atrium, one process, max 14 000 | 10 000–14 000 | not reached | — | peak band pairs 1.23e7 (n=36, 1.15e7–1.40e7, late ≤2): step 22/33, interest 19, pack 7, mailbox 16, send 21 |
| Atrium, fresh process from 15 000 | 15 000–16 000 | 17 000, tick p95 2 001, missed 12.77%, chasers in radius 0% | 16 500 FAIL, same collapse | at ~1.50e7 pairs, late 2: step 26/38, interest 22, pack 7, mailbox 15–20, send 22 |

`python3 tools/ticklog.py` on `tmp/perf/cliff-density-server.txt`, `cliff-atrium-server.txt`, and `cliff-atrium-hi-server.txt`. The 17 000 fail starts at pairs 1.69e7 with interest p99 31 and late still 32. Late then runs away. Mailbox reaches ~50 only after the tick is already seconds late. Egress is not this wall. The cliff is still interest at the settled-disc peak. The draft spends part of each period spread out (pairs troughs near 6e6–7e6 on the 14 000 climb), so the same peak arrives at a higher player count.

First-fail on this short shape moved 13 000 → 17 000. That clears the ≥1 000 bar for the shape that was run. That short cliff did not replace the then-locked 12 000, and it did not edit Q6. The two atrium scores are different processes. The confirm is the telemetry-off climb from 1 000 below.

### Track A confirm (2026-12-15)

One telemetry-off full ramp of `tmp/perf/atrium-terrain.txt`. Same published binary as the cliffs above. `taskset -c 0-7` server (`Cpus_allowed_list: 0-7`), `taskset -c 8-15` bot (`--threads 8`, `tide-bot: 8 shards`). Powersave, nofile 524 288, seed 42, start 1 000, step 1 000, 60 s steps, window 45, half 500. `Features__LogTickTelemetry` was unset. Logs: `tmp/perf/atrium-full-server.txt`, `tmp/perf/atrium-full-bot.txt`.

`python3 tools/ticklog.py median` and `climb` on the server log both printed `no tick stats lines`. Telemetry stayed off. There are no interest or mailbox medians for this ramp.

Bot line: `SCORE (highest passing step): 14000 players | tie-break: 60926 bytes/player/s`

| Players | Result | Tick p50 / p95 / p99 | Input p95 | Visibility | Chasers |
|---|---|---|---:|---|---|
| 1 000 | PASS | 2 / 3 / 3 | 45 | 100% | 37% |
| 2 000 | PASS | 4 / 5 / 6 | 50 | 100% | 44% |
| 3 000 | PASS | 5 / 8 / 10 | 53 | 100% | 40% |
| 4 000 | PASS | 8 / 12 / 14 | 56 | 100% | 42% |
| 5 000 | PASS | 10 / 16 / 20 | 59 | 100% | 47% |
| 6 000 | PASS | 13 / 22 / 25 | 63 | 100% | 51% |
| 7 000 | PASS | 16 / 27 / 31 | 69 | 100% | 48% |
| 8 000 | PASS | 17 / 25 / 28 | 72 | 100% | 50% |
| 9 000 | PASS | 17 / 30 / 37 | 78 | 100% | 41% |
| 10 000 | PASS | 16 / 28 / 33 | 78 | 100% | 44% |
| 11 000 | PASS | 15 / 32 / 40 | 83 | 100% | 35% |
| 12 000 | PASS | 13 / 28 / 37 | 86 | 100% | 37% |
| 13 000 | PASS | 12 / 25 / 32 | 86 | 100% | 46% |
| 14 000 | PASS | 13 / 28 / 36 | 87 | 100% | 44% |
| 15 000 | FAIL | 13 / 177 / 203 | 101 | 100% | 50% |
| 14 500 | FAIL | 937 / 2001 / 2001 | 128 | 100% | 50% |

Score **14 000**, tie-break 60 926 bytes/player/s. First fail **15 000** (tick p95/p99 177/203, input p95 101; the bot named those three gates). Half-step **14 500 FAIL** (2001/2001, input p95 128, input p99 151). The half-step is the unrecovered cliff. Every passing step is vis 100% and PASS, which is the chase hold folded into the bot result. 12 000 did not fail.

The gate passes. First fail moved 13 000 → 15 000, which is 2 000 past the previous lock. `terrain.txt` is this map. `CreateDensity` stays the square fixture. `Plan.md` Q6 describes the map. Q7 stays uniform. ADR-012 is not adopted. The 16 000 short cliff is still not the locked score. This full ramp’s first fail is 15 000, one step earlier than that cliff’s 17 000, which is the different hotspot minute a start-at-1 000 climb has.

### ADR-012 draft — spawn outside the active disc (not adopted)

**Status:** draft in this file only. The atrium map is now `terrain.txt`. `Plan.md` Q7 stays uniform. Do not change `DrawUniformSpawn` until `Plan.md` records this draft and that ramp is the only lever.

**Decision this draft would record:** now that the telemetry-off full ramp has locked the atrium map, replace the uniform redraw with a low-discrepancy sequence that rejects spawns inside ~525 units of every atrium center (the leader buffer). Layer 0 would stay the legal spawn set.

**Why it is separate:** uniform redraw on this draft already lands on the nine discs, including the active one. That is not the leader policy. Spawn bias does not split swarmers who have already reached the hotspot. It only moves joins off the settle disc.

**Not this decision:** a second spawn implementation shipped beside the terrain cliff, town NPCs, or treating the ocean as a spawn layer.

### Track B — Temporal / zero-set AOI

**What leaders do.** Drop per-viewer hash-set rebuilds. Keep a compact 5-tick position history; survey ~¼ of viewers per tick; nearby ticks only scan the 50 u ring; prove who was already visible without stamping every held id. Hell Casino / DOORBUSTER / ABYSS describe this family. SIMD distance filters are common (we already have a scanner).

**What we do today.** Stripe far, SIMD distance walk, once-per-tick STATE encode, join slack, burst reserve, quiet edge (v1). Per-session visible lists remain. Join INFO storms and `FillBands` concat still show up on shape traces.

**Investigate**

1. Paper: map leader “survey 1/4 + nearby 3/4” onto our stripe (`(tick & 3) == (playerId & 3)`) and list what would break F-SnapshotOmit / keep-155 / LEAVE rules.
2. Count: with telemetry on, how much of interest wall at settled 12 000 is stamp / visible rebuild vs cell scan vs `FillBands` (reuse v1 shape-trace conclusions; do not re-open closed reads).
3. Prototype **only** if paper says wire-identical LEAVE/STATE cadence is possible. Gate: fixture set green, then one 8-core cliff.

**Pass / fail:** a prototype that keeps visibility 100% and improves settled interest p99 at pairs ~1.2e7–1.3e7 without regressing 12 000.

### Track C — NIC egress (GSO / TX split)

**What leaders do.** `UDP_SEGMENT` GSO (~46 segs), `sendmmsg` batches 64–128, dedicated sender threads or sticky async TxBlocks once online, `setup.sh` that preserves ENA multi-queue (DOORBUSTER’s mq→fq mistake cost ~half bandwidth and a 15 000→12 000 drop). Hell Casino samples ENA `bw_out_allowance_exceeded` / `pps_allowance_exceeded` off the tick path.

**What we do today.** Linux `sendmmsg` from egress actors (`Plan.md` Q2). v1 shelves deeper sendmmsg / mailbox / datagram pooling until an unprofiled ramp shows mailbox p99 past ~50 ms while step is inside budget. No `UDP_SEGMENT`, no dedicated TX thread pool, no ENA counter harness.

**Investigate**

1. Confirm whether .NET / our socket path can set `UDP_SEGMENT` on Linux without kernel bypass (allowed) and what batch shape matches `PortBatch`.
2. On the next telemetry cliff, record mailbox p99, send p99, and (on AWS or a machine with ENA) allowance counters — do not optimize blind.
3. Draft `setup.sh` candidates that only use `sysctl` and do **not** replace root `mq` with a single `fq`. Compare to challenge `ops/tune-linux.sh`.
4. Do not merge GSO until a ramp shows egress is the wall (v1 rule still stands).

**Pass / fail:** evidence that egress is binding on an 8-core scoring-shaped run, plus a minimal GSO or TX-split PoC that does not steal tick cores.

The 2026-12-14 atrium cliff does not meet that bar. On the passing 16 000 seconds, mailbox p99 stayed 15–20 ms and send p99 ~22 ms while step p99 was 38 ms. At the 17 000 collapse, interest p99 was already ~31 ms when late left zero. Mailbox climbed afterward. Leave GSO and `setup.sh` closed.

### Track D — Runtime honesty

**What leaders do.** Rust / C / Valk / Nelua → static native binaries, fat LTO, pinned workers, almost no steady-state alloc.

**What we do today.** .NET 11, server GC, Akka for sockets/cookies, dedicated tick thread, ReadyToRun publish. Mid-pack is achievable (the locked atrium ramp is 14 000). Top 5 may need the crowd/AOI/egress tracks more than a language rewrite.

**Investigate**

1. Keep measuring GC / alloc on scoring-shaped runs (telemetry off for score; on for autopsy).
2. Do **not** start a native rewrite in this plan. Record only if Tracks A–C plateau under ~15 000 on 8-core full ramps.

## Locked from v1 (do not retry)

Unless a new ramp contradicts the evidence in `docs/PerformancePlan-v1.md`:

- Per-id distance lists, keep-radius cell shells, count-then-place second keep walk, INFO-frame cache, shared reliable body across chunks, 3/2 datagram high-water slack, session-row check on quiet edge, per-observer stamp zero, full held walk on close, pack below a port.

Keep: SIMD scanner, once-per-tick STATE encode, stripe hit bands + concat, join slack, stamp generation, quiet edge (positions only), burst reserve.

## How to run

Full scoring-shaped local ramp (telemetry off, 8-core pin):

```bash
# server, from submissions/fantasy-mmo-pilotMike/publish
# TERRAIN points at the committed map. publish/terrain.txt is whatever the last ./build.sh copied.
taskset -c 0-7 env -i HOME="$HOME" USER="$USER" PATH="/usr/local/bin:/usr/bin:/bin" LANG=C.UTF-8 \
  HOTSPOT_SEED=42 PORT=7000 ASPNETCORE_ENVIRONMENT=Production DOTNET_NOLOGO=1 \
  DOTNET_HOSTBUILDER__RELOADCONFIGONCHANGE=false \
  TERRAIN="$PWD/../terrain.txt" \
  ./FantasyPilotMike

# bot (other shell, from the repo root)
taskset -c 8-15 ./target/release/tide-bot --port 7000 --seed 42 --transport udp \
  --terrain submissions/fantasy-mmo-pilotMike/terrain.txt --threads 8 \
  --mode ramp --start 1000 --step 1000 --step-secs 60 --window 45 --half 500
```

Telemetry cliff (debug only): set `Features__LogTickTelemetry=true`, use `docs/laptop-ci/run-ramp.sh fantasy` or a short `--start … --step 500` window. Read tick lines with `python3 tools/ticklog.py`. Do not invent a new regex.

Publish with `~/.dotnet` (or `/usr/share/dotnet` where that host pins SDK 11) first on `PATH` per `global.json`.

## Session order

1. **Track A confirm.** Done 2026-12-15. Telemetry-off full ramp scored **14 000** (first fail 15 000, half 14 500 FAIL). Gate passed. `terrain.txt` and Q6 are the atrium map. Q7 stays uniform. ADR-012 is not adopted.
2. **Track B paper** against fixtures and stripe rules. No ramp in that session. Code only in a later session, and only if the paper says the wire cadence stays the same.
3. **Track C** stays closed. The debug 17 000 fail was interest, then late. This confirm ramp has no tick stats. GSO only if a later telemetry cliff shows mailbox p99 past ~50 ms while step is inside budget.
4. Update this file with numbers. Update `Plan.md` in the same change when Q6/Q7/Q2 decisions move.
5. Official submission / fun-round choice is separate: mid-pack “Most Players” vs polish for “Best MMO.”

## New-chat prompt

```text
Read submissions/fantasy-mmo-pilotMike/PerformancePlan.md and follow it.
v1 history is submissions/fantasy-mmo-pilotMike/docs/PerformancePlan-v1.md.
Plan.md wins on architecture and the wire format.
Logs are in submissions/fantasy-mmo-pilotMike/tmp/perf/ (local only).
Read tick stats with submissions/fantasy-mmo-pilotMike/tools/ticklog.py.
Do not write a new regex for those lines.

Locked score is the telemetry-off 8-core full ramp of the atrium map:
14 000 (tie-break 60 926). 15 000 failed (tick p95/p99 177/203, input p95
101, vis 100%, chasers 50%). Half 14 500 failed (2001/2001, input p95 128).
12 000 passed. The previous lock was 12 000 on the density square
(tie-break 98 817, first fail 13 000). Do not replace this lock with the
telemetry-on short cliff (16 000 on the draft, 12 000 on the square).

terrain.txt is TerrainMap.CreateAtriumDraft. free 3 / hotspot 1, nine
radius-400 discs on a 3 000 grid, layer-1 ocean, dock rim, 3×3 locked
layer 2 in the center disc. CreateDensity is still the old square fixture.
Plan.md Q6 describes this map. Q7 spawn stays uniform. ADR-012 is drafted
in this file and is not adopted. Do not change DrawUniformSpawn.

The confirm ramp left no tick stats. ticklog.py printed "no tick stats
lines". Do not turn Features__LogTickTelemetry on to manufacture medians
for that ramp. Passing steps were vis 100% and PASS. Bot log:
tmp/perf/atrium-full-bot.txt. Server log: tmp/perf/atrium-full-server.txt.
publish/terrain.txt stays stale until the next ./build.sh. A local server
must set TERRAIN to the committed terrain.txt.

Next session: Track B paper only. Map the leader survey onto the stripe
and list what would break F-SnapshotOmit, keep-155, and LEAVE. Write the
paper into this file. Do not run a ramp. Do not prototype. Do not open
Track C or D. Do not adopt ADR-012. Do not retry closed v1 levers.
Keep SIMD scanner, stripe bands, join slack, stamp generation, quiet
edge, burst reserve.
One lever per experiment. Prefer 8-core pin for scoring-shaped runs.
Revert a lever that makes 14 000 fail.
```
