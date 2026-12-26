# Million-Pound Fish — coastal pixel art

The browser paints the world from shared terrain data. The artwork described
here affects presentation only. The earlier design notes below document previous
map iterations.

## Current map details

- A 512 × 192 periodic sea texture fits the existing sprite atlas. Each 32-pixel tile samples the same world-aligned field across chunk boundaries. Animation, wakes, weather and reflections remain separate.
- Lantern Shoal has a tiled lantern pavilion, Glasswater Station a glass dome, and Marlin Exchange a striped market canopy with a fish vane. The central berth stays clear for fishing and skiff reflections. The structures are scenery and introduce no new collision or interaction targets.
- Empty Ternhaven verges have regional flower clusters. Low-tide beaches add shells and sea stars. Market stalls show fish, produce or pottery. Stalls, benches and both well frames are individual atlas sprites so they retain depth sorting and foreground fading.
- Underwater and surface contours share a continuous 12-tone depth field. Sparse tube sponges grow in the abyssal basin. Dive permission, depth bands used for names, fishing ranges and chart discovery still use their original data.
- Run `sh tools/check-release.sh --client-only` for renderer and UI regressions. Compare the default renderer against `?render=reference` with the same viewport, pose and clock. See the browser sections of `OPTIMIZATION.md` for cache behavior and the reproducible crowd comparison.

## Art direction
- Seven original coastal homes (four regional roof/foliage palette families): striped fish market, soot-stained forge,
  lantern-lit inn, flag-and-cupola harbor office, mossy elder cottage, patched
  net shed and lavender shell cottage. Sandy paths link the courtyard and pier.
  All structures remain noninteractive scenery; tall objects sort by their foot position.
- Planked piers, crates, barrels, signposts, rocks, flowers and coastal trees.
- Textured, progressively layered beaches: grass transition, dry sand, wet sand,
  and submerged sand shelves fading into the turquoise sea. A continuous,
  rounded diamond contour with 13 colour bands is rasterized once in a
  shared 480 x 480 texture and reused by every island. Slight organic
  variation and sparse grains/shell chips are baked into that texture.
  The walkable edge is decoded from the terrain: no dry sand outside land
  cells and no water on walkable land. A narrow damp-sand seam marks the
  true boundary, while dry sand, rounded grass and underwater shelves retain
  smooth contours. Pier planking fills its dual-layer cells. The server's
  25 x 25 collision cells and movement remain unchanged.
- Six-frame coastal foam advances, breaks and retreats; six-frame open-sea
  crests are staggered. Up to 48 foam anchors are placed offshore of real
  land; smooth-contour normals select eight directions. The pier is clear.
  Deep-lake bubbles remain separate. Candidates are cached per chunk and
  culled to the viewport before drawing.
- Four-direction, eight-frame distance-driven walking cycles with persistent facing,
  separate near/far legs, counter-swing arms, and contact/passing poses.
- Five fishing body poses: windup, cast, brace, hard pull, recovery. Rod curvature,
  line slack, fish tail cadence, spray, and skiff rocking scale with the server's
  fish weight. Round progress briefly strengthens the reeling pose. A landing
  arc is triggered only by the server-confirmed personal payout.
- Six casting silhouettes and a continuous 760 ms rod swing (backswing,
  acceleration, release, follow-through, bobber flight and splash). The
  animation starts locally on cast input, while the existing command is sent
  immediately. Invalid casts cannot start a real fight; the cosmetic swing
  expires. Server-accepted fights transition into weighted struggle poses.
- Seven decorative village occupations: fishmonger, rodsmith, innkeeper,
  harbormaster, elder, dockhand, villager. Occupation silhouettes, props, short
  deterministic walking paths and work loops; nearby-only golden NPC labels.
  Each has a name and two short personality-specific dialogue lines. Nearby
  players can press E, use Talk, or click/tap the sprite to open a small
  parchment speech bubble; it closes on distance, Escape, or fishing.
  These are not joinable entities, functional shops, quests, or server actors.
  All 64 villages reuse the seven functional archetypes but have unique names, regional palettes, flags and foliage.
- Four-direction seated skiff sprites, bent knees, two rowing body poses,
  moving oars, direction-offset wakes and subtle hull bobbing. Casts and
  fights reuse the upper-body art at seated height; a foreground gunwale
  overlaps the legs. No standing angler pose is used on a skiff.
- Swim-kick and water ripples. Helpers and intruders retain role colors.
- Four underwater depth zones and a three-phase, separately drawn leviathan. All effects are decorative.
- Settlement props are deterministic and noninteractive. They never change
  walkability, hotspots, layer permissions, positions or catches.

## Rendering budget
- Existing 384 x 256 logical pixel canvas; browser CSS scales it.
- One 512 x 1024 procedurally rasterized sprite atlas (2 MiB RGBA).
- One 480 x 480 shared shoreline texture (900 KiB raw RGBA). Replaces the
  per-cell distance, trigonometry and scanline calculations on chunk cache
  misses with at most one additional texture blit per coast cell. The
  one-time contour uses the loaded terrain and repeated island layout in
  tools/map.py. A startup-only integer chamfer field constrains beach colors
  to the correct movement layer.
- 8 x 8 tile chunks (256 x 256 pixels). A 16-entry LRU with recycled canvases
  limits raw chunk RGBA to 4 MiB, excluding browser backing/driver overhead.
- At most six visible static chunk blits per frame. Animated water uses one
  small sprite per selected visible cell. The warm-cache wave pass performs
  no terrain mask reads; each chunk carries a bounded list of wave candidates. Anglers use cached sprites and are
  culled outside the viewport; there is no per-pixel actor rasterization in
  the frame loop. No third-party dependencies or additional game packets.
- Chunk caches are reused when diving/surfacing. Animation derives from local
  time and already-received positions. It does not advance simulation time.

## Checks
Run with Node 22+ from the submission directory:
    node tools/check-art.mjs

This headless mock checks all actor layers/roles/directions, ordinary/boss fish,
150 terrain transitions, all 64 villages over 11 seconds, all nine walk poses,
weight-scaled fishing phases, landing, NPC proximity and screen hit-testing,
all six casting poses, seated idle/rowing in four directions, cached wave
mask-read regression, single shoreline bake/reuse, coastline collision parity,
bounds and the canvas
allocation ceiling.
It does not measure browser FPS or replace live visual/multiplayer testing.
Use the existing README bridge instructions to play in a browser.

## Fishing presentation (gameplay branch)
- Persistent encounter HUD displays authoritative weight, remaining pulls, boss phase and crew score shares, with owner/helper/intruder role colors. It is separate from the seeded check placement; the placement reserves the HUD's height where possible.
- Brass-themed strike gauge (valid band exactly 23–41 of the 64-unit needle), trace marks and memory reveal/recall visuals. The existing check.js, input logs, server ticks, deadlines, shuffle and command opcodes are unchanged. No answer is shown during memory recall. Local check prediction is explicitly labeled; only server messages produce final result cards.
- Four deterministic ordinary fish silhouettes and a unique boss sprite, each with five tail frames; family depends on weight only and has no effect on value, species or rewards. The existing atlas is extended vertically, not an additional canvas.
- Server-confirmed payout displays a fish portrait, weight, contribution and creel/share outcome. Line endings display the actual server reason, including voluntary departure. Result cards expire after 4.2 seconds or when a new encounter begins.
- Run `node tools/check-fishing-ui.mjs` for reveal/recall, check states, score shares and outcome display checks, alongside `node tools/check-art.mjs` and `node tools/check-parity.mjs`.

## Underwater and legendary encounter (gameplay branch)
- Central lake diving uses the authoritative diveable terrain cells only. Twelve muted seabed shades form four named visual depth zones: Sunlit shelf, Kelp gardens, Twilight reef and Abyssal basin. Depth labels are presentation, not new gameplay regions or physical depth.
- Static sediment, rocks, coral, sea stars and small bioluminescent colonies are cached in ordinary terrain chunks. Animated kelp, three-fish schools, caustic glints and drifting motes use deterministic, tile-bounded anchors. Surface art and all terrain masks are unchanged. No extra canvas or server entities.
- A 76 x 38 pixel leviathan has five tail silhouettes in each of three phase palettes (15 frames). Sounding uses a dark, slow sinking silhouette; Crosscurrent adds fast lateral sweeps and current streaks; Final ascent lifts the brighter golden-crested body through rings and particles. Server phase transitions drive the visuals; remaining pulls, input timing, fight mechanics and prizes are unchanged. The rod connects to the new snout position.
- A server-confirmed personal boss payout plays a 1.8-second legendary landing with a rising arc, concentric rings and golden spray. Ordinary landings remain 780 ms. The catch card uses the same leviathan artwork.
- The headless art checks now cover all four depth labels, repeated surface/dive transitions, warm-cache terrain reads, all three boss phases on every layer, and the extended landing.

## Living coastal world (gameplay branch)
- A continuous decorative twelve-minute day/night cycle uses epoch time for approximate cross-client agreement. Dawn and dusk blend warm hues into daytime and blue nighttime; the small location clock names the phase. This is not server time and never affects checks, AI, catches or movement. Underwater colors retain their independent depth palette.
- The 64 island IDs map to unique names and four regional palettes (Driftwood, Coral, Juniper and Moonstone). Distinct roof accents, path hues, foliage and flags preserve the blue shop, house roles, terrain layout and collision cells. No new interactable shops or NPCs are implied.
- Three canopy wind frames, tethered flags, rising forge smoke, warm window glows and pier/plaza lanterns, coastal gulls and moonlit water streaks animate from cached world anchors. Flora, tall scenery and boats/characters render using stable foot-depth ordering. Character names and crowd labels render afterward for readability.
- Terrain chunks keep ground and coast only where objects need independent depth order. Cached scenery records are culled and reused; the underwater cache and coastline parity checks remain intact. No new network packets or canvas allocations.
- Headless tests cover 64 unique identities, all four palette families, daylight phase continuity, sorted draw ordering, each village during all four lighting phases, and the previous rendering/fishing checks.

## Character polish (gameplay branch)
- Land and seated idle poses breathe and blink; the eight existing walking contacts and three rowing poses are unchanged. Idle cadence is cosmetic.
- Confirmed adjacent layer changes blend from standing to seated or seated to diving over 440/620 ms, including a brief hop, boat rail overlap, spray and bubbles. Returning to land/surface reverses the sequence. New snapshots update positions and input immediately; denied requests, large relocations and fishing never trigger or wait for a transition.
- Local movement deposits at most 24 world-anchored fading footsteps and sand flecks, only on valid land and never pier planks/water. Teleports and reconnects clear the trail. No movement, terrain or protocol changes.
- Five distinct blank and line palettes follow the already-authoritative local inventory levels. The rod, reel and line art reflect claimed upgrades in casting/fighting and inventory/shop previews. Other anglers retain default equipment art because their gear is not transmitted.
- All seven NPCs have two expressive pixel portraits displayed inside their existing dialogue. Four hat accents are selectable in the login and inventory UI, saved on the device only; role colors and multiplayer identities are unchanged. No new server character fields.
- Headless checks cover all four confirmed adjacent transitions, cancellation, idle frames, all 25 gear combinations, all portraits, local hat accents, bounded fading prints and existing renderer and fishing regressions.

## Harbor interface (gameplay branch)
- Animated title vignette (sun, clouds, skiff, waves, submerged leviathan) is CSS-only with reduced-motion support. The name, local appearance and existing login command are unchanged. The submit button now explicitly targets harbor entry instead of the first hat button.
- The Angler's ledger shows the authoritative server-paginated creel (eight entries per page) as illustrated weight/value slots. Portrait images are cached by visual family; a separate local journal records only confirmed outcomes since the current connection began, retains 40 recent events and tracks personal catches, best weight, crew catches, share coins and boss landings. It is not a lifetime record or a replacement for the server inventory.
- Maris and Bram portraits, latest-catch artwork, wallet/material counts, five-tier gear tracks and a server-tick-derived commission progress indicator give the existing market/workshop a consistent presentation. Sell/harvest/craft/claim rules and commands remain unchanged; no fabricated equipment statistics.
- Crew panel distinguishes owners, helpers and intruders, shows layer and same-layer range, and preserves join/invite checks and server handling. Local/archipelago chart toggle shares the existing terrain raster; off-chart destination markers, cardinal bearing and rounded world-unit distance improve navigation without new route logic or information.
- Run node tools/check-harbor-ui.mjs for journal limits/reset, payout classification, chart projection, compass, off-screen markers, crew range/action and commission state. Previous headless render and check suites remain applicable. Browser layout, input focus and FPS still require a live playtest.

## Village and quest integration (main merge)
- Village locations, road network, collision masks, NPC patrols, signs, quest actions and reward rules follow main's village.json, terrain and server code. Regional palettes, stone well with animated glint, wooden benches, bordered roads, flower beds and lanterns use those exact coordinates. Tall fixtures and people retain foot-depth sorting. The village head has a portrait, server-backed quest progress card and visible quest marker.
- Main's explored-cell chart replaces the earlier unrestricted overview. It retains per-token save, discovery radius, pan, zoom and same known-cell marker gating. Nautical grid, legend, scale and marker accents do not reveal unknown terrain or peers. Compass bearing remains independent.
- Main's keyboard-selectable equipment and eight catch slots are integrated into the previous ledger tabs with upgraded fish portraits, rod/line palettes, selected-item details and journal. Server bag paging and quest state remain unchanged.
- Main's continuous dockhand route regression is retained alongside prior graphics regression checks. Server and terrain files are copied exactly from main.

- Run `node tools/check-village-ui.mjs` for the merged explored-chart and keyboard-pack integration regression.

## Residential fill
Eight cosmetic residential plots per village, four regional cottage/shed silhouettes, lit windows, yard crates/barrels, garden fencing and additional roadside lamps. Placement excludes shared roads, occupied plots and NPC route cells; all cottage plots are verified as walkable land in all 64 villages. Existing server collision is intentionally unchanged, so filler structures are decorative and not solid. Atlas 512 x 1152; no additional canvas objects.

## Casting and streetlight corrections
- Streetlight structures are always visible. Glass is visibly unlit outside the night phase; night-only power fades at the night boundaries. Pixel-stepped warm pools illuminate scenery and nearby actors after the blue night tint using screen compositing. No new canvas or gameplay light mechanic.
- Local cast eligibility mirrors server Place::dock's half-open rectangle and the still requirement. The same guard serves Space and the cast button. Invalid locations no longer send cast requests or trigger a fake animation. A single pending request holds the final cast pose and bobber after the 760 ms swing; explicit rejection, disconnect or an eight-second no-reply timeout clears it. An accepted fight preserves the original cast timestamp across rounds, and keeps rod/line artwork until authoritative payout/ended. Server rules and deadlines are unchanged. Pier line endpoints are shifted out toward water.
- Run node tools/check-cast-state.mjs and node tools/check-art.mjs for cast boundary, request lifecycle, sustained rod poses, night-only illumination and rendering regressions.

## Quest interaction and boarding platform correction
- Old Tern uses the same stationary 44-world-unit, layer-zero range as the server, independently of viewport culling. The quest marker and entire quest card are clickable, with explicit accept/report labels and in-panel pending, confirmation, rejection and timeout feedback. The server remains the only source of quest state and rewards. The nearby quest interaction takes priority over decorative signs.
- All mask=3 boarding cells now have a full-size, edge-marked wooden float, visually connected to the fishing pier, with anchored mooring posts. The entire dual-layer collision cell is visible; the existing terrain and permitted cast rectangle are unchanged. E prioritizes the boarding platform over the captain's overlapping proximity radius, while clicking the captain still offers travel.
- Run node tools/check-quest-dock.mjs for quest button lifecycle and all island boarding boundaries, plus node tools/check-art.mjs for rendered marker hits and full tile parity.

## Harbor feedback pass
- Fourteen validated lamp sites per village lie in verge cells next to roads but outside road, patrol, residence and fixture cells. The pier lamp is mounted on the northern railing rather than in the walking lane.
- Solid fishing pier now includes the complete cap (local x 775–925, y 600–625, layer 0). The one shared transition cell is south of the cap (local x 900–925, y 625–650, mask 3). It is marked water with a cosmetic boarding float under on-foot actors, so skiffs never drive over solid deck centers. Both server Place::dock and browser guard use the extended rectangle; terrain.txt and tools/map.py agree. The core contract is unchanged. Rebuild and restart server after updating, as the map is embedded/copied during build.
- Each island has two world-anchored gulls flying independent 27/32-second circuits with eight wing frames, directional beaks, altitude and ground shadows. They fly across chunk boundaries and draw above scenery. Wave crests now travel on fixed paths with continuous offsets and fade at loop boundaries; shoreline foam approaches the beach and disperses, open-water ripples drift up to 38 pixels across two verified water cells, with a short track where space is constrained. No new canvases or per-wave mask reads.
- Party icon now uses symmetrical 12×12 pixel art, centered in the button.

## Crowds, occlusion and skill placeholders
- Local angler retains the exact screen position and always has a gold/sea-glass selection marker and distinct You nameplate. Coincident remote portraits are assigned deterministic bounded display offsets in stable ID order, subject to their actual allowed terrain layer; overflowing crowds have a +N count. No movement, proximity, chart or packet coordinates are changed.
- Foot-Y sorting is preserved. Foreground scenery, NPCs and peer portraits covering the local body fade to 34% opacity and recover when the local angler moves out from behind them. Multiple overlapping covers receive a clipped local-body reinforcement. Quest hit tests and marker positions stay authoritative.
- K or the new tools button toggles the skill-tree placeholder. A noninteractive four-slot skill circle appears only during confirmed fishing and hides on payout, ended or disconnect. No abilities, points, cooldowns or new packets. Fishing checks avoid the skill circle when there is space; checks have priority on compact screens. K can open the placeholder in an encounter; existing deadlines continue.

- Run `node tools/check-visibility-skills.mjs` for crowded stacks, local visibility, fade recovery, skill-wheel lifecycle and responsive fishing-check placement.

## Fishing encounter rotation
- The server now uses an account-scoped four-kind shuffle bag across catches and boss phases. Ordinary catches may end after only three successful pulls, but unused kinds carry over; every complete bag contains all four, with no immediate repeat even at bag boundaries.
- Knotwork (kind 3): three matching color/letter pairs on a 4×4 grid, full coverage, orthogonal adjacency and no overlaps. Twelve solvable base boards with rotations/reflections; any legal solution accepted. Drag/tap, backtracking and reset; final board submitted as 16 ordered cell entries stamped with completion time. 220 ticks (11 seconds), quality 150 − floor(min(t,180)/3).
- Ripple rhythm (kind 4): four seeded screen zones and hit ticks; approach rings shrink toward targets, with ±5-tick hit windows. Target clicks/taps are validated for order, zone, timing, and deadline. Quality 150 − 3×total absolute timing error. 120 ticks (6 seconds). Safe layout avoids the crew HUD, check panel and skill wheel where possible.
- Run `node tools/check-advanced-checks.mjs` for all 96 puzzle seeds (92 distinct endpoint layouts), editing, reverse solutions, all 65,536 rhythm schedules and target placement. `node tools/check-parity.mjs` checks the 68 shared vectors; the Rust test consumes the same vectors.
- Existing check opcode/log shape, remaining four checks, ranking, pull damage, boss phases and reward rules are retained. The server validates the new integer logs; client prediction is not authority. Rebuild the server as well as refreshing the browser. 

## Memory recall lock
The visible pattern still ends at tick 20. A six-tick (300 ms) blackout follows, with number buttons disabled and all early keyboard/pointer inputs discarded rather than queued. Recall begins at tick 26, only after the DOM has cleared the answer and a second scene callback has confirmed concealment. The Rust verifier and browser predictor both reject memory inputs before tick 26; other check deadlines and memory's six-second overall limit stay unchanged. Run the shared check vectors and fishing UI tests for the stale-frame race and all 729 patterns.

## Trace retired
Trace exposed the answer and highlighted the next input, so it is removed from the encounter pool, browser controls and both validators. Its numeric kind (1) is reserved and rejected, never reassigned. The four-check shuffle bag retains unused checks across catches and boss phases, with no adjacent repeats. Memory's reveal, blackout and recall rules are unchanged.

## Ternhaven — tropical island and northwest endgame (supersedes prior map layouts)
- One continuous, asymmetric mainland in the southeast, with twelve town districts and four functional eastern quays at their existing coordinates. The new coast extends into natural headlands, broad public beaches, bays and a western five-peak mountain ridge. 179 natural palm plots have actual solid collision; existing trees in two district palette families now use animated palm silhouettes. 459 summit cells are solid, while the lower slopes remain walkable. 2,446 walkable beach cells, 1,897 walkable foothill cells, and the existing 468 buildings retain their original collision.
- Layer 0 alone is free; 15,037 free cell/layer states remain connected. The four boarding slips connect the sea after the first-fish quest. The world outside the island is locked water. The Leviathan Trench now occupies the far northwest (center cell 42,42; world 1050,1050; radius 850 units). Its 3,625 cells permit layers 1 and 2; no old central diving cells remain. The 25-coin ferry still serves the intermediate middle waters at (5000,4500). Reaching the trench requires onward sailing, and diving requires the upgraded rod blank.
- Existing coastline atlas now covers the real irregular boundary; the natural beach belt extends up to five cells (125 world units), with dry/wet transitions, shells, driftwood and grass. Highlands use neighbor-height shading, rocky terraces and solid summits; palms have three animated frond poses, shadows and foreground occlusion. Surface water has a twelve-band deepening palette at the trench; underwater depth uses the same new center. Chart exploration uses v4 keys and terrain-aware colors. The compass points at the trench rather than the starter-island hotspot for the endgame journey.
- Run node tools/check-starter-map.mjs, check-quest-dock.mjs, check-cast-state.mjs and check-art.mjs. Previous benchmarks are historical; rerun the official conformance and hold tests. Rebuild/restart for terrain changes.
