# Hell Casino in Doom

The gangway opens on a gilded passenger cabin lit by seven chandeliers. MAP01 contains 1,060 sectors and 1,742 BSP subsectors, two matching stairwells, stained-glass galleries, covered and moonlit promenades, recesses for a grand piano and an unlisted bridal cabin. The nave, walnut, gilding and stained glass draw on the lower Mississippi packet *J. M. White* (1878). The floor plan and the house’s invitation are original. [Howard Steamboat Museum collection](https://digital.library.louisville.edu/concern/images/ulpa_1986_090_jmwhite?locale=en) · [Download the PWAD](../web/maps/hellcasino.wad) · [Map source](palace.py) · [Indexed artwork](furnishings.py)

## Walking between II and III

| The Doom menu | The promenade overlooking the river |
| --- | --- |
| ![The skull cursor on New Game over the moving grand saloon](proof/boarding.jpg) | ![The moonlit Mississippi beyond the rail on the earlier deck](proof/moonlight-promenade.jpg) |

The public navigation grid covers 29,475,840 square Doom units of walkable deck. The original compact casino had 1,844,088, excluding its raised tables. The same brass numbers frame both ends of the walk. Stock Doom joins its two stairwells with repeatable tagged line teleports. The hosted gateway preserves the passenger’s direction and position across the matching thresholds and tracks which crossing they took. Friends who take the same stairs see each other. The shared URL includes their landing. In scored mode the staircases meet at the boundaries of adjacent salons in the official finite world.

The four invitations on the purser’s card open a separate exploration run. Six hosts offer distinct bargains. Three seals get a passenger through Cabin Zero’s trunk. A favor applies once to the next house game. The server validates every choice and revision, keeps the lamp and seals, and redeems the favor separately from duels and tournaments. [Passage rules](../voyage.nelua) · [Walk and redeem check](../checks/passage.mjs) · [Two-passenger staircase check](../checks/staircase.mjs)

## The Lantern Glass

The brief for the two landings was a gaslit Mississippi packet in 1878. At eleven, a passenger looks through a stained-glass arch and sees the boat that should have sunk. Walk under the clock and the red damask gives way to a jade runner, an iron veranda and the Belle on the river. Turn back and the lit gallery is still there.

| The Gilt Stair, WebGPU | The Moon Deck, WebGPU |
| --- | --- |
| ![Looking through the clock arch into the next salon](proof/lantern-glass.jpg) | ![The Belle beyond the iron rail after crossing](proof/lantern-moon-deck.jpg) |

Choose **Passage register → Walk to the Lantern Glass** in New Game. Walk forward through the arch and backward to return. The register picks a stair with an adjacent salon at the edges of the scored world. The two ends of MAP01 are 7,488 Doom units apart. Each flight climbs in eight-unit steps to the same 40-unit crest. A single camera joins the two models there. The [doorway clip](../web/lantern/clip.js) projects the far opening of the stair onto the screen. You can see the promenade beyond it on the way to the wheelhouse, while the side windows keep their river view. The competition server supplies the passenger’s position on both sides through the same bridge connection.

Look past the clock at the Belle. The [second packet](lantern/nightboat.py) lies across the water with open galleries, cabin lights and a raised brass name on the paddle box. Walk sideways and the rail, boat and distant trees move at different rates. The [Blood reflection baker](lantern/glassworks/reflection.blood) looks up from a reflected eye beneath the stair crest. It evaluates all 24 lighting coefficients for each Gaussian and projects the ellipsoid onto the nearest of four parallel planes. Each plane has 2,304 × 768 samples. Separate mipmaps keep the lights in the paddle box from bleeding into those in the upper cabins. The boat [rides the swell](../web/lantern/mooring.js) as a single rigid hull. The river shader reverses the same motion to find the right point in the reflection as the water ripples. Twelve travelling waves supply the surface normals. Reduced motion holds the ship and water still. Doom supplies the people, coins and hand. [Scene source](lantern/carve.py) · [River artwork](lantern/atelier/README.md#moonrise-on-the-mississippi) · [Portal demonstration](https://x.com/oliviscusAI/status/2130869655363538947)

## Gaussian splats across the packet

[Through the glass](../web/compare.html) compares 24 views with the [earlier ship](https://github.com/Spaceghost/mmo-server-challenge/commit/f71818acbacae0d2a418f5d96a9b2f5d9d22c208). Choose **Read This! → Before & after**, open the file locally or visit `/compare.html` on the bridge. Each pair uses the same camera at 3,840 × 2,400. Move the divider with the mouse, touch or arrow keys. **Z** cycles through 1×, 2× and 4×. At higher magnification you can pan both views together. Only the selected pair and small previews load. Bookmark the current room to open it directly. [The gallery check](../checks/compare.mjs) tests all 24 pairs offline and checks layout at six window sizes.

| The passenger cabin | The paddlewheel gallery |
| --- | --- |
| ![The compass and glass screens under the chandelier in Doom](proof/saloon-glass.jpg) | ![The brass gauges and ironwork in JFBuild](proof/boiler-glass.jpg) |

Both engines supply the camera, collision geometry and native frame. The same [deck carver](lantern/promenade.py) follows the WAD floors, walls and fixtures, with separate [furnishings](lantern/rooms.py) in the saloons. The stair, three pavilions, two fighting rings and two freight districts have dedicated models. The [streamer](../web/lantern/stream.js) brings in the rest of the packet in 640-unit tiles, starting with the floor underfoot. The streamer handles 97 deck tiles and 30 independently loaded parlor fittings. Each uses a local origin for precision. Materials and light use map coordinates so that a board can cross a tile seam. The native view covers a missing or damaged tile.

On hardware the [deck loader](../web/lantern/sight.js) traces 577 rays along open sectors. It requests the tile underfoot first. After that, it estimates how much of the picture each tile covers. It projects the floors, ceilings and walls in each sightline and weights a third of the opening for furniture. This puts the hall and chandelier ahead of the closer side cabins when you board. Turning toward a cabin brings it forward in the queue. The ranking never removes a Gaussian from the finished view.

Across an open stretch of river, a second wing of the ship can occupy the same sightline as the sky. The [deck renderer](../web/lantern/bulkheads.js) draws 316 one-sided faces into the depth buffer along the water's edge. Looking out from the deck, the faces are invisible. Looking back into a wing across a gap, they hide its roof and trim. The faces sit 24 units out over the water so they catch the eaves. They end at the first occupied bay, and two low sections leave room for the passing Belle. This uses the same walkable cells as the native map.

Run `node checks/glass.mjs` from the submission directory to check every edge and its winding. The [stationary camera test](../checks/refine.mjs) checks the sky at the south rail after all sixteen samples have settled.

The [streamer](../web/lantern/stream.js) keeps nearby tiles decoded for the return trip. It can also hold up to 300,000 recently hidden splats when there’s room within a total of 1,200,000. A file that finishes decoding mid-turn can use that space without appearing behind the player. On a jump the streamer cancels downloads outside the new view. It reserves the first slot for the floor underfoot even if every old tile is still visible down the corridor. Requests for the new view reserve their full counts and take priority over the cache. Software adapters use a smaller radius and fetch the nearest tiles first.

On a hardware deck the first network error, HTTP 408 or 5xx response gets one retry after 250 ms. Jumping away cancels the transfer or its pending retry. Only the film recorder gives the first request a seven-second deadline. The [jump test](../checks/jump.mjs) stalls the engine room tile and checks temporary and permanent failures separately. In a separate capture with the first download of `1_-5.spz` held open, the recorder waited for all 317,984 splats. The resulting 4,096 × 2,560 frame matched the uninterrupted capture in every pixel.

The [jump check](../checks/jump.mjs) holds the old server responses open and jumps to the north stair. It checks that the browser closes the old requests, lights the stair and can fetch the floor again on the way back. A second page disables the worker and stalls the initial tile. Aborting boarding must close that request, return `AbortError` and start no further downloads. Run `node checks/jump.mjs` for one software slot. On a Vulkan host with Chromium, run `CASINO_VULKAN=1 node checks/jump.mjs webgl2` and repeat with `webgpu` for four slots.

A worker can also fall behind while the last floor is still available. The check stalls its next pose for 300 ms at rest and then moves the camera. The browser keeps the still image at rest. If the most recent submitted pose trails by more than 320 map units on either axis or by over 60 degrees for 100 ms, the native deck takes over until the view catches up. A reply from a busy renderer only counts when it submitted a draw.

<details>
<summary>How much of the view arrives first</summary>

The [WebGPU comparison](../research/scaling/deck-loading.mjs) sampled 160 camera positions in open MAP01 cells. Each view uses Doom’s eye height and the same fourth-order splats for both loading orders. Six views include individual machines and tables. Each has its own archive key, even where a floor shares its location. At each budget it draws the deck tiles and fittings that fit, in request order, then compares the image with the complete view. The numbers below are mean absolute differences across premultiplied red, green, blue and alpha channels at 1,024 × 640. Lower is better. The estimates cover the splat layer. They exclude transfer timing, native detail underneath and the foreground.

| Loading budget | Views | Nearest first | Projected coverage | Improved | Unchanged | Worse |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| First 3 models | 153 | 9.804 | 5.867 | 110 | 40 | 3 |
| First 5 models | 142 | 4.711 | 2.494 | 113 | 22 | 7 |
| 25% of remaining bytes | 159 | 9.800 | 6.749 | 84 | 54 | 21 |
| 50% of remaining bytes | 159 | 4.384 | 2.253 | 97 | 31 | 31 |
| 75% of remaining bytes | 159 | 1.860 | 0.870 | 99 | 33 | 27 |

Each row excludes views already complete within its budget. Byte budgets start after the tile underfoot and use compressed SPZ sizes. When a large tile comes first, fewer tiles may fit in the same number of bytes. At half the remaining bytes the average error dropped **48.6%**.

With the [bridge running](../README.md#challenge-build), Playwright Core and a WebGPU-capable Chromium, run the comparison from the submission directory. For a Vulkan adapter set `CASINO_VULKAN=1`.

```sh
node research/scaling/deck-loading.mjs http://127.0.0.1:8090
```

</details>

Even a narrow door can admit an entire tile. To keep a chandelier in the next room from shining through a solid panel, [the deck painter](../web/lantern/bulkheads.js) writes depth for **1,366 exposed wall spans** before blending the Gaussians. Each span faces the open bay and follows its true sill and lintel. A six-unit recess leaves room for the gilded trim on this side. The pass writes no colour, so the native wall and its clipped actors stay visible. The [browser check](../checks/lighting.mjs) covers half the camera with a test wall and reads back both halves in WebGL2 and WebGPU.

The two corners of a tile behind the camera can pass opposite sides of a 90° view while the whole tile remains invisible. The streamer checks the dominant map axis as well. Close to a diagonal it keeps both possibilities until the next camera update.

The [Blood baker](lantern/glassworks/) uses [color, materials and noise](https://github.com/anomalyco/blood/tree/v0.0.24/pkg) for walnut, velvet, piano lacquer, brushed metal and ten other finishes. [Retina](https://github.com/BenGFly/retina/tree/ecaa89131bae8a8e12eb156e196633ba78c3deb5) traces light offline in a simplified model of the ship. The trace uses six 48 × 48 views per probe, with 128 samples per pixel and up to six bounces. The **1,285 probes** account for **2,273,771,520 primary paths**. Of those probes, 130 share one coordinate system for the [two landings](lantern/stairwell.py) and 126 light the [second boat](lantern/channel.py). The [sky](lantern/moonlight.py) comes from the same wraparound panorama as the river. The moon in the painting sets the direction of the light. Glassworks blends the probes and projects reflections of the room, local lamps and grazing highlights into real spherical harmonics through degree four. Passengers, cards, coins, shots and the hands stay live in the foreground.

To keep lamplight from passing through pipes or walls, [shadows.py](lantern/shadows.py) takes the opaque faces from the same scene Retina traces. [Glassworks](lantern/glassworks/shadows.blood) intersects each lamp’s cone with the finite faces between the splat and the light. The penumbra widens as the blocker moves away from the receiver. The bake ignores surfaces within half a map unit and uses the largest covered fraction across panels. This avoids counting both sides of a pipe twice, though two edges can together block more light than the estimate. The browser does no ray tests for this static lighting.

The screen behind reception and the clock arch use the [ship and herons](lantern/atelier/README.md#the-pilot-glass) from Doom’s [indexed triptych](pilot-glass.idx). [Blood](lantern/glassworks/stitch.blood) measures the local direction and strength of the edges. The [carver](lantern/panes.py) stretches each Gaussian along the nearest edge and transforms its covariance through the arch. The arch has 768 × 256 samples. Each of the four flat faces has 384 × 128, with raised strips of lead standing up to 0.42 map units above the glass. In a close view, the [surface pass](../web/lantern/marquetry.js) samples the whole 2,172 × 724 painting with elliptical filtering.

| The pilot glass | Magnolia Court |
| --- | --- |
| ![The paddlewheel and white heron in the leaded screen](proof/pilot-glass.jpg) | ![Magnolia blossom under the skylight beside the machines](proof/magnolia.jpg) |

Follow the [silk arches](lantern/saloon.py) along the runner. In the side rooms, [six magnolias](lantern/arboretum.py) rise from beds of ferns, and [twelve oval portraits](lantern/portraits.py) show members of the crew. The portrait carver reuses the crew artwork. The lights, gilt moulding and paint sit at different depths.

Look at the [Heron Conservatory through JFBuild](proof/heron-glass.webp). Walk to one of the three raised beds to see the veins in a leaf or the enamel set into the brass. The carver folds each half of a blade along a curved rib, turns the Gaussians with the surface and gives each half its own normal. The petal tips cup inward. Two rings of petals surround the stamens.

[Glassworks](lantern/glassworks/light.blood) samples both sides of the leaf in the same Retina light probe. It splits direct light into a surface reflection and a transmitted highlight tinted by the plant. The latter uses 43% of the weight on leaves and 78% on petals. [A lighting test](lantern/glassworks/glassworks_tests.blood) checks both directions under a white lamp. The [deck check](../checks/glass.mjs) also looks for coloured fourth-order coefficients in thin ellipsoids at fern and canopy height in every bed.

The [foreground lighting pass](../web/lantern/bounce.js) samples the 1,159 probes on board from a small [binary table](../web/lantern/bounce.bin). The low three bits of the Doom mask still control which pixels are visible. The high five encode a sprite’s distance, with extra precision up close. The hand uses the camera position and cards retain their printed colours. In the arenas, [the fighters and their weapons](../web/arena/relight.js) use their world coordinates. The top and bottom of each sprite pick up different amounts of ceiling and floor light. Firing lights the muzzle and the top of the weapon. The [contact pass](../web/lantern/contact.js) projects a soft Gaussian onto each actor’s floor. At close range, the clipped Doom silhouette sets the position of each footprint. It works over both native engines and through the return doors.

The brightest side of each room also sets the direction of a moving shadow. Opposing Retina probe faces give the light direction at the actor’s waist. A line of length *L* adds variance *L²*/12 along the shadow axis before projection onto the screen. Solid cover cuts off the cast. On deck the tip must also stay on the same floor. With the wardrobe active, up to 48 actors per view can cast. Each must own the Doom pixels under its boots so a crowd hidden behind one passenger cannot darken the same spot repeatedly.

[Two paintings](lantern/atelier/README.md#first-person-glove) show the leather glove holding the chip and releasing it. Glassworks [fits a Gaussian along the grain](lantern/glassworks/stitch.blood) at each covered pixel of each 1,024 × 768 painting. It reconstructs the thread, creases and beadwork at four samples per axis before the [engraver](lantern/engrave.py) downsamples the two poses to 1,472 × 1,088 each. The paddlewheel sits inside the painted rim. The thumb masks both the engraving and the reflection. The display shades the [lossless sheet](../web/lantern/gratuity.webp) at four to eight samples per axis according to the viewport. [Doom controls the toss](engine/casino.c), including the change of pose, the flight and the wall clipping. The WAD retains its native glove for classic mode and fallback.

The [engraver](lantern/engrave.py) projects the relief and the reeded edge of the same chip onto a rotating cylinder. Both faces carry the paddlewheel. It uses the Blood Gaussian filter to reconstruct eight 640 × 640 views, packed into a [lossless sheet](../web/lantern/mint.webp). Doom advances the coin once per tic, preserving depth order and the wall clips of each column. The wardrobe samples the room lighting at both edges of the coin. Until the sheet is ready, or if the close actor list fills, Doom draws the spinning chip in its own palette. The [hand](../web/lantern/gratuity.js) catches a moving reflection as you turn. If the glove or indexed die fails to load, the corresponding native sprites remain available. For the held chip, the [mint](lantern/glassworks/mint.blood) cuts a 320 × 320 field of brushed brass and surface normals. The shader samples the light probe at the eye and finds the halfway vector between the view and the strongest light. Two Gaussian highlights follow the ridges as you turn the chip. [The relief test](../checks/relief.mjs) checks the reflection at three resolutions and compares the unchanged glove. Reduced motion keeps the matte impression.

![Three 4K details of a brass chip over marble and parquet](proof/falling-gold.webp)

From left to right, the chip is in flight, landing on marble and crossing the edge of the parquet. You can make out the upside-down paddlewheel just before the chip disappears. The reflection spreads farther on wood than on tile.

[Glassworks](lantern/glassworks/polish.blood) fits a Gaussian at each covered sample of the die. The [floor sheet](../web/lantern/floor-mint.webp) holds thirteen spreads per angle. Each tile covers more floor as the reflection spreads. The [wardrobe](../web/lantern/costume-mirror.js) places the two nearest levels on the same world grid and blends by variance, with separate curves for marble, iron and wood. Doom’s signed floor heights move the image as a throw crosses a step. A runner, wall or chair can interrupt the reflection. The [browser check](../checks/polish.mjs) tracks an 18-tic toss, including the two tics when the chip is hidden.

A spinning chip also casts a small shadow. The [probe field](../web/lantern/bounce.js) gives the direction of the light. The [contact pass](../web/lantern/costume-mirror.js) projects a Gaussian through the chip’s width and rim, softening the shadow as the chip rises. You can follow the changing angle on the red runner even where there’s no reflection. The shadow uses the same wall clips and signed stair heights if the reflection sheet is still loading.

As the chip turns, a band of light moves across the paddlewheel and catches the reeded edge. [Glassworks](lantern/glassworks/mint.blood) rotates the surface normals of the Gaussian relief into [eight views](../web/lantern/spin.webp), one for each Doom angle. The [shader](../web/lantern/gratuity.js) uses the same probe at the chip’s centre for both the highlight and the shadow. It broadens the two Gaussian highlights for the smaller airborne image. Reduced motion or a missing normal sheet keeps the engraved face without the glint.

When a passenger answers a tip, five [gold and jade notes](../web/lantern/second-line.webp) rise over their hat. The engraver filters both pieces with the same Blood splats as the chip. The [costume layer](../web/lantern/wardrobe.js) requests the 512 × 256 sheet on sight of the first guest. The notes follow that guest until the effect ends or they leave view. Reduced motion keeps them still.

[The wardrobe](lantern/wardrobe.py) uses the same filter to preserve highlights, braid and partial coverage on twelve crew members and four passengers. The green-coated traveller has three new companions. The veteran wears a grey top hat, the navigator a straw boater and the rider a red jacket. [The source sheets and art notes](lantern/atelier/) include the five standing angles and four steps of the walking cycle. Doom chooses the angle, mirror direction and pose. With mode bit 1024 set, [Doom](engine/wardrobe.h) considers the nearest 255 sprites and chooses up to 64 poses by how many pixels remain visible after clipping. It reserves space for visible crew members and coins in flight, and for requests to load missing coat colours. It sends the poses and their column clips to [the display layer](../web/lantern/wardrobe.js) in their original order. Without that bit, Doom keeps the closest 64 sprites as before. The layer draws the visible costumes at screen resolution, with the same wall and rail occlusion. More distant passengers and the rest of a crowd still appear in the native pass. The portrait windows reuse the same artwork.

The crew use up to 512 × 864 pixels per pose, eight times the native dimensions on both axes. The house sheet alone costs 1.37 MB over the wire and 20.25 MiB as RGBA. A passenger in view triggers one download for that coat colour, 1.24 to 1.39 MB for all 25 poses at 384 × 640. Doom keeps drawing its own sprite until the sheet decodes, including on a failed download. All four passenger sheets together require 93.75 MiB of decoded RGBA when resident. A separate [lighting cache](../web/lantern/dye.js) keeps up to 32 shaded poses with a shared limit of 32 MiB of pixels. The [crowd test](../checks/crowd.mjs) blocks one colour and checks the fallback, clipping and 64-actor budget with 65,536 participants. It also decodes all 100 poses, checks the foot and edge clearances and compares silhouettes for every pair of passengers at the same angle and step.

On the promenade, watch the reflection of a coat soften as it crosses from tile to parquet. [Glassworks](lantern/glassworks/polish.blood) fits an elliptical Gaussian to each visible sample of the coat and adds the floor’s slope variance to its covariance. The light spreads farther from the boots towards the hat, especially on the wood. It accumulates colour in linear light and keeps the coverage separate. The [wardrobe bake](lantern/wardrobe.py) makes both finishes for all 112 poses, with two samples per map unit and a border around each pose.

[Doom and JFBuild](../web/lantern/costume-mirror.js) share the same reflection pass, including the view back through the arena doors. Each reflected patch follows its actor’s depth, facing, stride and light from the Retina probes. Its strength changes with viewing angle and fades between 384 and 768 units of depth. The pass intersects the actor’s wall clips with the signed floor heights and surface materials from [Doom](engine/facets.h). It draws on teak, parquet, tile and iron at the actor’s feet. The runner keeps its soft shadows. These are planar reflections of the visible upright patches. Hidden actors and coins in flight have no reflection.

The crew reflection sheet costs 244,734 bytes. Each passenger colour adds 252,874 to 266,870 bytes when the first matching reflection enters view. A second cache limits shaded reflections to 4 MiB of pixels. The [browser check](../checks/polish.mjs) paints every pose on both finishes, reverses the facing, shifts the horizon and interrupts the floor with steps, carpet, a wall and sky. It also tests a failed sheet and compares four MAP01 views with the reflections on and off.

![The porter and the floor in the east aisle](proof/in-the-aisle.webp)

Walk around a gaming table to see the dealer reflected on the stone in Crown Keep and Winter Garden or in the parquet at the Signal Yard. The oval table and both chair backs interrupt the reflection. The [projected boundaries](../web/lantern/costume-mirror.js) use the same dimensions and heights as the splat floors.

In a duel, the [painter](../web/arena/paint.js) clips the reflection and its owner against the same pillars. The inlaid rim has a brighter response than the boards. On the quays the native floor mask selects each visible surface, even during a return view through the door. A hovering boarder’s reflection moves with its feet in reverse. The underwater palette and the fade at knockout reach both images. A missing atlas or a replacement costume keeps its contact shadow without a mismatched reflection.

[Armory](lantern/armory.py) uses the same Blood filter for thirty poses of each rival and twenty-four crew poses. The three additional sheets total 835,278 bytes. The [arena check](../checks/arena-reflections.mjs) draws all 84 poses, clips a floating character at the iron rim and redraws the return portal over the quay’s surface buffer. The [promenade check](../checks/polish.mjs) also checks both sides of all three tables.

At the brim of a hat, one texel may be only half full. Multiplying an opaque light into that texel also colours the empty half, leaving a pale line on dark backgrounds. The [shared shader](../web/lantern/dye.js) uses an sRGB Canvas filter to expose the colour, applies the light and restores the original coverage exactly once. Neutral light copies the pose directly. This also works for the coin, the tipping glove and the duel sheets. Browsers without Canvas filters keep the older multiply pass. The [lighting check](../checks/lighting.mjs) sweeps all 256 opacity levels with uniform and graded light.

In a duel the [armory baker](lantern/armory.py) filters each pose independently, including resting and action poses for the nine [salvage tools](lantern/atelier/), eleven packet weapons and the house monsters. The Marshal and salvage diver each have thirty 512-pixel poses. Their idle stance, four steps and raised weapon turn with the other player's heading. The [renderer](../web/arena/paint.js) reflects three of five views to cover eight bearings. The high-resolution layer shares the native camera, line of sight and projected doorway clip. The fight card starts loading the artwork. While an atlas is loading or unavailable, the engine's original art stays visible.

The Boiler Ring has six cast fireboxes with iron grates and raised number plates. The grates also cast shadows in the Retina scene. Brass plates number the freight berths, and the public saloons have turned legs, inlaid rails and scalloped carpet borders. Both engines use the same [moving lights](../web/arena/light.js). Each projectile projects a Gaussian elongated by its velocity and throws a second pool of light on the floor. Cover clips both effects. Reduced motion switches off streaks and the moving floor light.

Each [SPZ v3](https://github.com/nianticlabs/spz) stores oriented ellipsoids, base color and 24 further coefficients per color channel. [Gaussian Splat Lite 1.11.1](https://github.com/WilliamLiu-1997/Gaussian-Splat-Lite/tree/v1.11.1) handles WebGPU and WebGL2. The [painter](../web/lantern/paint.js) sorts all visible Gaussians by depth. An opaque splat extends to 3.53 standard deviations, where its opacity is about half a step of an 8-bit channel. The renderer keeps even subpixel splats. It draws at device resolution up to 4,096 × 2,560 on hardware. In **Auto**, after 350 ms at rest it doubles the physical sample count along both axes up to the same limit. A 640 × 400 view at 2× display density goes from 1,280 × 800 to 2,560 × 1,600. Moving immediately returns to display resolution.

**Options → Gaussian splats → 4K** holds the full 4,096 × 2,560 grid on hardware while moving. The same setting scales the distant river, coats, the hand, duel sprites and portal views. The 640 × 400 native clip masks still determine who can see whom. You can change the setting in the menu without leaving the server. With no saved choice, the menu selects 4K at a viewport width of 1,024 CSS pixels or more with a fine primary pointer and Data Saver off. This check needs no GPU context. Auto remains available on every screen. Software splat renderers stay within 960 × 600.

On New Game the [deck loader](../web/lantern/boarding.js) prepares the first tile while the native engines start. A dedicated worker handles rendering on browsers with transferable canvases. Each live WebGPU or WebGL2 painter keeps at most two draws in flight per canvas. If both are occupied, the next frame samples the current camera. The recorder waits for every pose. The browser checks for a painted frame before revealing the layer. Append `?renderer=splat` for Doom with splats, `?renderer=build` for JFBuild or `?renderer=classic` for the native Doom view. [Renderer notices](../web/lantern/splat-NOTICE.txt)

A trip through a door can briefly show two cameras. Each starts with a 640 × 400 shader test before its first live pose. A camera hidden for 350 ms returns to that size, keeping the last view and its meshes for the trip back. Rendering once at the smaller size also frees the full-size linear color and depth targets on WebGPU. The next visible frame requests the selected resolution, including when a view reappears through a doorway.

In the [three-player duel](../checks/arena.mjs) on a Quadro P4000, total GPU memory sampled every three seconds reached 7,797 MiB before all three WebGPU clients lost their contexts. With the smaller hidden views, two runs completed both duels and all payouts, with sampled highs of 6,979 and 7,038 MiB. WebGL2 completed at 6,765 MiB. These are whole-device readings on a shared desktop. The [stair test](../checks/lantern.mjs) checks the actual 640 × 400 and 4,096 × 2,560 canvas dimensions on either side of the doorway. Set `SPLAT_4K=1` on both checks.

### Keeping the deck in step with a turn

When you turn in place, the worker renders an extra strip around the promenade. At 4K the frame grows from 4,096 × 2,560 to 4,864 × 2,816. The centre keeps the same pixel density. Each bitmap arrives with the exact pose used to draw it. Between draws, [a perspective transform](../web/lantern/heading.js) sends the same rays to the positions they would occupy at the new yaw. The extra border covers up to 0.08 radians in either direction. After 180 ms without turning the border disappears and the still view can refine again.

Turning around a fixed eye works at any depth. A step changes which objects occlude each other, so a change in position, eye height, horizon or doorway clipping disables the correction. The worker also needs a transferable bitmap and enough texture space. Doom and JFBuild still draw the foreground every frame.

I ran [the screenshot comparison](../checks/bearing.mjs) on a Quadro P4000 in Chromium. For four headings at 4K, I paused a worker request, captured the scene before and after correction, then compared both images with a fresh render of the requested angle. The sum of absolute colour differences fell by 97.9% on WebGPU and 96.0% on WebGL2. In the outer 5% on each side it fell by 97.9% and 95.1% respectively.

The [chip cart check](../checks/exchange.mjs) can also turn continuously for 6.5 seconds. Both visits below ran at 4K with 1,000 other clients. The two error columns use the same foreground frames with a border and give the mean absolute difference from the requested heading in radians. The rates count native frames and new splat draws separately.

| Engine and backend | Frames with border | Original error | Corrected error | Native fps | Splat draws/s | Tick gaps over visit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Doom and WebGPU | 361 of 366 | 0.038907 | 0.001929 | 56.1 | 20.1 | 0 of 1,853 |
| JFBuild and WebGL2 | 374 of 378 | 0.020401 | 0.000230 | 57.9 | 52.7 | 0 of 1,989 |

Run the screenshot comparison with the bridge active. For each live turn, start a fresh server and the crowd described under [Finding the chip cart](#finding-the-chip-cart). Set the bot hold to 230 seconds to allow for a late arrival.

```sh
export CASINO_VULKAN=1
node checks/bearing.mjs http://127.0.0.1:8090/ webgpu 4096
node checks/bearing.mjs http://127.0.0.1:8090/ webgl2 4096
CONTINUOUS_TURN=1 WIDTH=4096 node checks/exchange.mjs http://127.0.0.1:8090/ webgpu doom
CONTINUOUS_TURN=1 WIDTH=4096 node checks/exchange.mjs http://127.0.0.1:8090/ webgl2 build
```

<details>
<summary>Measuring how far the splats trail a turn</summary>

The [WebGL2 test](../research/scaling/turns.mjs) supplies a new heading about every 10 ms for 2.8 seconds at the boarding spot. It checks a fence before the next draw and counts work still pending at the end. The delay starts when the test submits the pose and ends when it observes completion. It includes the polling interval and excludes screen presentation. The rate counts completed draws, including time to finish the queue. These are medians of four pairs in alternating order on a Quadro P4000 with the earlier 834,007-splat boarding view and all four lighting bands above the base colour. The test reads the current count from the tile manifest.

| Grid | Median delay, ms | 95th percentile delay, ms | Completed draws/s | Time to drain, ms |
| --- | ---: | ---: | ---: | ---: |
| 1,280 × 800 | 9.3 → 9.3 | 9.6 → 9.5 | 106.6 → 106.8 | 5 → 5 |
| 4,096 × 2,560 | 117.0 → 18.6 | 198.9 → 28.8 | 100.5 → 97.2 | 196 → 7.5 |

The first number uses the painter from [74b4b4c](https://github.com/Spaceghost/mmo-server-challenge/commit/74b4b4ccd6bb27136149bd7785381e59fb9f2682). The second limits outstanding draws to two. At 4K the painter declined some intermediate poses, leaving the next draw free to use the latest heading. To repeat from the submission directory with the local bridge running, use the same Chromium and Playwright Core as the [boarding test](#time-to-load-the-boarding-view).

```sh
git show 74b4b4c:submissions/hell-casino-spaceghost/web/lantern/paint.js > build/prior-paint.js
CASINO_VULKAN=1 node research/scaling/turns.mjs http://127.0.0.1:8090/ build/prior-paint.js 4
```

</details>

The shipping SPZ set has 11,706,292 Gaussians in 238 clouds (91,111,697 bytes including the card and Revue archives). The original PR had 437,150 across nine files, with a single colour per Gaussian. The [saloon carvings](lantern/saloon.py) include a raised compass rose on each of the six returns over the pilot glass. On the two counters, each leather cushion has a darker hollow under the brass stud and two raised seams. The browser streams the current view and the rooms the player visits. The [deck check](../checks/glass.mjs) decodes the tiles and verifies floor splats at the BSP floor height in each of MAP01’s 28,785 walkable cells, including the four brass destination inlays. 6,923,163 Gaussians have nonzero fourth-order coefficients. The [lighting check](../checks/lighting.mjs) renders the same scene three times, zeroing just the fourth band for the middle frame. It checks the pixel changes against the two matching renders.

### Playing in the parlors

Take **Passage register → Gambling parlors** to a seat in the Furnace Club or the Glasshouse. A player can visit either room in Doom or in JFBuild. In native mode each of the 24 cabinets has a single reel face above the five keys, with a wood panel on each side. The same 96 sidedefs feed both native engines. The collision, seating coordinates and scores are unchanged.

| River Bells in Doom | Single-zero roulette in Doom |
| --- | --- |
| [![Red lacquered cabinet with a star, bell and seven](../web/comparison/river-bells-now.webp)](../web/comparison/river-bells-now.webp) | [![Tilting roulette display and brass supports](../web/comparison/single-zero-now.webp)](../web/comparison/single-zero-now.webp) |

| Over and Under in JFBuild | High Card in Doom |
| --- | --- |
| [![Ivory and red dice in the Glasshouse](../web/comparison/over-under-now.webp)](../web/comparison/over-under-now.webp) | [![A pair of aces above the baize](../web/comparison/high-card-now.webp)](../web/comparison/high-card-now.webp) |

[Each machine or table](lantern/reels.py) has its own cloud, lit by the room’s lamps and ambient probes. The [streamer](../web/lantern/stream.js) loads it on approach. Its culling radius includes the widest visible Gaussian tail after quantization, plus room for a step and turn between camera updates. The floor underfoot has first priority. None of the 30 fittings is requested at the boarding desk.

The foreground keeps Doom’s native column clips. The raised keys, lever, chip stacks and table pieces extend beyond the low walls. [Their silhouettes](../web/lantern/parlor-clip.js) use the dimensions in the baker. The painter reports which of the 30 models it actually drew. For each visible guest the foreground clips those solids against the guest’s depth and clears their projected outlines from the costume layer. The next guest closer to the camera can still cover the lever. [The browser test](../checks/fittings.mjs) checks both sides of all 30 models and stalls a download to check that no invisible machine cuts a hole in a guest.

I measured cold views at all 30 seats, using each seat’s heading and the hardware view distance. An earlier build streamed banks of three machines with the deck’s large bounding boxes. The mean for fittings alone fell from 466,700 to **168,975 Gaussians** and from 4,297,359 to **1,619,036 compressed bytes**. Sampling 26 equally spaced headings at each seat reduced the mean from 569,813 to 311,502 Gaussians. These are selected model totals. A return visit can reuse decoded models.

[![The reels, roulette, dice and a king against a queen](proof/wagers.webp)](proof/wagers.webp)

At the seat the [croupier](../web/lantern/croupier.js) animates a second set of [movable pieces](lantern/turntable.py). The three reels share the same cylinder, the wheel has all 37 pockets and both dice have six fully marked sides. [High Card](lantern/cardcase.py) deals from a small PWAD containing a double-sided blank and 52 sets of ink. It decodes the paper once and only the faces seen in play. **4K** gives the pieces a 4,096 × 1,510 drawing surface on hardware. The latest wager always keeps its final pose when the GPU queue fills.

The 2.17 MB deck includes a complete set of cards, with 128 × 128 studies of the ship’s crew for the twelve court faces. The [rank outlines](lantern/ranks.py) use cubic curves. A scan across the outline fills the ink with flattened Gaussians. The card positions use 16 fractional bits per axis, since the paper is less than half a scene unit tall. The ship uses twelve.

After showing a jack, queen or king, the hardware renderer fetches that portrait at its original 512 × 512 resolution. It replaces the ink only if the card is still on display. A failed download leaves the smaller image in place. The [deck check](../checks/glass.mjs) verifies that each pair of models has identical indices in the corners.

The [card case](../web/album.js) borrows the compressed deck from High Card. It keeps just the blank and the inspected face on the GPU. Enlarge moves the same canvas into a dialog. Turning a card shows the reverse of the paper, with its own relief and lighting. Closing the case releases the models and graphics context. The [album check](../checks/album.mjs) also exercises keyboard navigation, small screens and a missing deck.

Poker, blackjack and the other small hands use [prints](../web/lantern/impressions.webp) of the same degree-four Gaussians. The back always uses a single tile. A hidden hand exposes no face index. A failed print download leaves the original pip and rank art in place. Classic keeps that art throughout.

To reprint after baking `cards.wad` and `court/*.spz`, start the bridge and run the [press](lantern/print.mjs) from the submission directory with the same Chromium and Playwright setup as the browser checks. Use a hardware adapter. Each of the 53 images must cover the card, be distinct and start at 2,882 × 4,096 pixels. The press waits for every full portrait. The final sheet has 304 × 432 pixels per impression.

```sh
CASINO_VULKAN=1 node doom/lantern/print.mjs http://127.0.0.1:8090/ web/lantern/impressions.webp webgpu
```

Only the server deals. The original flat art is usable during the download and takes over if an asset or the device fails. Reduced motion jumps to the outcome. [The model check](../checks/glass.mjs) measures the baked radii and counts pips on the actual dice and cards. The [renderer check](../checks/croupier.mjs) tests every symbol, die face, pocket and card on either backend. The [live walkthrough](../checks/parlors.mjs) changes engines at the gallery and checks all four payouts on one connection.

### Finding the chip cart

The [carrier](../web/lantern/carrier.js) follows the server's HOTSPOT packet. It places a double-sided enamel sign over the aisle on the active platform. Both brass standards must stand on level ground, clear the ceiling and leave a sightline from the stop. In the three walk-in pavilions the sign hangs beside the dealer or behind the south rail. The native floor, the position where the guide stops and the server's layer rules stay the same.

[The baker](lantern/carrier.py) makes 109,994 splats for the raised letters, spoked pulleys, hurricane lamps, till and bell. They share the promenade's lighting probe. Each renderer fetches the 938,987-byte cloud on demand and reuses it on later visits. [The pixel check](../checks/carrier.mjs) holds that response open, returns HTTP 503, retries on a fresh visit and compares the pavilion before arrival and after departure.

[The live check](../checks/exchange.mjs) boards with a crowd, follows the guide, steps onto the platform, turns through 26 headings, steps down and waits for the server to move the cart. Run from the submission directory after building the game and stock tools. Use separate terminals for the first two commands, then run the rest together.

```sh
BIND_ADDRESS=127.0.0.1 PORT=7100 HOTSPOT_SEED=718494030 ./run.sh
TIDE_SERVER=127.0.0.1:7100 ../../target/release/tide-bridge --listen 127.0.0.1:8090 --web web

../../target/release/tide-bot --port 7100 --seed 718494030 --bot-seed 713921 \
  --transport udp --threads 2 --mode hold --warmup instant --count 1000 --secs 201 --terrain terrain.txt &
crowd=$!
sleep 5
WIDTH=3840 CASINO_VULKAN=1 node checks/exchange.mjs http://127.0.0.1:8090/ webgpu doom build/cart
wait "$crowd"
```

Restart the server for each visit. Use `webgl2 build` for JFBuild or replace both copies of the route seed with `42` for Crown Keep. The last argument is an optional directory for arrival and departure screenshots.

These Chromium visits used the stock bridge and 1,000 live UDP clients. The frame rates count native 640 × 400 foreground paints over about 6.6 seconds of turning. The separate worker received camera poses for a 4,096 × 2,560 canvas. It could reuse an unchanged view or skip a submission when two were already in flight. Each row reports the peak nearby count and all ticks received during that browser connection.

| Engine and stop | Backend | Guests | Foreground fps | Foreground p95 gap | Splat draws / requests | Turn p95 | Ticks |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Doom, promenade | WebGPU | 102 | 59.7 | 22.7 ms | 99 / 395 | 25.1 ms | 1,843 |
| JFBuild, promenade | WebGL 2 | 107 | 60.0 | 21.3 ms | 108 / 396 | 24.7 ms | 2,239 |
| Doom, Crown Keep | WebGPU | 63 | 59.9 | 19.9 ms | 247 / 394 | 19.8 ms | 1,058 |

Each worker submitted all 26 headings. **Turn p95** measures the time from a heading change to the first worker reply confirming a draw at that angle. GPU completion and display scanout are outside this measurement. Each connection received every tick, fetched the model once and watched it leave. When fewer than 20 seconds remain in a stop, the test waits for the next announcement and takes the guide again. To exercise this case on the Doom promenade, wait 27 seconds instead of five before boarding.

[JFBuild at the exchange, 3840 × 2400](proof/exchange.webp) · [Doom in Crown Keep, 3840 × 2400](proof/exchange-keep.webp)

### Downloading the map and the Gaussian renderer

The stock bridge sends files as written. The browser now requests [the map](../web/map.js) and [the Gaussian renderer](../web/lantern/library.js) as gzip files. MAP01 takes 377,819 bytes instead of 1,356,548. The shared Three and Gaussian Splat Lite module takes 1,052,565 bytes instead of 3,281,221. Together those two files cost **69.2% less**. The map and renderer both decompress byte for byte to the original files.

The browser verifies the renderer against the generated SHA-384 digest before importing it. The original files remain available for native play, missing archives and hosts that disallow blob modules. The [archive checks](../checks/archives.mjs) exercise the normal and fallback paths and serve damaged copies of both files.

[Cold imports](../research/scaling/imports.mjs) measured how long Chromium took to import `map.js` and `lantern/paint.js` together, including dependencies and decompression. Two stock bridges served the same scene on loopback. With a fresh browser context and HTTP caching disabled, the test ran each build six times in ABBA order. This measurement excludes the title, engines, tile requests, GPU setup and joining the server.

| Download / added latency | [9825e4c](https://github.com/Spaceghost/mmo-server-challenge/commit/9825e4caf0a967fd615e052a5ad9d280f81216be) median | With gzip | Time saved |
| --- | ---: | ---: | ---: |
| 12 Mbit/s / 80 ms | 3,545 ms | 1,520.5 ms | 57% |
| 100 Mbit/s / 40 ms | 692 ms | 495 ms | 28% |

<details>
<summary>Rebuild and test the packed downloads</summary>

Building the map or bundling the renderer refreshes the relevant archives. To pack the checked-in originals directly, run the first two commands below. Start a stock bridge for the updated web directory on port 8090 and another for the earlier checkout on 8091.

```sh
python3 -B doom/pack_web.py
node checks/deck.mjs
node checks/archives.mjs http://127.0.0.1:8090/
node research/scaling/imports.mjs http://127.0.0.1:8091/ http://127.0.0.1:8090/
```

</details>

### Time to load the boarding view

On New Game the worker starts the renderer, deck geometry and tile underfoot together. After that tile decodes, up to four visible tiles can load at once on hardware. Software keeps one request at a time. Cancelling a failed boarding terminates the worker even if the renderer and tile are both still downloading. A failed tile uses the native view until a different tile is ready. Coming back retries it.

The [boarding test](../research/scaling/boarding.mjs) checks that the browser requests each of the 21 visible tiles exactly once and that the painter reports all 890,190 Gaussians and degree four. The table uses the earlier 834,007-splat view. These are medians in milliseconds over eight paired starts on a Quadro P4000 in headless Chromium. Each page used fresh asset URLs. The two orders alternated within each browser, which could reuse shader caches.

| Backend | Extra delay per request | First validated view, before → now | Half the splats resident | All resident |
| --- | ---: | ---: | ---: | ---: |
| WebGPU | 130 ms | 1,231.5 → 909 | 1,772.5 → 1,143.5 | 2,874.5 → 1,674.5 |
| WebGL2 | 130 ms | 1,107.5 → 655 | 1,635.5 → 1,031.5 | 2,714.5 → 1,531.5 |
| WebGPU | 0 ms | 639.5 → 793 | 747.5 → 793.5 | 1,076 → 922.5 |
| WebGL2 | 0 ms | 338 → 345.5 | 493 → 458.5 | 682 → 623.5 |

With no added delay WebGPU took longer to return the first view, which already held 577,268 splats at the median, up from 301,511. The full set arrived earlier in all four comparisons. Timing starts at renderer selection and ends when the worker reports the resident count. It excludes menu loading and the game connection. The delay applies to every response on loopback with no bandwidth cap.

<details>
<summary>Repeat the test on a hardware adapter</summary>

From the submission directory, use a Chromium build with both backends, Playwright Core and the graphics flags described below. The comparison needs only the three earlier JavaScript files. Omit the last argument to time the current tree alone.

```sh
mkdir -p build/prior-boarding
for file in stream.js paint.js worker.js; do
  git show "968410e:submissions/hell-casino-spaceghost/web/lantern/$file" > "build/prior-boarding/$file"
done
for backend in webgpu webgl2; do
  for delay in 0 130; do
    CASINO_VULKAN=1 node research/scaling/boarding.mjs "$backend" "$delay" 8 build/prior-boarding
  done
done
```

</details>

### Moonrise on the open promenade

From the moonlight promenade, face east for the moonlit bayou and west for the lights of New Orleans. The [two paintings](lantern/atelier/README.md#moonrise-on-the-mississippi) meet along two 124-column overlaps. [Glassworks](lantern/glassworks/river.blood) fits 2,965,504 additional Gaussians on a 4,096 × 724 cylinder, with the edge directions wrapping around the join. These distant splats turn with the view. The nearby deck keeps its 3D parallax.

[The WebGL2 shader](../web/lantern/waterline.js) projects each ray onto the cylinder behind either deck renderer. It combines the pixel footprint with each splat’s elliptical covariance, filters a 4 × 4 neighbourhood and blends into a prefiltered image as details become smaller than a pixel. The [lossless texture](../web/lantern/waterline.webp) packs colour into RGB and the ellipse orientation and strength into the fourth byte. It costs 3.98 MB on the first open view of the river.

Moonlight moves on the water in both engines. The shader intersects the eye ray with the river 96 units below the main deck. Twelve travelling waves tilt the surface under the disc at 63.4° east of north. The town, clouds, sky and posts stay still. The river repaints at up to 30 Hz while standing still and stops on software graphics, when the moon is behind you or when reduced motion is enabled.

A bright crest can vanish when its slope is averaged with a trough. The shader estimates the spread of slopes across each pixel, including the way neighbouring waves reinforce or cancel each other. It filters both Gaussian highlights with this covariance and preserves their integrated brightness. At grazing angles a single pixel covers many crests. The shader then samples up to seven slices along the long axis of the footprint.

The [moonlight check](../checks/moon.mjs) draws a black bank to isolate the reflection. It compares each bright water pixel at 640 × 400 with the mean of 36 samples from the same view at 3,840 × 2,400. On a Quadro P4000 the red channel’s RMS difference across three camera poses fell from 2.12–2.80 levels to 0.31–0.34 out of 255. This measures agreement between resolutions. Run `CASINO_VULKAN=1 node checks/moon.mjs http://127.0.0.1:8090/` with hardware WebGL2.

Doom supplies a separate 640 × 400 mask of sky columns. Later floors, rail tops and masked walls cut into that mask. People, tips and the glove remain in front. The game keeps the native backdrop in classic mode, while loading and if the download or WebGL context fails. [The browser check](../checks/waterline.mjs) compares every alpha sample with the mask, checks a full turn and exercises both failure paths. It also compares a fixed exposure across two camera positions and times, then restores the still image and checks every byte.

### Marquetry, carved panels and stained glass

Walk from the open planks through the parquet to the tiled vestibule. The oak grain turns with each block, the nails move with the boards and the marble veins run under the enamel inlay. Look up for leaded skylights and gilt rosettes. Glassworks makes [six floor finishes](lantern/glassworks/marquetry.blood) and [four kinds of millwork](lantern/glassworks/millwork.blood) with Blood’s periodic noise. It uses Gabor noise for wood fibres and brushed metal and fits an ellipse to each colour sample across both seams. The ten lossless sheets hold **10,485,760 Gaussian samples** in 8,619,748 bytes. The browser requests a sheet when its material first appears.

At a render width of 2,048 or higher, both engines can [stream a finer set](../web/lantern/closeups.js) over the first. Blood integrates a 4 × 4 grid inside each new sample, estimates its orientation from both sides of each repeating edge and stores the ellipse with its colour. This adds **41,943,040 Gaussian samples** in ten lossless 2,048 × 2,048 sheets (24,029,614 bytes together). The complete second set occupies 160 MiB on the device.

At widths of 3,200 and up, the runner, mahogany and rosewood have one more level. Three lossless 4,096 × 4,096 sheets add **50,331,648 Gaussian samples** (19,270,928 bytes on the wire, 192 MiB on the device). The same Blood functions integrate sixteen points per sample at this scale. At the camera positions used for the gallery, these surfaces accounted for 93.2% of the projected samples close enough to benefit from this level at 4,096 × 2,560. This estimate counts surface hits before the actors cover them.

The browser downloads one finish at a time. It gives the current room’s second level priority and loads the third level for a material once the second is available. Each surface keeps the last working level if a download fails or texture memory runs out. Software rendering, data saving and smaller targets use the original set.

At close range the shader projects the pixel onto the finest available grid and integrates sixteen neighbouring ellipses. As the footprint crosses one to two texels, it blends into the next coarser grid. Distant surfaces use the same anisotropic mipmaps. The [camera check](../checks/closeups.mjs) moves a plank wall exactly 23 pixels and checks alignment. It also stalls a file, fails a download at each level and returns to a previously loaded runner.

[The reference test](../checks/finish-quality.mjs) compares RGB output to sixteen direct evaluations of [the Blood material](lantern/glassworks/reference.blood) per pixel. It covers periodic seams, panel interiors, oblique views and the transition. On the Quadro P4000, the sum of squared RGB errors across 1,638,400 close-up pixels fell from 387,263,769 to 96,982,498 with the second level and to 89,584,145 with the third (76.9% lower overall). All ten finishes improved at the second level. The 4K sheets cut the remaining error on the three selected surfaces by 27.2%, from 27,167,548 to 19,769,195. Both distant views matched exactly. Run these checks after rebuilding Glassworks, with the bridge serving the game and Chromium configured for hardware rendering.

```sh
node checks/finish-quality.mjs http://127.0.0.1:8090/
node checks/closeups.mjs http://127.0.0.1:8090/ 2048
node checks/closeups.mjs http://127.0.0.1:8090/ 4096
```

Doom identifies the floor on **28,721 of the 28,785 walkable bays** and the ceiling over **19,879 of the 19,987 roofed bays**. The other surfaces keep their sculpted seals and gilt trim. Clipped wall columns supply the plain wood and metal panels. The [per-frame palette](engine/facets.h) fits these surfaces and the sky in the same one-byte mask. A four-byte descriptor gives the material, axis and signed plane position. Paintings, lettering, switches and masked walls keep their native artwork.

[The surface pass](../web/lantern/marquetry.js) intersects camera rays with the corresponding plane and projects the pixel footprint there. A sample on a stair tread never borrows the slope of a neighbouring step. The renderer shares a WebGL2 context and clipping mask with the river. Either engine can keep a missing finish in native paint.

The [light field](lantern/footlights.py) evaluates the Blood materials, lamps, occlusion and Retina bounce at intervals of up to 16 map units. The 916 × 484 atlas holds **293,026 lit samples**, including 63,350 in individual [wall charts](../web/lantern/charts.js) and 20,160 for the joined stair. The seven private rooms have 107,974 samples in separate light maps. The browser loads only the maps for rooms it visits. Each sample carries 25 RGB coefficients through degree four of the spherical harmonics. The first three layers hold the mean colour, position and an index into the other 24 coefficients. Samples with the same response share a single dictionary entry. The browser still evaluates every nonzero band when the eye moves. At full load the eight light fields use 17.52 MiB of GPU textures. One layer per coefficient, as in the earlier 25-layer format, would use 54.30 MiB. [The browser check](../checks/marquetry.mjs) measures a 23-pixel translation on a floor, wall and ceiling, moves the wall without changing its mask and checks fallback when one sheet fails.

[Blood measures the visibility](lantern/glassworks/shadows.blood) of 392 lamps over a 64 × 64 grid per fixture, including the local height of the reflecting surface. The [reflection pass](../web/lantern/varnish.js) draws the reflected lamps as elliptical Gaussians on the varnish, oriented along the viewing ray. The brushwork in each finish controls how much light comes back. [The test lamp](../checks/varnish.mjs) moves across the polished boards as the camera moves. The carpet stays matte.

The moving chip cart adds two hurricane lamps and three downlights at the active stop. The [carrier](../web/lantern/carrier.js) traces their shadows against the deck’s navigation grid or the poker table in short passes while the cart loads. Each pass yields between rows after about 0.75 ms. The renderer adds the five maps in a single instanced draw when the cart is present. Looking around reuses the result. The same test checks that the reflection disappears when the lights leave, fails to pass through a blocked ray and still appears if the room’s static atlas fails.

The cart’s brass posts leave two small contact shadows apiece. Until a full reflection is ready, eight samples of each foot and 25 along each shaft give the brass a reflection in the floor. The shader stretches these Gaussians along the viewing ray, widens them with distance and checks the nearest hurricane lamp’s visibility map. As soon as the [cart cloud](#the-chip-cart) takes over, only the four contact shadows remain in this pass. The lights stay on. If the cloud disappears, the simpler profile returns, even when the eye stays still.

The [pixel test](../checks/varnish.mjs) switches off the bulbs and checks each foot and shaft from two positions at two cart angles. It then supplies a transparent model in both the table room and promenade formats. Dark contacts must remain, with no brass showing through. Removing the model must restore the previous pixels exactly.

### Rebuilding the light and models

The static bridge serves the checked-in models. The server needs no graphics tools. Run the following from the submission directory with Blood 0.0.24, Python 3, ImageMagick 7 and Node.js. The bake reads the committed [irradiance samples](lantern/irradiance.json). Use `doom/lantern/build.sh` to also rebuild the bundled renderer with npm.

For a smaller download, [the packer](lantern/optics.py) uses libdeflate at level 12 when available. The release used libdeflate 1.26. Each result is decompressed and checked against the original SPZ data. Machines without the library use Python’s gzip and produce the same splats.

```sh
(cd doom/lantern/glassworks && blood check && blood lint && blood test)
python3 -B checks/irradiance.py
doom/lantern/bake.sh
node checks/glass.mjs
```

To retrace the probes after moving the geometry or emitters, use a Vulkan device with ray queries. Mesa lavapipe works for an offline build. The pinned Retina tree uses Blood 0.0.23 and Vulkan SDK 1.4.370.0. Its shader check installs those versions locally on x86-64 Linux. Rebuild the models after this step.

```sh
retina=$(mktemp -d)
git clone https://github.com/BenGFly/retina.git "$retina"
(
  cd "$retina"
  git checkout ecaa89131bae8a8e12eb156e196633ba78c3deb5
  bash .github/checks.sh shaders
  export PATH="$PWD/.tools/linux/blood-0.0.23:$PWD/.tools/linux/vulkan-1.4.370.0:$PATH"
  sh c_api/build.sh
)
RETINA_CACHE=build/retina-cache python3 -B doom/lantern/probes.py "$retina/salida/c_api"
```

The optional `RETINA_CACHE` keeps finished probes between runs. Its key includes the trace code, sky, geometry, probe positions, device, shared library and shaders. On a CPU the first run can take several hours. Run `python3 -B checks/irradiance.py` before rebuilding the clouds.

With the bridge running, use `node checks/lighting.mjs http://127.0.0.1:8090/ webgpu` or replace `webgpu` with `webgl2`. Set `CASINO_VULKAN=1` for native Vulkan on Linux. Use `node checks/waterline.mjs http://127.0.0.1:8090/` to check the exterior.

The [browser check](../checks/lantern.mjs) boards through the stock bridge, samples pixels on each side, opens the automap and walks back into the original salon. It accepts `webgpu`, `webgl2` and `classic` after the game URL. The [fallback check](../checks/deck-fallback.mjs) interrupts a deck request and verifies recovery on the next visit. Set `SPLAT_4K=1` on hardware for the landing check or use `SPLAT_4K=1 RING_GRAPHICS=webgpu node checks/arena.mjs http://127.0.0.1:8090/` to verify full-resolution splats and fighters in both engines.

## The table worlds

Approach from any open aisle and the Doom floor fades into a pavilion around its actual felt. The river bluff behind Crown Keep, the rain-lit semaphore yard and the Winter Garden’s glasshouse each have a painted horizon. The towers, lanterns, walnut rails, chairs and magnolias sit at separate depths. In Crown Keep the light shines through barred windows set into the stone courses. A crown of brass and blue enamel hangs over the dealer. Turn back from the far chair for a view of the Belle on the Mississippi. A pair of cypresses with fluted bark, moss, knees and sedges frames the change of bank. The [pavilion mask](../web/lantern/pavilions.js) clips the dealer’s gown at the brass rail. The [browser check](../checks/pavilions.mjs) approaches from both sides, looks up and down, and retries an interrupted light map.

| Hold’em at Crown Keep | Stud in the Signal Yard | Celeste’s Winter Garden |
| --- | --- | --- |
| ![A seated passenger playing Hold’em](proof/tables-keep.jpg) | ![Semaphore lights behind the stud table](proof/tables-yard.jpg) | ![The blackjack table beneath the magnolias](proof/tables-garden.jpg) |

Walk with **WASD** or the touch arrows. **Opposite chair** guides you around the table. **E** sits down. Stand after a hand and walk back into the promenade in any open direction. The server deals and settles each hand over the existing connection. [Walkthrough](proof/table-walk.gif) · [Browser check](../checks/table-worlds.mjs)

The pavilions share a graphics context with the two stair landings. All three use the same model of the Belle and the same four moving reflection layers. The renderer caches three places. The [3D carver](lantern/tables.py) shapes the rail, the brass posts, the trees and the felt. Each pavilion has a separate [2,172 × 724 painting](lantern/atelier/README.md#the-table-galleries) with a Gaussian per sample. The [cylinder shader](../web/lantern/cyclorama.js) projects the view onto a bank 550 units away, so the view changes as you walk. The [projection test](../checks/vistas.mjs) measures a point on the bank from four positions and interrupts five downloads on a visit. After a failed request, the native view stays in place. Returning to the room retries only the missing files.

Look under the [Crown Keep table at 3,840 × 2,400](proof/crown-keep.webp). The apron encloses a walnut panel with a pair of brass fillets. The reflected view sees the underside of that panel. The felt stays on top. Across the three tables and both fighting rings, the [floor renderer](../web/lantern/silver.js) uses 1,206,879 of the rooms’ Gaussians, excluding the floors themselves and their contact shadows.

On hardware, the painter shares the compressed room with the mirror. Only the current room gets a second set of vertices. A ray from below the boards meets the splats in height order, so one sort lasts for the whole visit. Each splat’s height, angle to the eye and the finish on the boards determine how far its light spreads. The renderer integrates that footprint into a 1,152 × 1,152 texture or [2,304 × 2,304 at 4K](#reflections-at-4k), using half floats where available. Small turns in place reuse the result. Software renderers retain the baked floor light.

Run `node checks/pavilion-mirrors.mjs` from the submission directory to compare each reflected ellipsoid and its 24 RGB harmonics with the SPZ. Append a running bridge URL and `webgpu` or `webgl2` to check parallax, coverage, room changes and a return to the original seat.

<details>
<summary>Scenery art direction</summary>

The built-in image generator painted a three-strip scenic atlas from this brief. An amber sandstone keep and aqueduct rise above the broad Mississippi at copper dusk. The waterfront signal yard catches coral lamps and indigo semaphore arms in wet cobbles. Beyond a moonlit Victorian glasshouse, a winter magnolia and stone fountain reflect pearl light against malachite leaves. The [original triptych](lantern/table-vistas.webp) supplied the reference for the three new paintings.

</details>

### Reflections at 4K

Look at the pool of light under the cargo lift in [Bonded Freight](proof/bonded-freight.webp) or follow the blue ribs of the arcade [under the clock](proof/under-the-clock.webp). These views use the same ellipsoids, depth masks and fourth-order lighting at every resolution. When the hardware floor buffer reaches 3,072 pixels across, the renderer doubles the resolution of the room projections along both axes. The border fades remain the same width on the boards. Resizing in place refreshes the reflection.

| Surface | Regular projection | Large projection | Median moving draw, ms | Reduction in squared RGB error |
| --- | ---: | ---: | ---: | ---: |
| Tables | 1,152 × 1,152 | 2,304 × 2,304 | 5.65 → 11.20 | 92.5% |
| Fighting rings | 1,152 × 1,152 | 2,304 × 2,304 | 7.70 → 19.60 | 72.7% |
| Quays and lifts | 1,920 × 1,152 | 3,840 × 2,304 | 8.00 → 16.30 | 79.6% |
| Stairs and gallery | 1,536 × 1,216 | 3,072 × 2,432 | 6.50 → 8.75 | 82.3% |

I compared 20 views on a Quadro P4000, two in each table room, ring and quay, plus three on each half of the stair. The reference used four times the regular resolution along each axis. The comparison covers the bottom 3,840 × 1,200 pixels of the floor pass. Across the set, squared RGB error fell **82.3%**. The number of channels off by more than two 8-bit steps fell from 1,856,673 to 194,443. Each timing includes 18 moving draws per position and a one-pixel readback. These figures cover just the floor, with the whole room projected.

The floor can skip ellipsoids outside a 140° cone in the table rooms and rings. This leaves room to turn up to 10° without a new projection and another 15° on either edge for filtering. Low viewpoints that could see a wider footprint keep the full projection. Across ten headings at each of ten positions, turns just inside and outside the reuse limit matched the full projection in all 1,843,200,000 RGBA samples. Median moving time across those positions fell from 12.3 to 11.6 ms at the larger resolution.

A freestanding instrument gets a 1,280 × 1,280 projection at 4K. For instruments on the promenade, a 1,152 × 1,152 patch fits beside the main deck, above the five narrow bands for the steps. A moving instrument reuses the deck reflection. [The promenade check](../checks/promenade-mirrors.mjs) exercises that update and a resize. [The room check](../checks/pavilion-mirrors.mjs) also compares a turn with a freshly projected view.

## The chip cart

| [Closing time](proof/last-call.webp) | [At Signal Yard](proof/signal-box.webp) |
| --- | --- |
| [![The chip cart, a passenger and their reflections in the aisle](proof/last-call.webp)](proof/last-call.webp) | [![The brass chip sign seen across the table at Signal Yard](proof/signal-box.webp)](proof/signal-box.webp) |

Watch the brass feet of the cart when the cashier changes platforms. The old reflection disappears with the cart. At the next stop, the new reflection waits for the renderer to present the matching position and angle.

The [cart](../web/lantern/carrier.js) brings 108,864 above-floor Gaussians to a stop. On the promenade it joins the nearest fittings. In the table rooms the [renderer](../web/lantern/stand-frame.js) merges two height-ordered lists once per stop so the legs and chairs can hide one another. Crown Keep uses 496,818 reflected instances with the cart, Winter Garden 381,867 and Signal Yard 367,892. Both views above are 3,840 × 2,400 and use walkable camera positions.

Run `node checks/carrier-mirrors.mjs` to verify the order, color and pose of the combined clouds. With the bridge running, `node checks/carrier.mjs http://127.0.0.1:8090/ webgpu` also checks a failed request and the next arrival. Substitute `webgl2` to test the other backend.

The [live exchange check](../checks/exchange.mjs) follows the cashier to the next stop. With 1,000 stock bots, each browser opened one bridge connection and requested the cart once. Doom on WebGPU saw 1,526 consecutive ticks and JFBuild on WebGL2 saw 992. Both rendered at 4,096 × 2,560 on a Quadro P4000. Over 26 headings the foreground averaged 58.3 and 58.6 frames per second respectively. The scenery worker presents its own frames asynchronously.

## Reflections on the promenade

| [At the pressure gauges](proof/pressure-room.webp) | [Under the glass roof](proof/orchard-at-midnight.webp) |
| --- | --- |
| [![Copper pipes in the iron floor below the engineer](proof/pressure-room.webp)](proof/pressure-room.webp) | [![A flowering tree and the glass roof reflected in the tiles](proof/orchard-at-midnight.webp)](proof/orchard-at-midnight.webp) |

Follow the copper pipes toward the engine room, then take the iron steps down. The light bends at the edge of each tread. The opposite end of the promenade climbs two steps through the parquet. Look back from either end and the walls cut off the reflections of the rooms behind them.

The [streamer](../web/lantern/deck-reflections.js) reuses the files already open for the scenery. The 97 deck tiles and 30 fittings supply 4,723,574 Gaussians, each with its color, opacity, orientation, scale and 24 RGB coefficients for directional light. The floor uses up to 655,360 nearby instances (60 MiB). A tile enters the reflection only after it appears in the scene. The renderer cancels pending work and releases buffers as tiles leave the local set.

The [floor shader](../web/lantern/silver.js) reads the engine’s material and signed height at each pixel. The boards, stone, parquet and iron cover 23,063 of the 28,785 walkable cells. A depth pass uses 1,366 wall segments to block light. When the musician plays, only the small area reserved for the moving instrument needs a fresh projection. The room and the five stair levels stay in place.

On a Quadro P4000, a 2,048-pixel projection at 3,840 × 2,400 took 6.5 ms for the median moving floor draw, including a one-pixel readback. A 1,280-pixel projection took 4.9 ms. The larger projection reduced the sum of squared channel errors by 57% against the same view projected at 4,096. The comparison sampled five positions and a return to the first. The floor switches to the larger projection at 3,072 output pixels wide.

Run `node checks/promenade-mirrors.mjs` from the submission directory to check the stream and every instance against its original archive. Pass the bridge URL and `webgpu` or `webgl2` for the [browser checks](../checks/promenade-mirrors.mjs). They exercise all six elevations, the moving instrument, a resize at rest and the native floor mask.

## Under the clock

| [On the last step](proof/under-the-clock.webp) | [Along the moon deck](proof/moonlit-arcade.webp) |
| --- | --- |
| [![Blue lanterns reflected in the warm boards under the clock](proof/under-the-clock.webp)](proof/under-the-clock.webp) | [![The rail, the cold lamps and the Belle on the river](proof/moonlit-arcade.webp)](proof/moonlit-arcade.webp) |

Climb beside the carpet and look down the length of the gallery. The boards catch the lanterns on both sides of the clock. The runner and the vertical risers stay matte. The two 3,840 × 2,400 views above use the same camera and splats as the [tour](lantern/record.mjs).

The [mirror pass](../web/lantern/silver.js) sorts 483,843 Gaussians from the two halves of the stair by height, keeping the original ellipsoids and all 24 RGB coefficients per point. The crest and five lower levels share one texture. Ten risers write depth before the splats. Each view skips levels behind the camera, outside the viewing angle or completely hidden behind higher treads. The moving Belle still has a separate reflection in the river. Returning through the table rooms reuses her 1,167,130-byte archive even after the GPU releases her model.

The [landing check](../checks/pavilion-mirrors.mjs) samples sight lines at 960 camera poses and checks both sides of the crest in a browser. In a separate comparison against projecting every level, 90 views at 640 × 400 matched in all 92,160,000 RGBA samples. With the regular 1,536 × 1,216 projection on the Quadro P4000, the median time for the 3,840 × 2,400 floor pass at map north 3,536 fell from 10.0 to 4.8 ms. At 3,446 it fell from 12.2 to 9.2 ms. Each draw moved the eye and read back a pixel.

## Light on the quays

| [Bonded Freight at 3,840 × 2,400](proof/bonded-freight.webp) | [Dead Letter Quay at 3,840 × 2,400](proof/dead-letter-quay.webp) |
| --- | --- |
| [![Warm brass lamps reflected on the loading deck](proof/bonded-freight.webp)](proof/bonded-freight.webp) | [![The blue lift and its iron surround](proof/dead-letter-quay.webp)](proof/dead-letter-quay.webp) |

Walk toward the lift to see light move under the hoist. Bonded Freight contributes 341,873 Gaussians and Dead Letter Quay adds 316,249. The floor pass uses all 24 RGB coefficients per splat and the native wall coordinates. The walls write depth first, so a lamp in the next aisle cannot shine through a crate. A 1,920 × 1,152 texture ([3,840 × 2,304 at 4K](#reflections-at-4k)) holds the main floor, two raised lift planes and three narrow iron steps. Only the elevations in the current floor mask need a projection.

A filtered Gaussian fades below half an 8-bit opacity step at `sqrt(2 log(510 × peak))` standard deviations. The vertex shader trims the quad there with a rounding allowance. Across seven 3,840 × 2,400 views of the tables, rings and quays, no color channel changed by more than one 8-bit step against the fixed quads.

With the regular 1,152 × 1,152 projection on the Quadro P4000, the moving Boiler Ring floor pass at 3,840 × 2,400 took a median 9.2 ms, down from 11.7 ms with fixed quads. The same floor with the mirror disabled took 1.3 ms. Each median covers 36 draws with a one-pixel readback. These timings cover the floor alone.

The [projection check](../checks/pavilion-mirrors.mjs) follows a single red Gaussian over all six heights and then behind a wall. During development two live [quay visits](../checks/quays.mjs) timed out before entering the instance, one at Odette’s conversation in WebGL2 and one at the boarding screen in WebGPU. Both passed on isolated reruns and again with the tighter splat bounds. In the 4K comparison a WebGPU visit also timed out on the way to Odette. The next WebGL2 and WebGPU runs reached both hosts, completed the lift delivery, played the hunt and restored the equipped card after reconnecting.

## The Build-engine Hellboat

The Furnace Club’s iron doorway leads to Doom at the Boiler Ring. The Glasshouse’s silver doorway leads to Last Lantern on Dead Letter Quay in JFBuild. The engine and doorway locations are recorded in `HCPLACES`. The visible opening and the physical crossing share a plane. Each engine renders the moving viewpoint beyond that plane with the same geometry and boarders that greet the player on entry. A step back through the doorway returns to the shared deck. `HCGAMES` locates the cabinets and tables on the same walk grid in both maps. [Browser walkthrough](../checks/duke-portals.mjs)

Inside a doorway the browser clips the high-resolution splat canvas and the native background to the same [projected arch](../web/arena/portals.js). The [near plane](../web/lantern/clip.js) follows the threshold as you turn. This keeps the scenery between the destination camera and the threshold out of the opening. The hands and actors still use the native 640 × 400 frame.

Walk up to the brass gauge board on the starboard side of the paddlewheel gallery. The passage register also has walking directions. JFBuild’s original sector renderer runs in WebAssembly. The native v8 board contains the 1,060 sectors of MAP01, linked walls, ceiling and floor heights, and the packet’s indexed materials. The promenade supplies passenger motion and live game objects in both views. The renderer loads on approach. Return from the register at any point.

![The paddlewheel gallery in JFBuild](proof/build-gallery.jpg)

Rebuild the renderer with Emscripten 3.1.6 and `doom/build-engine/build.sh`. Run `python3 doom/build-engine/convert.py` to pack the checked-in WAD and Freedoom materials into a Build group. The group contains the map, tile library and palette. The engine ships under Ken Silverman’s terms for free Internet distribution. [JFBuild source](https://github.com/jonof/jfbuild/tree/6400c341be24e227dfffd0fa6b32ddcf3c6f22ff) · [Build license](../web/build-engine/BUILDLIC.TXT) · [Map converter](build-engine/convert.py) · [Browser walkthrough](../checks/build-deck.mjs)

## The fighting rings

| The Boiler Ring in Doom | The Moonwake Ring in JFBuild |
| --- | --- |
| ![The Packet Marshal in front of the flywheels](proof/boiler-ring.jpg) | ![A deep-sea diver beneath the crescent in the moonlit river gallery](proof/moonwake-ring.jpg) |

The Boiler Ring sits in the port side of the paddlewheel gallery. The Moonwake Ring overlooks the river from the upper deck. The brass rail defines the fighting floor, and the two enamel stanchions stop shots from either side. Players in DoomGeneric and JFBuild see the same opponent, shots, health and clock. The ring uses its own pair of fighter positions, so an attack has only one possible opposing player. The server accepts movement, aim and trigger inputs and resolves the hit itself.

Each engine draws native sector geometry behind the fighters. Gaussian Splat Lite draws the fluted cover, floor compass, inlaid boards and lit ribs. Chimney pipes rise behind the boiler rail and lamps hang at different depths over the Moonwake deck. The classic view draws the sector floors, the cover and the combatants. Vertical freelook shifts the native view, the splat camera and the aiming ray together. The two 24 × 30 cover blocks keep their original footprint. Each face has a raised dial with Roman lettering and a knurled bezel. The sides have a compass star set into the flutes. On the Moonwake deck the [arena carver](arena/carve.py) samples the Moon Deck’s panorama to colour 3,900 flecks on the water. Beyond the handrail, the same panorama wraps a cylinder of radius 800.

In the splat renderer the Marine wears an emerald diving suit with a sapphire porthole, iron boots and twin copper tanks. The nine tools have separate poses at rest and in use. Classic mode uses the directional Freedoom Marine sprites with their own mirroring and walking order, and the corresponding Freedoom Phase 2 weapon artwork. The Packet Marshal and its eleven first-person sprites are original riverboat designs, including the twin Devastator, pipe bomb, shrinker, tripbomb, freezethrower and expander. Shrinking changes target size and eye height. Freezing slows movement. Expanding enlarges the target. A shared server clock controls cooldowns and gives simultaneous knockouts a draw. [Freedoom license](../web/doom/freedoom-LICENSE.txt) · [Build engine license](../web/build-engine/BUILDLIC.TXT) · [Shared arsenal](../arsenal.h)

The original combat sheets live in `web/arena/`. The [illustrations](lantern/atelier/) and [armory baker](lantern/armory.py) build the larger atlases in `web/lantern/`. Rebuild the Freedoom atlas and weapon roster with `python3 doom/arena/art.py /path/to/freedoom2.wad` from the submission directory. The [model bake](#rebuilding-the-light-and-models) includes both dueling rings and the quay cranes, lamps and lift. [Asset packer](arena/art.py) · [Release walkthrough](proof/fighting-rings.gif)

Both rings also run single-player boarding drills in the browser. Each monster has four sprite poses, a distinctive attack tell and a cover test. The optional local art reader understands Doom column patches and the Build ART tiles inside a GRP. A missing monster keeps its house design. The IWAD and GRP stay on the passenger’s device. The Imp, Demon and Cacodemon defaults come from Freedoom Phase 2 v0.13.0. The Trooper, Pig Cop and Octabrain defaults and the new riverboat crew were illustrated for this entry. [Freedoom license](../web/doom/freedoom-LICENSE.txt) · [Art packer](arena/company_art.py) · [Duke tile names](https://github.com/jonof/jfduke3d/blob/master/src/names.h)

`HCSTAFF` in both WADs carries the same twenty-two names, berths and conversations. Their native actors appear in MAP01 and in the JFBuild foreground. Staff keep stable indices for tips, including the original thirteen coordinates. The passage register picks a walkable spot from which to greet each host. [Crew roster](crew.py)

## The browser engine

DoomGeneric runs the original Doom 1.9 BSP, wall, plane, clipping, sprite and automap code in WebAssembly. The simulation advances at 35 Hz. Each visible browser frame samples the player camera and draws directly into a reusable 640 × 400 RGBA buffer. The masked sprite pass runs when compositing the path tracer or Gaussian splats. Visplane spans use sixteen-bit screen coordinates. On WebGPU devices, James Randall’s WAD converter, BVH, path tracer, temporal filter and denoiser draw the same architecture. The chandeliers and deck lamps emit light. WAD sector lighting fills the covered saloons. Modern adapters can render up to 1440 × 900. Older NVIDIA adapters use a 640 × 400 budget and copy the finished GPU frame to the canvas. Once Doom has read the WAD, the [tracing worker](../web/doom/trace-worker.js) takes ownership of that buffer and an offscreen canvas. It builds the texture atlas, acceleration structure and shader pipelines, then presents the traced frames. [The page](../web/doom/trace.js) keeps the latest camera pose while a frame is in flight. Browsers without transferable canvases or worker WebGPU retain the direct path. Automatic mode keeps Doom underneath the splats on software adapters and restores it if the hardware tracer repeatedly misses 42 ms. Add `?renderer=classic` to select Doom or `?renderer=webgpu` to explicitly request the tracer, including its 384 × 240 software budget. Doom draws the masked passengers, hands, coins and sky. Lightweight dealt cards and lane miniatures present the live poker state. Boarding loads a 7.5 KiB register with the exact HCPLACES, HCSTAFF and HCNAV lumps. The full level, WASM engine and Freedoom resources load when the passenger chooses New Game. [DoomGeneric source](https://github.com/ozkl/doomgeneric/tree/e257a09527062bfb986b6e5e0780839b6cbd5b71) · [Doom platform](engine/) · [Pinned path tracer](https://github.com/JamesRandall/webgpu-doom-pathtracer/tree/85afcdccfcb2779433e12df4b807d776fd7a4eb0) · [Renderer integration](pathtracer/)

Both engines use Doom’s sector lists for passengers. The [browser](../web/doom/crowd.js) reuses a slot until the guest leaves and reprojects stationary guests when the viewer crosses a salon boundary. The [engine](engine/casino.c) can address all 65,536 server slots and allocates actors as they arrive. They have the original player walk states and no collision or AI. The visible sprite array grows past Doom’s original 128 entries on demand. A [stable radix sort](engine/crowd.h) keeps the original draw order at matching depths. The [crowd check](../checks/crowd.mjs) projects all 65,536 passengers at once, verifies depth ties and tests slot reuse, walking poses, stopping and removal with the actual WebAssembly engine. Server load is measured [separately](../research/scaling/README.md).

Opaque scenery and passengers can hide the same patch of carpet hundreds of times. [Doom’s clipping pass](engine/overdraw.h) still visits sprites in stable back-to-front order, dropping distant walls from consideration once their masked columns are exhausted. It saves the floor and ceiling clips for up to 8,192 sprites or 131,072 columns at a time. It registers costumes before changing the draw order. For batches of eight or more, it paints from the front and merges touching intervals in each column. [Fully hidden posts](engine/posts.h) can often skip even the column setup. Flying coins, fuzz and live masked walls end a batch because their results depend on paint order. Only passengers contribute to the guest count, including those hidden by scenery. The [column test](../checks/overdraw.c) checked 991,613,021 passenger pixels, including 974,766,823 hidden by nearer posts.

In Chromium, the median time for a Doom frame in the starting room with 28,000 synthetic guests fell from 213.1 ms at `8e8a102` to 42.2 ms at `a81ef9b`. With 4,096 guests it fell from 34.25 to 11.95 ms. At the crowded desk with 2,048 it fell from 60.4 to 7.7 ms. Small scenes cost about the same (1.25 to 1.30 ms at eight guests). These are medians of four run medians with both build orders on the shared host. They cover only `_casino_frame`, excluding the GPU compositor and networking.

The next four-run comparison used `f55b047` and `99ebf2d` with all costume sheets marked ready. The table counts pixels in the native 640 × 400 foreground mask that receive a display-resolution pose. The 64-pose budget stays the same.

| Synthetic guests | View | Closest 64, pixels | Selected by area, pixels | Earlier frame, ms | New frame, ms |
| ---: | --- | ---: | ---: | ---: | ---: |
| 8 | Starting room | 26,004 | 26,004 | 1.30 | 1.30 |
| 600 | Close group | 140,893 | 155,072 | 13.95 | 3.60 |
| 2,048 | Desk | 50,823 | 74,503 | 7.75 | 4.40 |
| 4,096 | Starting room | 204,323 | 206,604 | 11.80 | 7.55 |
| 16,384 | Across the floor | 256,000 | 256,000 | 32.55 | 12.70 |
| 28,000 | Starting room | 207,147 | 222,024 | 42.65 | 31.40 |

For a pixel comparison, start the bridge and use the [browser check](../research/scaling/overdraw.mjs) with the last engine before batching. That reference includes the switch and sprite sampling fixes. With the same 64 costumes selected, all 376 frames matched down to the last byte across eight crowd sizes and 48 additional camera positions. The check compared 592,419,200 bytes of color, masks, clothing ownership and clips, plus pose and coverage counts.

Combining scenery and passengers in the same pass saved another 8% at 28,000 guests and 13% at 4,096. Against `99ebf2d` the browser matched 376 frames with closest-first costumes and another 376 with visible-area selection, including 1,184,885,200 bytes across the two runs. These timings are medians of four run medians in alternating build order on the shared host. They measure `_casino_frame` with visible-area selection enabled in both engines.

| Synthetic guests | View | Separate batches, ms | Combined, ms |
| ---: | --- | ---: | ---: |
| 8 | Starting room | 1.25 | 1.30 |
| 600 | Close group | 3.60 | 3.35 |
| 2,048 | Desk | 4.40 | 4.05 |
| 4,096 | Starting room | 7.50 | 6.55 |
| 16,384 | Across the floor | 12.95 | 11.40 |
| 28,000 | Starting room | 31.15 | 28.65 |

```sh
# From the submission root, with the same browser setup as the other checks
mkdir -p build
git show 39137b5:submissions/hell-casino-spaceghost/web/doom/engine.wasm > build/pre-overdraw.wasm
node research/scaling/overdraw.mjs http://127.0.0.1:8090/ build/pre-overdraw.wasm

# Include the wider selection, checking masks and reporting visible coverage.
git show f55b047:submissions/hell-casino-spaceghost/web/doom/engine.wasm > build/closest.wasm
node research/scaling/overdraw.mjs http://127.0.0.1:8090/ build/closest.wasm --wardrobe
node research/scaling/overdraw.mjs http://127.0.0.1:8090/ build/closest.wasm --wardrobe-reverse

# Check every byte with both costume selection modes against the previous pass.
git show 99ebf2d:submissions/hell-casino-spaceghost/web/doom/engine.wasm > build/separate.wasm
node research/scaling/overdraw.mjs http://127.0.0.1:8090/ build/separate.wasm
node research/scaling/overdraw.mjs http://127.0.0.1:8090/ build/separate.wasm --check-wardrobe
```

The [stock receiver](../web/lobby.js) keeps positioned guests in a table indexed by the server's 16-bit slot. It checks the full ID before every reuse. At each TICK_END the renderer releases departing slots first and projects only this tick's movers and the previous tick's movers. The second visit lets Doom stop a walking animation even when the wire position has stopped changing. When more than one eighth of the room changes, the renderer switches to a linear pass. A skipped notification, lost view, full snapshot from the WebRTC gateway or salon change also triggers a full pass. The [roster test](../checks/roster.mjs) checks generation collisions, partial arrivals, overflow, reconnects, the final settling pose and 1,200 randomized ticks.

The [passenger benchmark](../research/scaling/passengers.mjs) times the STATE payloads through the WAD projection and counts placements at a mock WebAssembly boundary. It includes every passenger in every update, including those standing still. Each STATE contains up to 105 records. After warming up, I ran four comparisons in old, new, new, old order with Node 26.10.0 on the shared host. The table gives the mean of eight per-run medians per build. Placements, removals and order-independent checksums matched for all trials.

| Passengers | Moving | Replaced each tick | Updates per run | 5c61580, ms | With slot table, ms |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 7,000 | 0 | 0 | 360 | 1.049 | 0.186 |
| 7,000 | 700 | 35 | 360 | 1.469 | 0.414 |
| 7,000 | 7,000 | 0 | 360 | 1.986 | 1.220 |
| 28,000 | 1,800 | 0 | 180 | 6.233 | 1.242 |
| 28,000 | 1,800 | 42 | 180 | 6.823 | 1.774 |

These synthetic measurements exclude the network, WASM execution, rendering and display. A viewer in the challenge sees only people within range. The 28,000-record trials stress the client with a much larger crowd in one place. To reproduce from the submission directory, provide an earlier module as the optional argument.

```sh
node checks/roster.mjs
mkdir -p build
git show 5c61580:submissions/hell-casino-spaceghost/web/doom/crowd.js > build/crowd-prev.mjs
node research/scaling/passengers.mjs build/crowd-prev.mjs
```

### Testing the passenger list in Chromium

The renderer now keeps a direct reference to an actor for each occupied server slot. A full ID check guards every use of that shortcut. If two generations of a slot overlap, the full ID map can still find either one. The browser reuses the viewer's salon origin across an update. When people leave, the first gap tells it how much of the drawing order it can preserve without visiting a single actor.

I ran three more comparisons of the [same decoder](../research/scaling/passenger-trace.mjs) in Chromium 161.0.8219.4 on two logical CPUs. Each ran old, new, new, old in fresh pages. Each column gives the median of six per-page medians or six per-page 95th percentiles, in microseconds per update. The reference is `247bdea`. The measurements include all STATE rows, projection and work up to the native boundary. The test compares the number of placements and removals and a checksum for every run.

| Guests | Moving | Replaced per tick | Ticks | Median before | Median now | p95 before | p95 now |
| ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 7,000 | 0 | 0 | 400 | 100 | 95 | 180 | 165 |
| 7,000 | 700 | 35 at end | 480 | 360 | 237.5 | 540 | 412.5 |
| 7,000 | 7,000 | 0 | 300 | 1,180 | 1,052.5 | 1,505 | 1,367.5 |
| 28,000 | 1,800 | 0 | 300 | 997.5 | 680 | 1,282.5 | 875 |
| 28,000 | 1,800 | 42 at end | 300 | 1,145 | 717.5 | 1,685 | 980 |
| 28,000 | 1,800 | 42 dispersed | 300 | 1,262.5 | 980 | 1,472.5 | 1,405 |

Dispersed departures force more copying. This trace cycles through the 26,200 stationary slots in steps of 941 and changes their generation. All 1,800 movers stay on board. Results vary with load and the JavaScript optimizer. An earlier trial with all 7,000 people moving took 1,097.5 µs against 1,070 µs for the reference, a 2.6% slowdown.

```sh
mkdir -p build
git show 247bdea:submissions/hell-casino-spaceghost/web/doom/crowd.js > build/crowd-prev.mjs
node research/scaling/passengers.mjs --browser build/crowd-prev.mjs
```

To compare automatic selection across builds, run the same scripted forward walk and poker seat in a 1000 × 625 Chromium viewport. The check counts updates to the main Doom canvas and measures the 95th percentile of both the gaps between updates and the nontrivial JavaScript frame callbacks. The maximum gap includes stalls at either end of the walk. `traceDraws` counts completed path-tracing submissions on the worker during the same interval. The direct path and native-only modes leave this counter at zero. `renderer` and `finalRenderer` record any change between the beginning and end of the walk. These are browser timings, without a display presentation timestamp. The `deckMs` timer starts at New Game and ends on the first Doom foreground update with the splat deck ready. It stays null if the deck has yet to open when the walk ends. A failed table visit leaves the walking sample intact with `deskMs` set to null. Use `CASINO_VULKAN=1 node checks/frame-pacing.mjs URL splat webgl2` or change the backend to `webgpu` to time the illuminated floor on a native device. The WebRTC gateway covers 400 Doom units per second on a straight, unobstructed course. [Frame sampling script](../checks/frame-pacing.mjs)

## The Doom menu and demo loop

The skull cursor, red lettering and switch sounds come from Freedoom Phase 2 v0.13.0. The brass Hell Casino wordmark also replaces the native M_DOOM patch. The [browser camera tour](lantern/record.mjs) uses the same WAD, Doom and JFBuild renderers and WebGPU splats as the game. The 48-second tour visits the saloons, tables, boiler gallery, fighting rings, freight docks and clock arch before it follows the veranda out to the moonlit river. The static bridge serves the film. The title loads no splat models and opens no connection. Choosing **New Game** starts the base archive, map, engine and first deck tile in parallel. It attaches the game stylesheets once, then joins the game after the engine starts. A failed map leaves the player at the menu without occupying a seat. The [menu check](../checks/menu.mjs) stalls the map, verifies the other downloads and tests recovery on desktop and mobile. **Watch Demo** and twenty seconds of inactivity reveal the full view. Any key or a tap brings the menu back. Options can pause the background demo, mute sound effects or set the splat resolution. Reduced-motion and data-saving preferences start with a still frame. [Watch the recorded demo](../web/art/menu/riverboat-demo.mp4) · [Rebuild the patches and sounds](menu_art.py) · [Freedoom asset license](../web/doom/freedoom-LICENSE.txt)

### Recording the browser tour

Both menu films use the new glove, painted costume poses and moving reflections from the gallery. Both encoders make two passes at a target of 8 Mbit/s. The master decoded to 2,880 frames and each menu film to 1,440, with no dropped or duplicated frames. The comparison below uses every sixth menu frame and its matching frame in the master after resizing, 240 pairs per codec.

| Menu film | Bytes | Mean SSIM | Lowest SSIM | Mean VMAF | Lowest VMAF |
| --- | ---: | ---: | ---: | ---: | ---: |
| [H.264](../web/art/menu/riverboat-demo.mp4) | 47,988,477 | 0.99800 | 0.99652 | 99.98 | 95.84 |
| [VP9](../web/art/menu/riverboat-demo.webm) | 48,009,562 | 0.99809 | 0.99420 | 99.98 | 95.79 |

Serve `web/` at the root of a local origin. From the submission directory, use Node with Playwright Core and a WebGPU-capable Chromium. `PLAYWRIGHT_MODULE` and `CHROME_BIN` can specify installations outside the project. On Linux, set `CASINO_VULKAN=1` with a working Vulkan driver to use the [same ANGLE settings](../checks/graphics.mjs) as the hardware WebGPU checks. The camera track samples the original engine clock at 60 frames per second. The [two scripted duels](lantern/duel.c) send footwork, aim and fire through the [20 Hz combat simulation](../arena.h). Each seat’s 48-byte snapshot supplies the other player’s facing direction. The recorder interpolates positions between ticks and draws the poses, shots and lighting through the same [ring painter](../web/arena/paint.js) as a live match. The recorder checks both scenery layers before emitting each frame. A 60 fps take has 2,880 frames at 3,840 × 2,400. Pass `-` to stream the PNGs to FFmpeg. The recorder waits for the encoder to drain its input, and sends progress to standard error. The menu serves silent 1,920 × 1,200 copies at 30 fps.

```bash
set -eo pipefail
mkdir -p build
cc -O2 -ffp-contract=off doom/lantern/duel.c -lm -o build/duel
master=build/riverboat-4k.mp4
FPS=60 node doom/lantern/record.mjs http://127.0.0.1:8080/ - | \
  ffmpeg -nostdin -y -f image2pipe -framerate 60 -c:v png -i pipe:0 \
    -vf format=yuv420p -sws_flags lanczos+accurate_rnd -an -c:v libx264 \
    -threads 3 -preset veryfast -rc-lookahead 8 -crf 13 -movflags +faststart "$master"

out=web/art/menu
filter='fps=30,scale=1920:1200:flags=lanczos,format=yuv420p'
for ext in mp4 webm; do
  if [[ $ext == mp4 ]]; then
    codec=(-c:v libx264 -preset slow)
    flags=(-movflags +faststart)
  else
    codec=(-c:v libvpx-vp9 -row-mt 1 -deadline good -cpu-used 1)
    flags=()
  fi
  for pass in 1 2; do
    target=(-f null /dev/null)
    if [[ $pass == 2 ]]; then target=("${flags[@]}" "$out/riverboat-demo.$ext"); fi
    ffmpeg -nostdin -xerror -y -threads 2 -i "$master" -filter_threads 1 -vf "$filter" \
      -an "${codec[@]}" -threads 3 -g 120 -b:v 8000k -pass "$pass" \
      -passlogfile "build/tour-$ext" "${target[@]}"
  done
done
ffmpeg -y -i "$master" -vf scale=1920:1200:flags=lanczos \
  -frames:v 1 -c:v libwebp -quality 92 "$out/attract-poster.webp"
```

To reproduce all 24 [gallery](../web/compare.html) views as numbered PNGs, set `GALLERY=1` and pass an empty output directory in place of `-`. This samples one exact frame in each shot at 60 fps regardless of the `FPS` setting. The last six views (`PICK=18,19,20,21,22,23`) are stationary portraits of the four parlor games, taken half a second into each shot. Omit `GALLERY` to save every frame of the 18 film shots. In either mode, set `PICK=0,1,2` to record only the saloon, the tip and the stained glass. The [shot list](lantern/record.mjs) starts at zero. To record in smaller batches, use `0,1,2`, `3,4,5`, `6,7,8,9,10`, `11,12`, `13,14` and `15,16,17` for six separate masters, then join them in order with FFmpeg’s concat demuxer and `-c:v copy`.

#### Sixteen samples per pixel

The [gallery recorder](lantern/record.mjs) holds the simulation, lights and animation clock at one instant. It shifts the projection by fractions of a pixel on a 4 × 4 grid and scales the Gaussian filter’s variance by 1/16. The [integrator](../web/lantern/photograph.js) converts each sample to linear light, weights it by its coverage and converts back to sRGB after averaging. Each 3,840 × 2,400 photograph samples the 3D splats at **147,456,000 positions** without allocating a 15,360 × 9,600 render target. The river, reflections and costumes retain their own filters. Both engines interpolate the native colour behind the splats while keeping the indexed sprite masks and classic view sharp.

In the [live view](../web/lantern/paint.js), hardware renderers raise the resolution after 350 ms at rest. Once the scene has stayed unchanged for 200 ms they add two opposite subpixel samples per update. The eight pairs cover all sixteen positions without shifting the centre of the image. A turn, change of scene or new geometry resets the sum. After convergence a stationary scene needs no more draws. Software rendering keeps the single projection and its 960-pixel cap.

The Belle rocks at the landing and on the card table. During the Revue, notes rise from the organ while the gauges and steam move. The live renderer keeps a fresh frame over these moving parts while the surrounding scenery settles. It groups splats in [model space](../web/lantern/movement.js) and projects the groups with four standard deviations of clearance. For each of 32 horizontal strips it keeps the union of every position covered during the exposure. Both hardware paths resolve the sixteen samples only outside those strips' moving spans. A fully static scene can again use the whole frame.

[The motion check](../checks/waves.mjs) reads the frame immediately before and after the final draw on each renderer. It checks the full-size and model boats and all four instruments. Over twelve further updates the moving parts must change and every pixel outside their bounds must remain still. Turning must discard the previous exposure.

The [portrait, table and instrument renderer](../web/lantern/miniature.js) uses the [same sixteen projections](../web/lantern/exposure.js) once a pose holds for 250 ms. A new card, wager, streamed portrait or musical cue interrupts the sum. The [card](../checks/album.mjs), [casino](../checks/croupier.mjs) and [Revue](../checks/instruments.mjs) tests check the sample count on both graphics APIs. [The filter test](../checks/refine.mjs) supplies known colours and transparencies at an odd image size to check the running sums independently of the scene.

[WebGPU](../web/lantern/integrate.js) accumulates three integer colour sums with 16 bits of linear intensity and 8 bits of coverage per sample. The three spare four-bit fields hold the combined alpha. The two storage buffers use eight bytes and four bytes per pixel. Together they hold 120 MiB at 4,096 × 2,560. The larger one uses just over 90 MiB for a 2,882 × 4,096 portrait, within the 128 MiB binding limit. [WebGL 2](../web/lantern/integrate-gl.js) blends into a half-float target. Including a copy of the current frame, the temporary surfaces cost 160 MiB and 120 MiB respectively at full size. They are released on resize, parking or disposal. Both paths keep samples on the device during play. Without support for the extra surfaces the renderer keeps its ordinary filter.

Set `SPLAT_GRID` to 1, 2, 3 or 4 for one, four, nine or sixteen samples per pixel in recordings. Both films and galleries default to 4. A 4,096 × 2,560 movie frame then samples the splats at **167,772,160 positions**. `SPLAT_RESOLVE=auto` (films) tries the GPU first and falls back to the CPU. `SPLAT_RESOLVE=cpu` (gallery) uses the reference integrator. `SPLAT_RESOLVE=gpu` requires the GPU path. On smaller WebGL 2 displays the live filter variance increases from 0.30 to 1/3 through 2,048 pixels wide and tapers back to 0.30 at 4,096. WebGPU keeps 0.30.

The [image test](../checks/photograph.mjs) compares twelve camera positions and two nearby headings per position on a Quadro P4000. It renders a 768 × 480 crop of a 4,096 × 2,560 view and uses a separate 3,072 × 1,920 render of the same crop as reference. The comparison excludes a 42-pixel border. Errors are mean squared differences over coverage and linear, premultiplied RGB on a 0–255 scale. The motion column measures the change in error after a turn of 0.94/4096 radians. Results describe the 3D splat layer alone. The first six rows use the reference integrator. The last two resolve the entire grid on the GPU.

| Backend | Samples per pixel | Image error | Motion error | Channels off by more than 12 |
| --- | ---: | ---: | ---: | ---: |
| WebGPU | 1 | 0.4140 | 0.2544 | 7,369 |
| WebGPU | 4 | 0.1128 | 0.1509 | 186 |
| WebGPU | 16 | 0.0631 | 0.1121 | 0 |
| WebGL 2 | 1 | 0.7791 | 0.8894 | 8,914 |
| WebGL 2 | 4 | 0.1936 | 0.2616 | 257 |
| WebGL 2 | 16 | 0.0603 | 0.1136 | 0 |
| WebGPU device | 16 | 0.0668 | 0.1210 | 0 |
| WebGL 2 device | 16 | 0.0743 | 0.1254 | 0 |

Run the checks from the submission directory with the bridge serving the game and the same Chromium settings as the recorder.

```sh
for api in webgpu webgl2; do
  node checks/photograph.mjs http://127.0.0.1:8090/ "$api" 4096
  node checks/photograph.mjs http://127.0.0.1:8090/ "$api" 4096 gpu
  node checks/refine.mjs http://127.0.0.1:8090/ "$api" 4096
  node checks/waves.mjs http://127.0.0.1:8090/ "$api" 4096
done
```

To measure fidelity after encoding, use an FFmpeg build with `libvmaf`. The JSON reports give the minimum and mean under `pooled_metrics`. Keep both inputs on the same time base so the WebM time stamps line up with the master.

```bash
for ext in mp4 webm; do
  sample="select='not(mod(n,6))',settb=AVTB,setpts=PTS-STARTPTS"
  ffmpeg -nostdin -xerror -i "$out/riverboat-demo.$ext" -i "$master" -filter_complex \
    "[1:v]$filter,$sample[ref];[0:v]$sample[film];[film][ref]libvmaf=log_fmt=json:log_path=build/score-$ext.json:feature=name=float_ssim|name=psnr" \
    -an -f null /dev/null
done
```

### Recording the Midnight Revue

Set `REVUE=1` for six moving shots of the [Revue](../web/revue-acts.js). The camera walks past the Orpheum, the glass heron and the pressure dial, takes in the clock above the helm, then moves in on the wheel. The last shot looks across the rail at the Belle as she appears after the show. The recorder uses the playbill’s MAP01 coordinates, checks that the camera can walk there and waits for each instrument’s splats to appear. It switches between Doom and JFBuild during the 18-second film. This take needs no duel executable.

```bash
set -eo pipefail
mkdir -p build
export REVUE=1 WIDTH=4096 FPS=60
node doom/lantern/record.mjs http://127.0.0.1:8080/ - | \
  ffmpeg -nostdin -y -f image2pipe -framerate 60 -c:v png -i pipe:0 \
    -vf format=yuv420p -sws_flags lanczos+accurate_rnd -an -c:v libx264 \
    -threads 3 -preset veryfast -rc-lookahead 8 -crf 12 -movflags +faststart build/revue-4k.mp4
GALLERY=1 node doom/lantern/record.mjs http://127.0.0.1:8080/ build/revue
unset REVUE WIDTH FPS
```

The film has 1,080 frames at 4,096 × 2,560. The second command takes one still per shot. Use `PICK=5` with either command to capture just the Belle.

### Native demo loop

The PWAD has three native Doom 1.9 input recordings made in MAP01. Launch Chocolate Doom without a warp command to see the packet painting and the demo cycle. The three recordings replay for 364, 324 and 319 game tics. [Native demo inputs](demos/) · [Original packet painting](../web/art/river-packet.webp)

```sh
chocolate-doom -iwad /path/to/freedoom2.wad -merge web/maps/hellcasino.wad -deh doom/tipping.deh
```

## Celeste’s salon

Inside MAP01, animated gas flames flank two stained-glass transoms depicting the night packet and herons. At Celeste’s felt the brass stake grows by one chip for every five play chips on the table. New cards slide in from the shoe. Poker has moving paddleboats and chip fortresses that react to real lane damage. The register opens as the purser’s bound book and stamps respond to the passage ledger. Reduced-motion preferences suppress the ornamental movement. The passenger guide includes the sound setting.

| Choose your keepsake | Take the Silver Mirror’s first hit |
| --- | --- |
| ![Celeste deals at her table](proof/widows-table.jpg) | ![Two reflections from the actual shoe](proof/silver-mirror.jpg) |

The original salon illustration depicts an 1878 Creole vampire hostess in black-cherry velvet reaching across green felt, a ghost supper party and a moonlit cypress landing. The transom was generated as a leaded-glass triptych of egrets, a Mississippi packet, paddlewheel and magnolia in teal, ruby and amber, then indexed to the Doom palette. [Salon artwork](../web/art/widows-table.webp) · [Indexed triptych](pilot-glass.idx) · [Earlier blackjack playthrough](proof/celestes-invitation.webm)

## The Midnight Revue

[Five miniature stages](proof/miniatures.webp) share the table renderer on WebGPU and WebGL2. [The stage builder](lantern/revue.py) packs 570,112 Gaussians into 20 SPZ lumps across five WADs (3,819,347 bytes). Open one act to fetch just its WAD. The finale reuses the moon deck’s Belle and projects her moving reflection onto the water.

[The moving parts](../web/lantern/instruments.js) pivot in the same 320 × 108 space as the pointer targets. Each ivory key, wing, dial and sandbar moves on a separate layer. The renderer presents the labels with the completed frame. Classic uses the same timing, positions and hit tests. [The browser test](../checks/instruments.mjs) checks both graphics backends, reduced motion, slow loads, interrupted visits and missing sets.

[Walk around the four instruments](proof/bandstands.webp) before taking a turn. Notes rise over the Orpheum pipes. Fireflies circle the glass heron in the conservatory. The needle on the steam gauge swings as the gallery vents steam. Look up from the pilothouse wheel to see the stars in the clock face.

[The builder](lantern/bandstand.py) packs 197,030 Gaussians into nine SPZ lumps with 16 fractional bits and fourth-order lighting. Each instrument has its own WAD. The four together take 2,586,018 bytes. [The renderer](../web/lantern/bandstand.js) places them at their WAD coordinates as they come into view. The pointer and Doom’s foreground mask use the same projected outlines. [The fittings check](../checks/fittings.mjs) walks around the models, checks motion against a still frame and interrupts downloads.

Walk toward the heron on the blue tile. Its gold reeds appear under the pedestal, then slip toward you as you back away. The [floor renderer](../web/lantern/silver.js) projects the actual ellipsoids from a virtual eye below the boards, including their rotated axes, opacity and all 24 RGB harmonics. Tile, brushed iron and wood each have a different gloss. The carpet stays dry.

The [worker](../web/lantern/mirror-cloud.js) unpacks the same WAD it just drew and sends one buffer per visit. Later frames send only the poses of the fixed and moving parts. The renderer can reuse the reflection while turning in place, and releases the buffer on departure. If the extra pass is unavailable the instrument still plays.

[Check the optics](../checks/varnish.mjs) by changing only one fourth-order red coefficient, shifting the eye and turning an elongated Gaussian through a quarter turn. The check measures the centre and spread of the reflected light both with and without the room lighting.

Hail the [Belle from the starboard rail](proof/sighting.webp). The packet from the moon deck drifts broadside beyond MAP01’s gunwale. The hull and its reflection follow the same crossing. Classic keeps the painted instruments and packet shown below. The paintings also cover a missing model.

| Answer the Orpheum pianist | Hail the packet at the moonlight rail |
| --- | --- |
| ![The painted calliope on its stage with three playable keys](proof/revue-calliope.jpg) | ![A waiter stands in front of the Belle as she sails alongside the promenade](proof/midnight-revue.jpg) |

## Multiplayer proof

![A gold chip passing in front of a passenger on the illuminated promenade](proof/coin-exchange.jpg)

The receipt and duet cue appear above the chat control to keep the passenger’s face in view. The [receipt check](../checks/receipts.mjs) covers 14 desktop and touch layouts. The [browser crowd test](../checks/crowd.mjs) checks the eight rotations against Doom’s visible coin pixels and exercises the indexed fallback.

Two independent browsers face each other, walk, and tip each other aboard the packet. One draws the classic view and the other runs the WebGPU tracer. The check reads Doom sprite pixels after wall clipping and measures incoming movement. Each browser sees two coin flights and throws one. Both passengers finish with 100 chips. Clicking the purser from the promenade also earns his own reply. [Recorded measurements](proof/multiplayer.json) · [Earlier two-player recording](https://raw.githubusercontent.com/Spaceghost/mmo-server-challenge/hellcasino/submissions/hell-casino-spaceghost/doom/proof/two-players.webm) · [A tossed coin reaching Baptiste on the earlier deck](proof/tipping-the-purser.jpg) · [Browser check](../checks/doom-multiplayer.mjs)

| Doom software renderer | WebGPU geometry and Doom sprites |
| --- | --- |
| ![A passenger on the packet](proof/doom-software.jpg) | ![The other passenger on the same landing](proof/webgpu-doom.jpg) |

## Native network proof

Two unmodified Chocolate Doom clients on separate displays played the palace WAD in co-op. Their recordings agree on both passengers’ commands for all 71 game tics. The optional DeHackEd patch gives the native pistol slot a zero-damage coin projectile. The browser game uses Nelua and its selected lobby transport. [Host recording](proof/native-belle.lmp) · [Joining passenger recording](proof/native-jules.lmp)

```sh
chocolate-doom -iwad /path/to/freedoom2.wad -merge web/maps/hellcasino.wad -deh doom/tipping.deh -playdemo doom/proof/native-belle.lmp
```

## Native walkthrough and rebuilding

The same PWAD loads in DSDA-Doom with Freedoom Phase 2. The multiplayer client runs in the browser. The WAD generator uses Python’s standard library and ZDBSP. The optional browser engine rebuild uses Ubuntu 24.04's Emscripten. Rebuilding the path tracer uses Node and the pinned upstream source.

```sh
dsda-doom -iwad /path/to/freedoom2.wad -file web/maps/hellcasino.wad -warp 1
python3 doom/build_map.py --builder zdbsp
node checks/deck.mjs
doom/engine/build.sh
python3 doom/engine/base_resources.py /path/to/freedoom2.wad web/doom/freedoom-base.gz
doom/pathtracer/build.sh
```

The browser platform ships with DoomGeneric's corresponding GPL source and license. The bundled Freedoom resources come from version 0.13.0, and the path tracer and 3DO-derived map helper retain their MIT notices. [Doom license](../web/doom/doomgeneric-LICENSE.txt) · [Freedoom license](../web/doom/freedoom-LICENSE.txt) · [Path tracer license](../web/vendor/wad-parser-LICENSE.txt) · [3DO Doom license](../web/vendor/doom3do-LICENSE.txt)
