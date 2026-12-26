# AGI is here, bro

**In this town, everybody is a LARPer.** They start as **Garage Prompt Bros** and play-act their way up the corporate ladder, pitching VCs, poaching rival talent, dueling founders in typing races, and trading the `$SCAM` token while the whole server chases the next Demo Day, working towards reaching the ranks of **AGI Overlord**.

Built on the challenge's core protocol, forking the Tidepool reference server (Rust).

## How to play

- **Move:** WASD or the arrow keys. **Chat:** Enter. **HypePad** (your phone: leaderboard, `$SCAM` charts, shop, staff): Tab.
- **Demo Day (core hotspot):** the VC stage moves around the city every minute. Pitch there for a random multiplier on your cash.
- **Pitch:** tap Space to keep talking, steer the needle with A/D to keep it in the green, and fill the LARP Meter for stars, cash and LARP points (LP).
- **Poach:** raid a rival office and bonk workers onto your payroll with the cubicle keys (Q W E / A S D / Z X C). Don't bonk HR: that's a lawsuit.
- **Duel:** invite a nearby founder, both of you confirm the stakes, then race to type the passage. The winner takes both stakes.
- **HQ:** buy furniture and seat your staff; producers and staff earn while you're away, so collect from the HQ tab.
- **Rides:** rent a car (avenues only) or an aircraft. Rides move at walking pace; they are for style and routes, not speed: an aircraft can cross the fly-only blocks. Renting unlocks that terrain layer for you; it never unlocks for anyone else.
- **Emotes and memes:** keys 1-9 and 0.

Rank comes from LP; cash buys furniture, staff, rides and consumables. Most numbers are in `data/ceo.json`. There are no accounts or saves: progress lives in server memory for your session only, and reconnecting starts you fresh. The browser remembers only your name and settings.

**A progression game with idle income.** Your HQ staff and furniture keep earning while you roam (up to 20 minutes before you need to collect), but rank only comes from playing: pitching, poaching and dueling. A full climb from Garage Prompt Bro to AGI Overlord takes about **1-2 hours**. The numbers were tuned with an economy simulator; the first rank-up comes quickly by design, and the climb steepens from there.

| Rank | LP needed |
|---|---|
| Garage Prompt Bro | 0 |
| Seed-Stage Hustler | 100 |
| Buzzword Rizzler | 500 |
| Unicorn Glazer | 1,500 |
| AGI Overlord | 4,500 |

**Tips from the dev**

- **Go to Demo Day.** Pitches, raids and duels started there pay 2-3x the usual rewards.
- **Play where the people are.** Duels need an opponent, and beating a higher-ranked founder pays more LP.
- **Invest in `$SCAM`.** It's one market shared by the whole server, so it gets wilder as more players join. Buy in and hope you don't get rugged.

## Play it locally

Build and start the server from this folder (macOS uses port 7000 for AirPlay, so use 7100):

```bash
./build.sh
PORT=7100 HOTSPOT_SEED=42 ./run.sh
```

Then, from the repo root, build and start the challenge's WebSocket bridge, which serves the browser client:

```bash
cargo build --release -p tide-bridge
TIDE_SERVER=127.0.0.1:7100 ./target/release/tide-bridge --listen 127.0.0.1:8090 --web submissions/agi-is-here-bro-lionhearted1/web --data submissions/agi-is-here-bro-lionhearted1/data
```

Open http://127.0.0.1:8090.

## Stack

- **Server:** Rust (`crates/server`, `crates/common`), a fork of the Tidepool reference server. UDP on ports `PORT..PORT+15`, 20 Hz ticks.
- **Client:** JavaScript and [Phaser](https://phaser.io) 3.90 (committed in `web/lib/` and checked against a pinned SHA-256 in `build.sh`), plus Lightweight Charts for the `$SCAM` charts. No bundler: `web/` is served as is.
- **Scripts:** `install.sh` installs Rust into `/usr/local`; `build.sh` builds the server for the box it runs on (`-C target-cpu=native`); `run.sh` starts it with our tuning; `setup.sh` sets sysctls only.

## Map and layers

`terrain.txt` is a planned city: 25 x 25 cells on a 400 x 400 grid. The header is `free 9` (layers 0 and 3) and `hotspot 8` (layer 3).

| Layer | Meaning | Where | Who |
|---|---|---|---|
| 0 | on foot | everywhere except fly-only blocks | everyone |
| 1 | driving | avenues | players who rented a car |
| 2 | flying | everywhere | players who rented an aircraft |
| 3 | Demo Day stage | the 144 venue cells only (a lattice of small venues) | free, so the bots use it too |

The Demo Day hotspot only lands on layer-3 venue cells, and every venue cell also allows walking. Locked layers are unlocked per player by a rental, which the core rules allow (`docs/CORE.md`, terrain). Bots are new players and stay on the free layers.

## Server optimizations

The per-tick fan-out (who sees whom, building every player's snapshot) dominates the cost, and our profiles show it is bound by memory stalls rather than arithmetic. Most changes cut cache misses and kernel calls:

- **Fan-out v3 (`--fan v3`, used by `run.sh`).** Each tick, one table holds every player's 13-byte record, sorted by 25-unit row and then by x bucket. A viewer's circle cuts each row in one stretch: the middle is copied as one block without testing anyone, and only the ends are tested, 8 players at a time with AVX2. Each row is walked once per survey.
- **Only possible crossings are checked.** Players can only have entered or left the view in a narrow band around where the viewer stood at its last survey, so enter/leave tests cover just that band. Far players (50-150 units) are sent every 4th tick, staggered by id, as the core allows.
- **Steady send order.** The fan-out threads take tasks (socket x chunk) from one fixed list through an atomic counter, so each player is served at about the same moment every tick. Bots measure jitter against their own best moment, so this cuts jitter: on our laptop, median jitter at 13,000 players fell from 17-18 ms to 6-7 ms.
- **Sending straight from the table.** When a datagram's records lie side by side in the table, the kernel reads them from there and only the 30-byte header is copied. Packets are written once, front to back, in a reused buffer per thread, and up to 46 datagrams leave per UDP GSO send.
- **Reliable messages pre-framed.** INFO, LEAVE and chat are stored already framed in a per-client queue that only the fan-out touches, so no locks are needed. Linux tests compare every client's records, INFO, LEAVE and TICK_END with the earlier fan-out, tick by tick.
- **Earlier fan-outs.** The previous history-based fan-out (`--fan history`) and an intermediate version (`--fan v2`) are still available for comparison.
- **Receive side.** 2 receive threads sweep the 16 ports, sleeping 2 ms between sweeps, instead of one thread per port.
- **Lean game traffic.** Game features ride on replies to player actions. The server sends two kinds of message on its own, both through the same code path for bots and humans: a small `$SCAM` ticker (27 bytes per player per second, staggered) to every player, and a ride start, re-sent to nearby players every 40 ticks (2 s) while the ride lasts, so players who walk up later see it.

Flags (`run.sh`): `--fan v3 --rx 2 --simd --gso-segs 46 --batch 16 --rx-pace-ms 2 --split chunks --chunks 16 --prefetch --zsort --tx-lean --build-fast --info-table`. Under `--fan v3`, the receive flags, `--split chunks --chunks 16` and `--gso-segs 46` apply; the others only tune the earlier fan-outs and are kept as tested. v3 always prefetches, picks AVX2 when the CPU has it, and sends in batches of up to 256 KB or 64 clients.

**Official benchmark (original submission): 23,000 players** (5-minute hold, tick p95 30 ms, p99 36 ms, visibility 100%). With fan-out v3, the official ramp reached **28,000 players** (p95 11 ms, p99 18 ms) and the 5-minute hold passed at **27,000** (24 and 26 Dec 2026).

**Measured** on a Ryzen 9 4900H laptop under WSL2, with the server and the bots sharing the machine: with fan-out v3, 13,000 players passed 9 of 10 five-minute holds (tick p99 34-69 ms on the passes; the one fail had p95 50 ms, at the limit), with zero missed ticks and 100% visibility. On the same build and night, `--steady` (the earlier fan-out with the same send order) also passed 2 of 2 (p99 52-83 ms), and v3's mean fan-out time was about 14% lower (28.3-28.4 ms against 32.4-33.8). At 13,500 the one v3 hold was voided because the bots ran out of CPU (tick p95 50 ms there, at the limit).

**Timeline** (public commits on this PR, times in IST):

| When (2026) | Commit | What landed |
|---|---|---|
| 20 Dec, 02:37 | `73ac0fd` | Original submission: interior grid cells copied as whole runs, only edge cells tested, 8 players at a time with AVX2; Z-order inside cells; prefetching; records packed straight into datagrams, 46 datagrams per UDP GSO send; 16 sockets x 16 chunks work split; 2 receive threads. Official benchmark: 23,000. |
| 22 Dec, 00:08 | `225d8f0` | Leaner fan-out flags: `--tx-lean`, `--build-fast`, `--info-table`. Official ramp: 24,500 (that run stopped before its holds). |
| 23 Dec, 03:30 | `3378354` | Fan-out v3: one row-sorted table per tick, the middle of each row copied as one block and only the ends tested with AVX2; enter/leave checked only in the crossing band; steady send order (one fixed socket x chunk task list, taken through an atomic counter); datagrams sent straight from the table; pre-framed reliable messages. Official: 27,000 (24 Dec run). |
| 24 Dec, 02:14 and 23:29 | `65d0353`, `1645bc7` | Game: chat fix, new ranks and pitch lines; phone layout. Official: 27,000 again (26 Dec run). |
| 26 Dec, 14:18 | `5430cca` | Optional tick skip (`--catchup`), off by default. |

**First working version in our development repo** (before each idea reached this PR; times in IST; flags as named in the server today):

| When (2026) | Idea | Flag |
|---|---|---|
| 6 Dec | UDP GSO sends, many datagrams per send call (packing and segment size match Hell Casino's approach, see Credits) | `--gso-segs` |
| 10 Dec, 03:46 | History fan-out: interior grid cells copied whole, only edge cells tested | `--fan history` |
| 10 Dec, 18:11 | AVX2 bitmask visibility tests, 8 players at a time; receive threads sweeping the ports | `--simd`; `--rx`, `--rx-pace-ms` |
| 11 Dec, 02:49 | Socket x chunk work split for the fan-out threads | `--split chunks --chunks` |
| 15 Dec, 21:34 | Edge cells write visible records as runs | part of `--fan history` |
| 15 Dec, 22:33 | Z-order inside grid cells (idea from Hell Casino, see Credits); prefetching the next viewers | `--zsort`, `--prefetch` |
| 20 Dec, 15:50 | Optional tick skip (kept off) | `--catchup` |
| 21 Dec, 16:41 | Leaner fan-out | `--tx-lean`, `--build-fast`, `--info-table` |
| 22 Dec, 17:58 | Steady send order | `--steady` (built into v3) |
| 22 Dec, 22:54 | Fan-out v3 (row-sorted table, middle-of-row block copies) | `--fan v3` |

**Progress** on the same laptop (5-minute holds, server and bots on one machine; rounds are our numbered test runs):

| When | Round | Build | Laptop result |
|---|---|---|---|
| Dec 11 | 7 | early server | 10,000 passed 2 of 2 |
| Dec 15 | 18b | before the final flags | 12,000 passed 4 of 5; 12,500 failed (p99 214 ms) |
| Dec 19 | 22 + 23 | final pre-submission code | 12,500 passed 3 of 5 |
| Dec 20 | 24 | original submission | 12,500 passed 2 of 3; official benchmark 23,000 |
| Dec 20 | 25 | grid and load-shedding experiments | 13,000 passed 0 of 12 (p99 216-444 ms) |
| Dec 21-22 | 27b + N3 | leaner fan-out flags | 12,500 passed 2 of 3; 13,000 about half the time; official ramp 24,500 (that run stopped before its holds) |
| Dec 22 | 28 | steady send order, fan-out v2 | 13,000 passed 2 of 2 with each; 13,500 not passed |
| Dec 23 | 29, 29b, 30, 31 | fan-out v3 | 13,000 passed 9 of 10 (p99 34-69 ms on the passes), zero missed ticks, 100% visibility |
| Dec 26 | 33 | tick skip added, off by default | 13,000 passed 2 of 2 with it off (zero missed ticks, 100% visibility); 13,500 passed 1, and 1 was voided because the bots ran out of CPU |

## Conformance

- Passes the official conformance check (`tide-bot --mode check`; v3: CONFORMANT at 200 players). The original submission passed the official benchmark's checks; v3 passed the official conformance check and ramp, and scored 27,000 in two official runs (24 and 26 Dec 2026).
- No special-casing: bots and human players go through the same code and receive the same messages.
- (A possible nice-to-have we left out for now: skipping a tick's send when the server runs late, which stays within the rules' 0.5% missed-tick budget. We asked the organizer about it in [issue #21](https://github.com/arjaythedev/mmo-server-challenge/issues/21) and will only consider it if they confirm; no answer as of 23 Dec 2026.)
- **Update, 26 Dec 2026:** every version of our entry before this date, including all our official benchmark runs (23,000 and 27,000), had no tick-skip code and never skipped a tick: every player got every tick, with 100% visibility even in the densest crowds. From 26 Dec 2026 the server includes an optional tick skip (`--catchup`), **turned off completely by default**. It only runs if the server is started with `--catchup`, `--catchup-ms` or `--catchup-force`, and `run.sh` passes none of them (see its last line). At startup the server prints `catchup: off (no tick is ever skipped)`. It stays off unless the organizer confirms in issue #21 that it is allowed. To try it, run `./run.sh --catchup`.

## Credits

- **Tidepool**, the challenge's reference server: our server is a fork of it.
- **Hell Casino** (PR #3): the Z-order sub-cell sort and the venue lattice idea for the map came from reading it. Our direct packing into GSO datagrams and the 46-segment GSO size match the approach it uses. Its sender-thread idea exists here as `--senders` but is not enabled.
- **Art, music and sound:** see `web/assets/CREDITS.md`.

## Licence

The code and our own assets, including the hand-drawn meme emotes, are MIT (`LICENSE`). Third-party assets (the art packs, the libraries, the poach music and the crowd sounds) keep their own licences, listed in `web/assets/CREDITS.md`.

**Reusing our work:** if you copy our code or take ideas from it, please credit this entry (*AGI is here, bro*, PR #20). For copied code, the MIT licence already requires keeping our copyright notice; for ideas, a one-line mention is all we ask.
