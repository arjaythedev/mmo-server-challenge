# Openwater V5.3 — 16-Site Archipelago Reef Fishing MMO

A 100% bot-identical, action-reply fishing MMO on the frozen v1 core
contract (`data/core.json` is byte-identical to the upstream contract):
humans and load-generator bots take exactly the same code path,
extension traffic is answered only to the initiating player, and the
server's job is to move and show thousands of nearby players to each
other at 20 Hz without missing a visibility check.

## Playable game

- **16 Reef Atolls** on a **4x4 3,000-unit lattice** across the
  10,000×10,000 ocean. Every cell is `free 3 / hotspot 2` (100% open
  layer 0, atolls on layers 0+1); the seeded core hotspot makes
  **axis-aligned 3,000u jumps** between atoll pads across **256 hotspot
  cells**, packing the crowd into dense discs instead of a clipped shore
  strip.
- **Controls:** `WASD` sail · `Click / Space` cast bobber, hook and
  fight · `T` haul crab trap (core `USE`, 20-tick cooldown) · `E`
  anchor on layer 1 inside a Reef Atoll (auto-sells your cooler) ·
  `Enter` chat.
- **Reef Markets** within 140u of an atoll centre sell tackle boxes and
  boats: Skiff → Bay Cruiser → Offshore Contender unlock the fishing
  layers and zones (Reef Shallows / Mid-Sea Channels / Abyssal Deep).
- **Browser client:** renders the 16 reefs, minimap, hotspot compass,
  nearby boats and bobbers, fish fights, shop and chat in plain modular
  JS/CSS — **zero CDN dependencies**.

## Engine highlights (V5.3)

- **Single-pass adaptive Row-Chord AOI** (`TIDE_AOI=chord`, rollback
  `TIDE_AOI=cells`): `3.125u` fine buckets on crowded rows
  (`>=200`/row) and `100u` loose buckets on quiet rows, grid-order
  `Grid.info_rows` with `+8`-ahead prefetch, metadata-free fallbacks,
  and `PAD=16` / `REC_SLACK=5` padded tails.
- **Branchless AVX2 `put8` & flat edge gather** (`TIDE_SIMD=avx2`,
  rollback `scalar`): compile-time `BITS` LUT, non-FMA
  `only_avx2`/`both_avx2` kernels, flat `edge_k` sliver records with
  shared raw-pointer 16-byte `gather`, `prev4 = +INF` sentinel, and
  4-ahead viewer software prefetch.
- **Whole-105-record zero-copy STATE TX** (`TIDE_TX_ZEROCOPY=1`,
  rollback `0`; `TIDE_TX_IOVEC=1`, rollback `0`) + single contiguous
  flat buffer remainder, `FLUSH_MSGS=64` / `FLUSH_BUF=256 KiB`,
  `STATE_SEG=1395` / 46-segment UDP GSO, and greedy `rel_reserve`
  reliable-starvation guard.
- **Direct-to-`RelArena` reliable framing**
  (`frame`/`frame_mut`/`infos`/`frames`/`close`/`begin_tick`) with
  `WELCOME`-first pre-routing and lock-free per-client delivery.
- **256 cached round-robin steady chunks** (`TIDE_CHUNKS=256`, clamp
  `1..=512`, rollback `32` or `TIDE_SPLIT=lpt`), unpaced single-pass
  `exec_steady_chunk`, skipped redundant `flush_workers` barrier in
  steady-inline mode, `layer_all_open` fast movement path, and
  `TIDE_PACE_MS=0` default.
- **Crowd-aware rotated Halton spawns** (`600u` clearance, `250u`
  corridor exclusion, up to 8 legal candidates scored by `±12`-cell live
  grid; `TIDE_SPAWN=uniform|beach` rollback).
- **1-pass 250 ms RX sweep** + paced 2-thread `recvmmsg` over 16 UDP
  ports (`TIDE_RX_PACE_MS=2`, `TIDE_RX_BATCH=256`).
- **`sys_tune`** (THP disable + physical-core-first SMT-spread Rayon
  pinning, `TIDE_PIN=1` default; `TIDE_PIN=0` / `TIDE_THP_OFF=0`
  rollback), **`sys_log`** (Linux `/proc` telemetry every 5 s,
  `TIDE_SYS_LOG=0` rollback), `panic = "abort"` in submission
  `Cargo.toml`.
- **`setup.sh` is sysctl-only** (verbose output for AWS `setup.log`:
  `128 MiB` socket buffers, `netdev_max_backlog=250000`,
  `netdev_budget=600`, `netdev_budget_usecs=8000`, `dev_weight=128`,
  `dev_weight_tx_bias=2`, `netdev_tstamp_prequeue=0`, `udp_mem`);
  **`build.sh`** builds with `-C target-cpu=native` plus a safe
  checksum-keyed PGO fallback and `--locked`.

## Fair play & compliance

- Frozen `data/core.json` (byte-identical to upstream), **zero bot
  special-casing**, action-reply extensions only, normal kernel UDP
  networking only, and `DEV_CHEATS` off by default.
- **`TIDE_SKIP_LATE_TICKS=0` is OFF by default and unset in `run.sh`,
  pending upstream `arjaythedev/mmo-server-challenge#21` — default runs
  emit `tick_skip: disabled` and never skip ticks.**

## Coming next

*Openwater: Tides of Titans* — decoupled 60-second Titans, the Tidebook
play-money almanac, and a phone-first UI — documented in the main fork
repo: <https://github.com/Zeusse-Neumbi/mmo-server-challenge>.

## Credits

Arjay (`@arjaythedev`) / Tidepool; PR #18 Subota (`@aresrolls`), PR #20
AGI (`@Lionhearted1`), PR #14 Stormfall (`@WyattAu`); and early v1–v3
peers (PR #8 DOORBUSTER, PR #6 Ghost Town, PR #5 Starfall Meadow, PR #3
Hell Casino).

## Build & run

```bash
./install.sh   # root, once, clean Ubuntu 24.04: toolchain into /usr/local/{rustup,cargo}
./build.sh     # non-root: cargo build --release --locked -p tide-server (-C target-cpu=native)
./setup.sh     # root, optional sysctl-only tuning (128 MiB buffers, backlog, udp_mem)
PORT=7000 HOTSPOT_SEED=42 ./run.sh
```

`run.sh` is foreground `exec` on UDP `PORT..PORT+15` with
`--ports 16 --tx-mode inline --terrain "$PWD/terrain.txt"`. The layout
is fully self-contained: `crates/{common,server,bridge}`, `web/`,
`data/` (`core.json`, `game_data.json`, `terrain.txt` + the maps the
unit tests compile against), and a synced `Cargo.lock` (`--locked`
clean).
