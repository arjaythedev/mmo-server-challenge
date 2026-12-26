# Client dressing plan

Iterative plan to make the canvas read as a Christmas fantasy fight at **Tidepool-screenshot fidelity**: legible world, tokens that look like adventurers, boss figure when the frame exists. ADR-002 stands: plain ES modules in `web/`, no WebGL, no bundler, no npm on the scoring box. Boss path lists and HUD sizes stay in [`client.md`](client.md) and [`../ChristmasGame/docs/KagiPathLists.md`](../ChristmasGame/docs/KagiPathLists.md). This file is the dressing backlog; it is not a second renderer ADR.

Safe to run in a **separate worktree** while server work continues, as long as merges do not draw the boss before the Dec 19 canvas task or add a Node build step. The frame itself is ADR-013. The scene an agent screenshots is a client fixture (`?dress=1`), described under **Scene to photograph**. A terrain pass and the challenge’s Rust sample stack do not supply that scene.

**2026-12-18 plan note; 2026-12-20 update (incl. ADR-018).** `Plan.md` ADR-014–018 record client-side presents at the hotspot, fixed boss anchors, the layered valley fixture, the ADR-017 open-pads scoring map (layer 0 everywhere, nine 7x7 layer-1 pads for the hotspot/present ring, mask-9 locked patch, 525-unit spawn reject active), and the defeat-driven final battle (ADR-018: HP-0 hold, distinct pieces, 3-piece Santa summon at the market anchor, Santa→Krampus on defeat, Krampus reset, reliable STORY). The client slices in [`client.md`](client.md) landed 2026-12-20: the period floor and boss/telegraph/HUD draw at the fixed boss anchor (`BOSS_ANCHORS`) driven by `STORY`, the hotspot ring draws the deterministic falling-present shower with a tab-local count and catch flourish, the pieces HUD shows `pieces X/3`, and the client gates its `USE`/`CAST` inputs on that present count. The `?dress=` fixtures set the matching period (`?dress=1` period 0, `?dress=square` period 4, `?dress=mere` period 2, `?dress=path` period 0) over the open-pads map.

## North star

Match the challenge creator’s bar: simple tokens, strong place, nameplates, a little juice — not WoW humanoids. Fantasy = cloak/hat silhouette + palette + hotspot ritual + (later) path-drawn boss.

## Already shipped / locked

| Item | Where |
|---|---|
| Move, USE, hotspot ring, facing stick | `web/app.js` |
| USE toast gift names | `web/app.js` |
| `?dress=1` fixture: Mara + 40 actors, no socket | `web/app.js` |
| Token v1: cloak, head `#f3e0c8`, local hat `#8e1b1b` | `web/app.js` (`drawActor`) |
| Boss paper (paths, `k`, bars, period beat, tongue) | `docs/client.md` |
| No asset pipeline in this phase | `docs/client.md` / ADR-002 |

## Workstreams (iterate in order inside each)

### A — Player tokens (no PNGs)

Replace the plain circle with a **3–5 path** adventurer token.

| Step | Draw | Notes |
|---|---|---|
| A1 | Body circle + facing stick (keep) | Kept. Radii 7 and 5.5 |
| A2 | Cloak / cape triangle behind body | Shipped. Me `#f0a060`, others `#7ec8e3` |
| A3 | Head disc slightly above center | Shipped. `#f3e0c8` |
| A4 | Optional `#8e1b1b` hat triangle | Shipped on the local player only |
| A5 | Sort by `ry` (already) + cloak under head | Shipped. Cloak is drawn before the head |

**Done when:** at zoom 2.4, a crowd still reads; local player is obvious; names do not collide worse than today. Met on `?dress=1` (2026-12-14). Names sit 6 px above the silhouette so the hat stays clear.

### B — Place (terrain tint + atmosphere)

Depends on map legend from [`terrain-world-plan.md`](terrain-world-plan.md). Until a custom map ships, approximate from **known density rules** or a static client copy of cell classes.

| Step | Draw | Notes |
|---|---|---|
| B1 | Replace gray grid with soft snow ground color | Full viewport clear tint |
| B2 | Tint free layer-0 interior differently from locked cells | No entity list |
| B3 | Hotspot fill warmer; keep radius 200 ring | Ritual circle |
| B4 | One warm glow at hotspot center | Accepted “later” in `client.md` |
| B5 | Snow particles (two screen-space layers) | Shipped. Cap 58: 40 far (~1 px, behind the ring), 18 near (~1.7×2.3 px, in front). No PNG |
| B6 | Optional white cap on boss (player later) | Shipped on boss with D1–D4 |

**Done when:** first viewport feels like a winter place, not a debug grid. Still no cobble town props as entities. Met on `?dress=1` (2026-12-14) through B5; B6 boss cap ships with D1–D4.

### C — Juice on existing verbs

| Step | Draw | Notes |
|---|---|---|
| C1 | USE box flourish (sizes locked) | Shipped. Body 14×11, lid 15×4, ribbon 2×15, ~350 ms at the local dot. RESULT branches; USE cooldown REJECT shakes. Toast stays DOM gift name + balance |
| C2 | Short wake / foot dash on move | Optional; keep cheap |
| C3 | Aim line or cast preview for player attack | Aimed cast is on the wire; optional polish beyond the existing cast send |
| C4 | Kenney / jsfxr one-shots | Optional; commit audio under `web/` if used |

### D — Boss draw

Gate met in `docs/phase-2.md` (frame on the unreliable tail; 3500 still passes). D1–D4 (+ B6) replace the combat disc with the paper silhouette pass.

| Step | Draw | Notes |
|---|---|---|
| D1 | Ground ellipse + `scale(k)` paths from KagiPathLists | Shipped in `web/app.js`, no `bosses.js` |
| D2 | Telegraph under dots; cast bar + HP strip | Shipped. Canvas 40×4 / 40×3 |
| D3 | Defeat / spawn beat (ADR-018) | Shipped. HP-0 defeat beat with trophy hand-off; spawn grow-in; Santa→Krampus path swap; client-drawn wizard trophy beat (purple smoke, seeded readable line bubble, extended linger) on the four trophy boss defeats; no wizard on Santa/Krampus. `B` steps the arc (defeat/wizard/spawn/Santa→Krampus/loop) on `?dress=1` |
| D4 | Tongue on Krampus | Shipped. Silhouette only |
| D5 | Snow cap on boss | Shipped with D1–D4 (B6) |

### E — Optional filmstrip experiment (side quest)

Only if A–B still feel thin:

1. One 4-frame idle hat or sparkle PNG (Pixelorama), horizontal strip.
2. Hard-coded `drawImage` in `web/` — **no** `manifest.json` until it clearly wins.
3. If unreadable at crowd scale, delete and keep paths.

Packing, Aseprite subscriptions, Rive/Spine, and asset MCPs stay off this plan unless E succeeds.

## Worktree rules

| Do | Don’t |
|---|---|
| Edit `web/*.js`, `web/style.css`, `web/index.html` | Call `Game/` from `World.Step` |
| Add path helpers in the same files | Add `package.json` / bundler to scoring |
| Commit small PNGs only after E proves them | Draw boss before the frame gate |
| Rebase often on the measure branch | Reopen height tiers unless sprites are chosen |

## Scene to photograph

Tokens on screen come from `STATE` rows in `ents` (and `me`). The draw loop paints them only after `me.id` is set, and `#join` covers the canvas until then. The fixture writes those same fields and skips the socket.

`?dress=1` on `web/app.js`:

- Hide `#join`. Do not open a WebSocket.
- Set `me.id`, a name, a position near the camera, and a heading. Camera already follows `me` when `id` is set.
- Put about 40 other actors in `ents` with `id`, `x`, `y`, `rx`, `ry`, `hx`, `hy`, `name`. Cluster them within a short walk of `me`, with mixed headings and a few shared `ry` values so the sort still matters. Leave `me` out of `ents`.
- Set `hotspot` to `{ x, y, r: 200, tick: 0 }` on that same cluster (`P.HOTSPOT_R` is 200).
- Keep the flag off the join path. A normal load still waits for the bridge.

Serve the folder with any static file server (`python3 -m http.server` from `web/`). ES modules need HTTP. Open `http://127.0.0.1:<port>/?dress=1`.

That page is the screenshot for every dressing slice. The IDE browser’s screenshot is the confirmation image. `window.__fpm` stays the state handle. No Playwright, no canvas package, no asset MCP. Nothing new is installed for pictures.

### Why this scene, and what the other options are for

| Option | Use it for |
|---|---|
| `?dress=1` in `web/app.js` | Every dressing screenshot. Fixed crowd, fixed headings, reload in a second. No UDP port. |
| This entry’s server + `tide-bridge` + optional `tide-bot` | One live pass after the fixture looks right: move, free vs locked, hotspot, USE, toast. A real chaser pile only if you stand on the ring. |
| `scripts/dev.sh` (`tide-server`, `tide-bot`, bridge default `--web web`) | The Tidepool reference game. Its client is `web/` at the repo root (boats and fish). It does not dress this canvas. |
| `terrain.txt` / [`../ChristmasGame/docs/terrain-plan.md`](../ChristmasGame/docs/terrain-plan.md) | Walkability and, later, the B2 ground tint. The map does not load characters. Spawn stays uniform (Q7). Map redesign stays outside this window. |

A bot process fills the viewport only at the hotspot. Spawn is uniform on `[0, 10000]²` today (ADR-016 plans a town spawn floor on the layered valley). Keep-visible is 155, so a player standing at random sees under one peer per thousand bots. About 40% of bots chase; the pile is whoever reached the radius-200 ring, and it moves. That needs a game server, a bot process of at least 65 seconds, and a UDP port. The measure lane uses this entry’s server. The fixture is the drawing loop. The bot pile is the optional live check that the same `drawActor` still reads when the rows come from `STATE`.

Do not add server-side mannequins. ADR-011 is one boss and no other NPCs. The fixture never leaves the browser.

## Work split

Three lanes. Dressing does not pick up the other two’s files.

| Lane | Worktree | Touches | Waits on |
|---|---|---|---|
| Measure / boss bytes | Current server branch | C# under `FantasyPilotMike/`, `docs/phase-2.md` | Histograms, then the Dec 17 boss ADR |
| Dressing | Separate branch, rebased onto the measure branch | `web/*.js`, `web/style.css`, `web/index.html`, this file | Slices 1–6 shipped (through boss silhouette + B6) |
| Terrain map | Later, after a score is locked | `terrain.txt`, terrain generator | [`../ChristmasGame/docs/terrain-plan.md`](../ChristmasGame/docs/terrain-plan.md). Not a source of tokens |

One plan-mode session per slice, then implement that plan on the dressing worktree. Slice 1 added the fixture; later slices reuse it.

| Slice | Steps | Screenshot shows |
|---|---|---|
| 1. Token v1 | `?dress=1`, then A2–A4 | Done. Cloaks, heads, local hat, names, crowd at zoom 2.4 |
| 2. Winter clear + hotspot glow | B1, B3, B4 | Done. Snow ground `#d4e0ec`, warmer ring, one glow |
| 3. Terrain tint | B2 from the current density square | Done. Locked `#9aafc2`, free `#d4e0ec` square; fixture on seam |
| 4. Snow | B5, cap 58 (40 far + 18 near) | Done. Two screen-space layers; crowd, ring, and seam still read |
| 5. USE flourish | C1 | Done. Gift toast names restored; three-rect box on RESULT / USE REJECT; Space cycles on `?dress=1` |
| 6. Boss | D1–D4 (+ B6 cap) | Done. Ground ellipse, scale(k) paths, telegraph under dots, 40×4 / 40×3 bars, defeat/spawn beats (ADR-018), Krampus tongue, white cap |

## Setup

Read `AGENTS.md`, this file, and `docs/client.md` before editing. `Plan.md` wins if a drawing idea disagrees with the server.

**Screenshot loop (every slice)**

```bash
cd submissions/fantasy-mmo-pilotMike/web
python3 -m http.server 8092
```

Open `http://127.0.0.1:8092/?dress=1` in the IDE browser and take a screenshot. Zoom is already `2.4`. Local color `#f0a060`, others `#7ec8e3`, hat `#8e1b1b`.

**Live pass (once the screenshot looks right)**

The launch profile binds `PORT=7200`. If the measure server already holds 7200, do not start a second process on it. Either skip the live pass or bind another port with `--no-launch-profile` (`dotnet run` would otherwise keep the profile’s 7200). Point `tide-bridge` at this entry’s `web/`, not the repo-root Tidepool client. On macOS, 7000 is AirPlay.

```bash
# repo root; server already listening on PORT
TIDE_SERVER=127.0.0.1:7200 ./target/release/tide-bridge \
  --listen 127.0.0.1:8091 \
  --web submissions/fantasy-mmo-pilotMike/web \
  --data submissions/fantasy-mmo-pilotMike/data
```

Optional crowd, same port and `HOTSPOT_SEED` as that server, then stand on the ring:

```bash
./target/release/tide-bot --port 7200 --seed 1 --transport udp \
  --terrain submissions/fantasy-mmo-pilotMike/terrain.txt \
  --mode hold --count 40 --secs 90 --warmup instant
```

Build `tide-bridge` / `tide-bot` from this challenge repo when the binaries are missing (`cargo build --release -p tide-bridge -p tide-bot`). Do not run `scripts/dev.sh` for this lane.

## Suggested iteration slices

Each slice should be one PR-sized change, screenshotable. The table under **Work split** is the order. Slice 1–5 are on the dressing branch. Later slices reuse `?dress=1`.

## Validation

- Screenshot: `?dress=1` at zoom 2.4. Crowd still reads, local player is obvious, names sit no worse than the circle baseline.
- Live, after that shot: join via the bridge, move through free vs locked, stand on the hotspot, USE, watch the toast.
- Live smoke (2026-12-14): bridge on `8091` → server `7200`. Joined, walked to hotspot, `F` returned `Cast: Miss` (`0xA2`). Period beat fired on identity change (trophy `3→4`) and Santa→Krampus (`santaKrampus` `4→5`); HUD name settled on Krampus after the beat.
- Perf: dressing must not tank the browser with thousands of peers — prefer shared path styles, capped particles, no per-entity Image decode.
- Review: `ChristmasGame/Plan.md` pass/fail table — zero extra entities, no WebGL, no shops.

## Done when (dressing track)

- Crowd tokens read as adventurers at a glance.
- World reads winter fantasy without a sprite atlas.
- Boss draw checklist (D1–D4 + B6) is implemented from paper in `web/app.js`.
- No npm toolchain in `build.sh` / scoring path.

## Next work prompt

Paste into a fresh agent. Do not keep dressing and measure in one session.

```
Read first: AGENTS.md, docs/client-dressing-plan.md (Work split), docs/client.md,
docs/phase-2.md. Plan.md wins over any drawing idea that touches the server.
ADR-002 stands: plain ES modules in web/, no WebGL, no bundler, no package.json.

Slices 1–6 are done (tokens through boss silhouette D1–D4 + B6 cap). Live
F-cast + period-change bridge smoke is recorded under Validation. Do not redo
those. Do not edit C#, terrain.txt, or build.sh. Do not add server-side
mannequins. Do not run scripts/dev.sh.

Dressing track is idle. Touch canvas only if a screenshot fails the Done-when
list, or take optional filmstrip (E) as a side quest. Prefer measure / freeze
work over more dressing polish.

Valley ground fill / path / props belong to ChristmasGame/docs/terrain-picture.md,
not this dressing backlog. Leave tokens, snow counts, ring-skin floors, and the
engaged boss HUD alone when working that lane.

Commit the changes when done.
```
