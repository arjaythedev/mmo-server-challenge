# Valley picture

Client drawing of the Christmas valley. [`terrain-plan.md`](terrain-plan.md) wins on the walk mask, the biome digits, the ring floors, and the radii. [`../../docs/client-dressing-plan.md`](../../docs/client-dressing-plan.md) wins on tokens, snow counts, and the hotspot glow. This file wins on the ground fills, the path, the edge ink, the props, and the paint order among those layers.

The server never reads this picture. `terrain.txt` is now the ADR-017 open-pads walk mask (`free 3` / `hotspot 2`: layer 0 on every cell, nine 7x7 layer-1 pads at world 2000/5000/8000, 3x3 mask-9 locked-layer patch); the valley fills are client tint only and the old basin/crag masks remain fixture history. Props are drawings, not entities.

**2026-12-18 plan deltas; 2026-12-20 client slices landed (ADR-014, ADR-015, ADR-018).** `web/` now paints the period floor/boss disk at the fixed boss anchor (`BOSS_ANCHORS`: `(5000,4350)` open snow south of center pad, `(5000,5650)` open snow north of center pad, `(5400,4600)` mere, `(4600,5400)` square/market) using the reliable `STORY` identity (defeat-driven: 3-piece Santa at the market, Krampus on Santa's defeat, Grubnas reset on Krampus's defeat) and draws the hotspot ring as the present-shower ring (ADR-014), which no longer takes the period floor. The `?dress=` fixtures seed the matching story period and `B` steps through defeat/wizard/spawn states. The static valley picture remains over the ADR-017 open-pads map (layer 0 everywhere, nine 7x7 layer-1 pads at 2000/5000/8000 for hotspot/present landing, mask-9 locked patch), so the valley fills/props are visual dressing over open floor, not a fenced basin. The dress fixtures set the matching period: `?dress=1` period 0 at `(4400,5000)` hotspot (anchor off-frame), `?dress=square` period 4 at `(4600,5400)`, `?dress=market` period 4 at `(4510,5435)` near the Hot Chocolate vendor, `?dress=mere` period 2 at `(5400,4600)`, `?dress=path` period 0 near `(5000,5000)` path camera (anchor off-frame at `(5000,4350)`).

## What was decided

The boss disk is 400 units across. The square is 360 wide and the mere is 400 wide, so a landing on either landmark covers its fill. Under ADR-015 the boss anchors are fixed: Medusa's disk sits on the mere, The Tannenbaum/Santa/Krampus on the square/market, Grubnas the Goblin King on open snow, and Arakokra on the north approach; ADR-018 advances the identity on defeat, not on the clock. The fill is allowed to disappear under the disk. The kerb, the shore, and the silhouettes are drawn after the disk, so the place survives.

The disk stays the period floor at full strength inside 200, fading to the permanent ground by 300. Those hexes and radii are the ring skin already in `web/app.js`. A translucent multiply was considered and rejected: it would wash out a floor that slice already paints opaque.

Ground colors stay the terrain-plan fills. A replacement palette and a white veil over pine and cobble were considered and rejected. Grubnas the Goblin King's floor is the same cobble as the square, so a landing on the town does not change the fill. The roofs, the kerb, and the tree are that picture.

The four mere pines stay the shore landmarks. Two bare trees sit on the east shore, and a seeded client-only scatter of pines, bare trees, and winter animals fills the open snow and pine band. The scatter is not an entity, not collidable, and not on the wire.

## Axis

World `+y` is north. The trailhead is the basin cells whose neighbor at `r + 1` is crag. Canvas `sy` increases with world `y`, so north is toward the bottom of the screen. A billboard is anchored at a ground point and extends screen-up, toward decreasing world `y`.

Skyline props sit on the screen-far side of a landmark. That side is compass south. A roof row on compass north would grow down the screen and paint over the crowd.

## Fills

Static copy of the open-pads biome in `web/app.js`. Sample the cell center `(25c + 12.5, 25r + 12.5)`. Do not fetch `terrain.txt` or `terrain-biome.txt`. Build the region grid once.

Stamp order, later stamps win:

1. Every cell is snow.
2. Basin cells with `-100 <= s < 0` are pine.
3. Mere, then square.

The scoring walk mask has no crag. Out-of-world samples may still use the rock fill. A trailhead cell on the valley fixtures keeps the biome stamp.

| Region | Where | Fill |
|---|---|---|
| Snow | Open floor, including outside the old basin | `#d4e0ec` |
| Pine | Inner band, 100 units | `#3d5c4a` |
| Cobble | The square | `#c4a574` |
| Ice | The mere | `#b7c9d4` |
| Crag | Out of world only | `#6e6258` |

Rounded box, half-extents `b`, corner radius `r`. Inside means `s <= 0`.

```
q = (|x - cx| - bx + r, |y - cy| - by + r)
s = min(max(qx, qy), 0) + sqrt(max(qx, 0)² + max(qy, 0)²) - r
```

| Shape | Kind | Placement |
|---|---|---|
| Basin | Rounded box, center `(5000, 5000)`, `b = (1000, 1000)`, `r = 200` | The valley |
| Square | Rounded box, center `(4600, 5400)`, `b = (180, 130)`, `r = 40` | Cobble |
| Mere | Ellipse, center `(5400, 4600)`, radii `(200, 140)` | Ice |

`(dx / 200)² + (dy / 140)² <= 1` is inside the mere. Fill whole cells whose center falls in the region. One flat color per region. A per-cell shade reads as a 60-pixel checkerboard at zoom 2.4.

The old density drawing goes away: slate `#9aafc2`, and the snow rectangle on `[4000, 6000)`.

## Chamfer

After the fills, one contour between different region ids. Marching squares on the region grid, evaluated at cell centers, so the contour crosses each shared edge at its midpoint. A stair corner becomes a 45° cut of half a cell (12.5 units). Cache the paths.

| Stroke | Width | Color | Which boundaries |
|---|---|---|---|
| Snow lip | 8 | `#f4f8fa` at 55% alpha, on the snow side | A side is open snow |
| Seam | 4 | `#2a3a40` at 18% alpha, on the other side | Every region change |

The lip and the seam are ground treatment. They sit under the disk.

## Path

One trodden band from the square's southeast mouth to the mere's northwest shore. The mere is southeast of the square: center `(5400, 4600)` against `(4600, 5400)`. The gap along that diagonal is about 785 units. The band changes no cell and no speed.

Cubic Bézier, world points:

| Point | Position |
|---|---|
| P0, square mouth | `(4730, 5270)` |
| P1 | `(4866, 5036)` |
| P2 | `(5150, 4950)` |
| P3, mere shore | `(5285, 4715)` |

Sample 32 segments. Outer width 72, inner width 48. Over the first and last 80 units of length, scale both widths so the outer width reaches 110 at each mouth. Outer fill `rgba(28, 40, 48, 0.06)`. Inner fill `rgba(28, 40, 48, 0.10)`. Draw the ribbon over the chamfer and under the disk.

The mouth `(4730, 5270)` is the basin-side hit of the square along the diagonal. It sits on the flat south edge, 10 units west of the southeast corner curve. The shore point `(5285, 4715)` is the ellipse hit from the mere center toward the square.

## Edge ink

Draw this after the disk and before prop shadows. Widths are world units.

| Mark | Geometry | Stroke |
|---|---|---|
| Kerb | Square rounded box inset 8: same center, `b = (172, 122)`, `r = 32` | 6 units, `rgba(70, 62, 52, 0.35)` |
| Shore | Mere ellipse, radii `(200, 140)` | 6 units, `rgba(60, 95, 110, 0.45)` |
| Inner rim | Mere ellipse, radii `(192, 132)` | 8 units, `rgba(240, 250, 252, 0.25)` |

A 6-unit line is about 14 pixels at zoom 2.4, one token tall.

## Props

Billboards. Each prop is cached flat-filled paths. Anchor is the bottom center. The path extends screen-up. Y-sort the anchors with the player tokens. No collision, no row in `ents`.

Landmark props stay at the sizes below. Scatter animals are smaller so they read beside the player token. No garlands, lights, or wreaths.

| Prop | Size | Count | Fill |
|---|---|---|---|
| Tree | 40 × 96 | 1 | `#1d2a2e`, snow cap `#f4f8fa` |
| Roof | 96 × 64 | 3 | Planes `#4a3831` and `#332725`, cap `#f4f8fa` |
| Stall | 44 × 38 | 2 | Awning `#9c4036`, posts `#3a2a22` |
| Vendor stall | 58 × 66 | 3 | Striped awning, `#3a2a22` posts/counter, vendor figure and goods (below) |
| Pine | 36 × 80 | 4 landmarks, plus scatter | `#1d2a2e`, snow cap `#f4f8fa` |
| Bare tree | 40 × 76 | 2 mere-east landmarks, plus scatter | `#3a2a22` |
| Deer | 24 × 34 | scatter | `#6e4a32`, antler `#cbb892` |
| Fox | 20 × 17 | scatter | `#c45a28`, tail `#b44e20`, tip `#f4efe6` |
| Hare | 16 × 22 | scatter | `#6a513c`, belly `#efe4d4`, tail `#f4efe6` |

The tree is a trunk plus three stacked triangles, wider than a pine. It is the Tannenbaum landmark and it stays at the square's center. Its crown stops 14 units short of the roof anchors, so it does not cover the row.

Roofs are gable pentagons (eaves, two slopes, a ridge). The middle roof gets a 10 × 16 chimney. The two outer roofs each get one 6 × 8 window, `#e8a060`.

Stalls are an awning trapezoid, two posts, and a counter.

**Market vendor stalls (client-only, 2026-12-20).** The three vendor stalls are cached multi-path props in the same billboard style as the roofs: wood posts/counter, flat-path vendor figure (body, face, hands, themed hat), goods on the counter, striped awning trapezoid. They are drawings, not live NPCs. Each has `vendor` metadata with its display name, line, `topOffset: 66`, and proximity radii (`enterR: 80`, `stayR: 95`). No inventory, purchase, balance, chat, collision, or `ents` row.

| Vendor | Anchor | Theme / goods | Speech line |
|---|---|---|---|
| Hot Chocolate | `(4435, 5440)` | Cocoa `#6f3b2a` / cream `#f0d9b5` awning, cream mug with cocoa rim | "Here's your overpriced hot chocolate!" |
| Candy Cane | `(4600, 5535)` | Red `#b02a2a` / white `#f4f4f4` awning, white hooked cane with red bands | "Here's a candy cane!" |
| Gingerbread | `(4765, 5435)` | Green `#2f6b45` / gold `#e0b050` awning, brown gingerbread figure with white icing | "Here's a gingerbread man!" |

Vendor figures share skin `#e8d7c0`, wood `#3a2a22`, and aim the speech bubble tail at `anchor.y - 66`. Proximity enters at 80 units and stays until 95 for the active vendor; only the nearest qualifying vendor shows a bubble. Fade in is 120 ms and fade out is 200 ms. The warm bubble panel is `rgba(48,28,18,0.90)` with border `rgba(240,200,120,0.65)` and text `#fff4dc` (11 px `IBM Plex Sans`), wrapped to 1–2 lines (max ~220 px) and clamped to the viewport.

Pines are three stacked triangles and a trunk, one union path.

Shadows are ground decals, drawn before the y-sort: one ellipse at the anchor, 0.55 of the prop width by 8 units tall, `rgba(28, 40, 48, 0.28)`.

### Anchors

Square center `(4600, 5400)`. Compass south is screen-up.

| Prop | Anchor | Notes |
|---|---|---|
| Tree | `(4600, 5400)` | Square center |
| Roof | `(4440, 5290)` | South edge, 20 units inside, west |
| Roof | `(4540, 5290)` | South edge, middle, with the chimney |
| Roof | `(4640, 5290)` | South edge, east. Right edge stops near `x = 4688` |
| Stall | `(4707, 5191)` | Outside, west of the mouth |
| Stall | `(4809, 5293)` | Outside, east of the mouth |
| Vendor stall, Hot Chocolate | `(4435, 5440)` | West of the tree, near the kerb |
| Vendor stall, Candy Cane | `(4600, 5535)` | Near the north edge, centered on the tree axis |
| Vendor stall, Gingerbread | `(4765, 5435)` | East of the tree, near the kerb |

The two decorative stalls leave the mouth clear and sit clear of the east roof. The three vendor stalls surround the tree without blocking the mouth, roofs, or existing stalls.

Mere center `(5400, 4600)`.

| Prop | Anchor | Notes |
|---|---|---|
| Pine | `(5217, 4672)` | Flanks the arrival, outside the ellipse |
| Pine | `(5327, 4783)` | Flanks the arrival, outside the ellipse |
| Pine | `(5320, 4442)` | Screen-far shore |
| Pine | `(5480, 4442)` | Screen-far shore |

The ice interior has no props. A square view holds 9 landmark props (tree, 3 roofs, 2 decorative stalls, 3 vendor stalls). A mere view holds the 4 pines and the 2 east-shore bare trees. The landmarks are about 1,130 units apart, so one screen does not hold both sets.

Bare trees: trunk plus four forked branches, 40 × 76, at `(5610, 4570)` and `(5610, 4670)`.

Woodland scatter is client-only. A seeded PRNG places pines, bare trees, deer, foxes, and hares on snow and pine. It skips cobble, ice, the trail, 280 units around the square, the mere keep-out, the two open-snow boss anchors, and the landmark anchors. Trees stay 176 units off the trail centerline so a screen-up crown does not cover the ribbon. Scatter pines and bare trees may scale between 0.86 and 1.14. Animals idle with a small bob. Only props near the camera are drawn.

## Paint order

In `frame()`, after this slice:

1. Region fills.
2. Chamfer lip and seam.
3. Path ribbon.
4. Ring skin: side effect of the landed ADR-015/ADR-014/ADR-018 slice: full period floor inside 200, blend to 300, track at 300 at the current STORY boss anchor; the hotspot ring draws the present shower (presents render after the boss/telegraph and before actors).
5. Kerb, shore, inner rim.
6. Prop shadows.
7. Far snow, then the hotspot glow. Counts and colors unchanged (`SNOW_FAR_N` 40).
8. Props and tokens, one list, sorted by anchor `y`.
9. Near snow, unchanged (`SNOW_NEAR_N` 18).
10. Vendor proximity speech bubble (when active), drawn after near snow and the wizard front so text stays readable.

## Proof

`?dress=1` stays the open-snow ring shot. Camera and hotspot stay at world `(4400, 5000)` with the player on the radius-200 ring. Do not move that fixture.

Add four flags. Each reuses the dress crowd and sets `me.tick` so the ring is already faded in.

| Flag | Camera and hotspot | What it shows |
|---|---|---|
| `?dress=square` | `(4600, 5400)`, tick 4800 (period 4) | Santa period floor at the square anchor; tree, roofs, two decorative stalls, three vendor stalls, and the kerb stay visible; presents at the hotspot ring |
| `?dress=market` | player/camera `(4510, 5435)`, hotspot `(4600, 5400)`, tick 4800 (period 4) | Hot Chocolate vendor stall and its speech bubble (`Here's your overpriced hot chocolate!`) inside talk radius; market stalls and tree in view |
| `?dress=mere` | `(5400, 4600)`, tick 2400 (period 2) | Medusa period floor on the frozen mere anchor; shore, rim, and four pines stay visible; presents at the hotspot ring |
| `?dress=path` | `(5008, 4992)`, tick 0 (period 0) | Valley path band; period 0 anchor/floor is off-frame at `(5000,4350)`; presents at the hotspot ring |

Serve `web/` over HTTP and open those five URLs. Zoom stays 2.4.

## Slice

Branch `feat/terrain-picture`. Same worktree ritual as [`terrain-plan.md`](terrain-plan.md). Touch `web/app.js` only.

Done when the five dress URLs match the proof table, the density rectangle and `#9aafc2` are gone, and the ring floors, snow caps, token paths, and hotspot glow are unchanged. No edit to `terrain.txt`, `TerrainMap.cs`, `build.sh`, or the generator. No `tide-bot` run: the walk mask does not change.

## Next work prompt

```
Read ChristmasGame/docs/terrain-picture.md and draw that picture.
Also read terrain-plan.md (ring skin, fills) and docs/client-dressing-plan.md
(tokens, snow). Those two win where this file says they win.

Edit web/app.js only, on a feat/terrain-picture worktree. Replace the density
square in drawGround with the valley fills, chamfer, path, edge ink, and the
ten props. Add ?dress=square, ?dress=mere, and ?dress=path. Leave ?dress=1
coordinates, ring floor hexes, ring radii, snow caps, token paths, and the
hotspot glow alone.

Do not edit C#, terrain.txt, or build.sh. Do not fetch a map file. Do not add
entities, collision, or a second hotspot mask. Do not draw the boss. Do not
add the deferred bare trees unless this slice's four dress URLs already match.

Prove all four dress URLs in the browser at zoom 2.4.
```
