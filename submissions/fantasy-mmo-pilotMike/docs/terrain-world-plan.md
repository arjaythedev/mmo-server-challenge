# Terrain world plan

The map decisions live in [`../ChristmasGame/docs/terrain-plan.md`](../ChristmasGame/docs/terrain-plan.md). This file is the server gate. If the two disagree on a walk rule, [`../Plan.md`](../Plan.md) wins. If they disagree on the valley, the game plan wins.

`terrain.txt` is now the experimental open-pads map (`CreateOpenPads()`, `free 3` / `hotspot 2`, ADR-017). `ChristmasGame/terrain-candidate.txt` is the same bytes for preview and regen. Spawn uses the precomputed legal-spawn mask and 525-unit reject over the open floor (Q7, ADR-016/017; 140,875 legal cells). The layered valley (`CreateLayeredValley()`, `free 7` / `hotspot 4`, ADR-016) stays as a fixture, and `CreateValley()` stays as a validator fixture (`free 1` / `hotspot 1`).

`CreateDensity()` remains a fixture for density-shaped unit tests. It no longer describes the scoring file.

**Status 2026-12-18 (ADR-016 Phase 1, Phase 2, and the scoring-map swap landed); 2026-12-20 story slices (ADR-015 boss anchors, ADR-014 client presents, ADR-018 defeat-driven final battle) landed.** ADR-018 makes boss identity defeat-driven (HP-0 hold, distinct trophy pieces, 3-piece Santa summon at the market anchor `(4600,5400)`, Santa→Krampus on defeat, Krampus-defeat reset to Grubnas the Goblin King, reliable `0xA3` STORY); the anchor table below still supplies positions, but the hotspot's 1,200-tick clock no longer selects the boss row. Period 0 is Grubnas the Goblin King and period 3 is The Tannenbaum (the fourth trophy boss, skipped once the 3-piece gate is met). The accepted directions are recorded in [`../Plan.md`](../Plan.md) as **ADR-014** (client presents at the hotspot), **ADR-015** (fixed boss period anchors), and **ADR-016** (layered valley and 525-unit spawn reject). This file is the implementation plan for those ADRs. ADR-016 Phase 1 added `TerrainMap.CreateLayeredValley()` and `TerrainLayeredValleyTests` (F-SpawnFloor): validator empty, 1,468 spawn cells, 2,315 hotspot cells, 6,352 basin cells, minimum cell-square gap 525.5949, trailhead `(column 183, row 239)`. Phase 2 precomputes the legal-spawn mask at map load and applies the 525-unit reject in `DrawUniformSpawn` (`TerrainSpawnRejectTests`, F-SpawnReject), falling back to the layer-0 rule when the mask is empty (`CreateDensity()` and the legacy `CreateValley()` fixture). The remaining slice landed 2026-12-18: `tools/GenTerrain` emitted the layered candidate/biome/preview, the candidate passed the conformance, chase, and local ramp gate (numbers below), and scoring `terrain.txt` became the layered valley with the 525-unit spawn reject active. Next slice is boss anchors (ADR-015), client presents (ADR-014), or a performance baseline as directed.

**Current scoring map (2026-12-18 later, ADR-017; kept after ramp gate 2026-12-18).** Scoring `terrain.txt` is the experimental open-pads map (`CreateOpenPads()`, `free 3` / `hotspot 2`): layer 0 everywhere (160,000 cells, 0 blocked), nine 7x7 mask-3 pads at cell columns/rows 80/200/320 (441 layer-1 hotspot cells), one 3x3 mask-9 locked-layer patch at columns 198..200, rows 140..142, and the 525-unit spawn reject active over open floor (140,875 legal cells). Validator empty. Published ReadyToRun binary ramps (8-core pin, seed 42, telemetry off, `--step 1000 --step-secs 60 --window 45 --half 500`): from `--start 10000 --max 15000`, all steps 10 000–15 000 PASS (cap hit; tie-break 34 859 B/player/s, visibility 100%); from `--start 14000 --max 20000`, 14 000–18 000 PASS (tick p50/p95/p99 8/19/27 ms at 18k, input p95 84 ms, vis 100%), **19 000 FAIL** (tick p95/p99 543/626 ms, input p95 112 ms, vis 100%, chasers 43%), half 18 500 FAIL (821/899 ms), score **18 000**, tie-break 49 808 B/player/s, odds PASS. Logs `tmp/perf/openpads-*`, `openpads14k-*`. No standalone `tide-bot --mode check` or telemetry-on tick stats yet. The layered valley remains a fixture generator; its gate history below is retained.

> **History.** The distributed-spawning task below was written in `9665c38` on `perf-run` and was
> overwritten when the valley merge replaced this file. It is restored here for continuity. Its
> geometry was written against the old **atrium** map (`CreateAtriumDraft`, nine discs), not the
> layered valley. The **Valley update** section below is the feasibility result for the
> layered valley and supersedes the atrium-specific coordinates.

## Restored — town floor outside Santa's landing (from `9665c38`, atrium era)

Scale Track A (atrium / multi-pocket density for measurement) is in [`../PerformancePlan.md`](../PerformancePlan.md). Draft maps for cliffs are fine; shipping a new committed `terrain.txt` still waits on validate + ramp evidence and a `Plan.md` note when Q6 moves.

### What existed then

| Piece | Role (atrium era) |
|---|---|
| `terrain.txt` | `TerrainMap.CreateAtriumDraft`: `free 3` / `hotspot 1`. Nine layer-0 discs, radius 400, centers at cells 80 / 200 / 320. Every other cell is free layer 1 |
| `FantasyPilotMike/Terrain/TerrainMap.cs` | Parse, write, `CreateDensity()` |
| `FantasyPilotMike/Terrain/TerrainValidator.cs` | Static CORE rules 1–5 (not the 50% chase hold) |
| Challenge `docs/CORE.md` → Terrain | File format, movement slide, validity, hotspot redraw |
| Tidepool `data/tidepool_terrain.txt` | Reference fishing map (`free 3`, `hotspot 2`) — different fiction |

Cell size is **25 units**. Grid is **400 × 400**. Visibility stays on the **50-unit** grid. Digits are hex bitmasks of layers 0–3 that may stand in that cell (`0` = blocked).

### Design questions

1. **How many named regions?** Snow field (most of the free layer-0 belt), one town square (cosmetic only), one locked “high crag / deep wood” band, and the hotspot-legal family.
2. **What is a “town” on this map?** Only cell masks and later client tint — not NPC rows, not spawn bias, not lantern entities. Pass/fail: zero live entities.
3. **Boss areas?** The boss **is** the hotspot in the atrium-era law. There is no second authored boss cell. “Boss arena” means enough contiguous hotspot-legal cells, open approaches, and client dressing at the ring. Period identity still rotates every 1,200 ticks wherever the path lands.
4. **Blocked cells (`0`)** — cap **≤20%**. Prefer soft shape over mazes; rule 6 fails mazes that break the chase hold.
5. **Locked layers** — the town-and-market task used `free 7` / `hotspot 4` so Santa could land on layer 2 without landing on the town. Bots never unlock. Layer 3 is the `REJECT 17` patch.
6. **Density goal** — keep a large contiguous layer-0 interior so chasers can pile up. Shrinking free area raises bytes/observer; measure before shipping.

### Why the town center could not also be the landing

`hotspot 1` means every layer-0 cell is a legal landing. A skirt just outside the 400 disc is still inside 525 of a Santa standing on the rim: the rim is at 400, and 400 + 125 = 525, so a player at 530 can be 130 units from him. Spawn floor near the town center stays legal only when those cells are not hotspot cells.

Use a free layer the town does not allow:

| Layer | Mask bit | Where | Who uses it |
|---|---|---|---|
| 0 | `1` | Town disc and the skirt just outside it | Spawn and walking. Not a hotspot layer |
| 1 | `2` | The rest of the walkable map, including the outer discs | Walking only. Not spawn, not Santa |
| 2 | `4` | The market | Santa's landing. Free, so bots can switch onto it |
| 3 | `8` | A few cells on the town edge | Locked. Keeps a `REJECT 17` cell within a short walk of spawn |

Header for the draft: `free 7` / `hotspot 4`. Layer 0 stays free. The hotspot mask is a subset of free.

### Distances

Cell size is 25. A cell is outside the reject only when **every** point of it is more than 525 from **every** point of a hotspot-legal cell. The corner slack is 12.5√2 ≈ 17.7, so a center-distance check is short by that much.

Suggested draft, center disc held:

- Town spawn floor: the radius-400 disc plus layer 0 out to **540** units from its center.
- Market: layer 2, radius 400, 1 500 units away. Its near edge is about 1 100 units from the town center.
- The 540 skirt's far corner stays past 525 from that edge. Keep the center gap under 3 000, the hotspot's own jump.
- Market rim cells also allow layer 1 (and, on the side facing the town, layer 0) so a bot can walk off the ocean/skirt and switch onto layer 2. The interior can be layer 2 alone.
- The old 3×3 locked patch moves from layer 2 to layer 3, mask `9`.

One market means a 3 000-unit jump misses layer 2 and the hotspot snaps back to the nearest market cell. Chasers who are already there satisfy the 1.5-radii hold. The settled crowd is still one disc. What changes is the join: new players appear on the town, outside that disc, and walk across.

### Done when (atrium-era task)

Generator only. Do not replace `terrain.txt`. Do not change `DrawUniformSpawn`. `CreateDensity` stays the old square.

1. A seeded function next to `CreateAtriumDraft` writes this draft and `TerrainValidator.Validate` returns empty.
2. A test counts two sets. Spawn cells: layer 0 allowed. Landing cells: layer 2 allowed. Every spawn cell's square is more than 525 from every landing cell's square.
3. The market is the only layer-2 floor.
4. Chase and a ramp stay later.

### Validation checklist (atrium-era, still applies)

Static (`TerrainValidator.Validate`): `blocked cells exceed 20%`, `aligned 10x10 window is blocked`, `layer 0 is not free`, `no cell allows layer 0`, `hotspot mask is not a subset of free`, `no cell allows a hotspot layer`, `allowed (cell, layer) pairs are not connected`, `free (cell, layer) pairs are not connected`.

Dynamic (bots, not in the C# validator):

1. `tide-bot --mode check` with `--terrain` pointing at the same file the server loads.
2. Official-style hold: **≥50% of chasers within 1.5 radii** one second before each hotspot jump.
3. Re-run a local ramp at the last good count; a prettier map that drops the score rejects the map.

## Valley update — layered valley for spawn rejection (ADR-016, 2026-12-18, landed; fixture after ADR-017)

The old valley (`CreateValley()`, now a fixture only) was `free 1` / `hotspot 1`: every layer-0 cell in the basin is hotspot-legal. There are **no** layer-0 cells more than 525 units from a hotspot cell, so a 525-unit spawn reject has nowhere legal to land. A terrain change was required before the reject could be turned on; the layered valley below is that change. It was scoring from the 2026-12-18 swap until the same-day experimental open-pads swap (ADR-017); it is now a fixture generator (`CreateLayeredValley()`).

Layered valley, implemented as `TerrainMap.CreateLayeredValley()` with the same cell-center geometry as `CreateValley()` and `TerrainValidator`:

| Layer | Bit | Valley cells | Mask | Role |
|---|---|---|---|---|
| 0 | `1` | Basin cells within **540** units of square center `(4600, 5400)` — the town floor | `3` (layers 0 and 1) | Spawn and walking. Not a hotspot layer |
| 1 | `2` | Rest of the basin outside the town floor and the hotspot field | `2` | Walkable transit and 525-unit buffer. Not spawn, not hotspot |
| 2 | `4` | Hotspot/present field: basin cells whose cell square is **>525** from every layer-0 cell square | `6` (layers 1 and 2) | Hotspot/present landing. Free, so bots can stand/walk on it |
| 3 | `8` | Crag (everything outside the basin), plus one north-rim trailhead cell | `8`; trailhead `10` (layers 1 and 3) | Locked. Keeps a `REJECT 17` cell within free-layer walking distance of spawn |

Headers: `free 7` / `hotspot 4`.

Counts from the construction (match the paper):

- Spawn cells (layer 0): **1,468** cells — the town disc around the square.
- Hotspot cells (layer 2): **2,315** cells — about **36%** of the 6,352 basin cells, covering the eastern/southern valley including the mere and snow/pine.
- Minimum cell-square gap between any spawn cell and any hotspot cell: **525.59** units (required: >525).
- Blocked cells: 0. Dead zones: none. Free-layer graph connected; allowed graph connected including the locked crag through the trailhead cell.

Notes and caveats:

- **Hotspot path:** period 0 lands uniformly in the hotspot field. Later 3,000-unit jumps from inside the ~2,000-wide basin will usually miss the hotspot mask, redraw up to 1,000 tries, and `SnapToNearest` to a hotspot cell on the field boundary. That is legal core behavior and bots reproduce it. The 50% chase hold was verified on the real map 2026-12-18 (100% within 1.5 radii in the check, ≥99.5% across every passing ramp step); widen the hotspot field or shrink the town floor only with a new decision if snap behavior changes.
- **Spawn redraw:** with layer 0 only in the town, the existing uniform `DrawUniformSpawn` loop (`[0, 10000]²`, redraw until layer 0) already lands outside 525 by construction. Do not change the distribution casually. Phase 2 implements the explicit 525-unit reject as a legal-spawn mask precomputed at map load (`TerrainMap.AllowsSpawn`; uniform world acceptance into the town floor is about 0.9%, roughly 110 draws per join), with a layer-0 fallback when the mask is empty. Q7 is reopened by ADR-016 and landed (no further spawn bias).
- **Layers and REJECT 17:** `free 7` makes layer 1 free, so the old crag `2` mask cannot stay layer 1. Move the crag to locked layer 3 (`8`) and make one north-rim cell `10` (layer 1 + locked layer 3). Bots on free layer 1 can reach it and must get `REJECT 17` when asking for layer 3.
- **Phase 1 landed:** `TerrainMap.CreateLayeredValley()` is the seeded generator beside `CreateValley()`. `TerrainLayeredValleyTests` covers F-SpawnFloor: `TerrainValidator.Validate` is empty, layer-0 cells are exactly the town floor (1,468), layer-2 cells are exactly the hotspot field (2,315), minimum cell-square gap is 525.5949 units (`25 * sqrt(442)`), no blocked cells or dead windows, and the trailhead is the north-rim nearest-center buffer cell `(183, 239)` reachable on free layer 1 with layer 3 locked. Generator counts match the paper numbers. At Phase 1 the generator was not yet in scoring `terrain.txt`; it was scoring from the 2026-12-18 swap until the same-day open-pads swap (ADR-017) and is now a fixture. `CreateValley()`, candidate/biome/preview artifacts, boss anchors, wire, and `web/` were unchanged in Phase 1.
- **Phase 2 landed:** `TerrainMap` precomputes a compact legal-spawn mask at construction (`AllowsSpawn`/`AllowsSpawnCell`, `LegalSpawnCellCount`, `HasLegalSpawn`): a cell is legal when layer 0 is allowed and its square is more than 525 units from every hotspot-legal cell square (525 exactly rejects; the layered valley has 1,468 legal cells). `DrawUniformSpawn` accepts only legal-spawn cells when the mask is non-empty, and keeps the existing layer-0 rule when it is empty (`CreateDensity()` and the legacy `CreateValley()` fixture); the open map still stands on the first draw. `TerrainSpawnRejectTests` (F-SpawnReject) cover the layered mask, parsed-map round trip, the 525/550 boundary, welcome redraws, and the legacy fallback. Phase 2 left scoring `terrain.txt` unchanged; the 2026-12-18 swap then made the mask active (1,468 legal cells). Hotspot-positioned boss, wire, and `web/` are unchanged.
- **Candidate artifacts and gate landed (2026-12-18):** `tools/GenTerrain` now emits the layered map from `TerrainMap.CreateLayeredValley()` and the preview colors mask `8` as crag rock and mask `10` as trailhead, with masks `2`/`3`/`6` showing the biome tint (snow/pine/cobble/ice). `ChristmasGame/terrain-candidate.txt` starts `free 7` / `hotspot 4`; `terrain-biome.txt` and `terrain-preview.html` were regenerated. `TerrainValleyTests` now expects scoring `terrain.txt` == `terrain-candidate.txt` == `CreateLayeredValley()` (biome matches, validator empty, `FreeMask == 7`, `HotspotMask == 4`; parsed file keeps `LegalSpawnCellCount == 1,468`), with a separate `CreateValley()` fixture test still green.
- **Gate results (2026-12-18, candidate file, seed 42):** `tide-bot --mode check --count 200 --secs 120` on `PORT=7100` with `TERRAIN=<absolute candidate path>`: **CONFORMANT**, visibility 100% (0/43,945 near and 0/273,089 far missed), chase hold 100% within 1.5 radii at both checked periods (47% and 55% inside the 200 radius), `locked LAYER rejected (17)` 27/27 probes PASS, 0 hotspot/position/movement mismatches. Telemetry-off 8-core-pinned full ramp on the candidate (`taskset -c 0-7` server, `taskset -c 8-15 --threads 8` bot, `--start 1000 --step 1000 --step-secs 60 --window 45 --half 500`, `Features__LogTickTelemetry` unset): **SCORE 11,500**, tie-break **69,268 bytes/player/s**, first fail **12,000** (only `tick p95 137 ms; tick p99 226 ms`; visibility 100%, chase 50% in radius / 99.9% within 1.5 radii), half-step **11,500 PASS** (tick p95/p99 21/31 ms, visibility 100%, chasers 52% in radius, 99.7% within 1.5 radii). Every passing step (1,000–11,000 and 11,500) was conformant with 100% visibility and ≥99.5% within 1.5 radii; no hotspot, position, movement, or visibility mismatches. No prior current-branch baseline was recorded; the historical 14,000 was on the old atrium map, so 11,500 is the new layered-valley baseline (logs in gitignored `tmp/perf/layered-ramp-*`).
- **Scoring map swapped 2026-12-18:** `terrain.txt` is now byte-identical to the verified layered candidate (`free 7` / `hotspot 4`); the legal-spawn mask is non-empty (1,468 legal cells) so the 525-unit reject is active in scoring runs; `Plan.md` Q6/Q7 and ADR-016 are updated. The old valley `CreateValley()` stays as a validator fixture. Next slice: boss anchors (ADR-015) or client presents (ADR-014), or a performance baseline (next ramp can start at 10,000 instead of 1,000, since 10,000–11,000 passed cleanly); do not change `DrawUniformSpawn`, `HotspotPath`, or the layered geometry without a new decision. This scoring swap was superseded the same day by the experimental open-pads map below; the layered geometry remains fixture coverage.

## Open-pads experimental map (ADR-017, 2026-12-18, current scoring)

`TerrainMap.CreateOpenPads()` replaces scoring `terrain.txt` to test whether the tiny 4%-basin layered map was the bottleneck. Top-leaderboard style: open walkable world plus tiny layer-masked hotspot pads.

| Item | Value |
|---|---|
| Grid | 400×400 cells of 25 units (160,000 cells) |
| Headers | `free 3` (layers 0 and 1 free) / `hotspot 2` (layer 1 only hotspot-legal) |
| Default mask | `1` (layer 0 only) on 159,550 cells; 160,000 layer-0 cells; 0 blocked; no crag rim |
| Pads | Nine 7x7 cells of mask `3` (layers 0 and 1), centers at cell columns/rows 80, 200, 320 (cols/rows 77..83, 197..203, 317..323); world centers 2000, 5000, 8000 on both axes; 3000-unit spacing; 441 cells |
| Hotspot cells | 441 — the pads are the only layer-1 cells and the only hotspot-legal cells |
| Locked-layer demo | 3x3 cells of mask `9` (layers 0 and 3) at columns 198..200, rows 140..142 (9 cells); open layer-0 floor outside every pad; layer 3 is not in `free 3`, so probing layer 3 gets `REJECT 17` |
| Biome | Same valley stamps as the fixtures (snow/pine/cobble/ice), client tint only |
| Spawn reject | Active over open floor: precomputed legal-spawn mask rejects within 525 units of any pad cell = 140,875 legal cells |
| Validator | `TerrainValidator.Validate` empty; allowed and free graphs connected |
| Placement at load | `HotspotPath` redraw accepts pad cells; 3,000-unit jumps match the 3,000-unit pad spacing |

`ChristmasGame/terrain-candidate.txt` is byte-identical to scoring `terrain.txt`; `tools/GenTerrain` emits from `CreateOpenPads()` and previews mask `3` as pads and mask `9` as the locked-layer patch with mask `1` biome tint. `TerrainValleyTests` checks the committed file/candidate/biome, validator empty, headers `3`/`2`, 160,000 layer-0 cells, 441 hotspot cells, 9 mask-9 cells, and 140,875 legal spawn cells; `TerrainLayeredValleyTests` and layered `TerrainSpawnRejectTests` remain green fixture coverage. Ramp gate 2026-12-18: **18 000** local baseline from a 14 000 start (all steps 14 000–18 000 PASS, 19 000 FAIL, half 18 500 FAIL; 10 000 start reached 15 000 cap with all steps PASS); tie-break 49 808 B/player/s, odds PASS, visibility 100% on every passing step. The map is kept; the layered valley remains a fixture. No standalone `tide-bot --mode check` or telemetry-on cliff has been recorded yet.

## Presents as hotspots (ADR-014, 2026-12-18 review)

**Feasible, client-side only, with one core constraint to respect.**

- The hotspot itself stays core and server-owned: position/radius from the seed and map, `HOTSPOT` (`0x86`) on join/jump, bots recompute and check it. The browser does not receive `HOTSPOT_SEED`; it only receives the `HOTSPOT` frame plus `TICK_END` positions. "Presents fall at the hotspot" is therefore a client presentation of the existing core hotspot, not a client-generated hotspot.
- Client design: derive a deterministic present field inside the hotspot ring from `(x, y, period/jump tick)` with a small JS PRNG so every nearby client shows the same shower; fall/contact against the local player's `TICK_END` position; keep a local `presents` count in the tab. Contact increments the count and plays a catch flourish. No new opcode, no server state, no extra per-observer bytes; bots ignore all of it.
- `USE` rule: the core `USE` action cannot be refused because the local count is 0. Every accepted `USE` must roll the frozen `UseTable`, add to the balance, and answer `RESULT` within 2 ticks; the only legal `USE` reject is `REJECT(0x03, 15)` for cooldown. Bots stand and `USE` all run and must keep passing odds/balance checks; the server must answer them from the same code path.
- Smallest compliant game rule: the local client shows a present count and only sends the core `USE` input when the local count is above 0 (decrementing it). At 0 it shows "No presents" and does not send. The client applies the same tab-local gate to its `CAST` (`F`) input: one present per sent `USE` or `CAST`; server `CAST` stays independent and never reads a present count. The server still answers any valid `USE`/`CAST` it receives. This is client input gating, not a server reject; do not add a server-side present counter or gate before a new ADR/opcode.
- Later option (post-freeze, new ADR): server-authoritative present count as one cold field on `SessionRow` (beside `NextUseTick`) plus a rare reliable personal frame — still cannot change the core USE odds/balance.
- Files updated 2026-12-20: `web/app.js` (present field, contact, tab-local count, catch flourish, `USE` and `CAST` input gating), `web/index.html`/`web/style.css` copy and HUD count, `docs/client.md` (present layer and input flow), `ChristmasGame/content.md` (gift names label `USE` outcomes; present gate note), and ring-skin docs (period floor now at boss anchor, hotspot ring is the present visual). No `Plan.md` wire/opcode or server tick behavior change was needed for the client presentation; ADR-015 separately added the anchor table.

## Bosses at fixed sensible locations (ADR-015, 2026-12-18 review)

**Feasible, but only with a new ADR that supersedes the boss-position half of ADR-011/ADR-013.** Current law says the one boss's position **is** the hotspot (`Plan.md` ADR-011, `docs/game-layer-constraints.md`, `ChristmasGame/docs/terrain-plan.md`). The terrain file has one `hotspot` mask, so per-period hotspot anchoring is not possible. Fixed anchors decouple the boss from the hotspot.

Proposed period anchor table (all inside the walkable basin, on layer 0/1 free ground; `period = tick / 1200 % 5`, phase 1 shares the period-4 anchor):

| Period | Boss | Anchor `(x, y)` | Why |
|---|---|---|---|
| 0 | Goblin King | `(5000, 4350)` | Open snow just south of the center pad/hotspot bubble |
| 1 | Arakokra | `(5000, 5650)` | Open snow north of the center pad |
| 2 | Medusa | `(5400, 4600)` | Center of the mere (frozen lake). Keep the ice walkable on layer 0/1; all sides are then within the 150 range |
| 3 | Tannenbaum | `(4600, 5400)` | The tree sprite at the square center |
| 4 | Santa / Krampus | `(4600, 5400)` | The Christmas market / square; phase 1 swaps silhouette and cast on the same anchor |

Caveats:

- **Medusa over the mere:** the mere is currently a walkable biome tint, not water. Anchoring at its center works with the frozen-ice fiction. Making the mere non-walkable would leave only the short-axis shore (140 from center) inside the 150 cast range and require a new ice layer or a range change; do not do that in the first pass.
- **Spawns near boss anchors:** with the town floor around the square, players can spawn near the Tannenbaum/Santa anchor. Spawn rejection targets hotspots only; if that is undesirable, add a spawn-floor exclusion around the boss anchor as a separate rule, not as part of the hotspot reject.
- **Zero-extra-byte option (recommended for freeze):** put the anchor table in shared server constants and export it to `web/protocol.js` via `tools/GenProtocolJs`. The client already derives the period from `tick / HOTSPOT_PERIOD % 5`; it draws the boss and its floor at that anchor. The 11-byte `0xA0` frame stays unchanged. Alternative: extend `0xA0` with `f32 x, f32 y` (new ADR + golden tests); only needed if anchors ever move.
- **Server changes:** add one anchor lookup (pure table) beside the roster; change cast range/hit target in `World.ApplyParkedCasts` from `Hotspot.X/Y` to the anchor; change the `Engaged` flag/threshold in `SnapshotPacker` and the engaged telemetry split in `World` from hotspot to anchor; emit `0xA0` to observers within 150 of the anchor (worst-observer extension bytes stay the same or drop — hotspot observers are no longer forced to receive the boss frame). `BossSim` remains one struct; ADR-018 later replaced the clock roster/phase rules with defeat-driven advances and reliable `0xA3` STORY while keeping this anchor table.
- **Benchmark:** bots ignore `0xA0` and still chase the core hotspot (presents). Only humans split between hotspot presents and boss anchors, so the core score should not regress; still re-run a local ramp because the active observer set for the 11-byte frame changes.
- **Client:** draw boss silhouette, cast bar, HP band, telegraph, and period floor at the anchor table instead of the hotspot; the hotspot ring becomes the present-drop/ring visual. Update the ring skin in `web/app.js` (currently period floor color is painted at the hotspot) and `docs/client.md` / `ChristmasGame/docs/terrain-plan.md` ring-skin sections.
- **Fixtures/docs:** update `F-Cast`/boss-frame tests to the anchor and add the F-BossAnchor period/anchor test (anchor inside walkable basin, reachable from free ground). ADR-015 is recorded in `Plan.md`; `docs/game-layer-constraints.md`, `docs/world-tick-flow.md`, `docs/client.md`, `ChristmasGame/content.md`, `ChristmasGame/Plan.md`, and `ChristmasGame/docs/terrain-plan.md` are updated with the anchor table. Landed 2026-12-20: `BossAnchors` is beside `BossRoster`, `World`/`SnapshotPacker` use the period anchor, `BOSS_ANCHORS` is exported to `web/protocol.js`, and `F-BossAnchor` is green.

## What needs to change, ordered

1. **Decisions first (paper):** recorded 2026-12-18 in `Plan.md` ADR-014/015/016 and mirrored in `ChristmasGame/docs/terrain-plan.md`, `ChristmasGame/content.md`, `docs/game-layer-constraints.md`, `docs/world-tick-flow.md`, `docs/client.md`, `ChristmasGame/Plan.md`, `ChristmasGame/GameIdeas.md`, `docs/phase-2.md`, and `AGENTS.md`. Update `Plan.md` in the same change whenever a decision moves.
2. **Terrain generator (ADR-016 fixture, ADR-017 scoring):** `CreateLayeredValley()` beside `CreateValley()` remains fixture coverage (`free 7` / `hotspot 4`, town floor, buffer, hotspot field, locked crag/trailhead; `TerrainLayeredValleyTests`); `CreateOpenPads()` is the current scoring generator (`free 3` / `hotspot 2`, 160,000 layer-0 cells, nine 7x7 pads = 441 hotspot cells, 9-cell mask-9 patch, validator clean). `tools/GenTerrain` emits the open-pads candidate/biome/preview (preview colors mask `3` pads and mask `9` locked patch, mask `1` biome tint).
3. **Spawn reject (ADR-016, landed and active):** the precomputed legal-spawn mask/reject is in `DrawUniformSpawn` with an empty-mask layer-0 fallback; scoring `terrain.txt` is the open-pads map, so the 525-unit reject is active over open floor (140,875 legal cells; layered fixture has 1,468).
4. **Boss anchors (ADR-015):** roster constants + `World`/packer anchor switch + client anchor drawing + tests (F-BossAnchor, update F-Cast); keep the 11-byte frame if using the shared table.
5. **Client presents (ADR-014):** local deterministic present field, contact/count, USE input gating and flourish; docs/client updates. No server wire change.
6. **Measure (2026-12-18 done for open-pads):** the open-pads map is scoring and kept: published-binary ramps from 10 000 (to 15 000 cap, all PASS) and from 14 000 (**18 000** PASS, 19 000 FAIL, half 18 500 FAIL), tie-break 49 808 B/player/s, odds PASS, every passing step visibility 100%. Optional follow-ups: a standalone `tide-bot --mode check` and a telemetry-on cliff around the 18–19k fail (see `PerformancePlan.md`). Story-lane follow-ups landed: boss anchors (ADR-015), client presents (ADR-014), and the defeat-driven final battle (ADR-018). The story-lane prompt below is historical.

## Out of scope here

- Changing the layered/open-pads generator geometry or `DrawUniformSpawn` behavior without a new decision.
- NPC townsfolk, shops, chat, or extra bosses.
- Changing visibility cell size or movement speed.
- Treating Docker Desktop chase % as the official hold.

## Story-lane next prompt (historical: ADR-015 boss anchors, ADR-014 client presents; ADR-018 final battle later landed 2026-12-20)

The map work is parked at the kept ADR-017 open-pads score (18 000 local baseline). To continue the story elements, use this prompt in a fresh session:

```text
Read first:
1. submissions/fantasy-mmo-pilotMike/AGENTS.md
2. submissions/fantasy-mmo-pilotMike/Plan.md — ADR-014, ADR-015, ADR-016, ADR-017, §7 pipeline, §12 fixtures
3. submissions/fantasy-mmo-pilotMike/ChristmasGame/content.md and ChristmasGame/Plan.md
4. submissions/fantasy-mmo-pilotMike/docs/client.md and docs/terrain-world-plan.md
5. submissions/fantasy-mmo-pilotMike/ChristmasGame/docs/terrain-plan.md and terrain-picture.md

State:
- Scoring terrain.txt is the ADR-017 open-pads map (CreateOpenPads(), free 3 /
  hotspot 2): layer 0 on every cell, nine 7x7 layer-1 hotspot pads at world
  2000/5000/8000, 3x3 mask-9 locked-layer patch for REJECT 17, 525-unit spawn
  reject active over open floor. Local published-binary baseline is 18 000
  (14k start; 19 000 fails). Do not change terrain, spawn, or the wire.
- ADR-014 presents and ADR-015 boss anchors were accepted paper decisions and
  landed 2026-12-20 (this prompt is historical). The client now draws the boss
  and period floor at the anchor, the hotspot is a falling-present shower with a
  tab-local count, and client USE/F are gated on that count; server wire and
  bots are unchanged.

Slice 1 — ADR-015 boss anchors (server + client):
- Add the static period-anchor table beside BossRoster (Goblin King (5000,4350),
  Arakokra (5000,5650), Medusa (5400,4600), Tannenbaum/Santa/Krampus (4600,5400));
  Krampus (phase 1 of period 4) shares the period-4 anchor. Export the table to
  web/protocol.js through tools/GenProtocolJs. Keep the 11-byte 0xA0 payload
  x/y-free.
- Switch CAST range/hit target, TICK_END bit 0 Engaged, 0xA0 recipients, and the
  engaged telemetry split from Hotspot.X/Y to the period anchor. Add F-BossAnchor
  and update F-Cast/boss-frame tests. Keep bots chasing the core hotspot.
- Client: draw boss silhouette/HP band/cast bar/telegraph and the period floor at
  the anchor; the hotspot ring becomes the present visual (or stays a ring until
  ADR-014). Update docs/client.md and terrain-plan ring-skin notes.

Slice 2 — ADR-014 client presents (web only, no server/wire/opcode change):
- Deterministic present field inside the hotspot ring seeded from
  (hotspot.x, hotspot.y, period jump tick); contact against local TICK_END
  position updates a tab-local count and a catch/lid flourish.
- Client sends core USE only while local count > 0 and decrements it; at 0 it
  shows "no presents" and sends nothing. Server USE stays the unchanged frozen
  UseTable roll; never add a server present count or zero-present reject.
- Keep RESULT toast gift names and USE box flourish; add local present HUD.
  Update docs/client.md, ChristmasGame/content.md/GameIdeas.md notes.

Verify after each slice:
- export PATH="$HOME/.dotnet:$PATH"; cd submissions/fantasy-mmo-pilotMike;
  dotnet test FantasyPilotMikeTests/FantasyPilotMikeTests.csproj
- Publish with ./build.sh (ReadyToRun) and run one telemetry-off 8-core quick
  check (~200 bots, 120 s) and, if the anchor/observer set changed, a local ramp
  at the last baseline (18 000 on open-pads). Revert any slice that breaks
  conformance or regresses the baseline.
- Regenerate web/protocol.js with dotnet run --project tools/GenProtocolJs when
  constants move, and commit the output.
```
