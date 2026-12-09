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

- Written in [Valk](https://valk-lang.dev) (`0.10.9`) and compiled to a static native binary.
- Multi-threaded UDP fan-out across all 16 ports (`PORT..PORT+15`) using batched socket I/O (`recvmmsg` / `sendmmsg`) and Linux UDP GSO.
- Spatial grid indexing and staggered near/far area-of-interest updates over shared read-only world snapshots, allowing worker threads to pack and send updates in parallel without contention.

## Cheating Prevention

- **Server-authoritative gameplay:** Movement, terrain/layer locks, capture timers, cooldowns, monster/boss attacks, knockout state, and all economy payouts are enforced on the server — clients cannot spoof captures, bypass region/gear requirements, or grant themselves currency.
- **Tamper-proof progression:** Saved player accounts use server-generated 256-bit secret tokens (stored SHA-256 hashed on disk), so editing browser storage cannot modify stats, upgrades, or balance.

## Build & Run

```bash
./install.sh
./build.sh
HOTSPOT_SEED=42 PORT=7000 ./run.sh
```
