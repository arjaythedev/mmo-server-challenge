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
| Grid-ordered STATE spans + chunk16, telemetry off, open-pads (`ramp-off-gridstate`, 2026-12-20 evening) | open-pads (`free 3` / `hotspot 2`) | **18 000** | Published R2R binary, start 14 000, max 21 000. 14 000–18 000 PASS (18k 10/21/28 ms, input p95 88 ms, vis 100%); 19 000 FAIL (1 285/2 001/2 001 ms, input p95 138 ms); half 18 500 FAIL (1 304/1 380 ms). Tie-break 51 135 B/player/s; odds PASS. No regression at 18k, no tier gain |
| + Linux `recvmmsg(64)` ingress, telemetry off, open-pads (`ramp-off-ingressbatch`, 2026-12-20 evening) | open-pads (`free 3` / `hotspot 2`) | **18 000** | Published R2R binary, start 14 000, max 21 000. 14 000–18 000 PASS (18k 9/21/28 ms, input p95 95 ms, vis 100%); 19 000 FAIL (13/750/832 ms, input p95 122 ms); half 18 500 FAIL (14/1 049/1 138 ms). Tie-break 51 797 B/player/s; odds PASS. Same tier; the 19k miss is less severe but still fails tick p95/p99 |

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

## 2026-12-20 results — open-pads cliff, top-PR study, steady-state near tick

Ran the diagnostic cliffs above on the published ReadyToRun binary (fresh `./build.sh`,
8-core pin: server `taskset -c 0-7`, bot `taskset -c 8-15 --threads 8`, seed 42,
`terrain.txt` open-pads, `Features__LogTickTelemetry=true`, Production). Logs are
gitignored in `tmp/perf/cliff-*`. Telemetry-on is debug only; none of these numbers
replace the telemetry-off **18 000** lock.

### Cliff runs

| Run | Shape | Result |
|---|---|---|
| `cliff-openpads` | start 16 000, max 19 000 | 16k–19k all PASS. 19k: jitter 9/22/50 ms, input p95 94 ms, vis 100%, tie-break 41 367 B/player/s |
| `cliff20-openpads` | start 18 000, max 22 000 | 18k PASS; 19k FAIL (532/600 ms); half 18.5k PASS. **Contaminated:** an unrelated `dotnet test` (testhost on CPU 1, inside the server's 0–7 mask) started at the exact tick the stall began and exited during the half step; the server recovered once it went away. Not used for the diagnosis. |
| `cliff-clean` | start 16 000, max 22 000, quiet host | 16k, 17k, 18k, **19k PASS**; **20k FAIL** (jitter p50/p95/p99 261/468/602 ms, input p95 121 ms, vis 100%); half **19.5k FAIL** (2 001 capped, input p95/p99 207/239 ms, missed ticks 29.47%, chasers 0%). Score 19 000, tie-break 50 789 B/player/s, odds PASS. |

19 000 is borderline on this laptop: it passed two clean telemetry-on cliffs and failed
once under outside CPU load. 20 000 fails on a quiet host.

### `cliff-clean` per-step medians (`ticklog.py`; steady windows after the join/hotspot pulse)

| Players | tick p50/p95/p99 | late p99 | drain p99 | interest p99 | pack p99 | near CPU p50 (cell/held) | far CPU p50 | mailbox p99 | send p99 | pairs | state | state_max | bytes_max / p99 | dgram_max | dgram_rel/s | alloc B/s | gc |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 16 000 | 13/21/24 | 0 | 11 | 6 | 4 | 8 (3/2) | 7 | 15 | 15 | 5.2e5 | 1.85e5 | 349 | 5.2K / 4.1K | 5 | 1.14e5 | 3.5e6 | 0 |
| 17 000 | 21/30/37 | 2 | 11 | 18 | 7 | 29 (10/14) | 34 | 15 | 18 | 6.68e6 | 2.31e6 | 1 610 | 23.4K / 32.8K | 17 | 1.47e5 | 6.4e6 | 0 |
| 18 000 | 25/33/47 | 2 | 13 | 23 | 8 | 39 (13/21) | 50 | 17 | 20 | 1.00e7 | 3.46e6 | 1 900 | 27.4K / 32.8K | 21 | 1.15e5 | 0.8e6 | 0 |
| 19 000 (rows 228–239) | 27/34/44 | 5 | 13 | 21 | 8 | 43 (14/23) | 55 | 16 | 19 | 1.13e7 | 3.88e6 | 1 990 | 28.6K / 32.8K | 22 | 1.16e5 | 0.7e6 | 0 |
| 19 000 (run 1, `cliff-openpads`) | 27/36/51 | 18 | 13 | 27 | 7 | 38 (15/23) | 56 | 17 | 20 | 1.14e7 | 3.96e6 | 1 980 | 28.7K / 32.8K | 22 | 1.29e5 | 0.9e6 | 0 |
| 20 000 fail — pulse rows 240–245 | 28→46 / 70 / 81 | 216→1 341 | 26 | 52 | 17 | 54 (17/29) | 65 | 22–35 | 31–54 | 1.19e7 | 4.61e6 | 2 090 | 30.2K / 32.8K | 25 | 1.89e5 | 1.2e6 | 0 |
| 20 000 fail — late steady rows 290–303 | 46/57/61 | 367 | 27 | 41 | 11 | 68 (21/38) | 76 | 24 | 33 | 1.27e7 | 4.95e6 | 2 160 | 31.0K / 32.8K | 25 | 1.54e5 | 0.7e6 | 0 |
| 19 500 half collapse rows 325–360 | 76/113/135 | up to 20 367 | 52 | 76 | 25 | 140 (47/76) | 144 | 52 | 59 | 1.84e7 | 8.83e6 | 3 570 | 51.9K / 65.5K | 40 | 1.7–3.2e5 | 1.0e6 | 0 |

`slot_replace` stayed 0, `snapshot_omit` 0, `udp_fail` 0, `pauses` 0, `gc_pause_ms` 0,
`gen2` 0 in every steady window. `state/pairs` was 0.34–0.35 at 19k and 0.39–0.40 in
the collapse.

### Diagnosis

**The 20k cliff is a lateness runaway (congestion collapse) set off by the join + 60 s
hotspot-period pulse, not by pack, egress, GC, or the datagram/byte budget.**

1. **Trigger.** Each +1 000 join lands on the 60 s hotspot jump: pairs pulse from
   ~1.13e7 to 1.8–2.1e7 for a few seconds. At 19k the step p50 is 27 ms with ~15–20 ms
   of headroom, so the pulse raises late p99 to ~0.6–1.1 s and the tick drains it back
   to 0 within ~15–20 s (visible in `cliff-clean` rowwise and in `cliff-openpads`).
2. **Runaway at 20k.** There the same pulse pushes the tick over 50 ms and it does not
   recover. Once late, the tick thread never sleeps, egress overlaps the tick
   continuously, and every phase slows ~2x at equal work: serial drain 13→27→52 ms, grid
   0→5.5→7 ms, near CPU 43→68→140 ms/tick, far 55→76→144 ms/tick, interest p99
   21→41→76 ms, pack 8→11→25 ms. Ticks run below 20 Hz, bots miss 29% of their tick
   markers, and the hotspot transit lasts longer in tick time: chasers stay spread
   (pairs 1.8e7, chasers 0%) and visible pairs/state grow to 2.2e7/9.9e6 while late
   p99 reaches 20 s — a positive feedback loop that only breaks when the ramp is
   stopped (the half step was still at step p50 69 ms when killed).
3. **What is not the wall.** Mailbox p99 16 ms and send p99 19 ms at 19k steady
   (24/33 ms at 20k late), well under step p99; `udp_fail` 0; `slot_replace` 0; no GC
   pause or gen2 in any steady second; `snapshot_omit` 0; visibility 100%; worst
   observer 28.6 KB and 22 datagrams/tick, far under the 100 KB cap. Pack stays ≤8 ms
   p99 at 19k. The failing gate is tick timing / input p95.
4. **Where the tick time goes.** Interest dominates: at 19k steady, of a 27 ms p50 step
   interest is p99 21 ms, pack 8 ms, drain 13 ms. Inside interest, near-tick sessions
   (75%, 3×3 walk) cost 43 ms CPU/tick summed over workers (near_held 23, near_cell 14)
   and stripe sessions (25%, 9×9 keep walk) cost 55 ms CPU/tick summed (far p99 94).
   In the pulse, far p99 jumps to 175 and held p99 to 148 — the two biggest movers.
5. **Server shape on the 8 pinned CPUs at 19k.** 58 threads: 16 blocking `ingress-recv`
   threads, 8 `akka.actor.egress` workers, 10 .NET TP workers (8 interest workers),
   1 tick thread, 8 Server GC + 5 BGC. Egress sends ~1.16M datagrams/s (1.04 GB/s of
   STATE datagrams) in ~1 280 `sendmmsg` syscalls/s. Total process CPU ~4.6 cores.

Reproduce:
```bash
# from submissions/fantasy-mmo-pilotMike, after ./build.sh
NAME=cliff-clean START=16000 MAX=22000 tmp/perf/run-cliff-openpads.sh
python3 tools/ticklog.py median tmp/perf/cliff-clean-server.txt
```

### Goal B — top PR techniques vs our cliff numbers (PRs #3, #6, #7, #8, #9)

1. **Stateless / history-backed AOI (Snow Man's Land `vis.rs`, DOORBUSTER `grid.rs`/`game.rs`, Ghost Town shared snapshots, ABYSS stagger).**
   - What: no per-viewer visible hash set. Snow builds per-phase grid buckets each tick (up to 64 players per bucket) with per-cell current/old AABBs, near pass every tick and phased far pass on `tick % 4`; membership "was visible" is proven from positions 4 ticks ago in a 5-tick ring; records are emitted as runs of set bits in grid order, and packing copies contiguous grid-record spans (`grid.recs_bytes`). DOORBUSTER also carries `prev4_aabb` per cell for exact box culling, retired-session bins, and fresh-spawn lists. ABYSS skips stamping on partial turns when no joins happened in 4+ ticks (all viewers were fulled after the join and 10 u/tick keeps near pairs inside).
   - Expected effect here: matches the measured bottleneck (interest = near 43 + far 55 ms CPU/tick at 19k; far p99 175 ms in the pulse). Removes FillBands/CopyTo, per-id gather in pack, and the stamp passes; box culling skips whole sparse cells; grid-order spans cut the dense-hotspot per-hit branch cost.
   - Could break: ADR-009 hysteresis (enter 150 / keep 155 / same-tick LEAVE), F-SnapshotOmit (held stripe still packs far, non-stripe no far STATE/LEAVE), F-FarSkip, F-Leave/F-LeaveSplit, F-Info (no re-INFO for held far ids), `NearBand_FarOwedMiddle_RepaysIntoStateIds` and the 255-cap near-prefix rule. A stateless design must reproduce our 150/155 hysteresis and same-tick closes, which Snow's leave-at-150 does not.
   - Smallest experiment: our own `ABYSS`-style **near-tick steady fast path** — when no join/teleport in four ticks and no drops/far-owed, skip the stamp table (already prototyped this session, see below). A second, larger step is grid-order record spans for the stripe; test with a differential fixture before any ramp.

2. **SIMD distance kernels.**
   - What: DOORBUSTER/ABYSS use AVX-512F masked tails / AVX2 / NEON with IEEE-754 non-FMA math; Hell Casino uses a 32-lane `circle_mask` `movemask` bitmask. We already pick AVX-512→AVX2→SSE→scalar at construction and keep multiply/add separate. This host (Core Ultra 9 386H) has **AVX2 only, no AVX-512**.
   - Expected effect here: our kernel is not the gap on this box; per-hit scalar bookkeeping (`OnHit` Stamp/PendingInfo/band push) and per-id passes are the far cost, not the lane math.
   - Could break: exact ULP edge tests (`DistanceKernelTests`, `F_Window`).
   - Smallest experiment: none now; only widen tails if a profile shows lane time.

3. **UDP GSO / batched TX / async senders / sysctls.**
   - What: DOORBUSTER 358 KiB×12 `TxBlock`s per port, sticky 8 senders over disjoint sockets, socket-level `UDP_SEGMENT=1400` + `sendmmsg(128)`; ABYSS 8 fan-out workers → TxBlocks → 8 senders, 64 KB/snapshot reliable-first drain, GSO 46 segments; Ghost Town direct-to-slice GSO packer with 58-entry/256 KiB flush; Snow `IP_PMTUDISC_DO` + fixed `sk_txhash` + GSO; setup.sh raises rmem/wmem to 128 MiB, backlog 250k, udp_mem, NAPI budget; DOORBUSTER/Hell keep ENA `mq` (do not switch root qdisc to single-queue `fq`). Hell's research found 64-entry batches halved syscalls vs 32, and 96/160 KiB block caps made it worse.
   - Expected effect here: not the initiating gate at steady state (send p99 19 ms, mailbox 16 ms, no drops), but egress + ingress CPU is ~1.5–2 cores of the 8 pinned CPUs and is what overlaps the tick in the runaway (mb/send double to 52–59 ms). Cutting the 1.16M-datagram/s loopback cost (send syscalls + loopback RX on the sender's cores) and the 16-thread blocking-`recvfrom` ingress wakeups (~380k moves/s) buys tick recovery headroom. `setup.sh` socket buffers are a cheap, isolated test; GSO is the bigger lever but belongs behind an unprofiled ramp that still shows overlap.
   - Could break: Plan Q2 wire/lanes (TICK_END must stay last, 255-seg snapshot cap), F-Nser/F-Info/RESULT 2-tick reply, F-Resend 5-tick pacing, burst reserve accounting; GSO must fall back per-socket when refused (`SO_NO_CHECK` test exists in Snow). Our `setup.sh` does not exist yet in the entry folder; the scoring contract runs challenge `ops/tune-linux.sh` and optional `./setup.sh`.
   - Smallest experiment: a `setup.sh` with the leaders' sysctl set (no qdisc change) + one 8-core cliff; separately, batch ingress into one `recvmmsg(64)` loop per port (no wire change) and measure `drain_ms`/context switches.

4. **Join / cohort storm handling.**
   - What: leaders keep joins cheap and staggered (DOORBUSTER staggered reliable HOTSPOT; ABYSS reliable-first drain with 64 KB/snapshot cap and slow-client drop past 512 KB; pre-warmed buffers). We already have join slack (1 MB/tick, paused when interest p99 ≥28 ms), burst reserve, coalesced HOTSPOT bodies, no INFO cache (closed v1).
   - Expected effect here: during the pulse, pack rises 8→17 ms and alloc spikes 12–72 MB/s on join seconds; once `interest_ms ≥ 28` the reserve gate (`JoinSlackMaxInterestMs`) turns off, so buffer growth is paid inside the pack phase while late. The join INFO wave also sets the pulse's pairs.
   - Could break: JoinSlack/burst-reserve accounting (F-Nser, F-Hello single datagram, F-Info), F-Resend pacing, `MaxUnackedReliableBytes` close path.
   - Smallest experiment: enable telemetry only around the join pulse and read `alloc_B` / `pack_ms` / `near_cell` for 5 s after each +1000; try keeping join slack on during the pulse (or budget by pack time) as a one-lever cliff.

5. **Spawn distribution (best-of-8 quiet neighborhood, Kronecker R2, 525u buffer).**
   - What: Snow best-of-8 candidates picking the quietest 300×300 box; DOORBUSTER Kronecker R2 outside a 525u atrium buffer; Hell spawns moved around the map. We already have uniform over the legal-spawn mask with the 525u reject (140,875 legal cells), Q7 closed unless an ADR reopens it.
   - Expected effect here: new spawns are already off the pads; the pulse comes from chasers in transit between hotspot pads, not from spawn clustering. Low expected effect on this cliff.
   - Could break: ADR-016/017, Q6/Q7, F-SpawnReject/F-SpawnFloor/TerrainSpawn tests, chase hold.
   - Smallest experiment: none; not indicated by the cliff.

### Next lever (implemented this session)

Recommended first lever, matching the measured bottleneck (interest phase wall time and
the pulse): **ABYSS-style steady-state fast path for near ticks** — when no session was
welcomed and nobody teleported in the last four ticks, `DropGeneration == 0`, and the
session is not `FarOwed`, the 75% non-stripe near tick skips stamping the held stamp
band, skips the per-hit `Stamp` read/write and `PendingInfo` check in `ScanNear`
(no player found within 50 can be new: in three hops none can come from beyond 150 at
the last stripe), and skips the stamp dedupe in `KeepEdge`. Visible list order, near
`STATE`, INFO/LEAVE cadence, and `Held*` bands are unchanged by proof and by all 176
fixtures (`F-SnapshotOmit`, `F-FarSkip`, `F-Leave`, `F-Info`, `F-Window` green;
`dotnet test` 176/176).

**Lever result (`cliff-steady`, start 16 000 max 21 000, telemetry on, same pin/seed).**

| Players | Baseline jitter p50/p95/p99 | Steady-near jitter p50/p95/p99 | Baseline input p95 | Steady input p95 |
|---|---:|---:|---:|---:|
| 16 000 | 16/32/38 | 12/25/32 | 74 | 67 |
| 17 000 | 17/32/43 | 15/29/39 | 85 | 81 |
| 18 000 | 10/25/42 | 9/22/34 | 91 | 86 |
| 19 000 | 11/36/57 | **10/23/35** | 97 | 92 |
| 20 000 | FAIL 261/468/602 | **FAIL 10/55/75** (only tick p95 55 ms; input 98, p99 75, vis 100%) | 121 | 98 |
| half 19 500 | FAIL 2001 (missed 29.47%) | FAIL 2001 (missed 8.37%, chasers 0%) | 207 | 159 |

Score 19 000, tie-break 50 629 B/player/s, odds PASS. Steady per-step medians with
the lever: 16k step 8/17/22, interest p99 5, pack 3, near CPU 5 (cell 1 / held 1),
far 4, mb 12, send 13; 17k 19/26/31, interest 16, pack 7, near 24 (9/11), far 31;
18k 23/29/33, interest 20, pack 6, near 34 (12/17), far 46; 19k rows 228–239
26/33/42, late 2, drain 9, interest 22, pack 8, near 37 (13/19), far 49, mb 16.5,
send 20, pairs 1.11e7, state 3.83e6. At 20k the pulse raised late to 735 ms (not
1 341 or a runaway) and the tick recovered to 26/34/42, late 1, interest 22 by rows
290–303; 20k only misses the tick p95 < 50 ms gate (55 ms). The half step still
fails during the far-pad hotspot transit (pairs 1.24e7 → 2.21e7 over ~30 s, step p50
26 → 62, late 7 480 ms, chasers 0%), same phase as baseline.

Effect at 19k steady: near CPU 43 → 37 ms/tick (−14%; held 23 → 19, cell 14 → 13),
far 55 → 49 (−11%, partly less contention), interest p99 21 → 22 (noise), 19k bot
jitter p95/p99 36/57 → 23/35. The pulse no longer collapses the server at 20k; the
remaining gap is the far-pad transit phase (~2× steady pairs for ~30 s).

**Second lever — `InterestChunk` 64 → 16 (`SnapshotPacker.InterestChunk`).** The
outer `Parallel.For` runs 8 workers that pull 64-session chunks off one `Interlocked`
cursor; dense stripe sessions cluster the tail of a 64-chunk on one worker. Chunk 16
(1 188 pulls/tick vs 297) passed all 176 fixtures. First attempt (`cliff-chunk16`,
14:30) was **invalid and discarded**: eight stray 100%-CPU bash loops left by a
limited thermal test ran on CPUs 0–7 for the whole run (16k step p50 26 ms at pairs
5e5). The clean rerun `cliff-chunk16b` (start 16 000 max 21 000, telemetry on, same
pin/seed, quiet host) on top of the steady-near path:

| Players | Baseline (`cliff-clean`) | Steady-near + chunk 16 (`cliff-chunk16b`) |
|---|---:|---:|
| 16 000 | PASS 16/32/38 | PASS 15/28/34 |
| 17 000 | PASS 17/32/43 | PASS 15/29/37 |
| 18 000 | PASS 10/25/42 | PASS 9/19/27 |
| 19 000 | PASS 11/36/57 | PASS **8/17/23** |
| 20 000 | FAIL 261/468/602 | PASS **9/19/24** (input p95 92, vis 100%) |
| 21 000 | — | FAIL 2001 (missed 7.47%, chasers 0%) |
| half 20 500 | — | FAIL 2001 (missed 15.69%, chasers 0%) |

Score **20 000**, tie-break **56 489 B/player/s**, odds PASS. Steady medians at 19k
(rows 228–239): step 23/29/31 (was 27/34/44 baseline, 26/33/42 chunk 64), late 0,
drain 7, interest 18, pack 7, near CPU 35 (cell 12 / held 18), far 49, pairs 1.12e7,
state 3.87e6; 20k steady: step 26/32/34, late 1, drain 8, interest 18, pack 7, near 40
(14/21), far 54, pairs 1.25e7, state 4.30e6. The 20k join pulse still happens
(pairs 2.08e7, late 758 ms at rows 241–245) but the server recovers before the bot's
45 s window; 20k passes with p95 19 ms against the 50 ms gate.

**Where the next cliff sits (21k).** The 21k step fails during the far-pad hotspot
transit: after the period jump at row ~302 pairs climb from 1.25e7 to 2.15e7 over
~30 s while chasers cross 3 000 u; tick p50 climbs 26 → 56 ms, late reaches 5.1 s,
step p95/p99 66/75 (true values hidden by the 512-tick percentile once late), missed
ticks 7.47%, chasers 0%. Half 20.5k hits the same transit at pairs 1.92e7 and also
fails. This phase is the wall now, not egress/pack/GC.

**Telemetry-off validation (`ramp-off-openpads`, `--start 14000 --step 1000
--step-secs 60 --window 45 --half 500 --max 21000`, `Features__LogTickTelemetry`
unset, published R2R binary with both levers, 8-core pin, seed 42, quiet host).**
14k–18k PASS (18k jitter 9/21/35 ms, input p95 86, vis 100%), **19k FAIL** (p50/p95/p99
16/1093/1201 ms, input p95 122), half **18.5k FAIL** (46/1218/1305 ms, input p95 123).
Score **18 000**, tie-break 50 625 B/player/s, odds PASS — same score as the baseline.
The 19k step of a 14k-start ramp lands at the same absolute tick (t≈300 s) as the 21k
step of a 16k-start cliff, i.e. the far-pad hotspot transit where pairs reach ~2× steady;
both fail there. The levers do not regress the locked 18 000 (18k still passes with
similar margin), and they clear the join-pulse phase that used to fail at 19k in the
16k-start cliff. 19 000 / 20 000 telemetry-off needs the transit phase handled.

**Recommended next lever: grid-ordered STATE spans / no per-id gather (Snow `vis.rs`
+ DOORBUSTER `grid.rs` family).** It is the one AOI change big enough for the 2× pair
phase: emit stripe records as runs over grid-ordered encoded records (one memcpy per
run into the datagram), drop `FillBands` + `StateIds` copy + per-id record gather,
box-cull cells whose AABB is outside 155, and keep the 150/155 hysteresis + same-tick
LEAVE proofs. Gate: a differential fixture against `InterestView` output on a
randomized moving crowd (same STATE/INFO/LEAVE every tick), the existing
F-SnapshotOmit/F-FarSkip/F-Leave/F-Info/F-Window set, then one 8-core telemetry-on
cliff at 16k→21k and a telemetry-off ramp from 14k. Second candidate if the transit
phase still shows the late-state overlap: transport CPU (ingress `recvmmsg` batching
of the 16 blocking `recvfrom` threads, socket-level `UDP_SEGMENT` once a ramp shows
mailbox/send p99 near 50 ms in the transit, or preserving ENI/loopback core headroom).

## Next-chat prompt — close the far-pad transit phase (21k cliff, 19k telemetry-off) (2026-12-20)

> **For the next session:** keep the two landed levers (steady near tick + `InterestChunk` 16) and attack the far-pad hotspot transit, the phase that now fails at 21k (telemetry on) and 19k (telemetry off). One lever at a time; no terrain, spawn, wire, or rules changes.

```text
Read submissions/fantasy-mmo-pilotMike/PerformancePlan.md and follow it (2026-12-20
sections first). v1 history is docs/PerformancePlan-v1.md. Plan.md wins on
architecture and the wire format.
Logs are in submissions/fantasy-mmo-pilotMike/tmp/perf/ (local only, gitignored).
Read tick stats with submissions/fantasy-mmo-pilotMike/tools/ticklog.py.
Do not write a new regex for those lines.

State: branch perf/runs at the commit after 4eac34b. Two levers are in the tree and
tested (dotnet test 176/176 green):
1. Steady-state near-tick fast path (World._lastJoinTick/_lastJumpTick, InterestView.
   BuildNearInterest(..., steadyWorld), DistanceScanner.ScanNear(..., steady),
   KeepEdge(..., steady)): when no join or teleport in the last 4 ticks,
   DropGeneration == 0, and !session.FarOwed, near ticks skip the held-band stamp
   pass, per-hit Stamp/PendingInfo work, and edge stamp dedupe.
2. InterestChunk 64 -> 16 (SnapshotPacker.InterestChunk).
Scoring terrain.txt is TerrainMap.CreateOpenPads() (ADR-017): free 3 / hotspot 2,
layer 0 on all 160,000 cells, nine 7x7 layer-1 pads (441 hotspot cells) at cols/rows
80/200/320 (3,000u spacing), 3x3 mask-9 locked patch, 0 blocked, 525-unit spawn
reject over open floor (140,875 legal cells).

Results with both levers (published R2R binary from ./build.sh, 8-core pin
server taskset -c 0-7, bot taskset -c 8-15 --threads 8, seed 42):
- Telemetry-on cliff (tmp/perf/run-cliff-openpads.sh, NAME=cliff-chunk16b START=16000
  MAX=21000): 16k-20k PASS (20k jitter 9/19/24 ms, input p95 92, vis 100%), 21k FAIL
  (2001 capped, missed 7.47%, chasers 0%), half 20.5k FAIL. Score 20 000, tie-break
  56 489, odds PASS.
- Telemetry-off ramp (tmp/perf/run-ramp-off.sh, start 14000 max 21000):
  14k-18k PASS (18k 9/21/35, input p95 86), 19k FAIL (16/1093/1201 ms, input p95 122),
  half 18.5k FAIL. Score 18 000, tie-break 50 625, odds PASS (same as before levers;
  no regression, no score gain yet).
- Helper scripts tmp/perf/run-cliff-openpads.sh (env NAME START MAX, telemetry on) and
  tmp/perf/run-ramp-off.sh (telemetry off) are gitignored; recreate them from the
  PerformancePlan "How to run" shape if missing. One ramp at a time; check
  `ss -lunp | grep :70` is free and `ps` shows no FantasyPilotMike / tide-bot /
  dotnet test / burn loops on CPUs 0-7 before starting. A stray load on 0-7
  invalidates a run (see the discarded cliff-chunk16 entry).

The wall now: the 60 s hotspot-period jump at t~302 s. While chasers cross the 3,000u
gap between pads, visible pairs go ~1.25e7 -> ~2.15e7 for ~30 s, tick p50 climbs
26 -> 56 ms, late reaches 5.1 s, every phase slows ~2x (near CPU 40 -> 76, far 54 -> 87,
drain 8 -> 27, interest p99 18 -> 48, pack 7 -> 14), chasers 0%, missed 7.47%. Steady
19k-20k is comfortable (step 23-26 ms p50, late <=2, mailbox 16 ms, send 20 ms,
slot_replace 0, gc 0, worst observer ~30 KB / 23 datagrams). Egress is not the
trigger in steady state; it is transport CPU + AOI under the 2x pair phase.

Goal A (ship the recommended AOI lever, one lever):
- Grid-ordered STATE spans / no per-id gather, Snow vis.rs + DOORBUSTER grid.rs
  family. Keep 150/155 hysteresis, same-tick LEAVE, near-prefix 255-cap rule,
  F-SnapshotOmit/F-FarSkip/F-Leave/F-Info/F-Window semantics. Plan says the wire
  does not change (STATE records stay id/x/y/flags, same near-then-far order rules).
  If the wire would change, stop and write it as paper only.
- Add a differential fixture first: randomized crowd of viewers/targets moving for
  several ticks, compare the per-tick (STATE id order, INFO ids, LEAVE ids, Visible)
  of the new path against the current InterestView on the same world. Keep the
  existing fixtures green.
- Then one 8-core telemetry-on cliff at 16k -> 21k (or 17k start if the earlier
  periods are already settled), read with ticklog.py median and climb. Do not treat
  telemetry-on as a score.
- If it moves the 21k fail, run one telemetry-off ramp from 14k (tmp/perf/run-ramp-off.sh)
  and record the score. Revert nothing that makes 18k fail.

Goal B (only if Goal A does not close the transit or after A is measured):
- Transport CPU for the transit: batch ingress per port (recvmmsg(64) in the
  existing ingress thread instead of per-datagram blocking recvfrom; 16 threads on
  8 pinned CPUs) or socket-level UDP_SEGMENT once the transit telemetry shows
  mailbox/send p99 near 50 ms. Do not open Track C/D without that transit evidence.
- Spawn/hotspot/terrain stay frozen. Do not retry closed v1 levers.

Do NOT in this session:
- Do not edit terrain.txt, TerrainMap.cs, DrawUniformSpawn, HotspotPath, the wire,
  boss anchors, presents, web/, or game rules.
- Do not open Track D or a native rewrite.
- Do not run two ramps at once. Leave no burn loops or background dotnet/test
  processes running on CPUs 0-7.
- Do not commit tmp/perf logs. Update PerformancePlan.md with numbers and the next
  prompt; update Plan.md in the same change if a decision moves.
```
## 2026-12-20 evening results — grid-ordered STATE spans and recvmmsg ingress

All runs below used the published ReadyToRun binary from `./build.sh`, 8-core pin (server
`taskset -c 0-7`, bot `taskset -c 8-15 --threads 8`), seed 42, open-pads `terrain.txt`,
one ramp at a time, quiet host. Logs are gitignored in `tmp/perf/`. Telemetry-on runs are
diagnostic only; the telemetry-off **18 000** lock did not move.

### Goal A — grid-ordered STATE records, no per-id gather

- `SpatialIndex.RebuildGrid` now encodes each welcomed player's 13-byte `STATE` record once
  per tick into `SpatialIndex.Records` in grid-cell order and records the grid position
  (`SpatialIndex.GridPos[slot]`, `HotSoA.GridNarrow[pos]`). Sessions keep `Visible` as player
  ids (for the 150/155 hysteresis, INFO and LEAVE) and add `StateGrid` (grid positions in the
  same near / stamp-band / middle / edge order). `SnapshotPacker` writes each STATE frame
  straight from grid storage into the retained datagram slot (`Wire.WriteDataHeader` +
  `Wire.WriteStateFrame`); pack no longer builds or gathers from an id-indexed
  `_stateRecords` table and no longer stages STATE through `scratch.Unreliable`. After the
  high-bot-count A/B below, the old id-indexed path was removed, so the grid path is the
  only interest/STATE implementation.
- Wire is unchanged: `STATE` records stay `u32 id, f32 x, f32 y, u8 flags`; near-then-far
  order; 150 enter / 155 keep hysteresis; same-tick `LEAVE`; near-prefix 255-cap; `FarOwed`
  repay; F-SnapshotOmit / F-FarSkip / F-Leave / F-Info / F-Window semantics. `Plan.md` §7.2
  was updated to describe grid-ordered records.
- While both paths existed, `GridInterestDifferentialTests.RandomizedCrowd_GridStateMatchesLegacyInterestEveryTick`
  compared them for 90 ticks on a 36+ randomized moving crowd (joins, BYEs, teleports,
  publish/handoff cycles): same `Visible`, band counts, `StateCount`/`StateNearCount`,
  `FarOwed`, STATE id order and 13-byte payload bytes, and wire INFO/LEAVE id order.
  After consolidation the test was replaced by
  `GridInterestStateTests.RandomizedCrowd_StateGridMatchesVisibleOrderAndWireRecords`,
  which checks the same randomized crowd against the grid path's own invariants: STATE ids
  are the grid positions' ids in order, wire record bytes match current x/y/flags, the
  near prefix is the ≤50 ids, stripe STATE equals `Visible` order, and INFO/LEAVE match the
  visible set. Existing fixtures stay green; `dotnet test` is 178/178.
- **High-bot-count A/B (2026-12-20 evening, `FantasyPilotMikeBenchmarks --grid-ab 8000
  12000 16000`, 5 alternating-order rounds × 20 steps, settled disc, `taskset -c 0-7`):**
  both paths emitted the same wire. Two runs:
  - 8 000 bots (pairs 3.19e6, state 1.21e6): step 7.19→6.92 ms (96.3%) and 6.18→5.37
    (86.8%); pack 1.57→1.41 / 1.32→1.04 ms.
  - 12 000 bots (pairs 7.03e6, state 2.62e6): step 11.58→10.50 (90.7%) and 9.93→9.10
    (91.7%); pack 2.88→2.44 / 2.43→2.05 ms.
  - 16 000 bots (pairs 1.26e7, state 4.80e6): step 15.89→14.78 (93.0%) and 15.94→15.06
    (94.5%); interest 9.05→8.88 / 9.23→8.93 ms; pack 3.94→3.35 / 3.98→3.40 ms (~85%);
    near CPU 22.5→19.2 / 22.1→19.9 ms; far CPU roughly equal.
  Grid is faster at high counts (pack ~15% faster, near CPU ~10–15% lower, overall step
  ~5–9% lower at 12k–16k), so the legacy id-indexed path and its `LegacyInterest` seam
  were removed and the one-off A/B probe was deleted with it.
- First rows were discarded: `cliff-gridstate` (15:04, warmup 244 ms) and `cliff-gridstate2`
  (18:30, warmup 144 ms) ran while the laptop was still power-throttled; `cliff-gridstate2`
  showed an 18k failure that did not reproduce. The clean run is `cliff-gridstate3`
  (warmup 81 ms).

**Telemetry-on cliff `cliff-gridstate3` (`START=16000 MAX=21000`).**

| Players | Result | Tick jitter p50/p95/p99 | Input p95 | Visibility | Chasers |
|---|---:|---:|---:|---:|---:|
| 16 000 | PASS | 16/31/37 | 73 | 100% | 17% |
| 17 000 | PASS | 16/32/40 | 83 | 100% | 43% |
| 18 000 | PASS | 9/21/31 | 85 | 100% | 43% |
| 19 000 | PASS | 9/22/31 | 89 | 100% | 44% |
| 20 000 | PASS | 11/26/35 | 96 | 100% | 43% |
| 21 000 | FAIL | 2 001/2 001/2 001 | 164 | 100% | 0% |
| half 20 500 | FAIL | 2 001 capped | 163 | 100% | 0% |

Score **20 000**, tie-break **54 111 B/player/s**, odds PASS. 21k missed 13.17%; half
missed 14.06%. Steady medians (`ticklog.py`, late ≤2, slot 0): 19k step 23/38, drain 7,
interest 23, pack 6, near CPU 35 (cell 13 / held 18), far 52, mailbox 17, send 20,
pairs 1.07e7, state 3.68e6. The 21k transit still runs away (pairs 1.2e7 → 2.3e7, late
reaches several seconds, chasers 0%).

**Telemetry-off ramp `ramp-off-gridstate` (start 14 000, max 21 000).** 14k–18k PASS
(18k 10/21/28 ms, input p95 88 ms, vis 100%); 19k FAIL (p50/p95/p99 1 285/2 001/2 001 ms,
input p95 138 ms, vis 100%); half 18.5k FAIL (24/1 304/1 380 ms, input p95 123 ms).
Score **18 000**, tie-break **51 135 B/player/s**, odds PASS. The 18k lock is kept; the
19k transit fail is unchanged in tier.

### Goal B — Linux `recvmmsg(64)` ingress batching

- `IngressActor` on Linux now runs `ReceiveLoopBatch`: one `PortIo.RecvMmsg`
  (`recvmmsg` up to 64 datagrams per syscall with retained per-port `RecvVectors`) on the
  existing blocking receive thread, then routes the batch in order. A full reliable lane
  still pauses after the current datagram and resumes the rest of the already-received
  batch, so nothing read from the socket is discarded. macOS still uses `recvfrom`.
- `PortIo` P/Invokes (`recvfrom`, `recvmmsg`, `sendto`, `sendmmsg`) converted to
  source-generated `[LibraryImport]` (`partial class`, `unsafe partial` methods), which
  clears SYSLIB1054. Test `PortIo_RecvMmsg_ReceivesBatchWithLengthsAndIds` added;
  `dotnet test` 178/178.
- `cliff-ingressbatch` (16k → 21k, warmup 138 ms) hard-crashed the laptop during the 20k
  step (313 tick rows; 16k–19k PASS). Not used for a verdict.
- `cliff-ingressbatch2` (start 17 000, max 21 000, warmup 99 ms) is the clean rerun:
  17k–20k PASS (20k 10/21/27 ms, input p95 98 ms, vis 100%); 21k FAIL on tick p95/p99
  only (101/152 ms, input p95 111 ms, missed 0%, chasers 43%) — it recovers instead of the
  2 001 ms runaway; half 20.5k FAIL (2 001 capped, missed 4.86%, chasers 0%). Score
  **20 000**, tie-break **56 668 B/player/s**, odds PASS. Steady medians: 19k step 24/33,
  drain 7, interest 20, pack 5, near CPU 36 (cell 14 / held 19), far 58, mailbox 18,
  send 25, pairs 1.14e7; 20k step 25/36, interest 21, pack 6, near CPU 40 (15/21), far 63,
  mailbox 19, send 23, pairs 1.27e7.
- **Telemetry-off ramp `ramp-off-ingressbatch` (start 14 000, max 21 000).** 14k–18k PASS
  (18k 9/21/28 ms, input p95 95 ms, vis 100%); 19k FAIL (13/750/832 ms, input p95 122 ms,
  vis 100%); half 18.5k FAIL (14/1 049/1 138 ms, input p95 130 ms). Score **18 000**,
  tie-break **51 797 B/player/s**, odds PASS. Same tier as baseline; the 19k miss is less
  severe than grid-only (`1 285/2 001`) with a clean p50 (13 ms), but tick p95/p99 still fail.

**Verdict.** Neither lever moves the telemetry-off 19 000 fail, so keep both (18k stayed
green under both). Grid-ordered STATE removed the pack gather but interest remains the wall;
`recvmmsg` made the 21k telemetry-on transit recover instead of collapse and softened the
telemetry-off 19k miss, but the 20.5k half step still collapses during the far-pad transit
(pairs 1.4e7 → 2.5e7, late 5.8 s, chasers 0%, missed 4.86%). The transit phase remains the
target: near/far CPU ~2x, interest p99 20 → 60, pack 6 → 12, drain 8 → 29, and during the
collapse mailbox/send p99 reach 30–56 ms (the transit evidence Track C asked for).

### Stripe bitmap stamp (2026-12-20 night, `44b7d95`)

Replaced the stripe `int[] Stamp` generation array with a per-worker `ulong[] SeenBits`
bitmap in `BuildInterest` / `CollectKeep`: old visible ids are OR-marked, hits test and
clear their bit, and the leave pass clears leftovers, so every bit is zeroed per observer
with no generation wrap. Near-tick banded walks still use `scratch.Stamp`. 150/155
hysteresis, same-tick `LEAVE`, near prefix, `FarOwed`, INFO/LEAVE order, and wire bytes
are unchanged; `dotnet test` 178/178.

Disc bench (settled disc, 40 steps, `taskset -c 0-7`): 20k bots step p50 20.62 → 19.47 ms,
far CPU 69.7 → 63.0 ms, interest 12.68 → 11.75 ms; 16k 14.58 → 14.05 ms. Instrumented
probe showed the 9×9 `CollectKeep` walk is ~80% of stripe CPU (far 44 ms at 16k, 67 ms at
20k; mark/leave/fill 3–5 ms each).

Telemetry-on cliff `cliff-seenbits` (battery, `AC online=0`, warmup 218 ms; not trusted)
and its on-AC rerun **`cliff-seenbits2`** (`START=18000 MAX=21000`, published R2R binary,
seed 42, 8-core pin, warmup 202 ms): 18k PASS 16/29/36 (input 89), 19k PASS 15/27/36
(input 91), 20k PASS 9/20/28 (input 95), **21k PASS 9/20/27 (input 97)** — score
**21 000**, tie-break 44 069 B/player/s, odds PASS, vis 100%, chasers 43%. The 21k transit
no longer collapses the tick (previous `cliff-ingressbatch2` 21k: tick p95/p99 101/152,
input 111; `cliff-gridstate3` 21k: 2001 capped). Transit rows `ticklog.py climb`: pairs
1.9e7→2.2e7, step p50 24, p95/p99 67/75, late up to 0.6 s (was 5–6 s), interest p99 42,
pack 12, far p99 144, mailbox 30, send 44. The 21k step's own hotspot period landed at
t~180 s without a collapse.

**Telemetry-off ramp `ramp-off-seenbits` (start 14 000 → 21 000, on AC).** 14k–18k PASS
(18k 8/21/30 ms, input p95 93, vis 100%); **19k FAIL** tick p50/p95/p99 10/138/181 ms,
input p95 103 ms (was 13/750/832 on `ramp-off-ingressbatch`); half **18.5k FAIL**
10/415/487 ms (was 14/1049/1138). Score **18 000**, tie-break **51 328** B/player/s, odds
PASS. Same tier: the 19k fail is much softer (p50 10 ms, tick recovers between transit
pulses) but tick p95/p99 still fail. The transit phase is still the wall on the scoring
telemetry-off shape; the remaining failing gate is tick timing during the 60 s hotspot
period when chasers cross the pads.

## Next-chat prompt — close the far-pad transit phase (2026-12-20 evening)

> **For the next session:** keep the grid-ordered STATE path, chunk 16, steady near tick, and `recvmmsg` ingress. Attack the far-pad transit phase, which still fails 21k (telemetry on) and 19k (telemetry off). One lever at a time; no terrain, spawn, wire, or rules changes.

```text
Read submissions/fantasy-mmo-pilotMike/PerformancePlan.md and follow it (2026-12-20
evening sections first). v1 history is docs/PerformancePlan-v1.md. Plan.md wins on
architecture and the wire format.
Logs are in submissions/fantasy-mmo-pilotMike/tmp/perf/ (local only, gitignored).
Read tick stats with submissions/fantasy-mmo-pilotMike/tools/ticklog.py.
Do not write a new regex for those lines.

State: branch perf/runs at the commit after 4ac6bce (grid STATE consolidated; legacy
removed). Four levers are in the tree and tested (dotnet test 178/178 green):
1. Steady-state near-tick fast path (World._lastJoinTick/_lastJumpTick, InterestView.
   BuildNearInterest(..., steadyWorld), DistanceScanner.ScanNear(..., steady),
   KeepEdge(..., steady)).
2. InterestChunk 64 -> 16 (SnapshotPacker.InterestChunk).
3. Grid-ordered STATE records / no per-id gather (SpatialIndex.Records + GridPos,
   HotSoA.GridNarrow, SessionRow.StateGrid, InterestView, Wire.WriteStateFrame
   and WriteDataHeader, SnapshotPacker direct record copy, GridInterestStateTests).
   Wire unchanged; this is now the only interest/STATE path (legacy removed after a
   high-bot A/B showed grid faster at 12k-16k).
4. Linux recvmmsg(64) ingress batching (IngressActor.ReceiveLoopBatch, PortIo.RecvMmsg,
   RecvVectors; PortIo P/Invokes are [LibraryImport]; test
   PortIo_RecvMmsg_ReceivesBatchWithLengthsAndIds).
Scoring terrain.txt is TerrainMap.CreateOpenPads() (ADR-017): free 3 / hotspot 2,
layer 0 on all 160,000 cells, nine 7x7 layer-1 pads (441 hotspot cells) at cols/rows
80/200/320 (3,000u spacing), 3x3 mask-9 locked patch, 0 blocked, 525-unit spawn
reject over open floor (140,875 legal cells).

Results (published R2R binary from ./build.sh, 8-core pin server taskset -c 0-7,
bot taskset -c 8-15 --threads 8, seed 42):
- Telemetry-on cliff cliff-gridstate3 (START=16000 MAX=21000, grid STATE only):
  16k-20k PASS (20k jitter 11/26/35, input p95 96, vis 100%), 21k FAIL 2001 capped
  (missed 13.17%, chasers 0%), half 20.5k FAIL. Score 20 000, tie-break 54 111.
- Telemetry-off ramp ramp-off-gridstate (14k->21k): 14-18k PASS (18k 10/21/28, input 88),
  19k FAIL (1285/2001/2001, input p95 138), half 18.5k FAIL. Score 18 000, tie-break 51 135.
- Telemetry-on cliff cliff-ingressbatch2 (START=17000 MAX=21000, + recvmmsg):
  17k-20k PASS (20k 10/21/27, input 98, vis 100%), 21k FAIL tick p95/p99 101/152
  (input p95 111, missed 0%, chasers 43% — recovers instead of 2001 runaway),
  half 20.5k FAIL 2001 capped (missed 4.86%, chasers 0%). Score 20 000, tie-break 56 668.
- Telemetry-off ramp ramp-off-ingressbatch (14k->21k): 14-18k PASS (18k 9/21/28, input 95),
  19k FAIL (13/750/832, input p95 122), half 18.5k FAIL (14/1049/1138). Score 18 000,
  tie-break 51 797.
Logs cliff-gridstate (15:04, warmup 244 ms), cliff-gridstate2 (18:30, warmup 144 ms),
cliff-ingressbatch (crashed mid-20k) are discarded/invalid.

Helper scripts tmp/perf/run-cliff-openpads.sh (env NAME START MAX, telemetry on) and
tmp/perf/run-ramp-off.sh (telemetry off) are gitignored; recreate from the
PerformancePlan "How to run" shape if missing. One ramp at a time; check
`ss -lunp | grep :70` is free and `ps` shows no FantasyPilotMike / tide-bot /
dotnet test / burn loops on CPUs 0-7 before starting. Check the laptop is on AC and
warmup is ~80 ms (not ~140-250 ms) before trusting a cliff. A stray load or a
power-throttled run invalidates it.

The wall now: the 60 s hotspot-period jump at t~302 s (16k-start cliff) / t~240 s
(17k-start). While chasers cross the 3,000u gap between pads, visible pairs go
~1.3e7 -> ~2.1-2.5e7 for ~30 s, near/far CPU roughly doubles, tick p50 climbs 26 -> 56 ms,
late reaches 5+ s, interest p99 20 -> 60, pack 6 -> 12, drain 8 -> 29, mailbox/send p99
30-56 ms in the collapse, chasers 0%, missed 4.86% (half 20.5k) / 13% (21k without
recvmmsg). Steady 19k-20k is comfortable (step 23-26 ms p50, late <=2, mailbox 16-19,
send 20-25, slot_replace 0, gc 0, worst observer ~30 KB / 23 datagrams).

Goal A (one lever, transit evidence):
- Transit telemetry now shows egress/ingress overlap: mailbox/send p99 reach 30-56 ms
  during the collapse, so Track C's evidence bar is arguably met. Candidate: one
  transport lever on the same binary — egress socket/block tuning, a setup.sh sysctl set
  that does NOT replace ENA/root mq with single-queue fq (socket buffers, udp_mem, backlog),
  or UDP_SEGMENT/GSO only if a fixture shows it reduces loopback cost without changing
  the DATA/TICK_END wire or 255-seg rules. Measure with one telemetry-on cliff
  (17k->21k) and, if it moves the 21k fail or the 20.5k half step, one telemetry-off
  ramp from 14k.
- Alternative if transport is ruled out: one AOI per-hit-cost lever for the transit
  (near_held edge pass 22 -> 51 ms and near_cell 15 -> 37 ms under 2x pairs). Keep
  150/155 hysteresis, same-tick LEAVE, near-prefix 255-cap, F-SnapshotOmit/F-FarSkip/
  F-Leave/F-Info/F-Window semantics, and wire unchanged. Differential fixture first if
  visible order can change; one 8-core telemetry-on cliff (17k->21k) then one
  telemetry-off ramp from 14k.
- Do NOT retry closed v1 levers or tune a lever that makes 18k fail. Revert nothing that
  makes 18k fail.

Goal B (only after A is measured):
- Spawn/hotspot/terrain stay frozen. Do not open Track D or a native rewrite. Use the
  Benchmark dotnet project (FantasyPilotMikeBenchmarks) for a quick A/B of any new
  per-hop method before a ramp.

Do NOT in this session:
- Do not edit terrain.txt, TerrainMap.cs, DrawUniformSpawn, HotspotPath, the wire,
  boss anchors, presents, web/, or game rules.
- Do not run two ramps at once. Leave no burn loops or background dotnet/test
  processes running on CPUs 0-7.
- Do not commit tmp/perf logs. Update PerformancePlan.md with numbers and the next
  prompt; update Plan.md in the same change if a decision moves.
```

## Next-chat prompt — push the 19k telemetry-off transit fail (2026-12-20 night)

> **For the next session:** keep the stripe bitmap (`SeenBits`), grid-ordered STATE path, chunk 16, steady near tick, and `recvmmsg` ingress. Attack the remaining telemetry-off 19k failure in the 60 s hotspot transit. One lever at a time; no terrain, spawn, wire, or rules changes.

```text
Read submissions/fantasy-mmo-pilotMike/PerformancePlan.md and follow it (2026-12-20
night sections first). v1 history is docs/PerformancePlan-v1.md. Plan.md wins on
architecture and the wire format.
Logs are in submissions/fantasy-mmo-pilotMike/tmp/perf/ (local only, gitignored).
Read tick stats with submissions/fantasy-mmo-pilotMike/tools/ticklog.py.
Do not write a new regex for those lines.

State: branch perf/runs at the commit after f5d8c2e (stripe bitmap code at 44b7d95;
on-AC results recorded f5d8c2e). Five levers are in the tree and tested
(dotnet test 178/178 green):
1. Steady-state near-tick fast path (World._lastJoinTick/_lastJumpTick, InterestView.
   BuildNearInterest(..., steadyWorld), DistanceScanner.ScanNear(..., steady),
   KeepEdge(..., steady)).
2. InterestChunk 64 -> 16 (SnapshotPacker.InterestChunk).
3. Grid-ordered STATE records / no per-id gather (SpatialIndex.Records + GridPos,
   HotSoA.GridNarrow, SessionRow.StateGrid, InterestView, Wire.WriteStateFrame
   and WriteDataHeader, SnapshotPacker direct record copy, GridInterestStateTests).
   Wire unchanged; this is the only interest/STATE path (legacy removed).
4. Linux recvmmsg(64) ingress batching (IngressActor.ReceiveLoopBatch, PortIo.RecvMmsg,
   RecvVectors; PortIo P/Invokes are [LibraryImport]; test
   PortIo_RecvMmsg_ReceivesBatchWithLengthsAndIds).
5. Stripe bitmap stamp (PortScratch.SeenBits ulong[], BuildInterest marks old visible
   ids, CollectKeep tests/clears bits, leave pass clears leftovers, no generation array
   or wrap on stripe; near banded walk still uses scratch.Stamp). Semantics and wire
   unchanged.
Scoring terrain.txt is TerrainMap.CreateOpenPads() (ADR-017): free 3 / hotspot 2,
layer 0 on all 160,000 cells, nine 7x7 layer-1 pads (441 hotspot cells) at cols/rows
80/200/320 (3,000u spacing), 3x3 mask-9 locked patch, 0 blocked, 525-unit spawn
reject over open floor (140,875 legal cells).

Results (published R2R binary from ./build.sh, on AC, 8-core pin server taskset -c 0-7,
bot taskset -c 8-15 --threads 8, seed 42):
- Telemetry-on cliff cliff-seenbits2 (START=18000 MAX=21000, warmup ~202 ms):
  18k PASS 16/29/36 (input 89), 19k PASS 15/27/36 (input 91), 20k PASS 9/20/28
  (input 95), 21k PASS 9/20/27 (input 97, vis 100%, chasers 43%). Score 21 000,
  tie-break 44 069, odds PASS. Transit rows: pairs 1.9e7 -> 2.2e7, step p50 24,
  p95/p99 67/75, late up to 0.6 s, interest p99 42, pack 12, far p99 144, mailbox 30,
  send 44. No tick collapse at 21k (previous cliff-ingressbatch2 21k was 101/152).
- Telemetry-off ramp ramp-off-seenbits (14k -> 21k): 14k-18k PASS (18k 8/21/30,
  input p95 93, vis 100%), 19k FAIL tick p50/p95/p99 10/138/181 ms (input p95 103),
  half 18.5k FAIL 10/415/487 ms (input p95 114). Score 18 000, tie-break 51 328,
  odds PASS. The 19k miss is much softer than before (was 13/750/832 on
  ramp-off-ingressbatch) and the tick recovers between transit pulses.
- Disc bench (settled disc, 40 steps, taskset -c 0-7): 20k step p50 19.47 ms, far CPU
  63.0 ms, interest 11.75 ms; 16k step 14.05 ms, far CPU 42.1 ms. Instrumented probe:
  9x9 CollectKeep is ~80% of stripe CPU (far 44 ms at 16k, 67 ms at 20k; mark/leave/fill
  3-5 ms each).
Discarded/invalid logs: cliff-gridstate (warmup 244 ms), cliff-gridstate2 (144 ms),
cliff-ingressbatch (crashed), cliff-seenbits (battery, AC online=0).

Helper scripts tmp/perf/run-cliff-openpads.sh (env NAME START MAX, telemetry on) and
tmp/perf/run-ramp-off.sh (telemetry off) are gitignored; recreate from the
PerformancePlan "How to run" shape if missing. One ramp at a time; check
`ss -lunp | grep :70` is free and `ps` shows no FantasyPilotMike / tide-bot /
dotnet test / burns on CPUs 0-7 before starting. Check /sys/class/power_supply/AC/online
is 1 (battery runs are invalid) and note the warmup line. A stray load invalidates a run.

The wall now: the telemetry-off 19k step (and 18.5k half) during the 60 s hotspot
period jump while chasers cross the 3,000u gap between pads. Visible pairs go
~1.2e7 -> ~2.2e7 for ~30 s; step p50 stays ~10 ms but p95/p99 climb to 138/181 ms,
input p95 103, far p99 ~144-167, interest p99 ~42, pack 12, mailbox 30, send 44.
Steady 18k-19k is comfortable (18k 8/21/30 ms p50, late tight, vis 100%).

Goal A (one lever, transit evidence):
- AOI stripe per-hit cost (primary): the 9x9 CollectKeep walk is the hotspot-far phase's
  dominant cost (~80% of stripe CPU; far p99 ~144-167 in transit; 2x pairs in transit).
  Candidate: reduce per-hit work in KeepHit/CollectKeep (band push branch chain and
  bookkeeping, cell-level pruning/loop shape, bitmap test/clear hoisting, avoid per-hit
  list checks), keeping 150/155 hysteresis, same-tick LEAVE, near-prefix 255-cap,
  F-SnapshotOmit/F-FarSkip/F-Leave/F-Info/F-Window semantics, visible order and wire
  unchanged. Differential fixture first if any output order could change; use
  FantasyPilotMikeBenchmarks for a quick A/B probe before any ramp; then one 8-core
  telemetry-on cliff (START=18000 MAX=21000) and one telemetry-off ramp from 14k.
- Transport during transit (secondary, only after AOI is measured or if transit
  telemetry again shows mailbox/send near the tick stall): setup.sh socket sysctl set
  that does NOT replace ENA/root mq with single-queue fq (rmem/wmem, udp_mem, backlog),
  or UDP_SEGMENT/GSO only if a fixture shows loopback cost drops without changing the
  DATA/TICK_END wire or 255-seg rules.
- Do NOT retry closed v1 levers or tune a lever that makes 18k fail. Revert nothing that
  makes 18k fail.

Goal B (only after A is measured):
- Spawn/hotspot/terrain stay frozen. Do not open Track D or a native rewrite. Use the
  Benchmark dotnet project (FantasyPilotMikeBenchmarks) for a quick A/B of any new
  per-hop method before a ramp.

Do NOT in this session:
- Do not edit terrain.txt, TerrainMap.cs, DrawUniformSpawn, HotspotPath, the wire,
  boss anchors, presents, web/, or game rules.
- Do not run two ramps at once. Leave no burn loops or background dotnet/test
  processes running on CPUs 0-7.
- Do not commit tmp/perf logs. Update PerformancePlan.md with numbers and the next
  prompt; update Plan.md in the same change if a decision moves.
```

## 2026-12-20 late-night results — stripe keep-walk classification and band staging

All runs below used the published ReadyToRun binary from `./build.sh`, 8-core pin (server
`taskset -c 0-7`, bot `taskset -c 8-15 --threads 8`), seed 42, open-pads `terrain.txt`,
one ramp at a time, quiet host, AC online. Logs are gitignored in `tmp/perf/`. Telemetry-on
runs are diagnostic only; the telemetry-off **18 000** lock did not move.

### One lever — stripe keep-walk per-hit cost (classified masks + band staging)

- `IDistanceKernel.KeepMasks` classifies a whole SIMD lane block in one pass: keep, enter,
  near, stamp, and core masks. The walk no longer stores `dist` to a stack slot and reloads it
  per hit or runs the three-comparison band branch chain per hit. Keep/enter keep NaN lanes as
  the scalar `d2 > limit` test did; the ordered band masks reject NaN, so a NaN stays stamp
  edge exactly as before.
- `CollectKeep` uses tight row/chord cell pruning (`CellOf(sx ± half)`, with 0.05-unit
  slack instead of the old extra ±1 cell margin), skips empty cells, hoists grid/seen/stage
  array refs, masks out the observer's own lane once per block, and keeps membership/INFO
  work in ascending encounter order (same `SeenBits` test/clear and `PendingInfoIds` order).
  Accepted hits are appended in a second lane pass into four band blocks on
  `PortScratch.BandStage` (`BandStride` is a power of two >= `Sessions.Count`, resized before
  the scan, so the hot loop has no per-hit capacity branch). The four blocks keep encounter
  order inside each band, so near / stamp / middle / edge order is identical to the old
  band-list path. `FillBandsHits` copies the staged blocks straight into `Visible` and
  `StateGrid` in one pass, with no count or stable-partition pass.
- `BuildInterest` marks and clears `SeenBits` through span/ref locals, and skips the ordered
  LEAVE walk when an OR over the seen words shows no leftover bit after the keep scan. When
  any bit remains, the LEAVE order and output are unchanged.
- Seam kept for tests and A/B: `World.LegacyStripe` / `InterestView.LegacyStripe` runs the
  former band-list `CollectKeepLegacy`; `FantasyPilotMikeBenchmarks --stripe-probe` times both
  paths on the settled disc. New tests `StripeDifferentialTests`:
  - `RandomizedCrowd_StripeMatchesLegacyInterestEveryTick` compares both paths for 90 ticks on
    a moving 36+ crowd (joins, BYEs, teleports, publish/take) on `Visible`, `HeldStampCount`,
    `HeldCoreCount`, `StateCount`, `StateNearCount`, `FarOwed`, `StateGrid` order, and wire
    STATE id order/payloads, INFO ids, and LEAVE ids.
  - `BoundaryDistancesAndCellEdges_StripeMatchesLegacy` places 119 targets on radii
    49.9/50/50.1/81.45/81.5/81.55/123.45/123.5/123.55/149.9/150/150.1/154.9/155/155.1/155.2
    around observers on five cell offsets and compares the same outputs.
  `dotnet test` is **180/180** green.

**Disc A/B (`--stripe-probe 8000 12000 16000 20000`, 5 alternating-order rounds × 20 steps,
settled disc, `taskset -c 0-7`).** 8 000 is excluded from the comparison: its first-count
legacy block was a warmup/turbo outlier. Pack time was unchanged (~1.9 / 3.2 / 4.5 ms); near
CPU was unchanged (~10.5 / 17.5 / 25.4 ms).

| Bots | Path | step ms | interest ms | far CPU ms | near CPU ms |
|---:|---|---:|---:|---:|---:|
| 12 000 | legacy | 8.27 | 4.35 | 21.51 | 10.66 |
| 12 000 | classified | **7.43** | **3.62** | **15.37** | 10.45 |
| 16 000 | legacy | 12.62 | 7.18 | 36.20 | 17.74 |
| 16 000 | classified | **11.30** | **5.80** | **25.62** | 17.51 |
| 20 000 | legacy | 18.35 | 10.50 | 54.71 | 25.82 |
| 20 000 | classified | **15.95** | **8.41** | **38.63** | 25.36 |

Far CPU −28.5% / −29.2% / −29.4%, interest −17% / −19% / −20%, overall step −10% / −10.5%
/ −13% at 12k / 16k / 20k. An instrumented packed-hit variant was tried first and rejected:
its single-loop collect was 26.9 ms at 20k but the two-pass FillBands (count + stable
partition) cost 14.1 ms (far 51.0 ms total), while band staging cut FillBands to 3.6 ms with
collect 31.4 ms (far 41.1 ms in that same instrumented build). A single-loop branch-to-band
variant was also tried and rejected: band mispredicts raised collect to 42.9 ms at 20k.

### Telemetry-on cliff `cliff-stripewalk` (`START=18000 MAX=21000`, on AC, warmup 83 ms)

| Players | Result | Tick jitter p50/p95/p99 | Input p95 | Visibility | Chasers |
|---:|---|---:|---:|---:|---:|
| 18 000 | PASS | 16/30/36 | 89 | 100% | 17% |
| 19 000 | PASS | 15/27/33 | 91 | 100% | 43% |
| 20 000 | PASS | 8/18/24 | 93 | 100% | 42% |
| 21 000 | PASS | 9/20/27 | 96 | 100% | 43% |

Score **21 000**, tie-break **44 538 B/player/s**, odds PASS. The 21k step is no longer a
collapse (same as `cliff-seenbits2`). Transit rows: 20k rows 120–149 pulse to pairs 2.01e7,
step p50 21 / p99 61 ms, late max 317 ms, interest p99 34, pack 13, far p99 121, mailbox 28,
send 37, recovered by row 149. 21k rows 180–211 pulse to pairs 2.23e7, step p50 22 / p99
68 ms, late max 627 ms, interest p99 43, pack 13, far p50/p99 41/139, near cell 13–14,
held 20–21 (p99 103), mailbox 30, send 48, recovered by row 211 (was far p99 144, send 44
on `cliff-seenbits2`). The 21k step's own 60 s window recovers before its end. Shutdown tail
rows 241–244 (`pairs` 0 then a close storm with `slot_replace` 9/80/112 and state/pairs 1.0)
happens after the bot recorded PASS; exclude with `--slot-max 0` as `ticklog.py` documents.

### Telemetry-off ramp `ramp-off-stripewalk` (start 14 000, max 21 000)

| Players | Result | Tick jitter p50/p95/p99 | Input p95 | Visibility | Chasers |
|---:|---|---:|---:|---:|---:|
| 14 000 | PASS | 16/27/31 | 91 | 100% | 17% |
| 15 000 | PASS | 15/30/37 | 91 | 100% | 44% |
| 16 000 | PASS | 11/26/34 | 95 | 100% | 44% |
| 17 000 | PASS | 9/24/32 | 94 | 100% | 44% |
| 18 000 | PASS | 8/20/27 | 93 | 100% | 45% |
| 19 000 | FAIL | 10/131/208 | 105 | 100% | 43% |
| half 18 500 | FAIL | 10/266/342 | 109 | 100% | 44% |

Score **18 000**, tie-break **50 624 B/player/s**, odds PASS. Every passing step is vis 100%
and PASS; the 19k failure gate is tick p95/p99 and input p95. Compared with
`ramp-off-seenbits` (19k 10/138/181, input p95 103; half 10/415/487, input 114), the 19k
p95 and the 18.5k half are softer (half p95/p99 415/487 → 266/342), while 19k p99 and input
are within run noise; the score tier is unchanged. 18k stays green with similar margin
(8/20/27 vs 8/21/30). Keep the lever.

The wall is still the telemetry-off 19k / 18.5k transit: pairs ~2.2e7 for ~30 s while chasers
cross the pads, tick p50 stays ~10 ms but p95/p99 climb to 131/208 ms and input p95 to 105.
The telemetry-on transit at 21k recovers, but mailbox/send again sit at 30/48 ms against
tick p99 68 ms, near held p99 103 ms, and far p99 139 ms.

## Next-chat prompt — transport / near-tick transit after stripe keep-walk (2026-12-20 late night)

> **For the next session:** keep the classified band-staged stripe walk, stripe bitmap, grid-ordered STATE, chunk 16, steady near tick, and `recvmmsg` ingress. Attack the remaining telemetry-off 19k transit fail; one lever at a time, no terrain, spawn, wire, or rules changes.

```text
Read submissions/fantasy-mmo-pilotMike/PerformancePlan.md and follow it (2026-12-20
late-night sections first). v1 history is docs/PerformancePlan-v1.md. Plan.md wins on
architecture and the wire format.
Logs are in submissions/fantasy-mmo-pilotMike/tmp/perf/ (local only, gitignored).
Read tick stats with submissions/fantasy-mmo-pilotMike/tools/ticklog.py.
Do not write a new regex for those lines.

State: branch perf/runs at the commit after e8e7b3f (stripe keep-walk classification
and band staging in this commit). Six levers are in the tree and tested
(dotnet test 180/180 green):
1. Steady-state near-tick fast path (World._lastJoinTick/_lastJumpTick, InterestView.
   BuildNearInterest(..., steadyWorld), DistanceScanner.ScanNear(..., steady),
   KeepEdge(..., steady)).
2. InterestChunk 64 -> 16 (SnapshotPacker.InterestChunk).
3. Grid-ordered STATE records / no per-id gather (SpatialIndex.Records + GridPos,
   HotSoA.GridNarrow, SessionRow.StateGrid, InterestView, Wire.WriteStateFrame
   and WriteDataHeader, SnapshotPacker direct record copy, GridInterestStateTests).
   Wire unchanged; this is the only interest/STATE path.
4. Linux recvmmsg(64) ingress batching (IngressActor.ReceiveLoopBatch, PortIo.RecvMmsg,
   RecvVectors; PortIo P/Invokes are [LibraryImport]).
5. Stripe bitmap stamp (PortScratch.SeenBits ulong[], BuildInterest marks old visible
   ids, CollectKeep tests/clears bits, leave pass clears leftovers; near banded walk
   still uses scratch.Stamp).
6. Stripe keep-walk classification/band staging: IDistanceKernel.KeepMasks
   (keep/enter/near/stamp/core masks), tight cell pruning, observer self-lane mask,
   PortScratch.BandStage four band blocks (stride >= Sessions.Count, power of two),
   FillBandsHits one-pass copy, span/ref SeenBits mark + leftover skip for the LEAVE
   walk. World.LegacyStripe retains the former band-list walk for
   StripeDifferentialTests and FantasyPilotMikeBenchmarks --stripe-probe; 180/180.
Scoring terrain.txt is TerrainMap.CreateOpenPads() (ADR-017): free 3 / hotspot 2,
layer 0 on all 160,000 cells, nine 7x7 layer-1 pads (441 hotspot cells) at cols/rows
80/200/320 (3,000u spacing), 3x3 mask-9 locked patch, 0 blocked, 525-unit spawn
reject over open floor (140,875 legal cells).

Results (published R2R binary from ./build.sh, 8-core pin server taskset -c 0-7,
bot taskset -c 8-15 --threads 8, seed 42):
- Disc A/B (--stripe-probe 12000 16000 20000, 5 alternating rounds x 20 steps):
  far CPU 21.5->15.4 / 36.2->25.6 / 54.7->38.6 ms (-29%), interest -17%/-19%/-20%,
  step 8.27->7.43 / 12.62->11.30 / 18.35->15.95 ms (-10/-10.5/-13%), pack and
  near CPU unchanged.
- Telemetry-on cliff cliff-stripewalk (START=18000 MAX=21000, warmup 83 ms, on AC):
  18k PASS 16/30/36 (input 89), 19k PASS 15/27/33 (91), 20k PASS 8/18/24 (93),
  21k PASS 9/20/27 (96, vis 100%, chasers 43%). Score 21 000, tie-break 44 538,
  odds PASS. 21k transit rows 180-211: pairs 2.0e7 -> 2.23e7, step p50 22 / p99 68,
  late max 627 ms, interest p99 43, pack 13, far p50/p99 41/139, near cell 13-14,
  held 20-21 (p99 103), mailbox 30, send 48, recovers by row 211. Shutdown close
  storm rows 241-244 (slot_replace 9/80/112, state/pairs 1.0) is after bot PASS;
  exclude with --slot-max 0.
- Telemetry-off ramp ramp-off-stripewalk (14k -> 21k): 14k-18k PASS (18k 8/20/27,
  input p95 93, vis 100%), 19k FAIL tick p50/p95/p99 10/131/208 ms (input p95 105),
  half 18.5k FAIL 10/266/342 ms (input p95 109). Score 18 000, tie-break 50 624,
  odds PASS. Same tier as ramp-off-seenbits (19k 10/138/181, half 10/415/487);
  half input/p95 p99 softer, 19k p99 noisier.
Helper scripts tmp/perf/run-cliff-openpads.sh (env NAME START MAX, telemetry on) and
tmp/perf/run-ramp-off.sh (telemetry off) are gitignored; recreate from the
PerformancePlan "How to run" shape if missing. One ramp at a time; check
`ss -lunp | grep :70` is free and `ps` shows no FantasyPilotMike / tide-bot /
dotnet test / burns on CPUs 0-7 before starting. Check /sys/class/power_supply/AC/online
is 1 (battery runs are invalid) and note the warmup line (~83 ms clean); a stray
load or throttled host invalidates a run.

The wall now: the telemetry-off 19k step (and 18.5k half) during the 60 s hotspot
period jump while chasers cross the 3,000u gap. Visible pairs go ~1.3e7 -> ~2.2e7
for ~30 s; 19k step p50 10 ms but p95/p99 131/208, input p95 105; half 10/266/342,
input 109. Telemetry-on 21k transit recovers (late max 0.63 s, step p99 68) with
mailbox 30, send 48, near held p99 103, far p99 139, interest p99 43, pack 13;
steady 18k-19k remains comfortable (18k 8/20/27 ms, vis 100%).

Goal A (one lever, transit evidence):
- Transport during transit is the primary candidate now that AOI stripe per-hit is
  measured (far CPU -29% on the disc bench, transit far p99 139 vs 144 before).
  Transit telemetry shows mailbox 30 ms / send 48 ms against tick p99 68 ms and
  near held p99 103 ms. Try one transport lever: a setup.sh sysctl set that does
  NOT replace ENA/root mq with single-queue fq (rmem/wmem, udp_mem, backlog), or
  UDP_SEGMENT/GSO only after a loopback fixture shows the send/recv CPU or syscall
  cost drops without changing the DATA/TICK_END wire or 255-datagram rules. One
  8-core telemetry-on cliff (17k->21k) and, if it moves the 21k fail or 20.5k half,
  one telemetry-off ramp from 14k.
- Alternative if transport is ruled out by the fixture/measurement: AOI near-tick
  held/edge pass (near held p50 20 / p99 103, cell p50 13-14 in the transit;
  untouched by the stripe walk), keeping 150/155 hysteresis, same-tick LEAVE,
  near-prefix 255-cap, F-SnapshotOmit/F-FarSkip/F-Leave/F-Info/F-Window semantics,
  and wire unchanged. Differential fixture first; stripe differential set stays
  green; one telemetry-on cliff (17k->21k) then one telemetry-off ramp from 14k.
- Do NOT retry closed v1 levers or tune a lever that makes 18k fail. Revert nothing
  that makes 18k fail.

Goal B (only after A is measured):
- Spawn/hotspot/terrain stay frozen. Do not open Track D or a native rewrite. Use
  FantasyPilotMikeBenchmarks (including --stripe-probe) for a quick A/B before a ramp.

Do NOT in this session:
- Do not edit terrain.txt, TerrainMap.cs, DrawUniformSpawn, HotspotPath, the wire,
  boss anchors, presents, web/, or game rules.
- Do not run two ramps at once. Leave no burn loops or background dotnet/test
  processes running on CPUs 0-7.
- Do not commit tmp/perf logs. Update PerformancePlan.md with numbers and the next
  prompt; update Plan.md in the same change if a decision moves.
```

## 2026-12-21 early-morning — official-shape simulation (ops/bench/drive.sh) and conformance fix

Ran the official benchmark flow locally on the published ReadyToRun binary (fresh `./build.sh`):
conformance check (200 bots, 120 s) -> ramp `--start 1000 --step 1000 --step-secs 60 --window 45
--half 500` -> 5-minute holds stepping down 1,000, each stage a fresh server via `run.sh`
with a new `HOTSPOT_SEED` (572516169) and bot seed (1038763201), Production (tick telemetry off),
committed open-pads `terrain.txt`, 8-core pin (server `taskset -c 0-7`, `tide-bot` `taskset -c 8-15
--threads 8`), on AC. Logs in gitignored `tmp/perf/official-sim/`, driver
`tmp/perf/run-official-sim.sh`. This is the laptop substitute for the two c6in boxes: server and
load generator share one host and the laptop does not have `ops/tune-linux.sh` applied (no root;
`rmem_max`/`wmem_max` 4 MB, not 16 MB); `ulimit -n 1000000` was applied.

### Conformance bug found and fixed (`7a00cb7`)

The first check with the batched ingress was **NOT CONFORMANT**: 200 bots failed input latency
p95 1095 ms / p99 1530 ms, move acks 1813 wrong, USE answered in 2 ticks 2675 wrong, too-early
USE accepted 176, illegal LAYER accepted 3; 100% of sessions also saw a login timeout. Cause:
Linux `recvmmsg` was called with `flags = 0`. A blocking `recvmmsg` without `MSG_WAITFORONE`
waits until **all 64** datagrams arrive (or the socket timeout), so at 200 bots the inputs sat in
the kernel for ~1 s. Fixed by passing `MSG_WAITFORONE` (0x10000): block for the first datagram,
then return everything already queued. `PortIo_RecvMmsg_PartialBatchReturnsPromptly` fails in 3 s
without the flag and passes in milliseconds with it. With the fix the check is **CONFORMANT**,
input p95 45 ms / p99 46 ms, 0 wrong on every row. `dotnet test` 181/181. Note this bug was in
the tree since `4ac6bce` (batching ingress) and would have failed the official CI check; the
ramp cliffs never ran `--mode check`.

### Official-shape result (after the fix)

- **Check:** CONFORMANT (200 bots, 120 s; input p95 45 ms, vis 100%, chase hold 44% in radius /
  99% within 1.5 radii).
- **Ramp:** 1 000–18 000 PASS (18k tick p50/p95/p99 10/36/66 ms, input p95 92 ms, vis 100%);
  19 000 FAIL tick p50/p95/p99 10/200/250 ms, input p95 101 ms; half 18 500 PASS 7/18/24 ms,
  input p95 85 ms. Ramp score **18 500**, tie-break 45 089 B/player/s, odds PASS.
- **Holds (300 s, warm-up ramp from 1 000):**
  - 18 500 FAIL: tick p50/p95/p99 9/275/596 ms, input p95 103 ms (tick p95, tick p99, input p95).
    Failed from the first few transit pulses and never recovered.
  - 17 500 FAIL: tick p50/p95/p99 10/33/154 ms, input p95 92 ms (only tick p99 154 vs 100).
  - 16 500 PASS: tick p50/p95/p99 10/24/33 ms, input p95 85 ms, vis 100%, odds PASS,
    tie-break 44 436 B/player/s.
- **Official-style score: 16 500.** Every run valid, odds PASS, visibility 100% on every step;
  no missed ticks or drops. The gap between the ramp (18 500) and the 5-minute hold (16 500) is
  the 60 s hotspot transit recurring for 5 minutes: 17.5k only misses tick p99 by 54 ms, 18.5k
  misses by ~250 ms; 16.5k holds comfortably (p99 33 ms).

For future local checks the sim script defaults to `RAMP_START=17000` (ramp from 17k, holds warm
up from there) so a check does not spend 17 minutes climbing from 1 000; pass `RAMP_START=1000`
for the exact drive.sh shape. The official `drive.sh` always ramps from 1 000.

## Next-chat prompt — 16.5k official hold wall (2026-12-21 early morning)

> **For the next session:** the conformance check is fixed and green. The official-shape 5-minute hold now scores **16 500** (ramp 18 500; holds 18 500 and 17 500 fail on the recurring 60 s transit, 16 500 passes). Keep the classified/staged stripe walk, `MSG_WAITFORONE` recvmmsg, and earlier levers. Attack the recurring transit during the 300 s hold; one lever at a time, no terrain/spawn/wire/rules changes. Local sim runs can start at 17k (`RAMP_START=17000`).

```text
Read submissions/fantasy-mmo-pilotMike/PerformancePlan.md and follow it (2026-12-21
early-morning and 2026-12-20 late-night sections first). v1 history is
docs/PerformancePlan-v1.md. Plan.md wins on architecture and the wire format.
Logs are in submissions/fantasy-mmo-pilotMike/tmp/perf/ (local only, gitignored).
Read tick stats with submissions/fantasy-mmo-pilotMike/tools/ticklog.py.
Do not write a new regex for those lines.

State: branch perf/runs after 7a00cb7. Seven levers in the tree, dotnet test 181/181:
1. Steady-state near-tick fast path.
2. InterestChunk 64 -> 16.
3. Grid-ordered STATE records (only interest/STATE path).
4. Linux recvmmsg(64) ingress batching, with MSG_WAITFORONE (fixed 7a00cb7: without
   it the 200-bot conformance check failed input p95 ~1 s).
5. Stripe bitmap stamp (PortScratch.SeenBits).
6. Stripe keep-walk classification/band staging (KeepMasks, tight cell pruning,
   PortScratch.BandStage, FillBandsHits, leftover-skip LEAVE walk; World.LegacyStripe
   seam + StripeDifferentialTests + FantasyPilotMikeBenchmarks --stripe-probe).
7. (n/a) no new perf lever beyond 6.
Conformance: `tide-bot --mode check` CONFORMANT (input p95 45 ms, vis 100%, odds PASS).
Official-shape local sim (tmp/perf/run-official-sim.sh, drive.sh flow, fresh server
per stage, seed 572516169, Production, 8-core pin, on AC): ramp score 18 500 (19k
FAIL 10/200/250 ms, 18.5k PASS 7/18/24); holds: 18 500 FAIL 9/275/596 (input p95
103), 17 500 FAIL 10/33/154 (tick p99 only), 16 500 PASS 10/24/33 (input 85, vis 100,
tie-break 44 436). **Official-style score 16 500.** Ramp and hold difference is the
recurring 60 s hotspot transit over 300 s. CLI cliffs still pass 21k telemetry-on;
telemetry-off 14k-start ramp still scores 18 000 (19k FAIL). Scoring terrain.txt is
open-pads (ADR-017).

Goal A (one lever): reduce the recurring transit cost enough that a 17 500 hold passes.
Candidates, in order: transport during transit (setup.sh sysctl set that does NOT
replace ENA/root mq with single-queue fq; GSO/UDP_SEGMENT only after a fixture shows
loopback cost drops without wire/255-datagram changes), or AOI near-tick held/edge
cost (near held p99 ~100 ms and far p99 ~140 ms in transit) keeping hysteresis,
same-tick LEAVE, 255-cap near prefix, F-SnapshotOmit/F-FarSkip/F-Leave/F-Info/
F-Window semantics and wire unchanged. Differential fixture first.
Quick local check: run a hold/short ramp starting near 17k (RAMP_START=17000 in
tmp/perf/run-official-sim.sh, or tmp/perf/run-cliff-openpads.sh START=18000
MAX=21000 for telemetry-on transit); full hold verification only for a candidate that
moves the transit numbers. Revert nothing that makes 16 500 or the 18k ramp fail.

Do NOT: edit terrain.txt, TerrainMap.cs, DrawUniformSpawn, HotspotPath, the wire,
boss anchors, presents, web/, or game rules; run two ramps at once; commit tmp/perf
logs; leave burn loops or background dotnet/test on CPUs 0-7. Update PerformancePlan.md
with numbers and the next prompt; update Plan.md if a decision moves.
```


## 2026-12-21 — 18k-start regression check across commits (no regression)

Checked whether the recent commits after the 21k telemetry-on cliff are a regression.
Telemetry-off scoring-shaped ramp from 18k (`--mode ramp --start 18000 --step 1000
--step-secs 60 --window 45 --half 500 --max 21000`, seed 42, published R2R binary from
`./build.sh`, server `taskset -c 0-7`, bot `taskset -c 8-15 --threads 8`, on AC, quiet
host, open-pads `terrain.txt`). Logs in gitignored `tmp/perf/ramp18-*`; helper
`tmp/perf/run-ramp-off-18k.sh`.

| Commit | What changed | 18k | 19k | 20k | 21k | Score / tie-break |
|---|---|---:|---:|---:|---:|---|
| `f5d8c2e` | 21k-recorded baseline (stripe bitmap; only docs changed from `44b7d95`) | PASS 16/30/36 (input 89) | PASS 15/28/37 (92) | PASS 9/19/25 (94) | PASS 9/18/24 (96) | **21 000** / 43 592 |
| `3b6d65d` | stripe keep-walk classification + band staging | PASS 16/30/37 (89) | PASS 15/27/35 (92) | PASS 8/18/24 (94) | PASS 9/19/26 (96) | **21 000** / 45 368 |
| `7a00cb7` (= current code at `3800c91`) | + `MSG_WAITFORONE` on `recvmmsg` | PASS 16/29/36 (73) | PASS 15/27/36 (82) | PASS 9/18/24 (87) | PASS 9/19/25 (92) | **21 000** / 45 580 |

All three: visibility 100% every step, odds PASS, no missed ticks/drops; 21k step's 60 s
window never failed. Warmups: 79 / 69 / 213 ms (the current-code run started throttled
and still passed 21k with p99 25 ms). No regression from the stripe keep-walk or the
`MSG_WAITFORONE` fix; do not revert either. `MSG_WAITFORONE` is also required for
`tide-bot --mode check` conformance at 200 bots (see the official-shape section above).

Why the official-shape numbers differ: the 21k marks above and in `cliff-stripewalk` /
`cliff-seenbits2` are unprofiled ramps/cliffs starting at 18k (and the cliffs with tick
telemetry on). The 14k-start and 1k-start ramps walk through different 60 s hotspot
periods and fail 19k; the 300 s official-shape hold then passes 16 500, 17 500 fails on
tick p99 154 ms, 18 500 fails on tick p95/p99. That is the recurring transit wall, not
these commits. `dotnet test` 181/181 after restoring `perf/runs` (`3800c91`).


## 2026-12-20 23:21 — dotTrace Timeline profile (profiled ramp 19k) and same-binary telemetry cliff

**Snapshot:** Timeline 235.6 s, `/home/michael-dileo/FantasyPilotMike - [2026-12-20 23-21-03].dtp`.
Published R2R binary from `./build.sh` at 23:12 (branch `perf/runs` `190fa6a`, server in
`publish/`, pinned `taskset -c 0-7`; bot pinned `taskset -c 8-15 --threads 8`, seed 42,
open-pads `terrain.txt`, telemetry off, on AC), with Rider/dotTrace attached. Matching bot
report `tmp/perf/ramp-prof.json` (ramp `--start 18000 --step 1000 --step-secs 60 --window 45
--half 500 --max 21000`).

| Players | Result | Tick p50 / p95 / p99 | Input p95 | Visibility |
|---:|---|---:|---:|---:|
| 18 000 | PASS | 11 / 19 / 23 | 65 | 100% |
| 19 000 | PASS | 16 / 28 / 69 | 85 | 100% |
| 20 000 | **FAIL** | 13 / 1 011 / 1 078 | 125 | 100% |
| 19 500 half | **FAIL** | 13 / 1 330 / 1 400 | 134 | 100% |

Profiled score **19 000**, tie-break 45 266 B/player/s, odds PASS. The capture ends ~14 s into
the half-step, so the 19.5k window is the join/tip, not a full fail minute. Timeline is pipe
shape, not the score; the same published binary unprofiled passes 18k–21k from an 18k start
(`ramp18-7a00cb7`/`ramp18-3b6d65d` and `ramp18-f5d8c2e` in the regression section above).

**Profile summary (Running ms per wall second; ignore `RecvMmsg` at ~47–49% of Running):**

| Stage | 19k 110–140 s | 20k late 200–221 s | 19.5k tip 221–236 s |
|---|---:|---:|---:|
| `ClockLoop` (tick thread) | 566 | 624 | **927** |
| Interest `SnapshotAndPack` b__0 | 1 148 | 1 523 | **2 649** |
| `BuildNearBanded` own | 338 | 460 | **832** |
| Pack `PackSession` | 270 | 268 | **555** |
| Egress `sendmmsg` | 159 | 220 | **1 201** |

- Heatmap (~40–100 s 18k, ~100–160 s 19k, ~160–174 s 20k join spike, ~175–221 s 20k,
  ~221–236 s 19.5k tip): GC ≈ 0; no exception/contention intervals in the fail region;
  ingress parse `Handle` ~0%; `RecvMmsg` ~47–49% of Running is mostly receive-loop time.
- `BuildNearBanded` is almost all self time (~12.2 s of 13.0 s at the tip); `ScanNear`,
  `KeepBand` small; far walk `BuildInterest` → `CollectKeep` secondary; `BuildNearSteady` is
  the other near path. On the plateau Waiting still shows `ClockLoop` → `Sleep` (~340 ms/s);
  at the tip that sleep drops out (tick thread no longer idle between ticks).
- Settled 19k and late 20k look similar on pack and egress; the judged 20k cliff is not a
  steady pack/`sendmmsg` explosion. The profiled 20k fail has healthy-looking settled work
  while the bot reports ~1 s tick p95 (schedule slip/contention on 8 pinned cores, not GC and
  not steady egress saturation). The half-step tip does surge interest + pack + egress
  together (near-held ~1.8×, pack ~2×, `sendmmsg` ~5× vs late 20k), the same join/transit
  shape as the 20k join spike.

**Same-binary unprofiled telemetry-on cliff (`cliff-prof-align`, `START=18000 MAX=20000`,
warmup 89 ms, on AC).** 18k PASS 16/31/38 (input 73), 19k PASS 15/27/35 (82), 20k PASS
9/24/35 (87), score **20 000**, tie-break 36 923 B/player/s, odds PASS, visibility 100%.
So the profiled 20k 1 s tick p95 is not a steady 20k wall on this binary; it needs the
profiler overhead/scheduling to tip. Steady medians (late ≤2, slot 0): 18k rows 0–59 pairs
3.53e5 (join ramp), step 9/18/21, interest p99 5, pack 3, cell 2/7, held 1/6, far 4/17,
mailbox 13, send 15; 19k rows 60–119 pairs 6.57e6, step 18/26/29, interest 15, pack 5,
cell 8/21, held 9/35, far 24/63, mailbox 17, send 22; 20k steady rows 151–179 + row 120
(n=30) pairs 1.25e7, step 22/28/34, interest 19, pack 6, cell 13/22, held 19/66, far 41/65,
mailbox 18, send 24, state 4.31e6. 20k pulse rows 121–150 (30 s join + hotspot transit,
pairs max 2.04e7): step p50 23 / p95 57 / p99 66, late p99 max 425 ms, interest p99 39,
pack 14, near cell 13/42, near held 19/100, far 41/135, mailbox 30, send 44; recovers by
row 150 (late 77, then 2). Shutdown close storm rows 182–185 (pairs 2.36e7, slot_replace
15–160, pack 58, late 2.7 s) runs after the bot recorded PASS and is excluded as usual.

**Reading.** The profile matches the plan's two-phase picture: steady 19–20k is near/interest
bound (`BuildNearBanded` self time, near-held ~19–21 ms p50 summed CPU/tick; far secondary),
and the 60 s hotspot/join transit doubles near/far and raises pack and sendmmsg; the
profiled 20k minute fails as schedule slip under profiler overhead, while the same binary
unprofiled passes 20k with only the 425 ms pulse. Do not treat this profile as a new lock.
Next useful capture: Timeline through a **full** 19.5k/20k fail minute (to distinguish
schedule slip from a work spike across the whole window); the telemetry-on alignment above is
already recorded for the 18k/19k/20k windows.

## Next-chat prompt — near-held/interest and transit after the Timeline profile (2026-12-21)

> **For the next session:** keep the `MSG_WAITFORONE` recvmmsg fix, classified/staged stripe walk, bitmap stamp, grid STATE, chunk 16, steady near tick, and `recvmmsg` ingress. The Timeline profile puts settled 19–20k on near/interest (`BuildNearBanded` self time; near-held ~19–21 ms p50 CPU/tick, near cell ~13) with pack and `sendmmsg` quiet; the 60 s join/transit pulse spikes near-held, pack, and `sendmmsg`. One lever at a time; no terrain/spawn/wire/rules changes.

```text
Read submissions/fantasy-mmo-pilotMike/PerformancePlan.md and follow it (2026-12-21
sections first, including the dotTrace Timeline profile and the 18k/19k/20k alignment
cliff). v1 history is docs/PerformancePlan-v1.md. Plan.md wins on architecture and
the wire format.
Logs are in submissions/fantasy-mmo-pilotMike/tmp/perf/ (local only, gitignored).
Read tick stats with submissions/fantasy-mmo-pilotMike/tools/ticklog.py.
Do not write a new regex for those lines.

State: branch perf/runs after 190fa6a (publish/FantasyPilotMike built from it at 23:12).
Seven items in the tree, dotnet test 181/181:
1. Steady-state near-tick fast path.
2. InterestChunk 64 -> 16.
3. Grid-ordered STATE records (only interest/STATE path).
4. Linux recvmmsg(64) ingress batching with MSG_WAITFORONE (fix 7a00cb7; without it
   the 200-bot conformance check failed input p95 ~1s).
5. Stripe bitmap stamp (PortScratch.SeenBits).
6. Stripe keep-walk classification/band staging (KeepMasks, tight cell pruning,
   PortScratch.BandStage, FillBandsHits, leftover-skip LEAVE walk; World.LegacyStripe
   seam + StripeDifferentialTests + FantasyPilotMikeBenchmarks --stripe-probe).
7. No new perf lever beyond 6.
Conformance `tide-bot --mode check` is CONFORMANT (input p95 45 ms, vis 100%, odds PASS).
Scoring terrain.txt is open-pads (ADR-017).

Evidence:
- 18k-start telemetry-off ramps (seed 42, 8-core pin, on AC): f5d8c2e, 3b6d65d and
  7a00cb7/190fa6a all pass 18k-21k (21k 9/19/25, input p95 92, tie-break 45 580;
  no regression from the stripe walk or MSG_WAITFORONE).
- Official-shape local sim (tmp/perf/run-official-sim.sh, drive.sh flow, seed 572516169):
  check CONFORMANT, ramp 18 500 (19k FAIL 10/200/250; 18.5k PASS 7/18/24), holds 18 500
  FAIL 9/275/596, 17 500 FAIL 10/33/154 (tick p99 only), 16 500 PASS 10/24/33 (input 85,
  tie-break 44 436). Official-style score 16 500; recurring 60 s transit is the wall.
- dotTrace Timeline (profiled ramp 19k, publish 190fa6a, 235.6 s, /home/michael-dileo/
  FantasyPilotMike - [2026-12-20 23-21-03].dtp): 18k PASS 11/19/23 (input 65), 19k PASS
  16/28/69 (85), 20k FAIL 13/1011/1078 (125), 19.5k half FAIL 13/1330/1400 (134), vis 100%.
  Running ms/wall-s: ClockLoop 566/624/927, SnapshotAndPack 1148/1523/2649, BuildNearBanded
  own 338/460/832, PackSession 270/268/555, sendmmsg 159/220/1201 (19k/20k late/19.5k tip).
  GC ~0; no exception/contention intervals; RecvMmsg ~47-49% of Running; BuildNearBanded
  almost all self time (~12.2 of 13.0 s at tip); ScanNear/KeepBand small; far secondary;
  BuildNearSteady other path. Settled 20k fail is schedule slip/contention on 8 pinned
  cores under profiler overhead, not pack/egress/GC.
- Same-binary telemetry-on cliff cliff-prof-align (START=18000 MAX=20000, warmup 89 ms):
  18k PASS 16/31/38 (input 73), 19k PASS 15/27/35 (82), 20k PASS 9/24/35 (87), score 20 000,
  odds PASS, vis 100%. 20k pulse rows 121-150: pairs max 2.04e7, step 23/57/66 p50/95/99,
  late max 425 ms, interest 39, pack 14, near cell 13/42, near held 19/100, far 41/135,
  mailbox 30, send 44; recovers row 150. Steady 20k rows 151-179: pairs 1.25e7, step
  22/28/34, interest 19, pack 6, near held 19/66, far 41/65, mailbox 18, send 24.
Helper scripts tmp/perf/run-cliff-openpads.sh (env NAME START MAX, telemetry on),
tmp/perf/run-ramp-off.sh (telemetry off) and tmp/perf/run-ramp-off-18k.sh (START/MAX,
telemetry off, on AC check) are gitignored; recreate from the PerformancePlan "How to
run" shape if missing. One ramp at a time; check `ss -lunp | grep :70` is free and `ps`
shows no FantasyPilotMike / tide-bot / dotnet test / burns on CPUs 0-7 before starting.
AC online must be 1; note warmup (~80-90 ms clean).

Goal A (one lever):
- Primary candidate now: AOI near-tick held/edge pass (`BuildNearBanded` self time; near
  held p50 19-21 ms CPU/tick steady, p99 100 in the 20k pulse; near cell p50 13, p99 42).
  Options: near-tick membership bitmap (SeenBits-style) instead of int[] Stamp for the
  banded mark/scan/edge test, or a lower-cost encounter/edge pass, keeping 150/155
  hysteresis, same-tick LEAVE, near-prefix 255-cap, F-SnapshotOmit/F-FarSkip/F-Leave/
  F-Info/F-Window semantics, visible order and wire unchanged. Differential fixture first
  (StripeDifferentialTests style), A/B in FantasyPilotMikeBenchmarks before a ramp.
- Alternative: transport during transit (sendmmsg 220 -> 1201 ms/s at the 19.5k tip;
  mailbox 30 / send 44 in the 20k pulse): setup.sh sysctl set that does NOT replace
  ENA/root mq with single-queue fq, or UDP_SEGMENT/GSO only after a loopback fixture
  shows the cost drops without wire/255-datagram changes.
- Check with one 8-core telemetry-on cliff (START=18000 MAX=21000 via
  tmp/perf/run-cliff-openpads.sh) and, if it moves the transit, one 18k-start telemetry-off
  ramp or a short official-sim hold check (RAMP_START=17000 in tmp/perf/run-official-sim.sh;
  full hold only for a candidate that moves numbers). Do not retry closed v1 levers or
  tune a lever that makes 18k fail; revert nothing that makes 18k fail.

Goal B (only after A is measured):
- If the profiled 20k fail is reproduced in an unprofiled run or a full fail-minute
  Timeline shows a work spike, capture Timeline through the full 19.5k/20k fail minute and
  read `near_held`/mailbox/`late_ms` from the aligned telemetry windows. Spawn/hotspot/
  terrain stay frozen; no Track D/native rewrite.

Do NOT in this session:
- Do not edit terrain.txt, TerrainMap.cs, DrawUniformSpawn, HotspotPath, the wire,
  boss anchors, presents, web/, or game rules.
- Do not run two ramps at once. Leave no burn loops or background dotnet/test processes
  running on CPUs 0-7. Do not commit tmp/perf logs. Update PerformancePlan.md with numbers
  and the next prompt; update Plan.md in the same change if a decision moves.
```

## 2026-12-21 late night — near-tick edge pass with id-indexed position (Pos)

One lever on the near (non-stripe) tick, following the Timeline profile (`BuildNearBanded`
self time, near held p50 19–21 ms CPU/tick steady, p99 ~100 in the 20k pulse):

- **`World.PosById` (`Pos[]`, `{ float X; float Y; }`, 8 bytes/id)** is written once per tick
  in `SpatialIndex.RebuildGrid` from the same SoA position the grid records copy. The near
  held/edge passes (`InterestView.BuildNearSteady`, `KeepEdge`, and the `DropGeneration != 0`
  branch of `BuildNearBanded`) test held ids against `PosById[id]` directly instead of
  `SlotOf[id]` → `Soa.X/Y[slot]`, removing the id → slot indirection and one array load.
  The closing-tick fallback checks `world.IsDropped(id)` for the same DropStamp ids
  `LeavesView` drops (visible rows are already checked at stripe time), then the same 155
  distance test, so LEAVE order and output are unchanged. 150/155 hysteresis, same-tick
  LEAVE, near-prefix 255-cap, `FarOwed`, INFO/LEAVE order, and the wire are unchanged.
- `PortScratch.Stamp` is now `byte[]` with a 126-generation tag cycle (cleared only at wrap)
  instead of `int[]` with an `int.MaxValue` generation. Measured alone in the near probe,
  the byte tag did not move the numbers (20k steady held 9.61 → 9.62, banded 15.72 →
  15.79 ms); the gain is from `PosById`. Both are in the tree.
- New benchmark probe `FantasyPilotMikeBenchmarks --near-probe [counts]` (`NearWalkProbe`)
  times settled steady near ticks and forced banded near ticks (teleport forces one full
  walk, then three banded ticks). `dotnet test` **181/181** green (no test changes
  needed; `StripeDifferentialTests` stays green and `--stripe-probe` is unchanged).

**Near probe (`taskset -c 0-7`, settled disc, 5 rounds, median):**

| Bots | Path | step ms | near CPU ms | near cell ms | near held ms |
|---:|---|---:|---:|---:|---:|
| 12 000 | steady before → after | 8.06 → 8.72 | 10.53 → 9.99 | 5.74 → 6.03 | 3.59 → 2.72 |
| 12 000 | banded before → after | 10.66 → 11.33 | 32.26 → 33.01 | 12.20 → 12.46 | 18.82 → 19.56 |
| 16 000 | steady before → after | 11.29 → 11.64 | 17.41 → 15.85 | 9.51 → 9.51 | 6.26 → 4.71 |
| 16 000 | banded before → after | 12.20 → 12.04 | 23.52 → 21.01 | 11.30 → 11.05 | 10.44 → 8.08 |
| 20 000 | steady before → after | 16.18 → 16.01 | 25.64 → 22.89 | 13.79 → 13.64 | 9.61 → 6.88 |
| 20 000 | banded before → after | 16.80 → 16.91 | 34.16 → 30.16 | 16.06 → 15.84 | 15.72 → 11.88 |

The 12k banded row is noisy (5 rounds; 12k banded flipped between 18.8 and 19.6 across
runs). `--stripe-probe 16000 20000` is unchanged (classified far 26.34 / 39.25 ms, near CPU
16.36 / 23.60 ms). The `Pos` struct has the same layout as an interleaved float pair.

**Telemetry-on cliff `cliff-nearpos` (`START=18000 MAX=21000`, on AC, warmup 178 ms):**

| Players | Result | Tick jitter p50/p95/p99 | Input p95 |
|---:|---|---:|---:|
| 18 000 | PASS | 16/29/36 | 73 |
| 19 000 | PASS | 15/27/35 | 82 |
| 20 000 | PASS | 8/17/24 | 85 |
| 21 000 | PASS | 8/17/24 | 89 |

Score **21 000**, tie-break **43 827 B/player/s**, odds PASS, vis 100%. 21k transit rows
(`ticklog.py climb`): pairs 1.98e7–2.22e7, step 21–23/62–68, late 129–575 ms, **near held
13–15 (p99 57–79)** vs 20–21 (p99 103) on `cliff-stripewalk`, far 37–41/118–145 (was
41/139), interest 32–41 (was 43), pack 12–14, mailbox 28–31, send 38–44. The transit
near-held cost is down; shutdown close storm rows again excluded by `--slot-max 0`.

**Telemetry-off 18k-start ramp `ramp18-nearpos2` (clean repeat; 8-core pin, seed 42, on AC,
warmup 93 ms):** 18k PASS 16/30/36 (input 73), 19k PASS 14/28/37 (82), 20k PASS 8/18/25
(86), 21k PASS 9/19/26 (92), vis 100%, odds PASS. Score **21 000**, tie-break
**44 430 B/player/s**. Matches the `7a00cb7`/`f5d8c2e` 18k-start ramps (no regression).
The first run `ramp18-nearpos` (warmup 71 ms) passed 21k too but showed a host-noise
jitter spike (20k 8/22/37, 21k 9/30/40, tie-break 44 078); the repeat cleared it.

**Keep the lever.** The near held pass drops ~1.8–3.8 ms CPU/tick at 16–20k in the probe
and near held p50 in the 21k pulse falls from 20–21 to 13–15 ms. Transit wall unchanged in
tier (telemetry-off 18k-start ramps still pass to 21k; the 14k-start/300 s hold walls are
the next gate).

## Next-chat prompt — near-held lever kept; hold/transit verification (2026-12-21 late night)

> **For the next session:** keep the id-indexed `Pos` near-edge pass, `byte[]` stamp tag, `MSG_WAITFORONE` recvmmsg, classified/staged stripe walk, bitmap stamp, grid STATE, chunk 16, steady near tick, and `recvmmsg` ingress. Near-held transit cost is down; the remaining gates are the 14k-start telemetry-off transit (19k) and the 5-minute official-shape hold (17.5k/16.5k). One lever at a time; no terrain/spawn/wire/rules changes.

```text
Read submissions/fantasy-mmo-pilotMike/PerformancePlan.md and follow it (2026-12-21
late-night and early-morning sections first). v1 history is docs/PerformancePlan-v1.md.
Plan.md wins on architecture and the wire format.
Logs are in submissions/fantasy-mmo-pilotMike/tmp/perf/ (local only, gitignored).
Read tick stats with submissions/fantasy-mmo-pilotMike/tools/ticklog.py.
Do not write a new regex for those lines.

State: branch perf/runs with uncommitted near-tick changes on top of 190fa6a (publish/
FantasyPilotMike built from them at 00:00; dotnet test 181/181):
1. Steady-state near-tick fast path.
2. InterestChunk 64 -> 16.
3. Grid-ordered STATE records (only interest/STATE path).
4. Linux recvmmsg(64) ingress batching with MSG_WAITFORONE.
5. Stripe bitmap stamp (PortScratch.SeenBits).
6. Stripe keep-walk classification/band staging.
7. Near-tick id-indexed position: World.PosById (Pos[] { float X, Y } written in
   SpatialIndex.RebuildGrid) used by BuildNearSteady edge pass, KeepEdge, and the
   DropGeneration != 0 fallback; PortScratch.Stamp byte[] with 126-generation tag cycle.
   NearWalkProbe (--near-probe) added; wire/visible order/semantics unchanged.
Conformance `tide-bot --mode check` was CONFORMANT at 7a00cb7, not rerun after 7.
Scoring terrain.txt is open-pads (ADR-017).

Evidence:
- Near probe (settled disc): 20k steady near held 9.61 -> 6.88 ms CPU/tick, banded
  15.72 -> 11.88; 16k steady 6.26 -> 4.71, banded 10.44 -> 8.08. byte[] tag alone did
  not move numbers; PosById is the gain.
- Telemetry-on cliff cliff-nearpos (START=18000 MAX=21000, on AC, warmup 178 ms):
  18k PASS 16/29/36 (input 73), 19k 15/27/35 (82), 20k 8/17/24 (85), 21k 8/17/24 (89),
  score 21 000, tie-break 43 827, vis 100%, odds PASS. 21k transit rows: near held
  13-15 (p99 57-79) vs 20-21 (p99 103) on cliff-stripewalk; far 37-41/118-145; interest
  32-41; pack 12-14; mailbox 28-31; send 38-44.
- Telemetry-off 18k-start ramp ramp18-nearpos2 (clean, warmup 93 ms): 18k 16/30/36 (73),
  19k 14/28/37 (82), 20k 8/18/25 (86), 21k 9/19/26 (92), score 21 000, tie-break 44 430,
  vis 100%, odds PASS. First ramp18-nearpos (warmup 71 ms) also passed 21k but had a
  host-noise jitter spike (20k 8/22/37, 21k 9/30/40); the repeat cleared it.
- Prior walls: 14k-start telemetry-off ramp ramp-off-stripewalk (19k FAIL 10/131/208,
  half 18.5k FAIL 10/266/342; score 18 000, tier unchanged); official-shape local sim
  (tmp/perf/run-official-sim.sh, RAMP_START=17000) holds 18 500 FAIL 9/275/596,
  17 500 FAIL 10/33/154 (tick p99 only), 16 500 PASS 10/24/33; ramp 18 500.
Helper scripts tmp/perf/run-cliff-openpads.sh (env NAME START MAX, telemetry on),
tmp/perf/run-ramp-off.sh (telemetry off), tmp/perf/run-ramp-off-18k.sh (18k start) and
tmp/perf/run-official-sim.sh are gitignored; recreate from the PerformancePlan "How to
run" shape if missing. One ramp at a time; check `ss -lunp | grep :70` is free and `ps`
shows no FantasyPilotMike / tide-bot / dotnet test / burns on CPUs 0-7 before starting.
AC online must be 1; note the warmup (~71-93 ms clean; 178+ ms on a noisy run).

Goal A (one lever):
- Verify the near-held change on the scoring telemetry-off shape: one 14k-start ramp
  (`tmp/perf/run-ramp-off.sh` NAME=... START=14000 MAX=21000) to see whether it moves
  the 19k/18.5k transit fail, or a short official-sim hold check (RAMP_START=17000).
  Do not retune a lever that makes 18k fail; revert nothing that makes 18k fail.
- If those are unchanged, the next candidate is transport during transit (mailbox 28-31 /
  send 38-44 in the 21k pulse; Timeline tip sendmmsg 220 -> 1201 ms/s): setup.sh sysctl
  set that does NOT replace ENA/root mq with single-queue fq (rmem/wmem, udp_mem, backlog),
  or UDP_SEGMENT/GSO only after a loopback fixture shows loopback cost drops without
  changing the DATA/TICK_END wire or 255-datagram rules. Otherwise near cell scan
  (`ScanNear` 13.6 ms steady, 15.8 banded at 20k) or the join/cohort transit wave
  (near held p99 57-79, pack 12-14, send 38-44) are the remaining transit costs.

Goal B (only after A is measured):
- If a profiled 20k fail is reproduced unprofiled or a full fail-minute Timeline shows a
  work spike, capture Timeline through the full 19.5k/20k fail minute. Spawn/hotspot/
  terrain stay frozen; no Track D/native rewrite. Use FantasyPilotMikeBenchmarks
  (--near-probe, --stripe-probe) for quick A/B before a ramp.

Do NOT in this session:
- Do not edit terrain.txt, TerrainMap.cs, DrawUniformSpawn, HotspotPath, the wire,
  boss anchors, presents, web/, or game rules.
- Do not run two ramps at once. Leave no burn loops or background dotnet/test processes
  running on CPUs 0-7. Do not commit tmp/perf logs. Update PerformancePlan.md with numbers
  and the next prompt; update Plan.md in the same change if a decision moves.
```

## 2026-12-21 late night — near-held verification on scoring shapes and dense-crowd hold telemetry

Goal A verified the committed near-held lever (`147e845`: id-indexed `World.PosById` edge pass,
`byte[]` stamp tag, `--near-probe`) on the scoring telemetry-off 14k-start ramp and on the
official-shape 17 500 hold, and a telemetry-on 300 s hold showed what the failing minutes are
made of. **No new lever landed this session; the near-held lever stays.**

Semantics/perf sanity (`cliff-stripewalk` vs `cliff-nearpos`, same seed 42, START=18000): visible
work is unchanged (pairs/state medians 18k 0.34/0.12 vs 0.33/0.12M, 19k 6.58/2.28 vs 6.46/2.25,
20k 12.18/4.20 vs 12.03/4.16, 21k 13.51/4.67 vs 13.33/4.60), and near held CPU is lower (19k
9 -> 7, 20k 19 -> 14, 21k 21 -> 16 ms p50; near total 22 -> 20, 36 -> 31, 40 -> 34).

**Telemetry-off 14k-start ramp (seed 42, 8-core pin, on AC, published R2R 147e845):**

| Run | 18k | 19k | 20k | half | Score / tie-break |
|---|---:|---:|---:|---:|---|
| `ramp-off-stripewalk` (prior baseline, 7a00cb7) | PASS 8/20/27 (93) | FAIL 10/131/208 (105) | — | 18.5k FAIL 10/266/342 (109) | **18 000** / 50 624 |
| `ramp14-nearpos` (00:19; leaked sandbox server on CPUs 0-7) | PASS 8/19/27 (81) | PASS 11/27/37 (91) | FAIL 10/338/428 (109) | 19.5k FAIL 9/192/256 (100) | 19 000 / 51 024 |
| `ramp14-nearpos-clean` (01:00, clean host, hot: z5/pkg 100°C, f4/f8 ~2.6 GHz) | PASS 11/21/27 (88) | **FAIL 2001/2001/2001 (155), missed 8.96%** | — | 18.5k **FAIL 2001/2001/2001 (161), missed 14.18%** | **18 000** / 53 463 |

The clean repeat does **not** move the 14k-start tier (18 000, same as stripewalk); its failure
is the 2001 ms / missed-tick collapse below, not the old 131/208 shape. The first run scored
19 000 while a stray sandboxed `./FantasyPilotMike` (empty world, ~4% of one core, CPUs 0-7)
was running; it was missed because the server cmdline is `./FantasyPilotMike` (no `publish/`
path), and was killed at 00:39. `run-ramp-off.sh` does not pass `--bot-seed`, so each ramp draws
a random bot seed; treat the 19k PASS/20k FAIL as run variance, not a moved wall. The prior
18k-start `ramp18-nearpos2` still passes 21k (9/19/26, input 92, tie-break 44 430). Do not
revert the lever.

**Official-shape 17 500 hold (seed 572516169, bot-seed 1038763201, fresh server via `run.sh`,
8-core pin, Production unless noted):**

| Run | Result | Tick p50/p95/p99 | Input p95/p99 | Notes |
|---|---|---:|---:|---|
| prior `official-sim` hold17500 (7a00cb7, earlier) | FAIL | 10/33/154 | 92/— | bps 47 811; hold16500 PASS 10/24/33 (85), bps 44 436 |
| `hold17500-nearpos` (00:29, leaked server) | FAIL | 12/1091/1719 | 108/— | bps 56 992 |
| `hold17500-nearpos2` (00:40, clean, telemetry off) | FAIL | 20/2001/2001 | 170/206 | missed ticks 9.41%, `udp_dup_rel` 7 479 651, connects 876, bps 64 838 |
| `hold17500-debug` (00:47, telemetry on, **instant** warmup, 90 s judged) | **PASS** | 15/30/37 | 80/89 | vis 100%, missed 0; pairs ~10.2M, bytes/s 0.96 GB/s; step 20/25/29 |
| `hold17500-on300` (00:50, telemetry on, ramp warmup 17k->17.5k, 300 s judged) | FAIL | 18/2001/2001 | 125/151 | `udp_dup_rel` 6 630 976; bps 67 666 |

**What the telemetry-on 300 s hold shows (judged rows 74–373; percentiles over 512 ticks):**
- Server phases under load: `step` p50 med 27 / p95 50 / max 52; step p95 med 47.5 / max 67;
  step p99 med 53.5 / max 76; `late_ms` p99 med 824 / max 2952; `drain` p99 max 31;
  `interest` p99 med 33 / max 50; `pack` p99 med 9 / max 16; `near_cpu` p50 med 38 / max 81
  (cell med 18 / max 35; held med 16 / max 37); `far_cpu` p50 med 53 / max 100;
  `egress_mb` p99 med 19 / max 47; `send` p99 med 25 / max 54; `slot_replace` max 8;
  `snapshot_omit` 0; `gc_pause` max 21.9 ms, gen2 0; pauses/move_drop 0.
- Workload bursts: dense-crowd runs with pairs >15M occur every ~60 s for 5–9 s (4 runs in
  the 300 s); peaks pairs 18.09M, state 8.49M, `dgram_rel` 325k/s, dgrams/s 1.74M,
  bytes/s 1.825 GB/s (~104 KB/player/s and ~99 dgrams/player/s at 17.5k in the peak second;
  judge averages 67.7 KB, ~56 dgrams/player/s, under the 100 KB / 100 datagram line).
  Near/far CPU roughly doubles during these bursts, interest wall p99 hits 50 ms, average
  tick time exceeds 50 ms for the burst, and lateness accumulates to ~2–3 s. The 512-tick
  (25.6 s) window keeps the peak visible after pairs drop; rows with step p50 >=45: 53/300,
  late >100: 194/300. The bot sees tick jitter clamped at 2001 ms and missed ticks; the
  90 s instant-warmup run never reached a pairs >10.2M burst and passed.
- Host caveat: this laptop hits 100°C under sustained 16-core load; E-cores settle ~2.6 GHz
  on long runs vs ~3.4 GHz on the 90 s run (freq logs in `tmp/perf/*-freq.txt`, ~20–25%
  slower). Short cliffs and 18k-start ramps (<=4 min) run at the higher clock; 5-min holds
  and 14k-start ramps run hot. Treat local hold/14k-ramp numbers as a hot-host floor.
  A rough accounting: server telemetry sent ~402.5M dgrams / 364.6 GB over 374 logged s while
  the bot reported 373.5M dgrams / 355.2 GB across the run (windows differ slightly; receiver
  loss is consistent with the missed ticks and duplicate reliable traffic).

**Reading.** The near-held lever is verified and kept (probe, cliff, 18k-start ramp all
improved or unchanged), but it does not move the scoring tier on this host. The remaining
hold wall is dense-crowd tick time: pairs 17–18M / state 8.5M double near+far CPU, interest
wall p99 reaches 50 ms, and `step` averages above the 50 ms budget for 5–9 s bursts so
lateness accumulates. Egress is not the bottleneck in these runs (slot_replace ~0,
mailbox/send within budget). Peak output briefly crosses the 100 KB/player/s line (~104 KB
in the burst second), close to the load-generator overload-attribution line.

## Next-chat prompt — dense-crowd tick time after near-held verification (2026-12-21 late night)

> **For the next session:** keep `147e845` (`Pos` near edge pass, `byte[]` stamp, `--near-probe`), `MSG_WAITFORONE` recvmmsg, classified/staged stripe walk, bitmap stamp, grid STATE, chunk 16, steady near tick, and `recvmmsg` ingress. Near-held verification on the 14k-start telemetry-off ramp is unchanged at 18 000 (clean repeat; first run's 19 000 is variance/leaked-process caveat) and the 17 500 hold fails on dense-crowd tick time (step >50 ms for 5–9 s bursts every minute; pairs 17–18M, far CPU 100 ms p50 peak, near 81 with cell 35/held 37, interest p99 50 ms; egress mailbox/send fine). Reduce the dense-crowd near/far tick cost (or trim burst bytes) so a 17 500 hold passes; one lever at a time, no terrain/spawn/wire/rules changes.

```text
Read submissions/fantasy-mmo-pilotMike/PerformancePlan.md and follow it (2026-12-21
late-night sections first). v1 history is docs/PerformancePlan-v1.md.
Plan.md wins on architecture and the wire format.
Logs are in submissions/fantasy-mmo-pilotMike/tmp/perf/ (local only, gitignored).
Read tick stats with submissions/fantasy-mmo-pilotMike/tools/ticklog.py.
Do not write a new regex for those lines.

State: branch perf/runs at 147e845 (nearpos committed; publish/FantasyPilotMike built from it
at 00:00; dotnet test 181/181 at 147e845). Levers in the tree:
1. Steady-state near-tick fast path.
2. InterestChunk 64 -> 16.
3. Grid-ordered STATE records (only interest/STATE path).
4. Linux recvmmsg(64) ingress batching with MSG_WAITFORONE.
5. Stripe bitmap stamp (PortScratch.SeenBits).
6. Stripe keep-walk classification/band staging.
7. Near-tick id-indexed position: World.PosById (Pos[] { float X, Y } written in
   SpatialIndex.RebuildGrid) used by BuildNearSteady edge pass, KeepEdge, and the
   DropGeneration != 0 fallback; PortScratch.Stamp byte[] with 126-generation tag cycle;
   NearWalkProbe (--near-probe). Conformance was CONFORMANT at 7a00cb7; not rerun after 7
   (semantics unchanged; StripeDifferentialTests green). Scoring terrain.txt is open-pads.

Evidence:
- Near-held verification: cliff-stripewalk vs cliff-nearpos visible work equal
  (pairs/state medians match), near held 9->7 (19k), 19->14 (20k), 21->16 (21k) ms p50.
  14k-start telemetry-off ramp clean repeat ramp14-nearpos-clean: 14k-18k PASS (18k
  11/21/27, input 88), 19k FAIL 2001/2001/2001 (input 155, missed 8.96%, chasers 0%),
  18.5k half FAIL 2001/2001/2001 (161, missed 14.18%), score 18 000, tie-break 53 463.
  First run ramp14-nearpos (leaked sandboxed ./FantasyPilotMike on CPUs 0-7; killed 00:39)
  scored 19 000 (19k PASS 11/27/37 input 91; 20k FAIL 10/338/428; 19.5k half 9/192/256).
  ramp-off-stripewalk baseline was 18 000 (19k 10/131/208; 18.5k 10/266/342).
  ramp18-nearpos2 (18k start) still passes 21k (9/19/26, input 92, tie 44 430). run-ramp-off
  randomizes --bot-seed, so 19k pass/fail varies run to run.
- Official-shape hold 17 500 (seed 572516169, bot-seed 1038763201): hold17500-nearpos2
  (clean telemetry off) FAIL 20/2001/2001, input 170/206, missed 9.41%, udp_dup_rel 7.48M,
  bps 64 838. hold17500-debug (telemetry on, instant warmup, 90 s) PASS 15/30/37, input 80,
  vis 100%, missed 0, pairs 10.2M, bytes/s 0.96GB/s, step 20/25/29. hold17500-on300
  (telemetry on, ramp warmup, 300 s) FAIL 18/2001/2001, input 125/151, udp_dup_rel 6.63M.
  on300 tail: step p50 med 27 max 52, p95 med 47.5 max 67, p99 med 53.5 max 76; late p99
  med 824 max 2952; interest p99 med 33 max 50; pack p99 med 9 max 16; near p50 med 38 max
  81 (cell 18/35, held 16/37); far p50 med 53 max 100; mb p99 med 19 max 47; send p99 med
  25 max 54; slot_replace max 8; snapshot_omit 0; gc max 21.9, gen2 0; pauses/move_drop 0.
  Dense bursts pairs>15M (max 18.09M), state max 8.49M, dgram_rel max 325k/s, dgrams/s max
  1.74M, bytes/s max 1.825GB/s (104KB / 99 dgrams per player per second at 17.5k peak;
  averages 67.7KB / 56). Bursts last 5-9 s every ~60 s; step p50>=45 in 53/300 s, late>100
  in 194/300 s. Host hits 100C and E-cores settle ~2.6GHz on long runs vs ~3.4GHz short
  (tmp/perf/*-freq.txt); 90 s instant run never hit a dense burst and passed.
- Prior wall reference: earlier official-sim hold17500 (7a00cb7) was 10/33/154 input 92,
  bps 47 811; hold16500 PASS 10/24/33 input 85, bps 44 436.
Helper scripts tmp/perf/run-cliff-openpads.sh (telemetry on), run-ramp-off.sh (14k start,
telemetry off), run-ramp-off-18k.sh, run-official-sim.sh, and new run-hold.sh /
run-hold-debug.sh (single official-shape hold; debug adds tick telemetry + freq log) are
gitignored. One run at a time; before starting check `ss -lunp | grep ':70'` is free and
`pgrep -af FantasyPilotMike` shows no stray `./FantasyPilotMike` (pattern with `publish/`
misses it). AC online must be 1; note warmup (~70-90 ms clean; 180-200 ms noisy/hot) and
check temps/freqs (`thermal_zone5/11`, `cpufreq/scaling_cur_freq` cpu0/4/8). Long runs
heat to 100C and throttle ~20-25%; short cliffs (~4 min) do not.

Goal A (one lever, in order):
- Dense-crowd tick cost. The 17.5k hold overload is bursts (pairs 17-18M, state 8.5M)
  where near+far CPU doubles: far walk is now the largest (far p50 med 53, max 100 ms vs
  near med 38, max 81; near cell 18/35, held 16/37), interest wall p99 50 ms, step avg
  >50 ms for 5-9 s, lateness accumulates. Candidate levers: (a) far stripe keep walk
  (BuildInterest/CollectKeep) tightening/band staging/duplicate work — differential
  fixture first, A/B with `--stripe-probe`; (b) near cell scan (ScanNear) — cell/prune or
  steady-path work, A/B with `--near-probe`; (c) trim the dense-burst state/reliable byte
  count while keeping 5 Hz far, 20 Hz near, hysteresis, 255-cap, F-* semantics and wire
  unchanged. Keep egress in mind only after CPU: mailbox 47 / send 54 p99 max, slot_replace
  ~0, so transport is not the first bottleneck here; setup.sh sysctl/GSO remains a later
  candidate (no single-queue fq replacement).
- Verify with `--near-probe`/`--stripe-probe`, then a short telemetry-on hold
  (`WARMUP=ramp SECS=300` via run-hold-debug.sh, freq log on) or a telemetry-on cliff, and
  only then one official-shape hold/ramp. Note the peak second is ~104 KB/player/s, near
  the 100 KB / 100-datagram overload-attribution line; keep an eye on it. Do not retune a
  lever that makes 18k fail; revert nothing that makes 18k fail.

Goal B (only after A is measured):
- If a profiled/unprofiled 20k fail is reproduced (ramp14-nearpos had 20k FAIL 10/338/428
  with the leaked server; clean ramp collapsed at 19k), or a full fail-minute Timeline
  shows a work spike, capture Timeline through the full 19.5k/20k fail minute. The on300
  telemetry already covers a full failing 300 s hold; spawn/hotspot/terrain stay frozen.

Do NOT in this session:
- Do not edit terrain.txt, TerrainMap.cs, DrawUniformSpawn, HotspotPath, the wire,
  boss anchors, presents, web/, or game rules.
- Do not run two ramps at once. Leave no burn loops or background dotnet/test processes
  running on CPUs 0-7. Kill stray FantasyPilotMike processes. Do not commit tmp/perf logs.
  Update PerformancePlan.md with numbers and the next prompt; update Plan.md in the same
  change if a decision moves.
```

## 2026-12-21 morning — near-tick fast path: disc cull, bulk near scans, AVX2 edge, GridPosById, localized join steady

One lever on the non-stripe near tick (the dense-burst `BuildNearBanded`/`BuildNearSteady`
cost from the 300 s hold telemetry), plus a small far-kernel trim. Semantics unchanged:
150/155 hysteresis, same-tick LEAVE, near-prefix 255-cap, `FarOwed`, INFO/LEAVE/STATE order,
and the wire are untouched. `dotnet test` **181/181** green; `StripeDifferentialTests` green.

- **Near disc cull + bulk near scans (`DistanceScanner.ScanNearSteady`, new `ScanNearBanded`)**:
  rows/columns are culled to the 50-unit disc before walking cells (same 0.05 slack as the
  stripe walk), and near hits append grid positions in bulk against a local state count with
  per-cell capacity reserve instead of the per-hit `AppendStateGrid` bounds/field chain. The
  banded (`copyIds: false`) path keeps the generation-tag INFO check and stamp write, and the
  full (`copyIds: true`) path keeps the existing `NearHit` loop. Steady/banded scans pass the
  observer's `Spatial.GridPos[selfSlot]` instead of loading `Items[index] == selfSlot`.
- **AVX2 edge pass (`InterestView.KeepEdgeByPos`)**: the steady edge pass and the drop-free
  banded `KeepEdge` share one AVX2 gather distance kernel over `PosById` that copies the
  kept block and skips writeback when a block has no leaves, with scalar fallbacks for
  tails, out-of-range ids, leaves, and non-AVX2 hosts. Banded edge ids were never near hits
  (geometry: core band 123.5 + 3 ticks x 10 u/tick still > 50), so the old stamp skip cannot
  fire there. The `DropGeneration != 0` and `FarOwed` edges keep the ordered scalar loop.
- **`World.GridPosById` (`ushort[]`, sentinel `NoGridPos`)**: written beside `PosById` in
  `SpatialIndex.RebuildGrid` (non-welcomed rows and removed ids get the sentinel), so
  `InterestView.AppendStateForId` resolves owed near repayments with one id-indexed load
  instead of `SlotOf[id] -> Spatial.GridPos[slot]`.
- **Localized recent-join steady fallback (`World._recentJoins`, `HasRecentJoinNear`)**:
  the steady near tick no longer turns off globally for four ticks after any join. Only an
  observer whose near disc currently contains a player welcomed in the last four ticks
  takes `BuildNearBanded`; joins elsewhere leave the observer steady, and a join wave (>16
  recent joins) falls back to banded for everyone as before. Bot reconnects (~2-3/s in a
  hold) were keeping ~45-50% of all near calls banded before this.
- **Far kernel trim (`KeepMasks` enter mask)**: `KeepMasks` drops the 150-radius compare;
  the rare unseen-id enter check is scalar on `GridX/GridY` (same multiply/add, NaN enters).
  Probe far CPU is unchanged within noise; the kernel is one compare lighter.

**Near probe (`taskset -c 0-7`, settled disc, 5 rounds, median; before = `cfab6de`, after = this change):**

| Bots | Path | near CPU ms before → after | near cell ms before → after | near held ms before → after |
|---:|---|---:|---:|---:|
| 12 000 | steady | 10.33 → 8.17 | 6.00 → 5.04 | 2.91 → 1.92 |
| 16 000 | steady | 17.55 → 13.16 | 10.70 → 8.36 | 5.04 → 3.08 |
| 20 000 | steady | 23.06 → 19.30 | 13.67 → 12.19 | 6.92 → 4.53 |
| 16 000 | banded | 22.22 → 16.78 | 11.20 → 9.10 | 9.11 → 5.88 |
| 20 000 | banded | 30.51 → 24.31 | 15.81 → 13.07 | 11.91 → 8.69 |

The 12k banded row is too noisy to read (it has flipped 18-33 ms held across runs).
`--stripe-probe 16000 20000` classified: 20k step 15.57 → 15.67 ms, pack 4.51 → 4.74,
far CPU 38.51 → 39.65 (noise), near CPU 22.82 → 19.00; 16k far 25.73 → 26.23, near
15.89 → 13.37. Pairs/state match legacy exactly.

**Telemetry-on diagnostic holds (not scores; `run-hold-debug.sh`, seed 572516169, bot-seed
1038763201, COUNT=17500, START=17000, WARMUP=ramp, SECS=300):**

| Run | Tick jitter p50/p95/p99 | Input p95 | Burst notes |
|---|---:|---:|---|
| `hold-diag` (steady prune/bulk + AVX2 steady edge only, before localized joins) | FAIL 11/29/116 | 91 | pairs 17-18.7M: step p50 22, late max 135 ms; near CPU p50 28-35 (cell 14-16, held 8-16), far 45-48; `diag_steady` mean 118k/s, `diag_banded` mean 130k/s, `diag_owed` mean 600/s; host t5 65-69C, f0 ~4.0GHz |
| `hold-diag2` (this full near-tick change) | FAIL 11/28/275 | 89 | pairs 17-18.7M: dense near CPU p50 med 19 max 20 (cell 10, held 5), far med 45 max 47, pack p99 max 19, mailbox 47, send 48, late max 600 ms; `diag_steady` mean 216k/s, `diag_banded` mean 32k/s (was 130k), `diag_owed` mean 323/s (max 21k, owed_vis 23.2M in a burst second); host hotter t5 91-98C, f0 2.4-4.2GHz |

The diagnostic counters were temporary and are removed. Both diagnostic runs report
missed 0, drops 0, visibility 100%; diag2's run-wide p99 is host-heat noise (its dense
`step_ms_p50` is 21-22 ms and the near CPU counters fell ~45% vs diag1), and global join
disablement is gone: reconnects no longer flip half the near calls to banded. `FarOwed`
repayments still appear in hot seconds (egress claim latency), and `diag_banded` still has
a ~17% tail from `DropGeneration != 0` closing ticks.

**Official-shape 17 500 hold (`run-hold.sh`, fresh server via `run.sh`, Production, telemetry
off, 8-core pin, seed 572516169, bot-seed 1038763201, 300 s judged):**

| Run | Result | Tick p50/p95/p99 | Input p95/p99 | Notes |
|---|---|---:|---:|---|
| prior `hold17500-nearpos2` | FAIL | 20/2001/2001 | 170/206 | missed 9.41%, `udp_dup_rel` 7.48M, bps 64 838 |
| prior `hold17500-on300` (telemetry on) | FAIL | 18/2001/2001 | 125/151 | `udp_dup_rel` 6.63M, bps 67 666 |
| **`hold17500-nearscan` (this change)** | **PASS** | **10/24/34** | **87/97** | vis 100%, missed 0, drops 0, `udp_dup_rel` 101 459, bps 63 206, tie-break **55 228** |

Score **17 500** (step score 17 500; highest passing step). Host thermal caveat: `run-hold.sh`
does not log temps/freqs, and the prior 17 500 fails were on a hot host (on300 hit 100C);
this run followed ~4 minutes after `hold-diag2`, so treat it as a local pass, not a
thermal-controlled lock. It is the first local 17 500 hold pass in this plan.

**Keep the lever.** Near-tick CPU is down ~17-20% in the probe and the banded share in a
hold dropped ~4x from localized join steady; 17 500 now passes locally. The 19 000
14k-start telemetry-off ramp and an 18 000 official-shape hold are the next walls. Far
stripe CPU (~39 ms at 20k, ~45 ms dense p50) is now the largest interest component, and
`FarOwed` claim-latency repayments still add 1-1.5M STATE records in burst seconds.

## Next-chat prompt — near-tick fast path landed; next gate 18k hold / 19k ramp

> **For the next session:** keep the near-tick fast path from this change (disc cull + bulk steady/banded scans, AVX2 `KeepEdgeByPos`, `GridPosById`, localized recent-join steady), far enter-mask trim, `147e845` `PosById` near edge, `MSG_WAITFORONE` recvmmsg, classified/staged stripe walk, bitmap stamp, grid STATE, chunk 16, steady near tick, and `recvmmsg` ingress. 17 500 official-shape hold now passes locally (10/24/34, vis 100%, missed 0); 14k-start telemetry-off transit (19k) and 18 000 hold remain the gates. Next lever: far stripe keep walk per-hit bookkeeping (`CollectKeep` seen/stage loops) or egress claim latency / `FarOwed` burst repayments; one lever at a time, no terrain/spawn/wire/rules changes.

```text
Read submissions/fantasy-mmo-pilotMike/PerformancePlan.md and follow it (2026-12-21
morning sections first). v1 history is docs/PerformancePlan-v1.md.
Plan.md wins on architecture and the wire format.
Logs are in submissions/fantasy-mmo-pilotMike/tmp/perf/ (local only, gitignored).
Read tick stats with submissions/fantasy-mmo-pilotMike/tools/ticklog.py.
Do not write a new regex for those lines.

State: branch perf/runs with this change on top of cfab6de (147e845 nearpos in history;
publish/FantasyPilotMike built from this change; dotnet test 192/192 after the
fantasy-pilotMike merge and legacy-walk removal). Levers in the tree:
1. Steady-state near-tick fast path (unchanged condition, localized recent-join steady).
2. InterestChunk 64 -> 16.
3. Grid-ordered STATE records (only interest/STATE path).
4. Linux recvmmsg(64) ingress batching with MSG_WAITFORONE.
5. Stripe bitmap stamp (PortScratch.SeenBits) and classified/staged stripe walk.
6. Near-tick id-indexed position: World.PosById (Pos[] { float X, Y }) and new
   World.GridPosById (ushort[] with NoGridPos sentinel), both written in
   SpatialIndex.RebuildGrid; near-held/edge passes use PosById; owed repayments use
   GridPosById; PortScratch.Stamp byte[] with 126-generation tag cycle.
7. Near-tick scan/held: DistanceScanner.ScanNearSteady and ScanNearBanded cull rows/cols
   to the 50-unit disc and append state grid positions in bulk (capacity reserved per
   cell); InterestView.KeepEdgeByPos AVX2 gather distance for steady and drop-free banded
   edges; World._recentJoins + HasRecentJoinNear keeps the steady near tick per observer
   unless a join in the last four ticks is inside its near disc (>16 recent joins falls
   back to banded); KeepMasks no longer computes the enter mask (scalar enter check for
   unseen ids). The legacy stripe seam (`LegacyStripe`, `CollectKeepLegacy`,
   `FillBandsLegacy`, legacy band-list arrays) is removed; one classified/staged walk
   remains. Conformance was CONFORMANT at 7a00cb7; not rerun after 6/7 (semantics
   unchanged; StripeInterestTests golden traces green; both diagnostic holds vis 100%).

Evidence:
- Near probe (taskset -c 0-7, settled disc, 5 rounds, median; cfab6de -> this change):
  20k steady near CPU 23.06 -> 19.30 (cell 13.67 -> 12.19, held 6.92 -> 4.53), banded
  30.51 -> 24.31 (cell 15.81 -> 13.07, held 11.91 -> 8.69); 16k steady 17.55 -> 13.16,
  banded 22.22 -> 16.78; 12k steady 10.33 -> 8.17 (12k banded too noisy to read).
  Stripe probe 20k: far 38.5 -> 39.6 (noise), near 22.8 -> 19.0, pack 4.5 -> 4.7,
  step 15.6 -> 15.7; pairs/state identical to legacy.
- Telemetry-on 300s diagnostics (hold-diag FAIL 11/29/116 input91; hold-diag2 FAIL
  11/28/275 input89; both missed 0/drops 0/vis 100%). diag2 is a hot-host run (t5 91-98C,
  f0 2.4-4.2GHz vs diag1 65-69C/~4.0GHz) but shows the mechanism: `diag_banded` mean
  130k -> 32k near calls/sec, `diag_steady` mean 118k -> 216k, dense near CPU p50 med
  35 -> 19 (cell 15 -> 10, held 16 -> 5), far unchanged ~45, pack p99 max 19, mailbox 47,
  send 48, dense `diag_owed` max 21k (owed_vis 23.2M in one burst second).
- Official-shape 17 500 hold hold17500-nearscan (run-hold.sh, fresh server, Production,
  telemetry off, seed 572516169, bot-seed 1038763201, 300s): PASS tick 10/24/34 input
  87/97, vis 100%, missed 0, drops 0, udp_dup_rel 101 459, bps 63 206, tie-break 55 228,
  score 17 500. Prior holds: hold17500-nearpos2 FAIL 20/2001/2001 missed 9.41%, dup7.48M,
  bps64 838; hold17500-on300 FAIL 18/2001/2001 dup6.63M. Host thermal caveat: run-hold.sh
  has no freq log and earlier fails were on a 100C host; repeat if a thermal-controlled
  number is needed.
- Still open walls: 14k-start telemetry-off ramp (ramp14-nearpos-clean 18 000; 19k/18.5k
  collapsed 2001/2001, missed 8.96%/14.18%) and an 18 000 official-shape hold (not yet run
  with this build).
Helper scripts tmp/perf/run-ramp-off.sh (telemetry off), run-hold.sh / run-hold-debug.sh
(single official-shape hold; debug adds telemetry + freq log) are gitignored. One run at a
time; before starting check `ss -lunp | grep ':70'` is free and `pgrep -af FantasyPilotMike`
shows no stray `./FantasyPilotMike` (pattern with `publish/` misses it). AC online must be
1.

Goal A (one lever, in order):
- Far stripe keep walk per-hit bookkeeping: `CollectKeep` seen-bit clear + four band-stage
  loops + `FillBands` copy are ~70% of far CPU (probe 20k far 39 ms sum for 5.0M hits,
  816k vector blocks, 6.8M lanes). Try one measured tightening (e.g. full-keep block fast
  path, staging/fill fusion, or skipping the per-hit bit write with a post-pass) with
  `--stripe-probe` (single classified-path timing), then `--near-probe`, a telemetry-on
  300s hold, and only then a ramp/hold.
- Or, only if far is measured flat: burst `FarOwed` repayments. Dense diagnostic seconds
  show `diag_owed` 12-21k near calls/sec and 12-23M owed visible records when egress claim
  latency crosses a tick (mailbox up to 49, send up to 52). Do not change the FarOwed rule
  or Pool slot semantics; measure whether an earlier/extra claim check or owed-path bulk
  append moves burst state/pack. Keep 17 500 passing.
- Verify with one 18 000 official-shape hold (`COUNT=18000 START=17000 NAME=hold18000-...`
  tmp/perf/run-hold.sh) and one 14k-start telemetry-off ramp.

Goal B (only after A is measured):
- If a profiled/unprofiled 19k transit fail persists, capture Timeline through the full
  19.5k/20k fail minute; spawn/hotspot/terrain stay frozen.

Do NOT in this session:
- Do not edit terrain.txt, TerrainMap.cs, DrawUniformSpawn, HotspotPath, the wire,
  boss anchors, presents, web/, or game rules.
- Do not run two ramps at once. Leave no burn loops or background dotnet/test processes
  running on CPUs 0-7. Kill stray FantasyPilotMike processes. Do not commit tmp/perf logs
  or tools/__pycache__. Update PerformancePlan.md with numbers and the next prompt; update
  Plan.md in the same change if a decision moves.
```
