# DOORBUSTER

**Black Friday Warehouse Heist & Reverse Turing Test MMO** built on the frozen v1 core contract of `mmo-server-challenge`.

## Game Overview

Welcome to **DOORBUSTER MEGA-MART**, a 10,000 × 10,000 Black Friday liquidation warehouse packed with shoppers chasing the 60-second **Flash Sale** (the core hotspot) and spamming **Grab Deal (`USE`)** for drops from `data/core.json` (from `$1` Discount Socks up to the `0.1%` `$10,000` **MYTHIC GPU**).

Every player—human or bot—runs through the exact same core code path:
- **Cart Glow (`STATE.flags` bits 0–2)**: Whenever any shopper rolls `USE`, their unbanked haul tier lights up directly in the core `u8 flags` byte (Epic purple, Legendary gold halo, Mythic rainbow beacon). Zero extra broadcast frames.
- **Snatch (`0xA1`)**: Walk within `35u` of any glowing cart and press `E` (or Left-Click) to siphon 50% of their unbanked haul. Doing so tags you with **Contraband** (`STATE.flags` bit 3) until you launder it at a green **Checkout Plaza**.
- **Security Whistle / Reverse Turing Test (`0xA2`)**: Spot someone acting suspiciously in the crowd and press `Q` (or Right-Click) within `120u`. Busting a thief carrying Contraband confiscates their entire stolen stash plus a `$50` bounty; blowing the whistle on an innocent shopper costs a `$25` false-alarm fine.
- **Checkout (`0xA3`)**: Stand inside any of the 16 green Checkout Plazas (`85u` radius) and press `C` to safely bank your unbanked cart & launder stolen loot into spendable `cash` (kept strictly separate from core `USE` running balance).
- **4 Warehouse Terrain Layers (`0xA4` + core `LAYER 0x04`, `free 3`, `hotspot 2`, `0.00%` blocked)**:
  - **Layer 0 (Free)**: Wide-open Main Sales Floor (`67.7%` of the 10,000 × 10,000 warehouse) connecting 16 open Checkout Plazas and 9 circular **Grand Flash Sale Atriums** (`375u` radius).
  - **Layer 1 (Free)**: *Flash Sale Atrium Cores* (`3`, `125u` radius) placed on a `3 × 3` grid spaced exactly `3,000u` apart — Flash Sales rotate cleanly between Atriums with zero dead-ends.
  - **Layer 2 ($250 Badge)**: *Perimeter Catwalk* rings (`D`) wrapping every VIP Roof Pavilion edge.
  - **Layer 3 ($1,000 Badge)**: 12 *VIP Roof Pavilions* (`8`) sitting cleanly between adjacent Atriums, accessible via their perimeter elevator rings (`D`).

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

1. **O(N) Dirty-Cell Counting Sort + Per-Cell Occupied AABBs (`src/grid.rs`)**:
   - Clears only previously occupied cells, computes tight occupied bounding boxes `(x0..x1, y0..y1)` per 25×25 cell, links fresh spawns (`< 4` ticks) into an intrusive per-cell list, and packs contiguous 13-byte `STATE` records into `recs_bytes`.
   - 22.4 KB L1-resident `row_mask` bitmask skips empty cells in ~1 CPU cycle via `trailing_zeros()`.
2. **Zero-Set 5-Tick Temporal Coherence AOI (`src/game.rs`, `src/grid.rs`)**:
   - Eliminates per-viewer `visible` hash sets (~64 MB L3 thrash) completely by storing a compact 5-tick global position history ring (`PositionHistory`, ~1.2 MB) and retired-session spatial index.
   - On 1 of 4 ticks (`survey`), any cell whose occupied AABB fits inside `150.0u` now and `149 - 5*age` at `survey_tick` is mathematically proven previously visible: zero hash lookups, zero per-player distance checks, single contiguous `Span` push. Exact `150.0u` exit cuts ~6.4% far bandwidth cleanly.
   - On 3 of 4 ticks (`nearby`), viewers scan only the `50u` (`5×5`) ring using occupied AABBs; only players born after `survey_tick` need `S_INFO` checks.
3. **Morton 2D Z-Order Spatial Viewer Traversal + Direct-into-Slab Span Packing (`src/game.rs`, `src/udp.rs`)**:
   - Workers sort each socket's viewers by 2D Morton Z-order (`morton2d(cx, cy)`) so adjacent 2D neighborhoods stay hot in L1/L2 cache across consecutive viewers.
   - `DirectPacker::pack_spans` copies coalesced `grid.recs_bytes` spans directly into pre-allocated 1 MiB per-port `TxBlock` slabs (one single `memcpy`, zero intermediate buffers or per-viewer allocations).
4. **Decoupled Async Paced `sendmmsg` + `UDP_SEGMENT` GSO Sender Pool (`src/udp.rs`, `setup.sh`)**:
   - Dedicated per-port `SenderGroup` threads own bounded 4-block rings across the 16 UDP ports (strictly one writer per socket = zero `sk_lock` contention, zero cross-port head-of-line blocking).
   - Incremental 128-client block flushes pipeline kernel `sendmmsg` (`BATCH = 32`, single contiguous `iovec`, `UDP_SEGMENT` GSO up to 44 segments with automatic fallback) smoothly across the full 50 ms tick window, eliminating ENA microbursts.
5. **Custom Spin-Then-Park Pinned `Pool`, 2 Multiplexed RX Threads & Zero-Alloc `UdpTxState` (`src/pool.rs`, `src/udp.rs`)**:
   - Low-jitter spin-then-park `Pool` pinned 1-to-1 to CPUs on Linux (`sched_setaffinity`) + 2 multiplexed `mio`/`epoll` RX threads (`recvmmsg` + `MSG_TRUNC` guard) feeding atomic `peer_ack`/`recv_next` and a compacting `UdpTxState` reliable queue (`RESEND_TICKS = 6`, `REL_BUDGET = 24 KB`).
   - Uniform Layer-0 spawns across the full 10,000 × 10,000 warehouse with zero per-tick extension broadcasts during bot benchmarks (identical code path for bots and humans).
