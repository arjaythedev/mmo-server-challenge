# Phase 2 — measure, then one boss

**Window:** 2026-12-13 through 2026-12-26. **Feature freeze:** 2026-12-24. **Buffer:** 2026-12-25 and 2026-12-26.

This is the server task list. The decision is ADR-011 in [`../Plan.md`](../Plan.md). If this file and the plan disagree, the plan wins. The game catalog is [`../ChristmasGame/content.md`](../ChristmasGame/content.md). The canvas lane is [client.md](client.md). Neither of those starts boss bytes. The 2026-12-13 Kagi reply is a reference only; [kagi-search-brief.md](kagi-search-brief.md) is the prompt that produced it, not a spec.

**Gate:** per-observer packed-byte and visible-set histograms exist, and the M6.5 send cliff has been read, before any boss bytes are packed. The boss demo must not drop the local score of 3500. The 2026-12-13 laptop cliff met the histogram half of this gate. ADR-013 (2026-12-14) is the flag bits, the opcode table, and the 11-byte boss frame. A cold start at 3000 on 2026-12-14 scored 0. The follow-up the same day, `--start 2500 --step 500 --max 4000`, scored **3500**. The aimed cast and the canvas HUD may start. No send-path edit in that slice.

## Accepted

| # | Decision |
|---|---|
| P2-1 | Through Dec 16: histograms and Linux send-path evidence only. Dec 17–23: thin boss demo. Dec 24: feature freeze. |
| P2-2 | One boss entity. Its position **is** the hotspot. A new identity on each 1,200-tick jump. No other NPCs until a score is locked. Superseded for position by ADR-015 (2026-12-18; landed 2026-12-20): fixed period anchors in `BossAnchors`; `CAST`, `Engaged`, `0xA0` recipients, and telemetry use the anchor; the hotspot remains the client present shower. |
| P2-3 | Fiction order, in [`../ChristmasGame/GameIdeas.md`](../ChristmasGame/GameIdeas.md): Goblin King, Arakokra, Medusa, one interim, Santa/Krampus as a phase of the last period, not a second entity. |
| P2-4 | Engagement range is **150** (enter radius). Kept-visible out to 155 does not grant a hit. Aimed casts are a direction; the server checks range. At most one cast per 10 ticks (0.5 s). No melee ring. |
| P2-5 | Eight `flags` bits are free for the client. Bots discard them. Bit 0 is `Engaged` on `TICK_END` inside 150. `STATE` flags stay 0. ADR-013. |
| P2-6 | Extension ceiling: ≤1 KB/tick extra on the **worst** observer, and only after the histograms. Steady state is a ~20-byte boss frame for observers within 150, plus rare personal events. Not 1 KB every tick. |
| P2-7 | Per-tick boss state rides the unreliable tail of that tick's snapshot. Sparse personal results stay reliable, and only to the attacker, same as `RESULT`. |
| P2-8 | Spawn stays uniform onto the legal-spawn mask (Q7). ADR-016 (2026-12-18) reopens Q7 for the 525-unit spawn reject; ADR-017 (2026-12-18) swaps scoring `terrain.txt` to the experimental open-pads map. Landed and active on the scoring open-pads `terrain.txt` (140,875 legal cells over open floor; layered valley remains a fixture with 1,468 legal cells). |
| P2-9 | An official benchmark is a human step once the histograms exist. It is not a rewrite of `install.sh`. |
| P2-10 | Client stays the canvas in `web/` (ADR-002). |

M7 packaging is already done: `install.sh`, `build.sh`, `run.sh`, `README.md`. Clean Ubuntu container, SDK 11.0.101, `build.sh` in 93 s. Do not spend Dec 13–15 rewriting those scripts.

## Rejected from the Kagi backlog

| Claim | Why it is not the plan |
|---|---|
| Rewrite `install.sh` / `build.sh` / `run.sh` / `README` first | They exist and the container rehearsal passed |
| Exactly one `DATA` datagram per tick | `nseg` counts every datagram in the finished snapshot. Many datagrams per tick are already required (`LEAVE` splits, `STATE` segments). The rule is: nothing between ticks, and the first datagram a client sees freezes `nseg` |
| Extensions are unreliable by default | PROTOCOL lists them on the reliable lane. The lane is our choice (CORE.md). Only the repeating boss frame is unreliable |
| 3500 bots use ~2,220 bytes/tick and 22% of the cap, so the game is free | 22,197 bytes/player/s is the **mean**, about **1,110 bytes/tick**. It is not the hotspot observer. §6 still models a center swarmer at tens of KB/s |
| The 4000 failure is a map problem | M6.5: interest p99 ~13 ms, send p99 ~236 ms, mailbox p99 55 ms. Map redesign is not this window |
| WebGL instanced client | Conflicts with ADR-002. No Node toolchain on the scoring box |
| `GCHeapCount` or dropping reliable bytes now | No measurement yet that the tick thread is losing to GC, or that the reliable lane is full. M6.3 already fixed the oversized `LEAVE` abort |
| Layers as a crowd split | Visibility is x/y only. Two players on the same point see each other |
| Scattered NPCs, camps, or a melee ring | Fan-out is per observer in range. One hotspot boss is the whole NPC budget |
| Leaderboard-only, no demo | This phase still ships the thin boss after the measurements, without regressing 3500 |

Kept from that review, and already checked against the referee: bots discard `STATE` / `TICK_END` flags; wanderers use 32 waypoints the bot places on non-blocked cells, not points we author.

## Tasks

### Dec 13–16 — measure, no game bytes

- [x] Per-observer packed bytes: p50 / p95 / p99 / max, and the tick of the max
- [x] Visible-set size: p99 / max, split hotspot vs not, and near vs far
- [x] Worst-observer datagrams and `STATE` records per tick. `state_max` and `dgram_max` are on the tick line with `nseg_max`, `slot_replace`, and `send_ms`
- [x] Linux tick-thread evidence: `late_ms` against interest and pack. The clock is the tick thread. No `GCHeapCount` change in this window
- [x] Read [egress-timeline-findings.md](egress-timeline-findings.md), [../PerformancePlan.md](../PerformancePlan.md) (active) / [PerformancePlan-v1.md](PerformancePlan-v1.md) (interest/pack history), and the M6.5 ramp before any send-path code

Powersave governor, seed 42, `Features__LogTickTelemetry=true`, cliff `--start 8000 --step 500 --step-secs 60 --window 45 --half 500 --max 10000`. Log: `tmp/perf/laptop-ci/fantasy-pilotmike-hist-server.txt`. Percentiles are bucket ceilings. Maxes are exact. Figures are the median of the one-second lines while `late_ms` p99 was 0.

Settled 9,000 (pairs about 8.40e6, step p95 26 ms, interest p99 16, pack p99 9, mailbox p99 12, send p99 14, `slot_replace` 0):

- Bytes p50 / p95 / p99 = 2,048 / 32,768 / 65,536. Exact max 45,001 at tick 3,320, stripe 1. That observer is inside the hotspot. Cold max 42,379.
- Visible p99 4,096. Exact max 3,169 at tick 3,002, stripe 1. Hot max 3,169. Cold max 3,034.
- Near (≤50) p99 512, exact max 501. Far (the rest of the kept set) p99 4,096, exact max 2,696. Hot near and hot far match those maxes.
- `state_max` 3,169, the whole visible set. `dgram_max` 34. The 255 cap is not binding.

Settled 9,500 (pairs about 9.03e6, step p95 28, interest p99 16, pack p99 9, mailbox p99 12, send p99 14, `slot_replace` 0):

- Same byte bucket ceilings. The per-second exact max sits near 43,739. The window max is 58,711 at tick 4,581, stripe 1, and it is a hotspot observer. Cold max 48,227.
- Visible exact max 3,285 at tick 4,458, stripe 1. Near max 490. Far max 2,853. Hot far matches that far max.
- `state_max` 3,285. `dgram_max` median 33, peak 45.

`ClockLoop` is the tick thread. Settled steps have late 0 while step stays under 30 ms. At 10,000, interest p99 is about 42 and pack about 16, step p95 about 56, and late p99 climbs past 1,300 (peak about 1,409). The step overruns its own deadline. Mailbox p99 stays about 20 ms. M6.5, already in `Plan.md`, was a different cliff: at 4,000, mailbox p99 55 ms and send p99 236 ms while interest p99 stayed about 13 ms. No `GCHeapCount` change.

The bot on this ramp passed 9,500 and failed 10,000 (tick p95/p99 1,402/1,444, visibility 100%). That is the measurement pass, not a new score. The later interest fan-out scored 11,000 on the full ramp. See `PerformancePlan.md` (active) and `PerformancePlan-v1.md` (historical scores).

### 2026-12-14 — Mac re-run with the frame

Release, this Mac, seed 1, `terrain.txt`, port 7200, `Features__LogTickTelemetry=true`. Logs: `tmp/perf/mac-boss-frame/` (gitignored). Engagement is `EnterRadius` 150, the set that receives the 11-byte frame. Hot remains `HotspotRadius` 200. `eng_n` on a one-second line is observer-samples in that second, not a player count.

Check, 200 bots, 120 s: **CONFORMANT**. Visibility 0 missed of 726,578. Jitter p99 57 ms.

Ramp: `--mode ramp --start 3000 --step 1000 --step-secs 60 --window 45 --half 500 --max 4000`. **3000 FAIL** (tick p50/p95/p99 8/19/141 ms, input p95/p99 76/285 ms, missed ticks 2.95%, visibility 100%, USE late 235/19,053). Score **0**. Tie-break 19,500 bytes/player/s. The ramp stops on that fail, so 4000 and the 3500 half-step did not run. Odds passed. The run is valid.

The judged 45 s includes the cold login of all 3,000. After the crowd is up, the one-second lines with `late_ms` p99 at 0 and pairs about 6.78e5 (19 lines) are quiet: step p50/p95/p99 median 3/4/9 ms, interest p99 4, pack p99 5, mailbox p99 12, send p99 13, `slot_replace` 0. Do not read the bot's 141 ms tick p99 as the M6.5 send cliff. That cliff was send p99 about 236 ms at 4,000 while interest p99 stayed about 13 ms.

Settled plateau, same 19 lines. Percentiles are bucket ceilings. Maxes are exact. Medians are of the one-second lines.

- Engaged bytes p50 / p99 = 2,048 / 16,384. Per-second exact max sits near 10,172. Plateau max 12,412 at tick 903, stripe 1. That max equals the overall `bytes_max` on the plateau, so the worst observer is engaged. Unengaged bytes p50 / p99 = 256 / 16,384. Unengaged exact max median 9,953, peak 10,751. The 11-byte frame is inside those totals. It is the same band as the other hotspot observers, and it is the reserved tail, not an extra kilobyte.
- Engaged visible p99 1,024. Exact max median 733, plateau max 750 at tick 866, stripe 1. Unengaged visible p99 1,024, exact max median 739, peak 760.
- `eng_n` median 9,480 samples, about 470 players inside 150 at 20 Hz. `state_max` median 739, peak 760. `dgram_max` median 9, peak 10.

Follow-up the same afternoon, same binary and seed: `--mode ramp --start 2500 --step 500 --step-secs 60 --window 45 --max 4000`. **2500 PASS** (tick p99 17 ms), **3000 PASS** (tick p99 23 ms), **3500 PASS** (tick p99 25 ms, visibility 100%). **4000 FAIL** (tick p99 56 ms, input p95/p99 125/218 ms, missed ticks 1.45%, visibility 99.999%, USE late 340/25,591). One `LAYER` reject during that step came back reason 16 where the bot wanted 17. Score **3500**. Tie-break 26,745 bytes/player/s. Odds passed.

Settled 3,500, 22 one-second lines with `late_ms` p99 at 0, pairs about 9.44e5, and `slot_replace` 0. Step p50/p95/p99 median 4/5/12 ms, interest p99 9, pack p99 2, mailbox p99 15, send p99 16.

- Engaged bytes p50 / p99 = 2,048 / 16,384. Exact max median 12,614. Plateau max 13,523 at tick 3,595, stripe 1, and that max is the overall `bytes_max`. Unengaged bytes p50 / p99 = 512 / 16,384. Unengaged exact max median 12,462, peak 13,260.
- Engaged visible p99 1,024. Exact max median 943, peak 945. Unengaged visible exact max median 933.
- `eng_n` median 9,180 samples, about 460 players inside 150. `state_max` median 943. `dgram_max` median 10, peak 11.

**Aimed cast + canvas (2026-12-14).** Player `CAST` / `PERSONAL`, boss telegraph on the frame, canvas boss + HUD. F-Cast green. Boss-offense fan-out still deferred. No WebGL, no extra NPCs, no `GCHeapCount` change, no send-path edit.

**Terrain (current scoring map, ADR-017).** Scoring `terrain.txt` is the open-pads map (`CreateOpenPads()`, `free 3` / `hotspot 2`): layer 0 on every cell (160,000 cells, 0 blocked), nine 7x7 layer-1 pads at cell columns/rows 80/200/320 (441 hotspot cells), one 3x3 mask-9 locked-layer patch for `REJECT 17` (9 cells), and the 525-unit spawn reject active over open floor (140,875 legal cells). Published-binary ramps (8-core pin, seed 42, telemetry off): from 10 000, all steps 10 000–15 000 PASS (cap hit; tie-break 34 859 B/player/s, vis 100%); from 14 000, 14 000–18 000 PASS, **19 000 FAIL** (tick p95/p99 543/626 ms, input p95 112 ms, vis 100%, chasers 43%), half 18 500 FAIL (821/899 ms), score **18 000**, tie-break **49 808 B/player/s**, odds PASS. No standalone `tide-bot --mode check` or telemetry-on cliff yet. The layered valley (`CreateLayeredValley()`, `free 7` / `hotspot 4`) remains a fixture (its earlier gate: CONFORMANT, 11 500 local ramp). Detail in [`terrain-world-plan.md`](terrain-world-plan.md) and `PerformancePlan.md`.

**Next prompt.** Dec 24 feature freeze. Dec 25–26: conformance, a local ramp at the 18 000 baseline on the scoring `terrain.txt` (open-pads map), PR updates. Then follow [`terrain-world-plan.md`](terrain-world-plan.md) / `Plan.md` ADR-014–017: open-pads map is scoring and kept (18 000 local baseline), layered valley is a fixture, legal-spawn mask/reject are landed; boss anchors (ADR-015) and client presents (ADR-014) landed 2026-12-20 (see below). Performance follow-up is in `PerformancePlan.md`: telemetry-on cliff around the 18–19k fail plus top-leaderboard technique review.

### Dec 16 — official number, if the scripts stay green

- [ ] Request a benchmark run. That number replaces the §6 model for the game budget
- [ ] Pin an SDK tarball only if the rehearsal or the official box disagrees with the 93 s container result

### Dec 17–18 — paper, then the smallest boss

- [x] ADR for `STATE` / `TICK_END` flag bits, and an opcode table `0xA0–0xAF` (cast, boss frame, personal event). No chat. ADR-013, 2026-12-14
- [x] Boss position is the hotspot position. Period index selects the arc entry. Spawn and despawn on the period boundary inside `World.Step` (position superseded by ADR-015 paper table; implemented 2026-12-20)
- [x] Boss frame on the unreliable tail, only for observers within 150. Target ≤25 bytes/observer/tick. Same code path for bots. The frame is 11 bytes

### Dec 19–23 — thin loop on the existing canvas

The 2026-12-14 step-500 ramp cleared 3500 with the frame on the wire. 4000 failed.

- [x] One aimed cast, server-validated. Reliable outcome only to the attacker
- [x] Core `USE` stays the loot roll. Its balance is still the sum of USE rewards only
- [x] Canvas: draw the boss and a cast / HP-band HUD from that one frame. No WebGL
- [x] Combat is a scalar phase on the boss plus the attacker's cooldown. Not an event queue, and not an NPC fan-out

### Dec 24–26

- [ ] Feature freeze on Dec 24
- [ ] Dec 25–26: conformance, a local ramp at the last known good count, and PR updates only

### 2026-12-18 — paper prep for the follow-up run (ADR-014–016)

- [x] ADR-014: presents at the hotspot are client-side; `USE` stays the core roll and never rejects for zero presents
- [x] ADR-015: fixed boss period anchors (Goblin King `(5000,4350)`, Arakokra `(5000,5650)`, Medusa `(5400,4600)` over the walkable frozen mere, Tannenbaum/Santa/Krampus `(4600,5400)` at the square/market); 11-byte `0xA0` unchanged
- [x] ADR-016: layered valley (`free 7` / `hotspot 4`), layer-0 town spawn floor 1,468 cells, layer-2 hotspot field 2,315 cells >525 units from layer 0, locked layer-3 crag + layer-1 trailhead
- [x] Docs updated: `Plan.md`, `docs/terrain-world-plan.md`, `ChristmasGame/docs/terrain-plan.md`, `ChristmasGame/docs/terrain-picture.md`, `ChristmasGame/content.md`, `ChristmasGame/Plan.md`, `ChristmasGame/GameIdeas.md`, `docs/client.md`, `docs/game-layer-constraints.md`, `docs/world-tick-flow.md`, `AGENTS.md`, `PerformancePlan.md`
- [x] ADR-016 Phase 1 (2026-12-18): `TerrainMap.CreateLayeredValley()` + `TerrainLayeredValleyTests` (F-SpawnFloor) green; validator empty, 1,468 spawn / 2,315 hotspot / 6,352 basin cells, minimum gap 525.5949, trailhead `(183, 239)`. Scoring `terrain.txt`, `DrawUniformSpawn`, boss, wire, and `web/` unchanged
- [x] ADR-016 Phase 2 (2026-12-18): `TerrainMap` precomputes the legal-spawn mask (`AllowsSpawn`/`AllowsSpawnCell`, 1,468 legal cells on the layered valley, 525-unit cell-square reject) and `DrawUniformSpawn` uses it when non-empty, falling back to the layer-0 rule when empty (`CreateDensity()` and the legacy `CreateValley()` fixture). `TerrainSpawnRejectTests` (F-SpawnReject) green. Scoring `terrain.txt`, `CreateValley()`, Q6/Q7, candidate artifacts, boss, wire, and `web/` unchanged at that step (superseded by the 2026-12-18 swap below)
- [x] ADR-016 candidate artifacts and gate (2026-12-18): `tools/GenTerrain` emits the layered candidate/biome/preview; `tide-bot --mode check` CONFORMANT (visibility 100%, chase hold 100% within 1.5 radii, REJECT 17 27/27); telemetry-off 8-core full ramp score **11,500** (first fail 12,000 on tick p95/p99 only, half-step 11,500 PASS, every passing step conformant)
- [x] ADR-016 scoring map swapped (2026-12-18): `terrain.txt` is byte-identical to the verified layered candidate (`free 7` / `hotspot 4`), 525-unit spawn reject active (1,468 legal cells), Q6/Q7 updated (later superseded by ADR-017 below)
- [x] ADR-017 open-pads scoring swap (2026-12-18): `TerrainMap.CreateOpenPads()` (`free 3` / `hotspot 2`) replaces scoring `terrain.txt`; validator empty, 160,000 layer-0 cells, 441 mask-3 hotspot cells, 9 mask-9 locked-layer cells, 0 blocked, 525-unit spawn reject active over open floor (140,875 legal cells). `tools/GenTerrain` emits open-pads candidate/biome/preview; `TerrainValleyTests` updated; layered valley remains a fixture; Q6/Q7 and docs updated
- [x] ADR-017 open-pads ramp gate (2026-12-18): published ReadyToRun binary, 8-core pin, seed 42, telemetry off. From 10 000: 10 000–15 000 PASS (cap hit; tie-break 34 859). From 14 000: 14 000–18 000 PASS, 19 000 FAIL (tick p95/p99 543/626 ms, input p95 112 ms, vis 100%, chasers 43%), half 18 500 FAIL, score **18 000**, tie-break 49 808 B/player/s, odds PASS. Map kept; no standalone check or telemetry-on cliff yet
- [ ] Performance follow-up: one telemetry-on short cliff around the 18–19k fail and paper review of top-leaderboard AOI/egress/join techniques (`PerformancePlan.md`)
- [x] Story-lane follow-up after the score is protected: boss anchors (ADR-015) → client presents (ADR-014), landed 2026-12-20 (see below)

### 2026-12-20 — boss anchors and client presents (ADR-015, ADR-014)

- [x] ADR-015 server: `BossAnchors` period table beside `BossRoster` (Goblin King `(5000,4350)` open snow south of center pad, Arakokra `(5000,5650)` open snow north of center pad, Medusa `(5400,4600)`, Tannenbaum/Santa/Krampus `(4600,5400)`); `World.ApplyParkedCasts` range/hit, `SnapshotPacker` `Engaged`/`0xA0`/tail reservation, and engaged telemetry use the anchor. `HOTSPOT` and bots stay hotspot-based. `BossAnchorTests` (F-BossAnchor) added, including period 0/1 525-unit hotspot-bubble clearance and all anchors outside the 200-unit hotspot ring; F-Cast and boss-frame tests updated. `dotnet test` green
- [x] ADR-015 protocol/client: `tools/GenProtocolJs` exports `BOSS_ANCHORS` to `web/protocol.js`; `web/app.js` draws period floor, boss silhouette, telegraph, and HUD at the anchor and keeps the hotspot as the present ring; `?dress=` fixtures updated (`?dress=square` period 4, `?dress=mere` period 2, `?dress=path` period 0)
- [x] ADR-014 client: deterministic falling present field inside the hotspot ring seeded from quantized hotspot position + canonical period jump tick; staggered fall/rest/fade/respawn cycles driven by server tick; `TICK_END` contact adds to tab-local `presents` count with catch/lid flourish and HUD count; no server state or new opcode/balance
- [x] Client input gate: `USE` (`E`/`Space`) and `CAST` (`F`) send only while the tab-local count is above 0, decrement once on send, and show `"No presents"` at 0 without sending. Server `USE`/`CAST` and bots unchanged
- [x] Docs updated: `Plan.md` ADR-014/ADR-015 status and client `F` gate note; `AGENTS.md`, `README.md`, `docs/client.md`, `docs/terrain-world-plan.md`, `docs/client-dressing-plan.md`, `docs/game-layer-constraints.md`, `docs/phase-2.md`, `ChristmasGame/content.md`, `ChristmasGame/GameIdeas.md`, `ChristmasGame/Plan.md`, `ChristmasGame/ReadMe.md`, `ChristmasGame/docs/terrain-plan.md`, `ChristmasGame/docs/terrain-picture.md`; `PerformancePlan.md` note
- [x] Verification (2026-12-20): `dotnet test` green (181 tests, including F-BossAnchor); `./build.sh` published linux-x64. Conformance run on the published binary, 200 bots, 120 s, open-pads scoring `terrain.txt`: **CONFORMANT** (jitter p95/p99 9/12 ms, 0.00% missed ticks + drops, 200/200 connected, visibility 100% with 0 missed, USE odds PASS). No ramp run for this slice; owner confirmed conformance is sufficient

### 2026-12-20 — final battle (ADR-018, `ui/final-battle`)

- [x] ADR-018 accepted in `Plan.md`: HP-0 defeat hold (`DefeatHoldTicks = 30`), distinct trophy pieces (periods 0–3; `PiecesToSummonSanta = 3`, `TrophyPeriodCount = 4`), Santa summoned at the market anchor `(4600,5400)` when 3 distinct pieces are held, Krampus on Santa's defeat, cycle reset to Grubnas on Krampus's defeat. Straight run: Grubnas the Goblin King → Arakokra → Medusa → Santa; The Tannenbaum is the fourth trophy boss and is skipped once the 3-piece gate is met. Hotspot 1,200-tick clock no longer selects boss identity; anchors (ADR-015), engagement 150, cast cooldown, `0xA0`, `Engaged`, presents, and bots unchanged.
- [x] Server: `BossRoster` names (`Grubnas the Goblin King`, `The Tannenbaum`) and constants; `BossSim` piece mask/count, defeated hold, `StateVersion`, defeat-driven spawn ladder, `Sync(uint tick)`; `World.Step` broadcasts story updates to welcomed sessions (`NeedsStory`) and new welcomes get `NeedsStory`; `World.ApplyParkedCasts` uses live period anchor and returns `PERSONAL` `Miss` while defeated; `Opcodes.Story = 0xA3`, `Wire.AppendStory`/`StoryFrameBytes = 8`, `SnapshotPacker` emits STORY after HOTSPOT on join and on each defeat/spawn change.
- [x] Protocol: `tools/GenProtocolJs` exports `S.STORY`, `P.STORY_FRAME_BYTES`, `P.PIECES_TO_SANTA`; `web/protocol.js` regenerated.
- [x] Client: `web/app.js` parses `S.STORY` and uses it as authoritative identity/anchor/floor color/HUD name/pieces; defeat beat, wizard grab on trophy defeats (anchor captured at defeat time; no wizard on Santa/Krampus), spawn grow-in beat, Santa→Krampus path-swap beat, Krampus→Grubnas reset spawn; pieces HUD (`pieces X/3`) in `web/index.html`/`web/style.css`; `BOSS_NAMES` updated; dress fixtures and `B` cycle exercise the arc.
- [x] Tests: `BossStoryTests` (F-Story/F-Defeat) added; `BossSimTests`, `BossFrameTests`, `BossAnchorTests`, `BossRosterTests`, `HelloTests`, and `HotspotTests` updated. `dotnet test` green (187 tests).
- [x] Docs updated: `Plan.md` ADR-018/ADR-013/ADR-018 fixtures, `AGENTS.md`, `README.md`, `docs/client.md`, `docs/game-layer-constraints.md`, `docs/world-tick-flow.md`, `docs/terrain-world-plan.md`, `ChristmasGame/content.md`, `ChristmasGame/GameIdeas.md`, `ChristmasGame/Plan.md`, `ChristmasGame/docs/terrain-plan.md`, `ChristmasGame/docs/terrain-picture.md`, `docs/client-dressing-plan.md`.
- [x] Verification (2026-12-20): `dotnet test` green (187 tests, including F-Defeat/F-Story); `dotnet publish` Release linux-x64 succeeded; published-binary `tide-bot --mode check` on isolated PORT 7800 (200 players, 90 s, seed 42, open-pads terrain, 16 shards) **CONFORMANT** (0 missed of 3,290 near / 50,869 far, 0/360,943 movement mismatches, 0/2,570 USE mismatches, odds PASS). Browser dress fixtures `?dress=1/square/market/mere/path` smoke-checked; `B` steps the defeat/wizard/spawn/Santa→Krampus/loop arc with `pieces` HUD and updated names. No ramp run for this slice; performance lane is separate on `perf/runs`.

## Not in this phase

Scattered NPCs, melee clustering, layer-based density, WebGL, GC heap retuning, reliable-lane drops, demo cheats. Map redesign (ADR-017 experimental open-pads map is a separate follow-up; layered valley remains fixture), town/terrain-conditioned spawns (ADR-016, landed), boss anchors/client presents (ADR-015/ADR-014, landed 2026-12-20), and the defeat-driven final battle (ADR-018, landed 2026-12-20) were separate follow-up slices outside this Dec 13–26 boss window.
