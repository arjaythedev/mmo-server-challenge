# Terrain world plan

Iterative plan to replace the copied density `terrain.txt` with a Christmas fantasy map that still passes CORE validation and the chase hold. This is paper and tooling first. `Plan.md` stays the server spec. Q7 still stands in code: spawn is a uniform redraw onto layer 0. The town task below grows the layer-0 floor a later near-hotspot reject would use. It does not turn that reject on.

Scale Track A (atrium / multi-pocket density for measurement) is in [`../PerformancePlan.md`](../PerformancePlan.md). Draft maps for cliffs are fine; shipping a new committed `terrain.txt` still waits on validate + ramp evidence and a `Plan.md` note when Q6 moves.

## What exists today

| Piece | Role |
|---|---|
| `terrain.txt` | Committed map. `TerrainMap.CreateAtriumDraft`: `free 3` / `hotspot 1`. Nine layer-0 discs, radius 400, centers at cells 80 / 200 / 320. Every other cell is free layer 1. `CreateDensity` is the old square and is not this file |
| `FantasyPilotMike/Terrain/TerrainMap.cs` | Parse, write, `CreateDensity()` |
| `FantasyPilotMike/Terrain/TerrainValidator.cs` | Static CORE rules 1–5 (not the 50% chase hold) |
| Challenge `docs/CORE.md` → Terrain | File format, movement slide, validity, hotspot redraw |
| Tidepool `data/tidepool_terrain.txt` | Reference fishing map (`free 3`, `hotspot 2`) — different fiction |

Cell size is **25 units**. Grid is **400 × 400**. Visibility stays on the **50-unit** grid. Digits are hex bitmasks of layers 0–3 that may stand in that cell (`0` = blocked).

## Design questions (answer before generating)

Record answers in this file or in `ChristmasGame/content.md` under a short “World” note. Do not invent shopkeeper entities.

### Fiction and regions

1. **How many named regions?** Suggestion: snow field (most of the free layer-0 belt), one town square (cosmetic only), one locked “high crag / deep wood” band (layer 1+), and the hotspot-legal disc family (layer 0 cells the hotspot may land in).
2. **What is a “town” on this map?** Only cell masks and later client tint — not NPC rows, not spawn bias, not lantern entities. Pass/fail: zero live entities.
3. **Boss areas?** The boss **is** the hotspot. There is no second authored boss cell. “Boss arena” means: enough contiguous hotspot-legal cells, open approaches, and client dressing at the ring. Period identity still rotates every 1,200 ticks wherever the path lands.
4. **Blocked cells (`0`)** — walls, cliffs, frozen rivers? Cap **≤20%**. Prefer soft shape (coasts, ridges) over mazes; rule 6 fails mazes that break the chase hold.
5. **Locked layers** — the town-and-market task uses `free 7` / `hotspot 4` so Santa can land on layer 2 without landing on the town. Bots never unlock. Layer 3 is the `REJECT 17` patch. The old `free 1` / `hotspot 1` square is `CreateDensity`, not the committed file.
6. **Density goal** — keep a large contiguous layer-0 interior so chasers can pile up (current square `[4000,6000)²` works). Shrinking free area raises bytes/observer; measure before shipping.

### Headers

| Header | Committed atrium map | Town-and-market draft |
|---|---|---|
| `free` | `3` (layers 0 and 1) | `7` (layers 0, 1, and 2) |
| `hotspot` | `1` (layer 0, every disc) | `4` (layer 2, the market only) |

Layer 0 must stay free. Hotspot mask ⊆ free. At least one cell must allow a hotspot layer.

## Task — town floor outside Santa's landing

The 525-unit reject has nowhere to send a join. `CreateAtriumDraft` paints layer 0 only when a cell center is within 400 of a disc center. Dock and the 3×3 locked patch are those same cells. 400 < 525, and the farthest corner of any such cell is 417.7 units from its disc center (400 + 12.5√2). All 7 173 layer-0 cells sit inside the bubble. Ocean is layer 1, and a welcome has to appear on layer 0, so the redraw cannot step onto the ocean either.

Santa is the hotspot. This task gives him one landing, the Christmas market, and gives joins the town. The town is the center disc already in the map: cell (200, 200), world center (5012.5, 5012.5).

### Why the town center cannot also be the landing

`hotspot 1` means every layer-0 cell is a legal landing. A skirt just outside the 400 disc is still inside 525 of a Santa standing on the rim: the rim is at 400, and 400 + 125 = 525, so a player at 530 can be 130 units from him. Spawn floor near the town center stays legal only when those cells are not hotspot cells.

Use a free layer the town does not allow:

| Layer | Mask bit | Where | Who uses it |
|---|---|---|---|
| 0 | `1` | Town disc and the skirt just outside it | Spawn and walking. Not a hotspot layer |
| 1 | `2` | The rest of the walkable map, including the eight outer discs | Walking only. Not spawn, not Santa |
| 2 | `4` | The market | Santa's landing. Free, so bots can switch onto it |
| 3 | `8` | A few cells on the town edge | Locked. Keeps a `REJECT 17` cell within a short walk of spawn |

Header for the draft: `free 7` / `hotspot 4`. Layer 0 stays free. The hotspot mask is a subset of free. The eight outer discs stop being layer 0; left as layer 0, a uniform redraw still lands on them, including whichever disc Santa would have stood on.

### Distances

Cell size is 25. A cell is outside the reject only when **every** point of it is more than 525 from **every** point of a hotspot-legal cell. The corner slack is 12.5√2 ≈ 17.7, so a center-distance check is short by that much.

Suggested draft, center disc held:

- Town spawn floor: the existing radius-400 disc, plus layer 0 out to **540** units from (5012.5, 5012.5). That is the town center and a thin skirt just outside the current rim.
- Market: layer 2, radius 400, center **60 cells east** of the town, cell (260, 200), world (6512.5, 5012.5). That is 1 500 units, about 15 seconds at a 5-unit step. The market's near edge is then about 1 100 units from the town center.
- The 540 skirt's far corner stays past 525 from that edge (gap on the order of 1 100 − 540 − 18). A thicker skirt means sliding the market farther east. Keep the center gap under 3 000, the hotspot's own jump, so the market still reads as next to the town.
- Market rim cells also allow layer 1 (and, on the side that faces the town, layer 0) so a bot can walk off the ocean or the skirt and switch onto layer 2. The market interior can be layer 2 alone.
- The old 3×3 patch at cells around (200, 191) is layer 2 today (`5`). Move that locked demo to layer 3, mask `9` (layers 0 and 3), still inside the town.

One market means a 3 000-unit jump misses layer 2 and the hotspot snaps back to the nearest market cell. Santa stays on the market. Chasers who are already there satisfy the 1.5-radii hold. The settled crowd is still one disc. What changes is the join: new players appear on the town, outside that disc, and walk across.

### Done when

Generator only. Do not replace `terrain.txt`. Do not change `DrawUniformSpawn`. `CreateDensity` stays the old square.

1. A seeded function next to `CreateAtriumDraft` writes this draft and `TerrainValidator.Validate` returns empty.
2. A test counts two sets. Spawn cells: layer 0 allowed. Landing cells: layer 2 allowed. Every spawn cell's square is more than 525 from every landing cell's square. The spawn count is the town disc plus the skirt, not the eight outer discs.
3. The market is the only layer-2 floor, and its center is the 60-cell east offset above, or a farther east offset written down with the skirt radius that keeps the 525 gap.
4. Chase and a ramp stay later. This task ends when the validator is empty and the count test is green.

## How to create a map

### Path A — extend the density generator (preferred first)

1. Keep `CreateDensity()` as the baseline fixture.
2. Add `CreateChristmasWorld(...)` (or a small `tools/GenTerrain`) that writes cells + headers, then runs `TerrainValidator.Validate`.
3. Commit the generated `terrain.txt` only after validate is empty and a short `tide-bot` chase sample looks healthy.
4. Generator knobs to expose: free-disk radius/center, blocked ridge seeds, optional unlock edge row, RNG seed for reproducibility.

### Path B — hand-edit / paint then import

1. Author in a 400×400 hex-digit grid (spreadsheet, Pixelorama as indexed color, or a tiny HTML painter).
2. Export to the text format: two header lines, then 400 lines of 400 hex digits, no spaces.
3. Load with `TerrainMap.Parse` / existing loader; refuse boot if validate fails (already the server rule).

### Path C — do not copy Tidepool geometry

Tidepool’s land/water/dock layers encode boats. This entry’s fiction is on-foot Christmas fantasy. Reuse the **format and validator**, not the coastline.

## Validation checklist

### Static (must be green before any ramp)

Run `TerrainValidator.Validate` on the candidate map (fixture or a one-shot tool). Failures to clear:

| Error string | CORE rule |
|---|---|
| `blocked cells exceed 20%` | ≤20% `0` cells |
| `aligned 10x10 window is blocked` | No dead 250×250 window |
| `layer 0 is not free` | Bit 0 of `free` |
| `no cell allows layer 0` | Spawnable cells exist |
| `hotspot mask is not a subset of free` | hotspot ⊆ free |
| `no cell allows a hotspot layer` | Hotspot can land |
| `allowed (cell, layer) pairs are not connected` | Full graph connected |
| `free (cell, layer) pairs are not connected` | New players can reach all free pairs |

### Dynamic (bots; not in the C# validator)

1. `tide-bot --mode check` with `--terrain` pointing at the same file the server loads.
2. Official-style hold: **≥50% of chasers within 1.5 radii** one second before each hotspot jump. Prefer aiming at Tidepool-like 100% on a short local hold before trusting a full ramp.
3. Re-run a local ramp at the last good count (protect **3500**). A prettier map that drops the score rejects the map.

### Client / fiction checks (not CORE)

- Hotspot ring still reads; boss paper assumes feet on hotspot.
- “Town” tints do not imply shop opcodes or extra entities.
- Locked strips only appear where `LAYER` reject demos need them.

## Iterative work order

1. **Town and market** — the task above. Draft only; `terrain.txt` stays the atrium map until a ramp says otherwise.
2. **Decisions** — fill the design questions above (one page).
3. **Generator sketch** — one seeded function + validate in a test; do not replace committed `terrain.txt` yet.
4. **Preview** — dump a PNG or HTML heat-map of layer masks (optional worktree tool).
5. **Chase sample** — 200 bots, 120 s, same seed as usual; record chase % and any `REJECT 16/17` surprises.
6. **Score gate** — swap committed `terrain.txt` only after validate, the chase hold, and a ramp that still clears the locked local score. Update `Plan.md` Q6 in that same change. Q7 stays a uniform redraw until `Plan.md` records the reject.
7. **Dressing hook** — hand the region legend to [`client-dressing-plan.md`](client-dressing-plan.md) (town square, skirt, market, snow).

## Out of scope here

- Turning on the 525-unit spawn reject. This file only adds the floor that reject would need. `DrawUniformSpawn` stays the uniform redraw until `Plan.md` says otherwise.
- NPC townsfolk, shops, chat, or a second boss. Santa is the hotspot, and the market is where that hotspot lands.
- Changing visibility cell size or movement speed.
- Treating Docker Desktop chase % as the official hold.

## Done when (planning phase)

- Design questions answered.
- A generator or import path can emit a map and print validator errors.
- A written note says whether the candidate beats or matches the density map on chase % without replacing the committed file yet.

## Done when (ship map)

- Committed `terrain.txt` validates.
- `tide-bot --mode check` CONFORMANT with that file.
- Local ramp still clears the locked score in `PerformancePlan.md`.
- Client dressing legend matches the regions (even if dressing ships later).
