# Terrain plan

Decisions for the Christmas valley. This file is the map spec. [`../../Plan.md`](../../Plan.md) wins if a server rule disagrees. [`../../docs/phase-2.md`](../../docs/phase-2.md) lists **map redesign** as not in the boss window: generate and preview a candidate here, and do not replace the committed scoring map until the score gate at the bottom.

Plot stays in [GameIdeas.md](../GameIdeas.md). The roster stays in [content.md](../content.md). This file does not add entities.

## What was decided

One snow valley, about the size of today's density square. The mountain is the locked ground outside it. The town, the frozen mere, the pine band, and the tree are tints on walkable snow, so the hotspot may land on them. The boss is still the hotspot. Identity follows the period clock, not the cell.

The fight floor matches the boss because the client repaints the ring. A per-period spawn list is not possible: the bots recompute the hotspot from the seed and from the map file alone, and the file has one `hotspot` mask.

| Period | Permanent landmark | Floor painted inside the ring |
|---|---|---|
| Goblin King | Cobble square | Warm cobble |
| Arakokra | The locked crag around the valley | Wind-scoured rock |
| Medusa | Ice mere | Cracked black ice |
| Tannenbaum | The tree sprite at the square's center | Lit snow, ornament green |
| Santa, then Krampus | Square colors, then the pine band | Market gold, then soot and pine |

Krampus is the second half of the Santa period (tick 600 of that 1,200), not a sixth place. The wizard is a client moment on the period boundary, not a cell.

## Where the files are

| Path | Role |
|---|---|
| [terrain-plan.md](terrain-plan.md) | This spec |
| [`../../terrain.txt`](../../terrain.txt) | Scoring map. Density square. Do not replace in a terrain slice |
| [`../../FantasyPilotMike/Terrain/TerrainMap.cs`](../../FantasyPilotMike/Terrain/TerrainMap.cs) | Parse, write, `CreateDensity()`. Add the valley beside it |
| [`../../FantasyPilotMike/Terrain/TerrainValidator.cs`](../../FantasyPilotMike/Terrain/TerrainValidator.cs) | Static CORE rules. The chase hold is not in here |
| [`../../FantasyPilotMike/Program.cs`](../../FantasyPilotMike/Program.cs) | `TERRAIN` env overrides the file. Unset loads `terrain.txt` from the build output |
| [`../../../../docs/CORE.md`](../../../../docs/CORE.md) | Terrain format, slide, hotspot redraw |
| [`../../docs/terrain-world-plan.md`](../../docs/terrain-world-plan.md) | Pointer and the score gate. Not a second map |
| [`../../docs/client-dressing-plan.md`](../../docs/client-dressing-plan.md) | Canvas lane. Owns `web/` until a ring-skin slice says otherwise |
| `crates/common/src/terrain.rs` | Reference method only: `tidepool_map()` samples cell centers from closed-form shapes. Do not reference that crate from this entry, and do not copy the coast |

Cell size is 25. The grid is 400×400. A cell's sample point is its center, `(25c + 12.5, 25r + 12.5)`. Visibility stays on the 50-unit grid.

## Permissions and tint

Two grids, one function.

**Walk mask** (`terrain.txt` shape). Header `free 1`, `hotspot 1`.

| Nibble | Meaning |
|---|---|
| `1` | Layer 0 only. Snow, pine, cobble, and ice. Bots and the hotspot use these cells |
| `2` | Layer 1 only. The crag. Impassable for a new player. Not a blocked cell, so the 20% cap and the 10×10 window do not apply |
| `3` | Layers 0 and 1. The north trailhead, so a bot can walk up to a locked layer and be rejected (`REJECT 17`) |
| `0` | Unused in v1. No interior walls |

Layers 2 and 3 stay unused. Walk speed stays 5 units per tick on every legal cell. Ice is not slippery. Hills do not slow anyone.

**Biome grid** (client tint only). The server never reads it. Same 400×400 order, one digit per cell, no header.

| Digit | Tint | Where |
|---|---|---|
| `0` | Open snow `#d4e0ec` | Basin interior |
| `1` | Pine `#3d5c4a` | Inner band, 100 units wide |
| `2` | Cobble `#c4a574` | The square |
| `3` | Ice `#b7c9d4` | The mere |

A crag cell has no biome digit that matters. The client paints layer-1 cells as rock `#6e6258` when this map is on screen. Until the scoring file is swapped, the live client keeps today's locked tint `#9aafc2` from the density square. Do not change that in the generator slices.

Stamp order, later stamps win on the biome grid only. The walk mask ignores town, mere, and pine.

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

| Shape | Kind | Placement | Walk mask |
|---|---|---|---|
| Basin | Rounded box, center `(5000, 5000)`, `b = (1000, 1000)`, `r = 200` | The current square `[4000, 6000)²` with the corners cut | `1`, except the north trailhead `3` |
| Crag | Everything outside the basin | The range | `2` |
| Pine | Basin cells with `-100 <= s < 0` on the basin SDF | A 100-unit shore inside the rim | unchanged `1` |
| Square | Rounded box, center `(4600, 5400)`, `b = (180, 130)`, `r = 40` | West of center, clear of the pine band | unchanged `1`, biome `2` |
| Mere | Ellipse, center `(5400, 4600)`, radii `(200, 140)` | East of center, opposite the square | unchanged `1`, biome `3` |
| Tree | Sprite at `(4600, 5400)` | Square center | none |

The basin is convex, so a straight chord between two basin points stays on snow. Landmarks do not change that, because they do not change the mask. v1 has no blocked cells and no random outcrops. A later outcrop has to stay under about 176 units of radius or an aligned 250×250 window of `0` fails validation, and it has to be re-checked against the chase.

The hotspot redraws up to 1,000 times until the cell allows layer 0, which is the whole basin. Landings are uniform across the basin, including the square and the mere. Do not add a second mask to pull one period onto one landmark.

On open snow the bots look up to 64 cells ahead and walk the straight line at 100 units/s while that line is clear (`LOOKAHEAD` in `crates/bot/src/nav.rs`). A 3,000-unit jump inside this basin is about 30 seconds. Keep the interior clear so that line stays clear. Do not score the map with a Manhattan ratio.

## Ring skin

Client only. Draws from the `HOTSPOT` message plus the period index (`tick / 1200 % 5`, and Santa's second half at tick 600 of that period). The biome file supplies the ground outside the blend. The ring does not read the walk mask to decide the boss's color.

| Band | Draw |
|---|---|
| `r ≤ 200` | That period's floor, full strength |
| `200 < r ≤ 300` | Blend back to the permanent biome |
| Ring at 300 | Faint track. This is the chase checkpoint (1.5 × radius 200) |

| Period | Floor |
|---|---|
| Goblin King | `#c4a574` |
| Arakokra | `#8a8078` |
| Medusa | `#2a3e4e` |
| Tannenbaum | `#2f6b45` |
| Santa | `#e0b050` |
| Krampus | `#2a2420` |

Fade in over 1.5 seconds on the jump. Identity and position change on the same tick, so there is no crossfade between bosses.

This slice edits `web/`. The dressing lane also edits `web/`. Do not start it while a dressing slice has `web/app.js` open. Generator slices do not touch `web/`.

## Worktree

The submission checkout stays on `fantasy-pilotMike` for server work. Terrain slices run in other worktrees and merge into `feat/terrain` only. There is already a worktree at `../mmo-server-challenge-m7` on `m7-packaging`. Do not remove it and do not reuse that directory.

`feat/terrain` is cut from the commit that contains this file. Do not merge `feat/terrain` back into `fantasy-pilotMike` in these slices. Replacing `terrain.txt` is a later, separate decision after the score gate.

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
| 1. Generator | `feat/terrain-generator` | `FantasyPilotMike/Terrain/`, `tools/GenTerrain`, `FantasyPilotMikeTests`, `ChristmasGame/terrain-candidate.txt`, `ChristmasGame/terrain-biome.txt`, `ChristmasGame/terrain-preview.html` | Validator reports no errors. Candidate files match the function. Preview opens in a browser. `terrain.txt` and `web/` unchanged |
| 2. Chase sample | `feat/terrain-chase` | A note in this file: chase % and the command. No map swap | `tide-bot --mode check` against the candidate, 200 bots, 120 s, seed 1, is conformant, and chasers within 1.5 radii are at the density map's 100% or the slice stops |
| 3. Ring skin | `feat/terrain-ring` | `web/app.js` only, and only when dressing is not editing it | `?dress=1` shows the period floor inside 200 and the permanent tint outside 300. No new entities |
| 4. Score gate | not this branch's default | `terrain.txt` | Only after a locked local score. Re-ramp still clears 3500. Until then, do not open this slice |

Slice 1 writes the candidate with `TERRAIN` left unset for normal runs. A manual preview server uses `TERRAIN=ChristmasGame/terrain-candidate.txt` and the bot uses the same path via `--terrain`. `build.sh` keeps copying `terrain.txt`.

`tools/GenTerrain` is a console project, the same pattern as `tools/GenProtocolJs`. It calls the valley function, runs `TerrainValidator.Validate`, and writes the three ChristmasGame files. A test generates the same bytes and fails if the committed candidate drifts. Keep `CreateDensity()` and the existing density tests. They still describe `terrain.txt`.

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

Do not replace [`../../terrain.txt`](../../terrain.txt) until all of these are true:

- `TerrainValidator.Validate` is empty on the candidate.
- `tide-bot --mode check` with `--terrain` on that same file is conformant, including `REJECT 17` from the trailhead.
- Chasers within 300 units, one second before each jump, match the density map's hold (100% on the short local check).
- A local ramp at the last good count still clears **3500**.

Spawn stays uniform over `[0, 10000]²` and is redrawn until the cell allows layer 0, which puts everyone in the basin. The square is not a spawn point.

## Next work prompt

Slices 1–2 are done. Slice 3 only. If `../mmo-server-challenge-feat-terrain`
is missing, recreate it from the repo root (`git worktree add
../mmo-server-challenge-feat-terrain feat/terrain`), then cut the slice
worktree as in Worktree. Do not start while a dressing slice has
`web/app.js` open. Paste this into a new session whose cwd is the slice
worktree.

```
Implement terrain slice 3 (ring skin) from
ChristmasGame/docs/terrain-plan.md.
Work only in this worktree. The branch is feat/terrain-ring.
When the slice is green, commit, merge --no-ff into feat/terrain
from ../mmo-server-challenge-feat-terrain, then remove this worktree
and delete the slice branch. Do not merge feat/terrain into
fantasy-pilotMike.

Read first: ChristmasGame/docs/terrain-plan.md (Ring skin, Worktree,
Slices), AGENTS.md, docs/client.md, web/app.js. Plan.md wins if a
wire or tick rule disagrees. Do not read a dependency on crates/ or
data/. Dressing's next prompt leaves web/ alone until its juice/boss
gate; do not reopen tokens, snow, or terrain tint from that plan.

Edit web/app.js only. Draw the period floor from the HOTSPOT message
plus the period index (tick / 1200 % 5, Santa's second half at tick
600 of that period). Bands and floor colors are the Ring skin tables:
full strength for r ≤ 200, blend to the permanent biome for
200 < r ≤ 300, faint track at 300. Fade in over 1.5 seconds on the
jump. Identity and position change on the same tick — no crossfade
between bosses. The ring does not read the walk mask for boss color.
The biome file supplies the ground outside the blend; until
terrain.txt is swapped, keep today's locked density tint for normal
play and prove the skin on ?dress=1.

Done when ?dress=1 shows the period floor inside 200 and the
permanent tint outside 300. No new entities. Do not edit terrain.txt,
Program.cs, C#, tools/, build.sh, or ChristmasGame candidate files.
Do not open the score gate. Do not run tide-bot.
```
