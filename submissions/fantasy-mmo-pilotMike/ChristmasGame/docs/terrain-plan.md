# Terrain plan

Decisions for the Christmas valley. This file is the map spec. [`../../Plan.md`](../../Plan.md) wins if a server rule disagrees. Scoring `terrain.txt` is now the experimental open-pads walk mask (`CreateOpenPads()`, `free 3` / `hotspot 2`) per ADR-017; no ramp has run on it yet. The layered valley (`CreateLayeredValley()`, `free 7` / `hotspot 4`) remains a fixture/history; its 2026-12-18 gate passed (`tide-bot --mode check` CONFORMANT; telemetry-off 8-core full ramp score 11,500).

Plot stays in [GameIdeas.md](../GameIdeas.md). The roster stays in [content.md](../content.md). This file does not add entities.

## What was decided

One snow valley, about the size of today's density square. The mountain is the locked ground outside it.

**Current scoring map (as committed, updated 2026-12-18, ADR-017).** `terrain.txt` is the experimental open-pads map `free 3` / `hotspot 2`: every cell allows layer 0 (default mask `1`; 160,000 layer-0 cells, 0 blocked, no crag rim). Nine 7x7 pads of mask `3` (layers 0 and 1) are centered at cell columns/rows 80, 200, 320 (cols/rows 77..83, 197..203, 317..323; world centers 2000, 5000, 8000; 3000-unit spacing); those 441 cells are the only layer-1 and hotspot-legal cells. A 3x3 mask-`9` patch at columns 198..200, rows 140..142 is open layer-0 floor outside every pad; layer 3 is not in `free 3`, so it is the locked-layer demo for `REJECT 17`. The 525-unit spawn reject is active over the open floor (140,875 legal spawn cells, legal-spawn mask precomputed at load). No ramp or check has been run on this map yet. The boss is at the fixed period anchor from ADR-015 (landed 2026-12-20); identity is defeat-driven under ADR-018 (HP-0 hold, distinct pieces, 3-piece Santa summon at the market anchor, Santa→Krampus on defeat, Krampus-defeat reset to Grubnas the Goblin King, reliable `STORY` `0xA3`). The hotspot's 1,200-tick clock no longer selects the boss row.

**Implemented 2026-12-20 (ADR-014, ADR-015, ADR-018; ADR-016 landed as fixture/scoring history).**
- **Boss anchors (ADR-015) and final battle (ADR-018):** the boss sits at its fixed period anchor, not the hotspot; the client draws the boss, period floor, telegraph, and HUD there from reliable `STORY` identity. Defeating a boss advances the row after a 30-tick hold: 3 distinct trophy pieces summon Santa at `(4600,5400)`, defeating Santa spawns Krampus (period 4 phase 1) at the same anchor, and defeating Krampus resets to Grubnas the Goblin King. Period 0 is Grubnas the Goblin King; period 3 is The Tannenbaum (the fourth trophy boss, skipped once the 3-piece gate is met).
- **Presents at the hotspot (ADR-014):** the core hotspot stays server-seeded. The client draws a deterministic present shower inside its ring, keeps a tab-local collected count, and gates its `USE` and `CAST` (`F`) inputs on that count (one present per send; "No presents" at 0). Server `USE`/`CAST` remain the unchanged core paths. The period floor moves with the boss anchor.
- **Layered valley (ADR-016, landed; fixture after ADR-017):** the layered map used `free 7` / `hotspot 4` so layer 0 is a town spawn floor, layer 1 is walkable buffer, layer 2 is the hotspot/present field (>525 units from layer 0), and layer 3 is the locked crag. Phase 1 landed `CreateLayeredValley()` plus `TerrainLayeredValleyTests` (F-SpawnFloor): validator empty, 1,468 spawn cells, 2,315 hotspot cells, minimum cell-square gap 525.5949, trailhead `(183, 239)`. Phase 2 landed the precomputed legal-spawn mask and 525-unit reject in `DrawUniformSpawn` (`TerrainSpawnRejectTests`, F-SpawnReject), with a layer-0 fallback when the mask is empty. The candidate artifacts were regenerated, the candidate passed conformance/chase/ramp on 2026-12-18 (score 11,500), and scoring `terrain.txt` was swapped to the verified layered candidate. Scoring `terrain.txt` was then swapped the same day to the experimental open-pads map (ADR-017); the layered valley remains a fixture generator (`CreateLayeredValley()`), with its geometry and counts kept for `TerrainLayeredValleyTests` and layered `TerrainSpawnRejectTests`. The old valley (`CreateValley()`, `free 1` / `hotspot 1`) is a fixture/history only: `free 1` / `hotspot 1`, layer 0 in the basin, north trailhead cells `3`, crag outside locked layer 1 (`2`), town/frozen mere/pine band as tints on walkable snow.

The fight floor matches the boss because the client repaints the period floor at the boss anchor. The file still has one `hotspot` mask; there is no per-period hotspot list (the bots recompute the hotspot from the seed and map file alone).

| Period | Boss anchor (ADR-015) | Place | Period floor |
|---|---|---|---|
| Grubnas the Goblin King | `(5000, 4350)` | Open snow just south of the center pad/hotspot bubble; layer 0 walkable | Warm cobble |
| Arakokra | `(5000, 5650)` | Open layer-0 snow north of the center pad | Wind-scoured rock |
| Medusa | `(5400, 4600)` | Frozen mere center; ice stays walkable, open layer 0 on scoring map | Cracked black ice |
| The Tannenbaum | `(4600, 5400)` | Tree at the square center, open layer-0 floor on scoring map | Lit snow, ornament green |
| Santa, then Krampus | `(4600, 5400)` | Christmas market / square, open layer-0 floor on scoring map | Market gold, then soot and pine |

Krampus spawns at the same anchor when Santa is defeated (ADR-018), not on a mid-period clock tick, and is not a sixth place. The wizard is a client moment on trophy boss defeats, not a cell. The hotspots remain uniform in the hotspot-legal cells (the 441 layer-1 pad cells on scoring open-pads; the layer-2 field on the layered fixture) and are the present-shower locations; the hotspot clock is independent of boss identity.

## Where the files are

| Path | Role |
|---|---|
| [terrain-plan.md](terrain-plan.md) | This spec |
| [`../../terrain.txt`](../../terrain.txt) | Scoring map. Experimental open pads (`CreateOpenPads()`, `free 3` / `hotspot 2`) |
| [`../../FantasyPilotMike/Terrain/TerrainMap.cs`](../../FantasyPilotMike/Terrain/TerrainMap.cs) | Parse, write, `CreateOpenPads()`, `CreateDensity()` fixture, `CreateValley()`, `CreateLayeredValley()` fixture |
| [`../../FantasyPilotMike/Terrain/TerrainValidator.cs`](../../FantasyPilotMike/Terrain/TerrainValidator.cs) | Static CORE rules. The chase hold is not in here |
| [`../../FantasyPilotMike/Program.cs`](../../FantasyPilotMike/Program.cs) | `TERRAIN` env overrides the file. Unset loads `terrain.txt` from the build output |
| [`../../../../docs/CORE.md`](../../../../docs/CORE.md) | Terrain format, slide, hotspot redraw |
| [`../../docs/terrain-world-plan.md`](../../docs/terrain-world-plan.md) | Layer/spawn, boss-anchor, and present prep (ADR-014–017) plus the score gate. Not a second map |
| [terrain-picture.md](terrain-picture.md) | Client picture: fills, path, edge ink, props. Not a second map |
| [`../../docs/client-dressing-plan.md`](../../docs/client-dressing-plan.md) | Tokens and snow. The valley fill is the picture doc |
| `crates/common/src/terrain.rs` | Reference method only: `tidepool_map()` samples cell centers from closed-form shapes. Do not reference that crate from this entry, and do not copy the coast |

Cell size is 25. The grid is 400×400. A cell's sample point is its center, `(25c + 12.5, 25r + 12.5)`. Visibility stays on the 50-unit grid.

## Permissions and tint

Two grids, one function.

**Walk mask — current scoring map (`terrain.txt`, ADR-017 open pads).** Headers `free 3`, `hotspot 2`.

| Nibble | Layers | Where | Role |
|---|---|---|---|
| `1` | 0 | Every cell except the pads and locked patch (159,550 cells) | Open floor: walking and spawn (subject to the 525-unit reject). Not hotspot-legal |
| `3` | 0 and 1 | Nine 7x7 pads centered at cell columns/rows 80, 200, 320 (cols/rows 77..83, 197..203, 317..323; 441 cells) | Pad marker. The only cells allowing layer 1 and the only hotspot-legal cells; layer 0 also walkable |
| `9` | 0 and 3 | 3x3 patch at columns 198..200, rows 140..142 (9 cells) | Locked-layer/trailhead demo on open layer-0 floor outside every pad. Layer 3 is not free, so probing layer 3 gets `REJECT 17` |
| `0` | — | Unused | No blocked cells; no crag rim |

Layer 0 is free on all 160,000 cells. Layer 1 is free in `free 3` but allowed only on the 441 pad cells. Layers 2 and 3 are locked. The legal-spawn mask rejects cells whose square is within 525 units of any hotspot-legal pad cell, leaving 140,875 legal spawn cells over the open floor.

**Walk mask — layered valley fixture (`CreateLayeredValley()`, ADR-016, no longer scoring).** Header `free 7`, `hotspot 4`: layer 0 town spawn floor, layer 1 walkable buffer, layer 2 hotspot field, locked layer-3 crag (`8`) plus layer-1 trailhead (`10`), as specified in ADR-016 and `docs/terrain-world-plan.md`. Kept for `TerrainLayeredValleyTests` and layered `TerrainSpawnRejectTests`; minimum cell-square gap between layer-0 and layer-2 cells is 525.59 units on paper.

**Walk mask — legacy valley fixture (`CreateValley()`, no longer scoring).** Header `free 1`, `hotspot 1`: layer 0 in the basin (`1`, snow/pine/cobble/ice), crag outside locked layer 1 (`2`), north trailhead cells `3` (layers 0 and 1, so a bot can walk up to a locked layer and get `REJECT 17`), `0` unused. Kept as a validator/legacy-spawn fixture only.

Layer 0 must stay free. Under `free 3` (scoring open pads) layer 1 is free but present only on pads; under `free 7` (layered fixture) layers 1 and 2 are free. The 525-unit reject uses a precomputed legal-spawn mask at load (`TerrainMap.AllowsSpawn`; an empty mask falls back to the layer-0 rule on fixtures/open maps). On the open-pads map the reject leaves 140,875 legal cells; corner slack is 12.5√2 = 17.7, so cell-square distance is checked rather than center distance. Layers remain a walk mask, not a visibility split. Walk speed stays 5 units per tick on every legal cell. Ice is not slippery. Hills do not slow anyone.

**Biome grid** (client tint only). The server never reads it. Same 400×400 order, one digit per cell, no header.

| Digit | Tint | Where |
|---|---|---|
| `0` | Open snow `#d4e0ec` | Basin interior |
| `1` | Pine `#3d5c4a` | Inner band, 100 units wide |
| `2` | Cobble `#c4a574` | The square |
| `3` | Ice `#b7c9d4` | The mere |

The biome grid uses the same valley stamps on all three generators (`CreateValley`, `CreateLayeredValley`, `CreateOpenPads`) as client tint only; the server never reads it. On the scoring open-pads map there is no crag, and the stamps are painted over the whole grid (snow default, pine shore, ice mere, cobble square); walk masks ignore biome. The client paints layered-fixture crag as rock `#6e6258` when that fixture is loaded (outside the basin region; do not infer crag from a layer bit on the locked-layer fixtures).

Stamp order, later stamps win on the biome grid only. The valley fixture walk masks ignore town, mere, and pine; `CreateOpenPads()` keeps the biome stamps and uses the open-pads mask. Under **ADR-016 (fixture generator)**, `CreateLayeredValley()` uses a closed-form classification of basin cells (town floor within 540 of the square center, hotspot field >525 from every layer-0 cell, layer-1 buffer, locked crag, one north-rim trailhead); the biome stamps stay unchanged.

1. Fill every cell with `2`.
2. Carve the basin. Those cells are `1` and biome `0`.
3. Pine band: basin cells whose inward distance is at most 100. Biome `1`. Mask stays `1`.
4. Stamp the mere, then the square, as biome only.
5. North trailhead: basin cells whose north neighbor is crag, mask `3`. Biome stays whatever step 3–4 wrote (pine, on this shape).

The tree is a sprite at the square's center. It is not a walk cell and not a biome digit. Houses, stalls, and fences are sprites on the cobble. They are not nibbles.

## Shapes

Sample the SDF at the cell center. Inside means `s <= 0`.

Rounded box, half-extents `b` before the corner is cut, corner radius `r`:

```
q = (|x - cx| - bx + r, |y - cy| - by + r)
s = min(max(qx, qy), 0) + sqrt(max(qx, 0)² + max(qy, 0)²) - r
```

| Shape | Kind | Placement | Legacy valley mask (fixture) | Layered valley mask (fixture, ADR-016) |
|---|---|---|---|---|
| Basin | Rounded box, center `(5000, 5000)`, `b = (1000, 1000)`, `r = 200` | The current square `[4000, 6000)²` with the corners cut | `1`, except the north trailhead `3` | Town floor `3` within 540 of square center; hotspot field `6`; else `2`; north-rim trailhead `10` |
| Crag | Everything outside the basin | The range | `2` | `8` (locked layer 3) |
| Pine | Basin cells with `-100 <= s < 0` on the basin SDF | A 100-unit shore inside the rim | unchanged `1` | follows basin layer above |
| Square | Rounded box, center `(4600, 5400)`, `b = (180, 130)`, `r = 40` | West of center, clear of the pine band | unchanged `1`, biome `2` | town floor `3`, biome `2` |
| Mere | Ellipse, center `(5400, 4600)`, radii `(200, 140)` | East of center, opposite the square | unchanged `1`, biome `3` | hotspot field `6`; stays walkable ice on free layers |
| Tree | Sprite at `(4600, 5400)` | Square center | none | none |
| Boss anchors | Points from ADR-015 | `(5000,4350)`, `(5000,5650)`, `(5400,4600)`, `(4600,5400)` | n/a | All inside walkable open snow; periods 0/1 are outside the 525-unit hotspot bubble, all anchors are outside the radius-200 hotspot ring |

On the scoring open-pads map the walk mask ignores these shapes (layer 0 everywhere, mask `3` pads, mask `9` patch); the biome stamps still use them. All ADR-015 anchors are walkable on the open-pads map (Grubnas the Goblin King at the center pad, the others on open layer-0 floor).

The basin is convex, so a straight chord between two basin points stays on snow. Landmarks do not change the walk mask. v1 has no blocked cells and no random outcrops. A later outcrop has to stay under about 176 units of radius or an aligned 250×250 window of `0` fails validation, and it has to be re-checked against the chase.

**Hotspot redraw (current scoring, open pads).** The hotspot mask is layer 1 only, so the redraw accepts one of the 441 pad cells. Landings are uniform within the nine 7x7 pads; the pad centers are spaced 3,000 units, matching the hotspot jump, so later jumps usually land on or snap to the nearest pad cell under the existing `HotspotPath` rule; that is legal CORE behavior and bots reproduce it. On the layered fixture the hotspot mask is layer 2 only, so the redraw accepts a cell in the layer-2 field and later 3,000-unit jumps usually snap to the nearest layer-2 cell. The one mask still serves every period, and the boss no longer depends on the landing because of ADR-015.

**Legacy hotspot redraw (fixture only).** On the old valley fixture (`CreateValley()`, `free 1` / `hotspot 1`) the hotspot redrew up to 1,000 times until the cell allowed layer 0, which was the whole basin. Do not add a per-period mask to pull one period onto one landmark; ADR-015 handles per-period boss positions with the anchor table instead.

On open snow the bots look up to 64 cells ahead and walk the straight line at 100 units/s while that line is clear (`LOOKAHEAD` in `crates/bot/src/nav.rs`). A 3,000-unit jump inside this basin is about 30 seconds. Keep the interior clear so that line stays clear. Do not score the map with a Manhattan ratio.

## Ring skin

Client only. **Current code (ADR-015 landed 2026-12-20; ADR-018 defeat-driven identity landed 2026-12-20):** draws the period floor at the boss anchor from `BOSS_ANCHORS` (`web/protocol.js`) using the reliable `0xA3` `STORY` period/phase (defeat-driven; Krampus is period 4 phase 1); the boss silhouette, telegraph, and HUD also sit at that anchor. The hotspot ring is the deterministic falling-present shower (ADR-014) and keeps its core 1,200-tick hotspot clock. The biome file supplies the ground outside the blend. The ring does not read the walk mask to decide the boss's color. The floors, radii, and fade stay as listed.

| Band | Draw |
|---|---|
| `r ≤ 200` | That period's floor, full strength |
| `200 < r ≤ 300` | Blend back to the permanent biome |
| Ring at 300 | Faint track. This is the chase checkpoint (1.5 × radius 200) |

| Period | Floor |
|---|---|
| Grubnas the Goblin King | `#c4a574` |
| Arakokra | `#8a8078` |
| Medusa | `#2a3e4e` |
| The Tannenbaum | `#2f6b45` |
| Santa | `#e0b050` |
| Krampus | `#2a2420` |

Fade in over 1.5 seconds on the jump. Identity and position change on the same tick, so there is no crossfade between bosses.

Done on `feat/terrain` (`web/app.js`). Prove with `?dress=1`. Generator slices do not touch `web/`. Tokens, snow, and these ring floors stay as they are. The valley fill, the path, and the props are [terrain-picture.md](terrain-picture.md).

## Worktree

The submission checkout stays on `fantasy-pilotMike` for server work. Terrain slices run in other worktrees and merge into `feat/terrain` only. There is already a worktree at `../mmo-server-challenge-m7` on `m7-packaging`. Do not remove it and do not reuse that directory.

`feat/terrain` is cut from the commit that contains this file. Do not merge `feat/terrain` back into `fantasy-pilotMike` unless that merge is the task. Slice 4 already replaced scoring `terrain.txt` with the valley.

One-time parent, from the repo root, after this file is on `HEAD`:

```bash
git branch feat/terrain HEAD
git worktree add ../mmo-server-challenge-feat-terrain feat/terrain
```

Each slice, from that parent worktree:

```bash
cd ../mmo-server-challenge-feat-terrain
git status   # clean, on feat/terrain
git worktree add -b feat/terrain-<slice> ../mmo-server-challenge-terrain-<slice> HEAD
```

Do the slice in `../mmo-server-challenge-terrain-<slice>`. Commit there. Then merge and remove it:

```bash
cd ../mmo-server-challenge-feat-terrain
git merge --no-ff feat/terrain-<slice>
cd /Users/michaeldileo/src/coding-challenges/mmo-server-challenge
git worktree remove ../mmo-server-challenge-terrain-<slice>
git branch -d feat/terrain-<slice>
```

Run the `worktree remove` from a checkout that is not the slice directory. If the slice worktree has uncommitted files, stop and ask. Do not `worktree remove --force`.

Put `~/.dotnet` first on `PATH` before `dotnet test`. The system .NET 10 SDK cannot build this entry.

## Slices

| Slice | Branch | Touches | Done when |
|---|---|---|---|
| 1. Generator | `feat/terrain-generator` | `FantasyPilotMike/Terrain/`, `tools/GenTerrain`, `FantasyPilotMikeTests`, `ChristmasGame/terrain-candidate.txt`, `ChristmasGame/terrain-biome.txt`, `ChristmasGame/terrain-preview.html` | Done. Validator empty; candidate files match the function; preview opens. `terrain.txt` unchanged |
| 2. Chase sample | `feat/terrain-chase` | A note in this file: chase % and the command. No map swap | Done. See Chase sample below |
| 3. Ring skin | `feat/terrain-ring` | `web/app.js` only, and only when dressing is not editing it | Done. `?dress=1` shows period floor inside 200 and permanent tint outside 300. No new entities |
| 4. Score gate | `feat/terrain` | `terrain.txt` (+ density file-match test) | Done. Scoring file is the layered valley candidate. Validator empty; chase sample matched density hold; ramp gated 2026-12-18 (score 11,500) |

Unset `TERRAIN` loads scoring `terrain.txt` (open-pads map). Preview may still use `TERRAIN=ChristmasGame/terrain-candidate.txt` (same bytes). `build.sh` keeps copying `terrain.txt`.

`tools/GenTerrain` is a console project, the same pattern as `tools/GenProtocolJs`. It calls `TerrainMap.CreateOpenPads()`, runs `TerrainValidator.Validate`, and writes the three ChristmasGame files. A test fails if `terrain.txt` or the candidate drifts from `CreateOpenPads()`. `CreateDensity()` stays as a density-shaped fixture for unit tests; `CreateLayeredValley()` stays as the ADR-016 layered fixture; `CreateValley()` stays as a fixture/history.

Outcrops, `free F`, a world-border rim, and per-boss hotspot cells are out. So are caves, cellular automata, mazes, erosion channels, and tiled continents on the walk mask.

## Chase sample (slice 2)

macOS, `PORT=7100`, `HOTSPOT_SEED=1`, 200 bots, 120 s, 2026-12-14. No map swap.

| Map | Conformant | Within 1.5 radii (per period) | `REJECT 17` |
|---|---|---|---|
| Candidate `ChristmasGame/terrain-candidate.txt` | yes | 100%, 99% | PASS (31 probes) |
| Density `terrain.txt` (baseline) | yes | 99%, 100% | PASS (33 probes) |

Candidate matches the density hold. Commands (server in one shell, bot in another; put `~/.dotnet` first on `PATH`):

```bash
# server — candidate
cd submissions/fantasy-mmo-pilotMike
PORT=7100 HOTSPOT_SEED=1 ASPNETCORE_ENVIRONMENT=Production \
  TERRAIN="$PWD/ChristmasGame/terrain-candidate.txt" \
  dotnet run --project FantasyPilotMike/FantasyPilotMike.csproj -c Release --no-launch-profile

# bot — from repo root
./target/release/tide-bot --port 7100 --seed 1 --transport udp --mode check \
  --count 200 --secs 120 \
  --terrain submissions/fantasy-mmo-pilotMike/ChristmasGame/terrain-candidate.txt
```

Density baseline uses the same ports/seed/count/secs with `TERRAIN=terrain.txt` and `--terrain …/terrain.txt`.

## Score gate

Old valley gate opened on 2026-12-14 without a re-ramp (ramp deferred to the end at that time); the layered ADR-016 gate closed 2026-12-18:

- `TerrainValidator.Validate` empty on the candidate and on scoring `terrain.txt`.
- Chase sample: `tide-bot --mode check` CONFORMANT on the layered candidate (visibility 100%, chase hold 100% within 1.5 radii at both checked periods, `REJECT 17` probes 27/27).
- Local ramp on the layered candidate, telemetry off, 8-core pin: **11,500** (tie-break 69,268 B/player/s, first fail 12,000 on tick p95/p99 only, half-step 11,500 PASS, every passing step conformant). The candidate then replaced scoring `terrain.txt`.

**Open-pads experimental swap (2026-12-18, ADR-017).** Scoring `terrain.txt` was replaced the same day by `CreateOpenPads()` (`free 3` / `hotspot 2`), byte-identical to `ChristmasGame/terrain-candidate.txt`; validator empty, 160,000 layer-0 cells, 441 mask-3 hotspot cells, 9 mask-9 cells, 0 blocked, 140,875 legal spawn cells. Published ReadyToRun ramps (8-core pin, seed 42, telemetry off): from 10 000 all steps 10 000–15 000 PASS (cap hit; tie-break 34 859); from 14 000, 14 000–18 000 PASS, 19 000 FAIL (tick p95/p99 543/626 ms, input p95 112 ms, vis 100%), half 18 500 FAIL (821/899 ms), score **18 000**, tie-break **49 808 B/player/s**, odds PASS. No standalone `tide-bot --mode check` or telemetry-on cliff yet. The map is kept.

Current scoring: spawn stays uniform over `[0, 10000]²` onto the precomputed legal-spawn mask. On the scoring open-pads map layer 0 is allowed on every cell (160,000 cells), and at map load the server precomputes a legal-spawn mask that rejects any draw whose cell square is within 525 units of any hotspot-legal pad cell (441 pad cells; 140,875 legal spawn cells). An empty mask (`CreateDensity()`, legacy `CreateValley()` fixture, layered `CreateLayeredValley()` fixture) falls back to the layer-0 rule. The layered valley (ADR-016) passed validate, count test, chase hold, and a local ramp (score 11,500) before it was swapped out; its geometry and counts remain fixture coverage (`free 7` / `hotspot 4`, 1,468 legal cells). Spawn rejection targets hotspot cells only, not boss anchors.

## Next work prompt

Terrain slices 1–4 are done (layered valley walk mask history, chase sample, ring skin,
client picture), and the ADR-016 scoring swap is history (2026-12-18). Scoring
`terrain.txt` is now the ADR-017 experimental open-pads map; the layered valley remains a fixture. Leave GenTerrain (it now emits open-pads), candidate/biome/preview, chase sample notes, and the ring skin alone unless a follow-up asks. Tokens, snow, boss silhouette, and cast HUD stay with the
dressing / phase-2 track. The valley fill on the canvas is
[terrain-picture.md](terrain-picture.md). A score ramp on the open-pads map
belongs in the end-of-window measure lane, not a terrain redo; the open-pads map ramp gate is done (18 000 from 14 000 start; 19 000 FAIL, half 18 500 FAIL; 10 000 start reaches 15 000 cap). Next is the telemetry-on cliff around 18–19k in `PerformancePlan.md`, then story-lane boss anchors and presents.
