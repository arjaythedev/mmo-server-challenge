# Ghost Town

A multiplayer ghost-hunting MMO server and browser client written in [Valk](https://valk-lang.dev) for the [MMO Server Challenge](https://github.com/arjaythedev/mmo-server-challenge).

## Gameplay

Start in the safe Southern frontier hunting easy ghosts, bank ectoplasm in Safe Zones, buy gear upgrades anywhere with `B`, and push North into tougher zones, rotating Hell-Rifts, underground Catacombs, and a shared World Boss that rewards a Crown.

## Controls

| Key | Action |
|---|---|
| `WASD` / Arrows | Move & dodge |
| `Left Click` | Aim Proton Beam / attack Boss |
| `Space` | Drop Electro-Trap |
| `E` | Open nearby Haunted Chest |
| `B` | Open Upgrades |
| `F` | Ecto-Radar (ping nearest chest) |
| `Q` | Enter/exit Catacomb on a Crypt Gate |
| `Enter` | Proximity chat |

## Server Architecture

- Written in [Valk](https://valk-lang.dev) (`0.12.0`) and compiled to a static native binary (`--release --cpu native`).
- Shared-nothing multi-worker engine across all 16 UDP ports (`PORT..PORT+15`): each worker owns its sockets, sessions, players, and simulation loop end-to-end with direct `recvmmsg` / `sendmmsg`, a cache-resident 64 KB flat transmit slab, and 1,395-byte Linux UDP GSO trains.
- Stateless history-based area-of-interest visibility over a 32-unit spatial grid with O(1) interior cell runs and 8-wide vectorized boundary filters, eliminating per-viewer visibility sets.
- Terrain map with 16 axis-aligned Spectral Convergence hotspot sites alongside the locked Northern Cursed Catacombs.

## Cheating Prevention

- **Server-authoritative gameplay:** Movement, terrain/layer locks, capture timers, cooldowns, monster/boss attacks, knockout state, and all economy payouts are enforced on the server — clients cannot spoof captures, bypass region/gear requirements, or grant themselves currency.
- **Tamper-proof progression:** Saved player accounts use server-generated 256-bit secret tokens (stored SHA-256 hashed on disk), so editing browser storage cannot modify stats, upgrades, or balance.

## Build & Run

```bash
./install.sh
./build.sh
HOTSPOT_SEED=42 PORT=7000 ./run.sh
```
