# Terrain world plan

The map decisions live in [`../ChristmasGame/docs/terrain-plan.md`](../ChristmasGame/docs/terrain-plan.md). This file is the server gate. If the two disagree on a walk rule, [`../Plan.md`](../Plan.md) wins. If they disagree on the valley, the game plan wins.

`terrain.txt` is the Christmas valley walk mask (`CreateValley()`). `ChristmasGame/terrain-candidate.txt` is the same bytes for preview and regen. Gate that opened the swap: validator clean, chase sample hold matched density, ramp deferred to the end. Spawn stays uniform (Q7).

`CreateDensity()` remains a fixture for density-shaped unit tests. It no longer describes the scoring file.

**Status 2026-12-18 (ADR-016 Phase 1 and Phase 2 landed).** The accepted directions are recorded in [`../Plan.md`](../Plan.md) as **ADR-014** (client presents at the hotspot), **ADR-015** (fixed boss period anchors), and **ADR-016** (layered valley and 525-unit spawn reject). This file is the implementation plan for those ADRs. ADR-016 Phase 1 added `TerrainMap.CreateLayeredValley()` and `TerrainLayeredValleyTests` (F-SpawnFloor): validator empty, 1,468 spawn cells, 2,315 hotspot cells, 6,352 basin cells, minimum cell-square gap 525.5949, trailhead `(column 183, row 239)`. Phase 2 precomputes the legal-spawn mask at map load and applies the 525-unit reject in `DrawUniformSpawn` (`TerrainSpawnRejectTests`, F-SpawnReject), falling back to the layer-0 rule when the mask is empty (current scoring valley and `CreateDensity()`). Next slice is candidate/biome/preview artifacts, chase sample, and local ramp. Current scoring `terrain.txt`, hotspot-positioned boss, and wire are unchanged until each gate below passes.

> **History.** The distributed-spawning task below was written in `9665c38` on `perf-run` and was
> overwritten when the valley merge replaced this file. It is restored here for continuity. Its
> geometry was written against the old **atrium** map (`CreateAtriumDraft`, nine discs), not the
> current valley. The **Valley update** section below is the current feasibility result and
> supersedes the atrium-specific coordinates.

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

## Valley update — layered valley for spawn rejection (ADR-016, 2026-12-18, Phase 1 landed)

Current valley (`CreateValley()`, `terrain.txt`) is `free 1` / `hotspot 1`: every layer-0 cell in the basin is hotspot-legal. There are **no** layer-0 cells more than 525 units from a hotspot cell, so a 525-unit spawn reject has nowhere legal to land. A terrain change is required before the reject can be turned on.

Layered valley, implemented as `TerrainMap.CreateLayeredValley()` with the same cell-center geometry as `CreateValley()` and `TerrainValidator`:

| Layer | Bit | Valley cells | Mask | Role |
|---|---|---|---|---|
| 0 | `1` | Basin cells within **540** units of square center `(4600, 5400)` — the town floor | `3` (layers 0 and 1) | Spawn and walking. Not a hotspot layer |
| 1 | `2` | Rest of the basin outside the town floor and the hotspot field | `2` | Walkable transit and 525-unit buffer. Not spawn, not hotspot |
| 2 | `4` | Hotspot/present field: basin cells whose cell square is **>525** from every layer-0 cell square | `6` (layers 1 and 2) | Hotspot/present landing. Free, so bots can stand/walk on it |
| 3 | `8` | Crag (everything outside the basin), plus one north-rim trailhead cell | `8`; trailhead `10` (layers 1 and 3) | Locked. Keeps a `REJECT 17` cell within free-layer walking distance of spawn |

Headers: `free 7` / `hotspot 4`.

Paper counts from the proposed construction:

- Spawn cells (layer 0): **1,468** cells — the town disc around the square.
- Hotspot cells (layer 2): **2,315** cells — about **36%** of the 6,352 basin cells, covering the eastern/southern valley including the mere and snow/pine.
- Minimum cell-square gap between any spawn cell and any hotspot cell: **525.59** units (required: >525).
- Blocked cells: 0. Dead zones: none. Free-layer graph connected; allowed graph connected including the locked crag through the trailhead cell.

Notes and caveats:

- **Hotspot path:** period 0 lands uniformly in the hotspot field. Later 3,000-unit jumps from inside the ~2,000-wide basin will usually miss the hotspot mask, redraw up to 1,000 tries, and `SnapToNearest` to a hotspot cell on the field boundary. That is legal core behavior and bots reproduce it. Verify the 50% chase hold on the real map; widen the hotspot field or shrink the town floor if the snap behavior feels off.
- **Spawn redraw:** with layer 0 only in the town, the existing uniform `DrawUniformSpawn` loop (`[0, 10000]²`, redraw until layer 0) already lands outside 525 by construction. Do not change the distribution casually. Phase 2 implements the explicit 525-unit reject as a legal-spawn mask precomputed at map load (`TerrainMap.AllowsSpawn`; uniform world acceptance into the town floor is about 0.9%, roughly 110 draws per join), with a layer-0 fallback when the mask is empty. Reopening Q7 needs its own `Plan.md` decision/ADR.
- **Layers and REJECT 17:** `free 7` makes layer 1 free, so the old crag `2` mask cannot stay layer 1. Move the crag to locked layer 3 (`8`) and make one north-rim cell `10` (layer 1 + locked layer 3). Bots on free layer 1 can reach it and must get `REJECT 17` when asking for layer 3.
- **Phase 1 landed:** `TerrainMap.CreateLayeredValley()` is the seeded generator beside `CreateValley()`. `TerrainLayeredValleyTests` covers F-SpawnFloor: `TerrainValidator.Validate` is empty, layer-0 cells are exactly the town floor (1,468), layer-2 cells are exactly the hotspot field (2,315), minimum cell-square gap is 525.5949 units (`25 * sqrt(442)`), no blocked cells or dead windows, and the trailhead is the north-rim nearest-center buffer cell `(183, 239)` reachable on free layer 1 with layer 3 locked. Generator counts match the paper numbers. The generator is not yet in scoring `terrain.txt`; `CreateValley()`, candidate/biome/preview artifacts, boss anchors, wire, and `web/` are unchanged. A draft preview artifact is not part of this phase.
- **Phase 2 landed:** `TerrainMap` precomputes a compact legal-spawn mask at construction (`AllowsSpawn`/`AllowsSpawnCell`, `LegalSpawnCellCount`, `HasLegalSpawn`): a cell is legal when layer 0 is allowed and its square is more than 525 units from every hotspot-legal cell square (525 exactly rejects; the layered valley has 1,468 legal cells). `DrawUniformSpawn` accepts only legal-spawn cells when the mask is non-empty, and keeps the existing layer-0 rule when it is empty (current scoring valley and `CreateDensity()`); the open map still stands on the first draw. `TerrainSpawnRejectTests` (F-SpawnReject) cover the layered mask, parsed-map round trip, the 525/550 boundary, welcome redraws, and the legacy fallback. Scoring `terrain.txt`, hotspot-positioned boss, wire, and `web/` are unchanged.
- **Next slice:** regenerate `ChristmasGame` candidate/biome/preview with the layered mask and colors, run `tide-bot --mode check` and a 200-bot chase sample, and clear a local ramp before replacing scoring `terrain.txt` and updating Plan Q6/Q7.

## Presents as hotspots (ADR-014, 2026-12-18 review)

**Feasible, client-side only, with one core constraint to respect.**

- The hotspot itself stays core and server-owned: position/radius from the seed and map, `HOTSPOT` (`0x86`) on join/jump, bots recompute and check it. The browser does not receive `HOTSPOT_SEED`; it only receives the `HOTSPOT` frame plus `TICK_END` positions. "Presents fall at the hotspot" is therefore a client presentation of the existing core hotspot, not a client-generated hotspot.
- Client design: derive a deterministic present field inside the hotspot ring from `(x, y, period/jump tick)` with a small JS PRNG so every nearby client shows the same shower; fall/contact against the local player's `TICK_END` position; keep a local `presents` count in the tab. Contact increments the count and plays a catch flourish. No new opcode, no server state, no extra per-observer bytes; bots ignore all of it.
- `USE` rule: the core `USE` action cannot be refused because the local count is 0. Every accepted `USE` must roll the frozen `UseTable`, add to the balance, and answer `RESULT` within 2 ticks; the only legal `USE` reject is `REJECT(0x03, 15)` for cooldown. Bots stand and `USE` all run and must keep passing odds/balance checks; the server must answer them from the same code path.
- Smallest compliant game rule: the local client shows a present count and only sends the core `USE` input when the local count is above 0 (decrementing it). At 0 it shows "no presents" and does not send. The server still answers any valid `USE` it receives. This is client input gating, not a server reject; do not add a server-side present counter or gate before a new ADR/opcode.
- Later option (post-freeze, new ADR): server-authoritative present count as one cold field on `SessionRow` (beside `NextUseTick`) plus a rare reliable personal frame — still cannot change the core USE odds/balance.
- Files to update later: `web/app.js` (present field, contact, local count, USE input behavior), `web/index.html` copy, `docs/client.md` (present layer and USE flow), `ChristmasGame/content.md` (gift names already label `USE` outcomes), and ring-skin docs once the boss leaves the hotspot. No `Plan.md`, opcode, or server tick change is needed for the client-only version.

## Bosses at fixed sensible locations (ADR-015, 2026-12-18 review)

**Feasible, but only with a new ADR that supersedes the boss-position half of ADR-011/ADR-013.** Current law says the one boss's position **is** the hotspot (`Plan.md` ADR-011, `docs/game-layer-constraints.md`, `ChristmasGame/docs/terrain-plan.md`). The terrain file has one `hotspot` mask, so per-period hotspot anchoring is not possible. Fixed anchors decouple the boss from the hotspot.

Proposed period anchor table (all inside the walkable basin, on layer 0/1 free ground; `period = tick / 1200 % 5`, phase 1 shares the period-4 anchor):

| Period | Boss | Anchor `(x, y)` | Why |
|---|---|---|---|
| 0 | Goblin King | `(5000, 5000)` | Open snow at valley center; outside the town floor, in the layer-1 buffer |
| 1 | Arakokra | `(5000, 5900)` | North crag approach; crag stays locked scenery outside the basin |
| 2 | Medusa | `(5400, 4600)` | Center of the mere (frozen lake). Keep the ice walkable on layer 0/1; all sides are then within the 150 range |
| 3 | Tannenbaum | `(4600, 5400)` | The tree sprite at the square center |
| 4 | Santa / Krampus | `(4600, 5400)` | The Christmas market / square; phase 1 swaps silhouette and cast on the same anchor |

Caveats:

- **Medusa over the mere:** the mere is currently a walkable biome tint, not water. Anchoring at its center works with the frozen-ice fiction. Making the mere non-walkable would leave only the short-axis shore (140 from center) inside the 150 cast range and require a new ice layer or a range change; do not do that in the first pass.
- **Spawns near boss anchors:** with the town floor around the square, players can spawn near the Tannenbaum/Santa anchor. Spawn rejection targets hotspots only; if that is undesirable, add a spawn-floor exclusion around the boss anchor as a separate rule, not as part of the hotspot reject.
- **Zero-extra-byte option (recommended for freeze):** put the anchor table in shared server constants and export it to `web/protocol.js` via `tools/GenProtocolJs`. The client already derives the period from `tick / HOTSPOT_PERIOD % 5`; it draws the boss and its floor at that anchor. The 11-byte `0xA0` frame stays unchanged. Alternative: extend `0xA0` with `f32 x, f32 y` (new ADR + golden tests); only needed if anchors ever move.
- **Server changes:** add one anchor lookup (pure table) beside the roster; change cast range/hit target in `World.ApplyParkedCasts` from `Hotspot.X/Y` to the anchor; change the `Engaged` flag/threshold in `SnapshotPacker` and the engaged telemetry split in `World` from hotspot to anchor; emit `0xA0` to observers within 150 of the anchor (worst-observer extension bytes stay the same or drop — hotspot observers are no longer forced to receive the boss frame). `BossSim` remains one struct; `Boss.Sync` and the clock roster are unchanged.
- **Benchmark:** bots ignore `0xA0` and still chase the core hotspot (presents). Only humans split between hotspot presents and boss anchors, so the core score should not regress; still re-run a local ramp because the active observer set for the 11-byte frame changes.
- **Client:** draw boss silhouette, cast bar, HP band, telegraph, and period floor at the anchor table instead of the hotspot; the hotspot ring becomes the present-drop/ring visual. Update the ring skin in `web/app.js` (currently period floor color is painted at the hotspot) and `docs/client.md` / `ChristmasGame/docs/terrain-plan.md` ring-skin sections.
- **Fixtures/docs:** update `F-Cast`/boss-frame tests to the anchor and add the F-BossAnchor period/anchor test (anchor inside walkable basin, reachable from free ground). ADR-015 is recorded in `Plan.md`; `docs/game-layer-constraints.md`, `docs/world-tick-flow.md`, `docs/client.md`, `ChristmasGame/content.md`, `ChristmasGame/Plan.md`, and `ChristmasGame/docs/terrain-plan.md` are updated with the anchor table. Keep them in sync when the server slice lands; current code still references `Hotspot.X/Y`.

## What needs to change, ordered

1. **Decisions first (paper):** recorded 2026-12-18 in `Plan.md` ADR-014/015/016 and mirrored in `ChristmasGame/docs/terrain-plan.md`, `ChristmasGame/content.md`, `docs/game-layer-constraints.md`, `docs/world-tick-flow.md`, `docs/client.md`, `ChristmasGame/Plan.md`, `ChristmasGame/GameIdeas.md`, `docs/phase-2.md`, and `AGENTS.md`. Update `Plan.md` in the same change whenever a decision moves.
2. **Terrain generator (ADR-016, Phase 1 landed):** `CreateLayeredValley()` beside `CreateValley()` (free 7 / hotspot 4, town floor, buffer, hotspot field, locked crag/trailhead), validator clean, and `TerrainLayeredValleyTests` covering F-SpawnFloor. Still pending in a later slice: regenerate `ChristmasGame` candidate/biome/preview artifacts and wire preview colors for the layered masks.
3. **Spawn reject (ADR-016, landed):** the precomputed legal-spawn mask/reject is in `DrawUniformSpawn` with an empty-mask layer-0 fallback; next is candidate/biome/preview artifacts, then chase sample and ramp.
4. **Boss anchors (ADR-015):** roster constants + `World`/packer anchor switch + client anchor drawing + tests (F-BossAnchor, update F-Cast); keep the 11-byte frame if using the shared table.
5. **Client presents (ADR-014):** local deterministic present field, contact/count, USE input gating and flourish; docs/client updates. No server wire change.
6. **Then measure:** `tide-bot --mode check`, chase sample, then a local ramp before changing scoring `terrain.txt`; revert anything that drops the locked score.

## Out of scope here

- Swapping scoring `terrain.txt` or updating Q6/Q7 before the chase sample and ramp gate.
- NPC townsfolk, shops, chat, or extra bosses.
- Changing visibility cell size or movement speed.
- Treating Docker Desktop chase % as the official hold.
