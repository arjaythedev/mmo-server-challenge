# Client dressing plan

Iterative plan to make the canvas read as a Christmas fantasy fight at **Tidepool-screenshot fidelity**: legible world, tokens that look like adventurers, boss figure when the frame exists. ADR-002 stands: plain ES modules in `web/`, no WebGL, no bundler, no npm on the scoring box. Boss path lists and HUD sizes stay in [`client.md`](client.md) and [`../ChristmasGame/docs/KagiPathLists.md`](../ChristmasGame/docs/KagiPathLists.md). This file is the dressing backlog; it is not a second renderer ADR.

Safe to run in a **separate worktree** while server measure/opt work continues, as long as merges do not draw the boss before the phase-2 gate or add a Node build step.

## North star

Match the challenge creator’s bar: simple tokens, strong place, nameplates, a little juice — not WoW humanoids. Fantasy = cloak/hat silhouette + palette + hotspot ritual + (later) path-drawn boss.

## Already shipped / locked

| Item | Where |
|---|---|
| Move, USE, hotspot ring, dots + facing | `web/app.js` |
| USE toast gift names | `web/app.js` |
| Boss paper (paths, `k`, bars, period beat, tongue) | `docs/client.md` |
| No asset pipeline in this phase | `docs/client.md` / ADR-002 |

## Workstreams (iterate in order inside each)

### A — Player tokens (no PNGs)

Replace the plain circle with a **3–5 path** adventurer token.

| Step | Draw | Notes |
|---|---|---|
| A1 | Body circle + facing stick (keep) | Baseline |
| A2 | Cloak / cape triangle behind body | Color: me warm, others cool |
| A3 | Head disc slightly above center | Reads as a person at 5.5–7 px radius |
| A4 | Optional `#8e1b1b` hat triangle | Already the “elf” substitute in `client.md` |
| A5 | Sort by `ry` (already) + cloak under head | Depth without z-buffer |

**Done when:** at zoom 2.4, a crowd still reads; local player is obvious; names do not collide worse than today.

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

## Suggested iteration slices

Each slice should be one PR-sized change, screenshotable:

1. **Token v1** — A2–A4  
2. **Winter clear + hotspot glow** — B1, B3, B4  
3. **Terrain tint** — B2 (hook to map legend when ready)  
4. **Snow** — B5  
5. **USE flourish** — C1 (can wait for frame)  
6. **Boss** — D1–D4 after gate  

## Validation

- Manual: join via bridge, move through free vs locked, stand on hotspot, USE, watch toast.
- Perf: dressing must not tank the browser with thousands of peers — prefer shared path styles, capped particles, no per-entity Image decode.
- Review: `ChristmasGame/Plan.md` pass/fail table — zero extra entities, no WebGL, no shops.

## Done when (dressing track)

- Crowd tokens read as adventurers at a glance.
- World reads winter fantasy without a sprite atlas.
- Boss draw checklist (D) is either waiting on the gate or implemented from paper.
- No npm toolchain in `build.sh` / scoring path.
