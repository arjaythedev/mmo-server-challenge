# Stormfall — the tidepool-uring entry

**A fishing MMO with a lethal storm at its heart, governed by four nested clocks — the tide, the day, the frenzy, the market — where every resource is shared and every price moves.**

Stormfall is a Tidepool fork: the same verified core contract (movement, visibility, USE, the UDP transport), a different game. The hotspot is the Storm's eye — the bots crowd it because the loot is there — and the storm recycles the crowd: converge → fish under fire → fight → die → respawn at the nearest town → converge again.

## How to play

- `run.sh` starts the server (UDP ports 7000–7015, the archipelago terrain).
- `web/index.html` (served by the bridge) is the playable client: pick a name, spawn on the coast, walk the surf, click the water.
- **MOVE** walks or sails; **Click/Space** casts, hooks, and reels (the bobber dip is the moment); **E** launches or lands a boat at a dock; **T** checks the trap; **Enter** chats; **M** mutes.
- The storm's eye is where the cores are. The reef atolls are where the frenzy fish school. The tide and the daylight decide the bite. The docks set the prices. Everything between is the game.

## The world: four nested clocks

- **The tide** (6 min): the moving tide bites best, the slack dawdles; the swash line breathes with it and the radio calls every turn.
- **The day** (12 min): after dusk the rare fish come out — the Gulf trades quantity for quality, and the water darkens.
- **The frenzy** (~1 min): the storm's eye jumps — the crowd follows the loot.
- **The market** (~1 min recovery): hammer a species and the dock price drops; restraint recovers it. The radio reports the extremes.

Underneath: shared fish stocks with logistic regrowth (overfish a cell and it collapses; the recovery is session-scale), a per-species dock reserve, and a crowd herding signal — the tragedy of the commons playable, not lectured.

## The stack

- **Rust** (the pinned toolchain): `crates/server` (the game + the UDP transport), `crates/common` (the core contract + the rules), `crates/bridge` (the WebSocket↔UDP proxy), `crates/bot` (the load generator).
- The transport: UDP, two lanes (the reliable resend-and-order lane; the unreliable STATE/TICK_END lane), sendmmsg with coalescing to 128 entries, recvmmsg 512-deep in budgeted rounds, sender threads off the tick's critical path.
- The browser client: the canvas renderer over the WebSocket bridge, the synthesized WebAudio (no assets), the auto-reconnecting socket.

## The server architecture (what holds the players)

1. **The survey/nearby split.** A quarter of the viewers run the full AOI scan per tick (staggered by slot); the other three ticks iterate the cached visible set with the near/far classification re-measured from the current positions. The record mandates hold — the near ride out every tick, the far on their due/changed flags, fresh joins through a per-tick list. The scan cost divides by 4.
2. **The dirty-cell counting-sort grid.** Each worker owns a row range of the spatial grid: the serial slot pass, the per-worker counts (no locks), the prefix over the occupied cells only, the scatter fill. O(n), zero comparisons.
3. **The archipelago geometry.** The interest-management cost is players per AOI disc: the hotspot lands inside offshore reef atolls, so every frenzy jump spreads the chasing crowd over a full 2D ring instead of a clipped shore strip. Skiff channels keep the free-layer graph connected.
4. **The absolute tick clock.** `clock_nanosleep(TIMER_ABSTIME)` — the scheduler's relative-sleep drift cannot accumulate into the tick phase.
5. **Sender threads + TX coalescing.** The fan-out workers only pack; the senders do the sendmmsg calls (coalesced to 128 entries per call) — the syscalls leave the tick's critical path.
6. **recvmmsg 512-deep in budgeted rounds.** A flooding port cannot starve its neighbours.
7. **The depth systems cost nothing.** The tide, the stocks, the market, the day/night: one cosine and a few thousand float updates per second — the phase timers in the tick log prove it.

## The experiments (flag-gated, default off)

The shipped config is the proven one; each experiment is one env var away and carries its measured status:

- **`STORMFALL_SPANS=1`** — the zero-copy STATE spans: the visible players' records go out as iovec ranges of the shared cell-ordered buffer, the records never copied (the fan build 3.5ms vs 11.5ms at 1,000). Verified: conformance at 200 bots (vis 99.988%), the 1,000-bot hold passed. The A/B/A/B at 1,000 shows no reliable hold-margin advantage on a shared box, so it stays banked rather than shipped.
- **`STORMFALL_SHARED=1`** — the shared cell-block fanout (row-run packing). The economics at the tested densities are unfavorable (the per-datagram header cost exceeds the copies saved) — recorded, not shipped.

The span-vs-packed question was settled the honest way: the same commit benched interleaved on both paths, the noise separated from the signal.

## The budgets (re-verified against docs/CORE.md)

The tick p95 < 50ms and the p99 < 100ms; the bytes ≤ 100KB/player/s **and** ≤ 100 datagrams/player/s (5 per tick — the datagram count is the wall that killed our per-cell block-sharing designs); view entry/leave up to 4 ticks is explicitly legal, which is exactly the survey split's shape. Ties break on the p99, so the tail reduction beats the mean reduction everywhere in this codebase.
