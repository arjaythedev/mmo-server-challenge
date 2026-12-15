# Phase 2 — measure, then one boss

**Window:** 2026-12-13 through 2026-12-26. **Feature freeze:** 2026-12-24. **Buffer:** 2026-12-25 and 2026-12-26.

This is the server task list. The decision is ADR-011 in [`../Plan.md`](../Plan.md). If this file and the plan disagree, the plan wins. The game catalog is [`../ChristmasGame/content.md`](../ChristmasGame/content.md). The canvas lane is [client.md](client.md). Neither of those starts boss bytes. The 2026-12-13 Kagi reply is a reference only; [kagi-search-brief.md](kagi-search-brief.md) is the prompt that produced it, not a spec.

**Gate:** per-observer packed-byte and visible-set histograms exist, and the M6.5 send cliff has been read, before any boss bytes are packed. The boss demo must not drop the local score of 3500. The 2026-12-13 laptop cliff met this gate. Boss bytes still wait on the Dec 17 ADR.

## Accepted

| # | Decision |
|---|---|
| P2-1 | Through Dec 16: histograms and Linux send-path evidence only. Dec 17–23: thin boss demo. Dec 24: feature freeze. |
| P2-2 | One boss entity. Its position **is** the hotspot. A new identity on each 1,200-tick jump. No other NPCs until a score is locked. |
| P2-3 | Fiction order, in [`../ChristmasGame/GameIdeas.md`](../ChristmasGame/GameIdeas.md): Goblin King, Arakokra, Medusa, one interim, Santa/Krampus as a phase of the last period, not a second entity. |
| P2-4 | Engagement range is **150** (enter radius). Kept-visible out to 155 does not grant a hit. Aimed casts are a direction; the server checks range. At most one cast per 10 ticks (0.5 s). No melee ring. |
| P2-5 | Eight `flags` bits are free for the client. Bots discard them. The bit layout is a Dec 17 ADR, not code before that. |
| P2-6 | Extension ceiling: ≤1 KB/tick extra on the **worst** observer, and only after the histograms. Steady state is a ~20-byte boss frame for observers within 150, plus rare personal events. Not 1 KB every tick. |
| P2-7 | Per-tick boss state rides the unreliable tail of that tick's snapshot. Sparse personal results stay reliable, and only to the attacker, same as `RESULT`. |
| P2-8 | Spawn stays uniform (Q7). Towns are later scenery. |
| P2-9 | An official benchmark is a human step once the histograms exist. It is not a rewrite of `install.sh`. |
| P2-10 | Client stays the canvas in `web/` (ADR-002). |

M7 packaging is already done: `install.sh`, `build.sh`, `run.sh`, `README.md`. Clean Ubuntu container, SDK 11.0.101, `build.sh` in 93 s. Do not spend Dec 13–15 rewriting those scripts.

## Rejected from the Kagi backlog

| Claim | Why it is not the plan |
|---|---|
| Rewrite `install.sh` / `build.sh` / `run.sh` / `README` first | They exist and the container rehearsal passed |
| Exactly one `DATA` datagram per tick | `nseg` counts every datagram in the finished snapshot. Many datagrams per tick are already required (`LEAVE` splits, `STATE` segments). The rule is: nothing between ticks, and the first datagram a client sees freezes `nseg` |
| Extensions are unreliable by default | PROTOCOL lists them on the reliable lane. The lane is our choice (CORE.md). Only the repeating boss frame is unreliable |
| 3500 bots use ~2,220 bytes/tick and 22% of the cap, so the game is free | 22,197 bytes/player/s is the **mean**, about **1,110 bytes/tick**. It is not the hotspot observer. §6 still models a center swarmer at tens of KB/s |
| The 4000 failure is a map problem | M6.5: interest p99 ~13 ms, send p99 ~236 ms, mailbox p99 55 ms. Map redesign is not this window |
| WebGL instanced client | Conflicts with ADR-002. No Node toolchain on the scoring box |
| `GCHeapCount` or dropping reliable bytes now | No measurement yet that the tick thread is losing to GC, or that the reliable lane is full. M6.3 already fixed the oversized `LEAVE` abort |
| Layers as a crowd split | Visibility is x/y only. Two players on the same point see each other |
| Scattered NPCs, camps, or a melee ring | Fan-out is per observer in range. One hotspot boss is the whole NPC budget |
| Leaderboard-only, no demo | This phase still ships the thin boss after the measurements, without regressing 3500 |

Kept from that review, and already checked against the referee: bots discard `STATE` / `TICK_END` flags; wanderers use 32 waypoints the bot places on non-blocked cells, not points we author.

## Tasks

### Dec 13–16 — measure, no game bytes

- [x] Per-observer packed bytes: p50 / p95 / p99 / max, and the tick of the max
- [x] Visible-set size: p99 / max, split hotspot vs not, and near vs far
- [x] Worst-observer datagrams and `STATE` records per tick. `state_max` and `dgram_max` are on the tick line with `nseg_max`, `slot_replace`, and `send_ms`
- [x] Linux tick-thread evidence: `late_ms` against interest and pack. The clock is the tick thread. No `GCHeapCount` change in this window
- [x] Read [egress-timeline-findings.md](egress-timeline-findings.md), [../PerformancePlan.md](../PerformancePlan.md) (active) / [PerformancePlan-v1.md](PerformancePlan-v1.md) (interest/pack history), and the M6.5 ramp before any send-path code

Powersave governor, seed 42, `Features__LogTickTelemetry=true`, cliff `--start 8000 --step 500 --step-secs 60 --window 45 --half 500 --max 10000`. Log: `tmp/perf/laptop-ci/fantasy-pilotmike-hist-server.txt`. Percentiles are bucket ceilings. Maxes are exact. Figures are the median of the one-second lines while `late_ms` p99 was 0.

Settled 9,000 (pairs about 8.40e6, step p95 26 ms, interest p99 16, pack p99 9, mailbox p99 12, send p99 14, `slot_replace` 0):

- Bytes p50 / p95 / p99 = 2,048 / 32,768 / 65,536. Exact max 45,001 at tick 3,320, stripe 1. That observer is inside the hotspot. Cold max 42,379.
- Visible p99 4,096. Exact max 3,169 at tick 3,002, stripe 1. Hot max 3,169. Cold max 3,034.
- Near (≤50) p99 512, exact max 501. Far (the rest of the kept set) p99 4,096, exact max 2,696. Hot near and hot far match those maxes.
- `state_max` 3,169, the whole visible set. `dgram_max` 34. The 255 cap is not binding.

Settled 9,500 (pairs about 9.03e6, step p95 28, interest p99 16, pack p99 9, mailbox p99 12, send p99 14, `slot_replace` 0):

- Same byte bucket ceilings. The per-second exact max sits near 43,739. The window max is 58,711 at tick 4,581, stripe 1, and it is a hotspot observer. Cold max 48,227.
- Visible exact max 3,285 at tick 4,458, stripe 1. Near max 490. Far max 2,853. Hot far matches that far max.
- `state_max` 3,285. `dgram_max` median 33, peak 45.

`ClockLoop` is the tick thread. Settled steps have late 0 while step stays under 30 ms. At 10,000, interest p99 is about 42 and pack about 16, step p95 about 56, and late p99 climbs past 1,300 (peak about 1,409). The step overruns its own deadline. Mailbox p99 stays about 20 ms. M6.5, already in `Plan.md`, was a different cliff: at 4,000, mailbox p99 55 ms and send p99 236 ms while interest p99 stayed about 13 ms. No `GCHeapCount` change.

The bot on this ramp passed 9,500 and failed 10,000 (tick p95/p99 1,402/1,444, visibility 100%). That is the measurement pass, not a new score. The later interest fan-out scored 11,000 on the full ramp. See `PerformancePlan.md` (active) and `PerformancePlan-v1.md` (historical scores).

### Dec 16 — official number, if the scripts stay green

- [ ] Request a benchmark run. That number replaces the §6 model for the game budget
- [ ] Pin an SDK tarball only if the rehearsal or the official box disagrees with the 93 s container result

### Dec 17–18 — paper, then the smallest boss

- [ ] ADR for `STATE` / `TICK_END` flag bits, and an opcode table `0xA0–0xAF` (cast, boss frame, personal event). No chat
- [ ] Boss position is the hotspot position. Period index selects the arc entry. Spawn and despawn on the period boundary inside `World.Step`
- [ ] Boss frame on the unreliable tail, only for observers within 150. Target ≤25 bytes/observer/tick. Same code path for bots

### Dec 19–23 — thin loop on the existing canvas

- [ ] One aimed cast, server-validated. Reliable outcome only to the attacker
- [ ] Core `USE` stays the loot roll. Its balance is still the sum of USE rewards only
- [ ] Canvas: draw the boss and a cast / HP-band HUD from that one frame. No WebGL
- [ ] Combat is a scalar phase on the boss plus the attacker's cooldown. Not an event queue, and not an NPC fan-out

### Dec 24–26

- [ ] Feature freeze on Dec 24
- [ ] Dec 25–26: conformance, a local ramp at the last known good count, and PR updates only

## Not in this phase

Scattered NPCs, melee clustering, layer-based density, WebGL, GC heap retuning, reliable-lane drops, map redesign, town spawns, demo cheats.
