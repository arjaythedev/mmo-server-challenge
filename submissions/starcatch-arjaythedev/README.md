# Starcatch

> **Dry run entry** used to test the challenge's submission flow. Not a real competitor.

A small sky-catching MMO. Stars fall all over a 10,000 x 10,000 night sky. Fly around, catch them with your net, and chase the **meteor shower** (the core hotspot) as it jumps across the sky every minute.

## How to play

- **WASD / arrow keys** to fly (or drag on touch screens)
- **Space** (or tap) to catch a star: this is the core `USE`, once a second. Rarity follows `data/core.json` (common ... mythic) and adds stardust (your core balance).
- Catches **inside the meteor shower** also give **star shards** (+1, more for epic and up). The top shard collectors show on the leaderboard.
- **Enter** to chat with everyone within 150 units, **1-4** to emote (shown over your head).
- Legendary and mythic catches are announced to the whole sky.

## Stack

- Server: plain **Node.js 22** (`server.js`), no npm dependencies. Installed by `install.sh` from the official nodejs.org tarball (pinned v22.12.0).
- Client: a single `web/index.html` with canvas rendering, speaking the frame stream over the bridge's `/ws` WebSocket.

## Extension messages (0xA0-0xFF)

| Dir | Op | Name | Payload |
|---|---|---|---|
| C->S | 0xA0 | CHAT | `str text` (1-120 bytes, 1 per 2 s) |
| C->S | 0xA1 | EMOTE | `u8 emote` (1-7) |
| S->C | 0xA0 | CHAT | `u32 fromId, str text` (to everyone within 150 units) |
| S->C | 0xA1 | SHARDS | `u32 shards` (only to you) |
| S->C | 0xA2 | BOARD | `u8 n, n x (u32 id, u32 shards, str name)` (everyone, every 5 s) |
| S->C | 0xA3 | CATCH | `u32 id, str name, u8 outcome` (global, legendary and mythic only) |

`flags` byte: bits 0-2 emote, bit 7 = inside the meteor shower.

## Server optimizations

- One thread, one tick loop scheduled against a monotonic clock (no setInterval drift).
- 50-unit uniform grid rebuilt every tick; each player queries radius 50 every tick and radius 150 only on its own far tick (`id & 3`), so far-view work and bytes are spread evenly over 4 ticks.
- INFO/LEAVE tracked with a per-player `known` set; LEAVE only checked on the far tick.
- Per-player tick packed into as few <= 1,400-byte datagrams as possible (reliable messages, then STATE, then TICK_END), reliable resends after 5 ticks.
- Random spawns across the whole map so the crowd only forms where players choose to go.

## Running locally

```bash
./install.sh   # as root, once
./build.sh
PORT=7300 HOTSPOT_SEED=42 ./run.sh
```
