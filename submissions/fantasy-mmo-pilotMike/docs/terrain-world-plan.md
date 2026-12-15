# Terrain world plan

Iterative plan to replace the copied density `terrain.txt` with a Christmas fantasy map that still passes CORE validation and the chase hold. This is paper and tooling first. `docs/phase-2.md` lists **map redesign** as not in the Dec 13–26 boss window: do not swap the committed scoring map until a local score is locked and a ramp re-checks 3500. `Plan.md` stays the server spec. Q7 stands: **spawn stays uniform**; towns are scenery, not spawn points.

Scale Track A (atrium / multi-pocket density for measurement) is in [`../PerformancePlan.md`](../PerformancePlan.md). Draft maps for cliffs are fine; shipping a new committed `terrain.txt` still waits on validate + ramp evidence and a `Plan.md` note when Q6 moves.

## What exists today

| Piece | Role |
|---|---|
| `terrain.txt` | Committed map. Header `free 1` / `hotspot 1`. Layer 0 on cells `[160, 240)`, row 239 is `3`, elsewhere `2` |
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
5. **Locked layers** — keep `free 1` / `hotspot 1` for phase 2 (bots never unlock). A later `3`-style unlock strip is optional scenery for `REJECT 17` demos; it is not required for the boss loop.
6. **Density goal** — keep a large contiguous layer-0 interior so chasers can pile up (current square `[4000,6000)²` works). Shrinking free area raises bytes/observer; measure before shipping.

### Headers

| Header | Phase-2 default | Revisit when |
|---|---|---|
| `free` | `1` (layer 0 only) | After score lock, if a free skiff-like layer is wanted |
| `hotspot` | `1` (subset of free) | If hotspot should prefer a subset of free cells |

Layer 0 must stay free. Hotspot mask ⊆ free. At least one cell must allow a hotspot layer.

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

1. **Decisions** — fill the design questions above (one page).
2. **Generator sketch** — one seeded function + validate in a test; do not replace committed `terrain.txt` yet.
3. **Preview** — dump a PNG or HTML heat-map of layer masks (optional worktree tool).
4. **Chase sample** — 200 bots, 120 s, same seed as usual; record chase % and any `REJECT 16/17` surprises.
5. **Score gate** — only after phase-2 measure work and a locked local score: swap committed `terrain.txt`, update README/`CreateDensity` docs, re-ramp.
6. **Dressing hook** — hand the region legend to [`client-dressing-plan.md`](client-dressing-plan.md) (which cells tint as snow / square / wood).

## Out of scope here

- Spawning players in towns (Q7).
- NPC townsfolk, shops, chat, or a second boss cell.
- Changing visibility cell size or movement speed.
- Treating Docker Desktop chase % as the official hold.

## Done when (planning phase)

- Design questions answered.
- A generator or import path can emit a map and print validator errors.
- A written note says whether the candidate beats or matches the density map on chase % without replacing the committed file yet.

## Done when (ship map)

- Committed `terrain.txt` validates.
- `tide-bot --mode check` CONFORMANT with that file.
- Local ramp still clears the last good count (3500 unless a later official number replaces it).
- Client dressing legend matches the regions (even if dressing ships later).
