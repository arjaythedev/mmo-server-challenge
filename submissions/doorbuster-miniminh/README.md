# DOORBUSTER — Slither × APEX LEVIATHAN Raid Boss MMO

High-density **Slither.io × 3-Phase Raid Boss Arena MMO** built on the frozen v1 core contract (`docs/CORE.md`, `docs/PROTOCOL.md`) of `mmo-server-challenge`.

![DOORBUSTER Live APEX LEVIATHAN Boss Raid](docs/preview_boss.webp)

<details>
<summary>Title Screen & 12-Skin Selector Preview</summary>

![DOORBUSTER Title Screen](docs/preview_title.webp)

</details>

## Game Overview

Drop into a **10,000 × 10,000** Grand Concourse arena swarming with rival snakes racing toward the 60-second **Frenzy Pit** (core hotspot) where the **APEX LEVIATHAN** — a 32-segment, 3-phase co-op/PvP Raid Boss — patrols and escalates through enraged lunge, venom fan, and hazard-ring phases:

- **100% Bot-Identical Code Path (`No special-casing bots`)**: Every player — bot or browser client — spawns identically, runs through the exact same spatial-grid simulation (`step_arena`, `step_boss`, loot orbs, leaderboard), and receives the exact same unreliable `S_VORTEX_STATE` (`0xA4`) and staggered `S_LEADERBOARD` (`0xA6`) / `S_PA` (`0xA5`) snapshots from `fanout()`. No auto-subscribe on `WELCOME`; `S_PROFILE` (`0xA1`) is sent strictly as an action-reply.
- **Cut-Off PvP & Corpse Orbs**: Steer across rival snakes' paths to cut them off and burst their length into glowing server-tracked corpse orbs. Every player's visual tier (`cart_tier`) and boost state ride directly inside the core `S_STATE` `u8 flags` byte.
- **3-Phase APEX LEVIATHAN Raid Boss**:
  - Spit **Venom Strike** (`RMB` / `E` / `Q`) to chip Boss HP.
  - Bait the Boss's telegraphed lunge into your glowing body coil to trigger a **Matador Stun** (`2.6 s` stun, `2×` Venom damage, bonus orb shower).
  - Slay the Boss to scatter mythic loot orbs and awaken a higher-level Leviathan at the next Frenzy Pit.
- **Core `USE` & 4-Layer Grand Concourse Terrain (`free 3`, `hotspot 2`, `0.00%` blocked)**:
  - `USE` rolls `data/core.json` rewards (also scaling snake length & triggering rare `S_PA` jackpot banners) while keeping core `USE` running balance strictly separate from spendable warehouse cash.
  - **Layer 0 (Free)**: Unobstructed Grand Concourse main floor (`0.00%` blocked).
  - **Layer 1 (Free)**: 9 precision `5×5`-cell (`125u × 125u`) **Flash Sale / Frenzy Pit Atrium cores** (`3`) on a `3 × 3` grid spaced exactly `3,000u` apart (`[66, 186, 306]`), aligning jumps cleanly along unobstructed axis-aligned corridors with `100%` chaser arrival.
  - **Layer 2 ($250 Badge)** & **Layer 3 ($1,000 Badge)**: 4 octagonal Courtyard VIP Roof Pavilions (`8`) wrapped by perimeter Catwalk elevator rings (`D`) in the inner courtyards (`[126, 246]^2`).

## Controls (Browser Client — `web/index.html`)

- **Mouse** (or `WASD` / Arrow Keys): 360° smooth steering
- **Hold Left-Click / `Space`**: Boost & orb vacuum
- **Right-Click / `E` / `Q`**: Spit Venom Strike (damage Boss & rivals)
- **`0` / `1` / `2` / `3`**: Switch terrain layer (`LAYER 0x04`)
- **`M`**: Toggle procedural WebAudio SFX
- **Skin Picker** (top-right / title screen): Cycle 12 neon snake skins

## Stack & Server Architecture (`v7.3`)

Self-contained Rust (`edition = "2021"`, minimal deps: `libc`, `serde`, `serde_json`), compiled with `-C target-cpu=native` + fat LTO:

1. **Parallel Dirty-Cell Spatial Grid + Exact `prev4_aabb` (`src/grid.rs`)**:
   - `O(N)` dirty-cell counting sort with parallel scatter across all worker cores, 22.4 KB L1-resident `row_mask` bitmask (`trailing_zeros()`), tight occupied cell AABBs (`CellMeta`, 32 B), intrusive fresh-spawn lists (`< 4` ticks), contiguous grid-order `prev4` coordinates + `moved_bits`, and separate 16 B/cell `prev4_aabb` bounds for exact `tick - 4` culling without bloating `CellMeta`.
2. **Zero-Set 5-Tick Temporal Coherence AOI + Bit-Identical SIMD (`src/game.rs`)**:
   - Eliminates per-viewer `visible` hash sets (~64 MB L3 thrashing) via a compact 5-tick `PositionHistory` ring and retired-session spatial index.
   - `survey()` (1 in 4 ticks, **per-socket balanced `survey_phase`** so every UDP port surveys exactly 25% of its clients each tick) uses exact `prev4_aabb` cell culling plus bit-identical IEEE-754 non-FMA (`mul + add`) SIMD kernels (**AVX-512F** masked tails on Ice Lake, **AVX2** fallback, **NEON** on ARM64) matching scalar tails and `tide-bot` to the exact ULP.
   - `nearby()` (3 in 4 ticks) scans only the `50u` (`5×5`) neighborhood and checks fresh spawns (`join_tick > survey_tick`).
3. **Socket-Level `UDP_SEGMENT` GSO + Single-Lock `TxPipeline` (`src/udp.rs`, `src/game.rs`)**:
   - Packs reliable frames, contiguous `grid.recs_bytes` `S_STATE` spans (single `memcpy` per span), compact relative-`i16` unreliable extension frames, and `S_TICK_END` directly into L2/L3-hot `358.4 KiB` `TxBlock`s (`BLOCK_CLIENTS = 256`, `PIPE_DEPTH = 12`/port).
   - Once `online >= 512`, sticky async `TxPipeline` hands blocks via single-lock `swap_block()` to 8 unpinned sender threads owning disjoint UDP sockets (`0` `sk_lock`), dispatched in **Wave-0 / Wave-1 group-disjoint LPT order** so all 8 sender threads activate immediately.
   - Linux TX uses socket-level `UDP_SEGMENT = 1400` (`MAX_GSO_SEGS = 46`, dynamic per-port `SOCK_GSO` fallback) + pre-wired `LinuxTxScratch` + `sendmmsg(128)`.
   - 2 paced `recvmmsg(512)` RX threads (`KeyedFxHasher`, `O(1)` generation-counter rate-limit resets, 2 ms idle pace) + 4-tick staggered reliable `S_HOTSPOT` (stamped with exact send `ctx.tick` per `docs/PROTOCOL.md`, 0–150 ms) + absolute monotonic 20 Hz clock (`clock_nanosleep(TIMER_ABSTIME)` on Linux, preventing clock-slip jitter).
4. **Pure-`sysctl` Tuning & `R2-Omega` Courtyard Spawns (`setup.sh`, `src/game.rs`)**:
   - `setup.sh` applies pure `sysctl -e -w` socket buffer / backlog / NAPI tuning while preserving AWS ENA's multi-queue `mq` qdisc (no `iptables`, no `ethtool`).
   - Kronecker $R_2$ low-discrepancy spawns distribute players evenly outside a `525u` Euclidean buffer around each Atrium.
