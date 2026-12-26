# Christmas game

Plot and content ideas live here. Server contracts do not.

| File | Use |
|---|---|
| [GameIdeas.md](GameIdeas.md) | Christmas arc: bosses, items, cheats. Flavor, not the wire spec |
| [Plan.md](Plan.md) | Prompt for reviewing game-lane work. The server spec is still [`../Plan.md`](../Plan.md) |
| [content.md](content.md) | Boss, cast, anchor, and item rows. Only the current period identity is real |
| [`../Plan.md`](../Plan.md) | Server spec. If these notes disagree with it, the plan wins |
| [`../docs/phase-2.md`](../docs/phase-2.md) | Dated tasks through 2026-12-26 |
| [`../docs/server-overview.md`](../docs/server-overview.md) | Process shape: 16 ports, actors at the sockets, `World` on the clock thread |
| [`../docs/world-tick-flow.md`](../docs/world-tick-flow.md) | One 50 ms tick: drain → sim → grid → snapshot → pack → egress |
| [`../docs/game-layer-constraints.md`](../docs/game-layer-constraints.md) | Where the boss demo may live without breaking the core loop |
| [`../docs/kagi-search-brief.md`](../docs/kagi-search-brief.md) | The search prompt. Not the spec |
| [`../docs/client-dressing-plan.md`](../docs/client-dressing-plan.md) | Iterative canvas dressing (tokens, winter place, snow). Boss draw waits on the gate |
| [docs/terrain-plan.md](docs/terrain-plan.md) | Christmas valley: walk mask, biome tint, ring skin. Scoring `terrain.txt` is the ADR-017 open-pads map (layered valley is a fixture) |
| [docs/terrain-picture.md](docs/terrain-picture.md) | Client picture of that valley: fills, path, edge ink, props |
| [`../docs/terrain-world-plan.md`](../docs/terrain-world-plan.md) | Server gate for terrain/ADR-014–017 and remaining story slices |

The accepted game shape is one boss with engagement range 150. Under ADR-015 (2026-12-18; landed 2026-12-20) the boss sits at a fixed period anchor; the client draws the boss, period floor, telegraph, and HUD there. ADR-014 makes the hotspot a client-drawn present shower with a tab-local count that gates client `USE` and `CAST` (`F`) inputs; server rules, wire, and bots are unchanged. The 525-unit spawn reject is landed and active. Scoring `terrain.txt` is the ADR-017 open-pads map (`free 3` / `hotspot 2`; local ramp score 18 000, 19 000 FAIL); the layered valley is a fixture. See `../Plan.md` ADR-014–017 and `docs/phase-2.md`.
