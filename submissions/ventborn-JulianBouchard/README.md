# Ventborn

Ventborn is a multiplayer evolution game, heavily inspired by the 2008 game Spore. You hatch alone in a dark soup and grow four times. Then you move onto land, where you meet the other players. You eat, collect DNA, choose parts for your creature and grow up to size 10.

> **This is a late entry and it is not eligible.** The deadline was December 26, 2026. Please don't rank it. I put it here so people can look at it and play it.

## 30,000 players

I tested the server with 30,000 players on December 29, 2026. I rented the same machine types the challenge uses: a `c6in.2xlarge` for the server and a `c6in.8xlarge` for the bots. I didn't change the official bots. I ran this test myself, so **it isn't an official score**.

| 5-minute hold, 30,000 players | Result | Limit |
|---|---|---|
| Tick jitter p95 / p99 | 10 / 13 ms | 50 / 100 ms |
| Input p95 / p99 | 81 / 88 ms | 100 / 150 ms |
| Missed ticks | 0 of 180 million | 0.5% |
| Visibility | 100% | 99.9% |
| Chasers near the hotspot | 98% | 50% |

The full output from the bots is in [`measured/`](measured/). The code and map in this folder are exactly what I tested. After the test I only changed this README and `measured/`.

30,000 is close to the limit. The server has 50 ms for each tick. In the busiest five seconds, a tick took 47 ms on average.

I ran this test three times on this map, and it passed every time. The table shows the last run. Before the last run I cleaned up the code. The game rules and the map stayed the same.

The day before, I tried 30,000 players on an older map, and that test failed. The hotspot jumped much further than usual. The crowd followed it, and the server went over the machine's network limit. I then made the landing spots bigger and built new roads, so jumps that long are now rare. I also simulated 40 tests on the new map, and 32 of them passed.

## How to play

- Move with WASD, the arrow keys or by dragging.
- Bump into other creatures to fight them. There is no attack button.
- Eat plants, or kill creatures and eat their meat.
- DNA gives you new parts. You can keep a part or throw it away.
- At size 4 you become a Grazer, a Hunter or an Omnivore. This is permanent.
- At size 7 you pick one of three powers.
- The Bloom has the richest food. It moves once a minute, and everyone goes there.
- At size 10 you can press E to lay an egg. You keep one part and start again as the next generation.
- Press M to turn the sound off.

## How it works

The server is written in Rust and uses `rayon`, `socket2` and `libc`. The browser client is plain JavaScript. The art is drawn and the sound is generated in code. The client connects through the challenge's `tide-bridge`.

### Sending

- The server sends packets of 1,395 bytes in bundles (`UDP_SEGMENT`). One `sendmmsg` call covers many players.
- Each sending thread stays on one core and has its own sockets.
- Each core handles one queue of the network card. When the server starts, it reconnects each socket until Linux puts it on the queue of the core that uses it. In my sending test for 28,000 players, this cut the time per tick from 29.5 ms to 22.0 ms.
- All player records are in one table, sorted by position. In dense crowds, Linux reads them straight from that table.
- Some news can wait. The server sends it together with the next full view, so clients send fewer replies.
- The server never skips a tick, even when it is late.

I also tried `io_uring`. It wasn't faster than `sendmmsg` with bundles, so I don't use it.

### Everything else

- The server reads all incoming packets once per tick.
- The session number contains the player's slot, so the server doesn't have to search for the player.
- The game rules run on all cores. Creatures with nothing to do are skipped.
- The player table is sorted in parallel.
- The server checks visibility for 16 players at once.
- The server doesn't store who each player can see. It compares everyone's position now with their position four ticks ago to find out who came into view and who left.
- The map has curved roads between the places where the Bloom lands. They split the crowd into lanes, so fewer players see each other on the way.

## Credits

I read nine other entries to this challenge before and during the speed work. I didn't copy any code, but I learned these ideas from them:

| Idea | Learned from |
|---|---|
| 1,395-byte packets, sent in bundles | Subota (aresrolls, PR 18), Ghost Town (0xlorenz, PR 6) |
| Batched receiving and sending on the worker threads | Subota, Ghost Town, Hell Casino (spaceghost, PR 3), FantasyPilotMike (pilotMike, PR 22) |
| Reading incoming packets at a steady pace, without a wake-up for each one | Subota, AGI is here, bro (Lionhearted1, PR 20), Openwater (Zeusse-Neumbi, PR 13) |
| One shared table of records, sent without copying | AGI is here, bro; Openwater |
| Working out who enters and leaves view from positions four ticks ago | Subota, AGI is here, bro, Snow Man's Land (unorig-username, PR 7), Ghost Town |
| Testing players in groups and copying whole blocks | Subota, Snow Man's Land, AGI is here, bro |
| Sending to each player at the same moment of every tick | AGI is here, bro; Openwater |
| Keeping each socket on one network queue by connecting and disconnecting it | Snow Man's Land, Openwater |
| Keeping each thread on one core | Openwater, Snow Man's Land, FantasyPilotMike |
| Hotspot sites one jump (3,000 units) apart | Subota, nether-farm (PR 26) |
| Many separate sites as a map | Openwater |
| Warning that network cards drop sudden bursts | ABYSS (PR 9) |

I didn't see these three things in the entries I read:

- Each thread sends through its own sockets, using `SO_REUSEPORT`.
- Each socket uses the network queue that belongs to the core it sends from.
- The map has curved roads that split up the crowd.
