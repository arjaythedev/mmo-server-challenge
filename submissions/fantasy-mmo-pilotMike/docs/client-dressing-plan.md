# Client dressing plan

Iterative plan to make the canvas read as a Christmas fantasy fight at **Tidepool-screenshot fidelity**: legible world, tokens that look like adventurers, boss figure when the frame exists. ADR-002 stands: plain ES modules in `web/`, no WebGL, no bundler, no npm on the scoring box. Boss path lists and HUD sizes stay in [`client.md`](client.md) and [`../ChristmasGame/docs/KagiPathLists.md`](../ChristmasGame/docs/KagiPathLists.md). This file is the dressing backlog; it is not a second renderer ADR.

Safe to run in a **separate worktree** while server measure/opt work continues, as long as merges do not draw the boss before the phase-2 gate or add a Node build step. The scene an agent screenshots is a client fixture (`?dress=1`), described under **Scene to photograph**. A terrain pass and the challenge’s Rust sample stack do not supply that scene.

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
| B5 | Snow particles (two screen-space layers) | No PNG; cap particle count |
| B6 | Optional white cap on local player / boss later | After boss draw |

**Done when:** first viewport feels like a winter place, not a debug grid. Still no cobble town props as entities.

### C — Juice on existing verbs

| Step | Draw | Notes |
|---|---|---|
| C1 | USE box flourish (sizes locked) | After or with boss frame; personal only |
| C2 | Short wake / foot dash on move | Optional; keep cheap |
| C3 | Aim line or cast preview for player attack | Only when aimed cast exists on wire |
| C4 | Kenney / jsfxr one-shots | Optional; commit audio under `web/` if used |

### D — Boss draw (blocked on gate)

Do **not** start until `docs/phase-2.md` says histograms exist, 3500 still passes, and the boss frame is on the unreliable tail.

| Step | Draw | Notes |
|---|---|---|
| D1 | Ground ellipse + `scale(k)` paths from KagiPathLists | In `web/app.js`, no `bosses.js` |
| D2 | Telegraph under dots; cast bar + HP strip | Sizes locked in `client.md` |
| D3 | Period-change 1000 ms beat | Trophy hand-off; Santa→Krampus swap |
| D4 | Tongue on Krampus | Silhouette only |
| D5 | Snow cap on boss | Optional dressing |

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
| `terrain.txt` / [`terrain-world-plan.md`](terrain-world-plan.md) | Walkability and, later, the B2 ground tint. The map does not load characters. Spawn stays uniform (Q7). Map redesign stays outside this window. |

A bot process fills the viewport only at the hotspot. Spawn is uniform on `[0, 10000]²`. Keep-visible is 155, so a player standing at random sees under one peer per thousand bots. About 40% of bots chase; the pile is whoever reached the radius-200 ring, and it moves. That needs a game server, a bot process of at least 65 seconds, and a UDP port. The measure lane uses this entry’s server. The fixture is the drawing loop. The bot pile is the optional live check that the same `drawActor` still reads when the rows come from `STATE`.

Do not add server-side mannequins. ADR-011 is one boss and no other NPCs. The fixture never leaves the browser.

## Work split

Three lanes. Dressing does not pick up the other two’s files.

| Lane | Worktree | Touches | Waits on |
|---|---|---|---|
| Measure / boss bytes | Current server branch | C# under `FantasyPilotMike/`, `docs/phase-2.md` | Histograms, then the Dec 17 boss ADR |
| Dressing | Separate branch, rebased onto the measure branch | `web/*.js`, `web/style.css`, `web/index.html`, this file | Boss draw (D) waits on the frame. C1 and C3 wait with it |
| Terrain map | Later, after a score is locked | `terrain.txt`, terrain generator | [`terrain-world-plan.md`](terrain-world-plan.md). Not a source of tokens |

One plan-mode session per slice, then implement that plan on the dressing worktree. Slice 1 added the fixture; later slices reuse it.

| Slice | Steps | Screenshot shows |
|---|---|---|
| 1. Token v1 | `?dress=1`, then A2–A4 | Done. Cloaks, heads, local hat, names, crowd at zoom 2.4 |
| 2. Winter clear + hotspot glow | B1, B3, B4 | Done. Snow ground `#d4e0ec`, warmer ring, one glow |
| 3. Terrain tint | B2 from the current density square | **Next.** Free interior vs locked cells. No new map |
| 4. Snow | B5, cap chosen in that plan | Two particle layers, still cheap |
| 5. USE flourish | C1 | After the boss frame, or with it |
| 6. Boss | D1–D4 | After the frame is on the unreliable tail |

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

Each slice should be one PR-sized change, screenshotable. The table under **Work split** is the order. Slice 1–2 are on the dressing branch. Later slices reuse `?dress=1`.

## Validation

- Screenshot: `?dress=1` at zoom 2.4. Crowd still reads, local player is obvious, names sit no worse than the circle baseline.
- Live, after that shot: join via the bridge, move through free vs locked, stand on the hotspot, USE, watch the toast.
- Perf: dressing must not tank the browser with thousands of peers — prefer shared path styles, capped particles, no per-entity Image decode.
- Review: `ChristmasGame/Plan.md` pass/fail table — zero extra entities, no WebGL, no shops.

## Done when (dressing track)

- Crowd tokens read as adventurers at a glance.
- World reads winter fantasy without a sprite atlas.
- Boss draw checklist (D) is either waiting on the gate or implemented from paper.
- No npm toolchain in `build.sh` / scoring path.

## Next work prompt

Plan this slice, then implement it on a dressing worktree. One slice only.

```
Dress the FantasyPilotMike canvas, slice 3 (terrain tint) from
submissions/fantasy-mmo-pilotMike/docs/client-dressing-plan.md.

Read first: AGENTS.md, docs/client-dressing-plan.md (Scene to photograph,
Work split, Setup, B — Place), docs/client.md, docs/terrain-world-plan.md
(What exists today). Plan.md wins over any drawing idea that touches the
server. ADR-002 stands: plain ES modules in web/, no WebGL, no bundler, no
package.json.

Work on a separate worktree rebased onto the dressing branch that has slice 2.
Edit web/app.js (and web/style.css only if a color needs a class). Do not edit
C#, terrain.txt, or build.sh. Do not draw the boss. Do not add server-side
mannequins. Do not redo tokens, ?dress=1, snow clear, hotspot ring, or glow.

B2 only. Tint free layer-0 interior differently from locked cells using the
current density square rules (cell size 25; free/hotspot layer 0 on cells
[160, 240), north edge row 239 is 3, elsewhere locked layer 1 / digit 2).
Approximate from those known rules or a static client copy of cell classes —
do not fetch or rewrite terrain.txt. Leave B5 snow particles for the next
slice. Keep snow ground, warmer hotspot ring, glow, and slice 1 tokens as
shipped.

Done when a screenshot of http://127.0.0.1:8092/?dress=1 (static server from
web/, IDE browser) shows free interior vs locked cells at a glance, and the
crowd / ring / glow still read. Skip the tide-bridge live pass until that
shot looks right. Do not run scripts/dev.sh.
```
