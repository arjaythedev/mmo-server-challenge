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
- Revert a lever that makes the current branch baseline (below) fail. **Current local baseline is 18 000 on the open-pads scoring map** (`terrain.txt`, ADR-017). 14 000 is the historical locked score on the old atrium map; do not use it as the current `terrain.txt` baseline. See **Current branch baseline**.
- Do not re-open closed v1 levers unless a new ramp contradicts them. The closed list is in v1’s “Next phase” / new-chat prompt.
- Timeline profiles show pipe shape. The score is an unprofiled ramp.

## Where we sit

Ubuntu laptop, 16 vCPU. Not an official `c6in.2xlarge` hold. Seed 42, `terrain.txt`, UDP 7000–7015.

### Current branch baseline (2026-12-18, `fantasy-pilotMike` + ADR-017 open-pads map)

The performance history below spans several terrain files. Read the map column before comparing a score:

- **Committed `terrain.txt` today is the experimental open-pads map** (`TerrainMap.CreateOpenPads()`, `free 3` / `hotspot 2`, ADR-017): layer 0 is allowed on every cell (160,000 layer-0 cells, 0 blocked, no crag rim), nine 7x7 layer-1 pads at cell cols/rows 77..83, 197..203, 317..323 (441 cells, the only hotspot-legal cells, world centers 2000/5000/8000, 3,000u spacing), and one 3x3 mask-9 locked-layer patch (9 cells) for `REJECT 17`. `Plan.md` Q6 describes this map.
- **Spawn:** 525-unit spawn reject active over the open floor (`TerrainMap.AllowsSpawn`, 140,875 legal cells). This is the top-leaderboard pattern: open walkable/spawnable world + tiny layer-masked hotspot pads. The old valley (`CreateValley()`, `free 1` / `hotspot 1`) and layered valley (`CreateLayeredValley()`, `free 7` / `hotspot 4`) are fixtures only; layered was scoring briefly before the same-day open-pads swap.
- **The 14 000 / 14 500 scores were measured on the atrium map** (`CreateAtriumDraft`, `free 3` / `hotspot 1`, nine discs). That generator is no longer in `TerrainMap.cs`; it exists only in commit `1402bb7` and the local reference file `tmp/perf/atrium-terrain.txt`. Do not compare current `terrain.txt` directly to that lock.
- **Map comparison that motivated ADR-017:** the historical 14 000 atrium map kept ~100% of the world walkable/spawnable (4.5% layer-0 discs, the rest free layer 1) and shrank the hotspot to nine 3,000u-separated discs. The valley maps kept only 4% of the world walkable and shrank spawn to 0.9%, packing all non-chaser bots into one basin. The top PR maps (DOORBUSTER, Snow Man's Land, Hell Casino, ABYSS) are ~97–100% walkable/spawnable with the hotspot limited to nine tiny 5x5 or 7x7 pads. `CreateOpenPads()` adopts that shape.
- **Ramp results (published ReadyToRun `publish/FantasyPilotMike`, 8-core pin `taskset -c 0-7` / `c8-15 --threads 8`, seed 42, `Features__LogTickTelemetry` unset, Production, `--step 1000 --step-secs 60 --window 45 --half 500`):**
  - `openpads` from `--start 10000 --max 15000`: every step 10 000–15 000 PASS (cap hit; actual cliff not reached). Score **15 000**, tie-break **34 859 B/player/s**, visibility 100% every step, odds PASS. Tick p50/p95/p99 at 15 000: 11/23/30 ms; input p95 82 ms.
  - `openpads14k` from `--start 14000 --max 20000`: 14 000–18 000 PASS, **19 000 FAIL** (tick p50/p95/p99 13/543/626 ms, input p95 112 ms, input p99 170 ms; visibility 100%, chasers 43%), half-step **18 500 FAIL** (11/821/899 ms, input p95 116 ms; visibility 100%). Score **18 000**, tie-break **49 808 B/player/s**, odds PASS. Passing steps 14k–18k visibility 100% and 42–44% chasers in the 200-radius ring; bot PASS includes the chase hold.
  - No standalone `tide-bot --mode check` and no telemetry-on tick stats were recorded for the open-pads map; the ramp conformance rows all passed. Logs are gitignored in `tmp/perf/openpads-*` and `tmp/perf/openpads14k-*`.
- **Historical layers:** the layered A/B from 10 000 scored 13 000 on both old valley and layered valley in a published binary; its 11 500 framework-dependent run at start 1 000 is superseded. Keep the A/B section below as history; its conclusion (layered vs old valley not the cause) is superseded by the open-pads result: the tiny-map crowd shape was the bottleneck, not the spawn reject.

| Run | Map | Score | Notes |
|---|---|---|---|
| Full ramp, 16-wide (v1 era) | density square | **13 000** | First fail 14 000; half 13 500 FAIL |
| 8-core full ramp, telemetry off (`fantasy-pilotmike-cpu8full`, 2026-12-14) | density square | **12 000** | Previous lock. 13 000 FAIL (842/956); half 12 500 FAIL; tie-break 98 817 B/player/s |
| 8-core full ramp, telemetry off, atrium map (`atrium-full`, 2026-12-15) | atrium (historical) | **14 000** | Historical lock. 15 000 FAIL (tick p95/p99 177/203, input p95 101, vis 100%); half 14 500 FAIL (2001/2001). Tie-break 60 926. No tick stats in the server log |
| 8-core short cliff, telemetry on, density `terrain.txt` | density square | **12 000** | Same binary as the atrium row. 13 000 FAIL (tick p95 81, input p95 105); half 12 500 FAIL (tick p95 1 397). Tie-break 109 446 |
| 8-core short cliff, telemetry on, atrium draft | atrium | **16 000** | Not a locked score. 17 000 FAIL (tick p95 2 001, missed 12.77%); half 16 500 FAIL, unrecovered. Tie-break 89 093 |
| 8-core short cliff, telemetry on, ushort id lists (`ushort-cliff`, 2026-12-15) | atrium | **14 500** | Not a locked score. Start 12 000, max 18 000. 12 000–14 000 PASS. 15 000 FAIL (tick p95/p99 158/191, input p95 99, vis 100%). Half 14 500 PASS. Tie-break 72 546 |
| Tidepool on this box (v1) | Tidepool | **16 500** | Laptop relative |
| Official Tidepool (README) | Tidepool | **13 000** | Pre-terrain; remeasured at official runs |
| 8-core full ramp, telemetry off, layered valley (`layered-ramp`, 2026-12-18) | layered valley (`free 7` / `hotspot 4`) | **11 500** | Framework-dependent build, start 1 000. 12 000 FAIL (tick p95/p99 137/226 ms; vis 100%); half 11 500 PASS. Tie-break 69 268 B/player/s |
| A/B old valley control (`ab-old-valley`, 2026-12-18) | old valley (`free 1` / `hotspot 1`) | **13 000** | Published R2R binary, start 10 000. First fail 14 000 (tick p95/p99 1 593/1 642 ms, input p95/p99 128/152 ms, traffic budget); half 13 500 FAIL. Tie-break 100 706 B/player/s |
| A/B layered valley (`ab-layered`, 2026-12-18) | layered valley (`free 7` / `hotspot 4`) | **13 000** | Published R2R binary, start 10 000. First fail 14 000 (tick p95/p99 151/163 ms, input p95 117 ms, traffic budget); half 13 500 FAIL. Tie-break 106 671 B/player/s |
| Open-pads ramp, 10k start (`openpads`, 2026-12-18) | open-pads (`free 3` / `hotspot 2`) | **15 000** | Published R2R binary, start 10 000, max 15 000. All steps 10 000–15 000 PASS (cap hit; cliff not reached); visibility 100% every step; odds PASS. Tie-break 34 859 B/player/s |
| Open-pads ramp, 14k start (`openpads14k`, 2026-12-18) | open-pads (`free 3` / `hotspot 2`) | **18 000** | Current local baseline. Published R2R binary, start 14 000, max 20 000. 14 000–18 000 PASS (tick p50/p95/p99 at 18k 8/19/27 ms, input p95 84 ms, vis 100%). 19 000 FAIL (tick p95/p99 543/626 ms, input p95 112 ms, vis 100%); half 18 500 FAIL (821/899 ms). Tie-break 49 808 B/player/s; odds PASS |

**Official field (AWS 5-minute holds, PR bot comments as of 2026-12-17):** Hell Casino 22 000, DOORBUSTER 20 000 (waiting 22k retest), Ghost Town 19 000, ABYSS 19 000, Snow Man's Land 22 000 (latest head f1d7b3b; earlier 20 500), Openwater 11 000. Top 5 currently starts near **18 000–19 000**, so the local 18 000 open-pads result is now in that band on this laptop (not an official hold). The 18 000 local figure is a ramp score, not a 5-minute hold.

Catching top 5 is no longer limited by map crowd shape only: the remaining lead is **AOI bookkeeping**, **NIC egress**, and the join/cohort path. See the follow-up track below.

## Findings to investigate (not implement yet)

Source: public PRs on `arjaythedev/mmo-server-challenge` (READMEs + official benchmark comments). Canvas note: workspace `canvases/challenge-leaderboard-gap.canvas.tsx`.

### Track A — Crowd shape (terrain + spawn)

**What leaders do.** Multi-atrium / rooftop / desk geography so 40% swarmers do not settle in one 300 u disc. DOORBUSTER / ABYSS: nine atriums on a 3×3 grid spaced 3 000 u, free corridors, Kronecker R₂ spawns outside a ~525 u atrium buffer. Hell Casino: chip-cart desks / boarding parties within ~3 500 u of the cart. Snow Man’s Land: nine rooftops.

**What we do today.** `Plan.md` Q6 is the open-pads map in `terrain.txt` (`CreateOpenPads()`, `free 3` / `hotspot 2`): layer 0 on every cell (160,000 cells, 0 blocked), nine 7x7 layer-1 pads (441 hotspot cells) at 3,000u spacing, one 3x3 mask-9 locked-layer patch, and the 525-unit spawn reject active over open floor (140,875 legal cells). Spawn is uniform over the legal mask. The old valley (`CreateValley()`, `free 1` / `hotspot 1`) and layered valley (`CreateLayeredValley()`, `free 7` / `hotspot 4`) are fixtures only. `CreateDensity` is the old square fixture. The **atrium map** (`free 3` / `hotspot 1`, nine radius-400 discs) is historical: its 14 000 lock is recorded below, and the generator exists only in `1402bb7` / `tmp/perf/atrium-terrain.txt`.

**Top-leaderboard terrain analysis (2026-12-18, from PRs #3 #6 #7 #8 #9).** Counted from each committed `terrain.txt`:
- DOORBUSTER / ABYSS: `free 3` / `hotspot 2`, 96.9% walkable/spawnable layer 0, 0 blocked, 225 hotspot cells (nine 5x5 pads at cols/rows 64..68, 184..188, 304..308, 3,000u spacing), locked layer-3 pavilions (4,900 cells), layer 2/3 rings.
- Snow Man's Land / Hell Casino: `free 3` / `hotspot 2`, 100% layer-0, 0 blocked, 441 hotspot cells (nine 7x7 pads at cols/rows 77..83, 197..203, 317..323, world 2000/5000/8000).
- Ghost Town: `free 1` / `hotspot 1`, 98.4% layer-0 open floor, 0.12% blocked outcrops, 2,352 layer-1 catacombs; spawns uniform across the southern 30% band.
- Common pattern: open walkable/spawnable world (~97–100%) + tiny layer-masked hotspot pads, and spread spawns (Snow: best-of-8 candidates rejecting within 600u of the drop and picking the quietest 300x300 neighborhood; DOORBUSTER: Kronecker R2 low-discrepancy spawns outside a 525u atrium buffer; Hell: spawns moved around the map, compact platforms).
- Our old valley/layered maps did the inverse (4% walkable, 0.9% spawn, single basin) and capped at 13 000. The open-pads map reproduces the top shape and reached 18 000 locally.

**Follow-up — what top performers are ahead on that we could incorporate (investigate before coding):**
1. **AOI / visibility:** top entries describe stateless/zero-set visibility with a short (4–5 tick) position history instead of per-viewer visible lists (Snow Man's Land `vis.rs`; DOORBUSTER 5-tick PositionHistory; Ghost Town shared read-only world snapshots + staggered near/far). This is Track B's territory; our per-session visible lists and `FillBands` are the settled cost. Read their designs, map to our stripe (`(tick & 3) == (playerId & 3)`), check F-SnapshotOmit/F-Leave/F-Info constraints, and prototype only wire-identical cadence.
2. **SIMD distance filter:** DOORBUSTER/ABYSS use AVX-512F / AVX2 kernels with IEEE-754 non-FMA bit-exactness; ours is a SIMD scanner already, but check mask/tail handling and chunk shape for 18k+ pairs.
3. **NIC egress / packet path:** top entries use socket-level UDP GSO (`UDP_SEGMENT`), large `sendmmsg` batches (64–128), dedicated sticky async sender threads, and `TxBlock` pipelines; several also tune `setup.sh` sysctls (preserving AWS ENA multi-queue). Our Track C is still closed pending evidence; the 19k open-pads failure was tick p95/p99 (543/626 ms) — get telemetry-on cliff stats before opening Track C.
4. **Join / cohort path:** top entries describe join-info storms and pre-warmed reliable buffers; we already keep join slack, burst reserve, and no INFO cache. Compare their join handling once we have tick stats for the 19k fail.
5. **Spawn / hotspot hygiene:** check whether our best-of-8 quiet-neighborhood or Kronecker-like spawn (on the open floor outside the 525u pad buffer) adds anything beyond the current uniform legal-mask draw; Q7 stays closed unless an ADR reopens it.
6. **Game-extension bytes:** top entries keep extension state event-only / compact (relative i16, staggered); our boss frame is 11 bytes on the unreliable tail and personal outcomes are rare. Keep that; do not add per-tick game fan-out.

**Pass / fail for graduating this follow-up to code:** one lever per experiment, fixtures green, then one 8-core telemetry-off full ramp on the open-pads `terrain.txt`; revert anything that makes the 18 000 baseline fail.

**Investigate**

1. Model visible pairs / records-per-tick if hotspot-legal cells are nine atriums spaced 3 000 u (same math as `Plan.md` §6, new geometry).
2. Validate CORE terrain rules + chase hold on a draft atrium map **without** changing spawn (Q7 still uniform).
3. Separately, draft an ADR that would reopen Q7 (low-discrepancy or atrium-biased spawn). Do not ship spawn bias until `Plan.md` records the decision.
4. Measure: short 8-core cliff on current binary vs same binary + atrium-only terrain (spawn unchanged). Attribute any score move to density, not code.

**Pass / fail for graduating Track A to code:** atrium terrain alone moves the 8-core full-ramp first-fail by ≥1 000 without breaking conformance or chase hold. Spawn bias needs its own ADR + ramp.

### Track A results (2026-12-14; historical — atrium map no longer scoring)

At the time the map was `TerrainMap.CreateAtriumDraft`, and after the confirm ramp below it was `terrain.txt` until the valley merge (`511683f`) replaced it. `CreateAtriumDraft` is no longer in `TerrainMap.cs`; a reference copy of its output survives at `tmp/perf/atrium-terrain.txt` and in commit `1402bb7`. `CreateDensity` is still the old square fixture. Header `free 3` / `hotspot 1`. Nine layer-0 discs, radius 400, centers at cells 80 / 200 / 320 (3 000 units). Every other cell is free layer 1. The disc rim is a dock (layers 0 and 1). A 3×3 patch in the center disc allows locked layer 2. Counts: 152 827 ocean, 6 372 floor, 792 dock, 9 locked. Blocked 0%. Validator empty. Spawn code was uniform redraw onto layer 0, so new players landed on the discs.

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

The gate passed at the time. First fail moved 13 000 → 15 000, which is 2 000 past the previous lock. `terrain.txt` was that atrium map until the valley merge (`511683f`) replaced it; current scoring `terrain.txt` is the layered valley (`CreateLayeredValley()`, `free 7` / `hotspot 4`), so the 14 000 lock is historical and the layered-valley baseline is now the candidate ramp in the table above. `CreateDensity` stays the square fixture. Q7 stays uniform. ADR-012 is not adopted. The 16 000 short cliff is still not a locked score. This full ramp’s first fail is 15 000, one step earlier than that cliff’s 17 000, which is the different hotspot minute a start-at-1 000 climb has.

### ADR-012 draft — spawn outside the active disc (closed, not adopted)

**Status:** closed in this file. Not recorded in `Plan.md`. Q7 stays uniform. `DrawUniformSpawn` stays the uniform redraw.

**Decision this draft would have recorded:** replace the uniform redraw with a low-discrepancy sequence that rejects spawns inside ~525 units of every atrium center (the leader buffer). Layer 0 would stay the legal spawn set.

**Why it was separate:** uniform redraw on this draft already lands on the nine discs, including the active one. That is not the leader policy. Spawn bias does not split swarmers who have already reached the hotspot. It only moves joins off the settle disc.

**Not this decision:** a second spawn implementation shipped beside the terrain cliff, town NPCs, or treating the ocean as a spawn layer. A fallback that puts the empty mask back on every layer-0 cell is the same disc landing, including the active disc.

### ADR-012 result (2026-12-15)

No spawn change. No ramp. The filter has no legal point on this map, so a telemetry-off climb would not be a measurement of joins leaving the settle disc.

Layer 0 is the nine discs. `CreateAtriumDraft` paints a cell only when its center is within `AtriumRadiusUnits` (400) of a disc center. Dock and the 3×3 locked patch are those same cells. 400 < 525, so every layer-0 cell center is inside the buffer of its own center. The farthest corner of any such cell is 412.7 units from that center (the diagonal past a center sitting on the 400 circle is at most 400 + 12.5√2 ≈ 417.7). Count: 7,173 layer-0 cells (6,372 floor + 792 dock + 9 locked), 0 with a point outside 525 of every atrium center. Centers are (2012.5, 5012.5, 8012.5) on both axes. Ocean is layer 1 and is not a spawn layer. The redraw would exhaust and throw on the first welcome.

DOORBUSTER excludes a 21-cell (525-unit) disc around every hotspot cell and, when that mask is empty, falls back to every layer-0 cell. On this map the mask is empty, and the fallback welcomes onto the discs. That does not move a join off the settle disc.

Do not retry the 525 rejection on this terrain. Joins outside the discs need layer-0 cells outside the buffer. That is a terrain change, and it is not open.

**2026-12-18 update — ADR-016.** `Plan.md` ADR-016 records the layered valley (`free 7` / `hotspot 4`) and the 525-unit spawn reject. It is now fully landed: generator, F-SpawnFloor tests, precomputed legal-spawn mask and 525-unit reject in `DrawUniformSpawn` (F-SpawnReject), candidate artifacts, chase sample, and local ramp gate; scoring `terrain.txt` is the layered valley and the reject is active. The candidate gate ramp scored **11 500** (tie-break 69 268 B/player/s, first fail 12 000 on tick p95/p99 only, half 11 500 PASS, every passing step conformant). `docs/terrain-world-plan.md` carries the geometry and results. Performance sessions now run on the layered valley; the next baseline ramp can start at 10 000 instead of 1 000.

### Ushort visible ids (2026-12-15)

`Visible`, `VisibleScratch`, `StateIds`, `PendingInfoIds`, `PendingLeaveIds`, and the four band buffers store player ids as `ushort`. `HotSoA.PlayerId`, `GridId`, `Stamp`, `DropStamp`, `SlotOf`, and the session cookie stay 32-bit. `EncodeStateRecords` still writes the 13-byte record from the `uint` player id. `LEAVE` zero-extends at `AppendLeave`. A welcome past 65 535 closes that session with no player id. Ids are still not recycled. Join slack is still 1 MB/tick, so the same budget now reserves twice as many ids.

**Cliff (debug, not the locked score).** One publish. `Features__LogTickTelemetry=true`. `taskset -c 0-7` server (`Cpus_allowed_list: 0-7`), `taskset -c 8-15` bot (`--threads 8`), seed 42, powersave, nofile 524 288. `--start 12000 --step 1000 --step-secs 60 --window 45 --half 500 --max 18000`. Logs: `tmp/perf/ushort-cliff-server.txt`, `tmp/perf/ushort-cliff-bot.txt`.

| Players | Result | Tick p50 / p95 / p99 | Input p95 | Visibility | Chasers |
|---|---|---|---:|---|---|
| 12 000 | PASS | 17 / 28 / 33 | 70 | 100% | 28% |
| 13 000 | PASS | 18 / 36 / 45 | 85 | 100% | 49% |
| 14 000 | PASS | 12 / 28 / 38 | 93 | 100% | 51% |
| 15 000 | FAIL | 12 / 158 / 191 | 99 | 100% | 44% |
| 14 500 | PASS | 12 / 28 / 35 | 90 | 100% | 52% |

Score **14 500**, tie-break 72 546 bytes/player/s. The bot named tick p95 and tick p99 on the 15 000 fail. Every passing step is vis 100% and PASS. 12 000 and 14 000 passed, so the lever stays.

`python3 tools/ticklog.py median` on the server log, pairs 1.40e7–1.65e7, late ≤1, slot 0 (n=22): step 23/32, interest p99 21, pack 7, cell 23, held 17/57, far 50/79, mailbox 17, send 24. The all-settled median (late ≤1, slot 0, n=244) sits at pairs 8.71e6, interest p99 20, step 20/33, mailbox 15. The 15 000 miss starts at pairs 1.705e7, step 24/51, interest 27, pack 10, late 22, mailbox 27, send 34, slot 0. Late then runs (85, 125, 149) while mailbox stays under a tick. The half step comes back to late 0. Egress is not this wall. The same pair count was the old telemetry cliff's 17 000 miss. This start-at-12 000 minute reaches it at 15 000 players. Do not replace the telemetry-off 14 000 lock with this cliff.

### Track B — Temporal / zero-set AOI

**What leaders do.** Drop per-viewer hash-set rebuilds. Keep a compact 5-tick position history; survey ~¼ of viewers per tick; nearby ticks only scan the 50 u ring; prove who was already visible without stamping every held id. Hell Casino / DOORBUSTER / ABYSS describe this family. SIMD distance filters are common (we already have a scanner).

**What we do today.** Stripe far, SIMD distance walk, once-per-tick STATE encode, join slack, burst reserve, quiet edge (v1). Per-session visible lists remain. Join INFO storms and `FillBands` concat still show up on shape traces.

**Investigate**

1. Paper: map leader “survey 1/4 + nearby 3/4” onto our stripe (`(tick & 3) == (playerId & 3)`) and list what would break F-SnapshotOmit / keep-155 / LEAVE rules.
2. Count: with telemetry on, how much of interest wall at settled 12 000 is stamp / visible rebuild vs cell scan vs `FillBands` (reuse v1 shape-trace conclusions; do not re-open closed reads).
3. Prototype **only** if paper says wire-identical LEAVE/STATE cadence is possible. Gate: fixture set green, then one 8-core cliff.

**Pass / fail:** a prototype that keeps visibility 100% and improves settled interest p99 at pairs ~1.2e7–1.3e7 without regressing 12 000. The paper below opens that gate for one skip only. That prototype is on `ref/fillbands-stripe-reuse` (`817bc02`) and is not on this branch. A telemetry-on cliff from 12 000 scored 15 000 (16 000 FAIL, half 15 500 FAIL). 12 000–14 000 passed, visibility 100%. Settled interest p99 stayed 18 against the previous atrium cliff's 19. `stripe_reuse` median was 371 in the 1.2e7–1.3e7 band: quiet viewers, not the crowded disc. The interest gate failed. Do not merge that branch. Do not tune the skip again.

### Track B paper (2026-12-15)

No ramp. No prototype. Source was not changed. The Hell Casino / DOORBUSTER / ABYSS survey maps onto the stripe already in `World.Step`. A 5-tick position ring can sit on that stripe as a proof. It is a later lever only when the proof leaves the emitted ticks the same.

**Schedule.** "Survey 1/4 of viewers, nearby ticks scan 50" is `(tick & 3) == (playerId & 3)` with the **viewer** id. That tick is `BuildInterest`: the 9×9 keep walk, far enter, far `STATE`, and `LEAVE` for every previous id the scan missed. The other three ticks are `BuildNearInterest`: the 3×3 window, `STATE` only for `d ≤ 50`. A far id stays in the per-session list with no `STATE` and no `LEAVE`. `FarIntervalTicks` is 4. A compact 5-deep ring is the survey sample plus the three near ticks plus one extra sample. It does not lengthen the survey. A survey every 5th tick misses CORE's far update (at least every 4th tick).

**Proof we already have.** `BandSep` is `(StepUnits + 0.25) × 2 × 3` = 31.5: both players, three hops, f32 slack. Stamp band `d ≤ 81.5` is stamped, because those ids can enter the 3×3. Middle `d ≤ 123.5` is a block copy, with no `LeavesView`. The edge is a position test against 155, and a far repay still appends `STATE` for the ids that stay. Closing ids leave the stamp and middle bands through `DropStamp`. The stripe still writes `gen` on every held id, the scan writes `gen + 1`, and leftovers are `LEAVE`. ADR-009 stands: the stamp is scratch, the per-session list is the set. One shared array cannot hold hysteresis, `INFO`, or `LEAVE`.

**Count, from v1.** The atrium confirm has no tick stats. The telemetry-on atrium cliff does not split stamp, cell, and `FillBands`. The split is the v1 shape trace (Running-only, not a score). Settled window, pairs 5.1e6–6.6e6: `BuildNearBanded` 1284 ms (30.4%), `StateIds` copy 557 ms (13.2%), `FillBands` memmove 383 ms (9.1%), `CollectKeep` 97 ms, named `ScanNear` 26 ms. `BuildNearFull` was 0. Spike, pairs about 1.58e7: `BuildNearBanded` 2037 ms (31.3%), `FillBands` memmove 1585 ms (24.4%), `CollectKeep` 558 ms, `ScanNear` 171 ms, `StateIds` copy 102 ms. Stamp stores are inside those methods, not a symbol of their own. Dropping the per-observer stamp zero left interest p99 at 25 on pairs 1.22e7–1.32e7. The quiet edge then cut held p50 from 53 to 26; the wall stayed 25 on that cliff and was 19 on the full ramp. Burst-reserve settled band, pairs 1.7e7–1.9e7, late 0: interest p99 18, cell p50 25, held 31/102, far 83/124. Far is the stripe. Cell has not overtaken held. In the spike the concat is about 3× the keep scan (1585 vs 558). The crowded copy is `FillBands`. v1 already refused a second keep walk in its place.

**Cadence that stays wire-identical.** A later session may add one global ring, five positions deep, one `(x, y)` pair per player per tick. On a viewer's stripe, when the keep scan queues no `INFO` and no `LEAVE`, nobody is closing, `ForceFullHeldWalk` is clear, and the ring says no current member crossed 81.5 or 123.5 since the last stripe, reuse `Visible` and skip `FillBands`. `STATE` still copies that list. The near prefix stays the near prefix, so the 255 cap still drops far records before near records. Non-stripe ticks still scan 50 and still emit near `STATE` while a batch is held. `snapshot_omit` stays 0. Far `STATE` off the stripe remains the `FarOwed` repay only. Positions in `STATE` stay this tick's SoA. The ring is not a payload.

**F-SnapshotOmit.** These readings fail it:

- Skipping the stripe while a batch is held. `F_SnapshotOmit_HeldStripeStillPacksFarState` requires the far id in `STATE` on that tick, and `snapshot_omit` stays 0. The M6.3 in-flight omit is already closed.
- Rebuilding the visible list from the 50-ring on a non-stripe tick. `F_SnapshotOmit_NonStripeKeepsFarVisible_NoStateNoLeave`, `F_SnapshotOmit_HeldNonStripeKeepsFarVisible_NoStateNoLeave`, and `F_FarSkip` require the far id still listed, with no `STATE` and no `LEAVE`.
- Emitting far `STATE` on a non-stripe tick because the ring says the id was visible. Those tests forbid that record. `NearBand_FarOwedMiddle_RepaysIntoStateIds` and the egress-slot repay are the only off-stripe far `STATE`, and they must not `LEAVE` the id.
- A stale near prefix under the 255 cap. `F_SnapshotOmit_CapDropsFarRecordsBeforeNear` drops far records first. An id that has walked inside 50 and still sits in the edge span is dropped as far. The 81.5 proof is what keeps that prefix true.
- Putting the survey residue on the target id. Far neighbors then get `STATE` on the viewer's non-stripe tick. `F_FarSkip` and the non-stripe omit tests fail. The residue stays the viewer id.

**keep-155.** These readings emit a position past 155, or keep an id the scan would have dropped:

- "Inside 155 at the last survey" treated as still inside. The pair can separate by 31.5 before the next stripe, so a member at 150 can be at 181.5. The next `STATE`, including a `FarOwed` repay of that id, is an illegal record. CORE allows none past 155.
- Using the 5-deep ring as a 4-hop gap with core radius 123.5. Four hops are 42. That core then reaches 165.5. The extra sample is margin on the 3-hop stripe. `FarIntervalTicks` stays 4.
- Accounting for one player's motion. The other endpoint moves. The 0.25 slack stays on top of `StepUnits` 5. Slide and the world clamp only shorten a step.
- Letting the ring survive `TrySetPosition`, a teleport, or `ForceFullHeldWalk`. `F_Leave_BeyondKeepRadius_SameTick` and `F_SnapshotOmit_NonStripeLeave_WhenPastKeep` jump the target to 160 and require `LEAVE` on that tick, with the id absent from `STATE`. The proof holds only for a legal step.
- Entering the 150–155 ring from the ring. The stripe already rejects a new id with `d² > 150²`. Adding everyone inside 155 issues `INFO` for the buffer and changes ADR-009's hysteresis. The enter test stays on the scan.

**LEAVE.** These readings drop or delay a `LEAVE` the fixtures emit on that tick:

- Waiting for the next survey. CORE allows enter and leave to take up to 4 ticks. ADR-009, `F_Leave_BeyondKeepRadius_SameTick`, and `F_SnapshotOmit_NonStripeLeave_WhenPastKeep` emit `LEAVE` on the tick the distance passes 155, including a non-stripe tick, and the id is absent from `STATE`. A delayed `LEAVE` also leaves the id in the list, so a repay writes a position past 155.
- Using the position ring as the close signal. `F_SnapshotOmit_NonStripeLeave_WhenSessionCloses` and F-Bye require `LEAVE` on the close tick for every observer who still lists the id, including observers whose stripe is a later tick. `DropStamp` is that path. The slot is freed only after that snapshot is packed. Delaying the `LEAVE` delays the free. That is a session-table change, and this track does not take it.
- Deleting the per-session list. The scan names who is inside now. It does not name who left, and it does not tell a keep in the 150–155 ring from a new enter. Leader "zero-set" means a viewer does not rebuild a hash set. Stamp generation already stopped zeroing the scratch. The list stays.
- One `LEAVE` frame for every id the proof rejects. F-LeaveSplit cuts the list at 322 ids. A new `LEAVE` still goes through the existing queue.
- `LEAVE` for a far id the stripe only skipped. The next stripe sends `INFO` again. ADR-006 is that failure, and it is the `INFO` storm the join cliffs already pay.

**Gate.** Wire-identical `LEAVE` / `STATE` cadence is possible for the one `FillBands` skip above. It is not possible for a new survey period, a target-id residue, a deleted visible list, a delayed `LEAVE`, or an in-flight stripe skip. The stamp-only reading is already measured: interest p99 stayed put when the zero went away, and the spike's copy is the concat. A later session that prototypes, prototypes that skip and nothing else. Fixtures first (`F-SnapshotOmit`, `F-FarSkip`, `F-Leave`, `F-LeaveSplit`, `F-Info`, the `FarOwed` repay), then one 8-core telemetry-on cliff. Revert the skip if 14 000 fails. This paper does not adopt the lever.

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

**What we do today.** .NET 11, server GC, Akka for sockets/cookies, dedicated tick thread, ReadyToRun publish. The open-pads map reached **18 000** locally (14k-start ramp); the historical atrium lock was 14 000. Top 5 (~19–22k official) may need the AOI/egress tracks more than a language rewrite.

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

1. **Track A confirm (historical, 2026-12-15).** Telemetry-off full ramp on the atrium map scored **14 000** (first fail 15 000, half 14 500 FAIL). That map was replaced by the valley (`511683f`); the score is kept as history only.
2. **Track B paper and the `FillBands` skip.** Done 2026-12-15. The skip was measured on `ref/fillbands-stripe-reuse` and is not on this branch. Interest p99 did not move. Do not retune it.
3. **ADR-012 (atrium) closed.** Closed 2026-12-15. **ADR-016** landed the layered valley, legal-spawn mask + 525-unit reject (`CreateLayeredValley()` remains a fixture). **ADR-017 (2026-12-18)** swapped scoring `terrain.txt` to the open-pads map (`CreateOpenPads()`, `free 3` / `hotspot 2`).
4. **Ushort id lists.** In the tree. Telemetry-on atrium cliff from 12 000 scored **14 500** (15 000 FAIL, half 14 500 PASS). Not a locked score.
5. **A/B old vs layered valley (done 2026-12-18).** Published R2R binary from start 10 000 scored **13 000 on both**; layered map/spawn reject was not the drop. See history below.
6. **Open-pads map (done 2026-12-18).** `openpads` from start 10 000: all steps to 15 000 PASS (cap). `openpads14k` from start 14 000: **18 000 PASS**, **19 000 FAIL** (tick p95/p99 543/626 ms), half 18 500 FAIL. Current local baseline is **18 000**, tie-break 49 808 B/player/s. Logs: `tmp/perf/openpads-*`, `tmp/perf/openpads14k-*`.
7. **Next: locate the 18–19k cliff and close the top-5 gap.** Run one telemetry-on short cliff around the fail (`Features__LogTickTelemetry=true`, debug only, not a score) to read interest/pack/mailbox/late/pairs/bytes_max at 19 000; check whether the 18 500 fail is unrecovered tick stall or traffic budget. Then investigate the top-performer methods in the Track A follow-up list (AOI/zero-set, SIMD, UDP GSO/sendmmsg/TX pipeline, join path) one lever at a time. Do not reopen Track C/D without the cliff evidence.
8. **Story-lane slices:** boss anchors (ADR-015) and client presents (ADR-014) landed 2026-12-20 (see `docs/phase-2.md`). They are documented in `Plan.md`, `ChristmasGame/content.md`, `docs/client.md`, and `docs/terrain-world-plan.md`; the observer-set ramp check remains before freeze.
9. Update this file with numbers. Update `Plan.md` in the same change when Q6/Q7/Q2 decisions move. Official submission / fun-round choice is separate: mid-pack “Most Players” vs polish for “Best MMO.”

### Layered vs old valley A/B result (2026-12-18)

Verification prompt below was run as written: one published ReadyToRun binary, both ramps from `--start 10000 --step 1000 --step-secs 60 --window 45 --half 500 --max 14000`, seed 42, `taskset -c 0-7` server (`publish/FantasyPilotMike`) and `taskset -c 8-15` bot (`--threads 8`), `Features__LogTickTelemetry` unset, Production. HEAD `a428a0c` on `feat/layered-valley` (working tree had only this file modified). Published with `./build.sh` (R2R) at 17:18; `publish/FantasyPilotMike` and `.dll` are fresh. Map A bytes from `4f72f9c:submissions/fantasy-mmo-pilotMike/terrain.txt` (`free 1` / `hotspot 1`, 402 lines) saved to `tmp/perf/old-valley-terrain.txt`; map B is committed `terrain.txt` (`free 7` / `hotspot 4`, same bytes as `ChristmasGame/terrain-candidate.txt`). One ramp at a time; logs `tmp/perf/ab-old-valley-*` and `tmp/perf/ab-layered-*`.

Server startup terrain lines:
- Old valley: `terrain .../tmp/perf/old-valley-terrain.txt free 0x1 hotspot 0x1`
- Layered: `terrain .../submissions/fantasy-mmo-pilotMike/terrain.txt free 0x7 hotspot 0x4`

| Run | Players | Result | Tick p50 / p95 / p99 | Input p95 | Visibility | Chasers |
|---|---:|---|---:|---:|---:|---:|
| A old valley | 10 000 | PASS | 19 / 35 / 43 | 78 | 100.000% | 45% |
| A old valley | 11 000 | PASS | 11 / 27 / 36 | 82 | 100.000% | 46% |
| A old valley | 12 000 | PASS | 9 / 21 / 29 | 85 | 100.000% | 50% |
| A old valley | 13 000 | PASS | 9 / 24 / 44 | 92 | 100.000% | 50% |
| A old valley | 14 000 | FAIL | 681 / 1 593 / 1 642 | 128 | 100.000% | 50% |
| A old valley | 13 500 (half) | FAIL | 9 / 581 / 621 | 114 | 100.000% | 48% |
| B layered | 10 000 | PASS | 19 / 35 / 43 | 78 | 100.000% | 51% |
| B layered | 11 000 | PASS | 11 / 25 / 33 | 81 | 100.000% | 46% |
| B layered | 12 000 | PASS | 9 / 19 / 25 | 86 | 100.000% | 51% |
| B layered | 13 000 | PASS | 9 / 19 / 25 | 93 | 100.000% | 51% |
| B layered | 14 000 | FAIL | 62 / 151 / 163 | 117 | 100.000% | 49% |
| B layered | 13 500 (half) | FAIL | 1 747 / 2 001 / 2 001 | 154 | 100.000% | 49% |

Results:
- **A old valley control:** score **13 000**, tie-break **100 706 B/player/s**. First fail **14 000**: tick p95 1 593 ms, tick p99 1 642 ms, input p95 128 ms, input p99 152 ms, over traffic budget (135 KB and 124 datagrams per player-second). Half-step **13 500 FAIL**: tick p95 581 ms, tick p99 621 ms, input p95 114 ms, over traffic budget (113 KB and 104 datagrams per player-second). Every passing step 10 000–13 000 PASS, visibility 100.000%.
- **B layered valley:** score **13 000**, tie-break **106 671 B/player/s**. First fail **14 000**: tick p95 151 ms, tick p99 163 ms, input p95 117 ms, over traffic budget (130 KB and 123 datagrams per player-second). Half-step **13 500 FAIL**: tick p95 2 001 ms, tick p99 2 001 ms, input p95 154 ms, input p99 185 ms, over traffic budget (145 KB and 133 datagrams per player-second). Every passing step 10 000–13 000 PASS, visibility 100.000%.
- Both runs: `odds over the whole run: PASS` (conformant).

**Verdict:** A and B are close — same score (13 000), same first failing step (14 000), same failing gates (tick p95/p99, input p95, traffic budget), same half-step failure (13 500), and a 6% tie-break difference. Layered valley + 525-unit spawn reject is **not** the cause of the score drop. The earlier 11 500 layered ramp differs by build (published R2R vs framework-dependent `bin/Release` DLL) and hotspot minute (start 10 000 vs 1 000); it is not a map regression. Do not revert the scoring terrain swap. `terrain.txt`, `TerrainMap.cs`, spawn, and rules were not edited; no tmp/perf logs were committed.

## Next-chat prompt — find the 18–19k cliff and study top-performer techniques (2026-12-18)

> **For the next session:** one telemetry-on diagnostic cliff around the 18 000 baseline on the open-pads map, then a paper/measurement pass over the top-leaderboard techniques to incorporate. Do not change terrain, spawn, or the wire in the diagnostic run.

```text
Read submissions/fantasy-mmo-pilotMike/PerformancePlan.md and follow it.
v1 history is submissions/fantasy-mmo-pilotMike/docs/PerformancePlan-v1.md.
Plan.md wins on architecture and the wire format.
Logs are in submissions/fantasy-mmo-pilotMike/tmp/perf/ (local only, gitignored).
Read tick stats with submissions/fantasy-mmo-pilotMike/tools/ticklog.py.
Do not write a new regex for those lines.

Current branch: fantasy-pilotMike (or feat/open-pads-map merged) at the ADR-017 open-pads map.
Scoring terrain.txt is TerrainMap.CreateOpenPads(): free 3 / hotspot 2, layer 0 on
all 160,000 cells, nine 7x7 layer-1 pads (441 hotspot cells) at cell cols/rows
80/200/320 (3,000u spacing), a 3x3 mask-9 locked-layer patch, 0 blocked, and the
525-unit spawn reject active over open floor (140,875 legal cells).
Local baseline (published ReadyToRun binary, 8-core pin, seed 42, telemetry off):
- open-pads from start 10,000: 10,000-15,000 all PASS (capped at 15,000); tie-break 34,859.
- open-pads from start 14,000: 14,000-18,000 PASS, 19,000 FAIL (tick p95/p99
  543/626 ms, input p95 112 ms, vis 100%, chasers 43%), half 18,500 FAIL
  (821/899 ms). Score 18,000, tie-break 49,808 B/player/s, odds PASS.
  Passing steps: tick p50/p95/p99 at 18k = 8/19/27 ms, input p95 84 ms, vis 100%.
No telemetry-on tick stats exist for the open-pads map yet; no standalone
tide-bot --mode check was run (the ramp checks passed).

Goal A (diagnostic cliff, one ramp):
- Confirm no other server/ramp is running and UDP 7000..7015 are free.
- Publish once with ./build.sh (ReadyToRun) from submissions/fantasy-mmo-pilotMike;
  run publish/FantasyPilotMike, not bin/Release/*.dll.
- Run one telemetry-on short cliff: Features__LogTickTelemetry=true, 8-core pin
  (server taskset -c 0-7, bot taskset -c 8-15 --threads 8), seed 42, terrain.txt,
  --start 16000 --step 1000 --step-secs 60 --window 45 --half 500 --max 19000
  (or start 17000 if fast enough). Capture server log with tick stats.
- Read with python3 tools/ticklog.py median and climb. Record at the failing step:
  pairs, step p50/p95/p99, interest p99, pack p99, mailbox p99, send p99,
  late_ms, slot_replace, bytes_max/p99, state_max, dgram_max, dgram_rel, alloc_B,
  gc_pause_ms, eng_n/eng_* vs uneng_* if present.
- Classify: is the 18,500/19,000 fail interest/cell/held/FillBands, pack, join
  reliable storm, tick stall, or worst-observer traffic/datagram budget?
  Write the numbers and diagnosis into PerformancePlan.md. Do not commit telemetry
  on as a score; this is a debug cliff only.

Goal B (paper/investigation, no code):
- Compare the top PR approaches (PRs #3, #6, #7, #8, #9) against our open-pads
  result for: AOI/stateless visibility (Snow Man's Land vis.rs, DOORBUSTER 5-tick
  position history, Ghost Town shared snapshots), SIMD distance kernels, UDP
  GSO/sendmmsg/TxBlock/async sender threads and setup.sh sysctls, join/INFO
  storm handling, and spawn distribution (best-of-8 quiet neighborhood, Kronecker
  R2, 525u buffer).
- For each idea write a short note in PerformancePlan.md: what it is, expected
  effect given our cliff numbers, fixtures/rules it could break (F-SnapshotOmit,
  F-Leave, F-Info, F-Nser, JoinSlack, burst reserve, lanes), and one smallest
  experiment that could test it. Prefer ideas that match the measured bottleneck.
- Recommend one next lever for a telemetry-off telemetry-clean full ramp.

Do NOT in this session:
- Do not edit terrain.txt, TerrainMap.cs, DrawUniformSpawn, HotspotPath, the wire,
  boss anchors, presents, or web/.
- Do not open Track D or a native rewrite. Do not retry closed v1 levers.
- Do not run two ramps at once. Do not change game rules or spawn.
- Do not commit tmp/perf logs.
```