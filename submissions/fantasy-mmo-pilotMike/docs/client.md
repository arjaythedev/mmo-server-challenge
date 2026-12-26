# Client lane

The browser client is the committed canvas in `web/`. ADR-002 stands: no WebGL, no bundler, and no Node toolchain on the scoring box. The bridge serves this folder. This process does not speak HTTP.

| File | Role |
|---|---|
| `web/index.html` | Page |
| `web/app.js` | Camera, interpolation, input, valley minimap |
| `web/wire.js` | Frame splitter |
| `web/style.css` | Layout |
| `web/protocol.js` | Generated constants. Regen with `dotnet run --project tools/GenProtocolJs` and commit the output |

The HUD valley chart is client-only. It paints the same static fills as the canvas (open snow, pine shore, ice mere, cobble market), then marks you, nearby visible players, the `HOTSPOT` present ring, and the current `STORY` boss anchor. It does not change spawn, the walk mask, or the wire.

Open snow and the pine shore also carry a seeded scatter of client-only pines, bare trees, deer, foxes, and hares in `web/app.js`. They use the same billboard paths as the landmark props: drawings, not `ents` rows, not collidable, and not on the wire. Nearby tabs see the same scatter. The cobble market, mere ice, trail ribbon, and boss anchors stay clear. Only props near the camera are drawn.

## Next screen

The boss frame is on the wire (ADR-013, opcode `0xA0` in `web/protocol.js`). The Dec 19–23 canvas task in [phase-2.md](phase-2.md) draws it. Path lists and locked HUD sizes below are the silhouette pass (dressing slice 6 / D1–D4).

- Local player, already on the canvas
- The one boss at its period anchor from the shared constants (`web/protocol.js` `BOSS_ANCHORS`, ADR-015); live identity, pieces, and defeated state come from the reliable `0xA3` `STORY` frame (ADR-018)
- An HP band and a cast bar from the `0xA0` frame
- Pieces HUD (`pieces X/3`) driven by `STORY`
- `F` sends `0xA1` aimed with the facing direction (client-gated on the local present count, ADR-014)
- Shapes are enough. No icon atlas and no asset pipeline in this phase

A personal hit result (`0xA2`) is shown only to the attacker. Falling presents at the core hotspot ring, a tab-local count, the client `USE`/`CAST` gate (ADR-014), and static client-only market vendor stalls with proximity speech bubbles are in `web/app.js`. Dress smoke: `web/?dress=1`, `web/?dress=square`, `web/?dress=market`, `web/?dress=mere`, `web/?dress=path`.

## Not this lane

Icons, character art, and a second client stack. Do not add an npm build. `build.sh` does not compile JavaScript.

## Presents at the hotspot and boss anchors (ADR-014, ADR-015) — implemented 2026-12-20

`web/app.js` now draws the period floor, boss silhouette, HP band, cast bar, telegraph, and HUD at the fixed period anchor from generated `BOSS_ANCHORS`. The core hotspot stays the server's `HOTSPOT` frame (x, y, radius 200) and is drawn as the falling-present shower: a deterministic field seeded from quantized `(hotspot.x, hotspot.y)` and the canonical period jump tick with a small local PRNG, so nearby tabs show the same shower. The browser never invents or overrides the hotspot position and never receives `HOTSPOT_SEED`.

### Present collection and client input gating (ADR-014)
- Present landing/rest/fade/respawn phases are driven by the server tick (`me.tick`) in live play. Contact is tested against the local player's `TICK_END` position; a contact marks that present cycle collected in this tab, increments a tab-local `presents` count, and plays a catch/lid flourish at the local dot. Other tabs have their own counts. The count resets on reload; there is no server present entity, inventory, or counter.
- Client `USE` (`E`/`Space`) and `CAST` (`F`) inputs are both gated on the tab-local count: when >0 the client sends the unchanged core frame and decrements the count once; at 0 it shows "No presents" and sends nothing. Server `USE`/`CAST` behavior is unchanged: `USE` rolls `UseTable`, adds to balance, and answers `RESULT` (only legal reject is cooldown `REJECT(0x03, 15)`); `CAST` stays range/cooldown-checked against the boss anchor. Never branch `RESULT`/balance on the local count; never expect a server zero-present reject. Bots are unaffected.
- Demo only: `P` adds 100 to the tab-local present count. It does not send a frame, change balance, or create a server inventory.
- Demo only: `T` sends reliable `0xA4` `TELEPORT`. The server moves the player to the town square `(4600, 5400)` and the next `TICK_END` reports that position. `?dress=` fixtures jump locally.
- Keep the existing `RESULT` toast gift names and the 350 ms USE box flourish; the present count is an additional local HUD element. No new opcode, flag bit, inventory, or balance.
- `docs/client.md` and `ChristmasGame/content.md` own the names; `Plan.md` ADR-014 is the rule. Present drawing is client-side and ignored by bots.

### Boss anchors and floor (ADR-015; identity from ADR-018 STORY)
- `tools/GenProtocolJs` emits the fixed period-anchor table as `BOSS_ANCHORS` in `web/protocol.js`. Boss identity is defeat-driven (ADR-018): the reliable `0xA3` `STORY` frame carries `period`, `phase`, `castId`, `pieces`, and `defeated`; the hotspot's 1,200-tick clock no longer selects the boss. Period 4 phase 1 (Krampus) shares Santa's anchor. See `Plan.md` ADR-015 for the exact `(x, y)` table.
- The boss silhouette, HP band, cast bar, telegraph, period floor, floor color, HUD name, and pieces HUD use `STORY` as authoritative identity; the `0xA0` frame stays 11 bytes and supplies local aim, ticks left, and HP band (`hpBand 0` while defeated). It carries no x/y; the client derives the anchor from the story period. The period floor opens at the anchor even when no boss frame is in range.
- Defeat flow (ADR-018): when `STORY` flips `defeated` to true at HP 0, the outgoing silhouette separates/fades for ~800 ms; trophy bosses (periods 0–3) shrink their trophy and trigger the wizard grab at that anchor. During the 30-tick (1.5 s) hold no silhouette is drawn after the defeat beat; telegraph and cast bar are suppressed. When the next identity spawns, `STORY` carries `defeated=false` and a new period/phase/castId: a fresh boss grows in over ~500 ms (`kind: 'spawn'`), except Santa→Krampus which uses the existing `santaKrampus` path-swap beat. Krampus→Grubnas uses the normal spawn beat. No wizard on Santa or Krampus defeat. The wizard's anchor is captured at defeat time so its bubble stays at the fallen boss location after the next spawn.
- The core hotspot frame/ring is the present-drop visual around the ring. Keep the ring-skin radii and fade timings in `ChristmasGame/docs/terrain-plan.md`; the period floor color follows the boss anchor, not the hotspot. `?dress=1` remains the open-snow present ring at `(4400, 5000)` with period 0 (period 0 anchor at `(5000, 4350)` is off-frame); `?dress=square` uses period 4 at `(4600, 5400)`, `?dress=market` uses period 4 at player/camera `(4510, 5435)` within the Hot Chocolate vendor's talk radius, `?dress=mere` period 2 at `(5400, 4600)`, and `?dress=path` keeps the path camera near `(5000, 5000)` with period 0 (anchor off-frame at `(5000, 4350)`).
- Scoring `terrain.txt` is the ADR-017 open-pads map (`free 3` / `hotspot 2`): layer 0 on every cell, nine 7x7 layer-1 pads at world 2000/5000/8000 (the only hotspot/present landing pads), and a 3x3 mask-9 locked-layer patch. The client valley fill/biome is still a static picture of the valley (snow/pine/cobble/ice) over the open floor; it must not treat the old basin/crag as unwalkable or paint only the basin. The layered valley (`free 7` / `hotspot 4`) is a fixture. The walk mask is not a visibility split.

## Silhouettes and telegraphs

One boss at its fixed period anchor (`BOSS_ANCHORS`; ADR-015 landed 2026-12-20). Paths and colors only. No sprite sheet. Aim 0 is +X. Full path text is [`../ChristmasGame/docs/KagiPathLists.md`](../ChristmasGame/docs/KagiPathLists.md).

| Row | Silhouette | Telegraph |
|---|---|---|
| 0 Grubnas | `moveTo` a wide trapezoid body, `lineTo` a circle head, `arc` a bell with a short clapper line, three small triangles for a crown. Fill `#6b4f2a`. Bell `#d4a017`. | Wedge: `moveTo` the boss, `arc` ±30° out to radius 150, `closePath`. Three radial strips inside that arc, fills `#c9a227`, `#8c2f2f`, `#6b7c3a`. |
| 1 Skree | Two wing triangles and a small diamond body. Fill `#4a5560`. | Lane: a rectangle on the aim, width 40, length 150. Fill `#8a8f86`. |
| 2 Nerissa | Circle head. Six `quadraticCurveTo` snakes for hair. Fill `#1f6b4a`. Hair `#7dffb3`. | Disk to radius 150, stroke `#7dffb3`, three gap sectors left unfilled. Short hail-white strokes on the outer arc, `#f7fbff`. |
| 3 The Tannenbaum | Three stacked triangles, a short trunk rectangle, a five-point star on top. Fill `#0d5c2e`. Star `#f0c84b`. | Circle radius 45, center on the aim at distance 105. Fill `#f0c84b`. |
| 4 phase 0 Saint Nick | Round body, a sack ellipse to one side, a hat triangle. Fill `#8e1b1b`. Trim `#f4f4f4`. | Lane: rectangle on the aim, width 55, length 150. Fill `#e24b4b`, center line `#f0c84b`. The lane is the sleigh. It does not travel. |
| 4 phase 1 Krampus | Same anchor. Two horn curves and a heavier trapezoid. Fill `#2a2420`. Horns `#c4b8a5`. A short tongue path `#c0392b` (silhouette only). | Annulus: two arcs, inner radius 100, outer 125. Stroke `#3a3a3a`. |

Cosmetic substitutes (allowed with the silhouette pass):

- Banner strips are the three wedge fills on Grubnas. They stand in for an army.
- The grey lane (`#8a8f86`) stands in for a boulder. It is the floor of the lane, not a projectile.
- Hail-white flecks (`#f7fbff`) on the Undertow arc stand in for weather. They are strokes, not a storm.
- A small triangle in `#8e1b1b` may sit on any silhouette. It stands in for elves. It is not a second figure.
- Trophy labels, with no portrait and no second character: bell-crown, wing-cloak, snake-hat, and the Tannenbaum star.

## Review of the canvas reply

[`../ChristmasGame/docs/CanvasIdeas.md`](../ChristmasGame/docs/CanvasIdeas.md) is the 2026-12-14 reply to the prompt below. Judged with the pass/fail table in [`../ChristmasGame/Plan.md`](../ChristmasGame/Plan.md). The silhouette and telegraph table above already stands. Cast ranges stay the rows in [`../ChristmasGame/content.md`](../ChristmasGame/content.md). `RESULT` is `u16 outcome` plus the cumulative balance. Every shipped reward is positive. Nothing in this section is in `web/` yet.

| Proposal | Verdict | File | If taken as written | Smallest version |
|---|---|---|---|---|
| A three-part `Path2D` map in `bosses.js`, a local box, height 7–9× a player | Reshape | This file | A new module that replaces the rows above | One screen-space figure at the hotspot, taller than the local dot (radius 7), with a ground ellipse and a 2px near-black stroke. The paths above may bob a few pixels |
| A 300ms cross-fade on every identity change | Reshape | This file | A second transition beside the one-second beat | A period change uses the beat below. Santa to Krampus swaps paths on the same anchor |
| Grubnas as a green body whose trophy is the arms, with no bell | Reshape | This file | Drops the bell the row is built around | Trapezoid, bell, and crown stay. Fill `#6b4f2a`. The trophy is the bell |
| Skree as wing fans, a beak, and talons | Reshape | This file | Replaces the two triangles and the diamond | Those shapes stay. Fill `#4a5560`. The wings may bob |
| Skree's telegraph as a ring of radius 46, centered up to 220 away | Reject | Nowhere | A hit past 150, and a different cast than the lane | The grey lane stays, width 40, length 150 |
| Nerissa as a snake column with seven hair curves, wedge out to 260 | Reject | Nowhere | A second body, and a range past 150 | Circle head, six snakes, disk to 150, three gaps |
| Mirewarden in the interim slot | Reject | Nowhere | A sixth period. The slot is The Tannenbaum | No row |
| Saint Nick as an egg and a beard, lane 40×320, chevrons that march, bag as a trophy | Reshape | This file | A lane past 150, and a sleigh that travels | Round body, sack, hat. Lane width 55, length 150. It does not travel. Santa is not a trophy source |
| Krampus as a jagged pelt with a tongue, and three wedge stripes | Reject | Nowhere | Replaces the annulus with lashes | Horns and the heavier trapezoid stay. Annulus inner 100, outer 125. A tongue path alone is not this proposal; see the path-list review |
| Optional `a0`, `a1`, `len` on the boss message | Reject | Nowhere | Wire fields before the opcode ADR. The roster already fixes the shape | The table above is the shape |
| Telegraph fill under the dots, alpha following the cast bar, a short white flash on resolve | Accept | This file | A length that grows with that alpha | Fill under the dots. Alpha follows the bar. Lengths stay |
| A wizard glyph that rises from a seam and takes a part | Accept as a client-side drawing | This file | A second live entity / NPC (fails ChristmasGame Plan) | Story stands: a flat-path wizard figure drawn only on the client appears in purple smoke on each trophy beat, grabs the piece, speaks one readable line in a bubble, and vanishes. No spawned server wizard, no second NPC entity, no hat module, cloak, or staff NPC |
| That beat driven by a death message and spent HP | Reject now; defer | Nowhere as Phase 2 law | Death opcode, HP 0 despawn, or kill-gated period advance before freeze | Period-change beat stands in for “die” through 2026-12-26. A real HP death system is post-deadline paper (see review below) |
| USE branching on a positive gain, a curse flag, or a missing payload | Reshape | This file | Coal is reward 1, so "positive" draws it as a gift. A curse flag is a new field | Branch on `RESULT` outcome. A missing frame draws nothing |
| Snow, as two screen-space layers and a white cap | Accept, later | This file | Drawing it before the boss frame | Later. Not in `web/` |
| A five-path hat on every dot | Reshape | This file | A second hat system | The `#8e1b1b` triangle already stands in for a hat. It may later sit on a player dot |
| Lantern posts, garlands, and cobble from a position list | Reshape | This file | Authored town points. Spawn stays uniform | Later, one warm glow at the hotspot. No posts and no cobble |
| Camps, a sleigh flyover, adds, vines, shops | Reject | Nowhere | Already not instantiated | No row |

## Kept from that reply

USE toast names (gift label + balance) and the silhouette pass below ship in `web/app.js`.

The boss is one screen-space figure whose feet sit on its period anchor (`BOSS_ANCHORS`; ADR-015). Height is a multiple of the local player radius (7): periods 0–3 are **3×**, Saint Nick is **4×**, Krampus is **5×** (taller than 5× is still open). Ground ellipse: about **1.4×** figure width by **10 px** high, fill `rgba(0,0,0,0.18)`. Stroke is **2 px** `#1a1a1a`. Paths bob **±3 px** on a **~0.8 s** period. They are not a part list and not another file.

A telegraph is the shape in the table, drawn under the dots. Its fill alpha rises while the cast bar runs. The cast bar spans the **telegraph only** (18 ticks). Resolve flash is **1 tick**, white. Grubnas's wedge may carry a few specks in the three strip colors. The arc stays ±30° and the length stays 150.

The HP band is a strip with no number. The frame carries `hpBand` (ADR-013); `hpBand 0` is the defeated state under ADR-018 (the server holds the fallen boss for 30 ticks before the next spawn). The HUD shows the empty strip during the hold and suppresses the cast bar.

On a trophy boss defeat (ADR-018), the current paths separate for less than a second and one of them shrinks to the trophy label: the bell (bell-crown), one wing (wing-cloak), the hair (snake-hat), or the star (The Tannenbaum). That hand-off is the wizard “grab” on the canvas: a client-drawn wizard figure appears in purple smoke beside the fallen boss, reaches the trophy hand point, speaks one readable line in a speech bubble, and then vanishes in purple smoke after the bubble has had time to be read. The wizard is a drawing only; the server credits the piece count in `STORY` and has no wizard entity. Santa to Krampus is the path swap on the same anchor when Santa falls, with no label and no wizard. No wizard on Santa's or Krampus's defeat.

### Wizard trophy drawing (client-side only, 2026-12-20; defeat-triggered)

Trigger: only when a trophy boss falls (periods 0–3: Grubnas the Goblin King, Arakokra, Medusa, The Tannenbaum — `STORY` transitions `defeated false → true` while `period <= 3`). No wizard on Santa's defeat (period 4), no wizard on Krampus's defeat, and no trigger on initial join. The wizard's anchor is captured at defeat time from `BOSS_ANCHORS[period]`. It rides the reliable `STORY` transition (`applyStory`); the server owns piece credit and the defeat hold, and there is no server wizard entity, inventory, or balance change.

Placement and shape: beside the boss at the same period anchor as the boss figure, in screen space. Flat canvas paths and colors only, matching the boss style: 100-tall local box, feet at `(0, 0)`, `k ≈ 0.24`, 2 px `#1a1a1a` stroke, ground ellipse `~0.7·width × 5 px` `rgba(0,0,0,0.18)`. Robe `#5b3a9a`, darker pointed hat `#3d2570`, pale trim `#d9c8f0`, white beard `#f4f4f4`, skin `#e8d7c0`, staff `#7a5a3a` with a gold/purple orb `#c9a227` / `#b48cff`. One arm reaches toward the trophy hand point during the grab.

| ms from period change | Draw |
|---|---|
| 0–450 | 8–12 purple smoke puffs (`#8e5bd6`, `#ba84ff`, darker `#5834a0`) rise and expand beside the anchor; wizard fades/rises in behind them (`alpha 0 → 1`, `scale 0.65 → 1`) |
| 300–650 | Wizard extends its arm to the trophy hand point (`(0, -0.55·H_new)` of the incoming boss); a small purple/gold grab burst marks the hand-off around 600–650 |
| 500–text end | Speech bubble shows one line from the pools in `ChristmasGame/content.md`; minimum read time 3.5 s, length-aware (up to about 4.2 s for longer lines). The defeat state seeds the line so nearby tabs show the same text |
| 620–1000 | Outgoing body/head fade is done; the fallen boss is gone until the next spawn (hold lasts 30 ticks / 1.5 s), while the wizard remains beside the fallen anchor with a ±3 px bob on the ~0.8 s clock |
| text end − 100 to text end + 500 | Purple smoke puff-out in front of the wizard; wizard fades/shrinks away. The next identity spawns after the defeat hold and grows in over ~500 ms |

Speech bubble: dark purple panel `rgba(30,20,50,0.88)`, border `rgba(186,132,255,0.55)`, text `#f4efff` 11 px `IBM Plex Sans`, 1–2 wrapped lines (max width ~220 px), small tail to the wizard, centered above the wizard and clamped to the viewport. Draw it after near snow so it stays readable.

The wizard intentionally outlasts the 1000 ms boss beat so its line can be read; the bubble text duration is `max(3500, min(4200, 1500 + 45 × length))` ms. No server behavior or wire frame changes for this beat.

### Christmas market vendors (client-side only, 2026-12-20)

Three static vendor stalls sit around the square tree in `web/app.js` at the anchors and colors in `ChristmasGame/docs/terrain-picture.md`: Hot Chocolate `(4435, 5440)`, Candy Cane `(4600, 5535)`, and Gingerbread `(4765, 5435)`. Each is a cached flat-path billboard (striped awning, wood posts/counter, vendor figure, goods) with `vendor` metadata (name, line, `topOffset: 66`, `enterR: 80`, `stayR: 95`). They are drawings, not live NPCs, not `ents` rows, and not collidable.

Talk bubbles are tab-local and derived each frame from the local player's position (`me.rx`, `me.ry`). Enter a vendor's radius at `<= 80` units; stay while `<= 95` (hysteresis). Only the nearest qualifying vendor is targeted, so bubbles never stack. Fade in is 120 ms, fade out is 200 ms; standing near keeps the bubble visible, leaving fades it out, and re-entering restarts the fade. Draw nothing when there is no local player (`me.id` falsy).

Bubble style: warm dark panel `rgba(48, 28, 18, 0.90)`, border `rgba(240, 200, 120, 0.65)`, text `#fff4dc` in 11 px `IBM Plex Sans`, 1–2 wrapped lines (max ~220 px), small tail to the stall top (`anchor.y - 66`), centered above the stall and clamped to the viewport. Draw it after near snow and the wizard front so it stays readable. Lines are in `ChristmasGame/content.md`: "Here's your overpriced hot chocolate!", "Here's a candy cane!", and "Here's a gingerbread man!".

There is no inventory, purchase, price, item grant, balance change, persistence, chat, shop UI, new opcode/flag bit, server entity, or wire change. `E`/`Space` (`USE`) and `F` (`CAST`) keep their existing present-gated behavior; proximity talk does not consume presents or override input. `?dress=market` is the proof fixture (period 4, player at `(4510, 5435)` inside the Hot Chocolate radius); `?dress=square` shows all three stalls with no bubble.

The USE toast shows the **gift name and the balance** (no tier word). The USE flourish is three rects (body, lid, ribbon) at the attacker's own dot, on that client only, for about 350ms. Branch on the frame already sent:

| Frame | Draw |
|---|---|
| `RESULT` outcome 0, Coal in the Toe | The lid opens. A dark lump (`#1d1a18`) drops and bounces once |
| `RESULT` outcome 1–4 | The lid opens. A few rects in `#f4f4f4`, `#d4a017`, and `#8e1b1b`. The name may rise |
| `RESULT` outcome 5, The Unopened Gift | The lid stays shut. The name may rise |
| `REJECT` | The box shakes and stays shut |
| No frame | Draw nothing |

Later, and still not in `web/`: snow as two screen-space particle layers plus a small white cap on the boss and on player dots; the red triangle on a player dot; one warm glow at the hotspot. No hat module, no lantern posts, and no cobble town.

## Review — Santa unlock, pieces, clock vs HP (2026-12-14; superseded by ADR-018 on 2026-12-20)

**Update 2026-12-20:** ADR-018 implemented the defeat-driven arc below on `ui/final-battle`. HP 0 now holds the boss defeated for 30 ticks and advances the identity; three distinct trophy pieces summon Santa at the market anchor; defeating Santa spawns Krampus at the same anchor; defeating Krampus resets the cycle to Grubnas the Goblin King. The new `0xA3` `STORY` reliable frame carries period, phase, cast id, pieces, and defeated; `0xA0` is unchanged. The table below is the historical 2026-12-14 review, kept for context.

Fiction under review: the wizard collects pieces from fallen bosses to summon Santa; Santa turns into Krampus on defeat. Clock-only “death” at 1,200 ticks is weak for a fun demo, but a full HP death / unlock gate is too much before feature freeze.

| Proposal | Verdict | File | If taken as written | Smallest version |
|---|---|---|---|---|
| Replace period advance with HP death / kill credit | Reject now; defer | [`../ChristmasGame/GameIdeas.md`](../ChristmasGame/GameIdeas.md) Deferred | Breaks P2-2 / ADR-011 clock roster | Keep clock for periods 0–4. Later: HP 0 authors death and may advance identity |
| Gate Santa until ≥3 pieces on the wire | Reject now; defer | GameIdeas Deferred | New opcode/bits, inventory, or world counter; breaks clock period 4 | Santa stays roster period 4. Pieces are client trophy labels only this phase |
| Piece = new reliable / world opcode or `flags` bits | Reject | Nowhere | ADR-013 `0xA3–0xAF` and bits 1–7 reserved | No new bytes. Trophy paths already name the four pieces |
| Pickup / killing blow / USE on a corpse | Reject | Nowhere | Corpse noun, second USE protocol, or inventory | “Grab” = period-change trophy hand-off (wizard story on the canvas) |
| Wizard is a second NPC who collects trophies | Reject entity; Accept story | This file + GameIdeas | Fails ChristmasGame Plan entity row | Client-drawn wizard trophy beat (2026-12-20); no second entity, trophy shrink is the piece |
| Santa → Krampus on defeat | Reject now; defer | GameIdeas Deferred | Replaces ADR-012 mid-window phase (`tick % 1200 >= 600`) | Clock phase flip stays. Later: defeat of Santa enters Krampus |
| Cosmetic trophies + clock Santa through freeze | Accept | This file | — | Period-change beat already ships (dressing D3). No server gate |

**Wire:** none in the 2026-12-14 review. ADR-018 (2026-12-20) later defined the reliable `0xA3` `STORY` frame and the defeat-driven server rules; `0xA0` remains 11 bytes and `STATE`/`TICK_END` flag bits stay unchanged.

**FE now vs later:** drawings/toasts (trophy beat, optional glyph, optional local “trophies seen”) need no server. Anything that gates `periodIndex`, despawns on HP 0, or flips Krampus on defeat was deferred here and is now governed by ADR-018.

## Paper decisions (2026-12-13)

Locked for drawings that wait on the boss frame:

| Topic | Decision |
|---|---|
| Height | Local-box scale so on-screen height is **3×** player radius (7) for periods 0–3, **4×** for Saint Nick, **5×** for Krampus. Taller than 5× for Krampus is still open |
| Bob | ±3 px, ~0.8 s period |
| Ground + stroke | Ellipse ~1.4× figure width × 10 px, `rgba(0,0,0,0.18)`; stroke 2 px `#1a1a1a` |
| Cast bar / flash | Bar spans telegraph (18 ticks) only; white resolve flash 1 tick |
| HP band | Full strip, no number |
| USE toast | Gift name + balance (shipped in `web/app.js`) |
| Trophy labels | bell-crown, wing-cloak, snake-hat, and the Tannenbaum star |
| Local box | Feet `(0,0)`, up is −y. Box `x ∈ [−70, 70]`, `y ∈ [−100, 0]`. One box for all rows; `k` is 0.21 / 0.28 / 0.35 so on-screen height is 21 / 28 / 35 px. `lineWidth = 2/k` |
| HUD bars | Screen space after the figure. HP strip `40 × 4`, cast bar `40 × 3`, both centred on feet. Cast bar only while telegraph runs; white on the resolve tick |
| USE box | Body `14 × 11`, lid `15 × 4`, ribbon `2 × 15` at the attacker's dot, ~350 ms. Toast stays the existing DOM toast |

Paper path lists, bar placement, period-change timeline, and USE box size are judged below. Still not drawn in `web/` except the USE toast names.

## Review of the path-list reply

[`../ChristmasGame/docs/KagiPathLists.md`](../ChristmasGame/docs/KagiPathLists.md) is the reply to the path-list prompt below. Judged with the pass/fail table in [`../ChristmasGame/Plan.md`](../ChristmasGame/Plan.md). The silhouette and telegraph table above still stands for shapes and colors. Nothing in this section is in `web/` yet except the USE toast.

| Proposal | Verdict | File | If taken as written | Smallest version |
|---|---|---|---|---|
| One 100-tall local box and per-row `k` (0.21 / 0.28 / 0.35) | Accept | This file | A second module or atlas | `translate(hotspot)` → `scale(k,k)` → stroke `#1a1a1a` at `2/k`. Paths stay in this file |
| Path lists for rows 0–3 and both period-4 phases | Accept | This file | Drawing them in `web/` now | The lists under Kept path geometry. Trophy parts are bell, wings, snakes, star |
| Grubnas boots, belt, ears as extra subpaths | Accept | This file | A part map in another file | Same row. Bell remains the trophy |
| Skree wing flap ±6 local, opposite phase | Reshape | This file | A second motion system beside bob | Whole figure bob ±3 px stays. Wings may use that bob; no separate flap system required |
| Nerissa snakes as stroke only; no viper heads at k 0.21 | Accept | This file | Detail that fails at 21 px | Six `quadraticCurveTo` strokes. Trophy is the hair |
| Saint Nick sack labelled as the trophy | Reshape | This file | A fifth trophy label; Santa was not a trophy source | Sack is a silhouette part. Trophy labels stay the four. Santa→Krampus has no trophy beat |
| Krampus tongue path `#c0392b` | Accept | This file | Treating it as the rejected pelt+stripes package | Silhouette only. Annulus unchanged. Path in `KagiPathLists.md` §1 |
| Ground ellipse `0.7·width × 5` | Reject | Nowhere | Shrinks the locked ellipse | Keep ~1.4× figure width × 10 px, `rgba(0,0,0,0.18)` |
| HP `40 × 4` and cast `40 × 3` above the figure, screen space | Accept | This file | Bars that scale with `k` | Fixed px. Cast fill `t = (18 − left) / 18`. White on the resolve tick. Suppress both during the 1 s period beat |
| "Damage moves the strip" | Reshape | This file | Spent HP this phase | Strip stays full. No number |
| Period-change timeline with trophy hand-off at one point | Accept | This file | A second figure or wizard | 1000 ms table under Kept path geometry. Labels: bell, wing, hair, star |
| Santa→Krampus path swap, `k` 0.28→0.35, horns grow out | Accept | This file | A trophy label on that flip | No separation beat. No trophy |
| During the beat, every USE returns `!ok` | Reject | Nowhere | A new server reject rule | Client may hide telegraphs during the beat. USE reject stays whatever the server already sends |
| USE box 14×11 / 15×4 / 2×15 and the 350 ms beats | Accept | This file | Drawing toast on the canvas | Box sizes and beats under Kept. Toast stays the DOM element already showing the gift name |
| Canvas toast at `dy − 16` | Reject | Nowhere | A second toast surface | `web/app.js` toast element only |

## Kept path geometry

Full path text lives in [`../ChristmasGame/docs/KagiPathLists.md`](../ChristmasGame/docs/KagiPathLists.md) §1; this file keeps the rules that passed.

Draw order at the boss anchor: ground ellipse → silhouette (`scale(k,k)`, feet on anchor) → telegraph under dots → presents at the hotspot ring → actors → HP strip / cast bar (telegraph ticks only). Bob ±3 px on the figure after scale. Skree does not need a separate wing-flap clock.

Under ADR-018 the defeat beat and spawn beat replace the period-change timeline: a trophy defeat (Grubnas the Goblin King, Arakokra, Medusa, The Tannenbaum) separates the outgoing figure, shrinks the trophy toward the wizard's hand over ~620 ms, and holds with no figure until the next spawn (about 1.5 s). A defeated Santa or Krampus fades without a trophy part. The incoming boss grows in over ~500 ms on spawn; Santa→Krampus uses the existing path-swap beat; Krampus→Grubnas uses the normal spawn grow-in.

| ms | Draw |
|---|---|
| 0–40 | Outgoing figure full |
| 40–260 | Parts separate: body down, head up, trophy shrinks |
| 220–380 | Body and head fade out; trophy keeps shrinking |
| 260–620 | Trophy alone moves to the hand point and scale 0 |
| 620–820 | Incoming body and head grow in from the feet; no second figure |
| 620–780 | Incoming trophy grows from that hand point |
| 700–1000 | HP strip fills left→right (still no number); settle; bob resumes at 1000 |

Santa → Krampus only: brief white rim, path swap on the same anchors, `k` lerps 0.28→0.35, horns and the tongue path appear. No trophy. No USE reject invented for this window.

USE box at the attacker's dot, that client only:

| Rect | Size | Colour |
|---|---|---|
| body | 14 × 11 | `#b02a2a` |
| lid | 15 × 4 | `#8e1b1b` |
| ribbon | 2 × 15 | `#f0c84b` |

About 350 ms: pop, lid opens (or stays shut for outcome 5 / `REJECT`), coal lump or gift rects, fade. Branches stay the frame table under Kept from that reply.

## Kagi prompt (path lists)

Answered. The reply is [`../ChristmasGame/docs/KagiPathLists.md`](../ChristmasGame/docs/KagiPathLists.md). The review above is the judgment. The block is the question that was asked.

```
Plain 2D canvas, no WebGL, no Path2D atlas file, no bosses.js module. Player radius is 7. Boss feet at local (0,0), local y up negative or state your convention.

Given the locked silhouette recipes (trapezoid+bell, two wings+diamond, head+six snakes, three triangles+star, round+sack+hat, horns+trapezoid) and heights 3× / 4× / 5× of radius 7:

1. One local-box path list per row (moveTo/lineTo/arc/quadraticCurveTo with numbers). Feet on (0,0). Scale so the drawn height matches that row's multiplier.
2. Where to place a full HP strip (no number) and a cast bar that only runs during an 18-tick telegraph, relative to that figure.
3. A one-second period-change timeline: paths separate; one shrinks to bell, wing, hair, or star; Santa→Krampus is a path swap only.
4. Pixel size for a three-rect USE gift box at the attacker's dot (~350 ms).

Do not add entities, WebGL, sprite sheets, or casts past radius 150.
```

## Kagi prompt (2026-12-14 silhouette pass)

Answered on 2026-12-14. The reply is [`../ChristmasGame/docs/CanvasIdeas.md`](../ChristmasGame/docs/CanvasIdeas.md). The review above is the judgment. The block is the question that was asked. Attach [`../ChristmasGame/GameIdeas.md`](../ChristmasGame/GameIdeas.md) if a later session needs the same fiction. Where it asks for towns, camps, extra creatures, or stacked 3D parts, translate that into a canvas drawing of the one boss, or mark it as later.

```
You are helping a 2D canvas browser client feel like a Christmas fantasy fight. The attached GameIdeas.md is flavor. The client is plain ES modules and a 2D canvas. There is no WebGL, no sprite atlas, no icon pack, and no bundler.

What the player can see:
- Their own dot, other players as dots, and a hotspot ring. That already exists.
- One boss, drawn at the hotspot. It changes identity every 60 seconds: Goblin King, Arakokra, Medusa, The Tannenbaum, then Santa who becomes Krampus.
- One HP band and one cast bar, from a single small boss message.
- A personal hit result shown only to the attacker.
- The existing USE key, which should look like opening a gift or a curse.

Please return:
1. A readable silhouette recipe for each boss, drawable with canvas paths and a handful of colors. Bigger on screen than a player. No sprite sheet.
2. A cast-telegraph idea per boss that reads at a glance (a line, a cone, a ring) and does not imply the player must stand in melee.
3. How a "wizard collects a trophy" beat from GameIdeas.md can play as a 1-second canvas animation on the boss dying, with no new character.
4. A USE flourish (gift burst or coal) that uses the result the server already sends.
5. Three ideas from GameIdeas.md that would be fun later as background dressing only (snow, hats, lanterns), and three that must wait because they need other entities.

Do not propose a new renderer, an asset pipeline, or UI for shops, inventories, or chat.
```
