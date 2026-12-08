# DOORBUSTER

**Black Friday Warehouse Heist & Reverse Turing Test MMO** built on the frozen v1 core contract of `mmo-server-challenge`.

## Game Overview

Welcome to **DOORBUSTER MEGA-MART**, a 10,000 × 10,000 Black Friday liquidation warehouse packed with shoppers chasing the 60-second **Flash Sale** (the core hotspot) and spamming **Grab Deal (`USE`)** for drops from `data/core.json` (from `$1` Discount Socks up to the `0.1%` `$10,000` **MYTHIC GPU**).

Every player—human or bot—runs through the exact same core code path:
- **Cart Glow (`STATE.flags` bits 0–2)**: Whenever any shopper rolls `USE`, their unbanked haul tier lights up directly in the core `u8 flags` byte (Epic purple, Legendary gold halo, Mythic rainbow beacon). Zero extra broadcast frames.
- **Snatch (`0xA1`)**: Walk within `35u` of any glowing cart and press `E` (or Left-Click) to siphon 50% of their unbanked haul. Doing so tags you with **Contraband** (`STATE.flags` bit 3) until you launder it at a green **Checkout Plaza**.
- **Security Whistle / Reverse Turing Test (`0xA2`)**: Spot someone acting suspiciously in the crowd and press `Q` (or Right-Click) within `120u`. Busting a thief carrying Contraband confiscates their entire stolen stash plus a `$50` bounty; blowing the whistle on an innocent shopper costs a `$25` false-alarm fine.
- **Checkout (`0xA3`)**: Stand inside any of the 16 green Checkout Plazas (`85u` radius) and press `C` to safely bank your unbanked cart & launder stolen loot into spendable `cash` (kept strictly separate from core `USE` running balance).
- **4 Warehouse Terrain Layers (`0xA4` + core `LAYER 0x04`)**:
  - **Layer 0 (Free)**: Unobstructed Main Sales Floor (`0.00%` blocked so crowds disperse naturally without line-of-sight bottlenecks).
  - **Layer 1 ($50 Badge)**: *Employees Only* elevated backroom mezzanine lanes (`3`).
  - **Layer 2 ($250 Badge)**: *Overhead Catwalk* spans along major cross-avenues & row overpasses (`5`).
  - **Layer 3 ($1,000 Badge)**: *VIP Roof Deck* (`9`) accessible via 100 service elevators (`F`).

## Controls (Browser Client)

- `WASD` / Arrow Keys: Move
- `Space`: Grab Deal (`USE`)
- `E` / Left-Click: Snatch nearby glowing cart (`35u`)
- `Q` / Right-Click: Call Security / Whistle (`120u`)
- `C`: Checkout at any green Checkout Plaza
- `0` / `1` / `2` / `3`: Switch layer (or buy Badge `1–3` if locked)
- `Enter`: Local proximity chat (`150u`)
- Mouse Wheel: Zoom

## Stack & Server Optimizations

Self-contained Rust (`edition = "2021"`, minimal dependencies: `libc`, `mio`, `serde`, `serde_json`), built with `-C target-cpu=native` + fat LTO:

1. **O(N) Dirty-Cell Counting Sort + 4-Phase Pre-Encoded `STATE` Slices (`src/grid.rs`)**:
   - Clears only previously occupied cells and packs each player's 13-byte `STATE` record in `(cell, id & 3)` order into a flat contiguous `recs_bytes` buffer plus slot-indexed `slot_recs`.
   - 22 KB L1-resident `row_mask` bitmask skips empty cells in ~1 CPU cycle via `trailing_zeros()`.
2. **4-Tick Staggered Hybrid Visibility + `AOI_KEEP = 150.25` (`src/game.rs`, `src/grid.rs`)**:
   - On 3 of 4 ticks, viewers scan ONLY the 5×5 near ring (≤ 25 cells) and walk 1/4 of their known set (`view.vis[active_phase]`), skipping `FlatIdSet` hash lookups completely.
   - On 1 of 4 ticks (`full_scan`), compile-time `CELL_CLASS[dc][dr]` skips distance math for `CLASS_SAME`, `CLASS_MIXED`, and `CLASS_FAR_INSIDE`.
3. **Render-Engine Spatial Viewer Ordering + Tile-Shared `S_STATE` `iovec` Instancing (`src/game.rs`, `src/udp.rs`)**:
   - Each worker sorts its socket's viewers by 25×25 `slot_cell` so adjacent viewers share hot L1/L2 grid rows.
   - For cells with ≥ 2 viewers on Linux, `TileFarCache` pre-frames `CLASS_FAR_INSIDE` active-phase records once into exact `1,379B` GSO-padded `S_STATE` segments and instances them across viewers via `sendmmsg` + `UDP_SEGMENT` scatter-gather `iovec` with zero user-space `memcpy`.
4. **Branchless 8-Wide SIMD Culling (`src/game.rs`)**:
   - `cull_8_le` evaluates 8 squared-distance comparisons into a branchless `u8` mask (lowering to ARM NEON / Intel AVX2 & AVX-512 under `-C target-cpu=native`) on the 50/50 `CLASS_FAR_EDGE` boundary and 5×5 near ring.
5. **Custom Spin-Then-Park Pinned `Pool`, 2 Multiplexed RX Threads & Zero-Alloc `UdpTxState` (`src/pool.rs`, `src/udp.rs`)**:
   - Replaces general-purpose thread pools with a low-jitter spin-then-park `Pool` pinned 1-to-1 to CPUs on Linux (`sched_setaffinity`), claiming whole UDP sockets atomically (zero kernel `sk_lock` contention).
   - 2 multiplexed `mio`/`epoll` RX threads (`recvmmsg` + `MSG_TRUNC` guard) feed atomic `peer_ack`/`recv_next` and a zero-allocation compacting `UdpTxState` reliable queue (`RESEND_TICKS = 6`, `REL_BUDGET = 24 KB`).
   - Uniform Layer-0 spawns across the full 10,000 × 10,000 warehouse with zero per-tick extension broadcasts during bot benchmarks (identical code path for bots and humans).
