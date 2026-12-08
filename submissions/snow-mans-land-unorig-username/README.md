# Snow Man's Land

*No man's land? Snow man's land.*

A snowy paint war for the MMO Server Challenge. Four teams fight over one big snowfield. Your footsteps and your snowballs paint it your team's colour. The server is Rust over UDP, and the client is a hand-written browser game with no build step.

Status: this is the Phase 1 engine, a working and conformant skeleton. Paced sending and load tuning are still to come (see "Honest state" below).

## How to play

**Teams**
- Team Candy Cane (vermillion)
- The Evergreens (bluish green)
- Team Yellow Snow (amber; you were warned)
- The Frostbites (royal blue)

The client paints colour only. Per-team patterns (stripes, chevrons, dots, rings) are planned, not built.

Pick one on the title screen. Anyone who doesn't pick, including every bot, is put on the team with the fewest players.

**Controls**
- Move: WASD or the arrow keys. Touch controls are planned, not built.
- Aim: the mouse.
- Throw: click or Space. Hold to keep throwing whenever the cooldown allows.

**Painting**
- Every tick, you paint the cell under your feet in your team's colour (the map is 400 x 400 cells of 25 units).
- A snowball splats your colour where it lands. The size is the USE roll: Flurry, Snowball, Packed Snowball, Boulder, Avalanche, and the 1-in-1,000 Snowmageddon, which repaints a 400-unit radius and shakes the screen.
- A throw lands at your aim (up to 120 units), else on the nearest enemy within 60 units, else 60 units away in a random direction.
- Stand still for 5 seconds and you become a snowman. Move to thaw.

**Santa's Supply Drop**
- A zone (the hotspot) that jumps somewhere new every minute. Territory inside it counts 5x.
- The next landing spot is shown early, with a countdown. Pre-paint it.
- When it lands, the team that holds the most paint inside the new zone claims a bonus (2,000 points to start with).

**Rounds**
- A round is 5 minutes (6,000 ticks, 5 drops). The last 200 ticks are the Christmas Truce: scores freeze and paint stops counting, but you can still throw things at people.
- The highest frozen score wins and "holds Snow Man's Land". Then Fresh Snowfall wipes the map.
- Fresh Tracks is your personal stat, the cells you converted to your team this round. The round board ranks the top 10. Frost points (your core USE balance) are never reset.

## Run it locally

You need Docker for the easy path, or Ubuntu 24.04 for the real one.

```
./install.sh          # as root, once: installs the Rust toolchain
./setup.sh            # as root: the sysctl below
./build.sh            # release build of the server
./run.sh              # UDP server on port 7000 (PORT and HOTSPOT_SEED override)
```

Run these from this folder. `dev/ci-replica.sh` needs `dev/build-tools.sh` run first.

To play in a browser:

```
dev/play.sh           # then open http://localhost:8080
```

It starts our server, the challenge's browser bridge and 1,000 bots in one container. Other helpers: `dev/run.sh <cmd>` runs a command in the dev container (for example `dev/run.sh cargo test -p snow-mans-land-server` or `dev/run.sh node --test web/test/`), `dev/ci-replica.sh` mirrors the CI conformance job (about 5 minutes), and `dev/build-tools.sh` builds the challenge's bot tools.

## Stack

- **Server:** Rust, std plus `libc` and the challenge's `crates/common`. UDP with `recvmmsg` and `sendmmsg`, and UDP GSO for batched sends.
- **Client:** plain ES modules and Canvas2D in `web/`, with no build step and no libraries. It talks to the challenge's WebSocket bridge, which forwards every opcode.
- **Tests:** `cargo test` for the server, `node --test` for the client's protocol and prediction code.

## Honest state: what the server does today

- 16 UDP sockets and 8 pinned workers by default (`--workers` changes it). Each worker ingests and sends for its own sockets and sessions.
- Batched receive and send: `recvmmsg`, then `sendmmsg` with GSO segments grouped per client.
- A spatial grid plus phased visibility: near players every tick, far players on a phase by id, with the standard 50 / 150 / 155 view rules.
- Each tick has three phases with barriers: ingest (all workers), apply (worker 0 alone: joins, movement, paint, throws, scores, rounds, the grid), then send (all workers). All player-state writes are single-threaded in the apply phase.
- Phase 1 sends each client as soon as its packet is built. **There are no paced send slots yet.** Pacing, continuous ingest and load tuning are planned for later and are not in this version. No cloud load results exist yet; the only numbers so far are the local CI-replica runs at 200 bots.

## Disclosures

- **Spawn rule.** Players spawn away from the current Supply Drop and from crowds. That is a gameplay rule, allowed by `CORE.md`.
- **The `flags` byte** carries team, throw tier and throw direction. It is game-defined, as `CORE.md` allows. Layout below.
- **Pushes.** Every extension push (0xA0 to 0xA4) goes to every player, on one code path, whether human or bot. In a 200-player local run the extension frames were about 21% of egress (19.5 bytes per player per tick out of about 92). That is high because per-player traffic is small at 200 players. Computed at about 3 KB per player per tick, the roughly 19k-player regime, it is about 0.65%, which is over our own 0.5% target; we may halve PAINT_WINDOW's rate. AIM and TEAM_PICK are player inputs. If a player doesn't send them, the server falls back to nearest-enemy targeting and auto-balance.
- **Pacing.** Not implemented in this version. The plan is a fixed send slot per client within the tick, to spread egress evenly. Today each client is sent as soon as it is built.
- **LEAVE radius.** 155, the standard. Nothing non-standard has shipped.
- **sysctls.** `setup.sh` sets one: `net.core.rmem_max=67108864`, which raises the kernel's receive-buffer cap to 64 MB. The server asks for 16 MiB receive and 1 MiB send per socket.
- **Reuse.** `crates/common` is copied from the challenge repo under its MIT notice (see `LICENSE` in this folder; copyright Arjay McCandless). The server in `crates/server` is new code.

## Wire format for the game

### The `flags` byte (STATE records and TICK_END)

| Bits | Meaning |
|---|---|
| 0-1 | team (0-3) |
| 2-4 | throw tier: 0 for none, 1-6 for USE outcome index + 1. Set on the landing tick and held for 4 ticks. Clients react to the rising edge. |
| 5-7 | throw direction octant (0-7), valid while the tier is non-zero |

The octant is the throw direction rounded to the nearest 45 degrees: 0 is +x, 2 is +y, 4 is -x, 6 is -y (y grows downward, as in the world). Flags never trigger an extra record outside a player's phase.

### Extension frames, server to client (reliable lane)

| Op | Name | Payload | Cadence |
|---|---|---|---|
| 0xA0 | GAME_HELLO | `u8 version, u64 hotspot_seed, u32 round_len, u32 round_offset, u32 claim_bonus, u8 teams, u8 your_team` | Once after WELCOME, and again after a TEAM_PICK |
| 0xA1 | SCORES | `u32 tick, 4 x u32 team score, 4 x u32 team players, u32 your_fresh_tracks, u16 your_rank, u8 n_events`, then n x (`u32 id, u8 kind, u8 team, u16 x, u16 y`), n at most 3 | Every 40 ticks per player, phased by id |
| 0xA2 | PAINT_WINDOW | `u32 tick, u16 cx, u16 cy, u8 w, u8 h`, then 3-bit cells (32 x 24 = 288 B) | Every 20 ticks per player, phased by id |
| 0xA3 | MINIMAP | `u32 tick`, then 50 x 50 regions, 3 bits each (938 B) | Every 400 ticks per player, phased by id |
| 0xA4 | ROUND_BOARD | `u32 round, u8 n`, then n x (`str name, u8 team, u32 fresh_tracks`), n at most 10 | Every 200 ticks per player, phased by id |

### Client to server (human inputs; bots never send them)

| Op | Name | Payload | Effect |
|---|---|---|---|
| 0xB2 | AIM | `i16 dx, i16 dy` | Aim offset for the next throw, sent in the same message as USE. The server uses it only if the USE arrives within 20 ticks of the AIM |
| 0xB3 | TEAM_PICK | `u8 team` | Accepted within 100 ticks of WELCOME, ignored after |

Unknown or malformed extension frames from a client are ignored. There is no ROUND_END frame: the winner is the highest team score in the last SCORES before the wipe.

### Conventions

- **3-bit packing** (PAINT_WINDOW and MINIMAP): values in row-major order, x fastest, as one little-endian bit stream. Value i sits in stream bits 3i to 3i+2, low bit first, where stream bit b is bit (b % 8) of byte b / 8. The last byte's spare high bits are 0. A value is the stored paint value: 0 is fresh snow, 1 to 4 is team + 1.
- **PAINT_WINDOW origin:** `cx, cy` is the window's top-left paint cell (0 to 399). The window is 32 x 24 cells with your cell at column 16, row 12, clamped to stay on the map (`cx` at most 368, `cy` at most 376).
- **MINIMAP regions:** region (rx, ry) covers paint cells x 8rx to 8rx+7 and y 8ry to 8ry+7. Its value is the most common stored value among those 64 cells, ties going to the lowest value.
- **Octant:** as above, 0 is +x, 2 is +y, 4 is -x, 6 is -y. See `crates/server/src/game/throws.rs`.
- **SCORES events:** kind is the USE outcome + 1 for big throws (5 Avalanche, 6 Snowmageddon), or 7 for a Supply Drop claim. A tied or all-snow zone gives no claim and no event. The claim comes first, then the newest big throws, at most 3 in all. For a claim, `id` is the hotspot period (tick / 1200), and x, y is the zone centre.
- **SCORES your_rank:** competition rank of your Fresh Tracks (1, 2, 2, 4), refreshed every 40 ticks.
- Full details are in the module doc of `crates/server/src/ext.rs`.

## Credits

`crates/common`, the `data/` files and `install.sh` are from the MMO Server Challenge repo by Arjay McCandless, used under the MIT License. `install.sh` is the reference installer with a pinned toolchain. See `LICENSE` in this folder. Everything else here is new code written for this entry.
